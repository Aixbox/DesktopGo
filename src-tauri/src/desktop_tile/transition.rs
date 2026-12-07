pub(super) fn change(
    previous: bool,
    enabled: bool,
    mut apply: impl FnMut(bool) -> Result<(), String>,
    persist: impl FnOnce(bool) -> Result<(), String>,
    publish: impl FnOnce(bool),
) -> Result<bool, String> {
    if previous == enabled {
        return Ok(enabled);
    }
    apply(enabled)?;
    if let Err(error) = persist(enabled) {
        if let Err(rollback) = apply(previous) {
            publish(enabled);
            return Err(format!(
                "{error}; failed to restore previous window mode: {rollback}"
            ));
        }
        return Err(error);
    }
    publish(enabled);
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn success_publishes_only_after_native_mode_and_settings_are_committed() {
        let actions = RefCell::new(Vec::new());
        let result = change(
            false,
            true,
            |mode| {
                actions.borrow_mut().push(("apply", mode));
                Ok(())
            },
            |mode| {
                actions.borrow_mut().push(("save", mode));
                Ok(())
            },
            |mode| actions.borrow_mut().push(("publish", mode)),
        );
        assert_eq!(result, Ok(true));
        assert_eq!(
            actions.into_inner(),
            [("apply", true), ("save", true), ("publish", true)]
        );
    }

    #[test]
    fn repeated_mode_does_not_reparent_or_overwrite_the_original_window_snapshot() {
        assert_eq!(
            change(
                true,
                true,
                |_| panic!("must not reparent again"),
                |_| panic!("must not save again"),
                |_| panic!("must not publish again"),
            ),
            Ok(true)
        );
    }

    #[test]
    fn failed_attach_does_not_save_or_publish() {
        let result = change(
            false,
            true,
            |_| Err("attach failed".into()),
            |_| panic!("must not persist an unsuccessful attach"),
            |_| panic!("must not publish an unsuccessful attach"),
        );
        assert_eq!(result, Err("attach failed".into()));
    }

    #[test]
    fn failed_save_reverses_both_mode_changes() {
        for previous in [false, true] {
            let actions = RefCell::new(Vec::new());
            let result = change(
                previous,
                !previous,
                |mode| {
                    actions.borrow_mut().push(("apply", mode));
                    Ok(())
                },
                |mode| {
                    actions.borrow_mut().push(("save", mode));
                    Err("save failed".into())
                },
                |_| panic!("must not publish a rolled-back change"),
            );
            assert_eq!(result, Err("save failed".into()));
            assert_eq!(
                actions.into_inner(),
                [
                    ("apply", !previous),
                    ("save", !previous),
                    ("apply", previous)
                ]
            );
        }
    }

    #[test]
    fn reports_the_new_window_mode_if_save_and_rollback_both_fail() {
        let mut published = None;
        let result = change(
            false,
            true,
            |mode| {
                if mode {
                    Ok(())
                } else {
                    Err("rollback failed".into())
                }
            },
            |_| Err("save failed".into()),
            |mode| published = Some(mode),
        );
        assert_eq!(published, Some(true));
        let error = result.unwrap_err();
        assert!(error.contains("save failed") && error.contains("rollback failed"));
    }
}
