//! The catalog sends revisioned image URLs. The WebView requests only painted
//! images; neither the catalog response nor the JS store contains their pixels.
use std::{
    collections::HashMap,
    fs,
    io::Cursor,
    path::{Component, Path, PathBuf},
    sync::{LazyLock, RwLock},
    time::UNIX_EPOCH,
};

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use sha2::{Digest, Sha256};
use tauri::http::{Request, Response};
use tokio::sync::Semaphore;

use super::image::image_mime_type;
use crate::icons::models::IconSnapshot;

const SIZES: [u32; 4] = [64, 128, 192, 256];
const PREFIX: &str = "http://dgoicon.localhost";
static FILES: LazyLock<RwLock<HashMap<String, PathBuf>>> = LazyLock::new(RwLock::default);
static DECODE_SLOTS: Semaphore = Semaphore::const_new(3);

pub(in crate::icons) fn display_size(logical: i32, scale: f64) -> u32 {
    let pixels = (logical.clamp(1, 128) as f64 * scale.clamp(1.0, 4.0)).ceil() as u32;
    SIZES
        .into_iter()
        .find(|&side| side >= pixels)
        .unwrap_or(256)
}

fn file_token(path: &Path) -> Option<String> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return None;
    }
    let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    let mut key = Sha256::new();
    key.update(path.as_os_str().as_encoded_bytes());
    key.update(metadata.len().to_le_bytes());
    key.update(modified.as_nanos().to_le_bytes());
    Some(format!("{:x}", key.finalize()))
}

fn catalog_path(base: &Path, relative: &str) -> Option<PathBuf> {
    let relative = Path::new(relative);
    if !relative.starts_with("icons")
        || !relative
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        return None;
    }
    Some(base.join(relative))
}

/// Register both visible and hidden IDs so opening the manager never evicts
/// a launchpad URL (or vice versa). Only keys, never URI paths, select a file.
pub(super) fn register(base: &Path, snapshot: &IconSnapshot, side: u32) -> HashMap<String, String> {
    let mut files = HashMap::new();
    let mut urls = HashMap::new();
    for item in &snapshot.icons {
        let Some(path) = catalog_path(base, &item.icon) else {
            continue;
        };
        let Some(token) = file_token(&path) else {
            continue;
        };
        urls.insert(item.id.clone(), format!("{PREFIX}/{side}/{token}"));
        files.insert(token, path);
    }
    *FILES.write().unwrap_or_else(|lock| lock.into_inner()) = files;
    urls
}

fn derivative(path: &Path, side: u32) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".dgo-preview-{side}"));
    name.into()
}

pub(crate) fn remove_derivatives(path: &Path) {
    for side in SIZES {
        let _ = fs::remove_file(derivative(path, side));
    }
}

fn thumbnail(bytes: &[u8], side: u32) -> Option<Vec<u8>> {
    // Do not flatten animated artwork, or change ICO frame selection.
    let input = Cursor::new(bytes);
    let image = match image::guess_format(bytes).ok()? {
        ImageFormat::Png => {
            let decoder = image::codecs::png::PngDecoder::new(input).ok()?;
            if decoder.is_apng().ok()? {
                return None;
            }
            shrink(decoder, side)?
        }
        ImageFormat::WebP => {
            let decoder = image::codecs::webp::WebPDecoder::new(input).ok()?;
            if decoder.has_animation() {
                return None;
            }
            shrink(decoder, side)?
        }
        format @ (ImageFormat::Jpeg | ImageFormat::Bmp | ImageFormat::Tiff) => shrink(
            ImageReader::with_format(input, format)
                .into_decoder()
                .ok()?,
            side,
        )?,
        _ => return None,
    };
    let mut png = Cursor::new(Vec::new());
    image.write_to(&mut png, ImageFormat::Png).ok()?;
    Some(png.into_inner())
}

fn shrink(decoder: impl ImageDecoder, side: u32) -> Option<DynamicImage> {
    let (width, height) = decoder.dimensions();
    if width.max(height) <= side || decoder.total_bytes() > 64 * 1024 * 1024 {
        return None;
    }
    Some(
        DynamicImage::from_decoder(decoder)
            .ok()?
            .thumbnail(side, side),
    )
}

fn read_preview(path: &Path, token: &str, side: u32) -> Option<Vec<u8>> {
    crate::imported_files::reject_reparse_path(path).ok()?;
    if file_token(path).as_deref() != Some(token) {
        return None;
    }
    let cache = derivative(path, side);
    if let Ok(bytes) = fs::read(&cache) {
        if let Some(png) = bytes.strip_prefix(token.as_bytes()) {
            if image_mime_type(png) == Some("image/png") {
                return Some(png.to_vec());
            }
        }
    }
    let bytes = fs::read(path).ok()?;
    let Some(png) = thumbnail(&bytes, side) else {
        return Some(bytes);
    };
    // Derivatives are expendable. A read-only cache must not blank the tile.
    let tmp = cache.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    if fs::write(&tmp, [token.as_bytes(), &png].concat()).is_err()
        || file_token(path).as_deref() != Some(token)
        || fs::rename(&tmp, cache).is_err()
    {
        let _ = fs::remove_file(tmp);
    }
    Some(png)
}

fn parse_request(path: &str) -> Option<(u32, &str)> {
    let (size, token) = path.strip_prefix('/')?.split_once('/')?;
    let side = size.parse().ok()?;
    (SIZES.contains(&side) && token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()))
        .then_some((side, token))
}

fn serve(path: &str) -> Option<Response<Vec<u8>>> {
    let (side, token) = parse_request(path)?;
    let file = FILES.read().ok()?.get(token)?.clone();
    let bytes = read_preview(&file, token, side)?;
    let mime = image_mime_type(&bytes)?;
    Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .header("Access-Control-Allow-Origin", "*")
        .body(bytes)
        .ok()
}

fn can_read_thumbnail(label: &str, method: &str) -> bool {
    matches!(label, "main" | "settings" | "ai" | "search") && method == "GET"
}

pub(crate) fn protocol(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let allowed = can_read_thumbnail(ctx.webview_label(), request.method().as_str());
    tauri::async_runtime::spawn(async move {
        let response = if allowed {
            let _permit = DECODE_SLOTS.acquire().await;
            tauri::async_runtime::spawn_blocking(move || serve(request.uri().path()))
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        responder.respond(
            response.unwrap_or_else(|| Response::builder().status(404).body(Vec::new()).unwrap()),
        );
    });
}

#[cfg(test)]
mod tests;
