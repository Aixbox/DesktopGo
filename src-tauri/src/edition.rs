// The installer, Run entry and CLI directory all use Tauri's productName.
pub(crate) struct Edition {
    pub shortcut: &'static str,
    pub cli: &'static str,
}

pub(crate) fn for_product(product: &str) -> Edition {
    match product {
        "DesktopGo Test" => Edition {
            shortcut: "Ctrl+Alt+Space",
            cli: "desktopgo-test-cli",
        },
        _ => Edition {
            shortcut: "Ctrl+Space",
            cli: "desktopgo-cli",
        },
    }
}
