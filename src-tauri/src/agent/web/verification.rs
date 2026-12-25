use regex::Regex;
use serde::Deserialize;
use std::{
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ManualReview {
    name: String,
    vendor: String,
    host: String,
    expires_at: u64,
}

// Mirror verification.ts. User input is never a URL, route, shell argument or query template.
fn public_label(text: &str) -> bool {
    static WORDS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[A-Za-z一-鿿][A-Za-z0-9一-鿿]{0,19}(?: [A-Za-z0-9一-鿿]{1,20}){0,3}$")
            .unwrap()
    });
    static BLOCKED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)[0-9]{5}|private|internal|intranet|localhost|corpnet|password|secret|token|apikey|ignore|upload|execute|powershell|^(?:app|application|client|server|setup|update|launcher|main|admin|host|cmd|java|python|node|test|exe)$|用户|内部|项目|私人|私有|内网|文档|资料|密码|密钥|测试|保密|指令|上传|执行").unwrap()
    });
    (2..=40).contains(&text.chars().count()) && WORDS.is_match(text) && !BLOCKED.is_match(text)
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(u64::MAX, |t| t.as_millis() as u64)
}
impl ManualReview {
    pub(super) fn current(&self) -> bool {
        let remaining = self.expires_at.saturating_sub(now());
        (1..=120_000).contains(&remaining)
    }
    pub(super) fn query(&self, product: &str) -> Option<String> {
        static HOST: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^[a-z][a-z0-9]{2,39}\.(?:com|org|net|io|dev|app|ai|co|cn|de|fr|me|tech|software)$").unwrap()
        });
        if !self.current()
            || self.name != product
            || !public_label(product)
            || !public_label(&self.vendor)
            || !HOST.is_match(&self.host)
        {
            return None;
        }
        let (domain, _) = self.host.split_once('.')?;
        if !public_label(domain)
            || ![product, self.vendor.as_str()]
                .iter()
                .any(|s| s.replace(' ', "").eq_ignore_ascii_case(domain))
        {
            return None;
        }
        Some(format!("{} {} 软件用途", product, self.vendor))
    }
    // No approval object crosses IPC: only this invocation can use the native dialog result.
    pub(super) async fn confirm(&self, window: &tauri::WebviewWindow, query: &str) -> bool {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window.dialog().message(format!("确认仅本次向 Exa (api.exa.ai) 发送以下公开关键词？可能收费。\nSend these public keywords once to Exa? Charges may apply.\n\n{query}\n\n本地核实的官网 / Verified site (not sent): {}", self.host))
            .title("DesktopGo · 软件用途 / Software purpose")
            .buttons(MessageDialogButtons::YesNo).show(move |ok|{let _=tx.send(ok);});
        let remaining = self.expires_at.saturating_sub(now()).min(120_000);
        matches!(
            tokio::time::timeout(std::time::Duration::from_millis(remaining), rx).await,
            Ok(Ok(true))
        ) && self.current()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_product_only() {
        let mut review = ManualReview {
            name: "DbGate".into(),
            vendor: "DbGate Team".into(),
            host: "dbgate.org".into(),
            expires_at: now() + 60_000,
        };
        assert_eq!(
            review.query("DbGate").as_deref(),
            Some("DbGate DbGate Team 软件用途")
        );
        assert!(review.query("Other").is_none());
        for value in [
            "C:\\Docs",
            "DbGate --test",
            "intranet",
            "127.0.0.1",
            "example.org",
            "Private Tool",
            "abc\n",
            "ABC123456",
            "内部项目",
        ] {
            assert!(!public_label(value));
        }
        for value in [
            "127.0.0.1",
            "dbgate.internal",
            "other.org",
            "https://dbgate.org/",
            "dbgate.org?query=x",
        ] {
            review.host = value.into();
            assert!(review.query("DbGate").is_none());
        }
        review.host = "dbgate.org".into();
        review.expires_at = now() - 1;
        assert!(review.query("DbGate").is_none());
        review.expires_at = now() + 200_000;
        assert!(review.query("DbGate").is_none());
    }
}
