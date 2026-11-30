use std::{borrow::Cow,io,path::Path};
use serde_json::json;
pub const FORMATS: &[&str] = &["pix","aseprite","ase","png","webp","jpg","jpeg","bmp","svg","ico","gif"];
pub const IMAGES: &[&str] = &["png","webp","jpg","jpeg","bmp","svg","ico","gif"];
pub const LINKED_RASTERS: &[&str] = &["png","webp","jpg","jpeg","bmp"];

pub fn supports_source_save(format: &str, bytes: &[u8]) -> bool {
    match format {
        "png" => png::Decoder::new(io::Cursor::new(bytes)).read_info()
            .is_ok_and(|reader| reader.info().animation_control.is_none()),
        "webp" => image_webp::WebPDecoder::new(io::Cursor::new(bytes))
            .is_ok_and(|reader| !reader.is_animated()),
        "jpg" | "jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "bmp" => bytes.starts_with(b"BM"),
        _ => false,
    }
}

const PNG_COPY_REQUIRED: &str = "原 PNG 的位深或元数据无法无损写回，请另存为其他文件";

fn png_writeback_metadata(bytes: &[u8]) -> io::Result<Option<Vec<&[u8]>>> {
    crate::formats::png_size(bytes)?;
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "PNG 数据块不完整");
    let depth = *bytes.get(24).ok_or_else(invalid)?;
    let color_type = *bytes.get(25).ok_or_else(invalid)?;
    if depth == 16 || color_type == 3 {
        return Ok(None);
    }
    let mut metadata = Vec::new();
    let mut remaining = &bytes[8..];
    loop {
        let header = remaining.get(..8).ok_or_else(invalid)?;
        let length = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let end = length.checked_add(12).ok_or_else(invalid)?;
        let chunk = remaining.get(..end).ok_or_else(invalid)?;
        match &header[4..] {
            b"IHDR" | b"IDAT" | b"tRNS" => {}
            b"IEND" => return Ok(Some(metadata)),
            b"pHYs" | b"sRGB" | b"gAMA" | b"cHRM" | b"tEXt" | b"zTXt" | b"iTXt" => metadata.push(chunk),
            b"iCCP" if matches!(color_type, 2 | 6) => metadata.push(chunk),
            _ => return Ok(None),
        }
        remaining = &remaining[end..];
    }
}

pub fn png_requires_copy(bytes: &[u8]) -> io::Result<bool> {
    Ok(png_writeback_metadata(bytes)?.is_none())
}

pub fn png_writeback<'a>(original: &[u8], encoded: &'a [u8]) -> io::Result<Cow<'a, [u8]>> {
    let metadata = png_writeback_metadata(original)?
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, PNG_COPY_REQUIRED))?;
    if metadata.is_empty() {
        return Ok(Cow::Borrowed(encoded));
    }
    crate::formats::png_size(encoded)?;
    let (header, pixels) = encoded.split_at_checked(33)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "PNG 图像头不完整"))?;
    let size = encoded.len() + metadata.iter().map(|chunk| chunk.len()).sum::<usize>();
    crate::storage::check_size(size as u64)?;
    let mut output = Vec::with_capacity(size);
    output.extend_from_slice(header);
    for chunk in metadata {
        output.extend_from_slice(chunk);
    }
    output.extend_from_slice(pixels);
    Ok(Cow::Owned(output))
}
pub fn format(path: &Path) -> io::Result<String> {
    let extension = path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if !FORMATS.contains(&extension.as_str()) { return Err(io::Error::new(io::ErrorKind::InvalidInput,"不支持的保存格式")); }
    Ok(extension)
}
pub fn image_bytes(format: &str, bytes: &[u8]) -> io::Result<Vec<u8>> {
    if !IMAGES.contains(&format) { return Err(io::Error::new(io::ErrorKind::InvalidInput,"不是单图保存格式")); }
    if format != "gif" { return Ok(bytes.to_vec()); }
    let (width,height,rgba) = crate::formats::png_rgba(bytes)?;
    let options = serde_json::from_value(json!({"width":width,"height":height,"frames":[{"duration":100,"rgba":rgba}],"loop":false}))?;
    crate::formats::encode_gif(&options)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supported_extensions_match_chosen_file_not_default() {
        for extension in FORMATS { assert_eq!(format(Path::new(&format!("image.{}",extension.to_uppercase()))).unwrap(),*extension); }
        assert!(format(Path::new("image.exe")).is_err());assert!(format(Path::new("no-extension")).is_err());
    }
    #[test]
    fn animated_png_is_not_a_linked_single_image() {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_animated(2, 0).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[1, 2, 3, 255]).unwrap();
        writer.write_image_data(&[4, 5, 6, 255]).unwrap();
        writer.finish().unwrap();
        assert!(!supports_source_save("png", &bytes));
    }
    #[test]
    fn png_writeback_preserves_density_and_color_metadata() {
        let mut source = Vec::new();
        let mut encoder = png::Encoder::new(&mut source, 1, 1);
        encoder.set_color(png::ColorType::Rgba);
        let density = png::PixelDimensions { xppu: 3780, yppu: 3780, unit: png::Unit::Meter };
        encoder.set_pixel_dims(Some(density));
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[12, 23, 34, 255]).unwrap();
        writer.finish().unwrap();
        let pixels = [64, 128, 192, 64];
        let new = crate::formats::encode_raster("png", 1, 1, &pixels).unwrap();
        let output = png_writeback(&source, &new).unwrap();
        let reader = png::Decoder::new(io::Cursor::new(output.as_ref())).read_info().unwrap();
        let actual = reader.info().pixel_dims.unwrap();
        assert_eq!((actual.xppu, actual.yppu, actual.unit), (density.xppu, density.yppu, density.unit));
        assert_eq!(reader.info().srgb, Some(png::SrgbRenderingIntent::Perceptual));
        assert_eq!(crate::formats::png_rgba(&output).unwrap().2, pixels);
    }

    #[test]
    fn sixteen_bit_png_requires_a_separate_file() {
        let mut source = Vec::new();
        let mut encoder = png::Encoder::new(&mut source, 1, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Sixteen);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0x12, 0x34, 0x56, 0x78, 0xab, 0xcd, 255, 255]).unwrap();
        writer.finish().unwrap();
        assert!(png_requires_copy(&source).unwrap());
        assert!(png_writeback(&source, &[]).unwrap_err().to_string().contains("另存"));
    }
    #[test]
    fn gif_is_encoded_as_one_frame_without_animation_loop() {
        let png = include_bytes!("../../tests/fixtures/gif-frame.png");
        let expected = crate::formats::png_rgba(png).unwrap();let bytes = image_bytes("gif",png).unwrap();
        assert_eq!(&bytes[..3],b"GIF");assert!(!bytes.windows(11).any(|part| part==b"NETSCAPE2.0"));
        let mut options = gif::DecodeOptions::new();options.set_color_output(gif::ColorOutput::RGBA);
        let mut reader = options.read_info(std::io::Cursor::new(bytes)).unwrap();assert_eq!(reader.width() as u32,expected.0);assert_eq!(reader.height() as u32,expected.1);
        assert!(reader.read_next_frame().unwrap().is_some());assert!(reader.read_next_frame().unwrap().is_none());
    }
    #[test]
    fn non_gif_image_bytes_are_preserved() {
        for extension in IMAGES.iter().filter(|extension| **extension!="gif") { assert_eq!(image_bytes(extension,b"encoded image").unwrap(),b"encoded image"); }
        assert!(image_bytes("pix",b"image").is_err());
    }
}
