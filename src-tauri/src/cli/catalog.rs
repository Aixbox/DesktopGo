use serde::Serialize;

pub const API_VERSION: u32 = 1;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub id: &'static str,
    pub version: u32,
    pub description: &'static str,
    pub object_types: &'static [&'static str],
    pub risk: &'static str,
    pub previewable: bool,
    pub recoverable: bool,
    pub unavailable_reason: Option<&'static str>,
}

const CAPABILITIES: &[Capability] = &[
    Capability {
        id: "icons.list",
        version: 1,
        description: "Read a page of icon identities",
        object_types: &["icon"],
        risk: "L0",
        previewable: false,
        recoverable: false,
        unavailable_reason: None,
    },
    Capability {
        id: "layout.get",
        version: 1,
        description: "Read the current layout and icon identities",
        object_types: &["layout", "icon"],
        risk: "L0",
        previewable: false,
        recoverable: false,
        unavailable_reason: None,
    },
    Capability {
        id: "layout.validate",
        version: 1,
        description: "Validate a proposed layout without applying it",
        object_types: &["layout"],
        risk: "L0",
        previewable: true,
        recoverable: false,
        unavailable_reason: None,
    },
    Capability {
        id: "layout.preview",
        version: 1,
        description: "Stage a layout for 15 minutes; returns planId unless unchanged",
        object_types: &["layout"],
        risk: "L1",
        previewable: true,
        recoverable: true,
        unavailable_reason: None,
    },
    Capability {
        id: "layout.result",
        version: 1,
        description: "Query CLI plan state and approval history by planId",
        object_types: &["plan"],
        risk: "L0",
        previewable: false,
        recoverable: false,
        unavailable_reason: None,
    },
    Capability {
        id: "access.revoke",
        version: 1,
        description: "Cancel a pending CLI preview by planId, invalidating in-flight approval",
        object_types: &["plan"],
        risk: "L1",
        previewable: false,
        recoverable: false,
        unavailable_reason: None,
    },
    Capability {
        id: "layout.apply",
        version: 1,
        description: "Request local confirmation to apply a staged layout by planId",
        object_types: &["layout"],
        risk: "L2",
        previewable: true,
        recoverable: true,
        unavailable_reason: None,
    },
    Capability {
        id: "layout.restore",
        version: 1,
        description: "Restore an applied layout after local confirmation",
        object_types: &["layout"],
        risk: "L2",
        previewable: true,
        recoverable: true,
        unavailable_reason: None,
    },
];

pub fn list(cursor: usize, limit: usize) -> serde_json::Value {
    let total = CAPABILITIES.len();
    let end = cursor.saturating_add(limit).min(total);
    let items: Vec<_> = CAPABILITIES[cursor.min(total)..end]
        .iter()
        .map(|cap| {
            let mut item = serde_json::json!(cap);
            item["requiresLocalConfirmation"] =
                matches!(cap.id, "layout.apply" | "layout.restore").into();
            item["command"] = cap.id.replace('.', " ").into();
            item["arguments"] = match cap.id {
                "icons.list" => "[--cursor N] [--limit 1..200]",
                "layout.get" => "",
                "layout.preview" | "layout.validate" => "--file FILE_OR_STDIN",
                _ => "--plan-id ID",
            }
            .into();
            item
        })
        .collect();
    serde_json::json!({ "apiVersion": API_VERSION, "items": items, "total": total, "nextCursor": (end < total).then_some(end) })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_is_versioned_and_paginated() {
        let first = list(0, 2);
        assert_eq!(first["apiVersion"], 1);
        assert_eq!(first["items"].as_array().unwrap().len(), 2);
        assert_eq!(first["nextCursor"], 2);
        let page = list(0, 200);
        let writes: Vec<_> = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["requiresLocalConfirmation"] == true)
            .map(|item| item["command"].as_str().unwrap())
            .collect();
        assert_eq!(writes, ["layout apply", "layout restore"]);
        assert_eq!(list(99, 2)["items"].as_array().unwrap().len(), 0);
    }
}
