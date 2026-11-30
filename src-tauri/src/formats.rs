use crate::{
    storage::{AtomicOutput, check_size, read_file, write_atomic},
    windows::ProjectOwners,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{self, Cursor},
    path::{Path, PathBuf},
    sync::Mutex,
};

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub fn safe_base(name: &str) -> String {
    let mut base = String::new();
    for character in name.chars().take(100) {
        let character = if character.is_control() || "<>:\"/\\|?*".contains(character) { '_' } else { character };
        // Reserve room for paired metadata suffixes and numbered output directories.
        if base.len() + character.len_utf8() > 224 {
            break;
        }
        base.push(character);
    }
    let name = base.trim_end_matches(['.', ' ']);
    if name.is_empty() {
        "animation".into()
    } else {
        name.into()
    }
}

fn sibling(root: &Path, name: &str) -> io::Result<PathBuf> {
    if name.is_empty()
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || name == "."
        || name == ".."
    {
        return Err(invalid("只允许同目录的文件名"));
    }
    let path = fs::canonicalize(root.join(name))?;
    if path.parent() != Some(fs::canonicalize(root)?.as_path()) {
        return Err(invalid("文件引用超出清单目录"));
    }
    Ok(path)
}

pub fn png_size(bytes: &[u8]) -> io::Result<(u32, u32)> {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" || &bytes[12..16] != b"IHDR" {
        return Err(invalid("不是有效的 PNG 图像"));
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if width == 0 || height == 0 {
        return Err(invalid("PNG 尺寸无效"));
    }
    Ok((width, height))
}

pub fn png_rgba(bytes: &[u8]) -> io::Result<(u32, u32, Vec<u8>)> {
    let (width, height) = png_size(bytes)?;
    let rgba_len = rgba_size(width, height)?;
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| invalid(&e.to_string()))?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buffer)
        .map_err(|e| invalid(&e.to_string()))?;
    if (info.width, info.height) != (width, height) {
        return Err(invalid("PNG 首帧尺寸与画布不一致"));
    }
    if info.color_type == png::ColorType::Rgba {
        buffer.truncate(info.buffer_size());
        return Ok((width, height, buffer));
    }
    let mut rgba = Vec::with_capacity(rgba_len);
    let bytes = &buffer[..info.buffer_size()];
    match info.color_type {
        png::ColorType::Rgb => {
            for pixel in bytes.chunks_exact(3) {
                rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]);
            }
        }
        png::ColorType::Grayscale => {
            for &gray in bytes {
                rgba.extend_from_slice(&[gray, gray, gray, 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for pixel in bytes.chunks_exact(2) {
                rgba.extend_from_slice(&[pixel[0], pixel[0], pixel[0], pixel[1]]);
            }
        }
        _ => return Err(invalid("PNG 解码后仍为索引像素")),
    }
    Ok((width, height, rgba))
}

fn rgba_size(width: u32, height: u32) -> io::Result<usize> {
    let size = u64::from(width).checked_mul(u64::from(height)).and_then(|n| n.checked_mul(4))
        .filter(|&n| n != 0).ok_or_else(|| invalid("图像尺寸无效"))?;
    check_size(size)?;
    Ok(size as usize)
}

pub fn encode_raster(format: &str, width: u32, height: u32, rgba: &[u8]) -> io::Result<Vec<u8>> {
    if rgba.len() != rgba_size(width, height)? {
        return Err(invalid("RGBA 像素长度与图像尺寸不一致"));
    }
    let mut bytes = Vec::new();
    match format {
        "png" => {
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|e| invalid(&e.to_string()))?;
            writer.write_image_data(rgba).map_err(|e| invalid(&e.to_string()))?;
            writer.finish().map_err(|e| invalid(&e.to_string()))?;
        }
        "webp" => {
            if width > 16384 || height > 16384 {
                return Err(invalid("WebP 图像单边不能超过 16384 像素"));
            }
            image_webp::WebPEncoder::new(&mut bytes)
                .encode(rgba, width, height, image_webp::ColorType::Rgba8)
                .map_err(|e| invalid(&e.to_string()))?;
        }
        _ => return Err(invalid("不支持的图像编码格式")),
    }
    check_size(bytes.len() as u64)?;
    Ok(bytes)
}

pub(crate) fn check_animation(width: u32, height: u32, count: usize) -> io::Result<()> {
    if width == 0
        || height == 0
        || width > 4096
        || height > 4096
        || count == 0
        || count > 256
    {
        return Err(invalid("动画尺寸需为正整数、最多 256 帧、单边 4096"));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDestination {
    pub directory: Option<PathBuf>,
    #[serde(default)]
    pub silent: bool,
    pub file_path: Option<PathBuf>,
    pub folder: Option<PathBuf>,
    pub image_path: Option<PathBuf>,
}

impl ExportDestination {
    pub fn parse(value: Option<&Value>) -> io::Result<Option<Self>> {
        let mut destination = value.filter(|value| !value.is_null())
            .map(|value| serde_json::from_value::<Self>(value.clone()))
            .transpose()?;
        if let Some(value) = destination.as_mut() {
            for path in [&mut value.directory, &mut value.file_path, &mut value.folder, &mut value.image_path].into_iter().flatten() {
                if let Some(text) = path.to_str() {
                    *path = crate::files::native_path(text);
                }
            }
            if value.directory.as_ref().is_some_and(|path| path.as_os_str().is_empty()) {
                value.directory = None;
            }
        }
        if let Some(directory) = destination.as_ref().and_then(|value| value.directory.as_deref()) {
            Self::check_directory(directory)?;
        }
        Ok(destination)
    }

    pub fn check_directory(path: &Path) -> io::Result<()> {
        if !path.is_absolute() || !path.is_dir() {
            return Err(invalid("导出目录无效或不存在"));
        }
        Ok(())
    }

    pub fn file_path(&self) -> io::Result<&Path> {
        let path = self.file_path.as_deref().ok_or_else(|| invalid("缺少静默导出文件路径"))?;
        check_output_file(path)?;
        Ok(path)
    }

    pub fn folder(&self) -> io::Result<&Path> {
        let path = self.folder.as_deref().ok_or_else(|| invalid("缺少静默导出文件夹"))?;
        Self::check_directory(path)?;
        if path.parent().is_none() {
            return Err(invalid("静默导出文件夹不能为根目录"));
        }
        Ok(path)
    }

    pub fn image_path(&self) -> io::Result<&Path> {
        let path = self.image_path.as_deref().ok_or_else(|| invalid("缺少关联 PNG 路径"))?;
        if !path.is_absolute() || !path.is_file() {
            return Err(invalid("关联 PNG 路径无效或不存在"));
        }
        Ok(path)
    }
}

fn check_output_file(path: &Path) -> io::Result<()> {
    if !path.is_absolute() || path.file_name().is_none() || (path.exists() && !path.is_file()) {
        return Err(invalid("导出文件路径无效"));
    }
    ExportDestination::check_directory(path.parent().ok_or_else(|| invalid("导出目录无效"))?)
}

pub fn export_target(destination: Option<&ExportDestination>, name: &str, extension: &str) -> io::Result<Option<PathBuf>> {
    let Some(destination) = destination else { return Ok(None) };
    if destination.silent {
        return Ok(Some(destination.file_path()?.to_path_buf()));
    }
    let Some(directory) = destination.directory.as_deref() else { return Ok(None) };
    if extension.is_empty() || !extension.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(invalid("导出扩展名无效"));
    }
    let target = directory.join(format!("{}.{extension}", safe_base(name)));
    check_output_file(&target)?;
    Ok(Some(target))
}

pub fn export_parent(destination: Option<&ExportDestination>) -> io::Result<Option<PathBuf>> {
    let Some(destination) = destination else { return Ok(None) };
    if destination.silent {
        return Ok(Some(destination.folder()?.parent().unwrap().to_path_buf()));
    }
    Ok(destination.directory.clone())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationFrame {
    pub duration: u16,
    #[serde(default)]
    pub rgba: Vec<u8>,
    #[serde(default)]
    pub png: String,
    #[serde(skip)]
    pub png_bytes:Vec<u8>,
    pub source_index: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationOptions {
    pub width: u32,
    pub height: u32,
    pub frames: Vec<AnimationFrame>,
    #[serde(default = "default_colors")]
    pub colors: usize,
    #[serde(default = "default_threshold")]
    pub threshold: u8,
    #[serde(default = "default_alpha")]
    pub alpha_mode: String,
    #[serde(default = "default_matte")]
    pub matte: String,
    #[serde(default = "default_loop", rename = "loop")]
    pub looping: bool,
    #[serde(default)]
    pub tags: Vec<Value>,
    #[serde(default)]
    pub name: String,
    pub destination: Option<ExportDestination>,
}

fn default_colors() -> usize {
    256
}
fn default_threshold() -> u8 {
    127
}
fn default_alpha() -> String {
    "threshold".into()
}
fn default_matte() -> String {
    "#ffffff".into()
}
fn default_loop() -> bool {
    true
}

fn check_gif_import_budget(bytes: &[u8]) -> io::Result<()> {
    let mut options = gif::DecodeOptions::new();
    options.skip_frame_decoding(true);
    options.check_frame_consistency(true);
    let mut decoder = options.read_info(Cursor::new(bytes)).map_err(|error| invalid(&error.to_string()))?;
    let mut minimum_bytes = 0;
    let mut count = 0;
    while let Some(frame) = decoder.next_frame_info().map_err(|error| invalid(&error.to_string()))? {
        count += 1;
        if count > 256 {
            return Err(invalid("GIF 导入最多 256 帧"));
        }
        // An opaque rectangle cannot disappear when the composited frame is cropped.
        if frame.transparent.is_none() {
            minimum_bytes += u64::from(frame.width) * u64::from(frame.height) * 4;
            check_gif_pixel_budget(minimum_bytes)?;
        }
    }
    Ok(())
}

fn check_gif_pixel_budget(bytes: u64) -> io::Result<()> {
    if bytes >= crate::storage::MAX_FILE_BYTES {
        return Err(invalid("GIF 解码像素和元数据超过 512 MiB 限制"));
    }
    Ok(())
}

pub(crate) fn decode_gif_transfer(bytes: &[u8]) -> io::Result<Vec<u8>> {
    check_size(bytes.len() as u64)?;
    check_gif_import_budget(bytes)?;
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::RGBA);
    options.check_frame_consistency(true);
    let mut decoder = options.read_info(Cursor::new(bytes)).map_err(|error| invalid(&error.to_string()))?;
    let width = usize::from(decoder.width());
    let height = usize::from(decoder.height());
    let frame_bytes = width * height * 4;
    if frame_bytes == 0 {
        return Err(invalid("GIF 画布尺寸无效"));
    }
    check_size(frame_bytes as u64)?;
    let mut canvas = vec![0u8; frame_bytes];
    let mut frames = Vec::new();
    let mut planes = Vec::new();
    let mut adjusted = 0;
    let mut total = 0;
    while let Some(frame) = decoder.read_next_frame().map_err(|error| invalid(&error.to_string()))? {
        let index = frames.len();
        if index == 256 {
            return Err(invalid("GIF 导入最多 256 帧"));
        }
        let restore = (frame.dispose == gif::DisposalMethod::Previous).then(|| canvas.clone());
        let stride = usize::from(frame.width) * 4;
        if stride == 0 || frame.height == 0 {
            return Err(invalid("GIF 子图像超出逻辑画布"));
        }
        let top = usize::from(frame.top);
        let left = usize::from(frame.left);
        for (y, row) in frame.buffer.chunks_exact(stride).enumerate() {
            let start = ((top + y) * width + left) * 4;
            for (src, dst) in row.chunks_exact(4).zip(canvas[start..start + stride].chunks_exact_mut(4)) {
                if src[3] != 0 {
                    dst.copy_from_slice(src);
                }
            }
        }
        let raw = if frame.delay == 0 { 100 } else { u32::from(frame.delay) * 10 };
        let duration = raw.clamp(20, 10_000);
        adjusted += usize::from(duration != raw);
        // Transparent pixels outside a cel are implicit in the project model.
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (width, height, 0, 0);
        for (y, row) in canvas.chunks_exact(width * 4).enumerate() {
            let mut pixels = row.chunks_exact(4);
            if let Some(first) = pixels.clone().position(|pixel| pixel[3] != 0) {
                let last = pixels.rposition(|pixel| pixel[3] != 0).unwrap();
                min_x = min_x.min(first);
                max_x = max_x.max(last + 1);
                min_y = min_y.min(y);
                max_y = y + 1;
            }
        }
        if max_y == 0 {
            (min_x, min_y, max_x, max_y) = (0, 0, 1, 1);
        }
        let cropped_width = max_x - min_x;
        let cropped_height = max_y - min_y;
        let byte_count = cropped_width * cropped_height * 4;
        total += byte_count as u64;
        check_gif_pixel_budget(total)?;
        let mut pixels = Vec::with_capacity(byte_count);
        for y in min_y..max_y {
            let start = (y * width + min_x) * 4;
            for pixel in canvas[start..start + cropped_width * 4].chunks_exact(4) {
                pixels.extend_from_slice(&[pixel[3], pixel[2], pixel[1], pixel[0]]);
            }
        }
        let mut metadata = json!({"duration":duration,"cels":[null]});
        if cropped_width != width || cropped_height != height {
            metadata["celProperties"] = json!({"1":{"x":min_x,"y":min_y,"width":cropped_width,"height":cropped_height,"opacity":100}});
        }
        frames.push(metadata);
        planes.push(crate::project::ReadPlane { path: format!("/frames/{index}/cels/0"), kind: "u32", bytes: pixels });
        if let Some(previous) = restore {
            canvas = previous;
        } else if frame.dispose == gif::DisposalMethod::Background {
            for y in top..top + usize::from(frame.height) {
                let start = (y * width + left) * 4;
                canvas[start..start + stride].fill(0);
            }
        }
    }
    if frames.is_empty() {
        return Err(invalid("GIF 缺少完整图像或结束标记"));
    }
    crate::project::raw_document_read_transfer(
        json!({"format":"pixel-studio","width":width,"height":height,"frames":frames}),
        planes,
        json!({"adjusted":adjusted}),
    )
}

struct GifEncoder<W: std::io::Write> {
    encoder: gif::Encoder<W>,
    width: u16,
    height: u16,
    colors: usize,
    threshold: u8,
    transparent: bool,
    matte: u32,
    elapsed: u32,
    written: u32,
}

impl<W: std::io::Write> GifEncoder<W> {
    fn new(output: W, options: &AnimationOptions, count: usize) -> io::Result<Self> {
        check_animation(options.width, options.height, count)?;
        if !(2..=256).contains(&options.colors)
            || !["threshold", "matte"].contains(&options.alpha_mode.as_str())
        {
            return Err(invalid("GIF 色数或透明度设置无效"));
        }
        let matte = u32::from_str_radix(
            options
                .matte
                .strip_prefix('#')
                .filter(|value| value.len() == 6)
                .ok_or_else(|| invalid("GIF 背景色无效"))?,
            16,
        )
        .map_err(|_| invalid("GIF 背景色无效"))?;
        let transparent = options.alpha_mode == "threshold";
        let width = options.width as u16;
        let height = options.height as u16;
        let mut encoder = gif::Encoder::new(output, width, height, &[])
            .map_err(|error| invalid(&error.to_string()))?;
        if options.looping {
            encoder.set_repeat(gif::Repeat::Infinite).map_err(|error| invalid(&error.to_string()))?;
        }
        Ok(Self {
            encoder, width, height, colors: options.colors, threshold: options.threshold,
            transparent, matte, elapsed: 0, written: 0,
        })
    }

    fn append(&mut self, pixels: &[u8], duration: u16) -> io::Result<()> {
        if !(20..=10000).contains(&duration)
            || pixels.len() != usize::from(self.width) * usize::from(self.height) * 4
        {
            return Err(invalid("GIF 帧时长或像素尺寸无效"));
        }
        let mut rgba = pixels.to_vec();
        let transparent = self.transparent;
        let limit = self.colors - usize::from(transparent);
        let mut unique = HashMap::new();
        let mut palette = Vec::new();
        let mut exact = true;
        for pixel in rgba.chunks_exact_mut(4) {
            if transparent && pixel[3] <= self.threshold {
                pixel[3] = 0;
                continue;
            }
            if !transparent {
                let alpha = f32::from(pixel[3]) / 255.0;
                for (index, shift) in [16, 8, 0].into_iter().enumerate() {
                    pixel[index] = (f32::from(pixel[index]) * alpha
                        + ((self.matte >> shift) & 255) as f32 * (1.0 - alpha))
                        .round() as u8;
                }
            }
            pixel[3] = 255;
            let rgb = [pixel[0], pixel[1], pixel[2]];
            if exact && !unique.contains_key(&rgb) {
                unique.insert(rgb, unique.len());
                palette.extend_from_slice(&rgb);
                exact = unique.len() <= limit;
            }
        }
        let mut indices = vec![0u8; rgba.len() / 4];
        let offset = usize::from(transparent);
        if exact {
            for (index, pixel) in rgba.chunks_exact(4).enumerate() {
                if pixel[3] != 0 {
                    indices[index] = (unique[&[pixel[0], pixel[1], pixel[2]]] + offset) as u8;
                }
            }
        } else {
            // NeuQuant requires at least two entries. Keep only the requested number afterward.
            let visible: Vec<_> = rgba.chunks_exact(4).filter(|pixel| pixel[3] != 0).flatten().copied().collect();
            let quantizer = color_quant::NeuQuant::new(10, limit.max(2), &visible);
            palette = quantizer.color_map_rgb();
            palette.truncate(limit * 3);
            for (index, pixel) in rgba.chunks_exact(4).enumerate() {
                if pixel[3] == 0 {
                    continue;
                }
                let mapped = quantizer.index_of(pixel).min(limit - 1);
                indices[index] = (mapped + offset) as u8;
            }
        }
        if transparent {
            palette.splice(0..0, [0, 0, 0]);
        }
        while palette.len() < 6 {
            palette.extend_from_slice(&[0, 0, 0]);
        }
        self.elapsed += u32::from(duration);
        let rounded = (self.elapsed + 5) / 10;
        let delay = rounded - self.written;
        self.written = rounded;
        let encoded = gif::Frame {
            width: self.width,
            height: self.height,
            delay: delay as u16,
            dispose: gif::DisposalMethod::Background,
            transparent: transparent.then_some(0),
            palette: Some(palette),
            buffer: std::borrow::Cow::Owned(indices),
            ..Default::default()
        };
        self.encoder.write_frame(&encoded).map_err(|error| invalid(&error.to_string()))
    }

    fn finish(self) -> io::Result<W> {
        self.encoder.into_inner()
    }
}

pub fn encode_gif(options: &AnimationOptions) -> io::Result<Vec<u8>> {
    let mut encoder = GifEncoder::new(Vec::new(), options, options.frames.len())?;
    for frame in &options.frames {
        encoder.append(&frame.rgba, frame.duration)?;
    }
    let output = encoder.finish()?;
    check_size(output.len() as u64)?;
    Ok(output)
}

pub(crate) struct GifExport {
    encoder: GifEncoder<std::io::BufWriter<fs::File>>,
    output: AtomicOutput,
    target: PathBuf,
    remaining: usize,
    count: usize,
}

impl GifExport {
    pub(crate) fn create(target: PathBuf, options: &AnimationOptions, count: usize) -> io::Result<Self> {
        let (output, file) = AtomicOutput::create(&target)?;
        let encoder = GifEncoder::new(std::io::BufWriter::new(file), options, count)?;
        Ok(Self { encoder, output, target, remaining: count, count })
    }

    pub(crate) fn append(&mut self, rgba: &[u8], duration: u16) -> io::Result<()> {
        if self.remaining == 0 {
            return Err(invalid("GIF 帧数超出声明范围"));
        }
        self.encoder.append(rgba, duration)?;
        let writer = self.encoder.encoder.get_ref();
        check_size(writer.get_ref().metadata()?.len() + writer.buffer().len() as u64)?;
        self.remaining -= 1;
        Ok(())
    }

    pub(crate) fn target(&self) -> &Path { &self.target }

    pub(crate) fn finish(self) -> io::Result<Value> {
        if self.remaining != 0 {
            return Err(invalid("GIF 导出缺少帧"));
        }
        let file = self.encoder.finish()?.into_inner().map_err(|error| error.into_error())?;
        self.output.commit(file)?;
        Ok(json!({"filePath":crate::files::path_text(&self.target),"directory":self.target.parent().map(crate::files::path_text),"count":self.count}))
    }
}

fn replace_folder_files(
    folder: &Path,
    files: &[(String, Vec<u8>)],
    stale_frames: &[PathBuf],
) -> io::Result<()> {
    let stage = folder.join(format!(".minepix-export-{}", uuid::Uuid::new_v4()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&stage)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(&stage)?;

    let mut changes = Vec::new();
    let result = (|| {
        let incoming = stage.join("new");
        let backups = stage.join("old");
        fs::create_dir(&incoming)?;
        fs::create_dir(&backups)?;
        for (name, data) in files {
            let target = folder.join(name);
            check_output_file(&target)?;
            let staged = incoming.join(name);
            write_atomic(&staged, data)?;
            #[cfg(unix)]
            {
                let file = fs::File::open(&staged)?;
                crate::storage::preserve_permissions(&file, &target)?;
                file.sync_all()?;
            }
        }

        let mut replace = |target: PathBuf, staged: Option<PathBuf>| -> io::Result<()> {
            let backup = backups.join(target.file_name().unwrap());
            let original = match fs::symlink_metadata(&target) {
                Ok(metadata) if metadata.is_file() || metadata.is_symlink() => {
                    fs::rename(&target, &backup)?;
                    Some(backup)
                }
                Ok(_) => return Err(invalid("导出文件路径无效")),
                Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                Err(error) => return Err(error),
            };
            changes.push((target, original, false));
            if let Some(backup) = &changes.last().unwrap().1 {
                let metadata = fs::symlink_metadata(backup)?;
                if !metadata.is_file() && !metadata.is_symlink() {
                    return Err(invalid("导出文件路径无效"));
                }
            }
            if let Some(staged) = staged {
                let (target, _, installed) = changes.last_mut().unwrap();
                fs::rename(staged, target)?;
                *installed = true;
            }
            Ok(())
        };

        for (name, _) in files {
            if name == "animation.json" {
                for path in stale_frames {
                    replace(path.clone(), None)?;
                }
            }
            replace(folder.join(name), Some(incoming.join(name)))?;
        }
        Ok(())
    })();

    if let Err(error) = result {
        let mut rollback_error = None;
        for (target, backup, installed) in changes.into_iter().rev() {
            let restored = if let Some(backup) = backup {
                fs::rename(backup, &target)
            } else if installed {
                fs::remove_file(&target)
            } else {
                Ok(())
            };
            if let Err(error) = restored {
                rollback_error = Some(error);
            }
        }
        if let Some(rollback_error) = rollback_error {
            return Err(io::Error::other(format!(
                "{error}；恢复旧文件失败：{rollback_error}。备份目录 {}", stage.display()
            )));
        }
        let _ = fs::remove_dir_all(stage);
        return Err(error);
    }
    if let Err(error) = fs::remove_dir_all(&stage) {
        eprintln!("无法清理导出备份 {}：{error}", stage.display());
    }
    Ok(())
}

fn output_folder(
    parent: &Path,
    base: &str,
    files: &[(String, Vec<u8>)],
    destination: Option<&ExportDestination>,
    cleanup_sequence: bool,
    projects: &Mutex<ProjectOwners>,
) -> io::Result<PathBuf> {
    check_size(files.iter().map(|(_, bytes)| bytes.len() as u64).sum())?;
    if let Some(directory) = destination.and_then(|value| value.directory.as_deref()) {
        ExportDestination::check_directory(directory)?;
    }
    for (name, _) in files {
        if Path::new(name).file_name().is_none_or(|value| value != name.as_str())
            || name.contains(['/', '\\'])
            || name.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
        {
            return Err(invalid("导出文件名无效"));
        }
    }
    if let Some(destination) = destination.filter(|value| value.silent) {
        let folder = destination.folder()?;
        let projects = projects.lock().unwrap();
        let stale_frames = if cleanup_sequence { obsolete_sequence_frames(folder, files) } else { Vec::new() };
        for (name, _) in files {
            projects.check_export(&folder.join(name))?;
        }
        for path in &stale_frames {
            projects.check_export(path)?;
        }
        replace_folder_files(folder, files, &stale_frames)?;
        return Ok(folder.to_path_buf());
    }
    let mut folder = parent.join(base);
    let mut suffix = 1;
    while folder.exists() {
        folder = parent.join(format!("{base}-{suffix}"));
        suffix += 1;
    }
    let staging = parent.join(format!(".minepix-export-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging)?;
    let result = (|| {
        for (name, data) in files {
            write_atomic(&staging.join(name), data)?;
        }
        fs::rename(&staging, &folder)?;
        Ok(folder)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

fn obsolete_sequence_frames(folder: &Path, current: &[(String, Vec<u8>)]) -> Vec<PathBuf> {
    let Ok(bytes) = read_file(&folder.join("animation.json")) else { return Vec::new() };
    let Ok(manifest) = serde_json::from_slice::<Value>(&bytes) else { return Vec::new() };
    if manifest["format"] != "pixel-studio-png-sequence" || manifest["version"] != 1 {
        return Vec::new();
    }
    let Some(entries) = manifest["frames"].as_array().filter(|entries| !entries.is_empty() && entries.len() <= 256)
    else { return Vec::new() };
    let Some(base) = entries[0]["file"].as_str().and_then(|file| file.strip_suffix("-0001.png"))
    else { return Vec::new() };
    if entries.iter().enumerate().any(|(index, entry)| entry["file"] != format!("{base}-{:04}.png", index + 1)) {
        return Vec::new();
    }
    entries.iter().filter_map(|entry| {
        let name = entry["file"].as_str()?;
        if current.iter().any(|(file, _)| crate::files::key(file) == crate::files::key(name)) {
            return None;
        }
        sibling(folder, name).ok()?;
        let path = folder.join(name);
        fs::symlink_metadata(&path).ok()?.file_type().is_file().then_some(path)
    }).collect()
}

#[cfg(test)]
fn export_sequence(parent: &Path, options: &AnimationOptions) -> io::Result<Value> {
    export_sequence_checked(parent, options, &Mutex::default())
}
pub fn export_sequence_checked(parent: &Path, options: &AnimationOptions, projects: &Mutex<ProjectOwners>) -> io::Result<Value> {
    check_animation(options.width, options.height, options.frames.len())?;
    let base = safe_base(&options.name);
    let mut entries = Vec::new();
    let mut files = Vec::new();
    for (index, frame) in options.frames.iter().enumerate() {
        if !(20..=10000).contains(&frame.duration) {
            return Err(invalid("PNG 序列时长无效"));
        }
        let bytes = if !frame.png_bytes.is_empty(){frame.png_bytes.clone()}else{STANDARD
            .decode(&frame.png)
            .map_err(|_| invalid("PNG 编码无效"))?};
        if png_size(&bytes)? != (options.width, options.height) {
            return Err(invalid("PNG 序列尺寸不一致"));
        }
        let file = format!("{base}-{:04}.png", index + 1);
        entries
            .push(json!({"file":file,"duration":frame.duration,"sourceIndex":frame.source_index}));
        files.push((file, bytes));
    }
    files.push(("animation.json".into(), serde_json::to_vec_pretty(&json!({"format":"pixel-studio-png-sequence","version":1,"width":options.width,"height":options.height,"tags":options.tags,"frames":entries}))?));
    let folder = output_folder(parent, &format!("{base}-frames"), &files, options.destination.as_ref(), true, projects)?;
    Ok(json!({"directory":folder.parent().map(crate::files::path_text),"folder":crate::files::path_text(&folder),"count":options.frames.len()}))
}

pub fn read_sequence(
    paths: &[PathBuf],
    manifest: Option<Value>,
    name: Option<String>,
) -> io::Result<Value> {
    if paths.is_empty() || paths.len() > 256 {
        return Err(invalid("PNG 序列需选择 1–256 张图片"));
    }
    let mut size = None;
    let mut files = Vec::new();
    let mut total = 0u64;
    for path in paths {
        let bytes = read_file(path)?;
        total += bytes.len() as u64;
        check_size(total)?;
        let current = png_size(&bytes)?;
        if size.is_some_and(|previous| previous != current) {
            return Err(invalid("PNG 序列尺寸不一致"));
        }
        size = Some(current);
        check_animation(current.0, current.1, paths.len())?;
        files.push(json!({"name":crate::files::basename(path),"data":STANDARD.encode(bytes)}));
    }
    let (width, height) = size.unwrap();
    if let Some(metadata) = &manifest {
        if metadata["width"] != width || metadata["height"] != height {
            return Err(invalid("PNG 实际尺寸与清单不一致"));
        }
    }
    Ok(
        json!({"type":"sequence","width":width,"height":height,"files":files,"manifest":manifest,"name":name.unwrap_or_else(|| paths[0].file_stem().unwrap_or_default().to_string_lossy().into_owned())}),
    )
}

pub fn read_sequence_manifest(path: &Path) -> io::Result<Value> {
    let metadata: Value = serde_json::from_slice(&read_file(path)?)?;
    if metadata["format"] != "pixel-studio-png-sequence" || metadata["version"] != 1 {
        return Err(invalid("PNG 序列清单无效"));
    }
    let frames = metadata["frames"]
        .as_array()
        .ok_or_else(|| invalid("序列缺少帧列表"))?;
    let root = path.parent().ok_or_else(|| invalid("清单路径无效"))?;
    let mut paths = Vec::new();
    for frame in frames {
        let duration = frame["duration"]
            .as_u64()
            .ok_or_else(|| invalid("帧时长无效"))?;
        if !(20..=10000).contains(&duration) {
            return Err(invalid("帧时长无效"));
        }
        let name = frame["file"]
            .as_str()
            .ok_or_else(|| invalid("PNG 文件名无效"))?;
        if !name.to_lowercase().ends_with(".png") {
            return Err(invalid("序列仅接受 PNG"));
        }
        paths.push(sibling(root, name)?);
    }
    read_sequence(&paths, Some(metadata), Some(crate::files::basename(root)))
}

pub fn read_sheet_manifest(path: &Path) -> io::Result<Value> {
    let bytes = read_file(path)?;
    let metadata: Value = serde_json::from_slice(&bytes)?;
    let name = metadata["image"]
        .as_str()
        .ok_or_else(|| invalid("清单缺少图片文件名"))?;
    if !name.to_lowercase().ends_with(".png") {
        return Err(invalid("图集图片必须为 PNG"));
    }
    let png = read_file(&sibling(
        path.parent().ok_or_else(|| invalid("清单路径无效"))?,
        name,
    )?)?;
    check_size((bytes.len() + png.len()) as u64)?;
    let (width, height) = png_size(&png)?;
    if metadata["size"]["w"] != width || metadata["size"]["h"] != height {
        return Err(invalid("PNG 尺寸与图集清单不一致"));
    }
    Ok(
        json!({"type":"sheet-manifest","name":path.file_stem().unwrap_or_default().to_string_lossy(),"metadata":metadata,"data":STANDARD.encode(png)}),
    )
}

#[cfg(test)]
pub fn export_sheet(parent: &Path, options: &Value) -> io::Result<Value> {
    export_sheet_bytes(parent,options,None, &Mutex::default())
}
pub fn export_sheet_bytes(parent:&Path,options:&Value,png:Option<&[u8]>,projects:&Mutex<ProjectOwners>)->io::Result<Value>{
    let bytes = if let Some(png)=png{png.to_vec()}else{STANDARD
        .decode(options["png"].as_str().ok_or_else(|| invalid("缺少 PNG"))?)
        .map_err(|_| invalid("PNG 编码无效"))?};
    let (width, height) = png_size(&bytes)?;
    let metadata = &options["metadata"];
    if metadata["size"]["w"] != width || metadata["size"]["h"] != height {
        return Err(invalid("图集尺寸无效"));
    }
    let frames = metadata["frames"]
        .as_array()
        .ok_or_else(|| invalid("图集缺少帧"))?;
    if frames.is_empty() || frames.len() > 256 {
        return Err(invalid("图集帧数无效"));
    }
    for frame in frames {
        let rect = &frame["frame"];
        let read = |key: &str| rect[key].as_u64().ok_or_else(|| invalid("图集帧范围无效"));
        let (x, y, w, h) = (read("x")?, read("y")?, read("w")?, read("h")?);
        if w == 0
            || h == 0
            || x + w > u64::from(width)
            || y + h > u64::from(height)
            || !frame["duration"]
                .as_u64()
                .is_some_and(|v| (20..=10000).contains(&v))
        {
            return Err(invalid("图集帧范围或时长无效"));
        }
    }
    let base = format!(
        "{}-sheet",
        safe_base(options["name"].as_str().unwrap_or("sprite"))
    );
    let image = format!("{base}.png");
    let format = options["engineFormat"].as_str().unwrap_or("native");
    let mut files = vec![(image.clone(), bytes)];
    if let Some(engine_files) = options["engineFiles"].as_object() {
        for (name, text) in engine_files {
            files.push((
                name.clone(),
                text.as_str()
                    .ok_or_else(|| invalid("图集元数据不是文本"))?
                    .as_bytes()
                    .to_vec(),
            ));
        }
    } else {
        let mut metadata = metadata.clone();
        metadata["image"] = json!(image);
        files.push((
            format!("{base}.json"),
            serde_json::to_vec_pretty(&metadata)?,
        ));
    }
    let destination = ExportDestination::parse(options.get("destination"))?;
    let folder = output_folder(parent, &base, &files, destination.as_ref(), false, projects)?;
    Ok(
        json!({"directory":folder.parent().map(crate::files::path_text),"folder":crate::files::path_text(&folder),"image":image,"metadata":format!("{base}.{}",if format=="godot" {"tres"}else{"json"}),"sourceMetadata":format!("{base}.{}",if format=="native"{"json"}else{"pixpix.json"}),"engineFormat":format}),
    )
}

pub fn check_sheet_image_bytes(image:&Path,options:&Value,png:Option<&[u8]>)->io::Result<()>{
    let expected = if let Some(png)=png{png.to_vec()}else{STANDARD
        .decode(options["png"].as_str().ok_or_else(|| invalid("缺少预期 PNG"))?)
        .map_err(|_| invalid("PNG 编码无效"))?};
    if png_rgba(&read_file(image)?)? != png_rgba(&expected)? {
        return Err(invalid("关联 PNG 的尺寸或像素与当前导出设置不一致"));
    }
    Ok(())
}

#[cfg(test)]
pub fn export_sheet_metadata(image: &Path, target: &Path, options: &Value) -> io::Result<Value> {
    export_sheet_metadata_bytes(image,target,options,None)
}
pub fn export_sheet_metadata_bytes(image:&Path,target:&Path,options:&Value,png:Option<&[u8]>)->io::Result<Value>{
    check_output_file(target)?;
    let root = image.parent().ok_or_else(|| invalid("图集目录无效"))?;
    if fs::canonicalize(target.parent().unwrap())? != fs::canonicalize(root)? {
        return Err(invalid("请将 JSON 保存到 PNG 同一目录"));
    }
    if target.exists() && fs::canonicalize(target)? == fs::canonicalize(image)? {
        return Err(invalid("JSON 路径不能覆盖关联 PNG"));
    }
    check_sheet_image_bytes(image, options,png)?;
    let mut metadata = options["metadata"].as_object()
        .ok_or_else(|| invalid("图集元数据无效"))?.clone();
    metadata.insert("image".into(), json!(crate::files::basename(image)));
    crate::storage::write_json(target, &metadata)?;
    Ok(json!({"filePath":crate::files::path_text(target),"directory":target.parent().map(crate::files::path_text),"imagePath":crate::files::path_text(image),"image":crate::files::basename(image)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generated_names_fit_byte_limit_with_long_suffixes() {
        let root = tempfile::tempdir().unwrap();
        let destination = ExportDestination::parse(Some(&json!({"directory":root.path()}))).unwrap();
        let name = "画".repeat(90);
        let target = export_target(destination.as_ref(), &name, "gif").unwrap().unwrap();
        assert_eq!(target.file_name().unwrap(), format!("{}.gif", "画".repeat(74)).as_str());
        write_atomic(&target, b"output").unwrap();
        assert!(format!("{}-sheet.animations.json", safe_base(&"🎨".repeat(90))).len() <= 255);
        assert_eq!(safe_base("a<:b. "), "a__b");
    }

    #[test]
    fn dimensions_are_not_limited_by_total_pixels() {
        let mut bytes = png();
        bytes[16..20].copy_from_slice(&8192u32.to_be_bytes());
        bytes[20..24].copy_from_slice(&4097u32.to_be_bytes());
        assert_eq!(png_size(&bytes).unwrap(), (8192, 4097));
        bytes[16..20].fill(0);
        assert!(png_size(&bytes).is_err());
        assert!(check_animation(4096, 4096, 3).is_ok());
        assert!(check_animation(4096, 4096, 256).is_ok());
        assert!(check_animation(0, 1, 1).is_err());
        assert!(check_animation(4097, 1, 1).is_err());
        assert!(check_animation(1, 1, 257).is_err());
    }
    fn png() -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
            encoder.set_color(png::ColorType::Rgba);
            let mut writer = encoder.write_header().unwrap();
            writer
                .write_image_data(&[255, 0, 0, 255, 0, 0, 255, 0])
                .unwrap();
        }
        bytes
    }
    #[test]
    fn raster_codecs_preserve_straight_rgba() {
        let rgba = [123, 45, 67, 1, 150, 97, 201, 3, 11, 217, 125, 17, 0, 0, 0, 0];
        let png = encode_raster("png", 2, 2, &rgba).unwrap();
        assert_eq!(png_rgba(&png).unwrap(), (2, 2, rgba.to_vec()));
        let webp = encode_raster("webp", 2, 2, &rgba).unwrap();
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(webp)).unwrap();
        let mut decoded = [0; 16];
        decoder.read_image(&mut decoded).unwrap();
        assert_eq!(decoded, rgba);
        assert!(encode_raster("webp", 2, 2, &rgba[..3]).is_err());
    }

    #[test]
    fn png_decoder_keeps_low_alpha_palette_colors() {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_palette(vec![123, 45, 67, 255, 255, 255]);
        encoder.set_trns(vec![1, 255]);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0, 1]).unwrap();
        writer.finish().unwrap();
        assert_eq!(png_rgba(&bytes).unwrap(), (2, 1, vec![123, 45, 67, 1, 255, 255, 255, 255]));
    }

    #[test]
    fn gif_roundtrip_preserves_colors_alpha_and_timing() {
        let options:AnimationOptions=serde_json::from_value(json!({"width":2,"height":1,"frames":[{"duration":25,"rgba":[255,0,0,255,0,0,255,0]},{"duration":25,"rgba":[0,255,0,255,0,0,0,0]}],"colors":4})).unwrap();
        let bytes = encode_gif(&options).unwrap();
        let mut decoder = gif::DecodeOptions::new();
        decoder.set_color_output(gif::ColorOutput::RGBA);
        let mut reader = decoder.read_info(Cursor::new(bytes)).unwrap();
        let first = reader.read_next_frame().unwrap().unwrap();
        assert_eq!(first.delay, 3);
        assert_eq!(&first.buffer[..4], &[255, 0, 0, 255]);
        assert_eq!(first.buffer[7], 0);
        let second = reader.read_next_frame().unwrap().unwrap();
        assert_eq!(second.delay, 2);
        assert_eq!(&second.buffer[..4], &[0, 255, 0, 255]);
        assert!(reader.read_next_frame().unwrap().is_none());
    }

    #[test]
    fn gif_import_composes_partial_frames_and_disposal() {
        let fixture = include_bytes!("../../tests/fixtures/gif-disposal.gif");
        let expected: Value = serde_json::from_str(include_str!("../../tests/fixtures/gif-disposal.expected.json")).unwrap();
        let packet = decode_gif_transfer(fixture).unwrap();
        let offset = 12 + u32::from_le_bytes(packet[8..12].try_into().unwrap()) as usize;
        let metadata: Value = serde_json::from_slice(&packet[12..offset]).unwrap();
        let document = &metadata["document"];
        assert_eq!(document["width"], expected["width"]);
        assert_eq!(document["height"], expected["height"]);
        let mut data = &packet[offset..];
        for (index, entry) in document["frames"].as_array().unwrap().iter().enumerate() {
            let frame = &expected["frames"][index];
            let bounds = &entry["celProperties"]["1"];
            let[x,y,w,h] = ["x","y","width","height"].map(|key| bounds[key].as_u64().map(|n| n as usize)
                .unwrap_or(if key == "x" || key == "y" { 0 } else { 4 }));
            assert_eq!(entry["duration"], frame["duration"]);
            let mut pixels = [0u32; 16];
            for row in y..y+h {
                for col in x..x+w {
                    pixels[row*4+col] = u32::from_le_bytes(data[..4].try_into().unwrap());
                    data = &data[4..];
                }
            }
            assert_eq!(json!(pixels), frame["pixels"]);
        }
        assert!(data.is_empty());
        assert_eq!(document["frames"].as_array().unwrap().len(), 4);
        assert!(decode_gif_transfer(&fixture[..fixture.len() - 1]).is_err());
    }

    #[test]
    fn gif_stream_commits_only_after_all_frames() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("animation.gif");
        let options: AnimationOptions = serde_json::from_value(json!({
            "width":2,"height":1,"frames":[
                {"duration":25,"rgba":[255,0,0,255,0,0,255,0]},
                {"duration":35,"rgba":[0,255,0,255,0,0,0,0]}
            ],"colors":4
        })).unwrap();
        let first_frame = &options.frames[0];
        fs::write(&target, b"original").unwrap();

        let mut incomplete = GifExport::create(target.clone(), &options, 2).unwrap();
        incomplete.append(&first_frame.rgba, first_frame.duration).unwrap();
        assert!(incomplete.finish().is_err());
        let mut canceled = GifExport::create(target.clone(), &options, 2).unwrap();
        canceled.append(&first_frame.rgba, first_frame.duration).unwrap();
        drop(canceled);
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);

        let mut complete = GifExport::create(target.clone(), &options, 2).unwrap();
        for frame in &options.frames {
            complete.append(&frame.rgba, frame.duration).unwrap();
        }
        assert_eq!(complete.finish().unwrap()["count"], 2);
        assert_eq!(fs::read(target).unwrap(), encode_gif(&options).unwrap());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn sequence_export_import_and_path_boundary() {
        let root = tempfile::tempdir().unwrap();
        let png = png();
        let options:AnimationOptions=serde_json::from_value(json!({"name":"walk","width":2,"height":1,"tags":[],"frames":[{"duration":80,"png":STANDARD.encode(&png),"sourceIndex":3}]})).unwrap();
        let result = export_sequence(root.path(), &options).unwrap();
        let folder = Path::new(result["folder"].as_str().unwrap());
        let restored = read_sequence_manifest(&folder.join("animation.json")).unwrap();
        assert_eq!(restored["files"][0]["data"], STANDARD.encode(png));
        assert_eq!(restored["manifest"]["frames"][0]["duration"], 80);
        let second = export_sequence(root.path(), &options).unwrap();
        assert_ne!(result["folder"], second["folder"]);
        assert_eq!(result["directory"], json!(root.path()));
        assert_eq!(second["directory"], json!(root.path()));
        let metadata = json!({"format":"pixel-studio-png-sequence","version":1,"width":2,"height":1,"frames":[{"file":"../escape.png","duration":80}]});
        fs::write(
            folder.join("invalid.json"),
            serde_json::to_vec(&metadata).unwrap(),
        )
        .unwrap();
        assert!(read_sequence_manifest(&folder.join("invalid.json")).is_err());
    }
    #[test]
    fn silent_sequence_reuses_exact_folder_and_rejects_missing_destination() {
        let root = tempfile::tempdir().unwrap();
        let mut value = json!({"name":"walk","width":2,"height":1,"frames":[{"duration":80,"png":STANDARD.encode(png())}]});
        let first = export_sequence(root.path(), &serde_json::from_value(value.clone()).unwrap()).unwrap();
        let folder = Path::new(first["folder"].as_str().unwrap());
        fs::write(folder.join("keep.txt"), "unrelated").unwrap();
        value["frames"][0]["duration"] = json!(160);
        value["destination"] = json!({"silent":true,"folder":folder});
        let second = export_sequence(root.path(), &serde_json::from_value(value.clone()).unwrap()).unwrap();
        assert_eq!(second["folder"], first["folder"]);
        assert_eq!(second["directory"], json!(root.path()));
        assert_eq!(read_sequence_manifest(&folder.join("animation.json")).unwrap()["manifest"]["frames"][0]["duration"], 160);
        assert_eq!(fs::read_to_string(folder.join("keep.txt")).unwrap(), "unrelated");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        for destination in [json!({"silent":true}), json!({"silent":true,"folder":root.path().join("missing")})] {
            value["destination"] = destination;
            assert!(export_sequence(root.path(), &serde_json::from_value(value.clone()).unwrap()).is_err());
        }
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn export_destinations_roundtrip_file_uris_for_non_utf8_paths() {
        use std::os::unix::ffi::OsStrExt;
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join(std::ffi::OsStr::from_bytes(b"art-\xff"));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("work.gif");
        let destination = ExportDestination::parse(Some(&json!({
            "directory":crate::files::path_text(&directory),
            "filePath":crate::files::path_text(&target),
            "silent":true
        }))).unwrap().unwrap();
        assert_eq!(destination.directory.as_deref(), Some(directory.as_path()));
        assert_eq!(destination.file_path().unwrap(), target);
    }

    #[test]
    fn quick_sequence_restores_previous_files_on_commit_failure() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("walk-0001.png");
        let manifest = root.path().join("animation.json");
        let blocked = root.path().join("walk-0002.png");
        fs::write(&target, b"old frame").unwrap();
        fs::write(&manifest, b"old manifest").unwrap();
        fs::create_dir(&blocked).unwrap();
        let files = vec![("walk-0001.png".into(), b"new frame".to_vec()),
                         ("animation.json".into(), b"new manifest".to_vec())];
        // An external change can replace the stale file with a directory after the manifest scan.
        assert!(replace_folder_files(root.path(), &files, &[blocked.clone()]).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"old frame");
        assert_eq!(fs::read(&manifest).unwrap(), b"old manifest");
        assert!(blocked.is_dir());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 3);
    }

    #[test]
    fn quick_sequence_does_not_replace_or_remove_open_frames() {
        let root = tempfile::tempdir().unwrap();
        let key = root.path().join("walk-0002.png");
        fs::write(&key, png()).unwrap();
        fs::write(root.path().join("walk-0001.png"), png()).unwrap();
        let original_manifest = json!({"format":"pixel-studio-png-sequence","version":1,
            "frames":[{"file":"walk-0001.png"},{"file":"walk-0002.png"}]});
        fs::write(root.path().join("animation.json"), original_manifest.to_string()).unwrap();
        let destination = ExportDestination {
            directory: None, silent: true, file_path: None, folder: Some(root.path().into()), image_path: None,
        };
        let files = [("walk-0001.png".into(), vec![1, 2]), ("animation.json".into(), vec![3, 4])];
        let mut projects = crate::windows::ProjectOwners::default();
        projects.claim(&crate::files::path_text(&fs::canonicalize(&key).unwrap()), "main", "frame");
        assert!(output_folder(root.path(), "walk", &files, Some(&destination), true,
            &Mutex::new(projects)).is_err());
        assert_eq!(fs::read(&key).unwrap(), png());
        assert_eq!(fs::read(root.path().join("walk-0001.png")).unwrap(), png());
        assert_eq!(fs::read_to_string(root.path().join("animation.json")).unwrap(), original_manifest.to_string());
    }

    #[test]
    fn gif_budget_includes_metadata_for_fully_opaque_frames() {
        let mut bytes = Vec::new();
        {
            let mut encoder = gif::Encoder::new(&mut bytes, 1024, 1024, &[0, 0, 0, 255, 255, 255]).unwrap();
            let mut frame = gif::Frame {
                width: 1024,
                height: 1024,
                buffer: std::borrow::Cow::Owned(vec![0; 1024 * 1024]),
                ..Default::default()
            };
            frame.make_lzw_pre_encoded();
            for _ in 0..128 {
                encoder.write_lzw_pre_encoded_frame(&frame).unwrap();
            }
        }
        let error = check_gif_import_budget(&bytes).unwrap_err();
        assert!(error.to_string().contains("512 MiB"));
    }

    #[test]
    fn quick_sequence_removes_only_obsolete_manifest_frames() {
        let root = tempfile::tempdir().unwrap();
        let frame = json!({"duration":100,"png":STANDARD.encode(png())});
        let mut options: AnimationOptions = serde_json::from_value(json!({
            "name":"walk","width":2,"height":1,"frames":[frame,frame,frame]
        })).unwrap();
        let result = export_sequence(root.path(), &options).unwrap();
        let folder = PathBuf::from(result["folder"].as_str().unwrap());
        fs::write(folder.join("walk-0004.png"), b"unrelated").unwrap();
        options.frames.pop();
        options.destination = Some(ExportDestination {
            directory: None, silent: true, folder: Some(folder.clone()), file_path: None, image_path: None,
        });
        export_sequence(root.path(), &options).unwrap();
        assert_eq!(read_sequence_manifest(&folder.join("animation.json")).unwrap()["files"].as_array().unwrap().len(), 2);
        assert!(!folder.join("walk-0003.png").exists());
        assert_eq!(fs::read(folder.join("walk-0004.png")).unwrap(), b"unrelated");
    }

    #[test]
    fn silent_sheet_reuses_folder_and_validates_all_names_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let mut options = json!({"name":"hero","png":STANDARD.encode(png()),"metadata":{"size":{"w":2,"h":1},"frames":[{"frame":{"x":0,"y":0,"w":2,"h":1},"duration":100}]}});
        let first = export_sheet(root.path(), &options).unwrap();
        let folder = Path::new(first["folder"].as_str().unwrap());
        options["destination"] = json!({"silent":true,"folder":folder});
        options["metadata"]["frames"][0]["duration"] = json!(200);
        let second = export_sheet(root.path(), &options).unwrap();
        assert_eq!(second["folder"], first["folder"]);
        assert_eq!(second["directory"], json!(root.path()));
        assert_eq!(read_sheet_manifest(&folder.join("hero-sheet.json")).unwrap()["metadata"]["frames"][0]["duration"], 200);
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        let before = fs::read(folder.join("hero-sheet.png")).unwrap();
        options["engineFiles"] = json!({"../escape.json":"invalid"});
        assert!(export_sheet(root.path(), &options).is_err());
        assert_eq!(fs::read(folder.join("hero-sheet.png")).unwrap(), before);
        assert!(!root.path().join("escape.json").exists());
    }

    #[test]
    fn configured_export_directory_resolves_files_and_folder_parent_without_a_picker() {
        let root = tempfile::tempdir().unwrap();
        let destination = ExportDestination::parse(Some(&json!({"directory":root.path()}))).unwrap().unwrap();
        for extension in ["png", "webp", "jpg", "jpeg", "bmp", "ico", "svg", "css", "gif", "aseprite", "json"] {
            let path = export_target(Some(&destination), "work", extension).unwrap().unwrap();
            assert_eq!(path, root.path().join(format!("work.{extension}")));
            write_atomic(&path, b"first").unwrap();
            write_atomic(&path, b"replacement").unwrap();
            assert_eq!(fs::read(path).unwrap(), b"replacement");
        }
        assert_eq!(export_parent(Some(&destination)).unwrap().unwrap(), root.path());
        let sanitized = export_target(Some(&destination), "../work:bad?", "png").unwrap().unwrap();
        assert_eq!(sanitized.parent().unwrap(), root.path());
        assert!(export_target(Some(&destination), "work", "../png").is_err());
        assert!(export_target(Some(&destination), "work", "").is_err());
        fs::create_dir(root.path().join("directory.png")).unwrap();
        assert!(export_target(Some(&destination), "directory", "png").is_err());
    }

    #[test]
    fn unconfigured_exports_still_request_a_picker_and_quick_exports_keep_exact_paths() {
        assert!(export_target(None, "work", "png").unwrap().is_none());
        assert!(export_parent(None).unwrap().is_none());
        let empty = ExportDestination::parse(Some(&json!({"directory":""}))).unwrap().unwrap();
        assert!(export_target(Some(&empty), "work", "png").unwrap().is_none());
        assert!(export_parent(Some(&empty)).unwrap().is_none());
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("previous-name.webp");
        let folder = root.path().join("previous-folder");
        fs::create_dir(&folder).unwrap();
        let quick = ExportDestination::parse(Some(&json!({"silent":true,"filePath":file,"folder":folder,"directory":root.path()}))).unwrap().unwrap();
        assert_eq!(export_target(Some(&quick), "new-name", "png").unwrap().unwrap(), file);
        assert_eq!(export_parent(Some(&quick)).unwrap().unwrap(), root.path());
        let incomplete = ExportDestination::parse(Some(&json!({"silent":true,"directory":root.path()}))).unwrap().unwrap();
        assert!(export_target(Some(&incomplete), "work", "png").is_err());
        assert!(export_parent(Some(&incomplete)).is_err());
    }

    #[test]
    fn destinations_require_explicit_valid_paths_without_fallbacks() {
        let root = tempfile::tempdir().unwrap();
        assert!(ExportDestination::parse(None).unwrap().is_none());
        assert!(ExportDestination::parse(Some(&Value::Null)).unwrap().is_none());
        assert!(ExportDestination::parse(Some(&json!({"directory":""}))).unwrap().unwrap().directory.is_none());
        for value in [json!(false), json!({"silent":"true"}),
            json!({"directory":"relative"}), json!({"directory":root.path().join("missing")})] {
            assert!(ExportDestination::parse(Some(&value)).is_err());
        }
        let destination = ExportDestination::parse(Some(&json!({"silent":true,"directory":root.path()}))).unwrap().unwrap();
        assert!(destination.file_path().is_err());
        assert!(destination.folder().is_err());
        assert!(destination.image_path().is_err());
        for path in [PathBuf::from("relative.png"), root.path().to_path_buf(), root.path().join("missing/image.png")] {
            let destination = ExportDestination::parse(Some(&json!({"silent":true,"filePath":path}))).unwrap().unwrap();
            assert!(destination.file_path().is_err());
        }
        let path = root.path().join("remembered.png");
        let destination = ExportDestination::parse(Some(&json!({"silent":true,"filePath":path}))).unwrap().unwrap();
        assert_eq!(destination.file_path().unwrap(), path);
        write_atomic(destination.file_path().unwrap(), b"first").unwrap();
        write_atomic(destination.file_path().unwrap(), b"second").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"second");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn metadata_export_reuses_exact_image_and_json_paths_and_checks_pixels() {
        let root = tempfile::tempdir().unwrap();
        let image = root.path().join("remembered.png");
        let target = root.path().join("remembered.json");
        fs::write(&image, png()).unwrap();
        let mut options = json!({"png":STANDARD.encode(png()),"metadata":{"image":"old.png","size":{"w":2,"h":1}}});
        let destination = ExportDestination::parse(Some(&json!({"silent":true,"imagePath":image,"filePath":target}))).unwrap().unwrap();
        let result = export_sheet_metadata(destination.image_path().unwrap(), destination.file_path().unwrap(), &options).unwrap();
        assert_eq!(result["filePath"], json!(target));
        assert_eq!(result["imagePath"], json!(image));
        assert_eq!(result["directory"], json!(root.path()));
        assert_eq!(serde_json::from_slice::<Value>(&fs::read(&target).unwrap()).unwrap()["image"], "remembered.png");
        let before = fs::read(&target).unwrap();
        let mut equivalent = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut equivalent, 2, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.add_text_chunk("Comment".into(), "same pixels".into()).unwrap();
            encoder.write_header().unwrap().write_image_data(&[255, 0, 0, 255, 0, 0, 255, 0]).unwrap();
        }
        assert_ne!(equivalent, png());
        options["png"] = json!(STANDARD.encode(equivalent));
        export_sheet_metadata(&image, &target, &options).unwrap();
        assert!(export_sheet_metadata(&image, &image, &options).is_err());
        assert_eq!(fs::read(&image).unwrap(), png());
        let mut different = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut different, 2, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.write_header().unwrap().write_image_data(&[0; 8]).unwrap();
        }
        options["png"] = json!(STANDARD.encode(different));
        assert!(export_sheet_metadata(&image, &target, &options).is_err());
        assert_eq!(fs::read(&target).unwrap(), before);
        options["png"] = json!(STANDARD.encode(png()));
        let other = tempfile::tempdir().unwrap();
        assert!(export_sheet_metadata(&image, &other.path().join("different.json"), &options).is_err());
        assert!(!other.path().join("different.json").exists());
        fs::remove_file(&image).unwrap();
        assert!(destination.image_path().is_err());
        assert!(export_sheet_metadata(&image, &target, &options).is_err());
        assert_eq!(fs::read(&target).unwrap(), before);
    }

    #[test]
    fn sheet_export_preserves_image_and_metadata() {
        let root = tempfile::tempdir().unwrap();
        let bytes = png();
        let metadata = json!({"format":"test","size":{"w":2,"h":1},"frames":[{"frame":{"x":0,"y":0,"w":2,"h":1},"duration":100}]});
        let result = export_sheet(
            root.path(),
            &json!({"name":"hero","png":STANDARD.encode(&bytes),"metadata":metadata}),
        )
        .unwrap();
        let folder = Path::new(result["folder"].as_str().unwrap());
        let restored = read_sheet_manifest(&folder.join("hero-sheet.json")).unwrap();
        assert_eq!(restored["data"], STANDARD.encode(bytes));
        assert_eq!(restored["metadata"]["image"], "hero-sheet.png");
        assert_eq!(
            png_rgba(&png()).unwrap().2,
            vec![255, 0, 0, 255, 0, 0, 255, 0]
        );
    }
}
