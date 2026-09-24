//! (a) 브라우저 소스(쿠팡·알리·테무) — 저장한 HTML 픽스처를 브라우저로 열어 추출한 결과를,
//! 같은 픽스처를 Python Selenium 경로(coupang.py/aliexpress.py/temu.py + chromedriver)로 돌린
//! 기대값과 비교한다. 픽스처의 이미지는 data: URI 라 외부 요청이 없다.
//! 두 엔진 모두 확인한다: Chrome 은 Selenium 과 같이 file:// 로, moli 는 file:// 이동을 거부하므로
//! 같은 파일을 루프백 HTTP 로 연다. Chrome 설치와 moli 설치(PATH·%LOCALAPPDATA%)가 전제다.

use std::time::Duration;

use kaibra_crawler::browser::{Browser, BrowserConfig, Engine, ProcessRecord, chrome_args, find_chrome, select_descendants};
use kaibra_crawler::{aliexpress, coupang, temu};
use serde_json::{Value, json};

mod common;
use common::{assert_matches_oracle, fixture_path, serve_fixtures};

/// 엔진에 맞는 방식으로 픽스처를 연다 (Chrome = file://, moli = 루프백 HTTP).
fn open(engine: Engine, config: &BrowserConfig, name: &str) -> Browser {
    let mut browser = Browser::launch(engine, config).unwrap_or_else(|error| panic!("{} 실행: {error}", engine.label()));
    let url = match engine {
        Engine::Chrome => format!("file:///{}", fixture_path(name).replace('\\', "/")),
        Engine::Moli => format!("{}/{name}", serve_fixtures()),
    };
    browser.navigate(&url).expect("픽스처 열기");
    browser
}

fn check_coupang(engine: Engine) {
    let mut browser = open(engine, &coupang::CONFIG, "coupang_search.html");
    // coupang.py 의 덮어쓰기 스크립트가 새 문서마다 적용됐는지.
    assert_eq!(
        browser.evaluate("JSON.stringify([String(navigator.webdriver), navigator.plugins.length, navigator.languages])").unwrap(),
        json!("[\"undefined\",5,[\"ko-KR\",\"ko\"]]")
    );
    let title = browser.title().unwrap();
    assert_eq!(title, "수납함 - 쿠팡! (픽스처: coupang.py 선택자 구조)");
    assert!(!coupang::is_blocked(&title, browser.page_source_contains("Access Denied").unwrap()));
    assert_eq!(browser.wait_for_count(coupang::CARD_SELECTOR, Duration::from_secs(1)).unwrap(), 5);
    let cards = coupang::extract_cards(&mut browser).unwrap();
    assert_eq!(cards.len(), 5);
    // 숨김 요소의 .text 는 Selenium 처럼 빈 문자열.
    assert_eq!(cards[4].discount.as_deref(), Some(""));
    assert_matches_oracle("coupang", &coupang::rows_from_cards(&cards), "coupang_search.json");
}

fn check_aliexpress_gallery(engine: Engine) {
    let mut browser = open(engine, &aliexpress::CONFIG, "aliexpress_gallery.html");
    assert_eq!(browser.evaluate("String(navigator.webdriver)").unwrap(), json!("undefined"));
    let title = browser.title().unwrap();
    let url = browser.current_url().unwrap();
    let scheme = match engine {
        Engine::Chrome => "file:///",
        Engine::Moli => "http://127.0.0.1:",
    };
    assert!(url.starts_with(scheme), "{url}");
    assert!(!aliexpress::is_captcha(&title, &url));
    let cards = aliexpress::extract_cards(&mut browser).unwrap();
    assert_eq!(cards.len(), 5);
    assert_matches_oracle("aliexpress", &aliexpress::rows_from_cards(&cards), "aliexpress_gallery.json");
}

/// 데스크톱 `us--price` 칸: 할인율·정가가 같은 칸에 있어도 판매가(price-sale)만 읽는다.
fn check_aliexpress_desktop_price(engine: Engine) {
    let mut browser = open(engine, &aliexpress::CONFIG, "aliexpress_desktop_us.html");
    let cards = aliexpress::extract_cards(&mut browser).unwrap();
    let rows = aliexpress::rows_from_cards(&cards);
    let prices: Vec<(Value, Value, Value)> =
        rows.iter().map(|row| (row["가격"].clone(), row["가격_최대"].clone(), row["통화"].clone())).collect();
    assert_eq!(
        prices,
        [(json!(4500.0), Value::Null, json!("KRW")), (json!(3530.0), Value::Null, json!("KRW"))],
        "{} 엔진",
        engine.label()
    );
}

#[test]
fn aliexpress_desktop_price_reads_sale_price_only() {
    check_aliexpress_desktop_price(Engine::Chrome);
}

#[test]
fn moli_aliexpress_desktop_price_reads_sale_price_only() {
    check_aliexpress_desktop_price(Engine::Moli);
}

fn check_aliexpress_item_links(engine: Engine) {
    let mut browser = open(engine, &aliexpress::CONFIG, "aliexpress_item_links.html");
    let cards = aliexpress::extract_cards(&mut browser).unwrap();
    assert_eq!(cards.len(), 3);
    assert_matches_oracle("aliexpress", &aliexpress::rows_from_cards(&cards), "aliexpress_item_links.json");
}

fn check_temu(engine: Engine) {
    let mut browser = open(engine, &temu::CONFIG, "temu_search.html");
    assert_eq!(
        browser.evaluate("JSON.stringify([String(navigator.webdriver), navigator.languages, navigator.platform, typeof window.chrome.runtime])").unwrap(),
        json!("[\"undefined\",[\"en-US\",\"en\"],\"Win32\",\"object\"]")
    );
    let title = browser.title().unwrap();
    let url = browser.current_url().unwrap();
    let head = browser.page_source_prefix(5000).unwrap();
    assert!(head.starts_with("<!DOCTYPE html><html xmlns=\"http://www.w3.org/1999/xhtml\""));
    assert_eq!(temu::gate_reason(&title, &url, &head), None);
    browser.evaluate("window.scrollBy(0, document.body.scrollHeight);").unwrap();
    let cards = temu::extract_cards(&mut browser).unwrap();
    assert_eq!(cards.len(), 5);
    assert_matches_oracle("temu", &temu::rows_from_cards(&cards), "temu_search.json");
}

fn check_navigation_error(engine: Engine) {
    let mut browser = Browser::launch(engine, &aliexpress::CONFIG).unwrap_or_else(|error| panic!("{} 실행: {error}", engine.label()));
    let error = browser.navigate("http://127.0.0.1:9/unreachable").expect_err("연결 거부");
    assert!(error.starts_with("unknown error: net::ERR_"), "{error}");
    assert!(matches!(browser.evaluate("undefined_name_x"), Err(message) if message.starts_with("javascript error:")));
    assert_eq!(browser.evaluate("undefined").unwrap(), Value::Null);
}

#[test]
fn coupang_fixture_matches_selenium() {
    check_coupang(Engine::Chrome);
}

#[test]
fn aliexpress_gallery_fixture_matches_selenium() {
    check_aliexpress_gallery(Engine::Chrome);
}

#[test]
fn aliexpress_item_link_fallback_matches_selenium() {
    check_aliexpress_item_links(Engine::Chrome);
}

#[test]
fn temu_fixture_matches_selenium() {
    check_temu(Engine::Chrome);
}

#[test]
fn navigation_error_is_reported() {
    check_navigation_error(Engine::Chrome);
}

#[test]
fn moli_coupang_fixture_matches_selenium() {
    check_coupang(Engine::Moli);
}

#[test]
fn moli_aliexpress_gallery_fixture_matches_selenium() {
    check_aliexpress_gallery(Engine::Moli);
}

#[test]
fn moli_aliexpress_item_link_fallback_matches_selenium() {
    check_aliexpress_item_links(Engine::Moli);
}

#[test]
fn moli_temu_fixture_matches_selenium() {
    check_temu(Engine::Moli);
}

#[test]
fn moli_navigation_error_is_reported() {
    check_navigation_error(Engine::Moli);
}

#[test]
fn moli_sends_chrome_lang_accept_language() {
    // moli 에는 --lang 이 없어 CDP acceptLanguage 로 맞춘다 — 없으면 en-US 가 나온다 (쿠팡 설정).
    let mut browser = open(Engine::Moli, &coupang::CONFIG, "coupang_search.html");
    assert_eq!(browser.evaluate("navigator.language").unwrap(), json!("ko-KR"));
}

#[test]
fn chrome_arguments_follow_python_options_and_chromedriver_defaults() {
    assert!(find_chrome().expect("Chrome").is_file());
    let args: Vec<String> = chrome_args("UA/1.0", "ko_KR", std::path::Path::new("C:/tmp/profile"))
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    for required in [
        "--user-agent=UA/1.0",
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--lang=ko_KR",
        "--window-size=1920,1080",
        "--headless=new",
        "--remote-debugging-port=0",
        "--user-data-dir=C:/tmp/profile",
    ] {
        assert!(args.iter().any(|arg| arg == required), "{required} 누락");
    }
    // Python 이 excludeSwitches 로 뺀 스위치는 넣지 않는다.
    assert!(!args.iter().any(|arg| arg.contains("enable-automation")));
    assert_eq!(args.last().map(String::as_str), Some("data:,"));
}

fn record(pid: u32, parent_pid: u32, exe: &str, created: u64) -> ProcessRecord {
    ProcessRecord { pid, parent_pid, exe: exe.into(), created }
}

#[test]
fn process_tree_selection_rejects_pid_reuse() {
    // 우리 Chrome(root pid 100)은 시각 1000 에 생성. PID 100 은 전에 다른 프로세스가 쓰던 번호다.
    let records = [
        // 옛 PID 100 이 띄웠던 사용자 Chrome — 부모 PID 는 맞지만 root 보다 먼저 생성 → 제외.
        record(200, 100, "chrome.exe", 500),
        // 그 사용자 Chrome 의 자식 — 부모가 채택되지 않았으므로 제외.
        record(201, 200, "chrome.exe", 1500),
        // 우리 Chrome 의 자식·손자 — 채택 (대소문자 무시).
        record(300, 100, "chrome.exe", 1200),
        record(301, 300, "CHROME.EXE", 1300),
        // 부모(300)보다 먼저 생성된 손자 행 — 제외.
        record(302, 300, "chrome.exe", 1100),
        // chrome.exe 가 아닌 자식 — 제외.
        record(400, 100, "notepad.exe", 1200),
        // root 와 같은 시각에 생성된 자식은 채택 (시각 해상도가 같을 수 있다).
        record(500, 100, "chrome.exe", 1000),
    ];
    assert_eq!(select_descendants(100, 1000, &records), [300, 500, 301]);
    // 검증 전 후보 고르기(생성 시각 0)는 부모 PID 사슬만 따른다 — 이 후보들도 핸들을 연 뒤 다시 거른다.
    let unverified: Vec<ProcessRecord> = records.iter().map(|row| ProcessRecord { created: 0, ..row.clone() }).collect();
    assert_eq!(select_descendants(100, 0, &unverified), [200, 300, 500, 201, 301, 302]);
}

#[test]
fn gate_detection_follows_python_markers() {
    assert!(coupang::is_blocked("Access Denied", false));
    assert!(coupang::is_blocked("쿠팡", true));
    assert!(!coupang::is_blocked("쿠팡!", false));
    assert!(aliexpress::is_captcha("Verify", "https://www.aliexpress.com/punish?x5secdata=1"));
    assert!(aliexpress::is_captcha("CAPTCHA interception", "https://www.aliexpress.com/w"));
    assert!(!aliexpress::is_captcha("storage box - AliExpress", "https://ko.aliexpress.com/w/wholesale-storage-box.html"));
    assert_eq!(temu::gate_reason("Temu", "https://www.temu.com/login.html?from=search", ""), Some(temu::LOGIN_MESSAGE));
    assert_eq!(temu::gate_reason("Temu", "https://www.temu.com/search_result.html", "<div>Verify you are human</div>"), Some(temu::CAPTCHA_MESSAGE));
    assert_eq!(temu::gate_reason("Temu", "https://www.temu.com/search_result.html", "<div>ok</div>"), None);
}
