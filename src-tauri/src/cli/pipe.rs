use serde_json::Value;
use std::io;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

fn parse(data: &[u8]) -> Result<(&str, Value), String> {
    let (action, json) = std::str::from_utf8(data)
        .ok()
        .and_then(|text| text.split_once('\n'))
        .ok_or("Invalid command")?;
    if !matches!(
        action,
        "list"
            | "get"
            | "preview"
            | "validate"
            | "apply"
            | "restore"
            | "capabilities"
            | "call"
            | "result"
            | "revoke"
    ) {
        return Err("Unsupported CLI command".into());
    }
    let input: Value = serde_json::from_str(json).map_err(|error| error.to_string())?;
    let fields = input.as_object().ok_or("Expected a JSON object")?;
    let allowed: &[&str] = match action {
        "list" | "capabilities" => &["cursor", "limit"],
        "validate" | "preview" => &["version", "groups"],
        "get" => &[],
        "call" => &[
            "apiVersion",
            "action",
            "id",
            "version",
            "args",
            "planId",
            "revision",
            "query",
            "cursor",
            "limit",
        ],
        _ => &["planId"],
    };
    if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("Unexpected request field".into());
    }
    if matches!(action, "apply" | "restore" | "result" | "revoke") {
        let id = input["planId"].as_str().ok_or("Missing planId")?;
        if id.len() != 36 || uuid::Uuid::parse_str(id).is_err() {
            return Err("Invalid planId".into());
        }
    }
    for (field, min, max) in [("cursor", 0, u32::MAX as u64), ("limit", 1, 200)] {
        if fields
            .get(field)
            .is_some_and(|v| !v.as_u64().is_some_and(|n| (min..=max).contains(&n)))
        {
            return Err(format!("Invalid {field}"));
        }
    }
    Ok((action, input))
}

async fn receive(client: &mut NamedPipeServer) -> io::Result<Vec<u8>> {
    let size = client.read_u32_le().await? as usize;
    if size > 1024 * 1024 + 16 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = vec![0; size];
    client.read_exact(&mut data).await?;
    Ok(data)
}

async fn handle(app: tauri::AppHandle, mut client: NamedPipeServer) -> io::Result<()> {
    let data = receive(&mut client).await?;
    let result = match parse(&data) {
        Ok((command, input)) => {
            let path = super::install::executable(&app.package_info().name)?;
            if let Some(caller) = super::identity::caller(&client, &path) {
                crate::layout_bridge::dispatch(
                    &app,
                    "cli",
                    serde_json::json!({"caller":caller,"command":command,"input":input}),
                )
                .await
            } else {
                Err("denied".into())
            }
        }
        Err(_) => Err("invalid".into()),
    };
    respond(client, result).await
}

async fn respond(mut client: NamedPipeServer, result: super::Reply) -> io::Result<()> {
    let (status, text) = match result {
        Ok(mut output) => {
            output["apiVersion"] = Value::from(super::catalog::API_VERSION);
            (1, output.to_string())
        }
        Err(error) => (0, super::catalog::failure(&error).to_string()),
    };
    client.write_u32_le((text.len() + 1) as u32).await?;
    client.write_u8(status).await?;
    client.write_all(text.as_bytes()).await?;
    let _ = client.read_u8().await;
    Ok(())
}

pub(super) async fn serve(app: &tauri::AppHandle) -> io::Result<()> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let address = format!(r"\\.\pipe\DesktopGo-{id}");
    let mut options = ServerOptions::new();
    options.reject_remote_clients(true);
    let mut server = options.first_pipe_instance(true).create(&address)?;
    let executable = super::install::executable(&app.package_info().name)?;
    std::fs::write(executable.with_file_name("cli.pipe"), id)?;
    let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
    loop {
        let slot = slots.clone().acquire_owned().await.unwrap();
        server.connect().await?;
        let client = server;
        server = options.first_pipe_instance(false).create(&address)?;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _slot = slot;
            let _ = tokio::time::timeout(std::time::Duration::from_secs(100), handle(app, client))
                .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    #[test]
    fn cli_only_accepts_public_commands_and_json() {
        assert!(parse(b"commit\n{}").is_err());
        assert!(parse(b"snapshot\n{}").is_err());
        assert!(parse(b"preview\ninvalid").is_err());
        assert!(parse(b"preview\n{\"approval\":true}").is_err());
        assert!(parse(b"result\n{}").is_err());
        assert!(parse(b"capabilities\n{\"limit\":201}").is_err());
        assert!(parse(b"revoke\n{\"planId\":\"bad\"}").is_err());
        let (action, input) = parse(b"list\n{\"limit\": 20}").unwrap();
        assert_eq!(action, "list");
        assert_eq!(input["limit"], 20);
    }

    #[test]
    fn embedded_cli_exchanges_utf8_json_and_returns_a_failure_exit_code() {
        check_cli("DesktopGo", "desktopgo-cli");
        check_cli("DesktopGo Test", "desktopgo-test-cli");
        check_cli("DesktopGo Dev", "desktopgo-dev-cli");
    }

    fn check_cli(product: &str, command: &str) {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let dir = std::env::temp_dir().join(format!("desktopgo-cli-test-{id}"));
        std::fs::create_dir(&dir).unwrap();
        let installed = super::super::install::executable(product).unwrap();
        assert!(installed.ends_with(format!(r"{product}\bin\{command}.exe")));
        let binary = dir.join(installed.file_name().unwrap());
        let discovery = dir.join("cli.pipe");
        std::fs::write(
            &binary,
            include_bytes!(concat!(env!("OUT_DIR"), "/desktopgo-cli.exe")),
        )
        .unwrap();
        let help = Command::new(&binary).arg("--help").output().unwrap();
        let text = String::from_utf8(help.stdout).unwrap();
        assert!(text.contains(&format!("requires {product} running")));
        assert!(text.contains(&format!("{command} layout get")));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for success in [true, false] {
            let id = uuid::Uuid::new_v4().simple().to_string();
            std::fs::write(&discovery, &id).unwrap();
            let exchange = async {
                let mut pipe = ServerOptions::new()
                    .first_pipe_instance(true)
                    .reject_remote_clients(true)
                    .create(format!(r"\\.\pipe\DesktopGo-{id}"))
                    .expect("create test pipe");
                let mut child = Command::new(&binary)
                    .args(["layout", "preview", "--file", "-"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .expect("start CLI");
                child
                    .stdin
                    .take()
                    .unwrap()
                    .write_all("{\"groups\":[{\"folder_name\":\"工具\"}]}".as_bytes())
                    .unwrap();
                pipe.connect().await.unwrap();
                let request = receive(&mut pipe).await.unwrap();
                let (action, input) = parse(&request).unwrap();
                assert_eq!(action, "preview");
                assert_eq!(input["groups"][0]["folder_name"], "工具");
                let result = if success {
                    Ok(input)
                } else {
                    Err("过期".into())
                };
                respond(pipe, result).await.unwrap();
                child.wait_with_output()
            };
            let output = runtime.block_on(async {
                tokio::time::timeout(std::time::Duration::from_secs(10), exchange)
                    .await
                    .unwrap()
                    .unwrap()
            });
            assert_eq!(output.status.success(), success);
            if success {
                let json: Value = serde_json::from_slice(&output.stdout).unwrap();
                assert_eq!(json["groups"][0]["folder_name"], "工具");
                assert_eq!(json["apiVersion"], 1);
            } else {
                assert!(output.stdout.is_empty());
                let error: Value = serde_json::from_slice(&output.stderr).unwrap();
                assert_eq!(error["code"], "unavailable");
                assert_eq!(error["status"], "verify");
            }
        }
        std::fs::remove_file(discovery).unwrap();
        std::fs::remove_file(binary).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
