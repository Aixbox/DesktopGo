use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::process::ExitCode;

const HELP: &str = r#"DesktopGo CLI - JSON output, requires DesktopGo running
  desktopgo-cli icons list [--cursor N] [--limit 1..200]
  desktopgo-cli layout get
  desktopgo-cli layout validate --file plan.json
  desktopgo-cli layout preview --file -
  desktopgo-cli layout apply --plan-id ID
  desktopgo-cli layout restore --plan-id ID

Read icons list, then preview a UTF-8 JSON file or stdin (-):
{"version":"from icons list","groups":[{"folder_name":"Tools","icon_keys":["id1","id2"],"folder_size":"2x1"}]}
Use the planId returned by preview for apply and restore. Plans expire after 15 minutes.
Only apply changes approved by the user. Unlisted icons are preserved."#;

const MAX_REQUEST: u64 = 1024 * 1024;

fn request(args: &[String], command: &str) -> Result<String, String> {
    let parts: Vec<_> = args.iter().map(String::as_str).collect();
    match parts.as_slice() {
        ["icons", "list", options @ ..] => {
            let mut cursor = 0u32;
            let mut limit = 100u32;
            for pair in options.chunks(2) {
                match pair {
                    ["--cursor", value] => cursor = value.parse().map_err(|_| "Invalid cursor")?,
                    ["--limit", value] => limit = value.parse().map_err(|_| "Invalid limit")?,
                    _ => return Err("Expected --cursor N or --limit N".into()),
                }
            }
            if !(1..=200).contains(&limit) {
                return Err("Limit must be 1..200".into());
            }
            Ok(format!("list\n{{\"cursor\":{cursor},\"limit\":{limit}}}"))
        }
        ["layout", "get"] => Ok("get\n{}".into()),
        ["layout", action @ ("validate" | "preview"), "--file", path] => {
            let reader: Box<dyn Read> = if *path == "-" {
                Box::new(io::stdin())
            } else {
                Box::new(File::open(path).map_err(|error| error.to_string())?)
            };
            let mut json = String::new();
            reader
                .take(MAX_REQUEST + 1)
                .read_to_string(&mut json)
                .map_err(|error| error.to_string())?;
            if json.len() as u64 > MAX_REQUEST {
                return Err("Plan exceeds 1 MiB".into());
            }
            Ok(format!("{action}\n{}", json.trim_start_matches('\u{feff}')))
        }
        ["layout", action @ ("apply" | "restore"), "--plan-id", id]
            if id.len() == 36
                && id
                    .bytes()
                    .all(|byte| byte == b'-' || byte.is_ascii_hexdigit()) =>
        {
            Ok(format!("{action}\n{{\"planId\":\"{id}\"}}"))
        }
        _ => Err(format!("Invalid command. Run {command} --help")),
    }
}

fn exchange(executable: &std::path::Path, input: &str) -> io::Result<(bool, String)> {
    let id = fs::read_to_string(executable.with_file_name("cli.pipe"))?;
    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(format!(r"\\.\pipe\DesktopGo-{id}"))?;
    pipe.write_all(&(input.len() as u32).to_le_bytes())?;
    pipe.write_all(input.as_bytes())?;
    let mut header = [0u8; 4];
    pipe.read_exact(&mut header)?;
    let size = u32::from_le_bytes(header);
    if !(1..=16_777_216).contains(&size) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = vec![0; size as usize];
    pipe.read_exact(&mut data)?;
    Ok((
        data[0] == 1,
        String::from_utf8_lossy(&data[1..]).into_owned(),
    ))
}

fn run() -> Result<(), String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let command = executable
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid CLI name")?;
    let product = if command.eq_ignore_ascii_case("desktopgo-test-cli") {
        "DesktopGo Test"
    } else if command.eq_ignore_ascii_case("desktopgo-dev-cli") {
        "DesktopGo Dev"
    } else {
        "DesktopGo"
    };
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    match args.first().map(String::as_str) {
        None | Some("--help" | "-h") => println!(
            "{}",
            HELP.replace("DesktopGo", product)
                .replace("desktopgo-cli", command)
        ),
        Some("--version" | "-V") => println!("{command} {}", env!("CARGO_PKG_VERSION")),
        _ => {
            let (ok, response) = exchange(&executable, &request(&args, command)?)
                .map_err(|error| format!("Open {product} and retry: {error}"))?;
            if !ok {
                return Err(response);
            }
            println!("{response}");
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
