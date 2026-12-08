// 每个替换窗口都以隐藏的普通窗口开始，关闭旧 HWND 本身就解除了它的桌面挂载。
#[cfg(any(windows, test))]
pub(super) fn configure_replacement(
    enabled: bool,
    mut apply: impl FnMut(bool) -> Result<(), String>,
    persist: impl FnOnce(bool) -> Result<(), String>,
    publish: impl FnOnce(bool),
) -> Result<bool, String> {
    if enabled {
        apply(true)?;
    }
    if let Err(error) = persist(enabled) {
        if let Err(rollback) = apply(!enabled) {
            publish(enabled);
            return Err(format!(
                "{error}; failed to restore previous window mode: {rollback}"
            ));
        }
        publish(!enabled);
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
        let result = configure_replacement(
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
    fn exit_commits_regular_mode_without_detaching_the_fresh_window() {
        let actions = RefCell::new(Vec::new());
        assert_eq!(
            configure_replacement(
                false,
                |_| panic!("new regular window has no desktop parent to detach"),
                |mode| {
                    actions.borrow_mut().push(("save", mode));
                    Ok(())
                },
                |mode| actions.borrow_mut().push(("publish", mode)),
            ),
            Ok(false)
        );
        assert_eq!(actions.into_inner(), [("save", false), ("publish", false)]);
    }

    #[test]
    fn failed_attach_does_not_save_or_publish() {
        let result = configure_replacement(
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
            let result = configure_replacement(
                !previous,
                |mode| {
                    actions.borrow_mut().push(("apply", mode));
                    Ok(())
                },
                |mode| {
                    actions.borrow_mut().push(("save", mode));
                    Err("save failed".into())
                },
                |mode| actions.borrow_mut().push(("publish", mode)),
            );
            assert_eq!(result, Err("save failed".into()));
            let mut expected = Vec::new();
            if !previous {
                expected.push(("apply", true));
            }
            expected.extend([
                ("save", !previous),
                ("apply", previous),
                ("publish", previous),
            ]);
            assert_eq!(actions.into_inner(), expected);
        }
    }

    #[test]
    fn reports_the_new_window_mode_if_save_and_rollback_both_fail() {
        let mut published = None;
        let result = configure_replacement(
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
