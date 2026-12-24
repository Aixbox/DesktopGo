use super::{endpoint, AiRunRegistry, AI_RUN_CANCELLED_MESSAGE};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::ipc::Channel;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiRequest {
    api: String,
    base_url: String,
    api_key: String,
    body: String,
    anthropic_beta: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum PiChunk {
    Head {
        status: u16,
        mime: String,
        headers: std::collections::BTreeMap<String, String>,
    },
    Data {
        bytes: Vec<u8>,
    },
    End,
}

impl PiRequest {
    fn build(&self) -> Result<reqwest::RequestBuilder, String> {
        let url = match self.api.as_str() {
            "openai-completions" => endpoint::normalize_chat_completions_url(&self.base_url),
            "openai-responses" => endpoint::normalize_responses_url(&self.base_url),
            "anthropic-messages" => endpoint::normalize_anthropic_messages_url(&self.base_url),
            _ => return Err("Unsupported Pi protocol".into()),
        }?;
        let timeout = Duration::from_secs(endpoint::DEFAULT_REQUEST_TIMEOUT_SECS);
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(timeout)
            // Reset the idle deadline on each chunk; a healthy stream may run for minutes.
            .read_timeout(timeout)
            .build()
            .map_err(|error| error.to_string())?;
        let mut post = client
            .post(url)
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream");
        if self.api == "anthropic-messages" {
            post = post
                .header("x-api-key", self.api_key.trim())
                .header("anthropic-version", "2023-06-01");
            if let Some(beta) = &self.anthropic_beta {
                post = post.header("anthropic-beta", beta);
            }
        } else {
            post = post.bearer_auth(self.api_key.trim());
        }
        Ok(post)
    }
}

async fn stream(request: PiRequest, channel: Channel<PiChunk>) -> Result<(), String> {
    let mut response = request
        .build()?
        .body(request.body)
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    let mime = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("text/event-stream")
        .to_owned();
    let send = |data| channel.send(data).map_err(|error| error.to_string());
    send(PiChunk::Head {
        status: response.status().as_u16(),
        mime,
        headers: ["retry-after", "retry-after-ms", "x-should-retry"]
            .into_iter()
            .filter_map(|name| {
                let value = response.headers().get(name)?.to_str().ok()?;
                Some((name.to_owned(), value.to_owned()))
            })
            .collect(),
    })?;
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|error| error.without_url().to_string())?
    {
        send(PiChunk::Data {
            bytes: bytes.to_vec(),
        })?;
    }
    send(PiChunk::End)
}

#[tauri::command]
pub async fn pi_stream(
    window: tauri::Window,
    registry: tauri::State<'_, AiRunRegistry>,
    request_id: String,
    request: PiRequest,
    channel: Channel<PiChunk>,
) -> Result<(), String> {
    if !matches!(window.label(), "ai" | "settings") {
        return Err("Open AI or Settings first".into());
    }
    let guard = registry.register(request_id);
    let token = guard.token();
    tokio::select! {
        result = stream(request, channel) => result,
        _ = token.cancelled() => Err(AI_RUN_CANCELLED_MESSAGE.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_gateway_streams_use_the_selected_protocol_and_authentication() {
        for (api, suffix) in [
            ("openai-completions", "chat/completions"),
            ("openai-responses", "responses"),
            ("anthropic-messages", "messages"),
        ] {
            let input = PiRequest {
                api: api.into(),
                base_url: "https://gateway.example/api/v1".into(),
                api_key: "mock".into(),
                body: "{}".into(),
                anthropic_beta: None,
            };
            let request = input.build().unwrap().build().unwrap();
            assert_eq!(
                request.url().as_str(),
                format!("https://gateway.example/api/v1/{suffix}")
            );
            assert_eq!(request.headers()["accept"], "text/event-stream");
            if api == "anthropic-messages" {
                assert_eq!(request.headers()["x-api-key"], "mock");
                assert_eq!(request.headers()["anthropic-version"], "2023-06-01");
                assert!(!request.headers().contains_key("authorization"));
            } else {
                assert_eq!(request.headers()["authorization"], "Bearer mock");
                assert!(!request.headers().contains_key("x-api-key"));
            }
        }
    }

    #[test]
    fn deepseek_stream_uses_chat_completions_and_bearer_auth() {
        let input: PiRequest = serde_json::from_value(serde_json::json!({
            "api": "openai-completions",
            "baseUrl": "https://api.deepseek.com/",
            "apiKey": " offline-test ",
            "body": "{}"
        }))
        .unwrap();
        let request = input.build().unwrap().build().unwrap();
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(
            request.url().as_str(),
            "https://api.deepseek.com/chat/completions"
        );
        assert_eq!(request.headers()["authorization"], "Bearer offline-test");
        assert_eq!(request.headers()["accept"], "text/event-stream");
    }
}
