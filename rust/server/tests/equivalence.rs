//! TS 동등성 — TS 함수(정본)를 같은 픽스처 DB 에 돌린 기대값(fixtures/expected.json)과 Rust 결과를 대조한다.
//!
//! 픽스처: fixtures/sourcing.sql = TS 스키마(lib/sourcingCollector.ts ensureSourcingDb)로 만든 임시 DB 를 옮긴 것(그 뒤 손으로 맞춘 곳은 파일 머리말),
//!         fixtures/expected.json = 그 DB 에 recommendKeywords·categoryKeywords·keywordScores·starredPortfolio·portfolioVerdict·
//!         recentWorkers·normalizeWorkerName·workerNameFromCookie(Next RequestCookies)·Next ResponseCookies·gradeByPercentile·
//!         gradeByReference·readSettings·resolveFocusMarkets·CURATED_MARKETS·setWatchStatus 를 돌린 결과.
//! 생성기는 세션 scratchpad 의 gen_fixture.mjs(저장소 밖) — TS 를 바꾸면 다시 뽑아 이 테스트로 대조한다.

use std::path::{Path, PathBuf};

use ddolx_server::keywords::{self, Grader, RecommendFilters};
use ddolx_server::{api, curated, session, sourcing, unicode_other, worker};
use axum::http::{HeaderMap, HeaderValue, header::COOKIE};
use rusqlite::Connection;
use serde_json::Value;

const S2: &str = "2026-09-23";

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn expected() -> Value {
    let raw = std::fs::read_to_string(manifest().join("tests/fixtures/expected.json")).expect("expected.json");
    serde_json::from_str(&raw).expect("expected json")
}

/// 픽스처 DB 를 `dir/sourcing.db` 로 만든다(WAL).
fn fixture_db(dir: &Path) -> PathBuf {
    let file = dir.join("sourcing.db");
    let conn = Connection::open(&file).expect("open");
    let mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0)).expect("wal");
    assert_eq!(mode, "wal");
    let sql = std::fs::read_to_string(manifest().join("tests/fixtures/sourcing.sql")).expect("sql");
    conn.execute_batch(&sql).expect("fixture");
    file
}

/// JSON 값 비교 — 숫자는 값으로(Rust 1.0 과 TS 1 을 같게) 본다.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

fn assert_same(what: &str, rust: &Value, ts: &Value) {
    assert!(same(rust, ts), "{what} 불일치\n rust = {rust}\n ts   = {ts}");
}

fn json<T: serde::Serialize>(v: &T) -> Value {
    serde_json::to_value(v).expect("to_value")
}

#[test]
fn policy_constants_match_ts() {
    let e = expected();
    let p = &e["policy"];
    assert_eq!(p["intakeMinMonthlyQc"], keywords::INTAKE_MIN_MONTHLY_QC);
    assert_eq!(p["maxMonthlyQc"], keywords::MAX_MONTHLY_QC);
    assert_eq!(p["maxPerMidCategory"], keywords::MAX_PER_MID_CATEGORY);
    assert_eq!(p["reportScopeLabel"], keywords::report_scope_label());
    let (a, b, c) = *keywords::REFERENCE_CUTOFFS;
    assert_eq!(p["referenceCutoffs"], serde_json::json!({ "a": a, "b": b, "c": c }));
    let (a, b, c) = *keywords::DEFAULT_CUTOFFS;
    assert_same("defaultCutoffs", &serde_json::json!({ "a": a, "b": b, "c": c }), &p["defaultCutoffs"]);
    assert_eq!(p["summaryNotReady"], api::SUMMARY_NOT_READY);
    assert_eq!(p["workerCookie"], worker::WORKER_COOKIE);
    assert_eq!(p["workerCookieMaxAge"], worker::WORKER_COOKIE_MAX_AGE);
}

#[test]
fn worker_name_rule_matches_ts() {
    let e = expected();
    for case in e["names"].as_array().expect("names") {
        let input = case["input"].as_str().expect("input");
        let rust = match worker::normalize_worker_name(input) {
            Ok(name) => serde_json::json!({ "ok": true, "name": name }),
            Err(reason) => serde_json::json!({ "ok": false, "reason": reason }),
        };
        assert_same(&format!("normalizeWorkerName({input:?})"), &rust, &case["output"]);
    }
    for case in e["nameNonString"].as_array().expect("nonString") {
        assert_eq!(case["reason"], worker::NAME_NOT_TEXT);
    }
}

#[test]
fn worker_cookie_matches_next() {
    let e = expected();
    for case in e["cookies"].as_array().expect("cookies") {
        let header = case["header"].as_str().expect("header");
        let mut h = HeaderMap::new();
        h.insert(COOKIE, HeaderValue::from_str(header).expect("header value"));
        assert_eq!(
            json(&worker::cookie_value(&h, worker::WORKER_COOKIE)),
            case["raw"],
            "쿠키 읽기 {header:?}"
        );
        assert_eq!(json(&worker::worker_name(&h)), case["name"], "이름 {header:?}");
    }
    for case in e["setCookie"].as_array().expect("setCookie") {
        let at: jiff::Timestamp = case["at"].as_str().expect("at").parse().expect("ts");
        let cookie = worker::worker_set_cookie(case["name"].as_str().expect("name"), at).expect("cookie");
        assert_eq!(cookie.to_str().expect("ascii"), case["header"].as_str().expect("header"));
    }
}

#[test]
fn unicode_other_matches_node() {
    let e = expected();
    let ranges: Vec<(u32, u32)> = e["unicodeOther"]["ranges"]
        .as_array()
        .expect("ranges")
        .iter()
        .map(|r| (r[0].as_u64().expect("lo") as u32, r[1].as_u64().expect("hi") as u32))
        .collect();
    assert_eq!(ranges.as_slice(), unicode_other::OTHER_RANGES, "표가 Node 와 다르다 — 재생성 필요");
    let mut next = 0usize;
    for cp in 0u32..=0x10FFFF {
        while next < ranges.len() && ranges[next].1 < cp {
            next += 1;
        }
        let want = next < ranges.len() && ranges[next].0 <= cp;
        if let Some(c) = char::from_u32(cp) {
            assert_eq!(unicode_other::is_other(c), want, "U+{cp:04X}");
        }
    }
}

#[test]
fn recent_workers_match_ts() {
    let e = expected();
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    let rows = session::recent_rows(&conn, 5).expect("recent");
    assert_same("recentWorkers", &json(&rows), &e["recent"]["rows"]);
}

fn filters_of(v: &Value) -> RecommendFilters {
    let num = |k: &str| v.get(k).and_then(Value::as_f64);
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    RecommendFilters {
        min_monthly_qc: num("minMonthlyQc"),
        max_monthly_qc: num("maxMonthlyQc"),
        min_supply_count: num("minSupplyCount"),
        min_coverage: num("minCoverage"),
        top_category: text("topCategory"),
        mid_category: text("midCategory"),
        verdict: text("verdict"),
        keyword_like: text("keywordLike"),
    }
}

#[test]
fn recommend_matches_ts() {
    let e = expected();
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    for case in e["recommend"].as_array().expect("recommend") {
        let snapshot = case["snapshotDate"].as_str().unwrap_or(S2);
        let limit = case["limit"].as_i64().expect("limit");
        let got = keywords::recommend(&conn, limit, Some(snapshot), &filters_of(&case["filters"])).expect("recommend");
        assert_same(&format!("recommendKeywords {case}"), &json(&got), &case["result"]);
    }
    let bare = Connection::open_in_memory().expect("mem");
    bare.execute_batch("CREATE TABLE keyword_daily(snapshot_date TEXT, keyword TEXT)").expect("ddl");
    let got = keywords::recommend(&bare, 12, None, &RecommendFilters::default()).expect("bare");
    assert_same("recommendKeywords(표 없음)", &json(&got), &e["recommendNoTables"]);
}

#[test]
fn category_keywords_match_ts() {
    let e = expected();
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    for case in e["category"].as_array().expect("category") {
        let cat1 = case["cat1"].as_str().expect("cat1");
        let cat2 = case["cat2"].as_str();
        let snap = case["snapshotDate"].as_str().expect("snap");
        let rows = keywords::category_keywords(&conn, snap, cat1, cat2, case["limit"].as_i64()).expect("rows");
        assert_same(&format!("categoryKeywords({cat1}, {cat2:?})"), &json(&rows), &case["rows"]);
        let mids = keywords::category_mids(&conn, snap, cat1).expect("mids");
        assert_same(&format!("cat2s({cat1})"), &json(&mids), &case["cat2s"]);
    }
}

#[test]
fn keyword_scores_match_ts() {
    let e = expected();
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    let mut stmt = conn.prepare("SELECT DISTINCT keyword FROM keyword_daily").expect("stmt");
    let mut all: Vec<String> = stmt
        .query_map([], |r| r.get(0))
        .expect("q")
        .collect::<Result<_, _>>()
        .expect("rows");
    all.push("없는키워드".into());
    let got = keywords::keyword_scores(&conn, &all).expect("scores");
    assert_same("keywordScores", &json(&got), &e["keywordScores"]);
}

#[test]
fn portfolio_matches_ts() {
    let e = expected();
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    let got = keywords::portfolio_verdict(keywords::starred_portfolio(&conn).expect("portfolio"));
    assert_same("portfolioVerdict(starredPortfolio)", &json(&got), &e["portfolio"]);
    for case in e["portfolioVectors"].as_array().expect("vectors") {
        let topics: Vec<keywords::PortfolioTopic> = case["topics"]
            .as_array()
            .expect("topics")
            .iter()
            .map(|t| keywords::PortfolioTopic {
                topic: t["topic"].as_str().expect("topic").to_string(),
                n: t["n"].as_i64().expect("n"),
            })
            .collect();
        assert_same(&format!("portfolioVerdict {}", case["topics"]), &json(&keywords::portfolio_verdict(topics)), &case["verdict"]);
    }
}

#[test]
fn grades_match_ts() {
    let e = expected();
    let g = &e["grades"];
    let pool: Vec<i64> = g["pool"].as_array().expect("pool").iter().map(|v| v.as_i64().expect("n")).collect();
    let grader = Grader::from_scores(pool.clone());
    assert_eq!(grader.basis(), "percentile");
    for score in 0..=100i64 {
        assert_eq!(grader.grade(score), g["percentile"][score as usize], "percentile {score}");
        assert_eq!(keywords::grade_by_reference(score), g["reference"][score as usize], "reference {score}");
        assert!(g["small"][score as usize].is_null());
    }
    // 표본 20 미만 → gradeByPercentile 은 null, 행 등급은 참조 컷오프로(applyGrades 규칙)
    let small = Grader::from_scores(pool[..19].to_vec());
    assert_eq!(small.cuts, None);
    assert_eq!(small.basis(), "reference");
    // 서버가 DB 에서 읽는 모집단이 TS 가 본 풀과 같다
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    assert_eq!(keywords::grader(&conn, S2).expect("grader"), grader);
}

#[test]
fn curated_markets_and_focus_match_ts() {
    let e = expected();
    let file = manifest().join("../../defaults/curated_markets.json");
    let markets = curated::load_markets(&file).expect("markets");
    assert_same("CURATED_MARKETS", &json(&markets), &e["curatedMarkets"]);
    let dir = tempfile::tempdir().expect("tmp");
    let settings = dir.path().join("settings.json");
    for case in e["settings"].as_array().expect("settings") {
        let _ = std::fs::remove_file(&settings);
        if let Some(content) = case["content"].as_str() {
            std::fs::write(&settings, content).expect("write");
        }
        let focus = curated::read_focus(&settings, &markets);
        let name = case["name"].as_str().expect("name");
        assert_same(&format!("sourcingFocus({name})"), &json(&focus.labels), &case["focus"]);
        let (wanted, unknown) = curated::resolve_focus(&focus.labels, &markets);
        let enabled: Vec<&str> = markets.iter().filter(|m| wanted.contains(&m.label)).map(|m| m.label.as_str()).collect();
        assert_same(&format!("enabled({name})"), &json(&enabled), &case["enabled"]);
        assert_same(&format!("unknown({name})"), &json(&unknown), &case["unknown"]);
        // TS 는 깨진 파일을 조용히 기본값으로 읽는다 — Rust 는 같은 값 + 사유
        let quiet = matches!(name, "missing" | "mixed" | "empty" | "noField" | "arrayRoot" | "notArray");
        assert_eq!(focus.settings_reason.is_none(), quiet, "settings_reason({name}) = {:?}", focus.settings_reason);
    }
}

#[test]
fn set_watch_existing_matches_set_watch_status() {
    let e = expected();
    let w = &e["setWatchStatus"];
    let dir = tempfile::tempdir().expect("tmp");
    let conn = Connection::open(fixture_db(dir.path())).expect("open");
    let keyword = w["keyword"].as_str().expect("keyword");
    let outcome = sourcing::set_watch(&conn, keyword, w["status"].as_str().expect("status"), "2026-09-24").expect("set");
    match outcome {
        sourcing::WatchOutcome::Changed { previous } => assert_eq!(previous.as_deref(), Some("candidate")),
        sourcing::WatchOutcome::Refused(code, reason) => panic!("거절 {code} {reason}"),
    }
    assert_eq!(w["changed"], true);
    let row = conn
        .query_row("SELECT * FROM watchlist WHERE keyword = ?1", [keyword], |r| {
            let mut m = serde_json::Map::new();
            for (i, name) in r.as_ref().column_names().iter().enumerate() {
                let v: rusqlite::types::Value = r.get(i)?;
                m.insert(
                    name.to_string(),
                    match v {
                        rusqlite::types::Value::Null => Value::Null,
                        rusqlite::types::Value::Integer(n) => Value::from(n),
                        rusqlite::types::Value::Real(f) => Value::from(f),
                        rusqlite::types::Value::Text(t) => Value::from(t),
                        rusqlite::types::Value::Blob(_) => Value::from("blob"),
                    },
                );
            }
            Ok(Value::Object(m))
        })
        .expect("row");
    assert_same("setWatchStatus 뒤 watchlist 행", &row, &w["row"]);
}

#[test]
fn pool_exclusion_matches_ts() {
    let raw = std::fs::read_to_string(manifest().join("tests/fixtures/pool_exclusion_cases.json")).expect("cases");
    let file: Value = serde_json::from_str(&raw).expect("json");
    let book = ddolx_server::legal::load_book(&manifest().join("../../defaults/legal_gates.json")).expect("book");
    let markets = curated::load_markets(&manifest().join("../../defaults/curated_markets.json")).expect("markets");
    let mut legal = |keyword: &str, seed_path: Option<&str>| -> Result<Option<String>, String> {
        Ok(ddolx_server::legal::keyword_legal_block(&book, &markets, keyword, seed_path))
    };
    let cases = file["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    for case in cases {
        let input: keywords::PoolInput = serde_json::from_value(case["input"].clone()).expect("input");
        let got = keywords::pool_exclusion(&input, &mut legal).expect("pool");
        let got = match got {
            Some((kind, reason)) => serde_json::json!({ "kind": kind, "reason": reason }),
            None => Value::Null,
        };
        assert_same(&format!("poolExclusion {}", case["name"]), &got, &case["expected"]);
    }
}
