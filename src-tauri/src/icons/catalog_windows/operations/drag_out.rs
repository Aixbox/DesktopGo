use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use tauri::{Emitter, Manager};

use crate::icons::models::{DragOutAnchor, DragOutIconResult, IconSnapshot, SnapshotIconItem};
use crate::imported_files::{
    hide_on_icon_drag_out, move_dropped_files_enabled, reject_reparse_path, validate_local_path,
};
use crate::windows_drag_out::{self, DragOptions, DragResult, DragSession};

use super::super::{
    operation_log::{record_file, Action, Record},
    shell_entry::drag_out_path,
    source::IconSource,
    storage::{
        load_icon_library_snapshot, lock_icon_library, remove_cached_icon_file, write_icon_snapshot,
    },
};
use super::import::icon_entry_dir_windows;

pub(crate) async fn drag_out_icon(
    window: tauri::WebviewWindow,
    id: String,
    anchor: Option<DragOutAnchor>,
) -> Result<DragOutIconResult, String> {
    if window.label() != "main" {
        return Err("Drag from the DesktopGo launchpad".into());
    }
    let session = DragSession::start()?;
    let (send, receive) = tokio::sync::oneshot::channel();
    let source_window = window.clone();
    window
        .run_on_main_thread(move || {
            let result = run(&source_window, &id, anchor);
            drop(session);
            let _ = send.send(result);
        })
        .map_err(|error| error.to_string())?;
    receive
        .await
        .map_err(|_| "The Windows file drag ended unexpectedly".to_string())?
}

struct PlannedDrag {
    entry: SnapshotIconItem,
    path: PathBuf,
    entry_dir: PathBuf,
    can_move: bool,
}

fn plan(app: &tauri::AppHandle, id: &str) -> Result<PlannedDrag, String> {
    if !move_dropped_files_enabled(app) {
        return Err("Moving files is disabled in Settings".into());
    }
    let _library = lock_icon_library()?;
    let snapshot = load_icon_library_snapshot(app)?;
    let entry_dir = icon_entry_dir_windows(app)?;
    let entry = snapshot
        .icons
        .iter()
        .find(|entry| entry.id == id && !entry.hidden)
        .ok_or("This icon is unavailable")?;
    let path = drag_out_path(entry, &entry_dir)
        .map(PathBuf::from)
        .ok_or("This icon has no supported local file")?;
    validate_local_path(&path)?;
    reject_reparse_path(&path)?;
    if !path.is_file() {
        return Err("This icon has no accessible regular file to drag".into());
    }
    let can_move = !is_shared(&snapshot, id, &path);
    Ok(PlannedDrag {
        entry: entry.clone(),
        path,
        entry_dir,
        can_move,
    })
}

fn run(
    window: &tauri::WebviewWindow,
    id: &str,
    anchor: Option<DragOutAnchor>,
) -> Result<DragOutIconResult, String> {
    let app = window.app_handle();
    let planned = plan(app, id)?;
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let options = DragOptions {
        can_move: planned.can_move,
        hide_window: hide_on_icon_drag_out(app),
    };
    let result = windows_drag_out::drag_file(&planned.path, hwnd, anchor, options);
    // Cancelling restores the HWND without activation. A running-app scan that
    // saw the temporary hide needs an explicit wake even if focus stays away.
    if options.hide_window && matches!(result, Err(_) | Ok(DragResult::Cancelled)) {
        let _ = window.emit("desktopgo://launchpad-restored", ());
    }
    let result = result?;
    match result {
        DragResult::Cancelled => return Ok(DragOutIconResult::Cancelled),
        DragResult::Reentered(point) => return Ok(DragOutIconResult::Reentered(point)),
        DragResult::Retained | DragResult::ShellMoved => {}
    }
    if options.hide_window {
        crate::window::resources::hide(window);
        crate::tray::refresh_tray_menu(app);
    }
    if !confirmed_move(result, || source_missing(&planned.path)) {
        return Ok(DragOutIconResult::Retained);
    }
    let removed = remove_reference(app, &planned);
    let event = Record::for_icon(
        &planned.entry,
        Action::MoveOut {
            saved: removed.is_ok(),
        },
    );
    record_file(app, event);
    removed.map_err(|error| {
        format!("Windows moved the file, but the icon could not be removed: {error}")
    })?;
    Ok(DragOutIconResult::Moved)
}

fn source_missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == ErrorKind::NotFound)
}

fn confirmed_move(result: DragResult, is_source_missing: impl FnOnce() -> bool) -> bool {
    result == DragResult::ShellMoved && is_source_missing()
}

fn remove_reference(app: &tauri::AppHandle, planned: &PlannedDrag) -> Result<(), String> {
    let _library = lock_icon_library()?;
    let mut snapshot = load_icon_library_snapshot(app)?;
    let Some(index) = snapshot
        .icons
        .iter()
        .position(|entry| entry.id == planned.entry.id)
    else {
        return Ok(());
    };
    let current = &snapshot.icons[index];
    if current.path != planned.entry.path
        || current.target_path != planned.entry.target_path
        || current.drag_out_source != planned.entry.drag_out_source
        || !source_missing(&planned.path)
    {
        return Err("The icon or source changed during the drag".into());
    }
    let removed = snapshot.icons.remove(index);
    write_icon_snapshot(app, IconSource::Library, &snapshot)?;
    clean_private_assets(app, &snapshot, &removed, planned);
    Ok(())
}

fn clean_private_assets(
    app: &tauri::AppHandle,
    snapshot: &IconSnapshot,
    removed: &SnapshotIconItem,
    plan: &PlannedDrag,
) {
    let entry = Path::new(&removed.path);
    if entry.parent() == Some(plan.entry_dir.as_path())
        && !same_path(&removed.path, &plan.path)
        && super::super::item::has_extension(entry, "lnk")
        && !is_shared(snapshot, &removed.id, entry)
        && reject_reparse_path(entry).is_ok()
    {
        let _ = fs::remove_file(entry);
    }
    if !snapshot
        .icons
        .iter()
        .any(|entry| entry.icon == removed.icon)
    {
        let _ = remove_cached_icon_file(app, &removed.icon);
    }
}

fn is_shared(snapshot: &IconSnapshot, id: &str, path: &Path) -> bool {
    let canonical_source = fs::canonicalize(path).ok();
    snapshot
        .icons
        .iter()
        .filter(|entry| entry.id != id)
        .any(|entry| {
            [
                &entry.path,
                &entry.target_path,
                &entry.drag_out_source,
                &entry.custom_icon_path,
            ]
            .into_iter()
            .any(|candidate| {
                let candidate_path = Path::new(candidate);
                candidate_path.is_absolute()
                    && (same_path(candidate, path)
                        || canonical_source.as_ref().is_some_and(|source| {
                            fs::canonicalize(candidate_path)
                                .is_ok_and(|canonical| &canonical == source)
                        }))
            })
        })
}

fn same_path(candidate: &str, path: &Path) -> bool {
    if !Path::new(candidate).is_absolute() {
        return false;
    }
    crate::imported_files::relative_to(Path::new(candidate), path)
        .is_some_and(|suffix| suffix.as_os_str().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_removal_requires_shell_evidence_and_missing_source() {
        assert!(confirmed_move(DragResult::ShellMoved, || true));
        assert!(!confirmed_move(DragResult::ShellMoved, || false));
        for result in [
            DragResult::Cancelled,
            DragResult::Retained,
            DragResult::Reentered([30, 20]),
        ] {
            assert!(!confirmed_move(result, || panic!(
                "unconfirmed drag should not probe the source"
            )));
        }
    }

    #[test]
    fn shared_entries_match_case_insensitively_and_require_the_complete_path() {
        let path = Path::new(r"C:\Docs\notes.txt");
        assert!(same_path(r"\\?\c:\DOCS\notes.TXT", path));
        assert!(!same_path(r"C:\Docs\notes.txt.bak", path));
        assert!(!same_path(r"C:\Docs\notes.txt\child", path));
        assert!(!same_path("notes.txt", path));
    }
}
