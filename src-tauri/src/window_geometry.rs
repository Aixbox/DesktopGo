//! 主窗口与桌面磁贴共用的显示器工作区和坐标计算。

use crate::DisplayLayout;

pub(crate) fn resolve_display_layout(window: &tauri::WebviewWindow) -> Option<DisplayLayout> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let work_area = monitor.work_area();
    Some(DisplayLayout {
        monitor: monitor.name().cloned(),
        x: work_area.position.x,
        y: work_area.position.y,
        width: work_area.size.width,
        height: work_area.size.height,
        scale_milli: (monitor.scale_factor() * 1000.0).round() as u32,
    })
}

pub(crate) fn center_position_in_layout(
    layout: &DisplayLayout,
    width: u32,
    height: u32,
) -> (i32, i32) {
    (
        layout.x + (layout.width as i32 - width as i32) / 2,
        layout.y + (layout.height as i32 - height as i32) / 2,
    )
}
