use super::*;

const FIXTURE: &str = "DESKTOPGO_MENU_TEST_CHILD";
const TARGET: &str = r"D:\有空格 的目录\笔记 & 计划.txt";

// Run just this test in a separate copy of the Rust test binary. Exercise real
// Windows pipes and job teardown without starting Tauri or loading extensions.
#[test]
fn menu_fixture() {
    let Ok(mode) = std::env::var(FIXTURE) else {
        return;
    };
    println!("\nmenu-fixture-ready");
    let request = read_request().unwrap();
    assert_eq!(request.path, TARGET);
    assert_eq!(request.x, -1050);
    assert_eq!(request.reveal_label.as_deref(), Some("打开所在文件夹"));
    match mode.as_str() {
        "stuck" => std::thread::park_timeout(Duration::from_secs(20)),
        "crash" => std::process::exit(9),
        "cancel" => {
            ready(HWND::default()).unwrap();
            std::thread::sleep(Duration::from_millis(200));
            send(Reply::Finished(Ok(None))).unwrap();
        }
        "reveal" => {
            ready(HWND::default()).unwrap();
            invoking().unwrap();
            send(Reply::Finished(Ok(Some("reveal".into())))).unwrap();
        }
        _ => unreachable!(),
    }
    std::process::exit(0);
}

async fn fixture(mode: &str) -> (Child, OwnedHandle, Replies) {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "shell_context_menu::process::tests::menu_fixture",
            "--nocapture",
        ])
        .env(FIXTURE, mode);
    let (mut child, job) = spawn(&mut command).unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap().take(PIPE_LIMIT)).lines();
    // Discard the libtest banner, then use the real menu protocol.
    while lines.next_line().await.unwrap().unwrap() != "menu-fixture-ready" {}
    (child, job, lines)
}

async fn exercise(mode: &str, limit: Duration) -> Response {
    let (mut child, _job, mut lines) = fixture(mode).await;
    let request = Request {
        label: "search".into(),
        path: TARGET.into(),
        reveal_label: Some("打开所在文件夹".into()),
        x: -1050,
        y: 52,
        foreground: 0,
        source: 0,
    };
    let result = exchange(&mut child, &mut lines, &request, limit).await;
    assert!(child.try_wait().unwrap().is_some(), "helper was not reaped");
    result
}

#[tokio::test]
async fn unresponsive_and_crashed_extensions_do_not_block_the_next_menu() {
    let limit = Duration::from_millis(150);
    assert!(exercise("stuck", limit).await.unwrap_err().contains("超时"));
    assert!(exercise("crash", PREPARE_TIMEOUT)
        .await
        .unwrap_err()
        .contains("退出"));
    assert_eq!(
        exercise("reveal", PREPARE_TIMEOUT)
            .await
            .unwrap()
            .as_deref(),
        Some("reveal")
    );
}

#[tokio::test]
async fn browsing_the_menu_is_not_subject_to_the_extension_load_deadline() {
    assert_eq!(
        exercise("cancel", Duration::from_millis(120)).await,
        Ok(None)
    );
}

#[tokio::test]
async fn closing_the_parent_job_terminates_the_waiting_helper() {
    let (mut child, job, _lines) = fixture("stuck").await;
    let _input = child.stdin.take().unwrap();
    drop(job);
    timeout(Duration::from_secs(3), child.wait())
        .await
        .expect("orphaned helper")
        .unwrap();
}
