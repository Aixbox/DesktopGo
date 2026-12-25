pub(crate) mod icon_categories;
pub(crate) mod memory;
pub(crate) mod web;

use crate::ai::{AiClassifyResult, AiGroup, AiIconInput};

#[tauri::command]
pub fn ai_preferences(app_handle: tauri::AppHandle, icons: Vec<AiIconInput>) -> serde_json::Value {
    let categories = icon_categories::load_effective_icon_categories(&app_handle);
    let matches: std::collections::HashMap<_, _> = icons
        .iter()
        .filter_map(|icon| {
            icon_categories::match_icon_category(&icon.name, &categories)
                .map(|category| (&icon.key, category))
        })
        .collect();
    let preferences = memory::load_memory(&app_handle)
        .ok()
        .and_then(|data| memory::build_preference_summary(&data));
    serde_json::json!({"categories": matches, "preferences": preferences})
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    run_id: String,
    model: String,
    custom_prompt: String,
    icons: Vec<AiIconInput>,
    result: AiClassifyResult,
}

#[tauri::command]
pub fn ai_record_draft(app_handle: tauri::AppHandle, draft: Draft) -> Result<(), String> {
    memory::save_draft(
        &app_handle,
        memory::DraftRecordInput {
            run_id: &draft.run_id,
            model: &draft.model,
            custom_prompt: Some(&draft.custom_prompt),
            icons: &draft.icons,
            result: &draft.result,
        },
    )
}

#[tauri::command]
pub fn ai_organize_record_apply(
    app_handle: tauri::AppHandle,
    run_id: String,
    groups: Vec<AiGroup>,
) -> Result<(), String> {
    memory::mark_applied(&app_handle, &run_id, groups)
}
