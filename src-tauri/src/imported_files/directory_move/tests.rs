use super::*;
use crate::imported_files::{move_path_platform, move_without_replacing, tests::TestDirectory};

fn fixture(root: &Path) -> PathBuf {
    let source = root.join("新建文件夹");
    fs::create_dir_all(source.join("子目录/空目录")).unwrap();
    fs::write(source.join("子目录/文档.txt"), "保留内容").unwrap();
    fs::write(source.join("无扩展名"), [0, 1, 255]).unwrap();
    source
}

fn assert_tree(root: &Path) {
    assert!(root.join("子目录/空目录").is_dir());
    assert_eq!(
        fs::read_to_string(root.join("子目录/文档.txt")).unwrap(),
        "保留内容"
    );
    assert_eq!(fs::read(root.join("无扩展名")).unwrap(), [0, 1, 255]);
}

#[test]
fn moves_empty_folders_and_nested_files_between_real_volumes_and_back() {
    let temp = TestDirectory::new("folder-cross-source");
    let workspace = std::env::current_dir().unwrap();
    if temp.0.components().next() == workspace.components().next() {
        return;
    }
    let other = workspace.join(format!(".desktopgo-folder-test-{}", Uuid::new_v4()));
    fs::create_dir(&other).unwrap();
    let other = TestDirectory(other);
    let source = fixture(&temp.0);
    let destination = other.0.join("重命名后的文件夹");
    let source = fs::canonicalize(source).unwrap();
    let destination = fs::canonicalize(destination.parent().unwrap())
        .unwrap()
        .join(destination.file_name().unwrap());
    move_without_replacing(&source, &destination).unwrap();
    assert!(is_missing(&source));
    assert_tree(&destination);
    move_without_replacing(&destination, &source).unwrap();
    assert!(is_missing(&destination));
    assert_tree(&source);
    let empty = temp.0.join("空文件夹");
    fs::create_dir(&empty).unwrap();
    move_without_replacing(&empty, &destination).unwrap();
    assert!(is_missing(&empty));
    assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
    assert_eq!(fs::read_dir(&other.0).unwrap().count(), 1);
}

#[test]
fn publish_conflict_does_not_merge_folders_or_remove_the_original() {
    let temp = TestDirectory::new("folder-publish-conflict");
    let source = fixture(&temp.0);
    let destination = temp.0.join("目标");
    let result = transfer(&source, &destination, &|from, to, allow_copy| {
        assert_tree(from);
        fs::create_dir(to)?;
        fs::write(to.join("existing"), b"other")?;
        move_path_platform(from, to, allow_copy)
    });
    assert!(result.unwrap_err().to_string().contains("原文件夹已保留"));
    assert_tree(&source);
    assert_eq!(fs::read(destination.join("existing")).unwrap(), b"other");
    assert_eq!(fs::read_dir(&destination).unwrap().count(), 1);
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 2);
}

#[test]
fn occupied_child_aborts_before_publish_without_losing_siblings() {
    let temp = TestDirectory::new("folder-lock");
    let source = fixture(&temp.0);
    let destination = temp.0.join("目标");
    let lock = OpenOptions::new()
        .write(true)
        .share_mode(0)
        .open(source.join("子目录/文档.txt"))
        .unwrap();
    assert!(transfer(&source, &destination, &move_path_platform).is_err());
    drop(lock);
    assert_tree(&source);
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 1);
    transfer(&source, &destination, &move_path_platform).unwrap();
    assert_tree(&destination);
    assert!(is_missing(&source));
}

#[test]
fn a_late_addition_is_never_deleted_during_source_cleanup() {
    let temp = TestDirectory::new("folder-late-addition");
    let source = fixture(&temp.0);
    let destination = temp.0.join("目标");
    let result = transfer(&source, &destination, &|from, to, allow_copy| {
        fs::write(source.join("新文件"), b"new")?;
        move_path_platform(from, to, allow_copy)
    });
    let payload = serde_json::to_value(result.unwrap_err()).unwrap();
    let recovery = payload["folderRecovery"].as_str().unwrap();
    assert!(recovery.contains(&display_path(&source)));
    assert!(recovery.contains(&display_path(&destination)));
    assert_tree(&source);
    assert_eq!(fs::read(source.join("新文件")).unwrap(), b"new");
    assert_tree(&destination);
}
