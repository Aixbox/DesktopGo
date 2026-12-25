mod background_original;
mod desktop_file;
mod desktop_tile;
mod icon;
mod icon_file;
mod layout;
#[cfg(windows)]
pub(crate) mod main_picker;
mod search;
mod updater;
mod wallpaper_fetch;
mod window;

pub(crate) use background_original::*;
pub(crate) use desktop_file::*;
pub(crate) use desktop_tile::*;
pub(crate) use icon::*;
pub(crate) use icon_file::*;
pub(crate) use layout::*;
pub(crate) use search::*;
pub(crate) use updater::*;
pub(crate) use wallpaper_fetch::*;
pub(crate) use window::*;

#[tauri::command]
pub(crate) fn set_file_dialog_search_enabled(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    crate::file_dialog_search::set_enabled(enabled);
    Ok(enabled)
}

#[tauri::command]
pub(crate) fn get_file_dialog_search_enabled() -> Option<bool> {
    #[cfg(windows)]
    return crate::file_dialog_search::enabled();
    #[cfg(not(windows))]
    None
}

#[tauri::command]
pub(crate) fn is_file_dialog_search_supported() -> bool {
    cfg!(windows)
}
