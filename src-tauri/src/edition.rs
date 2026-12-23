const DEV_PRODUCT: &str = "DesktopGo Dev";
pub(crate) const DOUBLE_CTRL: &str = "Ctrl+Ctrl";

// The single-instance plugin reads the identifier before setup. The CLI uses the
// package name for both its install directory and its pipe discovery file.
pub(crate) fn configure_context(context: &mut tauri::Context<tauri::Wry>) {
    if cfg!(debug_assertions) {
        context.config_mut().identifier.push_str(".dev");
        context.config_mut().product_name = Some(DEV_PRODUCT.into());
        context.package_info_mut().name = DEV_PRODUCT.into();
    }
}

pub(crate) struct Edition {
    pub shortcut: &'static str,
    pub search_shortcut: &'static str,
    pub search_fallback: &'static str,
    pub cli: &'static str,
}

pub(crate) fn for_product(product: &str) -> Edition {
    let (shortcut, search_fallback, cli) = match product {
        DEV_PRODUCT => ("Ctrl+Shift+Space", "Alt+Shift+Space", "desktopgo-dev-cli"),
        "DesktopGo Test" => (
            "Ctrl+Alt+Space",
            "Ctrl+Alt+Shift+Space",
            "desktopgo-test-cli",
        ),
        _ => ("Ctrl+Space", "Alt+Space", "desktopgo-cli"),
    };
    Edition {
        shortcut,
        search_shortcut: if cfg!(windows) {
            DOUBLE_CTRL
        } else {
            search_fallback
        },
        search_fallback,
        cli,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_scopes_single_instance_and_cli_before_plugin_setup() {
        let mut context = tauri::generate_context!();
        configure_context(&mut context);
        let config = context.config();
        let product = &context.package_info().name;
        assert_eq!(config.product_name.as_ref(), Some(product));
        if cfg!(debug_assertions) {
            assert_eq!(config.identifier, "com.aixbox.desktopgo.dev");
            assert_eq!(product, "DesktopGo Dev");
            assert_eq!(for_product(product).cli, "desktopgo-dev-cli");
        } else {
            assert_eq!(config.identifier, "com.aixbox.desktopgo");
            assert_eq!(product, "DesktopGo");
        }
    }
}
