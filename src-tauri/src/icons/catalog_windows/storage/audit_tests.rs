use super::*;
use serde_json::json;

#[test]
fn audit_scope_filters_before_probes_without_migration_or_cache_writes() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let path = dir.join("synthetic.json");
    assert!(read_audit_items(&path, vec![]).unwrap().is_empty());
    assert!(read_audit_items(&path, vec!["a".into()]).is_err());
    assert!(!dir.exists());
    std::fs::create_dir(&dir).unwrap();
    let row = |id, hidden| {
        json!({
            "id":id,"hidden":hidden,"name":"example","key":id,
            "path":format!("C:/{id}.lnk"),"target_path":"C:/a.exe","item_type":"shortcut",
            "launch_arguments":"", "working_directory":"", "automatic_target_icon_cache":true,"icon":"old"
        })
    };
    let mut data = json!({"version":ICON_SNAPSHOT_VERSION,"icons":[row("a",false),row("b",true),row("c",false)]});
    let scope = || vec!["a".into(), "b".into()];
    let bytes = serde_json::to_vec(&data).unwrap();
    std::fs::write(&path, &bytes).unwrap();
    let probes: Vec<_> = read_audit_items(&path, scope())
        .unwrap()
        .into_iter()
        .map(|i| i.id)
        .collect();
    assert_eq!(probes, ["a"]);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    for invalid in [
        vec!["".into()],
        vec!["*".into()],
        vec!["a".into(), "a".into()],
    ] {
        assert!(read_audit_items(&path, invalid).is_err());
    }
    for key in ["hidden", "launch_arguments", "working_directory"] {
        let mut legacy = data.clone();
        legacy["icons"][0].as_object_mut().unwrap().remove(key);
        std::fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();
        assert!(read_audit_items(&path, scope()).is_err());
    }
    data["version"] = json!(0);
    for invalid in [serde_json::to_vec(&data).unwrap(), b"invalid".to_vec()] {
        std::fs::write(&path, &invalid).unwrap();
        assert!(read_audit_items(&path, scope()).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), invalid);
    }
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}
