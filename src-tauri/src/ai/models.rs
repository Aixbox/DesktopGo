use super::endpoint;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;

#[derive(Deserialize)]
struct ModelPage {
    data: Vec<Model>,
    #[serde(default)]
    has_more: bool,
    last_id: Option<String>,
}

#[derive(Deserialize, Serialize, Debug, PartialEq)]
pub struct Model {
    id: String,
    #[serde(
        default,
        alias = "context_length",
        alias = "max_input_tokens",
        alias = "contextWindow",
        skip_serializing_if = "Option::is_none"
    )]
    context_window: Option<usize>,
    #[serde(
        default,
        alias = "max_completion_tokens",
        alias = "maxTokens",
        skip_serializing_if = "Option::is_none"
    )]
    max_output_tokens: Option<usize>,
}

impl ModelPage {
    fn append(self, models: &mut Vec<Model>, seen: &mut HashSet<String>) -> Option<String> {
        for mut model in self.data {
            model.id = model.id.trim().to_owned();
            if !model.id.is_empty() && seen.insert(model.id.clone()) {
                models.push(model);
            }
        }
        self.last_id.filter(|id| self.has_more && !id.is_empty())
    }
}

async fn fetch_page(request: reqwest::RequestBuilder) -> Result<ModelPage, String> {
    let mut response = request
        .send()
        .await
        .map_err(|_| "模型列表请求失败，请检查接口地址和网络。")?;
    if !response.status().is_success() {
        return Err(format!(
            "获取模型失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取模型列表失败。")? {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err("模型列表响应过大。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "接口未返回有效的模型列表。".into())
}

fn model_request(
    client: &reqwest::Client,
    provider: &str,
    base_url: &str,
    api_key: &str,
    cursor: Option<&str>,
) -> Result<reqwest::RequestBuilder, String> {
    let request = match provider {
        "openai" | "deepseek" => client
            .get(endpoint::models_url(base_url, false)?)
            .bearer_auth(api_key.trim()),
        "anthropic" => client
            .get(endpoint::models_url(base_url, true)?)
            .header("x-api-key", api_key.trim())
            .header("anthropic-version", "2023-06-01")
            .query(&[("limit", 1000)])
            .query(&[("after_id", cursor)]),
        _ => return Err("不支持的模型服务商。".into()),
    };
    Ok(request.header("Accept", "application/json"))
}

async fn list(provider: &str, base_url: &str, api_key: &str) -> Result<Vec<Model>, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法创建模型列表请求。")?;
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let mut cursor = None;
    for _ in 0..20 {
        let request = model_request(&client, provider, base_url, api_key, cursor.as_deref())?;
        let next = fetch_page(request).await?.append(&mut models, &mut seen);
        if provider != "anthropic" || next.is_none() || next == cursor {
            break;
        }
        cursor = next;
    }
    Ok(models)
}

#[tauri::command]
pub async fn list_ai_models(
    window: tauri::Window,
    provider: String,
    base_url: String,
    api_key: String,
) -> Result<Vec<Model>, String> {
    if window.label() != "settings" || api_key.trim().is_empty() {
        return Err("请在设置中填写接口地址和 API Key。".into());
    }
    tokio::time::timeout(
        Duration::from_secs(20),
        list(&provider, &base_url, &api_key),
    )
    .await
    .map_err(|_| "获取模型超时，请重试。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_requests_use_the_provider_endpoint_and_authentication() {
        let client = reqwest::Client::new();
        let request = |provider, base| {
            model_request(&client, provider, base, " offline-test ", Some("next"))
                .unwrap()
                .build()
                .unwrap()
        };
        for (provider, base) in [
            ("deepseek", "https://api.deepseek.com"),
            ("deepseek", "https://gateway.example/api/v1"),
            ("openai", "https://api.openai.com/v1"),
        ] {
            let req = request(provider, base);
            assert_eq!(req.url().as_str(), format!("{base}/models"));
            assert_eq!(req.headers()["authorization"], "Bearer offline-test");
            assert!(!req.headers().contains_key("x-api-key"));
        }
        let req = request("anthropic", "https://api.anthropic.com");
        assert_eq!(req.url().path(), "/v1/models");
        assert_eq!(req.url().query(), Some("limit=1000&after_id=next"));
        assert_eq!(req.headers()["x-api-key"], "offline-test");
        assert!(!req.headers().contains_key("authorization"));
    }

    #[test]
    fn model_pages_keep_exact_ids_in_service_order_without_duplicates() {
        let mut models = Vec::new();
        let mut seen = HashSet::new();
        let first: ModelPage = serde_json::from_str(
            r#"{"data":[{"id":" org/model ","context_length":32768,"max_output_tokens":4096},{"id":" "}],"has_more":true,"last_id":"next"}"#,
        )
        .unwrap();
        assert_eq!(
            first.append(&mut models, &mut seen).as_deref(),
            Some("next")
        );
        let second: ModelPage = serde_json::from_str(
            r#"{"object":"list","data":[{"id":"org/model"},{"id":"chat-v2"}]}"#,
        )
        .unwrap();
        assert_eq!(second.append(&mut models, &mut seen), None);
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["org/model", "chat-v2"]
        );
        assert_eq!(models[0].context_window, Some(32768));
        assert_eq!(models[0].max_output_tokens, Some(4096));
        assert!(serde_json::from_str::<ModelPage>(r#"{"error":"bad request"}"#).is_err());
    }
}
