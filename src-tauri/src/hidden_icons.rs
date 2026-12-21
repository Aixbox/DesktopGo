//! Window-scoped, in-memory grants. No grant or password is part of the icon library.
mod password;

use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, Window};
use uuid::Uuid;

const LOCKED: &str = "hidden_icons_locked";
const UNAVAILABLE: &str = "hidden_password_unavailable";

#[derive(Default)]
struct Grants {
    // Reserving a slot before verifying also makes a concurrent lock definitive.
    windows: HashMap<String, Grant>,
}

struct Grant {
    id: Uuid,
    verified: bool,
}

impl Grants {
    fn reserve(&mut self, label: &str) -> Result<Uuid, String> {
        if !matches!(label, "main" | "settings") {
            return Err(LOCKED.into());
        }
        let id = Uuid::new_v4();
        self.windows.insert(
            label.to_owned(),
            Grant {
                id,
                verified: false,
            },
        );
        Ok(id)
    }

    fn confirm(&mut self, label: &str, id: Uuid) -> Result<String, String> {
        let grant = self
            .windows
            .get_mut(label)
            .filter(|grant| grant.id == id)
            .ok_or(LOCKED)?;
        grant.verified = true;
        Ok(id.to_string())
    }

    fn check(&self, label: &str, access: &str) -> Result<(), String> {
        if self
            .windows
            .get(label)
            .is_some_and(|grant| grant.verified && grant.id.to_string() == access)
        {
            return Ok(());
        }
        Err(LOCKED.into())
    }

    fn lock(&mut self, label: &str, access: Option<&str>) {
        if access.is_none_or(|id| self.check(label, id).is_ok()) {
            self.windows.remove(label);
        }
    }
}

#[derive(Default)]
pub(crate) struct Access(Mutex<Grants>);

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    crate::storage_profile::app_local_data_path(app, "hidden-icons.phc")
        .map_err(|_| UNAVAILABLE.into())
}

pub(crate) fn require_password(app: &AppHandle) -> Result<(), String> {
    password::require(&path(app)?)
}

pub(crate) fn check(window: &Window, access: &str) -> Result<(), String> {
    window
        .state::<Access>()
        .0
        .lock()
        .map_err(|_| LOCKED)?
        .check(window.label(), access)
}

/// An editor targets exactly one list. Recheck after waiting for the library
/// lock and before publishing data or committing a potentially slow edit.
pub(crate) struct EditAccess<'a> {
    window: &'a Window,
    token: Option<&'a str>,
}

impl<'a> EditAccess<'a> {
    pub(crate) fn new(window: &'a Window, token: Option<&'a str>) -> Self {
        Self { window, token }
    }

    pub(crate) fn hidden(&self) -> bool {
        self.token.is_some()
    }

    pub(crate) fn check(&self) -> Result<(), String> {
        if let Some(token) = self.token {
            check(self.window, token)?;
        }
        Ok(())
    }
}

pub(crate) fn revoke(app: &AppHandle, label: &str) {
    if let Ok(mut grants) = app.state::<Access>().0.lock() {
        grants.lock(label, None);
    }
}

#[tauri::command]
pub(crate) fn hidden_password_configured(app: AppHandle) -> Result<bool, String> {
    password::configured(&path(&app)?)
}

#[tauri::command]
pub(crate) async fn set_hidden_password(
    app: AppHandle,
    current: Option<String>,
    password: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        password::set(&path(&app)?, current.as_deref(), &password)?;
        app.state::<Access>()
            .0
            .lock()
            .map_err(|_| LOCKED)?
            .windows
            .clear();
        let _ = app.emit("desktopgo://hidden-password-changed", ());
        Ok(())
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub(crate) async fn unlock_hidden_icons(
    window: Window,
    password: String,
) -> Result<String, String> {
    let file = path(window.app_handle())?;
    let state = window.state::<Access>();
    let id = state
        .0
        .lock()
        .map_err(|_| LOCKED)?
        .reserve(window.label())?;
    tauri::async_runtime::spawn_blocking(move || password::authenticate(&file, &password))
        .await
        .map_err(|_| UNAVAILABLE)??;
    let mut grants = state.0.lock().map_err(|_| LOCKED)?;
    grants.confirm(window.label(), id)
}

#[tauri::command]
pub(crate) fn lock_hidden_icons(window: Window, access: Option<String>) -> Result<(), String> {
    window
        .state::<Access>()
        .0
        .lock()
        .map_err(|_| LOCKED)?
        .lock(window.label(), access.as_deref());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_grants_are_window_bound_revocable_and_never_reused() {
        let mut grants = Grants::default();
        assert!(grants.reserve("ai").is_err());
        let pending = grants.reserve("main").unwrap();
        assert!(grants.check("main", &pending.to_string()).is_err());
        grants.lock("main", None);
        assert!(grants.confirm("main", pending).is_err());
        let id = grants.reserve("main").unwrap();
        let access = grants.confirm("main", id).unwrap();
        assert!(grants.check("settings", &access).is_err());
        assert!(grants.check("main", "").is_err());
        let id = grants.reserve("settings").unwrap();
        let settings = grants.confirm("settings", id).unwrap();
        grants.check("main", &access).unwrap();
        grants.lock("main", None);
        assert!(grants.check("main", &access).is_err());
        grants.check("settings", &settings).unwrap();
        let id = grants.reserve("main").unwrap();
        let reopened = grants.confirm("main", id).unwrap();
        grants.lock("main", Some(&access));
        assert!(grants.check("main", &access).is_err());
        grants.check("main", &reopened).unwrap();
        grants.lock("settings", Some(&settings));
        assert!(grants.check("settings", &settings).is_err());
    }
}
