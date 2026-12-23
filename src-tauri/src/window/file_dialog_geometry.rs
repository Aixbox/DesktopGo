use windows::Win32::Foundation::RECT;

pub(crate) const COMPANION_HEIGHT: i32 = 48;

/// All rectangles are in physical monitor coordinates. The fallback stays inside
/// the shell view, away from the filename, file type and confirmation controls.
pub(crate) fn resolve_companion_bounds(
    dialog: RECT,
    work: RECT,
    shell: Option<RECT>,
    dpi: u32,
    expanded: bool,
) -> Option<RECT> {
    let scale = |logical: i32| (logical * dpi as i32 + 48) / 96;
    let minimum = scale(if expanded { 112 } else { COMPANION_HEIGHT });
    let preferred = scale(if expanded { 224 } else { COMPANION_HEIGHT });
    let below = dialog.bottom;
    let available = work.bottom - below;
    let (left, right, top, bottom) = if below >= work.top && available >= minimum {
        (
            dialog.left,
            dialog.right,
            below,
            below + preferred.min(available),
        )
    } else {
        let view = shell?;
        let gap = scale(4);
        let bottom = view.bottom.min(work.bottom) - gap;
        let top = (bottom - preferred).max(view.top.max(work.top) + gap);
        (view.left, view.right, top, bottom)
    };
    let width = (right - left).min(scale(560)).min(work.right - work.left);
    if width < scale(240) || bottom - top < minimum || minimum <= 0 {
        return None;
    }
    let centered = left + (right - left - width) / 2;
    let left = centered.clamp(work.left, work.right - width);
    Some(RECT {
        left,
        top,
        right: left + width,
        bottom,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn prefers_one_row_below_and_grows_only_when_searching() {
        let dialog = rect(100, 40, 900, 640);
        let work = rect(0, 0, 1280, 800);
        assert_eq!(
            resolve_companion_bounds(dialog, work, None, 96, false),
            Some(rect(220, 640, 780, 688))
        );
        assert_eq!(
            resolve_companion_bounds(dialog, work, None, 96, true),
            Some(rect(220, 640, 780, 800))
        );
    }

    #[test]
    fn scales_the_toolbar_and_clamps_negative_monitor_origins() {
        let dialog = rect(-2000, -40, -1200, 600);
        let work = rect(-1920, -100, 0, 900);
        assert_eq!(
            resolve_companion_bounds(dialog, work, None, 144, false),
            Some(rect(-1920, 600, -1120, 672))
        );
    }

    #[test]
    fn maximized_dialog_uses_only_the_shell_view_or_hides() {
        let work = rect(0, 0, 1280, 900);
        let shell = rect(250, 160, 1250, 720);
        let result = resolve_companion_bounds(work, work, Some(shell), 96, true);
        assert_eq!(result, Some(rect(470, 492, 1030, 716)));
        assert_eq!(resolve_companion_bounds(work, work, None, 96, false), None);
        assert_eq!(
            resolve_companion_bounds(work, work, Some(rect(0, 0, 800, 100)), 96, true),
            None
        );
    }

    #[test]
    fn visible_border_is_flush_at_125_percent_for_compact_and_expanded_windows() {
        let frame = rect(8, 40, 1272, 712);
        let work = rect(0, 0, 1920, 1080);
        for (expanded, height) in [(false, 60), (true, 280)] {
            assert_eq!(
                resolve_companion_bounds(frame, work, None, 120, expanded),
                Some(rect(290, 712, 990, 712 + height))
            );
            let narrow = rect(60, 40, 650, 712);
            assert_eq!(
                resolve_companion_bounds(narrow, work, None, 120, expanded),
                Some(rect(60, 712, 650, 712 + height))
            );
        }
    }
}
