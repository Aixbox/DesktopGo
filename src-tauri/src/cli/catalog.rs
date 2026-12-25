use serde_json::{json, Value};

pub const API_VERSION: u32 = 1;

// Only stable codes cross the process boundary; never mirror native errors or paths.
pub fn failure(reason: &str) -> Value {
    let code = match reason {
        "invalid"
        | "unsupported-version"
        | "denied"
        | "protected"
        | "expired"
        | "confirmation-required"
        | "conflict"
        | "unavailable"
        | "missing"
        | "partial"
        | "cancelled"
        | "failed"
        | "budget"
        | "timeout" => reason,
        _ => "unavailable",
    };
    let (status, next) = match code {
        "partial" => ("partial", "check-result"),
        "failed" | "timeout" | "unavailable" => ("verify", "check-result-before-retry"),
        "conflict" | "expired" => ("not-executed", "preview-again"),
        "invalid" | "unsupported-version" => ("not-executed", "check-capabilities"),
        _ => ("not-executed", "review-locally"),
    };
    json!({"apiVersion":API_VERSION,"code":code,"status":status,"next":next})
}
