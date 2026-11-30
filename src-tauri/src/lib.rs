pub mod aseprite;
mod binary_packet;
mod diagnostics;
mod document_save;
pub mod differential;
mod drop_paths;
mod files;
mod formats;
mod notifications;
pub mod project;
mod screen_capture;
mod screen_color_shortcut;
mod storage;
mod updater;
mod windows;
mod window_dpi;

use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Mutex;
use storage::{RecoveryDocument, RecoveryInput, RecoveryMetadata, RecoveryStore};
use tauri::Manager;

struct Backend {
    recovery: Mutex<RecoveryStore>,
    files: Mutex<files::Files>,
    locale: Mutex<String>,
    dirty: Mutex<std::collections::HashMap<String, bool>>,
    gif_exports: Mutex<std::collections::HashMap<String, (String, formats::GifExport)>>,
    windows: windows::Windows,
    updates: updater::Updates,
}

fn text(args: &[Value], index: usize) -> &str {
    args.get(index).and_then(Value::as_str).unwrap_or_default()
}

fn dialog(state: &Backend) -> rfd::AsyncFileDialog {
    let chinese = *state.locale.lock().unwrap() != "en";
    rfd::AsyncFileDialog::new().set_title(if chinese {
        "MinePix — 选择文件"
    } else {
        "MinePix — Choose a file"
    })
}

fn export_dialog(state: &Backend, destination: Option<&formats::ExportDestination>) -> rfd::AsyncFileDialog {
    let picker = dialog(state);
    match destination.and_then(|value| value.directory.as_deref()) {
        Some(directory) => picker.set_directory(directory),
        None => picker,
    }
}

async fn gif_target(state: &Backend, destination: Option<&formats::ExportDestination>, name: &str) -> Result<Option<PathBuf>, String> {
    if let Some(target) = formats::export_target(destination, name, "gif").map_err(|error| error.to_string())? {
        return Ok(Some(target));
    }
    Ok(export_dialog(state, destination)
        .add_filter("GIF", &["gif"])
        .set_file_name(format!("{}.gif", formats::safe_base(name)))
        .save_file()
        .await
        .map(|chosen| chosen.path().to_path_buf()))
}

fn save_dialog_target(default: &std::path::Path) -> (Option<PathBuf>, String) {
    let directory = default
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(PathBuf::from);
    let file_name = default
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| default.to_string_lossy().into_owned());
    (directory, file_name)
}

fn with_save_target(mut picker: rfd::AsyncFileDialog, default: &std::path::Path) -> rfd::AsyncFileDialog {
    let (directory, file_name) = save_dialog_target(default);
    if let Some(directory) = directory {
        picker = picker.set_directory(directory);
    }
    picker.set_file_name(file_name)
}

#[tauri::command]
async fn save_project_packed(
    request: tauri::ipc::Request<'_>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Backend>,
) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("项目保存需要原始字节".into());
    };
    let packed = project::PackedSave::parse(bytes).map_err(|error| error.to_string())?;
    let previous = packed.target().cloned().unwrap_or_else(|| state.files.lock().unwrap().active.get(window.label()).cloned());
    let target = if previous.is_none() || packed.save_as() {
        let format = packed.default_format();
        let default = files::native_path(previous.as_deref().unwrap_or(packed.name())).with_extension(format);
        let mut picker = dialog(&state).add_filter(format, &[format]);
        for extension in ["pix", "aseprite", "ase"] { if extension != format { picker = picker.add_filter(extension, &[extension]); } }
        let Some(chosen) = with_save_target(picker, &default).save_file().await else { return Ok(Value::Null) };
        chosen.path().to_path_buf()
    } else { files::native_path(&previous.unwrap()) };
    state.files.lock().unwrap().check_disk_version(&target).map_err(|error| error.to_string())?;
    let target = files::canonical_target(&target).map_err(|error| error.to_string())?;
    let path = files::path_text(&target);
    let result = {
        let mut projects = state.windows.projects.lock().unwrap();
        projects.check_save(&path, window.label(), packed.document_id())?;
        let mut files = state.files.lock().unwrap();
        let result = files.save_packed(window.label(), &target, &packed).map_err(|error| error.to_string())?;
        if let Some(id) = packed.document_id()
            && let Some(previous) = projects.claim(&path, window.label(), id) {
            files.forget_project(&previous);
        }
        result
    };
    state.recovery.lock().unwrap().clear_saved(&files::path_text(&target))
        .map_err(|error| error.to_string())?;
    Ok(result)
}

#[tauri::command]
async fn decode_gif_packed(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("GIF 解码需要原始字节".into());
    };
    formats::decode_gif_transfer(bytes).map(tauri::ipc::Response::new).map_err(|error| error.to_string())
}

#[tauri::command]
async fn raster_codec(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("图像编解码需要原始字节".into());
    };
    let packet = binary_packet::Packet::parse(bytes).map_err(|e| e.to_string())?;
    let [data] = packet.payloads.as_slice() else {
        return Err("缺少图像数据".into());
    };
    let format = packet.metadata["format"].as_str().ok_or("缺少图像格式")?;
    let result = if packet.metadata["decode"] == true && format == "png" {
        let (width, height, rgba) = formats::png_rgba(data).map_err(|e| e.to_string())?;
        binary_packet::encode(json!({"width": width, "height": height}), &[&rgba])
    } else {
        let dimension = |name| packet.metadata[name].as_u64().and_then(|n| u32::try_from(n).ok())
            .ok_or("图像尺寸无效");
        formats::encode_raster(format, dimension("width")?, dimension("height")?, data)
    };
    result.map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_project_packed(
    file_path: String,
    record: bool,
    state: tauri::State<'_, Backend>,
) -> Result<tauri::ipc::Response, String> {
    state.files.lock().unwrap().read_project_transfer(&files::native_path(&file_path), record)
        .map(tauri::ipc::Response::new).map_err(|error| error.to_string())
}

#[tauri::command]
async fn document_transfer_put(request:tauri::ipc::Request<'_>,window:tauri::WebviewWindow,state:tauri::State<'_,Backend>)->Result<Value,String>{
    let tauri::ipc::InvokeBody::Raw(bytes)=request.body()else{return Err("窗口传输需要原始字节".into())};
    let packet=binary_packet::Packet::parse(bytes).map_err(|error|error.to_string())?;
    let id=packet.metadata["requestId"].as_u64().ok_or("窗口请求标识无效")?;
    if packet.payloads.len()!=1{return Err("窗口传输数据缺失".into());}
    state.windows.put_transfer(window.label(),id,packet.payloads[0])
}

#[tauri::command]
async fn document_transfer_get(token:String,window:tauri::WebviewWindow,state:tauri::State<'_,Backend>)->Result<tauri::ipc::Response,String>{
    state.windows.take_transfer(window.label(),&token).map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn capture_pixels(window: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    if window.label() != "screen-capture" {
        return Err("只能由截图窗口读取截图".into());
    }
    screen_capture::pixels(window.app_handle()).map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn desktop_call(
    method: String,
    args: Vec<Value>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Backend>,
) -> Result<Value, String> {
    desktop_action(method,args,window,state,Vec::new()).await
}

#[tauri::command]
async fn export_packed(request:tauri::ipc::Request<'_>,window:tauri::WebviewWindow,state:tauri::State<'_,Backend>)->Result<Value,String>{
    let tauri::ipc::InvokeBody::Raw(bytes)=request.body()else{return Err("导出需要原始字节".into())};
    let packet=binary_packet::Packet::parse(bytes).map_err(|error|error.to_string())?;
    let method=packet.metadata["method"].as_str().ok_or("导出类型缺失")?.to_owned();
    if !["save","saveImageProject","exportAseprite","exportAnimation","exportSheet","exportSheetMetadata",
        "exportGifStart","exportGifFrame","exportGifFinish","exportGifCancel"].contains(&method.as_str()){return Err("不支持的二进制导出".into());}
    let args:Vec<Value>=serde_json::from_value(packet.metadata["args"].clone()).map_err(|error|error.to_string())?;
    desktop_action(method,args,window,state,packet.payloads.into_iter().map(<[u8]>::to_vec).collect()).await
}

async fn desktop_action(method:String,args:Vec<Value>,window:tauri::WebviewWindow,state:tauri::State<'_,Backend>,payloads:Vec<Vec<u8>>)->Result<Value,String>{
    let io_error = |error: std::io::Error| error.to_string();
    match method.as_str() {
        "pickScreenColor" => { screen_capture::start_color(&window)?;Ok(Value::Null) }
        "cancelScreenColor" => { screen_capture::cancel_color(&window)?;Ok(Value::Null) }
        "captureScreen" => {
            screen_capture::start(&window)?;
            Ok(Value::Null)
        }
        "captureReady" | "captureMonitor" | "captureLock" | "captureActive" | "finishCapture" | "finishScreenColor" => {
            if window.label() != "screen-capture" {
                return Err("只能由截图窗口完成截图".into());
            }
            if method == "finishScreenColor" {
                screen_capture::finish_color(&window)?;Ok(Value::Null)
            } else if method == "captureActive" {
                Ok(json!(screen_capture::active(window.app_handle())))
            } else if method == "captureMonitor" {
                screen_capture::monitor(&window)
            } else if method == "captureLock" {
                screen_capture::lock(window.app_handle(), args.first().and_then(Value::as_bool).unwrap_or(false))?;
                Ok(Value::Null)
            } else if method == "captureReady" {
                screen_capture::ready(&window)?;
                Ok(Value::Null)
            } else {
                let region = if args.first().is_some_and(|value| !value.is_null()) {
                    Some(serde_json::from_value::<[u32; 4]>(args[0].clone()).map_err(|e| e.to_string())?)
                } else {
                    None
                };
                screen_capture::finish(window.app_handle(), region)?;
                Ok(Value::Null)
            }
        }
        #[cfg(target_os = "linux")]
        "readClipboardText" => {
            let (sender, receiver) = tokio::sync::oneshot::channel();
            window.run_on_main_thread(move || {
                gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).request_text(move |_, text| {
                    let _ = sender.send(text.unwrap_or_default().to_owned());
                });
            }).map_err(|error| error.to_string())?;
            receiver.await.map(|text| json!(text)).map_err(|error| error.to_string())
        }
        "clipboardImages" => screen_capture::clipboard(),
        "readReference" => files::read_reference(&files::native_path(text(&args, 0))).map_err(io_error),
        "saveReference" => {
            use base64::Engine;
            let bytes = base64::engine::general_purpose::STANDARD.decode(text(&args, 0)).map_err(|error| error.to_string())?;
            let extension = match text(&args, 2) { "image/jpeg" => "jpg", "image/webp" => "webp", "image/gif" => "gif", "image/bmp" => "bmp", _ => "png" };
            let name = std::path::Path::new(text(&args, 1)).file_stem().unwrap_or_default().to_string_lossy();
            let Some(chosen) = dialog(&state).add_filter("Reference image", &[extension]).set_file_name(format!("{name}.{extension}")).save_file().await else { return Ok(Value::Null) };
            storage::write_atomic(chosen.path(), &bytes).map_err(io_error)?;
            Ok(json!({"sourcePath":files::path_text(chosen.path())}))
        }
        "editorInfo" => Ok(json!({"id": window.label(), "detached": window.label() != "main"})),
        "editorReady" => {
            state.windows.mark_ready(window.label());
            if let Err(error) = screen_capture::prepare(window.app_handle()) {
                eprintln!("无法预载截图窗口：{error}");
            }
            Ok(Value::Null)
        }
        "editorReply" => {
            state
                .windows
                .reply(window.label(), args.first().ok_or("缺少文档应答")?)?;
            Ok(Value::Null)
        }
        "closeConfirmed" => {
            state.windows.allow_close(window.label());
            window.close().map_err(|error| error.to_string())?;
            Ok(Value::Null)
        }
        "closeWindow" => {
            state
                .windows
                .close(window.app_handle(), window.label())
                .await?;
            Ok(Value::Null)
        }
        "detachDocument" => {
            let id = args.first().ok_or("缺少文档标识")?.clone();
            let transfer = uuid::Uuid::new_v4().to_string();
            let result = async {
                let document = state.windows.request(&window, "take", json!({"id":id,"transfer":transfer})).await?;
                let child = state.windows.create(window.app_handle(), window.label()).await?;
                if let Err(error) = state.windows.request(&child, "adopt", json!({"states":[document],"replace":true})).await {
                    state.windows.allow_close(child.label());
                    let _ = child.close();
                    return Err(error);
                }
                state.windows.move_projects(window.label(), child.label(), id.as_str());
                state.windows.remove_document(&window, id, &transfer).await?;
                Ok(json!(child.label()))
            }.await;
            if result.is_err() {
                let _ = windows::event(&window, "project:transfer-end", json!(transfer));
            }
            result
        }
        "moveDocument" => {
            let options = args.first().ok_or("缺少文档移动参数")?;
            let source = window.app_handle()
                .get_webview_window(options["owner"].as_str().ok_or("文档来源无效")?)
                .ok_or("文档来源窗口已关闭")?;
            if source.label() == window.label() {
                return Err("来源与目标窗口相同".into());
            }
            let id = options["id"].clone();
            let transfer = uuid::Uuid::new_v4().to_string();
            let result = async {
                let document = state.windows.request(&source, "take", json!({"id":id,"transfer":transfer})).await?;
                state.windows.request(&window,"adopt",json!({"states":[document],"beforeId":options["beforeId"],"after":options["after"]})).await?;
                state.windows.move_projects(source.label(), window.label(), id.as_str());
                state.windows.remove_document(&source, id, &transfer).await?;
                Ok(json!(true))
            }.await;
            if result.is_err() {
                let _ = windows::event(&source, "project:transfer-end", json!(transfer));
            }
            result
        }
        "appInfo" => Ok(json!({
            "version": window.app_handle().package_info().version.to_string(), "packaged": !cfg!(debug_assertions),
            "autoUpdate": state.updates.automatic(), "license": "MIT", "repository": diagnostics::REPOSITORY,
            "aurPackage": state.updates.managed_by_aur(),
            "inputAudit": diagnostics::input_audit_enabled(),
            "screenCaptureSupported": cfg!(windows),
            "nativeReferencePaste": cfg!(target_os = "linux"),
            "nativeClipboardText": cfg!(target_os = "linux"),
            "backend": "tauri-rust"
        })),
        "openRepository" => {
            use tauri_plugin_opener::OpenerExt;
            window
                .app_handle()
                .opener()
                .open_url(diagnostics::REPOSITORY, None::<&str>)
                .map_err(|error| error.to_string())?;
            Ok(json!(true))
        }
        "recordInputAudit" => {
            let displays:Vec<_>=window.available_monitors().map_err(|e|e.to_string())?.iter().map(|monitor|
                json!({"name":monitor.name(),"scaleFactor":monitor.scale_factor(),"size":{"width":monitor.size().width,"height":monitor.size().height},
                    "position":{"x":monitor.position().x,"y":monitor.position().y}})).collect();
            let root = state.files.lock().unwrap().root.clone();
            diagnostics::record(
                &root,
                diagnostics::input_audit_enabled(),
                args.first().ok_or("缺少诊断记录")?,
                json!(displays),
            )
            .map_err(io_error)
        }
        "updateState" => Ok(state.updates.state()),
        "testNotification" => {
            notifications::send_test(window.app_handle())?;
            Ok(json!({"submitted":true}))
        }
        "checkUpdates" => Ok(state.updates.check(window.app_handle()).await),
        "downloadUpdate" => Ok(state.updates.download(window.app_handle()).await),
        "cancelUpdate" => Ok(state.updates.cancel(window.app_handle())),
        "installUpdate" => Ok(state.updates.install(window.app_handle()).await),
        "setAutoUpdate" => {
            state
                .updates
                .set_automatic(
                    args.first()
                        .and_then(Value::as_bool)
                        .ok_or("更新偏好无效")?,
                )
                .map_err(io_error)?;
            Ok(json!(state.updates.automatic()))
        }
        "openUpdateRelease" => {
            use tauri_plugin_opener::OpenerExt;
            window
                .app_handle()
                .opener()
                .open_url(updater::RELEASES, None::<&str>)
                .map_err(|error| error.to_string())?;
            Ok(json!(true))
        }
        "setLocale" => {
            *state.locale.lock().unwrap() = text(&args, 0).into();
            Ok(Value::Null)
        }
        "setDirty" => {
            state.dirty.lock().unwrap().insert(
                window.label().into(),
                args.first().and_then(Value::as_bool).unwrap_or(false),
            );
            Ok(Value::Null)
        }
        "claimProject" => {
            let native = files::canonical_target(&files::native_path(text(&args, 0))).map_err(io_error)?;
            let path = files::path_text(&native);
            let id = text(&args, 1);
            let owner = {
                let mut projects = state.windows.projects.lock().unwrap();
                let owner = projects.owner(&path).cloned();
                if owner.is_none() {
                    let mut files = state.files.lock().unwrap();
                    if let Some(expected) = args.get(2).filter(|value| !value.is_null()) {
                        files.claim_open_image(&native, expected).map_err(io_error)?;
                    } else {
                        files.watch_project(&native).map_err(io_error)?;
                    }
                    projects.claim(&path, window.label(), id);
                }
                owner
            };
            if let Some((label, document)) = owner {
                if let Some(target) = window.app_handle().get_webview_window(&label) {
                    let _ = target.show();
                    let _ = target.unminimize();
                    let _ = target.set_focus();
                    windows::event(&target, "project:focus", json!(document))?;
                }
                return Ok(json!(false));
            }
            Ok(json!(true))
        }
        "releaseProject" => {
            let mut projects = state.windows.projects.lock().unwrap();
            if let Some(path) = projects.release(window.label(), text(&args, 0)) {
                state.files.lock().unwrap().forget_project(&path);
            }
            Ok(Value::Null)
        }
        "activateDocument" => {
            let path = text(&args, 0);
            let mut files = state.files.lock().unwrap();
            if files.selected.contains(path) {
                files.active.insert(window.label().into(), path.into());
            } else {
                files.active.remove(window.label());
            }
            Ok(Value::Null)
        }
        "recentFiles" => {
            serde_json::to_value(state.files.lock().unwrap().recent().map_err(io_error)?)
                .map_err(|error| error.to_string())
        }
        "removeRecent" => serde_json::to_value(
            state
                .files
                .lock()
                .unwrap()
                .remove_recent(text(&args, 0))
                .map_err(io_error)?,
        )
        .map_err(|error| error.to_string()),
        "clearRecent" => serde_json::to_value(
            state
                .files
                .lock()
                .unwrap()
                .clear_recent()
                .map_err(io_error)?,
        )
        .map_err(|error| error.to_string()),
        "openRecent" => {
            let path = args.first().and_then(Value::as_str).ok_or("最近文件路径无效")?;
            state.files.lock().unwrap().open_recent(path).map_err(io_error)
        }
        "startupFiles" => {
            let mut files = state.files.lock().unwrap();
            let paths = files.take_startup();
            let documents: Vec<Value> = paths
                .into_iter()
                .map(|path| {
                    files.open_for_transfer(&path).unwrap_or_else(
                        |error| json!({"type":"error","message": error.to_string()}),
                    )
                })
                .collect();
            Ok(json!(documents))
        }
        "openDroppedPath" => state
            .files
            .lock()
            .unwrap()
            .open_for_transfer(&files::native_path(text(&args, 0)))
            .map_err(io_error),
        "open" | "openKeymap" | "openPalette" => {
            let mode = text(&args, 0);
            if method == "open" && mode == "sequence" {
                let Some(chosen) = dialog(&state)
                    .add_filter("PNG sequence", &["png"])
                    .pick_files()
                    .await
                else {
                    return Ok(Value::Null);
                };
                let paths: Vec<PathBuf> = chosen
                    .iter()
                    .map(|file| file.path().to_path_buf())
                    .collect();
                return formats::read_sequence(&paths, None, None).map_err(io_error);
            }
            let picker = match method.as_str() {
                "openKeymap" => dialog(&state).add_filter("Shortcut configuration", &["json"]),
                "openPalette" => dialog(&state).add_filter("Palette", &["pix", "aseprite", "ase", "gpl", "pal", "png", "json", "palette"]),
                _ if mode == "reference" => dialog(&state)
                    .add_filter("Reference images", &["png", "jpg", "jpeg", "webp", "gif"]),
                _ if mode == "sequence-manifest" || mode == "sheet-manifest" => {
                    dialog(&state).add_filter("JSON manifest", &["json"])
                }
                _ => dialog(&state).add_filter(
                    "MinePix / Images",
                    &[
                        "pix", "json", "png", "jpg", "jpeg", "webp", "bmp", "gif", "svg", "ico", "ase",
                        "aseprite",
                    ],
                ),
            };
            let chosen = if mode == "reference" {
                picker.pick_files().await
            } else {
                picker.pick_file().await.map(|file| vec![file])
            };
            let Some(chosen) = chosen else {
                return Ok(Value::Null);
            };
            if method == "open" && mode == "sequence-manifest" {
                return formats::read_sequence_manifest(chosen[0].path()).map_err(io_error);
            }
            if method == "open" && mode == "sheet-manifest" {
                return formats::read_sheet_manifest(chosen[0].path()).map_err(io_error);
            }
            if method == "openPalette" {
                use base64::Engine;
                let data = storage::read_file(chosen[0].path()).map_err(io_error)?;
                return Ok(json!({"name": files::basename(chosen[0].path()), "data": base64::engine::general_purpose::STANDARD.encode(data)}));
            }
            if method != "open" {
                let data = storage::read_file(chosen[0].path()).map_err(io_error)?;
                return Ok(json!(
                    String::from_utf8(data).map_err(|error| error.to_string())?
                ));
            }
            let mut files = state.files.lock().unwrap();
            let documents: Result<Vec<Value>, _> =
                chosen.iter().map(|file| files.open_for_transfer(file.path())).collect();
            let mut documents = documents.map_err(io_error)?;
            if mode == "reference" {
                for document in &mut documents {
                    document["type"] = json!("image");
                }
                Ok(json!(documents))
            } else {
                Ok(documents.remove(0))
            }
        }
        "chooseProjectPath" => {
            let options = args.first().ok_or("缺少保存选项")?;
            let previous = options["filePath"].as_str();
            let target = if previous.is_some() && options["saveAs"] != true {
                files::native_path(previous.unwrap())
            } else {
                let format = options["defaultFormat"].as_str().filter(|value| document_save::FORMATS.contains(value)).unwrap_or("pix");
                let name = previous.or_else(|| options["name"].as_str()).unwrap_or("untitled");
                let default = files::native_path(name).with_extension(format);
                let mut picker = dialog(&state).add_filter(format, &[format]);
                for extension in document_save::FORMATS { if *extension != format { picker = picker.add_filter(*extension, &[*extension]); } }
                let Some(chosen) = with_save_target(picker, &default).save_file().await else { return Ok(Value::Null) };
                chosen.path().to_path_buf()
            };
            let format = document_save::format(&target).map_err(io_error)?;
            Ok(json!({"filePath":files::path_text(&target),"format":format}))
        }
        "saveImageProject" => {
            use base64::Engine;
            let options = args.first().ok_or("缺少图像保存选项")?;
            let target = files::native_path(options["filePath"].as_str().ok_or("缺少图像保存路径")?);
            let bytes=if let Some(bytes)=payloads.first(){bytes.clone()}else{
                let encoded = options["data"].as_str().ok_or("缺少图像数据")?;
                if options["binary"] == false { encoded.as_bytes().to_vec() }
                else { base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|error| error.to_string())? }
            };
            state.files.lock().unwrap().check_disk_version(&target).map_err(io_error)?;
            let target = files::canonical_target(&target).map_err(io_error)?;
            let path = files::path_text(&target);
            let result = {
                let mut projects = state.windows.projects.lock().unwrap();
                let id = options["documentId"].as_str();
                projects.check_save(&path, window.label(), id)?;
                let mut files = state.files.lock().unwrap();
                let result = files.save_image(window.label(), &target, &bytes).map_err(io_error)?;
                if let Some(id) = id
                    && let Some(previous) = projects.claim(&path, window.label(), id) {
                    files.forget_project(&previous);
                }
                result
            };
            state.recovery.lock().unwrap().clear_saved(&files::path_text(&target)).map_err(io_error)?;
            Ok(result)
        }
        "saveProject" => {
            let data = text(&args, 0);
            let name = text(&args, 1);
            let save_as = args.get(2).and_then(Value::as_bool).unwrap_or(false);
            let previous = state
                .files
                .lock()
                .unwrap()
                .active
                .get(window.label())
                .cloned();
            let target = if previous.is_none() || save_as {
                let default = previous.unwrap_or_else(|| {
                    format!(
                        "{}.pix",
                        std::path::Path::new(name)
                            .file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                    )
                });
                let Some(chosen) = with_save_target(
                    dialog(&state).add_filter("MinePix", &["pix"]),
                    std::path::Path::new(&default),
                )
                .save_file()
                .await
                else {
                    return Ok(Value::Null);
                };
                chosen.path().to_path_buf()
            } else {
                files::native_path(&previous.unwrap())
            };
            state.files.lock().unwrap().check_disk_version(&target).map_err(io_error)?;
            let target = files::canonical_target(&target).map_err(io_error)?;
            let result = {
                let projects = state.windows.projects.lock().unwrap();
                projects.check_save(&files::path_text(&target), window.label(), None)?;
                state.files.lock().unwrap().save_project(window.label(), &target, data).map_err(io_error)?
            };
            state
                .recovery
                .lock()
                .unwrap()
                .clear_saved(&files::path_text(&target))
                .map_err(io_error)?;
            Ok(result)
        }
        "pickExportDirectory" => {
            let destination = if let Some(value) = args.first().filter(|value| !value.is_null()) {
                let directory = value.as_str().ok_or("导出目录无效")?;
                formats::ExportDestination::parse(Some(&json!({"directory":directory}))).map_err(io_error)?
            } else {
                None
            };
            Ok(export_dialog(&state, destination.as_ref()).pick_folder().await
                .map(|chosen| json!(files::path_text(chosen.path()))).unwrap_or(Value::Null))
        }
        "save" => {
            use base64::Engine;
            let destination = formats::ExportDestination::parse(args.get(4)).map_err(io_error)?;
            let kind = text(&args, 1);
            let extension = match kind {
                "project" => "pix",
                "palette" => "pix",
                value => value,
            };
            let name = std::path::Path::new(text(&args, 2))
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy();
            let target = if let Some(target) = formats::export_target(destination.as_ref(), &name, extension).map_err(io_error)? {
                target
            } else {
                let Some(chosen) = export_dialog(&state, destination.as_ref())
                    .add_filter(extension, &[extension])
                    .set_file_name(format!("{name}.{extension}"))
                    .save_file()
                    .await
                else {
                    return Ok(if destination.is_some() { Value::Null } else { json!(false) });
                };
                chosen.path().to_path_buf()
            };
            let data = if let Some(bytes)=payloads.first(){bytes.clone()}else if kind == "project" {
                project::encode(
                    &serde_json::from_str(text(&args, 0)).map_err(|error| error.to_string())?,
                )
                .map_err(io_error)?
            } else if args.get(3).and_then(Value::as_bool).unwrap_or(false) {
                base64::engine::general_purpose::STANDARD
                    .decode(text(&args, 0))
                    .map_err(|error| error.to_string())?
            } else {
                text(&args, 0).as_bytes().to_vec()
            };
            let projects = state.windows.projects.lock().unwrap();
            let target = if destination.as_ref().is_some_and(|value| !value.silent && value.directory.is_some()) {
                projects.separate_export_target(target).map_err(io_error)?
            } else {
                target
            };
            projects.check_export(&target).map_err(io_error)?;
            storage::write_atomic(&target, &data).map_err(io_error)?;
            Ok(if destination.is_some() {
                json!({"filePath":files::path_text(&target),"directory":target.parent().map(files::path_text)})
            } else {
                json!(true)
            })
        }
        "exportAseprite" => {
            let destination = formats::ExportDestination::parse(args.get(1)).map_err(io_error)?;
            let (bytes,name)=if let Some(bytes)=payloads.first(){let packed=project::PackedSave::parse(bytes).map_err(io_error)?;(aseprite::encode_packed(&packed).map_err(io_error)?,formats::safe_base(packed.name()))}
                else{let document=args.first().ok_or("缺少导出文档")?;(aseprite::encode(document).map_err(io_error)?,formats::safe_base(document["name"].as_str().unwrap_or("sprite")))};
            let target = if let Some(target) = formats::export_target(destination.as_ref(), &name, "aseprite").map_err(io_error)? {
                target
            } else {
                let Some(chosen) = export_dialog(&state, destination.as_ref())
                    .add_filter("Aseprite", &["aseprite"])
                    .set_file_name(format!("{name}.aseprite"))
                    .save_file()
                    .await
                else {
                    return Ok(Value::Null);
                };
                chosen.path().to_path_buf()
            };
            let projects = state.windows.projects.lock().unwrap();
            projects.check_export(&target).map_err(io_error)?;
            storage::write_atomic(&target, &bytes).map_err(io_error)?;
            Ok(json!({"filePath":files::path_text(&target),"directory":target.parent().map(files::path_text)}))
        }
        "exportGifStart" => {
            let value = args.first().ok_or("动画参数缺失")?;
            let options: formats::AnimationOptions =
                serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
            let count = value["count"].as_u64().and_then(|value| usize::try_from(value).ok())
                .ok_or("GIF 帧数无效")?;
            formats::check_animation(options.width, options.height, count).map_err(io_error)?;
            let destination = formats::ExportDestination::parse(value.get("destination")).map_err(io_error)?;
            let Some(target) = gif_target(&state, destination.as_ref(), &options.name).await? else {
                return Ok(Value::Null);
            };
            state.windows.projects.lock().unwrap().check_export(&target).map_err(io_error)?;
            let mut exports = state.gif_exports.lock().unwrap();
            if exports.contains_key(window.label()) {
                return Err("当前窗口已有 GIF 导出".into());
            }
            let export = formats::GifExport::create(target, &options, count).map_err(io_error)?;
            let token = uuid::Uuid::new_v4().to_string();
            exports.insert(window.label().into(), (token.clone(), export));
            Ok(json!(token))
        }
        "exportGifFrame" | "exportGifFinish" | "exportGifCancel" => {
            let mut exports = state.gif_exports.lock().unwrap();
            let key = window.label();
            let token = text(&args, 0);
            if exports.get(key).is_none_or(|(active, _)| active != token) {
                return if method == "exportGifCancel" { Ok(Value::Null) } else { Err("GIF 导出已结束".into()) };
            }
            if method == "exportGifFrame" {
                let result = (|| {
                    let duration = args.get(1).and_then(Value::as_u64)
                        .and_then(|value| u16::try_from(value).ok()).ok_or("GIF 帧时长无效")?;
                    let pixels = payloads.first().ok_or("GIF 帧像素缺失")?;
                    exports.get_mut(key).unwrap().1.append(pixels, duration).map_err(io_error)
                })();
                if result.is_err() {
                    exports.remove(key);
                }
                return result.map(|()| Value::Null);
            }
            let (_, export) = exports.remove(key).unwrap();
            drop(exports);
            if method == "exportGifFinish" {
                let projects = state.windows.projects.lock().unwrap();
                projects.check_export(export.target()).map_err(io_error)?;
                export.finish().map_err(io_error)
            } else { Ok(Value::Null) }
        }
        "exportAnimation" => {
            let value = args.first().ok_or("动画参数缺失")?;
            let mut options: formats::AnimationOptions =
                serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
            for (frame,metadata) in options.frames.iter_mut().zip(value["frames"].as_array().ok_or("缺少动画帧")?){
                if let Some(index)=metadata["rgbaBlock"].as_u64(){frame.rgba=payloads.get(index as usize).ok_or("动画像素块缺失")?.clone();}
                if let Some(index)=metadata["pngBlock"].as_u64(){frame.png_bytes=payloads.get(index as usize).ok_or("动画图像块缺失")?.clone();}
            }
            let destination = formats::ExportDestination::parse(value.get("destination")).map_err(io_error)?;
            match value["format"].as_str() {
                Some("gif") => {
                    let Some(target) = gif_target(&state, destination.as_ref(), &options.name).await? else {
                        return Ok(Value::Null);
                    };
                    let bytes = formats::encode_gif(&options).map_err(io_error)?;
                    let projects = state.windows.projects.lock().unwrap();
                    projects.check_export(&target).map_err(io_error)?;
                    storage::write_atomic(&target, &bytes).map_err(io_error)?;
                    Ok(json!({"filePath":files::path_text(&target),"directory":target.parent().map(files::path_text),"count":options.frames.len()}))
                }
                Some("sequence") => {
                    let parent = if let Some(parent) = formats::export_parent(destination.as_ref()).map_err(io_error)? {
                        parent
                    } else {
                        let Some(chosen) = export_dialog(&state, destination.as_ref()).pick_folder().await else {
                            return Ok(Value::Null);
                        };
                        chosen.path().to_path_buf()
                    };
                    formats::export_sequence_checked(&parent, &options, &state.windows.projects).map_err(io_error)
                }
                _ => Err("未知动画格式".into()),
            }
        }
        "exportSheet" => {
            let options = args.first().ok_or("缺少图集参数")?;
            let destination = formats::ExportDestination::parse(options.get("destination")).map_err(io_error)?;
            let parent = if let Some(parent) = formats::export_parent(destination.as_ref()).map_err(io_error)? {
                parent
            } else {
                let Some(chosen) = export_dialog(&state, destination.as_ref()).pick_folder().await else {
                    return Ok(Value::Null);
                };
                chosen.path().to_path_buf()
            };
            formats::export_sheet_bytes(&parent, options,payloads.first().map(Vec::as_slice), &state.windows.projects).map_err(io_error)
        }
        "exportSheetMetadata" => {
            let options = args.first().ok_or("缺少图集参数")?;
            let destination = formats::ExportDestination::parse(options.get("destination")).map_err(io_error)?;
            let (image, target) = if let Some(destination) = destination.as_ref().filter(|value| value.silent) {
                (destination.image_path().map_err(io_error)?.to_path_buf(),
                    destination.file_path().map_err(io_error)?.to_path_buf())
            } else if let Some(directory) = destination.as_ref().and_then(|value| value.directory.as_deref()) {
                let base = format!("{}-sheet", formats::safe_base(options["name"].as_str().unwrap_or("animation")));
                (directory.join(format!("{base}.png")), directory.join(format!("{base}.json")))
            } else {
                let Some(image) = export_dialog(&state, destination.as_ref())
                    .add_filter("PNG", &["png"]).pick_file().await else {
                    return Ok(Value::Null);
                };
                formats::check_sheet_image_bytes(image.path(), options,payloads.first().map(Vec::as_slice)).map_err(io_error)?;
                let name = image.path().file_stem().unwrap_or_default().to_string_lossy();
                let root = image.path().parent().ok_or("图集目录无效")?;
                let Some(target) = dialog(&state)
                    .add_filter("JSON", &["json"])
                    .set_directory(root)
                    .set_file_name(format!("{name}.json"))
                    .save_file().await else {
                    return Ok(Value::Null);
                };
                (image.path().to_path_buf(), target.path().to_path_buf())
            };
            let projects = state.windows.projects.lock().unwrap();
            projects.check_export(&target).map_err(io_error)?;
            formats::export_sheet_metadata_bytes(&image, &target, options,payloads.first().map(Vec::as_slice)).map_err(io_error)
        }
        "quit" => Ok(json!(state.windows.quit(window.app_handle()).await?)),
        _ => Err(format!("不支持的桌面功能：{method}")),
    }
}

#[tauri::command]
async fn open_dropped_bytes(request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("拖入文件需要原始字节".into());
    };
    let packet = binary_packet::Packet::parse(bytes).map_err(|error| error.to_string())?;
    let name = packet.metadata["name"].as_str().ok_or("缺少拖入文件名")?;
    let payload = packet.payloads.first().ok_or("缺少拖入文件内容")?;
    storage::check_size(payload.len() as u64).map_err(|error| error.to_string())?;
    files::decode_bytes(name, payload, None).map_err(|error| error.to_string())
}

#[tauri::command]
fn recovery_write(record: RecoveryInput, state: tauri::State<Backend>) -> Result<(), String> {
    state
        .recovery
        .lock()
        .unwrap()
        .write(record)
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn recovery_write_packed(request: tauri::ipc::Request<'_>, state: tauri::State<'_, Backend>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes)=request.body() else{return Err("恢复保存需要原始字节".into())};
    let packet=binary_packet::Packet::parse(bytes).map_err(|error|error.to_string())?;
    let record:RecoveryInput=serde_json::from_value(packet.metadata).map_err(|error|error.to_string())?;
    state.recovery.lock().unwrap().write_packed(record,&packet.payloads).map_err(|error|error.to_string())
}

#[tauri::command]
async fn recovery_load_packed(id:String,previous:bool,state:tauri::State<'_,Backend>)->Result<tauri::ipc::Response,String>{
    state.recovery.lock().unwrap().read_packed(&id,previous).map(tauri::ipc::Response::new).map_err(|error|error.to_string())
}

#[tauri::command]
fn recovery_list(state: tauri::State<Backend>) -> Result<Vec<RecoveryMetadata>, String> {
    state
        .recovery
        .lock()
        .unwrap()
        .list()
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn recovery_for_path(
    file_path: String,
    state: tauri::State<Backend>,
) -> Result<Option<RecoveryMetadata>, String> {
    state
        .recovery
        .lock()
        .unwrap()
        .find_by_path(&file_path)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn recovery_discard(file_path: String, state: tauri::State<Backend>) -> Result<(), String> {
    state
        .recovery
        .lock()
        .unwrap()
        .clear_saved(&file_path)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn recovery_load(
    id: String,
    previous: bool,
    state: tauri::State<Backend>,
) -> Result<RecoveryDocument, String> {
    state
        .recovery
        .lock()
        .unwrap()
        .read(&id, previous)
        .map_err(|error| error.to_string())
}

pub fn run() {
    #[cfg(target_os = "linux")]
    files::prepare_single_instance_arguments();
    let mut context = tauri::generate_context!();
    if let Some(endpoint) = updater::validation_endpoint(&std::env::args_os().filter_map(|arg| arg.into_string().ok()).collect::<Vec<_>>())
        .expect("更新验证参数无效")
    {
        let config = context.config_mut().plugins.0.get_mut("updater").unwrap();
        config["endpoints"] = json!([endpoint.as_str()]);
        config["dangerousInsecureTransportProtocol"] = json!(true);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, arguments, cwd| {
            let paths = files::launch_paths(&arguments, std::path::Path::new(&cwd));
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let target = app.get_webview_window("main").or_else(|| {
                    app.webview_windows()
                        .into_values()
                        .find(|window| window.label().starts_with("editor-"))
                });
                let Some(target) = target else { return };
                let _ = target.show();
                let _ = target.unminimize();
                let _ = target.set_focus();
                let state = app.state::<Backend>();
                let documents = {
                    let mut files = state.files.lock().unwrap();
                    files
                        .receive_launch(paths)
                        .into_iter()
                        .map(|path| {
                            files.open_for_transfer(&path).unwrap_or_else(
                                |error| json!({"type":"error","message":error.to_string()}),
                            )
                        })
                        .collect::<Vec<_>>()
                };
                for document in documents {
                    let (name, data) = if document["type"] == "error" {
                        ("editor:error", document["message"].clone())
                    } else {
                        ("open-file-data", document)
                    };
                    if let Err(error) = windows::event(&target, name, data) {
                        eprintln!("无法交接文件：{error}");
                    }
                }
            });
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            std::fs::create_dir_all(&root)?;
            let files = files::Files::new(root.clone())?;
            let mut updates =
                updater::Updates::new(root.clone(), &app.package_info().version.to_string())?;
            if cfg!(target_os = "linux")
                && std::env::var("MINEPIX_PACKAGE").as_deref() == Ok("aur")
                && std::env::var_os("APPIMAGE").is_none_or(|path| path.is_empty())
            {
                updates.use_aur();
            }
            let completed = match updates.restore(app.handle()) {
                Ok(version) => version,
                Err(error) => { eprintln!("无法恢复待安装更新：{error}"); None }
            };
            updater::cleanup_installed(app.handle(), completed);
            app.manage(Backend {
                recovery: Mutex::new(RecoveryStore::new(root.join("recovery"))),
                files: Mutex::new(files),
                locale: Mutex::new("zh".into()),
                dirty: Mutex::new(std::collections::HashMap::new()),
                gif_exports: Mutex::default(),
                windows: windows::Windows::default(),
                updates,
            });
            app.manage(screen_capture::Capture::default());
            app.manage(screen_color_shortcut::Owner::default());
            notifications::register(app.handle())?;
            app.state::<Backend>()
                .windows
                .editors
                .lock()
                .unwrap()
                .insert(
                    "main".into(),
                    windows::Editor {
                        home: None,
                        allow_close: false,
                    },
                );
            windows::build_editor(app.handle(), "main")?;
            screen_color_shortcut::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_call,
            open_dropped_bytes,
            export_packed,
            document_transfer_put,
            document_transfer_get,
            capture_pixels,
            read_project_packed,
            decode_gif_packed,
            raster_codec,
            save_project_packed,
            recovery_write,
            recovery_write_packed,
            recovery_load_packed,
            recovery_list,
            recovery_for_path,
            recovery_discard,
            recovery_load
        ])
        .run(context)
        .expect("无法启动 MinePix");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_dialog_target_splits_directory_and_basename() {
        let full = std::path::PathBuf::from("art").join("sprite.pix");
        let (dir, name) = save_dialog_target(&full);
        assert_eq!(dir, Some(PathBuf::from("art")));
        assert_eq!(name, "sprite.pix");

        let plain = std::path::Path::new("untitled.pix");
        let (dir, name) = save_dialog_target(plain);
        assert_eq!(dir, None);
        assert_eq!(name, "untitled.pix");
    }
}
