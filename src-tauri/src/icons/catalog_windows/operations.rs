mod create;
mod delta;
mod drag_out;
mod entry;
mod import;
mod mutation;
mod query;
mod rename;
mod rename_shortcuts;
mod update;

pub(crate) use create::import_pasted_files;
pub(in crate::icons) use create::{create_icon_entries_windows, create_icon_entry_windows};
pub(in crate::icons) use delta::icon_delta;
pub(crate) use delta::with_search_visibility;
pub(crate) use drag_out::drag_out_icon;
pub(in crate::icons) use import::import_dropped_paths_windows;
pub(crate) use mutation::manual_snapshot;
pub(in crate::icons) use mutation::{
    delete_icons_windows, hide_icons_windows, scan_invalid_icons_windows, unhide_icons_windows,
    validate_icon_path_for_launch_windows,
};
pub(in crate::icons) use query::{
    get_all_icon_manager_items_windows, get_custom_icon_source, get_icon_edit_source,
    visible_icon_entries,
};
pub(in crate::icons) use rename::rename_icon_entry_windows;
pub(in crate::icons) use update::update_icon_entry_windows;

fn edit_index(
    snapshot: &crate::icons::models::IconSnapshot,
    id: &str,
    hidden: bool,
) -> Result<usize, String> {
    snapshot
        .icons
        .iter()
        .position(|item| item.id == id && item.hidden == hidden)
        .ok_or_else(|| "图标已不存在，请刷新后重试。".to_string())
}
