use crate::icons::RunningAppUpdate;
use std::{
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
mod events;
pub(crate) use events::{covered, install, notify, uninstall, visible};

use crate::icons::{uwp_aumid_from_path, RunningAppEntry, RunningAppState, RunningAppStates};
use crate::process_snapshot::{normalize_image_path, ProcessSnapshot};
use crate::shortcut_target::resolve_shortcut_target;

enum AppIdentity {
    ImagePath(String),
    AppUserModelId(String),
}

impl AppIdentity {
    fn from_target(target: &str) -> Option<Self> {
        if let Some(aumid) = uwp_aumid_from_path(target) {
            return Some(Self::AppUserModelId(aumid.to_lowercase()));
        }
        let path = Path::new(target.trim());
        let is_exe = path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"));
        (path.is_absolute() && is_exe).then(|| Self::ImagePath(normalize_image_path(target)))
    }

    fn for_entry(entry: &RunningAppEntry) -> Option<Self> {
        let target = entry.target_path.trim();
        if !target.is_empty() {
            return Self::from_target(target);
        }
        // Older entries may lack resolved shortcut metadata.
        Self::from_target(&entry.path).or_else(|| {
            let resolved = resolve_shortcut_target(Path::new(entry.path.trim()))?;
            Self::from_target(&resolved)
        })
    }

    fn state(&self, snapshot: &ProcessSnapshot) -> Option<RunningAppState> {
        let (key, foreground, running) = match self {
            Self::ImagePath(path) => (path, &snapshot.foreground_image, &snapshot.image_paths),
            Self::AppUserModelId(id) => (
                id,
                &snapshot.foreground_app_id,
                &snapshot.app_user_model_ids,
            ),
        };
        if foreground.as_ref() == Some(key) {
            Some(RunningAppState::Foreground)
        } else {
            running.contains(key).then_some(RunningAppState::Background)
        }
    }
}

struct TrackedApps {
    revision: String,
    apps: Vec<(AppIdentity, String)>,
    paths: bool,
    aumids: bool,
    snapshot: ProcessSnapshot,
    scanned: Option<Instant>,
}

impl TrackedApps {
    fn new(entries: Vec<RunningAppEntry>) -> Self {
        let apps: Vec<_> = entries
            .into_iter()
            .filter_map(|entry| Some((AppIdentity::for_entry(&entry)?, entry.id)))
            .collect();
        Self {
            revision: uuid::Uuid::new_v4().to_string(),
            paths: apps
                .iter()
                .any(|(app, _)| matches!(app, AppIdentity::ImagePath(_))),
            aumids: apps
                .iter()
                .any(|(app, _)| matches!(app, AppIdentity::AppUserModelId(_))),
            apps,
            snapshot: ProcessSnapshot::default(),
            scanned: None,
        }
    }

    fn refresh(
        &mut self,
        foreground_only: bool,
        covered: bool,
    ) -> Result<RunningAppUpdate, String> {
        if !self.apps.is_empty() {
            let recent = self
                .scanned
                .is_some_and(|time| time.elapsed() < Duration::from_secs(8));
            if foreground_only && recent {
                self.snapshot.update_foreground(self.paths, self.aumids);
            } else {
                self.snapshot = ProcessSnapshot::read(self.paths, self.aumids)
                    .map_err(|error| format!("Could not read the Windows process list: {error}"))?;
                self.scanned = Some(Instant::now());
            }
        }
        Ok(RunningAppUpdate {
            revision: self.revision.clone(),
            states: matching_states(&self.apps, &self.snapshot),
            covered,
        })
    }
}

static TRACKED: Mutex<Option<TrackedApps>> = Mutex::new(None);

pub(crate) fn running_states(
    entries: Option<Vec<RunningAppEntry>>,
    revision: Option<String>,
    foreground_only: bool,
    covered: bool,
) -> Result<RunningAppUpdate, String> {
    let mut current = TRACKED.lock().map_err(|e| e.to_string())?;
    if let Some(entries) = entries {
        *current = Some(TrackedApps::new(entries));
    } else if current
        .as_ref()
        .is_none_or(|old| Some(&old.revision) != revision.as_ref())
    {
        return Err("Running app list changed".into());
    }
    current
        .as_mut()
        .ok_or("Missing running app list")?
        .refresh(foreground_only, covered)
}

fn matching_states(apps: &[(AppIdentity, String)], snapshot: &ProcessSnapshot) -> RunningAppStates {
    apps.iter()
        .filter_map(|(app, id)| app.state(snapshot).map(|state| (id.clone(), state)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, path: &str, target: &str) -> RunningAppEntry {
        RunningAppEntry {
            id: id.into(),
            path: path.into(),
            target_path: target.into(),
        }
    }

    #[test]
    fn matches_full_executable_paths_and_exact_packaged_app_ids() {
        let entries = [
            entry("direct", r"C:\Apps\Editor.exe", ""),
            entry("shortcut", r"C:\Shortcuts\Editor.lnk", "c:/apps/EDITOR.exe"),
            entry("other-install", r"C:\Other\Editor.exe", ""),
            entry(
                "packaged",
                "",
                r"shell:AppsFolder\Publisher.Tools_hash!Paint",
            ),
            entry(
                "other-packaged-entry",
                "",
                r"shell:AppsFolder\Publisher.Tools_hash!View",
            ),
            entry(
                "document-shortcut",
                r"C:\Shortcuts\Readme.lnk",
                r"C:\Docs\Readme.pdf",
            ),
            entry("website", "", "https://example.org/editor.exe"),
        ];
        let apps = entries
            .into_iter()
            .filter_map(|entry| Some((AppIdentity::for_entry(&entry)?, entry.id)))
            .collect::<Vec<_>>();
        let snapshot = ProcessSnapshot {
            image_paths: [normalize_image_path(r"\\?\C:\Apps\Editor.exe")].into(),
            app_user_model_ids: ["publisher.tools_hash!paint".into()].into(),
            foreground_image: Some(normalize_image_path(r"C:\Apps\Editor.exe")),
            foreground_app_id: None,
        };
        assert_eq!(apps.len(), 5);
        assert_eq!(
            matching_states(&apps, &snapshot),
            [
                ("direct".into(), RunningAppState::Foreground),
                ("shortcut".into(), RunningAppState::Foreground),
                ("packaged".into(), RunningAppState::Background)
            ]
            .into()
        );
    }

    #[test]
    fn missing_foreground_window_preserves_running_process_matches() {
        let path = normalize_image_path(r"C:\Apps\Editor.exe");
        let snapshot = ProcessSnapshot {
            image_paths: [path.clone()].into(),
            app_user_model_ids: ["publisher.tools_hash!paint".into()].into(),
            ..ProcessSnapshot::default()
        };
        let apps = vec![
            (AppIdentity::ImagePath(path), "editor".into()),
            (
                AppIdentity::AppUserModelId("publisher.tools_hash!paint".into()),
                "packaged".into(),
            ),
        ];
        assert_eq!(
            matching_states(&apps, &snapshot),
            [
                ("editor".into(), RunningAppState::Background),
                ("packaged".into(), RunningAppState::Background)
            ]
            .into()
        );
    }
}
