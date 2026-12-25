use super::*;
use std::cell::RefCell;

fn icon(path: &str, target: &str) -> SnapshotIconItem {
    serde_json::from_value(serde_json::json!({
        "id":"example", "key":"example", "name":"untrusted", "item_type":"shortcut",
        "path":path,"target_path":target
    }))
    .unwrap()
}

#[test]
fn audit_never_probes_untrusted_locations_or_resolves_empty_shortcuts() {
    for value in [
        "",
        "shell:example",
        "../file",
        r"\\host\share",
        r"\\?\C:\secret",
        r"C:\file:stream",
        r"C:\..\a",
        r"C:\nul.txt",
        "run://command",
    ] {
        for item in [icon(r"C:\a.lnk", value), icon(value, r"C:\a.exe")] {
            assert_eq!(
                audit_reason_with(&item, |_| panic!("unexpected probe")),
                Some("target_unresolved")
            );
        }
    }
    let mut web = icon("https://example.org", "https://example.org");
    web.item_type = "website".into();
    assert_eq!(
        audit_reason_with(&web, |_| panic!("unexpected probe")),
        None
    );
}

#[test]
fn audit_distinguishes_missing_from_inaccessible_and_offline() {
    let item = icon(r"C:\a.lnk", r"D:\a.exe");
    for (problem, root_available, expected) in [
        (ErrorKind::PermissionDenied, true, "target_unresolved"),
        (ErrorKind::Unsupported, true, "target_unresolved"),
        (ErrorKind::NotFound, false, "target_unresolved"),
        (ErrorKind::NotFound, true, "target_missing"),
    ] {
        let probes = RefCell::new(Vec::new());
        assert_eq!(
            audit_reason_with(&item, |p| {
                probes.borrow_mut().push(p.to_owned());
                if p == Path::new(&item.path) || (root_available && p == Path::new(r"D:\")) {
                    Ok(())
                } else {
                    Err(problem)
                }
            }),
            Some(expected)
        );
        assert_eq!(
            probes.borrow().len(),
            if problem == ErrorKind::NotFound { 3 } else { 2 }
        );
    }
    assert_eq!(
        audit_reason_with(&item, |p| if p == Path::new(&item.path) {
            Err(ErrorKind::NotFound)
        } else {
            Ok(())
        }),
        Some("entry_missing")
    );
    assert_eq!(audit_reason_with(&item, |_| Ok(())), None);
}
