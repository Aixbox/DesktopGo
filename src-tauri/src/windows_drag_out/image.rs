use std::path::Path;

use windows::core::{Result, HSTRING};
use windows::Win32::{
    Foundation::{COLORREF, E_FAIL, HWND, POINT, SIZE},
    Graphics::Gdi::{DeleteObject, GetObjectW, BITMAP, HBITMAP},
    System::Com::{CoCreateInstance, IDataObject, CLSCTX_INPROC_SERVER},
    UI::{
        HiDpi::GetDpiForWindow,
        Shell::{
            CLSID_DragDropHelper, IDragSourceHelper, IShellItemImageFactory,
            SHCreateItemFromParsingName, SHDRAGIMAGE, SIIGBF_ICONONLY, SIIGBF_SCALEUP,
        },
    },
};

use crate::icons::DragOutAnchor;

pub(super) fn initialize(
    object: &IDataObject,
    path: &Path,
    source: HWND,
    anchor: Option<DragOutAnchor>,
) -> Result<()> {
    let helper = unsafe { CoCreateInstance(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER) }?;
    // The WebView does not supply DI_GETDRAGIMAGE. InitializeFromWindow can
    // succeed without attaching DragImageBits, so always supply our bitmap.
    let side = 48 * unsafe { GetDpiForWindow(source) }.clamp(96, 384) as i32 / 96;
    let factory: IShellItemImageFactory =
        unsafe { SHCreateItemFromParsingName(&HSTRING::from(path), None) }?;
    let bitmap = unsafe {
        factory.GetImage(
            SIZE { cx: side, cy: side },
            SIIGBF_ICONONLY | SIIGBF_SCALEUP,
        )
    }?;
    initialize_bitmap(&helper, object, bitmap, anchor)
}

fn initialize_bitmap(
    helper: &IDragSourceHelper,
    object: &IDataObject,
    bitmap: HBITMAP,
    anchor: Option<DragOutAnchor>,
) -> Result<()> {
    let result = (|| {
        let mut description = BITMAP::default();
        let bytes = unsafe {
            GetObjectW(
                bitmap.into(),
                size_of::<BITMAP>() as i32,
                Some((&mut description as *mut BITMAP).cast()),
            )
        };
        if bytes == 0 || description.bmWidth <= 0 || description.bmHeight <= 0 {
            return Err(E_FAIL.into());
        }
        let size = SIZE {
            cx: description.bmWidth,
            cy: description.bmHeight,
        };
        let anchor = anchor.unwrap_or(DragOutAnchor { x: 0.5, y: 0.5 });
        let drag_image = SHDRAGIMAGE {
            sizeDragImage: size,
            ptOffset: POINT {
                x: offset(anchor.x, size.cx),
                y: offset(anchor.y, size.cy),
            },
            hbmpDragImage: bitmap,
            crColorKey: COLORREF(u32::MAX),
        };
        unsafe { helper.InitializeFromBitmap(&drag_image, object) }
    })();
    // On success the Shell takes ownership of the bitmap.
    if result.is_err() {
        let _ = unsafe { DeleteObject(bitmap.into()) };
    }
    result
}

fn offset(anchor: f64, length: i32) -> i32 {
    let anchor = if anchor.is_finite() {
        anchor.clamp(0.0, 1.0)
    } else {
        0.5
    };
    (anchor * f64::from(length - 1)).round() as i32
}

#[cfg(test)]
mod tests {
    use super::offset;

    #[test]
    fn drag_bitmap_uses_the_tile_press_anchor_within_the_physical_bitmap() {
        assert_eq!(offset(0.25, 65), 16);
        assert_eq!(offset(0.75, 65), 48);
        assert_eq!(offset(-1.0, 65), 0);
        assert_eq!(offset(2.0, 65), 64);
        assert_eq!(offset(f64::NAN, 65), 32);
    }
}
