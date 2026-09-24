//! Selenium(chromedriver) 대신 헤드리스 브라우저를 DevTools 프로토콜로 직접 구동한다.
//!
//! * 엔진([`Engine`]): 기본은 moli(`moli serve --layout`, 단일 프로세스·Chrome 대비 메모리 약 1/5),
//!   `--engine chrome` 이면 설치된 Chrome. moli 를 못 찾거나 실패하면 Chrome 으로 넘어가지 않고 오류다.
//!   moli 는 `file://` 이동을 거부하고, `--lang` 대신 CDP `Emulation.setUserAgentOverride` 의
//!   acceptLanguage 로 Chrome `--lang` 과 같은 Accept-Language 를 보낸다.
//! * Chrome 실행 인자: Python 크롤러가 준 옵션 + chromedriver 가 덧붙이던 기본 스위치
//!   (Python 이 `excludeSwitches=["enable-automation"]` 으로 뺀 것과 로그 스위치는 제외).
//!   chromedriver·webdriver-manager 다운로드는 없다.
//! * 각 크롤러의 `navigator.webdriver` 등 덮어쓰기 스크립트는 Python 과 같은 원문을
//!   `Page.addScriptToEvaluateOnNewDocument` 로 넣는다. 그 밖의 탐지 회피는 하지 않는다.
//! * 요소 읽기는 Selenium 의미를 옮긴 JS([`DOM_HELPERS`]): `find_element` = `querySelector`,
//!   `.text` = 표시 중인 요소의 innerText(줄 단위 trim, nbsp→공백), `get_attribute` =
//!   Selenium getAttribute 아톰 규칙(a.href·img.src 는 절대 URL 속성값).
//! * `driver.get` 은 load 이벤트까지 기다린다. Selenium 기본 300초 대신 60초로 끊어 한 소스가
//!   수집기 전체 제한시간(6분)을 다 먹지 않게 한다.

use std::ffi::OsString;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{Message, WebSocket};

use crate::useragent;

pub const PAGE_LOAD_TIMEOUT: Duration = Duration::from_secs(60);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
const PROFILE_PREFIX: &str = "kaibra-crawler-chrome-";
/// 임시 프로필 삭제 재시도 한도 — 넘으면 기다리지 않고 다음 실행의 정리로 넘긴다.
const PROFILE_REMOVE_WAIT: Duration = Duration::from_secs(2);
/// Chrome 하위 프로세스가 종료 요청 뒤 끝나기를 기다리는 한도(합계).
const TREE_EXIT_WAIT: Duration = Duration::from_secs(3);
const STALE_PROFILE_AGE: Duration = Duration::from_secs(30 * 60);

/// Selenium 요소 조회 의미를 옮긴 공용 JS. 각 추출 스크립트 앞에 붙는다.
pub const DOM_HELPERS: &str = r#"
const __kaibraSize = (el) => {
  const rect = el.getBoundingClientRect();
  if (rect.height > 0 && rect.width > 0) return true;
  if (getComputedStyle(el).overflow === "hidden") return false;
  return Array.from(el.childNodes).some((node) =>
    node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && __kaibraSize(node)));
};
const __kaibraShown = (el) =>
  el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && __kaibraSize(el);
const __kaibraTrim = (value) => value.replace(/^[^\S\xa0]+|[^\S\xa0]+$/g, "");
const text = (el) => {
  if (!__kaibraShown(el)) return "";
  const lines = el.innerText.split("\n").map(__kaibraTrim);
  return __kaibraTrim(lines.join("\n")).replace(/\xa0/g, " ");
};
const attr = (el, name) => {
  const lower = name.toLowerCase();
  const tag = el.tagName.toUpperCase();
  if ((tag === "IMG" && lower === "src") || (tag === "A" && lower === "href")) {
    const raw = el.getAttribute(lower);
    return raw ? String(el[lower]) : raw;
  }
  let property;
  try { property = el[name]; } catch (error) { property = undefined; }
  if (property === undefined || property === null || typeof property === "object" || typeof property === "function") {
    return el.getAttribute(name);
  }
  return String(property);
};
"#;

/// 크롤러별 브라우저 설정.
pub struct BrowserConfig {
    /// Chrome `--lang=` 값 (쿠팡 `ko_KR`, 알리·테무 `en-US`).
    pub lang: &'static str,
    /// moli 에 넣는 Accept-Language — Chrome 이 위 `--lang` 으로 보내는 헤더 값(실측).
    pub accept_language: &'static str,
    /// Python 이 `Page.addScriptToEvaluateOnNewDocument` 로 넣던 원문.
    pub init_script: &'static str,
}

/// 헤드리스 브라우저 엔진.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Moli,
    Chrome,
}

/// `--engine`·[`ENGINE_ENV`] 가 받는 값 (argparse choices 순서).
pub const ENGINE_CHOICES: [&str; 2] = ["moli", "chrome"];
/// CLI `--engine` 이 없을 때 엔진을 정하는 환경변수.
pub const ENGINE_ENV: &str = "KAIBRA_BROWSER_ENGINE";
/// moli 실행 파일 경로를 직접 지정하는 환경변수.
pub const MOLI_PATH_ENV: &str = "KAIBRA_MOLI_PATH";
const MOLI_EXE: &str = if cfg!(windows) { "moli.exe" } else { "moli" };

impl Engine {
    /// [`ENGINE_CHOICES`] 의 값만 받는다 (대소문자 구분 — argparse choices 와 같다).
    pub fn parse(value: &str) -> Option<Engine> {
        match value {
            "moli" => Some(Engine::Moli),
            "chrome" => Some(Engine::Chrome),
            _ => None,
        }
    }

    /// stderr 로그에 쓰는 이름.
    pub fn label(self) -> &'static str {
        match self {
            Engine::Moli => "moli",
            Engine::Chrome => "Chrome",
        }
    }
}

/// 엔진 결정: CLI `--engine` → [`ENGINE_ENV`] → moli. 환경변수 값이 잘못됐으면 오류.
pub fn resolve_engine(cli: Option<Engine>, env: Option<&str>) -> Result<Engine, String> {
    if let Some(engine) = cli {
        return Ok(engine);
    }
    match env {
        None => Ok(Engine::Moli),
        Some(value) => Engine::parse(value).ok_or_else(|| {
            format!(
                "{ENGINE_ENV}: invalid choice: {} (choose from {})",
                crate::pycompat::py_repr_str(value),
                ENGINE_CHOICES.join(", ")
            )
        }),
    }
}

/// moli 실행 파일 경로: [`MOLI_PATH_ENV`] → PATH 의 moli.exe → `%LOCALAPPDATA%\Moli\bin\moli.exe`.
/// [`MOLI_PATH_ENV`] 가 설정돼 있으면 그 경로만 본다(틀렸으면 다른 후보로 넘어가지 않고 오류).
pub fn resolve_moli_path(
    explicit: Option<&std::ffi::OsStr>,
    path_var: Option<&std::ffi::OsStr>,
    local_app_data: Option<&std::ffi::OsStr>,
) -> Result<PathBuf, String> {
    if let Some(explicit) = explicit {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!("{MOLI_PATH_ENV}={} 에 moli 실행 파일이 없습니다", path.display()));
    }
    let path_dirs: Vec<PathBuf> = path_var.map(|value| std::env::split_paths(value).collect()).unwrap_or_default();
    if let Some(found) = path_dirs.iter().map(|dir| dir.join(MOLI_EXE)).find(|path| path.is_file()) {
        return Ok(found);
    }
    let installed = local_app_data.map(|base| PathBuf::from(base).join("Moli").join("bin").join(MOLI_EXE));
    if let Some(path) = installed.as_ref().filter(|path| path.is_file()) {
        return Ok(path.clone());
    }
    Err(format!(
        "moli 실행 파일을 찾지 못했습니다 ({MOLI_PATH_ENV} 미설정 · PATH {}개 디렉터리에 {MOLI_EXE} 없음 · {}) — moli 를 설치하거나 {MOLI_PATH_ENV} 로 지정하십시오",
        path_dirs.len(),
        installed.map_or_else(|| "LOCALAPPDATA 미설정".to_string(), |path| format!("{} 없음", path.display()))
    ))
}

/// 이 프로세스의 환경변수로 [`resolve_moli_path`].
pub fn find_moli() -> Result<PathBuf, String> {
    resolve_moli_path(
        std::env::var_os(MOLI_PATH_ENV).as_deref(),
        std::env::var_os("PATH").as_deref(),
        std::env::var_os("LOCALAPPDATA").as_deref(),
    )
}

/// `moli serve` 인자 — 빈 포트(0)로 열고 실제 포트는 stderr 의 listening 로그에서 읽는다.
/// `--layout` 은 필수다: [`DOM_HELPERS`] 의 가시성 판정(getBoundingClientRect·checkVisibility)이
/// 실제 배치 없이는 표시 중인 요소를 놓친다.
pub fn moli_args(user_agent: &str) -> Vec<OsString> {
    ["serve", "--host", "127.0.0.1", "--port", "0", "--layout", "--user-agent", user_agent]
        .into_iter()
        .map(OsString::from)
        .collect()
}

/// ANSI 색 코드를 뺀 moli 로그 한 줄에서 `protocol server listening addr=127.0.0.1:PORT` 의 포트.
pub fn moli_listening_port(line: &str) -> Option<u16> {
    let plain = strip_ansi(line);
    if !plain.contains("listening") {
        return None;
    }
    let addr = plain.split_whitespace().find_map(|field| field.strip_prefix("addr="))?;
    addr.rsplit_once(':')?.1.parse().ok()
}

fn strip_ansi(line: &str) -> String {
    let mut plain = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            // CSI: ESC [ ... 최종 바이트(0x40–0x7E)
            if chars.next() == Some('[') {
                for code in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&code) {
                        break;
                    }
                }
            }
            continue;
        }
        plain.push(ch);
    }
    plain
}

/// 설치된 Chrome 경로 (Program Files → Program Files (x86) → 사용자 설치).
pub fn find_chrome() -> Result<PathBuf, String> {
    let suffix = Path::new("Google").join("Chrome").join("Application").join("chrome.exe");
    let candidates: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|base| PathBuf::from(base).join(&suffix))
        .collect();
    candidates.iter().find(|path| path.is_file()).cloned().ok_or_else(|| {
        let listed = candidates.iter().map(|path| path.display().to_string()).collect::<Vec<_>>().join(", ");
        format!("Chrome 실행 파일을 찾지 못했습니다 ({listed})")
    })
}

/// Chrome 실행 인자.
pub fn chrome_args(user_agent: &str, lang: &str, profile_dir: &Path) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec![
        format!("--user-agent={user_agent}").into(),
        "--disable-blink-features=AutomationControlled".into(),
        "--no-sandbox".into(),
        "--disable-dev-shm-usage".into(),
        format!("--lang={lang}").into(),
        "--window-size=1920,1080".into(),
        "--headless=new".into(),
    ];
    for switch in [
        "--allow-pre-commit-input",
        "--disable-background-networking",
        "--disable-backgrounding-occluded-windows",
        "--disable-client-side-phishing-detection",
        "--disable-default-apps",
        "--disable-hang-monitor",
        "--disable-popup-blocking",
        "--disable-prompt-on-repost",
        "--disable-sync",
        "--no-first-run",
        "--no-service-autorun",
        "--password-store=basic",
        "--test-type=webdriver",
        "--use-mock-keychain",
        "--remote-debugging-port=0",
    ] {
        args.push(switch.into());
    }
    let mut profile = OsString::from("--user-data-dir=");
    profile.push(profile_dir.as_os_str());
    args.push(profile);
    args.push("data:,".into());
    args
}

/// 수집기 프로세스가 강제 종료돼도 브라우저(Chrome·moli)가 남지 않도록, 이 프로세스(와 이후 자식)를
/// "핸들이 닫히면 전부 종료" 작업 개체에 넣는다. 핸들은 일부러 닫지 않는다 — 프로세스가
/// 끝날 때 OS 가 닫으며 작업 개체 안의 브라우저를 함께 정리한다.
#[cfg(windows)]
fn bind_children_to_process_lifetime() {
    use std::sync::Once;
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    static BIND: Once = Once::new();
    BIND.call_once(|| {
        // SAFETY: Win32 호출에 넘기는 포인터는 모두 이 스코프의 지역 값이며 크기를 함께 넘긴다.
        let failure = unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                Some(format!("CreateJobObjectW 오류 {}", GetLastError()))
            } else {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) == 0
                {
                    Some(format!("SetInformationJobObject 오류 {}", GetLastError()))
                } else if AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
                    Some(format!("AssignProcessToJobObject 오류 {}", GetLastError()))
                } else {
                    None
                }
            }
        };
        if let Some(reason) = failure {
            eprintln!("  ⚠️ [브라우저] 작업 개체 연결 실패 — 수집기가 강제 종료되면 브라우저가 남을 수 있습니다: {reason}");
        }
    });
}

fn make_profile_dir() -> Result<PathBuf, String> {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_nanos()).unwrap_or_default();
    let dir = std::env::temp_dir().join(format!("{PROFILE_PREFIX}{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|error| format!("Chrome 임시 프로필 생성 실패 {}: {error}", dir.display()))?;
    Ok(dir)
}

/// Chrome 프로세스와 임시 프로필 — Drop 에서 종료·삭제한다 (`driver.quit()`).
struct ChromeProcess {
    child: Child,
    profile_dir: PathBuf,
}

impl ChromeProcess {
    fn wait_devtools_port(&mut self) -> Result<u16, String> {
        let port_file = self.profile_dir.join("DevToolsActivePort");
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        while Instant::now() < deadline {
            if let Ok(content) = std::fs::read_to_string(&port_file) {
                let mut lines = content.lines();
                if let (Some(port), Some(_path)) = (lines.next(), lines.next())
                    && let Ok(port) = port.trim().parse::<u16>()
                {
                    return Ok(port);
                }
            }
            if let Some(status) = self.child.try_wait().map_err(|error| format!("Chrome 상태 확인 실패: {error}"))? {
                return Err(format!("Chrome 이 DevTools 포트를 열기 전에 종료되었습니다 ({status})"));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(format!("Chrome DevTools 포트를 {}초 안에 확인하지 못했습니다", STARTUP_TIMEOUT.as_secs()))
    }
}

impl Drop for ChromeProcess {
    /// `driver.quit()` — 프로필을 버리므로 정상 종료 절차 없이 Chrome 프로세스 트리 전체를 끝내고
    /// 임시 프로필을 지운다. 파일 잠금이 남아 지우지 못하면 기다리지 않고 다음 실행의 정리로 넘긴다.
    fn drop(&mut self) {
        let started = Instant::now();
        self.terminate_tree();
        let terminated = started.elapsed();
        let attempts = self.remove_profile();
        eprintln!(
            "   [브라우저] 종료 {:.1}초 · 임시 프로필 정리 {:.1}초({attempts}회)",
            terminated.as_secs_f64(),
            (started.elapsed() - terminated).as_secs_f64()
        );
    }
}

impl ChromeProcess {
    fn terminate_tree(&mut self) {
        // 본 프로세스를 끝내기 전에, 검증을 통과한 하위 chrome.exe 의 핸들을 잡아 둔다.
        #[cfg(windows)]
        let descendants = process_tree::Descendants::capture(&self.child);
        if let Err(error) = self.child.kill() {
            eprintln!("  ⚠️ [브라우저] Chrome 종료 실패: {error}");
        }
        if let Err(error) = self.child.wait() {
            eprintln!("  ⚠️ [브라우저] Chrome 종료 대기 실패: {error}");
        }
        #[cfg(windows)]
        descendants.terminate();
    }

    /// [`PROFILE_REMOVE_WAIT`] 안에서 재시도하고 시도 횟수를 돌려준다.
    fn remove_profile(&self) -> usize {
        let deadline = Instant::now() + PROFILE_REMOVE_WAIT;
        let mut attempts = 0;
        loop {
            attempts += 1;
            match std::fs::remove_dir_all(&self.profile_dir) {
                Ok(()) => return attempts,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return attempts,
                Err(error) if Instant::now() >= deadline => {
                    eprintln!(
                        "  ⚠️ [브라우저] 임시 프로필 삭제 보류(다음 실행 때 정리) {}: {error}",
                        self.profile_dir.display()
                    );
                    return attempts;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
    }
}

/// 이전 실행이 지우지 못한 임시 프로필(수집기 한 번의 제한시간 6분을 넘긴 것)을 뒤에서 지운다.
fn sweep_stale_profiles() {
    use std::sync::Once;
    static SWEEP: Once = Once::new();
    SWEEP.call_once(|| {
        std::thread::spawn(|| {
            let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else {
                return;
            };
            for entry in entries.flatten() {
                let stale = entry.file_name().to_string_lossy().starts_with(PROFILE_PREFIX)
                    && entry
                        .metadata()
                        .and_then(|metadata| metadata.modified())
                        .ok()
                        .and_then(|modified| modified.elapsed().ok())
                        .is_some_and(|age| age > STALE_PROFILE_AGE);
                if stale && let Err(error) = std::fs::remove_dir_all(entry.path()) {
                    eprintln!("  ⚠️ [브라우저] 지난 임시 프로필 삭제 실패 {}: {error}", entry.path().display());
                }
            }
        });
    });
}

/// `moli serve` 프로세스 한 개 (하위 프로세스·프로필 없음) — Drop 에서 종료한다.
struct MoliProcess {
    child: Child,
}

impl MoliProcess {
    /// 띄우고 listening 로그의 포트를 기다린다. 그 뒤의 stderr 는 스레드가 계속 읽어(파이프가 차서
    /// moli 가 멈추지 않게) INFO 이하가 아닌 줄만 수집기 stderr 로 넘긴다.
    fn spawn(moli: &Path, user_agent: &str) -> Result<(MoliProcess, u16), String> {
        let mut child = Command::new(moli)
            .args(moli_args(user_agent))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("moli 실행 실패 {}: {error}", moli.display()))?;
        let stderr = child.stderr.take().ok_or_else(|| "moli stderr 파이프를 얻지 못했습니다".to_string())?;
        let mut process = MoliProcess { child };
        let (sender, receiver) = std::sync::mpsc::channel::<u16>();
        std::thread::spawn(move || {
            use std::io::BufRead;
            let mut sender = Some(sender);
            for line in std::io::BufReader::new(stderr).split(b'\n') {
                let Ok(line) = line else { break };
                let line = strip_ansi(String::from_utf8_lossy(&line).trim_end());
                if let Some(port) = moli_listening_port(&line)
                    && let Some(sender) = sender.take()
                {
                    // 받는 쪽이 이미 시간 초과로 떠났으면 보낼 곳이 없다 — 그 경우는 기동 실패로 이미 보고됐다.
                    let _ = sender.send(port);
                    continue;
                }
                let quiet = [" INFO ", " DEBUG ", " TRACE "].iter().any(|level| line.contains(level));
                if !quiet && !line.is_empty() {
                    eprintln!("   [moli] {line}");
                }
            }
        });
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        while Instant::now() < deadline {
            match receiver.recv_timeout(Duration::from_millis(50)) {
                Ok(port) => return Ok((process, port)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("moli 가 포트를 알리기 전에 stderr 를 닫았습니다".to_string());
                }
            }
            if let Some(status) = process.child.try_wait().map_err(|error| format!("moli 상태 확인 실패: {error}"))? {
                return Err(format!("moli 가 CDP 포트를 열기 전에 종료되었습니다 ({status})"));
            }
        }
        Err(format!("moli CDP 포트를 {}초 안에 확인하지 못했습니다", STARTUP_TIMEOUT.as_secs()))
    }
}

impl Drop for MoliProcess {
    fn drop(&mut self) {
        let started = Instant::now();
        if let Err(error) = self.child.kill() {
            eprintln!("  ⚠️ [브라우저] moli 종료 실패: {error}");
        }
        if let Err(error) = self.child.wait() {
            eprintln!("  ⚠️ [브라우저] moli 종료 대기 실패: {error}");
        }
        eprintln!("   [브라우저] moli 종료 {:.1}초", started.elapsed().as_secs_f64());
    }
}

/// 프로세스 한 개의 기록 — 핸들을 연 뒤에 다시 찍은 스냅숏의 부모 PID 와, 그 핸들로 읽은 생성 시각.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcessRecord {
    pub pid: u32,
    pub parent_pid: u32,
    pub exe: String,
    /// FILETIME(100ns 단위). 검증 전 후보 고르기에서는 0.
    pub created: u64,
}

/// root 아래에서 종료해도 되는 chrome.exe 를 고른다.
///
/// 부모 PID 만 믿으면, 먼저 끝난 프로세스의 PID 를 우리 Chrome 이 물려받았을 때 그 옛 프로세스가
/// 만든(사용자 Chrome 등) 행이 우리 자식처럼 보인다. 자식은 부모보다 먼저 생길 수 없으므로
/// "생성 시각 ≥ 부모 생성 시각" 을 root 까지 이어지는 사슬 전체에서 만족하는 것만 채택한다.
pub fn select_descendants(root_pid: u32, root_created: u64, records: &[ProcessRecord]) -> Vec<u32> {
    let mut accepted: Vec<(u32, u64)> = vec![(root_pid, root_created)];
    let mut index = 0;
    while index < accepted.len() {
        let (parent, parent_created) = accepted[index];
        for record in records {
            if record.parent_pid == parent
                && record.pid != parent
                && record.exe.eq_ignore_ascii_case("chrome.exe")
                && record.created >= parent_created
                && !accepted.iter().any(|(pid, _)| *pid == record.pid)
            {
                accepted.push((record.pid, record.created));
            }
        }
        index += 1;
    }
    accepted[1..].iter().map(|(pid, _)| *pid).collect()
}

/// Chrome 본 프로세스 아래의 chrome.exe 들 — 본 프로세스를 강제 종료하면 남을 수 있어 따로 끝낸다.
///
/// 종료 대상 보장: (1) 본 프로세스는 우리가 띄운 `Child` 핸들로만 끝낸다. (2) 하위 후보는 핸들을 먼저
/// 연다 — 핸들이 열려 있는 동안 그 PID 는 다른 프로세스에 재사용되지 않는다. (3) 핸들을 연 뒤 스냅숏을
/// 다시 찍어 부모 PID 를 확인하고(스냅숏→핸들 사이의 재사용 차단), 핸들로 읽은 생성 시각이 부모 이후인지
/// [`select_descendants`] 로 확인한다. 통과하지 못한 핸들은 종료하지 않고 닫는다.
#[cfg(windows)]
mod process_tree {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
        TerminateProcess, WaitForSingleObject,
    };

    use super::{ProcessRecord, select_descendants};

    pub struct Descendants {
        handles: Vec<HANDLE>,
    }

    fn exe_name(entry: &PROCESSENTRY32W) -> String {
        let end = entry.szExeFile.iter().position(|unit| *unit == 0).unwrap_or(entry.szExeFile.len());
        String::from_utf16_lossy(&entry.szExeFile[..end])
    }

    /// 현재 프로세스 목록 (생성 시각은 0 — 스냅숏에는 없다).
    fn snapshot() -> Option<Vec<ProcessRecord>> {
        let mut records = Vec::new();
        // SAFETY: 스냅숏 핸들은 이 함수 안에서만 쓰고 닫는다. entry 는 dwSize 를 채운 지역 값이다.
        unsafe {
            let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if handle == INVALID_HANDLE_VALUE {
                return None;
            }
            let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut more = Process32FirstW(handle, &mut entry) != 0;
            while more {
                records.push(ProcessRecord {
                    pid: entry.th32ProcessID,
                    parent_pid: entry.th32ParentProcessID,
                    exe: exe_name(&entry),
                    created: 0,
                });
                more = Process32NextW(handle, &mut entry) != 0;
            }
            CloseHandle(handle);
        }
        Some(records)
    }

    fn created_time(handle: HANDLE) -> Option<u64> {
        let mut created = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let mut unused = [FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }; 3];
        let [exited, kernel, user] = &mut unused;
        // SAFETY: 유효한 프로세스 핸들과 이 함수의 지역 FILETIME 들을 넘긴다.
        let ok = unsafe { GetProcessTimes(handle, &mut created, exited, kernel, user) } != 0;
        ok.then(|| (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }

    fn close_all(handles: impl IntoIterator<Item = HANDLE>) {
        for handle in handles {
            // SAFETY: OpenProcess 로 연 핸들을 한 번만 닫는다.
            unsafe {
                CloseHandle(handle);
            }
        }
    }

    impl Descendants {
        pub fn capture(root: &Child) -> Descendants {
            let empty = Descendants { handles: Vec::new() };
            let root_pid = root.id();
            let Some(root_created) = created_time(root.as_raw_handle() as HANDLE) else {
                eprintln!("  ⚠️ [브라우저] Chrome 생성 시각 조회 실패 — 하위 프로세스는 수집기 종료 때 정리됩니다");
                return empty;
            };
            let Some(first) = snapshot() else {
                eprintln!("  ⚠️ [브라우저] 프로세스 목록 조회 실패 — 하위 프로세스는 수집기 종료 때 정리됩니다");
                return empty;
            };
            // 1) 부모 PID 사슬만으로 고른 후보의 핸들을 먼저 연다.
            let opened: Vec<(u32, HANDLE)> = select_descendants(root_pid, 0, &first)
                .into_iter()
                .filter_map(|pid| {
                    // SAFETY: 실패하면 null 을 돌려주며 걸러낸다. 얻은 핸들은 아래에서 닫거나 terminate 에서 닫는다.
                    let handle = unsafe {
                        OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
                    };
                    (!handle.is_null()).then_some((pid, handle))
                })
                .collect();
            // 2) 핸들을 연 뒤의 스냅숏과 핸들의 생성 시각으로 다시 고른다.
            let Some(second) = snapshot() else {
                eprintln!("  ⚠️ [브라우저] 프로세스 목록 재조회 실패 — 하위 프로세스는 수집기 종료 때 정리됩니다");
                close_all(opened.into_iter().map(|(_, handle)| handle));
                return empty;
            };
            let verified: Vec<ProcessRecord> = opened
                .iter()
                .filter_map(|(pid, handle)| {
                    let row = second.iter().find(|row| row.pid == *pid)?;
                    Some(ProcessRecord { created: created_time(*handle)?, ..row.clone() })
                })
                .collect();
            let keep = select_descendants(root_pid, root_created, &verified);
            let (kept, rejected): (Vec<_>, Vec<_>) = opened.into_iter().partition(|(pid, _)| keep.contains(pid));
            close_all(rejected.into_iter().map(|(_, handle)| handle));
            Descendants { handles: kept.into_iter().map(|(_, handle)| handle).collect() }
        }

        /// 모두 종료 요청 후 합쳐서 최대 [`super::TREE_EXIT_WAIT`] 만큼 끝나기를 기다리고 핸들을 닫는다.
        pub fn terminate(self) {
            for handle in &self.handles {
                // SAFETY: capture 에서 연 유효한 프로세스 핸들이다. 이미 끝난 프로세스면 실패해도 무해하다.
                unsafe {
                    TerminateProcess(*handle, 1);
                }
            }
            let deadline = std::time::Instant::now() + super::TREE_EXIT_WAIT;
            for handle in &self.handles {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now()).as_millis() as u32;
                // SAFETY: 위와 같은 핸들 — 남은 시간만큼 기다린다.
                unsafe {
                    WaitForSingleObject(*handle, remaining);
                }
            }
            close_all(self.handles);
        }
    }
}

/// 페이지 대상 DevTools 웹소켓 — 명령 응답을 id 로 짝짓고 load 이벤트 수를 센다.
struct Cdp {
    socket: WebSocket<TcpStream>,
    next_id: u64,
    load_events: u64,
}

impl Cdp {
    fn connect(ws_url: &str) -> Result<Cdp, String> {
        let address = ws_url
            .strip_prefix("ws://")
            .and_then(|rest| rest.split('/').next())
            .ok_or_else(|| format!("DevTools 주소 형식 오류: {ws_url}"))?;
        let socket_address = address
            .to_socket_addrs()
            .map_err(|error| format!("DevTools 주소 해석 실패 {address}: {error}"))?
            .next()
            .ok_or_else(|| format!("DevTools 주소 해석 결과 없음: {address}"))?;
        let stream = TcpStream::connect_timeout(&socket_address, COMMAND_TIMEOUT)
            .map_err(|error| format!("DevTools 연결 실패 {address}: {error}"))?;
        let configure = |result: std::io::Result<()>| result.map_err(|error| format!("DevTools 소켓 설정 실패: {error}"));
        configure(stream.set_nodelay(true))?;
        // 핸드셰이크가 멈추지 않도록 읽기·쓰기 시간 제한을 건다 (읽기 제한은 read_message 가 매번 다시 잡는다).
        configure(stream.set_read_timeout(Some(COMMAND_TIMEOUT)))?;
        configure(stream.set_write_timeout(Some(COMMAND_TIMEOUT)))?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(512 << 20))
            .max_frame_size(Some(512 << 20));
        let (socket, _) = tungstenite::client::client_with_config(ws_url, stream, Some(config))
            .map_err(|error| format!("DevTools 웹소켓 핸드셰이크 실패: {error}"))?;
        Ok(Cdp { socket, next_id: 0, load_events: 0 })
    }

    fn read_message(&mut self, deadline: Instant) -> Result<Option<Value>, String> {
        loop {
            let now = Instant::now();
            if now >= deadline {
                return Ok(None);
            }
            let wait = (deadline - now).min(Duration::from_millis(500)).max(Duration::from_millis(1));
            self.socket
                .get_mut()
                .set_read_timeout(Some(wait))
                .map_err(|error| format!("DevTools 소켓 설정 실패: {error}"))?;
            match self.socket.read() {
                Ok(Message::Text(raw)) => {
                    let message: Value = serde_json::from_str(raw.as_str())
                        .map_err(|error| format!("DevTools 메시지 해석 실패: {error}"))?;
                    if message.get("method").and_then(Value::as_str) == Some("Page.loadEventFired") {
                        self.load_events += 1;
                    }
                    return Ok(Some(message));
                }
                Ok(Message::Close(_)) => return Err("DevTools 연결이 닫혔습니다".to_string()),
                Ok(_) => continue,
                Err(tungstenite::Error::Io(error))
                    if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) =>
                {
                    continue;
                }
                Err(error) => return Err(format!("DevTools 연결 오류: {error}")),
            }
        }
    }

    fn call(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let request = json!({ "id": id, "method": method, "params": params }).to_string();
        self.socket
            .send(Message::text(request))
            .map_err(|error| format!("DevTools {method} 전송 실패: {error}"))?;
        let deadline = Instant::now() + timeout;
        loop {
            let message = self
                .read_message(deadline)?
                .ok_or_else(|| format!("DevTools {method} 응답이 {}초 안에 오지 않았습니다", timeout.as_secs()))?;
            // 이벤트와 앞서 시간 초과로 버린 명령의 늦은 응답은 건너뛴다.
            if message.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = message.get("error") {
                let detail = error.get("message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| error.to_string());
                return Err(format!("DevTools {method} 실패: {detail}"));
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| format!("DevTools {method} 응답에 result 가 없습니다"));
        }
    }

    fn wait_load(&mut self, timeout: Duration) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        while self.load_events == 0 {
            if self.read_message(deadline)?.is_none() {
                return Err(format!(
                    "timeout: 페이지 로드가 {}초 안에 끝나지 않았습니다",
                    PAGE_LOAD_TIMEOUT.as_secs()
                ));
            }
        }
        Ok(())
    }
}

fn page_websocket_url(port: u16) -> Result<String, String> {
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| format!("DevTools 목록 클라이언트 생성 실패: {error}"))?;
    let body = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(reqwest::blocking::Response::text)
        .map_err(|error| format!("DevTools 대상 목록 조회 실패: {error}"))?;
    let targets: Value = serde_json::from_str(&body).map_err(|error| format!("DevTools 대상 목록 해석 실패: {error}"))?;
    targets
        .as_array()
        .into_iter()
        .flatten()
        .find(|target| target.get("type").and_then(Value::as_str) == Some("page"))
        .and_then(|target| target.get("webSocketDebuggerUrl").and_then(Value::as_str))
        .map(str::to_string)
        .ok_or_else(|| format!("DevTools 에 page 대상이 없습니다: {body}"))
}

fn exception_text(details: &Value) -> String {
    details
        .get("exception")
        .and_then(|exception| exception.get("description"))
        .and_then(Value::as_str)
        .or_else(|| details.get("text").and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(|| details.to_string())
}

/// 엔진별 프로세스 — 값은 읽지 않고 Drop(종료·정리)만을 위해 쥔다.
enum BrowserProcess {
    /// 프로세스 트리 종료·임시 프로필 삭제.
    Chrome { _process: ChromeProcess },
    /// 단일 프로세스 종료.
    Moli { _process: MoliProcess },
}

/// 한 크롤러가 쓰는 헤드리스 브라우저 한 개 (Selenium `webdriver.Chrome` 대응).
/// 버릴 때 필드 순서대로 웹소켓을 닫고 엔진 프로세스를 정리한다.
pub struct Browser {
    cdp: Cdp,
    _process: BrowserProcess,
}

fn launch_chrome(config: &BrowserConfig, user_agent: &str) -> Result<(BrowserProcess, u16), String> {
    let chrome = find_chrome()?;
    sweep_stale_profiles();
    let profile_dir = make_profile_dir()?;
    let args = chrome_args(user_agent, config.lang, &profile_dir);
    let child = match Command::new(&chrome)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            if let Err(cleanup) = std::fs::remove_dir_all(&profile_dir) {
                eprintln!("  ⚠️ [브라우저] 임시 프로필 삭제 실패 {}: {cleanup}", profile_dir.display());
            }
            return Err(format!("Chrome 실행 실패 {}: {error}", chrome.display()));
        }
    };
    let mut process = ChromeProcess { child, profile_dir };
    let port = process.wait_devtools_port()?;
    Ok((BrowserProcess::Chrome { _process: process }, port))
}

impl Browser {
    pub fn launch(engine: Engine, config: &BrowserConfig) -> Result<Browser, String> {
        let started = Instant::now();
        // moli 는 모바일 UA 로 받은 알리 모바일 페이지의 상품 카드를 그리지 않는다(크기 0·글자 없음 → 0건,
        // 2026-09-24 실측 5/5회). 데스크톱 UA 로만 고른다.
        let user_agent = match engine {
            Engine::Moli => useragent::fake_desktop_random(),
            Engine::Chrome => useragent::fake_random(),
        };
        #[cfg(windows)]
        bind_children_to_process_lifetime();
        let (process, port) = match engine {
            Engine::Moli => {
                let (process, port) = MoliProcess::spawn(&find_moli()?, user_agent)?;
                (BrowserProcess::Moli { _process: process }, port)
            }
            Engine::Chrome => launch_chrome(config, user_agent)?,
        };
        let mut cdp = Cdp::connect(&page_websocket_url(port)?)?;
        cdp.call("Page.enable", json!({}), COMMAND_TIMEOUT)?;
        cdp.call("Page.addScriptToEvaluateOnNewDocument", json!({ "source": config.init_script }), COMMAND_TIMEOUT)?;
        if engine == Engine::Moli {
            // moli 에는 --lang 이 없다 — Chrome --lang 이 보내는 Accept-Language·navigator.language 를 맞춘다.
            cdp.call(
                "Emulation.setUserAgentOverride",
                json!({ "userAgent": user_agent, "acceptLanguage": config.accept_language }),
                COMMAND_TIMEOUT,
            )?;
        }
        eprintln!("   [브라우저] {} 시작 {:.1}초 · UA {user_agent}", engine.label(), started.elapsed().as_secs_f64());
        Ok(Browser { cdp, _process: process })
    }

    /// `driver.get(url)` — 이동 후 load 이벤트까지.
    pub fn navigate(&mut self, url: &str) -> Result<(), String> {
        let started = Instant::now();
        let result = self.cdp.call("Page.navigate", json!({ "url": url }), PAGE_LOAD_TIMEOUT)?;
        if let Some(error) = result.get("errorText").and_then(Value::as_str).filter(|text| !text.is_empty()) {
            return Err(format!("unknown error: {error}"));
        }
        // 새 문서의 load 는 Page.navigate 응답 뒤에 온다. 그 전에 읽힌 이전 문서의 load 는 버린다.
        self.cdp.load_events = 0;
        self.cdp.wait_load(PAGE_LOAD_TIMEOUT.saturating_sub(started.elapsed()))?;
        eprintln!("   [브라우저] 로드 {:.1}초", started.elapsed().as_secs_f64());
        Ok(())
    }

    /// `driver.execute_script` / 값 반환형 평가.
    pub fn evaluate(&mut self, expression: &str) -> Result<Value, String> {
        let result = self.cdp.call(
            "Runtime.evaluate",
            json!({ "expression": expression, "returnByValue": true }),
            COMMAND_TIMEOUT,
        )?;
        if let Some(details) = result.get("exceptionDetails") {
            return Err(format!("javascript error: {}", exception_text(details)));
        }
        // 결과 객체에 value 가 없으면 JS 값이 undefined 다.
        Ok(result.get("result").and_then(|value| value.get("value")).cloned().unwrap_or(Value::Null))
    }

    pub fn evaluate_string(&mut self, expression: &str) -> Result<String, String> {
        match self.evaluate(expression)? {
            Value::String(text) => Ok(text),
            other => Err(format!("문자열이 아닌 평가 결과: {other}")),
        }
    }

    /// 추출 스크립트(`DOM_HELPERS` + 본문, JSON.stringify 결과)를 역직렬화한다.
    pub fn extract<T: serde::de::DeserializeOwned>(&mut self, body: &str) -> Result<T, String> {
        let raw = self.evaluate_string(&format!("(() => {{\n{DOM_HELPERS}\n{body}\n}})()"))?;
        serde_json::from_str(&raw).map_err(|error| format!("추출 결과 해석 실패: {error}"))
    }

    /// chromedriver `driver.title` — 제목이 비면 URL.
    pub fn title(&mut self) -> Result<String, String> {
        self.evaluate_string("document.title ? document.title : document.URL")
    }

    /// `driver.current_url`
    pub fn current_url(&mut self) -> Result<String, String> {
        self.evaluate_string("document.URL")
    }

    /// `needle in driver.page_source` (chromedriver 는 XMLSerializer 로 직렬화한다).
    pub fn page_source_contains(&mut self, needle: &str) -> Result<bool, String> {
        let expression = format!(
            "new XMLSerializer().serializeToString(document).includes({})",
            serde_json::to_string(needle).map_err(|error| error.to_string())?
        );
        match self.evaluate(&expression)? {
            Value::Bool(found) => Ok(found),
            other => Err(format!("불리언이 아닌 평가 결과: {other}")),
        }
    }

    /// `driver.page_source[:count]` (코드 포인트 단위).
    pub fn page_source_prefix(&mut self, count: usize) -> Result<String, String> {
        self.evaluate_string(&format!(
            "Array.from(new XMLSerializer().serializeToString(document).slice(0, {})).slice(0, {count}).join(\"\")",
            count * 2
        ))
    }

    /// `implicitly_wait(timeout)` 뒤의 `find_elements(css)` — 하나라도 나올 때까지 기다린 개수.
    pub fn wait_for_count(&mut self, css: &str, timeout: Duration) -> Result<u64, String> {
        let expression = format!(
            "document.querySelectorAll({}).length",
            serde_json::to_string(css).map_err(|error| error.to_string())?
        );
        let deadline = Instant::now() + timeout;
        loop {
            let count = match self.evaluate(&expression)? {
                Value::Number(count) => count.as_u64().ok_or_else(|| format!("요소 개수 해석 실패: {count}"))?,
                other => return Err(format!("요소 개수 해석 실패: {other}")),
            };
            if count > 0 || Instant::now() >= deadline {
                return Ok(count);
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
}
