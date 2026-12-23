use windows::Win32::Foundation::RECT;

pub(crate) const COMPANION_HEIGHT: i32 = 48;
// The results viewport fits five 60px rows plus the divider.
const EXPANDED_HEIGHT: i32 = 360;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CompanionLayout {
    pub bounds: RECT,
    // Also computed while compact, so the input is anchored before resize.
    pub opens_up: bool,
}

// WebView2 can round a fractional viewport up by a physical pixel. When
// shrinking above the input, use whole DIPs that also land on physical pixels
// (e.g. multiples of 5 physical pixels at 125%), keeping its bottom fixed.
fn aligned_growth(available: i32, dpi: i32) -> i32 {
    let (mut divisor, mut remainder) = (dpi, 96);
    while remainder != 0 {
        (divisor, remainder) = (remainder, divisor % remainder);
    }
    let step = dpi / divisor;
    available - available % step
}

/// All rectangles are in physical monitor coordinates. The input follows the
/// painted bottom edge even when that leaves it outside the work area.
pub(crate) fn resolve_companion_layout(
    dialog: RECT,
    work: RECT,
    dpi: u32,
    expanded: bool,
) -> Option<CompanionLayout> {
    let scale = |logical: i32| (logical * dpi as i32 + 48) / 96;
    let row = scale(COMPANION_HEIGHT);
    let anchor = dialog.bottom;
    let above = anchor - dialog.top.max(work.top);
    let min_width = scale(240);
    let dialog_width = dialog.right - dialog.left;
    if row <= 0 || above < 0 || dialog_width.min(work.right - work.left) < min_width {
        return None;
    }

    // Fit the visible span, but never slide past the dialog's sides to keep
    // the minimum width on screen when only a sliver of the dialog remains.
    let visible_width = dialog.right.min(work.right) - dialog.left.max(work.left);
    let width = visible_width.clamp(min_width, scale(560));
    let centered = dialog.left + (dialog_width - width) / 2;
    let left = centered
        .clamp(work.left, work.right - width)
        .clamp(dialog.left, dialog.right - width);

    let below = (work.bottom - (anchor + row)).max(0);
    let preferred = scale(EXPANDED_HEIGHT) - row;
    let opens_up = below < preferred && above >= below;
    let extra = if !expanded {
        0
    } else if !opens_up {
        preferred.min(below)
    } else if above < preferred {
        aligned_growth(above, dpi as i32)
    } else {
        preferred
    };
    let top = if opens_up { anchor - extra } else { anchor };
    Some(CompanionLayout {
        bounds: RECT {
            left,
            top,
            right: left + width,
            bottom: top + row + extra,
        },
        opens_up,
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

    // The header occupies the first 44 logical pixels of the 48px row;
    // the remaining shadow stays below it in both orientations.
    fn input_row(layout: CompanionLayout, height: i32) -> RECT {
        let bounds = layout.bounds;
        let top = if layout.opens_up {
            bounds.bottom - height
        } else {
            bounds.top
        };
        rect(bounds.left, top, bounds.right, top + height)
    }

    #[test]
    fn dragging_past_the_screen_edge_only_flips_the_results() {
        let work = rect(0, 0, 1280, 900);
        for space in [361, 360, 359, 224, 223, 112, 111, 48, 47, 0, -80, 48, 360] {
            let edge = work.bottom - space;
            let dialog = rect(100, edge - 550, 900, edge);
            let resolve = |expanded| resolve_companion_layout(dialog, work, 96, expanded).unwrap();
            let compact = resolve(false);
            let expanded = resolve(true);
            let expected = rect(220, edge, 780, edge + 48);
            assert_eq!(compact.bounds, expected);
            assert_eq!(compact.opens_up, space < 360);
            assert_eq!(expanded.opens_up, compact.opens_up);
            assert_eq!(input_row(expanded, 48), expected);
            assert_eq!(expanded.bounds.bottom - expanded.bounds.top, 360);
        }
    }

    #[test]
    fn scales_the_toolbar_and_clamps_negative_monitor_origins() {
        let dialog = rect(-2000, -40, -1200, 600);
        let work = rect(-1920, -100, 0, 900);
        let compact = resolve_companion_layout(dialog, work, 144, false).unwrap();
        let expanded = resolve_companion_layout(dialog, work, 144, true).unwrap();
        assert_eq!(compact.bounds, rect(-1920, 600, -1200, 672));
        assert_eq!(expanded.bounds, rect(-1920, 132, -1200, 672));
        assert_eq!(input_row(expanded, 72), compact.bounds);
    }

    #[test]
    fn maximized_dialog_keeps_input_outside_and_results_flush_with_its_bottom() {
        let work = rect(0, 0, 1280, 900);
        let compact = resolve_companion_layout(work, work, 96, false).unwrap();
        let expanded = resolve_companion_layout(work, work, 96, true).unwrap();
        assert!(expanded.opens_up);
        assert_eq!(compact.bounds, rect(360, 900, 920, 948));
        assert_eq!(expanded.bounds, rect(360, 588, 920, 948));
        assert_eq!(input_row(expanded, 48), compact.bounds);
    }

    #[test]
    fn upward_results_stay_inside_short_dialogs_at_both_screen_corners() {
        let work = rect(0, 0, 1280, 900);
        for (left, expected_left, expected_right) in [
            (-440, 0, 360),
            (920, 920, 1280),
            (-700, -140, 100),
            (1180, 1180, 1420),
        ] {
            let dialog = rect(left, 700, left + 800, 860);
            let expanded = resolve_companion_layout(dialog, work, 96, true).unwrap();
            assert!(expanded.opens_up);
            assert_eq!(
                expanded.bounds,
                rect(expected_left, 700, expected_right, 908)
            );
            assert_eq!(input_row(expanded, 48).top, 860);
        }
    }

    #[test]
    fn constrained_space_shrinks_results_on_the_roomier_side_and_preserves_the_bar() {
        let work = rect(0, 0, 800, 220);
        for (edge, up, top, bottom) in [(30, false, 30, 220), (130, true, 0, 178)] {
            let dialog = rect(0, -300, 800, edge);
            let result = resolve_companion_layout(dialog, work, 96, true).unwrap();
            assert_eq!(result.opens_up, up);
            assert_eq!(result.bounds, rect(120, top, 680, bottom));
            assert_eq!(input_row(result, 48).top, edge);
        }
    }

    #[test]
    fn visible_border_is_flush_at_125_percent_for_compact_and_expanded_windows() {
        let frame = rect(8, 40, 1272, 712);
        let work = rect(0, 0, 1920, 1200);
        for (expanded, height) in [(false, 60), (true, 450)] {
            let layout = resolve_companion_layout(frame, work, 120, expanded).unwrap();
            assert!(!layout.opens_up);
            assert_eq!(layout.bounds, rect(290, 712, 990, 712 + height));
            let narrow = rect(60, 40, 650, 712);
            let layout = resolve_companion_layout(narrow, work, 120, expanded).unwrap();
            assert_eq!(layout.bounds, rect(60, 712, 650, 712 + height));
        }
    }

    #[test]
    fn negative_monitor_at_125_percent_uses_physical_thresholds() {
        let work = rect(-1920, -1080, 0, 0);
        for space in [59, 60, 139, 140, 279, 280, 449, 450] {
            let frame = rect(-1100, -850, -100, -space);
            let resolve = |expanded| resolve_companion_layout(frame, work, 120, expanded).unwrap();
            let compact = resolve(false);
            let expanded = resolve(true);
            assert_eq!(expanded.opens_up, space < 450);
            assert_eq!(input_row(expanded, 60), compact.bounds);
            assert_eq!(compact.bounds.top, -space);
            assert_eq!(expanded.bounds.bottom - expanded.bounds.top, 450);
        }
    }

    #[test]
    fn constrained_webview_growth_uses_whole_logical_and_physical_pixels() {
        let work = rect(0, 0, 2560, 1380);
        for height in 353..=362 {
            let dialog = rect(309, 1300 - height, 991, 1300);
            let compact = resolve_companion_layout(dialog, work, 120, false).unwrap();
            let expanded = resolve_companion_layout(dialog, work, 120, true).unwrap();
            assert_eq!(input_row(expanded, 60), compact.bounds);
            let actual = dialog.bottom - expanded.bounds.top;
            assert_eq!(actual, height - height % 5);
            assert_eq!(actual * 96 % 120, 0);
        }
    }
}
