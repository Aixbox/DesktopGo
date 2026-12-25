use crate::ai::{AiClassifyResult, AiGroup, AiIconInput};
use crate::layout_db;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn unix_timestamp_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

const MEMORY_KEY: &str = "desktopgo.ai.agent.memory.v1";
const MAX_MEMORY_RUNS: usize = 20;
const MAX_SUMMARY_RUNS: usize = 3;
const MAX_GROUPS_PER_SUMMARY_RUN: usize = 6;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentMemory {
    #[serde(default)]
    pub runs: Vec<AgentRunRecord>,
    #[serde(default)]
    pub rules: Vec<String>,
    #[serde(default)]
    revision: u64,
    #[serde(default)]
    preferences: Preferences,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Topic {
    Grouping,
    Dock,
    Sidebar,
    Folders,
    Layout,
    Icons,
    Settings,
    Theme,
    Widgets,
    Search,
    Categories,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Choice {
    Prefer,
    Avoid,
    Protect,
    Sidebar,
    Folders,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Origin {
    User,
    Inferred,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Rule {
    topic: Topic,
    choice: Choice,
    origin: Origin,
    note: String,
    paused: bool,
    at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Undo {
    topic: Topic,
    previous: Option<Rule>,
    deleted: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Preferences {
    entries: Vec<Rule>,
    deleted: Vec<Topic>,
    undo: Option<Undo>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    Set {
        topic: Topic,
        choice: Choice,
        note: String,
    },
    Infer {
        topic: Topic,
        choice: Choice,
    },
    Pause {
        topic: Topic,
    },
    Resume {
        topic: Topic,
    },
    Delete {
        topic: Topic,
    },
    Undo {
        topic: Topic,
    },
    Discard {
        topic: Topic,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    revision: u64,
    change: Change,
}

impl Change {
    fn topic(&self) -> Topic {
        use Change::*;
        match *self {
            Set { topic, .. }
            | Infer { topic, .. }
            | Pause { topic }
            | Resume { topic }
            | Delete { topic }
            | Undo { topic }
            | Discard { topic } => topic,
        }
    }
}

impl Rule {
    fn new(topic: Topic, choice: Choice, note: String, origin: Origin) -> Result<Self, String> {
        if choice != Choice::Protect
            && (topic == Topic::Grouping) != matches!(choice, Choice::Sidebar | Choice::Folders)
        {
            return Err("invalid".into());
        }
        if note.chars().count() > 200 || note.chars().any(char::is_control) {
            return Err("invalid".into());
        }
        Ok(Self {
            topic,
            choice,
            note: note.trim().into(),
            origin,
            paused: false,
            at: unix_timestamp_secs(),
        })
    }
}

impl Preferences {
    fn find(&self, topic: Topic) -> Option<&Rule> {
        self.entries.iter().find(|r| r.topic == topic)
    }

    fn apply(&mut self, change: Change) -> Result<Topic, String> {
        use Change::*;
        let topic = change.topic();
        let old = self.find(topic).cloned();
        let mut deleted = self.deleted.contains(&topic);
        let previous = self::Undo {
            topic,
            previous: old.clone(),
            deleted,
        };
        let undoing = matches!(change, Undo { .. });
        let next = match change {
            Set { choice, note, .. } => {
                deleted = false;
                Some(Rule::new(topic, choice, note, Origin::User)?)
            }
            Infer { choice, .. } => {
                if choice == Choice::Protect || old.is_some() || deleted {
                    return Err("protected".into());
                }
                Some(Rule::new(topic, choice, String::new(), Origin::Inferred)?)
            }
            Pause { .. } | Resume { .. } => {
                let mut rule = old.ok_or("missing")?;
                let paused = matches!(change, Pause { .. });
                if paused == rule.paused {
                    return Err("conflict".into());
                }
                rule.paused = paused;
                rule.at = unix_timestamp_secs();
                Some(rule)
            }
            Delete { .. } => {
                old.ok_or("missing")?;
                deleted = true;
                None
            }
            Undo { .. } | Discard { .. } => {
                let undo = self
                    .undo
                    .as_ref()
                    .filter(|u| u.topic == topic)
                    .ok_or("conflict")?;
                if matches!(change, Discard { .. }) {
                    self.undo = None;
                    return Ok(topic);
                }
                deleted = undo.deleted;
                undo.previous.clone()
            }
        };
        self.undo = if undoing { None } else { Some(previous) };
        self.entries.retain(|r| r.topic != topic);
        self.entries.extend(next);
        self.deleted.retain(|t| *t != topic);
        if deleted {
            self.deleted.push(topic);
        }
        Ok(topic)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AgentRunStatus {
    Drafted,
    Applied,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentRunGroup {
    pub folder_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_size: Option<String>,
    #[serde(default)]
    pub icon_keys: Vec<String>,
    #[serde(default)]
    pub icon_names: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentRunRecord {
    pub run_id: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub status: AgentRunStatus,
    pub model: String,
    pub icon_count: usize,
    #[serde(default)]
    pub custom_prompt: String,
    #[serde(default)]
    pub groups: Vec<AgentRunGroup>,
    pub leftover_count: usize,
}

pub(crate) fn load_memory(app_handle: &tauri::AppHandle) -> Result<AgentMemory, String> {
    let raw = layout_db::get_layout_payload(app_handle, MEMORY_KEY)?;
    let Some(raw) = raw else {
        return Ok(AgentMemory::default());
    };

    serde_json::from_str::<AgentMemory>(&raw).map_err(|_| "invalid memory".into())
}

fn save_memory(app_handle: &tauri::AppHandle, memory: &mut AgentMemory) -> Result<(), String> {
    let mut db = layout_db::open_db(app_handle)?;
    commit(&mut db, memory)
}

fn commit(db: &mut rusqlite::Connection, memory: &mut AgentMemory) -> Result<(), String> {
    let expected = memory.revision;
    memory.revision = expected.checked_add(1).ok_or("conflict")?;
    let payload = serde_json::to_string(memory).map_err(|_| "invalid")?;
    layout_db::write_if_current(db, MEMORY_KEY, &payload, expected).map_err(|_| "conflict".into())
}

pub(crate) struct DraftRecordInput<'a> {
    pub run_id: &'a str,
    pub model: &'a str,
    pub custom_prompt: Option<&'a str>,
    pub result: &'a AiClassifyResult,
    pub icons: &'a [AiIconInput],
}

pub(crate) fn save_draft(
    app_handle: &tauri::AppHandle,
    input: DraftRecordInput<'_>,
) -> Result<(), String> {
    let DraftRecordInput {
        run_id,
        model,
        custom_prompt,
        result,
        icons,
    } = input;
    let mut memory = load_memory(app_handle)?;
    let now = unix_timestamp_secs();
    let icon_name_by_key: HashMap<&str, &str> = icons
        .iter()
        .map(|icon| (icon.key.as_str(), icon.name.as_str()))
        .collect();

    memory.runs.retain(|record| record.run_id != run_id);
    memory.runs.push(AgentRunRecord {
        run_id: run_id.to_string(),
        created_at: now,
        updated_at: now,
        status: AgentRunStatus::Drafted,
        model: model.trim().to_string(),
        icon_count: icons.len(),
        custom_prompt: custom_prompt.unwrap_or_default().trim().to_string(),
        groups: result
            .groups
            .iter()
            .map(|group| AgentRunGroup {
                folder_name: group.folder_name.clone(),
                folder_size: group.folder_size.clone(),
                icon_keys: group.icon_keys.clone(),
                icon_names: group
                    .icon_keys
                    .iter()
                    .filter_map(|key| icon_name_by_key.get(key.as_str()).copied())
                    .map(str::to_string)
                    .collect(),
            })
            .collect(),
        leftover_count: result.leftover.len(),
    });
    trim_memory(&mut memory);
    save_memory(app_handle, &mut memory)
}

pub(crate) fn mark_applied(
    app_handle: &tauri::AppHandle,
    run_id: &str,
    groups: Vec<AiGroup>,
) -> Result<(), String> {
    let mut memory = load_memory(app_handle)?;
    let Some(record) = memory
        .runs
        .iter_mut()
        .find(|record| record.run_id == run_id)
    else {
        return Err("未找到对应的 AI 整理记录。".to_string());
    };

    let previous_names: HashMap<String, String> = record
        .groups
        .iter()
        .flat_map(|group| {
            group
                .icon_keys
                .iter()
                .cloned()
                .zip(group.icon_names.iter().cloned())
        })
        .collect();

    record.status = AgentRunStatus::Applied;
    record.updated_at = unix_timestamp_secs();
    record.groups = groups
        .into_iter()
        .map(|group| AgentRunGroup {
            folder_name: group.folder_name,
            folder_size: group.folder_size,
            icon_names: group
                .icon_keys
                .iter()
                .filter_map(|key| previous_names.get(key).cloned())
                .collect(),
            icon_keys: group.icon_keys,
        })
        .collect();
    trim_memory(&mut memory);
    save_memory(app_handle, &mut memory)
}

pub(crate) fn build_preference_summary(memory: &AgentMemory) -> Option<String> {
    let mut lines: Vec<_> = memory
        .rules
        .iter()
        .map(|rule| format!("- 用户规则：{rule}"))
        .collect();
    // Local annotations and recovery data must never enter the model context.
    for rule in &memory.preferences.entries {
        if !rule.paused
            && matches!(
                rule.topic,
                Topic::Grouping
                    | Topic::Sidebar
                    | Topic::Dock
                    | Topic::Layout
                    | Topic::Folders
                    | Topic::Icons
            )
        {
            let label = match (rule.choice, rule.origin) {
                (Choice::Protect, _) => "保护（本轮不可覆盖）",
                (_, Origin::User) => "明确偏好",
                (_, Origin::Inferred) if memory.rules.is_empty() => "推断（最低优先级）",
                _ => continue,
            };
            lines.push(format!("- {label}：{:?} → {:?}", rule.topic, rule.choice));
        }
    }
    let applied_runs = memory
        .runs
        .iter()
        .rev()
        .filter(|record| record.status == AgentRunStatus::Applied)
        // Do not regenerate paused/deleted preferences from historical examples.
        .take(
            if memory.preferences.entries.is_empty()
                && memory.preferences.deleted.is_empty()
                && memory.rules.is_empty()
            {
                MAX_SUMMARY_RUNS
            } else {
                0
            },
        );

    for record in applied_runs {
        let groups: Vec<String> = record
            .groups
            .iter()
            .take(MAX_GROUPS_PER_SUMMARY_RUN)
            // Historical members may now be hidden. Never send their names or keys.
            .map(format_group_summary_label)
            .collect();

        if !groups.is_empty() {
            lines.push(format!("- {}", groups.join("；")));
        }
    }

    if lines.is_empty() {
        None
    } else {
        let mut summary =
            "整理偏好数据（保护优先于本次要求，其次明确偏好、推断和历史示例）：".to_string();
        summary.push('\n');
        summary.push_str(&lines.join("\n"));
        Some(summary)
    }
}

fn format_group_summary_label(group: &AgentRunGroup) -> String {
    match group.folder_size.as_deref() {
        Some(size) => format!("{}({size})", group.folder_name),
        None => group.folder_name.clone(),
    }
}

pub(crate) fn trim_memory(memory: &mut AgentMemory) {
    memory.runs.sort_by_key(|record| record.updated_at);
    if memory.runs.len() > MAX_MEMORY_RUNS {
        let drain_count = memory.runs.len() - MAX_MEMORY_RUNS;
        memory.runs.drain(0..drain_count);
    }
}

fn update_memory(memory: &mut AgentMemory, action: &str, value: &str) -> Result<(), String> {
    match action {
        "read" => (),
        "rules" => {
            let rules: Vec<_> = value
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect();
            if rules.len() > 20 || rules.iter().any(|s| s.chars().count() > 200) {
                return Err("最多 20 条规则，每条不超过 200 字。".into());
            }
            memory.rules = rules.into_iter().map(str::to_owned).collect();
        }
        "forget" => memory.runs.retain(|r| r.run_id != value),
        "clear" => {
            // Legacy editor cannot revise typed rules or release protections.
            memory.rules.clear();
            memory.runs.clear();
            memory.preferences.undo = None;
        }
        _ => return Err("Unknown memory action".into()),
    }
    Ok(())
}

fn preview(memory: &mut AgentMemory, request: Request) -> Result<String, String> {
    if request.revision != memory.revision {
        return Err("conflict".into());
    }
    if matches!(request.change, Change::Infer { .. }) && !memory.rules.is_empty() {
        return Err("protected".into());
    }
    let before = memory.preferences.clone();
    let action = match request.change {
        Change::Set { .. } => "设置 / Set",
        Change::Infer { .. } => "采纳推断 / Save inference",
        Change::Pause { .. } => "暂停 / Pause",
        Change::Resume { .. } => "恢复 / Resume",
        Change::Delete { .. } => "删除 / Delete",
        Change::Undo { .. } => "撤销 / Undo",
        Change::Discard { .. } => "永久清除撤销记录 / Erase undo history",
    };
    let topic = memory.preferences.apply(request.change)?;
    let describe = |rule: Option<&Rule>| match rule {
        None => "无 / None".to_string(),
        Some(r) => format!(
            "{} · {} · {} · {}",
            match r.choice {
                Choice::Protect => "禁止更改 / Protected",
                Choice::Prefer => "优先 / Prefer",
                Choice::Avoid => "避免 / Avoid",
                Choice::Sidebar => "侧栏 / Sidebar",
                Choice::Folders => "文件夹 / Folders",
            },
            if r.paused {
                "暂停 / Paused"
            } else {
                "生效 / Active"
            },
            if r.origin == Origin::User {
                "本人 / User"
            } else {
                "推断 / Inferred"
            },
            r.note
        ),
    };
    let name = match topic {
        Topic::Grouping => "分组",
        Topic::Dock => "Dock",
        Topic::Sidebar => "侧栏",
        Topic::Folders => "文件夹",
        Topic::Layout => "布局",
        Topic::Icons => "图标",
        Topic::Settings => "设置",
        Topic::Theme => "主题",
        Topic::Widgets => "组件",
        Topic::Search => "搜索",
        Topic::Categories => "分类",
    };
    Ok(format!("{action} · {name} / {topic:?} · v{}\n原 / Before: {}\n新 / After: {}\n仅保留最近一次可撤销更改。\nReplaces previous undo history.",memory.revision,describe(before.find(topic)),describe(memory.preferences.find(topic))))
}

fn policy(memory: &AgentMemory) -> serde_json::Value {
    let entries: Vec<_> = memory.preferences.entries.iter().map(|entry| serde_json::json!({
        "topic": entry.topic, "choice": entry.choice, "origin": entry.origin, "paused": entry.paused
    })).collect();
    serde_json::json!({"revision":memory.revision,"entries":entries,
        "hasLegacyRules":!memory.rules.is_empty(),"deleted":memory.preferences.deleted,
        "undoTopic":memory.preferences.undo.as_ref().map(|u| u.topic)})
}

#[tauri::command]
pub async fn ai_memory(
    window: tauri::Window,
    action: String,
    value: String,
) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    let app = window.app_handle();
    if action == "policy" && matches!(window.label(), "main" | "ai" | "settings") {
        return Ok(policy(&load_memory(app)?));
    }
    if window.label() != "ai" {
        return Err("Open AI first".into());
    }
    let mut memory = load_memory(app)?;
    if action == "preference" {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let request = serde_json::from_str(&value).map_err(|_| "invalid")?;
        let message = preview(&mut memory, request)?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .dialog()
            .message(message)
            .title("DesktopGo · 长期偏好 / Preferences")
            .buttons(MessageDialogButtons::YesNo)
            .show(move |yes| {
                let _ = tx.send(yes);
            });
        if !rx.await.unwrap_or(false) || !window.is_visible().unwrap_or(false) {
            return Err("cancelled".into());
        }
    } else {
        update_memory(&mut memory, &action, &value)?;
    }
    if action != "read" {
        save_memory(app, &mut memory)?;
        if load_memory(app)?.revision != memory.revision {
            return Err("conflict".into());
        }
    }
    let runs: Vec<_> = memory.runs.iter().rev().map(|run| serde_json::json!({
        "id": run.run_id, "applied": run.status == AgentRunStatus::Applied,
        "at": run.updated_at, "folders": run.groups.iter().map(format_group_summary_label).collect::<Vec<_>>()
    })).collect();
    Ok(
        serde_json::json!({"rules": memory.rules, "runs": runs, "revision": memory.revision, "hasLegacyRules": !memory.rules.is_empty(),
        "entries": memory.preferences.entries, "deleted": memory.preferences.deleted,
        "undoTopic": memory.preferences.undo.map(|u| u.topic)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cas_restart_delete_and_undo() {
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)",
        )
        .unwrap();
        let read = |db: &rusqlite::Connection| -> AgentMemory {
            let raw: String = db
                .query_row(
                    "SELECT value FROM kv_store WHERE key=?1",
                    [MEMORY_KEY],
                    |r| r.get(0),
                )
                .unwrap();
            serde_json::from_str(&raw).unwrap()
        };
        let topic = Topic::Dock;
        let mut m: AgentMemory = serde_json::from_str(r#"{"rules":[],"runs":[]}"#).unwrap();
        m.preferences
            .apply(Change::Set {
                topic,
                choice: Choice::Protect,
                note: "local only".into(),
            })
            .unwrap();
        commit(&mut db, &mut m).unwrap();
        let mut other = read(&db);
        assert!(!policy(&other).to_string().contains("local only"));
        assert!(!build_preference_summary(&other)
            .unwrap()
            .contains("local only"));
        update_memory(&mut other, "clear", "").unwrap();
        assert_eq!(
            other.preferences.find(topic).unwrap().choice,
            Choice::Protect
        );
        let infer = || Change::Infer {
            topic,
            choice: Choice::Prefer,
        };
        assert!(other.preferences.apply(infer()).is_err());
        m.preferences.apply(Change::Pause { topic }).unwrap();
        commit(&mut db, &mut m).unwrap();
        assert!(commit(&mut db, &mut other).is_err());
        let mut restarted = read(&db);
        assert!(build_preference_summary(&restarted).is_none());
        assert!(restarted.preferences.apply(infer()).is_err());
        restarted
            .preferences
            .apply(Change::Delete { topic })
            .unwrap();
        commit(&mut db, &mut restarted).unwrap();
        let mut latest = read(&db);
        assert!(latest.preferences.apply(infer()).is_err());
        assert!(latest.preferences.find(topic).is_none());
        latest.preferences.apply(Change::Undo { topic }).unwrap();
        assert!(latest.preferences.find(topic).unwrap().paused);
        assert!(latest.preferences.apply(Change::Undo { topic }).is_err());
    }

    #[test]
    fn rejected_changes_are_not_saved() {
        let mut m = AgentMemory::default();
        let topic = Topic::Grouping;
        assert!(preview(
            &mut m,
            Request {
                revision: 1,
                change: Change::Infer {
                    topic,
                    choice: Choice::Sidebar
                }
            }
        )
        .is_err());
        assert!(m
            .preferences
            .apply(Change::Infer {
                topic,
                choice: Choice::Protect
            })
            .is_err());
        assert!(m
            .preferences
            .apply(Change::Infer {
                topic,
                choice: Choice::Prefer
            })
            .is_err());
        assert!(serde_json::from_str::<Change>(
            r#"{"op":"delete","topic":"dock","approved":true}"#
        )
        .is_err());
        m.preferences
            .apply(Change::Infer {
                topic,
                choice: Choice::Folders,
            })
            .unwrap();
        m.preferences
            .apply(Change::Set {
                topic,
                choice: Choice::Sidebar,
                note: String::new(),
            })
            .unwrap();
        assert!(m
            .preferences
            .apply(Change::Infer {
                topic,
                choice: Choice::Folders
            })
            .is_err());
        assert_eq!(m.preferences.find(topic).unwrap().choice, Choice::Sidebar);
        m.preferences.apply(Change::Delete { topic }).unwrap();
        m.preferences.apply(Change::Discard { topic }).unwrap();
        assert!(m.preferences.apply(Change::Undo { topic }).is_err());
    }

    fn group(name: &str, icon_names: &[&str]) -> AgentRunGroup {
        AgentRunGroup {
            folder_name: name.to_string(),
            folder_size: None,
            icon_keys: icon_names
                .iter()
                .map(|name| format!("desktop:{name}"))
                .collect(),
            icon_names: icon_names.iter().map(|name| name.to_string()).collect(),
        }
    }

    #[test]
    fn preference_summary_uses_applied_runs_only() {
        let mut memory = AgentMemory {
            rules: vec![],
            runs: vec![
                AgentRunRecord {
                    run_id: "draft".to_string(),
                    created_at: 1,
                    updated_at: 1,
                    status: AgentRunStatus::Drafted,
                    model: "test".to_string(),
                    icon_count: 2,
                    custom_prompt: String::new(),
                    groups: vec![group("草稿", &["A", "B"])],
                    leftover_count: 0,
                },
                AgentRunRecord {
                    run_id: "applied".to_string(),
                    created_at: 2,
                    updated_at: 2,
                    status: AgentRunStatus::Applied,
                    model: "test".to_string(),
                    icon_count: 2,
                    custom_prompt: String::new(),
                    groups: vec![group("开发工具", &["VS Code", "RustRover"])],
                    leftover_count: 0,
                },
            ],
            ..Default::default()
        };

        let summary = build_preference_summary(&memory).unwrap();
        assert!(summary.contains("开发工具"));
        assert!(!summary.contains("草稿"));
        update_memory(&mut memory, "rules", "保留 Dock").unwrap();
        update_memory(&mut memory, "forget", "applied").unwrap();
        let summary = build_preference_summary(&memory).unwrap();
        assert!(summary.contains("保留 Dock") && !summary.contains("开发工具"));
        assert!(update_memory(&mut memory, "rules", &"x".repeat(201)).is_err());
        update_memory(&mut memory, "clear", "").unwrap();
        assert!(build_preference_summary(&memory).is_none());
    }

    #[test]
    fn trim_memory_keeps_recent_records() {
        let mut memory = AgentMemory {
            rules: vec![],
            runs: (0..25)
                .map(|index| AgentRunRecord {
                    run_id: format!("run-{index}"),
                    created_at: index,
                    updated_at: index,
                    status: AgentRunStatus::Drafted,
                    model: "test".to_string(),
                    icon_count: 0,
                    custom_prompt: String::new(),
                    groups: Vec::new(),
                    leftover_count: 0,
                })
                .collect(),
            ..Default::default()
        };

        trim_memory(&mut memory);
        assert_eq!(memory.runs.len(), MAX_MEMORY_RUNS);
        assert_eq!(memory.runs[0].run_id, "run-5");
    }
}
