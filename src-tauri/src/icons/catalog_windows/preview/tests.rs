use super::*;
use crate::imported_files::tests::TestDirectory;

#[test]
fn icon_consumers_can_read_but_not_modify_thumbnails() {
    for label in ["main", "settings", "ai", "search"] {
        assert!(can_read_thumbnail(label, "GET"));
        for method in ["HEAD", "POST", "PUT", "DELETE"] {
            assert!(!can_read_thumbnail(label, method));
        }
    }
    for label in [
        "file-dialog-search",
        "wallpaper-viewer",
        "search-preview",
        "",
    ] {
        assert!(!can_read_thumbnail(label, "GET"));
    }
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(width, height)
        .write_to(&mut out, ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn dimensions(bytes: &[u8]) -> (u32, u32) {
    ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .unwrap()
        .into_dimensions()
        .unwrap()
}

#[test]
fn display_cache_is_versioned_preserves_aspect_and_leaves_the_edit_source_intact() {
    let temp = TestDirectory::new("thumbnail");
    let file = temp.0.join("icon.img");
    let original = png(768, 384);
    fs::write(&file, &original).unwrap();
    let token = file_token(&file).unwrap();
    let first = read_preview(&file, &token, display_size(48, 1.5)).unwrap();
    assert_eq!(dimensions(&first), (128, 64));
    assert_eq!(dimensions(&fs::read(&file).unwrap()), (768, 384));
    assert!(derivative(&file, 128).exists());
    assert_eq!(
        dimensions(&read_preview(&file, &token, 256).unwrap()),
        (256, 128)
    );
    fs::write(&file, png(80, 120)).unwrap();
    assert!(read_preview(&file, &token, 128).is_none());
    let updated = read_preview(&file, &file_token(&file).unwrap(), 128).unwrap();
    assert_eq!(dimensions(&updated), (80, 120));
    remove_derivatives(&file);
    assert_eq!(fs::read_dir(temp.0.as_path()).unwrap().count(), 1);
}

#[test]
fn protocol_only_serves_known_cache_entries_at_supported_resolutions() {
    let temp = TestDirectory::new("icon-protocol");
    fs::create_dir(temp.0.join("icons")).unwrap();
    fs::write(temp.0.join("icons/test.img"), png(108, 108)).unwrap();
    let snapshot: IconSnapshot = serde_json::from_value(serde_json::json!({
        "version": 2, "icons": [{"id":"test", "key":"test", "name":"test", "item_type":"special", "path":"shell:test", "target_path":"", "icon":"icons/test.img"}]
    })).unwrap();
    let urls = register(&temp.0, &snapshot, 128);
    let path = urls["test"].strip_prefix(PREFIX).unwrap();
    let response = serve(path).unwrap();
    assert_eq!(response.headers()["Content-Type"], "image/png");
    assert_eq!(dimensions(response.body()), (108, 108));
    assert!(serve(&path.replace("/128/", "/127/")).is_none());
    assert!(serve("/128/../../test.img").is_none());
    assert!(serve(&format!("/128/{}", "a".repeat(64))).is_none());
    for bad in ["../test.img", "icons/../test.img", r"C:\outside.img"] {
        assert!(catalog_path(&temp.0, bad).is_none());
    }
}

/// Optional local benchmark. Source files are only read. All generated
/// derivatives live in an isolated temporary directory and are removed on exit.
#[test]
#[ignore = "set DESKTOPGO_ICON_BENCH_DIR to a directory of cached .img files"]
fn measure_preview_cache() {
    use std::time::Instant;
    let root = std::env::var_os("DESKTOPGO_ICON_BENCH_DIR").unwrap();
    let temp = TestDirectory::new("preview-bench");
    let mut samples = Vec::new();
    for entry in fs::read_dir(root).unwrap().flatten() {
        let file = entry.path();
        if !file.is_file() || file.extension().is_none_or(|ext| ext != "img") {
            continue;
        }
        let path = temp.0.join(entry.file_name());
        fs::copy(file, &path).unwrap();
        samples.push((file_token(&path).unwrap(), path));
    }
    assert!(!samples.is_empty());
    for stage in ["original", "cold", "warm"] {
        let now = Instant::now();
        let mut encoded = 0;
        let mut rgba = 0u64;
        for (token, path) in &samples {
            let data = if stage == "original" {
                fs::read(path).unwrap()
            } else {
                read_preview(path, token, 128).unwrap()
            };
            encoded += data.len();
            let (width, height) = dimensions(&data);
            rgba += u64::from(width) * u64::from(height) * 4;
        }
        println!(
            "preview {stage}: count={} bytes={encoded} rgba={rgba} elapsed={:?}",
            samples.len(),
            now.elapsed()
        );
    }
}
