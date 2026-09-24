//! 브라우저 엔진 선택 · moli 실행 파일 경로 해석 · moli 기동 로그 해석 (브라우저를 띄우지 않는다).

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use kaibra_crawler::browser::{Engine, moli_args, moli_listening_port, resolve_engine, resolve_moli_path};

const MOLI_EXE: &str = if cfg!(windows) { "moli.exe" } else { "moli" };

/// 테스트마다 다른 임시 디렉터리 (끝나면 지운다).
struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!("kaibra-engine-test-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    /// 하위 디렉터리를 만들고 그 안에 빈 moli 실행 파일을 둔다.
    fn with_moli(&self, sub: &str) -> PathBuf {
        let dir = self.0.join(sub);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join(MOLI_EXE);
        std::fs::write(&exe, b"").unwrap();
        exe
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn joined(dirs: &[PathBuf]) -> OsString {
    std::env::join_paths(dirs).unwrap()
}

#[test]
fn engine_cli_beats_env_and_default_is_moli() {
    assert_eq!(resolve_engine(None, None), Ok(Engine::Moli));
    assert_eq!(resolve_engine(None, Some("chrome")), Ok(Engine::Chrome));
    assert_eq!(resolve_engine(None, Some("moli")), Ok(Engine::Moli));
    assert_eq!(resolve_engine(Some(Engine::Moli), Some("chrome")), Ok(Engine::Moli));
    // 잘못된 환경변수는 CLI 가 엔진을 주면 쓰이지 않는다.
    assert_eq!(resolve_engine(Some(Engine::Chrome), Some("bogus")), Ok(Engine::Chrome));
    for bad in ["bogus", "Chrome", "", " moli"] {
        let error = resolve_engine(None, Some(bad)).expect_err(bad);
        assert!(error.starts_with("KAIBRA_BROWSER_ENGINE: invalid choice: '"), "{error}");
        assert!(error.ends_with("(choose from moli, chrome)"), "{error}");
    }
    assert_eq!(Engine::Moli.label(), "moli");
    assert_eq!(Engine::Chrome.label(), "Chrome");
}

#[test]
fn moli_path_order_is_env_then_path_then_localappdata() {
    let temp = TempDir::new("order");
    let explicit = temp.with_moli("explicit");
    let on_path = temp.with_moli("on-path");
    let local = temp.0.join("local");
    let installed = temp.with_moli("local/Moli/bin");
    let empty_dir = temp.0.join("empty");
    std::fs::create_dir_all(&empty_dir).unwrap();
    let path_var = joined(&[empty_dir.clone(), on_path.parent().unwrap().to_path_buf()]);

    let resolve = |explicit: Option<&OsStr>, path: Option<&OsStr>, local: Option<&OsStr>| resolve_moli_path(explicit, path, local);
    assert_eq!(resolve(Some(explicit.as_os_str()), Some(&path_var), Some(local.as_os_str())), Ok(explicit.clone()));
    assert_eq!(resolve(None, Some(&path_var), Some(local.as_os_str())), Ok(on_path.clone()));
    assert_eq!(resolve(None, Some(&joined(std::slice::from_ref(&empty_dir))), Some(local.as_os_str())), Ok(installed.clone()));
    assert_eq!(resolve(None, None, Some(local.as_os_str())), Ok(installed));
}

#[test]
fn moli_path_errors_name_what_was_checked_and_never_fall_back() {
    let temp = TempDir::new("errors");
    let on_path = temp.with_moli("on-path");
    let path_var = joined(&[on_path.parent().unwrap().to_path_buf()]);

    // KAIBRA_MOLI_PATH 가 틀렸으면 PATH 에 moli 가 있어도 쓰지 않는다.
    let missing = temp.0.join("nowhere").join(MOLI_EXE);
    let error = resolve_moli_path(Some(missing.as_os_str()), Some(&path_var), None).expect_err("잘못된 지정 경로");
    assert_eq!(error, format!("KAIBRA_MOLI_PATH={} 에 moli 실행 파일이 없습니다", missing.display()));
    // 디렉터리는 실행 파일이 아니다.
    assert!(resolve_moli_path(Some(temp.0.as_os_str()), None, None).is_err());

    let empty_dir = temp.0.join("empty");
    std::fs::create_dir_all(&empty_dir).unwrap();
    let local = temp.0.join("local");
    let error = resolve_moli_path(None, Some(&joined(&[empty_dir.clone(), temp.0.clone()])), Some(local.as_os_str()))
        .expect_err("어디에도 없음");
    let expected_installed = local.join("Moli").join("bin").join(MOLI_EXE);
    assert!(error.starts_with("moli 실행 파일을 찾지 못했습니다 (KAIBRA_MOLI_PATH 미설정 · PATH 2개 디렉터리에"), "{error}");
    assert!(error.contains(&format!("{} 없음", expected_installed.display())), "{error}");
    let error = resolve_moli_path(None, None, None).expect_err("환경변수 없음");
    assert!(error.contains("PATH 0개 디렉터리") && error.contains("LOCALAPPDATA 미설정"), "{error}");
}

#[test]
fn moli_serve_arguments_enable_layout_on_free_loopback_port() {
    let args: Vec<String> = moli_args("UA/1.0 (x)").iter().map(|arg| arg.to_string_lossy().into_owned()).collect();
    assert_eq!(args, ["serve", "--host", "127.0.0.1", "--port", "0", "--layout", "--user-agent", "UA/1.0 (x)"]);
}

#[test]
fn moli_listening_port_reads_colored_log_line() {
    // moli 1.1.9 `serve --port 0` 의 실제 stderr 한 줄 (ANSI 색 포함).
    let colored = "\u{1b}[2m2026-09-24T01:12:36.761132Z\u{1b}[0m \u{1b}[32m INFO\u{1b}[0m protocol server listening \u{1b}[3maddr\u{1b}[0m\u{1b}[2m=\u{1b}[0m127.0.0.1:53789";
    assert_eq!(moli_listening_port(colored), Some(53789));
    assert_eq!(moli_listening_port("2026-09-24T01:18:40.394456Z  INFO protocol server listening addr=127.0.0.1:9558"), Some(9558));
    assert_eq!(moli_listening_port("2026-09-24T01:18:40Z  WARN something else addr=127.0.0.1:1"), None);
    assert_eq!(moli_listening_port("protocol server listening addr=127.0.0.1:notaport"), None);
}

#[test]
fn moli_desktop_pool_excludes_every_mobile_agent() {
    use kaibra_crawler::useragent::{fake_desktop_pool, fake_desktop_random, fake_pool, is_mobile};
    let desktop = fake_desktop_pool();
    // fake-useragent 2.2.0 풀 6,933건 중 데스크톱 2,090건 (2026-09-24 집계).
    assert_eq!(fake_pool().len(), 6933);
    assert_eq!(desktop.len(), 2090);
    assert!(desktop.iter().all(|user_agent| !is_mobile(user_agent)));
    assert!(is_mobile("Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"));
    assert!(is_mobile("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/135.0.0.0 Mobile Safari/537.36"));
    assert!(!is_mobile("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36"));
    for _ in 0..200 {
        assert!(!is_mobile(fake_desktop_random()));
    }
}
