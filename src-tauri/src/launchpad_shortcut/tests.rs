use super::*;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use Target::{Launchpad, Search};

#[derive(Default)]
struct Backend {
    preferences: RefCell<HashMap<&'static str, String>>,
    registered: RefCell<HashMap<String, Target>>,
    attempts: RefCell<Vec<String>>,
    occupied: RefCell<HashSet<String>>,
    fail_save: Cell<bool>,
    fail_remove: Cell<Option<&'static str>>,
}

impl ShortcutBackend for Backend {
    fn register(&self, target: Target, key: &str) -> Result<(), String> {
        self.attempts.borrow_mut().push(key.into());
        if self.occupied.borrow().contains(key) {
            return Err("HotKey already registered".into());
        }
        assert!(self
            .registered
            .borrow_mut()
            .insert(key.into(), target)
            .is_none());
        Ok(())
    }

    fn unregister(&self, key: &str) -> Result<(), String> {
        if self.fail_remove.get() == Some(key) {
            return Err("unregister failed".into());
        }
        assert!(self.registered.borrow_mut().remove(key).is_some());
        Ok(())
    }

    fn saved(&self, target: Target) -> Option<String> {
        self.preferences.borrow().get(target.setting()).cloned()
    }

    fn save(&self, target: Target, value: Option<&str>) -> Result<(), String> {
        if self.fail_save.get() {
            return Err("disk unavailable".into());
        }
        let mut preferences = self.preferences.borrow_mut();
        if let Some(value) = value {
            preferences.insert(target.setting(), value.to_owned());
        } else {
            preferences.remove(target.setting());
        }
        Ok(())
    }
}

impl Backend {
    fn start(&self, product: &str) -> Bindings {
        self.registered.borrow_mut().clear();
        Bindings::initialize(self, &crate::edition::for_product(product))
    }

    fn fire(&self, key: &str, state: ShortcutState) -> Vec<Target> {
        let shortcut: Shortcut = key.parse().unwrap();
        let event = ShortcutEvent {
            id: shortcut.id(),
            state,
        };
        let calls = RefCell::new(Vec::new());
        if let Some(target) = self.registered.borrow().get(&shortcut.to_string()) {
            target.dispatch(
                event,
                || calls.borrow_mut().push(Launchpad),
                || calls.borrow_mut().push(Search),
            );
        }
        calls.into_inner()
    }
}

#[test]
fn edition_defaults_dispatch_to_separate_windows_only_on_release() {
    let product = |config: &str| {
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        config["productName"].as_str().unwrap().to_owned()
    };
    let release = product(include_str!("../../tauri.conf.json"));
    let test = product(include_str!("../../tauri.nsis.test.conf.json"));
    let mut keys = HashSet::new();
    let mut cli_names = HashSet::new();
    for (product, main, search) in [
        (release.as_str(), "Ctrl+Space", "Alt+Space"),
        ("DesktopGo Dev", "Ctrl+Shift+Space", "Alt+Shift+Space"),
        (test.as_str(), "Ctrl+Alt+Space", "Ctrl+Alt+Shift+Space"),
    ] {
        let edition = crate::edition::for_product(product);
        assert_eq!((edition.shortcut, edition.search_shortcut), (main, search));
        assert!(cli_names.insert(edition.cli));
        let backend = Backend::default();
        let state = LaunchpadShortcutState(Mutex::new(backend.start(product)));
        assert!(!crate::startup::should_show_on_launch(
            true,
            state.needs_attention()
        ));
        assert!(crate::startup::should_show_on_launch(
            false,
            state.needs_attention()
        ));
        assert!(state.take_notice(true).is_none());
        for (key, target) in [(main, Launchpad), (search, Search)] {
            assert!(keys.insert(normalize(key).unwrap()));
            assert_eq!(backend.saved(target), Some(normalize(key).unwrap()));
            assert!(backend.fire(key, ShortcutState::Pressed).is_empty());
            assert_eq!(backend.fire(key, ShortcutState::Released), [target]);
        }
    }
}

#[test]
fn occupied_launchpad_default_shows_once_when_visible_and_leaves_search_usable() {
    for product in ["DesktopGo", "DesktopGo Dev", "DesktopGo Test"] {
        let backend = Backend::default();
        let edition = crate::edition::for_product(product);
        let key = normalize(edition.shortcut).unwrap();
        backend.occupied.borrow_mut().insert(key.clone());
        let state = LaunchpadShortcutState(Mutex::new(backend.start(product)));
        assert_eq!(backend.attempts.borrow().len(), 2);
        assert!(crate::startup::should_show_on_launch(
            true,
            state.needs_attention()
        ));
        assert!(state.take_notice(false).is_none());
        let notice = state.take_notice(true).unwrap();
        assert_eq!(
            serde_json::to_value(notice).unwrap(),
            serde_json::json!({
                "active": null, "unavailable": [key]
            })
        );
        assert!(state.take_notice(true).is_none());
        assert!(state.needs_attention());
        assert_eq!(
            backend.fire(edition.search_shortcut, ShortcutState::Released),
            [Search]
        );
    }
}

#[test]
fn legacy_launchpad_owns_search_default_until_search_is_reassigned() {
    let backend = Backend::default();
    backend.save(Launchpad, Some("Option + Space")).unwrap();
    let state = LaunchpadShortcutState(Mutex::new(backend.start("DesktopGo")));
    assert_eq!(*backend.attempts.borrow(), ["alt+Space"]);
    assert_eq!(
        backend.fire("Alt+Space", ShortcutState::Released),
        [Launchpad]
    );
    assert_eq!(state.status(Search).unavailable, ["alt+Space"]);
    assert!(state.status(Search).active.is_none());
    assert!(!state.needs_attention());
    assert!(state.take_notice(true).is_none());
    assert!(state.lock().update(&backend, Search, "Alt+Space").is_err());
    state.lock().update(&backend, Search, "Alt+K").unwrap();
    assert!(state.status(Search).unavailable.is_empty());
    let bindings = backend.start("DesktopGo");
    assert_eq!(bindings.launchpad.active.as_deref(), Some("alt+Space"));
    assert_eq!(backend.fire("Alt+K", ShortcutState::Released), [Search]);
}

#[test]
fn occupied_legacy_key_remains_retryable_by_its_original_owner() {
    let backend = Backend::default();
    backend.save(Launchpad, Some("Option + Space")).unwrap();
    backend.occupied.borrow_mut().insert("alt+Space".into());
    let mut bindings = backend.start("DesktopGo");
    assert_eq!(bindings.launchpad.active.as_deref(), Some("control+Space"));
    assert_eq!(bindings.search.unavailable, ["alt+Space"]);
    assert_eq!(backend.saved(Launchpad).as_deref(), Some("Option + Space"));
    backend.occupied.borrow_mut().clear();
    assert!(bindings.update(&backend, Search, "Alt+Space").is_err());
    bindings.update(&backend, Launchpad, "Alt+Space").unwrap();
    assert_eq!(
        backend.fire("Alt+Space", ShortcutState::Released),
        [Launchpad]
    );
    assert!(backend
        .fire("Ctrl+Space", ShortcutState::Released)
        .is_empty());
    bindings.update(&backend, Search, "Alt+K").unwrap();
    assert_eq!(backend.fire("Alt+K", ShortcutState::Released), [Search]);
}

#[test]
fn malformed_saved_key_uses_a_temporary_default_without_losing_the_preference() {
    let backend = Backend::default();
    backend.save(Search, Some("Space")).unwrap();
    let mut bindings = backend.start("DesktopGo");
    assert_eq!(bindings.search.unavailable, ["Space"]);
    assert_eq!(backend.saved(Search).as_deref(), Some("Space"));
    assert!(bindings.update(&backend, Search, "Alt++X").is_err());
    assert_eq!(backend.fire("Alt+Space", ShortcutState::Released), [Search]);
    assert_eq!(
        backend.fire("Ctrl+Space", ShortcutState::Released),
        [Launchpad]
    );
}

#[test]
fn changing_both_bindings_rejects_aliases_and_keeps_each_target_after_restart() {
    let backend = Backend::default();
    let mut bindings = backend.start("DesktopGo");
    for (target, other, original, updated, alias) in [
        (
            Search,
            Launchpad,
            "Alt+Space",
            "Ctrl+Alt+S",
            "Option + Control + KeyS",
        ),
        (
            Launchpad,
            Search,
            "Ctrl+Space",
            "Ctrl+Shift+L",
            "Shift+Control+KeyL",
        ),
    ] {
        let unchanged = backend.saved(other);
        bindings.update(&backend, target, updated).unwrap();
        assert!(backend.fire(original, ShortcutState::Released).is_empty());
        let attempts = backend.attempts.borrow().len();
        assert!(bindings.update(&backend, other, alias).is_err());
        assert!(bindings.update(&backend, other, "Space").is_err());
        assert_eq!(backend.attempts.borrow().len(), attempts);
        assert_eq!(backend.saved(other), unchanged);
        assert_eq!(backend.fire(alias, ShortcutState::Released), [target]);
        assert_eq!(
            backend.fire(&unchanged.unwrap(), ShortcutState::Released),
            [other]
        );
    }
    backend.start("DesktopGo");
    assert_eq!(
        backend.fire("Alt+Ctrl+S", ShortcutState::Released),
        [Search]
    );
    assert_eq!(
        backend.fire("Shift+Ctrl+L", ShortcutState::Released),
        [Launchpad]
    );
}

#[test]
fn requested_search_key_takes_priority_over_temporary_launchpad_fallback() {
    let backend = Backend::default();
    backend.save(Launchpad, Some("Alt+K")).unwrap();
    backend.save(Search, Some("Ctrl+Space")).unwrap();
    backend.occupied.borrow_mut().insert("alt+KeyK".into());
    let state = LaunchpadShortcutState(Mutex::new(backend.start("DesktopGo")));
    assert_eq!(
        state.status(Launchpad).unavailable,
        ["alt+KeyK", "control+Space"]
    );
    assert!(state.status(Launchpad).active.is_none());
    assert!(state.lock().update(&backend, Search, "Alt+K").is_err());
    state.lock().update(&backend, Launchpad, "Alt+P").unwrap();
    assert!(!state.needs_attention());
    assert!(state.take_notice(true).is_none());
    assert_eq!(
        backend.fire("Ctrl+Space", ShortcutState::Released),
        [Search]
    );
}

#[test]
fn occupied_preferences_keep_edition_fallbacks_until_retry_or_explicit_save() {
    let backend = Backend::default();
    backend.save(Launchpad, Some("control+Space")).unwrap();
    backend.save(Search, Some("Alt+K")).unwrap();
    backend
        .occupied
        .borrow_mut()
        .extend(["control+Space".into(), "alt+KeyK".into()]);
    let mut bindings = backend.start("DesktopGo Dev");
    assert_eq!(bindings.launchpad.unavailable, ["control+Space"]);
    assert_eq!(bindings.search.unavailable, ["alt+KeyK"]);
    assert_eq!(
        backend.fire("Ctrl+Shift+Space", ShortcutState::Released),
        [Launchpad]
    );
    assert_eq!(
        backend.fire("Alt+Shift+Space", ShortcutState::Released),
        [Search]
    );
    assert!(bindings.update(&backend, Search, "Alt+K").is_err());
    assert_eq!(backend.saved(Search).as_deref(), Some("Alt+K"));
    assert_eq!(backend.saved(Launchpad).as_deref(), Some("control+Space"));
    let attempts = backend.attempts.borrow().len();
    bindings
        .update(&backend, Launchpad, "Ctrl+Shift+Space")
        .unwrap();
    assert_eq!(backend.attempts.borrow().len(), attempts);
    assert!(bindings.launchpad.unavailable.is_empty());
    backend.occupied.borrow_mut().clear();
    bindings.update(&backend, Search, "Alt+K").unwrap();
    assert!(bindings.search.unavailable.is_empty());
    assert!(backend
        .fire("Alt+Shift+Space", ShortcutState::Released)
        .is_empty());
    assert_eq!(backend.fire("Alt+K", ShortcutState::Released), [Search]);
}

#[test]
fn failed_save_or_unregister_restores_preferences_and_keeps_prior_working_keys() {
    let backend = Backend::default();
    backend.save(Search, Some("Alt+K")).unwrap();
    backend.occupied.borrow_mut().insert("alt+KeyK".into());
    let mut bindings = backend.start("DesktopGo");
    let saved = backend.preferences.borrow().clone();
    let registered = backend.registered.borrow().clone();
    for target in [Launchpad, Search] {
        let old = if target == Launchpad {
            "control+Space"
        } else {
            "alt+Space"
        };
        for storage_error in [true, false] {
            backend.fail_save.set(storage_error);
            backend.fail_remove.set((!storage_error).then_some(old));
            assert!(bindings.update(&backend, target, "Ctrl+K").is_err());
            assert_eq!(*backend.preferences.borrow(), saved);
            assert_eq!(*backend.registered.borrow(), registered);
            assert_eq!(bindings.search.unavailable, ["alt+KeyK"]);
            assert_eq!(bindings.status(target).active.as_deref(), Some(old));
        }
    }
}
