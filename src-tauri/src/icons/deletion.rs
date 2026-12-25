use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::InvokeBody;

pub(crate) const CONFLICT: &str = "entry-conflict";

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    Launchpad,
    ManagerSingle,
    ManagerBulk,
    Invalid,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Displayed {
    pub id: String,
    pub name: String,
    pub path: String,
    pub target_path: String,
    pub preserve_source_files: bool,
    pub reason: Option<String>,
    pub item_type: Option<String>,
    pub origin: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Batch {
    pub mode: Mode,
    pub hidden: bool,
    pub policy: [bool; 2],
    pub items: Vec<Displayed>,
}

impl Batch {
    pub fn authorize(&self, label: &str, hidden: bool) -> Result<(), String> {
        let authorized = match self.mode {
            Mode::Launchpad => label == "main" && !hidden,
            Mode::ManagerSingle => label == "settings" && self.items.len() == 1,
            Mode::ManagerBulk => label == "settings" && self.preserve(),
            Mode::Invalid => label == "settings" && !hidden && self.preserve(),
        };
        if !authorized || self.hidden != hidden || self.items.is_empty() {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    fn preserve(&self) -> bool {
        self.items.iter().all(|row| row.preserve_source_files)
    }
}

pub(crate) enum Guard {
    Legacy,
    Managed(String),
    Rollback(String, [String; 2]),
    Manual(Batch, String),
}

fn managed(version: String, layouts: Option<&Value>) -> Result<Guard, String> {
    let Some(value) = layouts else {
        return Ok(Guard::Managed(version));
    };
    let hashes: [String; 2] = serde_json::from_value(value.clone()).map_err(|_| CONFLICT)?;
    if hashes
        .iter()
        .any(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(CONFLICT.into());
    }
    Ok(Guard::Rollback(version, hashes))
}

pub(crate) fn parse(
    body: &InvokeBody,
    label: &str,
    expected: Option<String>,
) -> Result<Guard, String> {
    let InvokeBody::Json(Value::Object(payload)) = body else {
        return Err(CONFLICT.into());
    };
    let has = |key: &str| payload.contains_key(key);
    let allowed = |keys: &[&str]| payload.keys().all(|k| keys.contains(&k.as_str()));
    let ids: Vec<_> = payload
        .get("targets")
        .and_then(Value::as_array)
        .ok_or(CONFLICT)?
        .iter()
        .map(|target| {
            let obj = target.as_object().ok_or(CONFLICT)?;
            obj.get("id")
                .and_then(Value::as_str)
                .filter(|id| obj.len() == 1 && !id.is_empty())
                .ok_or(CONFLICT)
        })
        .collect::<Result<_, _>>()?;
    let preserve = payload.get("preserveSourceFiles").and_then(Value::as_bool);
    if (has("preserveSourceFiles") && preserve.is_none())
        || (has("access") && !payload["access"].is_string())
    {
        return Err(CONFLICT.into());
    }
    if let Some(version) = expected {
        if !allowed(&[
            "targets",
            "preserveSourceFiles",
            "aiManaged",
            "expectedVersion",
            "rollbackLayouts",
        ]) || ids.len() != 1
            || preserve != Some(true)
        {
            return Err(CONFLICT.into());
        }
        return managed(version, payload.get("rollbackLayouts"));
    }
    if has("manualBatch") || has("expectedBatch") {
        if !allowed(&[
            "targets",
            "preserveSourceFiles",
            "access",
            "manualBatch",
            "expectedBatch",
        ]) {
            return Err(CONFLICT.into());
        }
        let batch: Batch =
            serde_json::from_value(payload.get("manualBatch").ok_or(CONFLICT)?.clone())
                .map_err(|_| CONFLICT)?;
        let version = payload
            .get("expectedBatch")
            .and_then(Value::as_str)
            .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or(CONFLICT)?;
        batch.authorize(label, has("access"))?;
        if preserve != Some(batch.preserve())
            || !ids
                .iter()
                .copied()
                .eq(batch.items.iter().map(|i| i.id.as_str()))
        {
            return Err(CONFLICT.into());
        }
        return Ok(Guard::Manual(batch, version.into()));
    }
    if !allowed(&["targets", "access", "preserveSourceFiles"])
        || !matches!(label, "main" | "settings")
    {
        return Err(CONFLICT.into());
    }
    Ok(Guard::Legacy)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use InvokeBody::Json;

    #[test]
    fn deletion_protocol_never_falls_back_to_unprotected_delete() {
        let legacy = json!({"targets":[{"id":"a"}]});
        assert!(matches!(
            parse(&Json(legacy.clone()), "settings", None),
            Ok(Guard::Legacy)
        ));
        let request = manual_request();
        let valid = |v: &Value, label| parse(&Json(v.clone()), label, None).is_ok();
        assert!(valid(&request, "main"));
        for label in ["settings", "cli", "ai"] {
            assert!(!valid(&request, label));
        }
        for key in [
            "manualBatch",
            "expectedBatch",
            "preserveSourceFiles",
            "targets",
        ] {
            let mut bad = request.clone();
            bad.as_object_mut().unwrap().remove(key);
            assert!(!valid(&bad, "main"));
        }
        for bad in [
            json!({"targets":[{"id":"a","expectedVersion":"x"}]}),
            json!({"targets":[],"manual_batch":null}),
            json!({"targets":[],"rollbackLayouts":null}),
        ] {
            assert!(!valid(&bad, "main"));
        }
    }

    fn manual_request() -> Value {
        json!({"targets":[{"id":"a"}],"preserveSourceFiles":false,"expectedBatch":"a".repeat(64),"manualBatch":{"mode":"launchpad","hidden":false,"policy":[true,false],"items":[{"id":"a","path":"p","name":"A","targetPath":"x","itemType":"file","origin":"new","preserveSourceFiles":false}]}})
    }

    #[test]
    fn deletion_protocol_settings_requires_separate_single_and_hidden_grant() {
        let mut request = manual_request();
        let valid = |v: &Value, label| parse(&Json(v.clone()), label, None).is_ok();
        request["manualBatch"]["mode"] = json!("managerBulk");
        assert!(!valid(&request, "settings"));
        request["manualBatch"]["mode"] = json!("managerSingle");
        assert!(valid(&request, "settings"));
        request["manualBatch"]["hidden"] = json!(true);
        assert!(!valid(&request, "settings"));
        request["access"] = json!("grant");
        assert!(valid(&request, "settings"));
        request["manualBatch"]["mode"] = json!("invalid");
        assert!(!valid(&request, "settings"));
        request["manualBatch"]["mode"] = json!("managerBulk");
        request["preserveSourceFiles"] = json!(true);
        request["manualBatch"]["items"][0]["preserveSourceFiles"] = json!(true);
        assert!(valid(&request, "settings"));
        assert!(parse(&Json(request), "settings", Some("a".repeat(64))).is_err());
    }

    #[test]
    fn deletion_protocol_rollback_requires_both_layout_hashes_and_preservation() {
        let mut ai = json!({"targets":[{"id":"a"}],"preserveSourceFiles":true,"aiManaged":true,"expectedVersion":"a".repeat(64)});
        let managed = |v: &Value| parse(&Json(v.clone()), "main", Some("a".repeat(64)));
        assert!(matches!(managed(&ai), Ok(Guard::Managed(_))));
        ai["rollbackLayouts"] = json!(["x"]);
        assert!(managed(&ai).is_err());
        ai["rollbackLayouts"] = json!(["a".repeat(64), "b".repeat(64)]);
        assert!(matches!(managed(&ai), Ok(Guard::Rollback(..))));
        ai["preserveSourceFiles"] = json!(false);
        assert!(managed(&ai).is_err());
    }
}
