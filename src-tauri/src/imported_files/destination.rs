use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use super::{display_path, validate_local_path};
use crate::windows_file_name::validate_file_name;

pub(super) fn planned_destination(
    directory: &Path,
    source_name: &OsStr,
    is_directory: bool,
    requested_name: Option<&str>,
) -> Result<(PathBuf, Option<String>), String> {
    let original = match requested_name {
        Some(name) => validated_destination(directory, source_name, is_directory, name)?,
        None => directory.join(source_name),
    };
    if !is_occupied(&original)? {
        return Ok((original, None));
    }
    let original_name = original.file_name().ok_or("文件名不能为空。")?;
    let (stem, extension) = name_parts(original_name, is_directory);
    for index in 2..u32::MAX {
        let suffix = match extension {
            Some(extension) => format!(" ({index}).{}", extension.to_string_lossy()),
            None => format!(" ({index})"),
        };
        // The suffix must also fit the Windows component length limit.
        let mut budget = 255usize.saturating_sub(suffix.encode_utf16().count());
        if budget == 0 {
            break;
        }
        let stem = stem.to_string_lossy();
        let stem: String = stem
            .chars()
            .take_while(|ch| {
                let fits = budget >= ch.len_utf16();
                budget = budget.saturating_sub(ch.len_utf16());
                fits
            })
            .collect();
        let target = directory.join(format!("{stem}{suffix}"));
        if !is_occupied(&target)? {
            return Ok((target, Some(original_name.to_string_lossy().into_owned())));
        }
    }
    Err("找不到可用的导入文件名。".to_string())
}

pub(super) fn revalidate_destination(
    directory: &Path,
    source_name: &OsStr,
    is_directory: bool,
    expected: &Path,
) -> Result<PathBuf, String> {
    validate_local_path(expected)?;
    let name = expected
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or("文件名不能为空。")?;
    // Only the backend's current configured directory can supply the parent.
    if expected.parent() != Some(Path::new(&display_path(directory))) {
        return Err("导入目录已更改，请重新检查位置后重试。".to_string());
    }
    let target = validated_destination(directory, source_name, is_directory, name)?;
    require_available(&target)?;
    Ok(target)
}

fn name_parts(name: &OsStr, is_directory: bool) -> (&OsStr, Option<&OsStr>) {
    if is_directory {
        (name, None)
    } else {
        let path = Path::new(name);
        (path.file_stem().unwrap_or(name), path.extension())
    }
}

fn validated_destination(
    directory: &Path,
    source_name: &OsStr,
    is_directory: bool,
    name: &str,
) -> Result<PathBuf, String> {
    validate_file_name(name)?;
    if name.starts_with('.') || name.eq_ignore_ascii_case("desktop.ini") {
        return Err("此文件名无法导入，请更换文件名。".to_string());
    }
    if !is_directory {
        let source_extension = Path::new(source_name).extension();
        let requested_extension = Path::new(name).extension();
        if !extensions_match(source_extension, requested_extension) {
            return Err("请保留源文件的扩展名。".to_string());
        }
        if let Some(extension) = source_extension {
            let stem = Path::new(name).file_stem().ok_or("文件名不能为空。")?;
            return Ok(directory.join(format!(
                "{}.{}",
                stem.to_string_lossy(),
                extension.to_string_lossy()
            )));
        }
    }
    Ok(directory.join(name))
}

fn extensions_match(source: Option<&OsStr>, requested: Option<&OsStr>) -> bool {
    match (source, requested) {
        (None, None) => true,
        (Some(source), Some(requested)) => source.eq_ignore_ascii_case(requested),
        _ => false,
    }
}

fn require_available(path: &Path) -> Result<(), String> {
    if is_occupied(path)? {
        return Err("导入目录中已有同名项目，请更换文件名。".to_string());
    }
    Ok(())
}

fn is_occupied(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!(
            "Cannot check import destination {}: {error}",
            display_path(path)
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::imported_files::tests::TestDirectory;

    #[test]
    fn exact_collision_suggests_next_free_name_without_moving_anything() {
        let fixture = TestDirectory::new("move-name-review");
        let source = fixture.0.join("source");
        let directory = fixture.0.join("destination");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&directory).unwrap();
        fs::write(source.join("报告.PDF"), "source").unwrap();
        fs::write(directory.join("报告.PDF"), "existing").unwrap();
        fs::create_dir(directory.join("报告 (2).PDF")).unwrap();
        let original = OsStr::new("报告.PDF");
        let (suggestion, conflict) =
            planned_destination(&directory, original, false, None).unwrap();
        assert_eq!(conflict.as_deref(), Some("报告.PDF"));
        assert_eq!(suggestion, directory.join("报告 (3).PDF"));
        let (chosen, conflict) =
            planned_destination(&directory, original, false, Some("归档.PDF")).unwrap();
        assert!(conflict.is_none());
        assert_eq!(
            revalidate_destination(&directory, original, false, &chosen).unwrap(),
            chosen
        );
        assert!(!chosen.exists());
        assert_eq!(fs::read(source.join("报告.PDF")).unwrap(), b"source");
        assert_eq!(fs::read(directory.join("报告.PDF")).unwrap(), b"existing");
    }

    #[test]
    fn stale_destination_can_be_reviewed_again_without_silently_choosing_a_name() {
        let fixture = TestDirectory::new("move-name-race");
        let original = OsStr::new("note.txt");
        let chosen = fixture.0.join("archive.txt");
        fs::write(&chosen, "competing file").unwrap();
        assert!(revalidate_destination(&fixture.0, original, false, &chosen).is_err());
        let (suggestion, conflict) =
            planned_destination(&fixture.0, original, false, Some("archive.txt")).unwrap();
        assert_eq!(conflict.as_deref(), Some("archive.txt"));
        assert_eq!(suggestion, fixture.0.join("archive (2).txt"));
        let new_directory = fixture.0.join("new");
        fs::create_dir(&new_directory).unwrap();
        assert!(revalidate_destination(&new_directory, original, false, &suggestion).is_err());
        assert_eq!(fs::read(&chosen).unwrap(), b"competing file");
    }

    #[test]
    fn validates_rename_and_extension_policy_for_review_and_commit() {
        let fixture = TestDirectory::new("move-name-validation");
        let source = OsStr::new("sample.exe");
        for name in [
            "..\\test.exe",
            "alt.exe:stream",
            "NUL.exe",
            "foo .exe ",
            "sample.txt",
            ".hidden.exe",
        ] {
            assert!(
                planned_destination(&fixture.0, source, false, Some(name)).is_err(),
                "{name}"
            );
        }
        let case_variant =
            planned_destination(&fixture.0, source, false, Some("sample.EXE")).unwrap();
        assert_eq!(case_variant.0, fixture.0.join("sample.exe"));
        assert!(
            revalidate_destination(&fixture.0, source, false, &fixture.0.join("sample.txt"),)
                .is_err()
        );
        assert!(
            planned_destination(&fixture.0, OsStr::new("README"), false, Some("readme.exe"))
                .is_err()
        );
        let folder = OsStr::new("folder.with.dots");
        fs::create_dir(fixture.0.join(folder)).unwrap();
        let (suggestion, conflict) = planned_destination(&fixture.0, folder, true, None).unwrap();
        assert!(conflict.is_some());
        assert_eq!(suggestion, fixture.0.join("folder.with.dots (2)"));
        assert!(planned_destination(&fixture.0, folder, true, Some("Renamed folder")).is_ok());
    }
}
