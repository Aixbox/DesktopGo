//! Optional internal transport. No shell, Pi installation, inherited credentials, arbitrary URLs or proxy.
mod verification;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use verification::ManualReview;

const PRODUCTS: &str = include_str!("../../../../src/components/ai/web/products.json");
const ENDPOINT: &str = "https://api.exa.ai/search";
const SAMPLE: &str = "DBeaver";
static ACTIVE: LazyLock<Mutex<HashMap<String, CancellationToken>>> =
    LazyLock::new(Default::default);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    verified: bool,
    key_configured: bool,
}
#[derive(Serialize, Debug)]
pub struct Reply {
    sent: bool,
    error: Option<&'static str>,
    hits: Vec<Value>,
}
fn key() -> Option<String> {
    std::env::var("DESKTOPGO_EXA_API_KEY")
        .ok()
        .filter(|s| !s.is_empty() && s.len() <= 512 && s.bytes().all(|c| c.is_ascii_graphic()))
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchProduct {
    name: String,
    review: Option<ManualReview>,
}
fn sample() -> SearchProduct {
    SearchProduct {
        name: SAMPLE.into(),
        review: None,
    }
}
fn keywords(name: &str, review: Option<&ManualReview>) -> Option<String> {
    let catalog = serde_json::from_str::<Vec<Value>>(PRODUCTS).ok()?;
    match catalog.iter().find(|p| {
        p["name"]
            .as_str()
            .is_some_and(|n| n.eq_ignore_ascii_case(name))
    }) {
        Some(p) if review.is_none() && p["name"] == name => Some(format!("{name} 软件用途")),
        None => review?.query(name),
        _ => None,
    }
}
fn matches_pin(path: &Path, pin: Option<&str>) -> bool {
    let Some(pin) = pin else { return false };
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest).is_ok() && format!("{:x}", digest.finalize()) == pin
}
async fn component() -> Result<PathBuf, &'static str> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = std::env::current_exe().ok()?.parent()?.join("ai-web");
        (matches_pin(
            &dir.join("node.exe"),
            option_env!("DESKTOPGO_WEB_NODE_SHA256"),
        ) && matches_pin(
            &dir.join("bridge.mjs"),
            option_env!("DESKTOPGO_WEB_BRIDGE_SHA256"),
        ))
        .then_some(dir)
    })
    .await
    .ok()
    .flatten()
    .ok_or("unavailable")
}
fn reduce(data: &Value, limit: usize) -> Result<Vec<Value>, &'static str> {
    let items = data["results"].as_array().ok_or("failed")?;
    Ok(items.iter().take(limit).filter_map(|item|{
        let title=item["title"].as_str()?;
        let url=item["url"].as_str()?;
        if url.len()>512{return None;}
        let highlights=item["highlights"].as_array().into_iter().flatten().filter_map(Value::as_str).take(2).collect::<Vec<_>>().join(" ");
        Some(json!({"title":title.chars().take(140).collect::<String>(),"url":url,"summary":highlights.chars().take(500).collect::<String>()}))
    }).collect())
}
async fn request(body: &Value, sent: &mut bool) -> Result<Value, &'static str> {
    let secret = key().ok_or("unavailable")?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .build()
        .map_err(|_| "unavailable")?;
    let request = client
        .post(ENDPOINT)
        .header("x-api-key", secret)
        .json(body)
        .build()
        .map_err(|_| "unavailable")?;
    *sent = true;
    let mut res = client.execute(request).await.map_err(|_| "failed")?;
    if res.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("quota");
    }
    if !res.status().is_success() {
        return Err("failed");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "failed")? {
        if bytes.len() + chunk.len() > 256 * 1024 {
            return Err("failed");
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "failed")
}
// Rust is the only transport. Even a misconfigured extension cannot choose the request body.
async fn run(
    dir: &Path,
    product: &SearchProduct,
    count: u8,
    probe: bool,
    sent: &mut bool,
) -> Result<Vec<Value>, &'static str> {
    let review = product.review.as_ref();
    let query = keywords(&product.name, review)
        .filter(|_| (1..=10).contains(&count))
        .ok_or("denied")?;
    let tmp = tempfile::tempdir().map_err(|_| "unavailable")?;
    let script = dir.join("bridge.mjs");
    let mut command = Command::new(dir.join("node.exe"));
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
        .env_clear()
        .current_dir(tmp.path())
        .arg("--permission")
        .arg(format!("--allow-fs-read={}", script.display()))
        .arg(format!("--allow-fs-read={}", tmp.path().display()))
        .arg(format!("--allow-fs-write={}", tmp.path().display()))
        .arg(script);
    // Node on Windows requires SystemRoot to initialize the OS random source.
    #[cfg(windows)]
    command.env(
        "SystemRoot",
        std::env::var_os("SystemRoot").ok_or("unavailable")?,
    );
    for k in ["TEMP", "TMP", "HOME", "USERPROFILE"] {
        command.env(k, tmp.path());
    }
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "unavailable")?;
    let mut input = child.stdin.take().ok_or("unavailable")?;
    let mut lines = BufReader::new(child.stdout.take().ok_or("unavailable")?).lines();
    let args = json!({"query":query,"numResults":count});
    input
        .write_all(format!("{args}\n").as_bytes())
        .await
        .map_err(|_| "unavailable")?;
    let expected =
        json!({"query":query,"numResults":count,"type":"auto","contents":{"highlights":true}});
    let first = lines
        .next_line()
        .await
        .ok()
        .flatten()
        .ok_or("unavailable")?;
    if serde_json::from_str::<Value>(&first).ok().as_ref() != Some(&expected) {
        return Err("denied");
    }
    let data = if probe {
        json!({"results":[{"title":"DBeaver","url":"https://dbeaver.io/","highlights":["Database manager"]}]})
    } else {
        if review.is_some_and(|r| !r.current()) {
            return Err("denied");
        }
        request(&expected, sent).await?
    };
    let hits = reduce(&data, count.into())?;
    input
        .write_all(format!("{data}\n").as_bytes())
        .await
        .map_err(|_| "failed")?;
    if lines.next_line().await.ok().flatten().as_deref() != Some("done")
        || !child.wait().await.map_err(|_| "failed")?.success()
    {
        return Err("failed");
    }
    Ok(hits)
}
#[tauri::command]
pub async fn ai_web_status(window: tauri::WebviewWindow) -> Status {
    if !matches!(window.label(), "settings" | "ai") {
        return Status {
            verified: false,
            key_configured: false,
        };
    }
    let mut sent = false;
    let verified = match component().await {
        Ok(dir) => matches!(
            timeout(
                Duration::from_secs(8),
                run(&dir, &sample(), 3, true, &mut sent)
            )
            .await,
            Ok(Ok(_))
        ),
        Err(_) => false,
    };
    Status {
        verified,
        key_configured: key().is_some(),
    }
}
#[tauri::command]
pub fn ai_web_cancel(window: tauri::WebviewWindow, id: String) {
    if !matches!(window.label(), "settings" | "ai") {
        return;
    }
    if let Ok(active) = ACTIVE.lock() {
        if let Some(token) = active.get(&id) {
            token.cancel()
        }
    }
}
#[tauri::command]
pub async fn ai_web_search(
    window: tauri::WebviewWindow,
    id: String,
    product: SearchProduct,
    count: u8,
    timeout_ms: u64,
) -> Reply {
    let mut reply = Reply {
        sent: false,
        error: Some("denied"),
        hits: vec![],
    };
    let Some(query) = keywords(&product.name, product.review.as_ref()) else {
        return reply;
    };
    if !(window.label() == "ai"
        || (window.label() == "settings" && product.name == SAMPLE && product.review.is_none()))
        || uuid::Uuid::parse_str(&id).is_err()
        || !(100..=30000).contains(&timeout_ms)
        || !(1..=10).contains(&count)
    {
        return reply;
    }
    let token = CancellationToken::new();
    {
        let Ok(mut active) = ACTIVE.lock() else {
            return reply;
        };
        if active.len() >= 2 || active.contains_key(&id) {
            return reply;
        }
        active.insert(id.clone(), token.clone());
    }
    let op = async {
        if let Some(manual) = product.review.as_ref() {
            if key().is_none() || !manual.confirm(&window, &query).await {
                return Err("denied");
            }
        }
        let search =
            async { run(&component().await?, &product, count, false, &mut reply.sent).await };
        timeout(Duration::from_millis(timeout_ms), search)
            .await
            .unwrap_or(Err("timeout"))
    };
    let result = tokio::select! {biased;
        _=token.cancelled()=>Err("cancelled"),
        result=op=>result
    };
    if let Ok(mut active) = ACTIVE.lock() {
        active.remove(&id);
    }
    match result {
        Ok(hits) => {
            reply.hits = hits;
            reply.error = None;
        }
        Err(reason) => reply.error = Some(reason),
    }
    reply
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allowlist() {
        assert!(keywords("DBeaver", None).is_some());
        assert!(keywords("DBeaver /private", None).is_none());
        assert!(keywords("DbGate", None).is_none());
        assert_eq!(ENDPOINT, "https://api.exa.ai/search");
    }
    #[test]
    fn rejects_missing_or_changed_component_and_free_queries() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("fixture");
        let pin = format!("{:x}", Sha256::digest(b"fixture"));
        assert!(!matches_pin(&path, Some(&pin)));
        std::fs::write(&path, b"fixture").unwrap();
        assert!(!matches_pin(&path, None));
        assert!(matches_pin(&path, Some(&pin)));
        std::fs::write(&path, b"changed").unwrap();
        assert!(!matches_pin(&path, Some(&pin)));
        let product = json!({"name": SAMPLE, "review": null});
        assert!(serde_json::from_value::<SearchProduct>(product).is_ok());
        let extra = json!({"name": SAMPLE, "query": "arbitrary"});
        assert!(serde_json::from_value::<SearchProduct>(extra).is_err());
    }
    // Registration makes this part of ordinary cargo test. Do not run a local
    // executable from the ignored builder directory without explicit opt-in.
    #[tokio::test]
    #[ignore = "requires a locally built, trusted offline fixture"]
    async fn component_probe() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let dir = if env!("CARGO_PKG_NAME") == "ai-web-probe" {
            dir.parent().unwrap().to_owned()
        } else {
            dir.join("../scripts/ai-web/ai-web")
        };
        let mut sent = false;
        let result = timeout(
            Duration::from_secs(8),
            run(&dir, &sample(), 3, true, &mut sent),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(!sent);
        assert_eq!(result[0]["summary"], "Database manager");
    }
}
