use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc,Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration,Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow};
use tokio::sync::oneshot;

struct Pending {
    sender: String,
    reply: oneshot::Sender<Result<Value, String>>,
}
struct Transfer { bytes:Vec<u8>, receiver:Option<String>, created:Instant }

pub struct Editor {
    pub home: Option<String>,
    pub allow_close: bool,
}

#[derive(Default)]
pub(crate) struct ProjectOwners {
    paths: HashMap<String, (String, String)>,
}

impl ProjectOwners {
    pub(crate) fn owner(&self, path: &str) -> Option<&(String, String)> {
        self.paths.get(&crate::files::key(path))
    }

    pub(crate) fn claim(&mut self, path: &str, window: &str, id: &str) -> Option<String> {
        let previous = self.release(window, id);
        let path = crate::files::key(path);
        let different = previous.filter(|old| old != &path);
        self.paths.insert(path, (window.into(), id.into()));
        different
    }

    pub(crate) fn release(&mut self, window: &str, id: &str) -> Option<String> {
        let path = self.paths.iter().find(|(_, (owner, document))| owner == window && document == id)?.0.clone();
        self.paths.remove(&path);
        Some(path)
    }

    pub(crate) fn paths_for(&self, window: &str) -> Vec<String> {
        self.paths.iter().filter(|(_, (owner, _))| owner == window).map(|(path, _)| path.clone()).collect()
    }

    pub(crate) fn check_save(&self, path: &str, window: &str, id: Option<&str>) -> Result<(), String> {
        if self.owner(path).is_some_and(|(owner, document)| owner != window || id.is_some_and(|id| id != document)) {
            return Err("文件已在其他标签或窗口打开，请先切换到该项目".into());
        }
        Ok(())
    }

    fn has_export_target(&self, path: &Path) -> io::Result<bool> {
        let canonical = crate::files::canonical_target(path)?;
        Ok(self.owner(&crate::files::path_text(&canonical)).is_some())
    }

    pub(crate) fn check_export(&self, path: &Path) -> io::Result<()> {
        if self.has_export_target(path)? {
            return Err(io::Error::other("导出目标已在编辑器中打开，请选择其他文件"));
        }
        Ok(())
    }

    pub(crate) fn separate_export_target(&self, target: PathBuf) -> io::Result<PathBuf> {
        if !self.has_export_target(&target)? {
            return Ok(target);
        }
        let stem = crate::formats::safe_base(&target.file_stem().unwrap_or_default().to_string_lossy());
        let extension = target.extension().unwrap_or_default().to_string_lossy();
        for index in 1.. {
            let suffix = if index == 1 { "export".into() } else { format!("export-{index}") };
            let candidate = target.with_file_name(format!("{stem}-{suffix}.{extension}"));
            match fs::symlink_metadata(&candidate) {
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    if !self.has_export_target(&candidate)? {
                        return Ok(candidate);
                    }
                }
                Err(error) => return Err(error),
            }
        }
        unreachable!()
    }
}

#[derive(Default)]
pub struct Windows {
    serial: AtomicU64,
    pending: Mutex<HashMap<u64, Pending>>,
    ready: Mutex<HashMap<String, oneshot::Sender<()>>>,
    transfers: Arc<Mutex<HashMap<String,Transfer>>>,
    pub editors: Mutex<HashMap<String, Editor>>,
    pub(crate) projects: Mutex<ProjectOwners>,
}

pub fn event<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    name: &str,
    data: Value,
) -> Result<(), String> {
    window
        .emit_to(
            tauri::EventTarget::WebviewWindow {
                label: window.label().into(),
            },
            "desktop:event",
            json!({"name":name,"data":data}),
        )
        .map_err(|error| error.to_string())
}

impl Windows {
    pub fn put_transfer(&self,source:&str,request_id:u64,bytes:&[u8])->Result<Value,String>{
        if self.pending.lock().unwrap().get(&request_id).is_none_or(|pending|pending.sender!=source){return Err("文档传输请求已失效".into());}
        let mut transfers=self.transfers.lock().unwrap();transfers.retain(|_,value|value.created.elapsed()<Duration::from_secs(60));
        let token=uuid::Uuid::new_v4().to_string();transfers.insert(token.clone(),Transfer{bytes:bytes.to_vec(),receiver:None,created:Instant::now()});
        let expires=token.clone();let store=Arc::clone(&self.transfers);
        tauri::async_runtime::spawn(async move{tokio::time::sleep(Duration::from_secs(60)).await;store.lock().unwrap().remove(&expires);});
        Ok(json!({"$binary":token}))
    }

    fn grant_transfers(&self,receiver:&str,value:&Value)->Result<(),String>{
        if let Some(token)=value["$binary"].as_str(){
            let mut transfers=self.transfers.lock().unwrap();let transfer=transfers.get_mut(token).ok_or("文档传输已过期")?;
            if transfer.created.elapsed()>=Duration::from_secs(60){return Err("文档传输已过期".into());}
            transfer.receiver=Some(receiver.into());
        }else if let Some(array)=value.as_array(){for value in array{self.grant_transfers(receiver,value)?;}}
        else if let Some(object)=value.as_object(){for value in object.values(){self.grant_transfers(receiver,value)?;}}
        Ok(())
    }

    pub fn take_transfer(&self,receiver:&str,token:&str)->Result<Vec<u8>,String>{
        let mut transfers=self.transfers.lock().unwrap();
        let transfer=transfers.get(token).ok_or("文档传输已失效")?;
        if transfer.receiver.as_deref()!=Some(receiver)||transfer.created.elapsed()>=Duration::from_secs(60){return Err("文档传输目标不匹配或已过期".into());}
        Ok(transfers.remove(token).unwrap().bytes)
    }

    pub async fn request(
        &self,
        window: &WebviewWindow,
        operation: &str,
        data: Value,
    ) -> Result<Value, String> {
        if operation=="adopt"{self.grant_transfers(window.label(),&data)?;}
        let id = self.serial.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(
            id,
            Pending {
                sender: window.label().into(),
                reply: sender,
            },
        );
        if let Err(error) = event(
            window,
            "editor:request",
            json!({"requestId":id,"operation":operation,"data":data}),
        ) {
            self.pending.lock().unwrap().remove(&id);
            return Err(error);
        }
        let result = tokio::time::timeout(Duration::from_secs(30), receiver).await;
        self.pending.lock().unwrap().remove(&id);
        result
            .map_err(|_| "文档窗口响应超时".to_string())?
            .map_err(|_| "文档窗口已关闭".to_string())?
    }

    pub fn reply(&self, window: &str, reply: &Value) -> Result<(), String> {
        let id = reply["requestId"].as_u64().ok_or("文档请求编号无效")?;
        let mut pending = self.pending.lock().unwrap();
        if pending.get(&id).is_none_or(|entry| entry.sender != window) {
            return Err("文档请求已结束或来源不匹配".into());
        }
        let entry = pending.remove(&id).unwrap();
        let result = if let Some(error) = reply["error"].as_str() {
            Err(error.into())
        } else {
            Ok(reply["result"].clone())
        };
        let _ = entry.reply.send(result);
        Ok(())
    }

    pub fn mark_ready(&self, label: &str) {
        if let Some(sender) = self.ready.lock().unwrap().remove(label) {
            let _ = sender.send(());
        }
    }

    pub(crate) fn move_projects(&self, source: &str, target: &str, id: Option<&str>) {
        for (owner, document) in self.projects.lock().unwrap().paths.values_mut() {
            if owner == source && id.is_none_or(|id| document == id) {
                *owner = target.into();
            }
        }
    }

    pub fn destroyed(&self, label: &str) {
        self.editors.lock().unwrap().remove(label);
        self.projects.lock().unwrap().paths.retain(|_, (owner, _)| owner != label);
        self.ready.lock().unwrap().remove(label);
        self.pending
            .lock()
            .unwrap()
            .retain(|_, entry| entry.sender != label);
    }

    pub async fn create(&self, app: &AppHandle, home: &str) -> Result<WebviewWindow, String> {
        let label = format!("editor-{}", uuid::Uuid::new_v4());
        let (sender, receiver) = oneshot::channel();
        self.ready.lock().unwrap().insert(label.clone(), sender);
        self.editors.lock().unwrap().insert(
            label.clone(),
            Editor {
                home: Some(home.into()),
                allow_close: false,
            },
        );
        let window = match build_editor(app, &label) {
            Ok(window) => window,
            Err(error) => {
                self.destroyed(&label);
                return Err(error.to_string());
            }
        };
        if !matches!(
            tokio::time::timeout(Duration::from_secs(30), receiver).await,
            Ok(Ok(()))
        ) {
            self.allow_close(&label);
            let _ = window.destroy();
            return Err("新文档窗口启动超时".into());
        }
        Ok(window)
    }

    pub fn allow_close(&self, label: &str) {
        if let Some(editor) = self.editors.lock().unwrap().get_mut(label) {
            editor.allow_close = true;
        }
    }

    pub async fn remove_document(&self, window: &WebviewWindow, id: Value, transfer: &str) -> Result<(), String> {
        let detached = self
            .editors
            .lock()
            .unwrap()
            .get(window.label())
            .is_some_and(|editor| editor.home.is_some());
        let result = self
            .request(window, "remove", json!({"id":id,"keepWindow":!detached,"transfer":transfer}))
            .await?;
        if detached && result["empty"] == true {
            self.allow_close(window.label());
            window.close().map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub async fn close(&self, app: &AppHandle, label: &str) -> Result<(), String> {
        let window = app.get_webview_window(label).ok_or("窗口已关闭")?;
        let target = {
            let editors = self.editors.lock().unwrap();
            editors
                .get(label)
                .and_then(|editor| editor.home.as_ref())
                .and_then(|home| {
                    if editors.contains_key(home) {
                        Some(home.clone())
                    } else {
                        editors
                            .keys()
                            .find(|other| other.as_str() != label)
                            .cloned()
                    }
                })
        };
        if let Some(target) = target.and_then(|target| app.get_webview_window(&target)) {
            let transfer = uuid::Uuid::new_v4().to_string();
            let result = async {
                let states = self.request(&window, "take-all", json!({"transfer":transfer})).await?;
                self.request(&target, "adopt", json!({"states":states})).await?;
                self.move_projects(label, target.label(), None);
                self.allow_close(label);
                window.close().map_err(|error| error.to_string())
            }.await;
            if result.is_err() {
                let _ = event(&window, "project:transfer-end", json!(transfer));
            }
            result?;
        } else {
            event(&window, "command", json!("request-close"))?;
        }
        Ok(())
    }

    pub async fn confirm_all(&self, app: &AppHandle) -> Result<bool, String> {
        let mut labels: Vec<String> = self.editors.lock().unwrap().keys().cloned().collect();
        labels.sort_by_key(|label| (label != "main", label.clone()));
        for label in &labels {
            if let Some(window) = app.get_webview_window(label) {
                if self.request(&window, "close-check", json!({})).await? != true {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    pub async fn quit(&self, app: &AppHandle) -> Result<bool, String> {
        if !self.confirm_all(app).await? {
            return Ok(false);
        }
        let labels: Vec<String> = self.editors.lock().unwrap().keys().cloned().collect();
        for label in labels {
            self.allow_close(&label);
            if let Some(window) = app.get_webview_window(&label) {
                window.close().map_err(|e| e.to_string())?;
            }
        }
        Ok(true)
    }
}

#[cfg(target_os = "linux")]
fn register_file_drop(window: &WebviewWindow, editor: &str) {
    let app = window.app_handle().clone();
    let editor = editor.to_owned();
    let source = window.label().to_owned();
    window.on_window_event(move |event_type| {
        if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position, .. }) = event_type
            && let Some(window) = app.get_webview_window(&editor)
        {
            // WebKitGTK reports widget coordinates in GTK logical pixels.
            if let Err(error) = event(&window, "file:drop", json!({
                "source": source, "paths": paths, "x": position.x, "y": position.y,
            })) {
                eprintln!("无法处理拖入文件：{error}");
            }
        }
    });
}

pub fn build_editor(app: &AppHandle, label: &str) -> tauri::Result<WebviewWindow> {
    let handle = app.clone();
    #[cfg(target_os = "linux")]
    let editor = label.to_owned();
    let builder = tauri::WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("MinePix")
        .inner_size(1440.0, 960.0)
        .min_inner_size(1000.0, 700.0)
        .decorations(false);
    #[cfg(not(target_os = "linux"))]
    let builder = builder.disable_drag_drop_handler();
    let window = builder.on_new_window(move |url, features| {
            let local = url.path() == "/panel.html"
                && ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                    || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
                    || (cfg!(debug_assertions)
                        && url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(14200)));
            if !local {
                return tauri::webview::NewWindowResponse::Deny;
            }
            let Some(id) = url.query_pairs().find(|(key, _)| key == "id")
                .and_then(|(_, value)| uuid::Uuid::parse_str(&value).ok()) else {
                return tauri::webview::NewWindowResponse::Deny;
            };
            let panel = tauri::WebviewWindowBuilder::new(
                &handle,
                format!("panel-{id}"),
                WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .window_features(features)
            .decorations(false);
            #[cfg(not(target_os = "linux"))]
            let panel = panel.disable_drag_drop_handler();
            match panel
            .min_inner_size(260.0, 200.0)
            .on_document_title_changed(|window, title| {
                let _ = window.set_title(&title);
            })
            .build()
            .and_then(|window| {
                crate::drop_paths::register(&window)?;
                crate::window_dpi::register(&window)?;
                #[cfg(target_os = "linux")]
                register_file_drop(&window, &editor);
                Ok(window)
            })
            {
                Ok(window) => tauri::webview::NewWindowResponse::Create { window },
                Err(error) => {
                    eprintln!("无法打开面板窗口：{error}");
                    tauri::webview::NewWindowResponse::Deny
                }
            }
        })
        .build()?;
    crate::drop_paths::register(&window)?;
    crate::window_dpi::register(&window)?;
    #[cfg(target_os = "linux")]
    register_file_drop(&window, label);
    let handle = app.clone();
    let label = label.to_string();
    window.on_window_event(move |event| {
        let state = handle.state::<crate::Backend>();
        match event {
            tauri::WindowEvent::Focused(true) => crate::screen_color_shortcut::focus(&handle, &label),
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let allowed = state
                    .windows
                    .editors
                    .lock()
                    .unwrap()
                    .get(&label)
                    .is_some_and(|editor| editor.allow_close);
                if !allowed {
                    api.prevent_close();
                    let app = handle.clone();
                    let label = label.clone();
                    tauri::async_runtime::spawn(async move {
                        let state = app.state::<crate::Backend>();
                        if let Err(error) = state.windows.close(&app, &label).await {
                            if let Some(window) = app.get_webview_window(&label) {
                                let _ =
                                    crate::windows::event(&window, "editor:error", json!(error));
                            }
                        }
                    });
                }
            }
            tauri::WindowEvent::Destroyed => {
                state.gif_exports.lock().unwrap().remove(&label);
                {
                    let projects = state.windows.projects.lock().unwrap();
                    let mut files = state.files.lock().unwrap();
                    for path in projects.paths_for(&label) {
                        files.forget_project(&path);
                    }
                }
                state.windows.destroyed(&label);
                if state.windows.editors.lock().unwrap().is_empty() {
                    if let Some(overlay) = handle.get_webview_window("screen-capture") {
                        let _ = overlay.destroy();
                    }
                    handle.exit(0);
                }
                state.files.lock().unwrap().active.remove(&label);
                state.dirty.lock().unwrap().remove(&label);
            }
            _ => (),
        }
    });
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_to_an_open_file_uses_a_free_suffix_or_rejects_the_explicit_path() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("sprite.png");
        fs::write(&source, b"original").unwrap();
        fs::write(root.path().join("sprite-export.png"), b"existing export").unwrap();
        let mut projects = ProjectOwners::default();
        projects.claim(&crate::files::path_text(&fs::canonicalize(&source).unwrap()), "main", "sprite");
        assert!(projects.check_export(&source).is_err());
        assert_eq!(projects.separate_export_target(source).unwrap(), root.path().join("sprite-export-2.png"));
    }

    #[test]
    fn projects_keep_their_owner_on_moves_and_reject_conflicting_saves() {
        let windows = Windows::default();
        windows.projects.lock().unwrap().claim("/work/a.pix", "main", "a");
        windows.move_projects("main", "child", Some("a"));
        {
            let mut projects = windows.projects.lock().unwrap();
            assert!(projects.check_save("/work/a.pix", "main", Some("a")).is_err());
            assert!(projects.check_save("/work/a.pix", "child", Some("other")).is_err());
            assert!(projects.check_save("/work/a.pix", "child", Some("a")).is_ok());
            projects.release("main", "a");
            assert!(projects.owner("/work/a.pix").is_some());
            projects.claim("/work/renamed.pix", "child", "a");
            assert!(projects.owner("/work/a.pix").is_none());
        }
        windows.destroyed("child");
        assert!(windows.projects.lock().unwrap().owner("/work/renamed.pix").is_none());
    }

    #[test]
    fn binary_transfer_requires_live_source_and_granted_destination(){
        let windows=Windows::default();let(sender,_receiver)=oneshot::channel();
        windows.pending.lock().unwrap().insert(7,Pending{sender:"source".into(),reply:sender});
        assert!(windows.put_transfer("other",7,b"pixels").is_err());
        assert!(windows.put_transfer("source",8,b"pixels").is_err());
        let descriptor=windows.put_transfer("source",7,b"pixels").unwrap();let token=descriptor["$binary"].as_str().unwrap();
        assert!(windows.take_transfer("target",token).is_err());
        windows.grant_transfers("target",&json!({"states":[descriptor.clone()]})).unwrap();
        assert!(windows.take_transfer("other",token).is_err());assert_eq!(windows.take_transfer("target",token).unwrap(),b"pixels");
        assert!(windows.take_transfer("target",token).is_err());
    }
}
