use super::*;

const TARGETS: [Target; 2] = [Target::Launchpad, Target::Search];

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Binding {
    pub(super) saved: String,
    pub(super) active: Option<String>,
}

type Pair = [Binding; 2];

pub(super) fn read(bindings: &Bindings, backend: &impl ShortcutBackend) -> Result<Pair, String> {
    let one = |target| {
        Ok::<_, String>(Binding {
            saved: backend.saved(target).ok_or("missing")?,
            active: bindings.status(target).active.clone(),
        })
    };
    Ok([one(Target::Launchpad)?, one(Target::Search)?])
}

fn validate(pair: &mut Pair) -> Result<(), String> {
    let mut reserved = [Vec::new(), Vec::new()];
    for (i, target) in TARGETS.into_iter().enumerate() {
        reserved[i].push(target.normalize(&pair[i].saved)?);
        if let Some(key) = &mut pair[i].active {
            *key = target.normalize(key)?;
            reserved[i].push(key.clone());
        }
    }
    if reserved[0].iter().any(|key| reserved[1].contains(key)) {
        return Err("conflict".into());
    }
    Ok(())
}

// Hold the existing registrar lock across both halves, including recovery. Windows
// may still hand a released chord to another process, so never assume rollback worked.
pub(super) fn replace(
    bindings: &mut Bindings,
    backend: &impl ShortcutBackend,
    expected: Pair,
    mut next: Pair,
) -> Result<(), String> {
    if read(bindings, backend)? != expected {
        return Err("conflict".into());
    }
    let ordinary = next.each_ref().map(|v| v.active.as_ref() == Some(&v.saved));
    validate(&mut next)?;
    // For an ordinary single edit keep the old chord registered until the new
    // one is saved. Only exchanges and divergent fallback restoration need the
    // two-phase path below. Preserve the exact former spelling on undo.
    if let Some(i) = (0..2).find(|&i| next[i] != expected[i] && next[1 - i] == expected[1 - i]) {
        let target = TARGETS[i];
        if ordinary[i] {
            return bindings.update(backend, target, &next[i].saved).map(|_| ());
        }
    }
    let original = [bindings.launchpad.clone(), bindings.search.clone()];
    let applied = change(bindings, backend, &next, false);
    if !applied && change(bindings, backend, &expected, true) {
        return Err("failed".into());
    }
    refresh_status(bindings, backend, &original, &expected);
    if applied {
        Ok(())
    } else {
        Err("partial".into())
    }
}

fn change(
    bindings: &mut Bindings,
    backend: &impl ShortcutBackend,
    goal: &Pair,
    restoring: bool,
) -> bool {
    let mut failed = false;
    // An exchange must release both old keys before either can be claimed.
    for (i, target) in TARGETS.into_iter().enumerate() {
        let status = bindings.pair(target).0;
        if status.active != goal[i].active {
            if let Some(key) = &status.active {
                if backend.unregister(key).is_err() {
                    if !restoring {
                        return false;
                    }
                    failed = true;
                    continue;
                }
                status.active = None;
            }
        }
    }
    for (i, target) in TARGETS.into_iter().enumerate() {
        let (status, other) = bindings.pair(target);
        if status.active.is_none() {
            if let Some(key) = &goal[i].active {
                if other.active.as_ref() == Some(key) || backend.register(target, key).is_err() {
                    if !restoring {
                        return false;
                    }
                    failed = true;
                } else {
                    status.active = Some(key.clone());
                }
            }
        }
    }
    for (i, target) in TARGETS.into_iter().enumerate() {
        if backend.saved(target).as_ref() != Some(&goal[i].saved)
            && backend.save(target, Some(&goal[i].saved)).is_err()
        {
            if !restoring {
                return false;
            }
            failed = true;
        }
    }
    !failed && read(bindings, backend).as_ref() == Ok(goal)
}

fn refresh_status(
    bindings: &mut Bindings,
    backend: &impl ShortcutBackend,
    original: &[ShortcutStatus; 2],
    expected: &Pair,
) {
    for (i, target) in TARGETS.into_iter().enumerate() {
        let status = bindings.pair(target).0;
        if status.active == original[i].active
            && backend.saved(target).as_ref() == Some(&expected[i].saved)
        {
            continue;
        }
        status.notified = false;
        status.unavailable.clear();
        if let Some(key) = backend
            .saved(target)
            .and_then(|s| target.normalize(&s).ok())
        {
            if status.active.as_ref() != Some(&key) {
                status.unavailable.push(key);
            }
        }
    }
}

#[tauri::command]
pub(crate) fn get_shortcut_pair(
    app: AppHandle,
    state: tauri::State<'_, LaunchpadShortcutState>,
) -> Result<Pair, String> {
    read(&state.lock(), &app)
}

#[tauri::command]
pub(crate) fn replace_shortcut_pair(
    app: AppHandle,
    state: tauri::State<'_, LaunchpadShortcutState>,
    expected: Pair,
    next: Pair,
) -> Result<(), String> {
    let mut bindings = state.lock();
    let recovering = !bindings.launchpad.unavailable.is_empty();
    replace(&mut bindings, &app, expected, next)?;
    let restored = recovering && bindings.launchpad.unavailable.is_empty();
    drop(bindings);
    if restored {
        let _ = app.emit_to("main", "desktopgo:launchpad-shortcut-restored", ());
    }
    Ok(())
}
