pub(crate) mod automation;
mod image;
mod item;
pub(crate) mod operation_log;
pub(super) mod operations;
pub(crate) mod preview;
pub(super) mod shell_entry;
mod source;
mod storage;
mod view;

#[cfg(test)]
mod tests;

/// 「快捷导入」的应用扫描。`pub(super)` 让 icons::service 能直接转发调用。
pub(super) mod app_import;

pub(super) use image::get_path_icon_base64_windows;
pub(crate) use storage::{library_busy, lock_icon_library_for_edit};
