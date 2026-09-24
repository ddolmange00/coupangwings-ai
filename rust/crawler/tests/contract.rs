//! (b) stdout 계약 — lib/crawlerBridge.ts `validateCrawlerPayload` 와 lib/multiSource.ts
//! `SourceItem`·`SourceAttempt` 가 요구하는 필드·타입을 실제 실행 파일 출력과 조립 결과로 확인한다.

use std::process::Command;
use std::sync::LazyLock;

use kaibra_crawler::browser::Engine;
use kaibra_crawler::cli::CliArgs;
use kaibra_crawler::normalize::normalize;
use kaibra_crawler::runner::{
    self, Attempt, EMPTY_REASON, EXTENDED_PLATFORM, RunSettings, SourceResult, UNSUPPORTED_REASON, attempt_from, build_payload,
};
use regex::Regex;
use serde_json::{Map, Value};

mod common;
use common::{expected, rows_of};

/// lib/multiSource.ts SOURCE_PLATFORMS
const SOURCE_PLATFORMS: [&str; 6] = ["naver", "coupang", "domeggook", "1688", "temu", "aliexpress"];
/// lib/multiSource.ts SourceItem 의 필수 필드 (선택 필드 priceKrw 등은 앱이 붙인다).
const ITEM_FIELDS: [&str; 19] = [
    "id", "platform", "title", "priceMin", "priceMax", "currency", "shippingPrice", "minOrderQty", "seller", "rating",
    "reviewCount", "salesText", "url", "image", "category", "brand", "maker", "discountText", "collectedAt",
];
static ISO_UTC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?\+00:00$").unwrap());

/// validateCrawlerPayload 를 옮긴 검사 — 거르지 않고 통과한 item 수를 돌려준다.
fn validate(payload: &Value) -> usize {
    let raw = payload.as_object().expect("수집기 응답이 객체가 아닙니다");
    assert!(raw["ok"].is_boolean());
    assert!(raw["keyword"].is_string());
    assert!(raw["overseasKeyword"].is_string());
    assert!(raw["analytics"].is_object());
    assert!(ISO_UTC.is_match(raw["collectedAt"].as_str().expect("collectedAt")));
    let items = raw["items"].as_array().expect("items 배열");
    let attempts = raw["attempts"].as_array().expect("attempts 배열");
    for attempt in attempts {
        let attempt = attempt.as_object().expect("attempt 객체");
        let keys: Vec<&str> = attempt.keys().map(String::as_str).collect();
        assert_eq!(keys, ["platform", "ok", "itemCount", "reason", "elapsedMs"]);
        assert!(attempt["platform"].is_string() && attempt["ok"].is_boolean() && attempt["reason"].is_string());
        assert!(attempt["itemCount"].is_u64() && attempt["elapsedMs"].is_i64());
    }
    let accepted = items
        .iter()
        .filter(|item| {
            let row = item.as_object().expect("item 객체");
            let keys: Vec<&str> = row.keys().map(String::as_str).collect();
            assert_eq!(keys, ITEM_FIELDS);
            assert!(ISO_UTC.is_match(row["collectedAt"].as_str().unwrap()));
            SOURCE_PLATFORMS.contains(&row["platform"].as_str().unwrap_or_default())
                && row["title"].is_string()
                && row["priceMin"].as_f64().is_some_and(|price| price.is_finite() && price > 0.0)
                && row["currency"].is_string()
        })
        .count();
    // ok 는 상품 소스 시도로만 — naver_extended 성공만으로 true 가 되지 않는다.
    assert_eq!(
        raw["ok"].as_bool(),
        Some(attempts.iter().any(|attempt| {
            attempt["ok"].as_bool() == Some(true) && attempt["platform"].as_str() != Some(EXTENDED_PLATFORM)
        }))
    );
    accepted
}

#[test]
fn executable_writes_one_json_document_and_exit_zero() {
    let output = Command::new(env!("CARGO_BIN_EXE_kaibra-crawler"))
        .args(["--keyword", "  수납   함 ", "--sources", "foo, ,NAVERX"])
        .output()
        .expect("실행");
    assert_eq!(output.status.code(), Some(0));
    let stdout = String::from_utf8(output.stdout).expect("UTF-8 stdout");
    assert!(stdout.ends_with('\n'));
    assert_eq!(stdout.trim_end().lines().count(), 1, "stdout 은 JSON 한 덩어리");
    let payload: Value = serde_json::from_str(&stdout).expect("JSON");
    assert_eq!(validate(&payload), 0);
    assert_eq!(payload["ok"], Value::Bool(false));
    assert_eq!(payload["keyword"], "수납 함");
    assert_eq!(payload["overseasKeyword"], "수납 함");
    assert_eq!(payload["analytics"], Value::Object(Map::new()));
    let attempts = payload["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 2);
    for (attempt, platform) in attempts.iter().zip(["foo", "naverx"]) {
        assert_eq!(attempt["platform"], platform);
        assert_eq!(attempt["reason"], UNSUPPORTED_REASON);
        assert_eq!(attempt["elapsedMs"], 0);
    }
}

#[test]
fn executable_argument_error_exits_two_with_usage_on_stderr() {
    let output = Command::new(env!("CARGO_BIN_EXE_kaibra-crawler")).args(["--sources", "naver"]).output().expect("실행");
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(stderr.starts_with("usage: kaibra-crawler.exe [-h] --keyword KEYWORD"));
    assert!(stderr.ends_with("kaibra-crawler.exe: error: the following arguments are required: --keyword\n"));
}

#[test]
fn executable_rejects_bad_engine_env_unless_cli_engine_given() {
    let run = |extra: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_kaibra-crawler"))
            .args(["--keyword", "a", "--sources", "foo"])
            .args(extra)
            .env("KAIBRA_BROWSER_ENGINE", "firefox")
            .output()
            .expect("실행")
    };
    let rejected = run(&[]);
    assert_eq!(rejected.status.code(), Some(2));
    assert!(rejected.stdout.is_empty());
    assert_eq!(
        String::from_utf8(rejected.stderr).unwrap(),
        "kaibra-crawler.exe: error: KAIBRA_BROWSER_ENGINE: invalid choice: 'firefox' (choose from moli, chrome)\n"
    );
    // CLI --engine 이 환경변수보다 우선한다.
    assert_eq!(run(&["--engine", "chrome"]).status.code(), Some(0));
}

fn settings() -> RunSettings {
    RunSettings::from_args(&CliArgs {
        keyword: "수납함".into(),
        overseas_keyword: "storage box".into(),
        sources: "naver,1688,aliexpress,temu".into(),
        max_pages: 1,
        max_items: 5,
        extended: false,
        engine: None,
    }, Engine::Moli)
}

#[test]
fn payload_built_from_fixture_items_satisfies_bridge_contract() {
    let settings = settings();
    let naver_items = {
        let mut items = normalize("naver", &rows_of(&expected("naver_integrated.json")));
        items.truncate(settings.max_items);
        items
    };
    let ali_items = normalize("aliexpress", &rows_of(&expected("aliexpress_gallery.json")));
    let long_error = "가".repeat(700);
    let fallback_warning = "통합검색 가격 카드 폴백 표본 — 쇼핑 검색 API 실패: 페이지 1: 418".to_string();
    let result = |items: Vec<_>, warning: Option<String>| Ok(SourceResult { items, warning });
    let attempts = vec![
        attempt_from("naver", &result(naver_items.clone(), Some(fallback_warning.clone())), 812),
        attempt_from("1688", &result(Vec::new(), None), 2166),
        attempt_from("aliexpress", &result(ali_items.clone(), None), 23000),
        attempt_from("temu", &Err(long_error), 47000),
        attempt_from("coupang", &result(Vec::new(), Some("페이지 2: timed out".into())), 900),
    ];
    // 결과가 있어도 중간 실패·폴백 사유는 reason 으로 드러난다.
    assert_eq!((attempts[0].ok, attempts[0].reason.as_str()), (true, fallback_warning.as_str()));
    assert_eq!(
        attempts[1],
        Attempt { platform: "1688".into(), ok: false, item_count: 0, reason: EMPTY_REASON.into(), elapsed_ms: 2166 }
    );
    assert_eq!(attempts[3].reason.chars().count(), 500);
    assert_eq!(attempts[4].reason, format!("{EMPTY_REASON} — 페이지 2: timed out"));
    let items: Vec<_> = naver_items.into_iter().chain(ali_items).collect();
    let item_count = items.len();
    let payload = serde_json::to_value(build_payload(&settings, items, attempts, Map::new())).unwrap();
    assert_eq!(validate(&payload), item_count, "모든 item 이 validateCrawlerPayload 를 통과");
    assert_eq!(item_count, 5 + 3);
    let keys: Vec<&str> = payload.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys, ["ok", "keyword", "overseasKeyword", "items", "attempts", "analytics", "collectedAt"]);
    assert_eq!(payload["ok"], Value::Bool(true));
}

#[test]
fn extended_success_alone_does_not_make_payload_ok() {
    let attempts = vec![
        attempt_from("naver", &Err("쇼핑 검색 API 실패: 418; 통합검색 폴백 실패: timed out".into()), 900),
        Attempt { platform: EXTENDED_PLATFORM.into(), ok: true, item_count: 3, reason: String::new(), elapsed_ms: 800 },
    ];
    let payload = serde_json::to_value(build_payload(&settings(), Vec::new(), attempts, Map::new())).unwrap();
    assert_eq!(payload["ok"], Value::Bool(false));
    assert_eq!(validate(&payload), 0);
}

#[test]
fn run_settings_normalize_like_runner_py() {
    let base = CliArgs {
        keyword: format!(" {} ", "가 ".repeat(80)),
        overseas_keyword: "   ".into(),
        sources: " Naver , ,COUPANG,,1688 ".into(),
        max_pages: 0,
        max_items: 500,
        extended: true,
        engine: Some(Engine::Chrome),
    };
    let settings = RunSettings::from_args(&base, Engine::Chrome);
    assert_eq!(settings.keyword.chars().count(), 100);
    assert!(settings.keyword.starts_with("가 가"));
    assert_eq!(settings.overseas_keyword, settings.keyword);
    assert_eq!(settings.requested, ["naver", "coupang", "1688"]);
    assert_eq!((settings.max_pages, settings.max_items, settings.extended), (1, 80, true));
    assert_eq!(settings.engine, Engine::Chrome);
    let clamped = RunSettings::from_args(&CliArgs { max_pages: 5, max_items: -3, ..base }, Engine::Moli);
    assert_eq!((clamped.max_pages, clamped.max_items), (2, 1));
    assert_eq!(runner::SOURCE_NAMES, ["naver", "coupang", "1688", "temu", "aliexpress"]);
}
