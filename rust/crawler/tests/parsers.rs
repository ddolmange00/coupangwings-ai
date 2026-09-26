//! (a) HTTP 소스 파서·정규화·`--extended` 통계 — 저장한 픽스처를 Python 수집기(incoming_crawlers)에
//! 그대로 돌려 만든 기대값(tests/fixtures/expected/*.json)과 비교한다.

use std::sync::atomic::Ordering;

use kaibra_crawler::extended::{self, Frame, NaverSample, PageRequest};
use kaibra_crawler::http::{self, HttpError, Session};
use kaibra_crawler::naver::{self, ProductsOutcome};
use kaibra_crawler::normalize::{RawRow, analytics_rows, item_id, normalize};
use kaibra_crawler::pycompat;
use kaibra_crawler::{ali1688, useragent};
use serde_json::{Value, json};

mod common;
use common::{assert_items_match, assert_rows_eq, expected, fixture, keys, rows_of, serve};

#[test]
fn naver_api_rows_and_items_match_python() {
    let payload: Value = serde_json::from_str(&fixture("naver_api.json")).unwrap();
    let mut rows = Vec::new();
    assert_eq!(naver::append_api_products(&payload, &mut rows), Ok(ProductsOutcome::Appended(5)));
    let oracle = expected("naver_api.json");
    assert_rows_eq(&rows, &rows_of(&oracle), "naver api");
    // 같은 pcUrl 중복은 정규화에서 하나로.
    assert_items_match("naver", &rows, &oracle);
}

#[test]
fn naver_api_error_keeps_rows_before_the_bad_product() {
    let payload: Value = serde_json::from_str(&fixture("naver_api_partial.json")).unwrap();
    let mut rows = Vec::new();
    let outcome = naver::append_api_products(&payload, &mut rows);
    // Python 의 page 예외 문구와 같다: `int("15,000")`.
    assert_eq!(outcome, Err("invalid literal for int() with base 10: '15,000'".to_string()));
    let oracle = expected("naver_api_partial.json");
    assert_rows_eq(&rows, &rows_of(&oracle), "naver api partial");
    assert_items_match("naver", &rows, &oracle);
}

#[test]
fn naver_api_empty_and_malformed_payloads() {
    let mut rows = Vec::new();
    assert_eq!(naver::append_api_products(&json!({}), &mut rows), Ok(ProductsOutcome::Empty));
    assert_eq!(
        naver::append_api_products(&json!({"shoppingResult": {"products": []}}), &mut rows),
        Ok(ProductsOutcome::Empty)
    );
    assert!(naver::append_api_products(&json!([1, 2]), &mut rows).is_err());
    assert!(naver::append_api_products(&json!({"shoppingResult": null}), &mut rows).is_err());
    assert!(naver::append_api_products(&json!({"shoppingResult": {"products": [{"price": null}]}}), &mut rows).is_err());
    assert!(rows.is_empty());
}

#[test]
fn naver_links_drop_ad_and_relay_urls() {
    // 광고 클릭(ader)·중계(cr3) 주소는 저장하지 않는다 — 판매몰 주소가 있으면 그것, 없으면 상품명 검색 주소(lib/marketLinks.ts 와 같은 규칙).
    assert!(naver::is_relay_link("https://ader.naver.com/v1/abc?c=naver.search.pc.npla"));
    assert!(naver::is_relay_link("https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=1"));
    assert!(naver::is_relay_link("https://cr.shopping.naver.com/bridge"));
    assert!(naver::is_relay_link("https://adcr.naver.com/adcr?x=1"));
    assert!(naver::is_relay_link("https://m.ader.naver.com/v1/abc"));
    assert!(naver::is_relay_link("https://search.shopping.naver.com/gate.nhn?id=1"));
    assert!(naver::is_relay_link("https://search.shopping.naver.com/gate?id=1"));
    assert!(!naver::is_relay_link("https://search.shopping.naver.com/catalog/1234"));
    assert!(!naver::is_relay_link("https://smartstore.naver.com/main/products/1"));
    assert!(!naver::is_relay_link("https://search.shopping.naver.com/search/all?query=x"));
    let payload = json!({"shoppingResult": {"products": [
        {"productTitle": "몰 주소 상품", "price": 1000, "pcUrl": "https://ader.naver.com/v1/x", "mallProductUrl": "https://smartstore.naver.com/main/products/9"},
        {"productTitle": "<b>광고</b> 주소뿐", "price": 2000, "pcUrl": "https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=2"},
        {"productTitle": "링크 없음", "price": 3000}
    ]}});
    let mut rows = Vec::new();
    assert_eq!(naver::append_api_products(&payload, &mut rows), Ok(ProductsOutcome::Appended(3)));
    assert_eq!(rows[0]["링크"], json!("https://smartstore.naver.com/main/products/9"));
    assert_eq!(rows[1]["링크"], json!("https://search.shopping.naver.com/search/all?query=%EA%B4%91%EA%B3%A0+%EC%A3%BC%EC%86%8C%EB%BF%90"));
    assert_eq!(rows[2]["링크"], json!("https://search.shopping.naver.com/search/all?query=%EB%A7%81%ED%81%AC+%EC%97%86%EC%9D%8C"));
}

#[test]
fn naver_search_link_rows_are_not_merged_by_url() {
    // 광고 주소 대신 넣은 상품명 검색 주소는 제목이 같으면 같다 — 가격·판매몰이 다른 행을 url 로 합치면 판매처가 사라진다.
    let link = naver::market_link(&["https://ader.naver.com/v1/x"], "스텐 수저통");
    assert!(naver::is_search_link(&link));
    let row = |price: i64, mall: &str, url: &str| -> RawRow {
        json!({"플랫폼": "네이버", "상품명": "스텐 수저통", "가격": price, "쇼핑몰": mall, "링크": url}).as_object().unwrap().clone()
    };
    let items = normalize(
        "naver",
        &[
            row(9_900, "A몰", &link),
            row(12_000, "B몰", &link),
            row(9_900, "C몰", &link),
            row(9_900, "A몰", &link),
            row(8_000, "D몰", "https://smartstore.naver.com/main/products/1"),
            row(8_500, "E몰", "https://smartstore.naver.com/main/products/1"),
        ],
    );
    let kept: Vec<(f64, &str)> = items.iter().map(|i| (i.price_min, i.seller.as_str())).collect();
    assert_eq!(kept, vec![(9_900.0, "A몰"), (12_000.0, "B몰"), (9_900.0, "C몰"), (8_000.0, "D몰")], "검색 주소 행은 (제목·가격·판매몰)로, 상품 주소는 주소로 가른다");
    let ids: std::collections::HashSet<&str> = items.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids.len(), items.len(), "남긴 행의 id 도 서로 다르다");
}

#[test]
fn naver_integrated_fallback_matches_python() {
    // 기대값은 Python 수집기 결과에서 광고·중계 링크(8건)만 상품명 검색 주소로 바꿨다(2026-09-26 — 링크 규칙이 Python 과 갈라진 자리).
    // 그 8건의 id 는 판매몰을 붙인 식(normalize.rs identity_url — 검색 주소는 행을 가르지 못한다)으로 다시 냈다.
    let rows = naver::parse_integrated(&fixture("naver_integrated.html")).expect("parse");
    let oracle = expected("naver_integrated.json");
    assert_eq!(rows.len(), 12);
    assert_rows_eq(&rows, &rows_of(&oracle), "naver integrated");
    assert_items_match("naver", &rows, &oracle);
}

#[test]
fn ali1688_rows_and_items_match_python() {
    let rows = ali1688::parse(&fixture("ali1688_search.html"));
    let oracle = expected("ali1688_search.json");
    assert_rows_eq(&rows, &rows_of(&oracle), "1688");
    assert_items_match("1688", &rows, &oracle);
}

#[test]
fn ali1688_block_markers() {
    assert!(ali1688::is_blocked("<script>window._____tmd_____ = {}</script>"));
    assert!(ali1688::is_blocked("<input name=\"x5secdata\">"));
    assert!(!ali1688::is_blocked(&fixture("ali1688_search.html")));
}

fn assert_extended_matches(rows: &[RawRow], oracle_name: &str) {
    let oracle = expected(oracle_name);
    let titles: Vec<Value> = analytics_rows("수납함", rows).iter().map(|row| row["상품명"].clone()).collect();
    assert_eq!(Value::Array(titles), oracle["analyticsTitles"], "{oracle_name} 분석 대상 행");

    // 기대값은 Python 결과 그대로이되, 폴백 표본의 판매자·배송 통계와 newProductVelocity 는
    // 의도적으로 고친 값이다 (tests/fixtures/expected/extended_*.json 의 integratedFallback 참고).
    let sample = NaverSample { rows: rows.to_vec(), integrated_fallback: oracle["integratedFallback"] == json!(true) };
    let html = fixture("naver_volume.html");
    let mut requests: Vec<PageRequest> = Vec::new();
    let outcome = {
        let mut fetch = |request: &PageRequest| -> Result<String, String> {
            requests.push(request.clone());
            Ok(html.clone())
        };
        extended::extended_data_with("수납함", &sample, &mut fetch)
    };
    assert_eq!((outcome.lookups_succeeded, outcome.lookup_errors.len()), (3, 0));
    let mut analytics = outcome.analytics;
    // Python 은 set 을 list 로 바꿔 순서가 실행마다 다르다 — 기대값은 정렬해 두었다.
    let related = analytics["relatedKeywords"].as_array_mut().expect("relatedKeywords");
    related.sort_by(|left, right| left.as_str().cmp(&right.as_str()));
    let got = Value::Object(analytics);
    assert_eq!(keys(&got), keys(&oracle["analytics"]), "{oracle_name} analytics 키 순서");
    for key in keys(&got) {
        assert_eq!(got[&key], oracle["analytics"][&key], "{oracle_name} analytics.{key}");
    }
    assert_eq!(
        requests,
        vec![
            PageRequest {
                url: "https://search.naver.com/search.naver?query=%EC%88%98%EB%82%A9%ED%95%A8&where=nexearch".into(),
                referer: "https://www.naver.com/",
                raise_for_status: true,
            },
            PageRequest {
                url: "https://search.shopping.naver.com/search/all?query=%EC%88%98%EB%82%A9%ED%95%A8".into(),
                referer: "https://search.shopping.naver.com/",
                raise_for_status: true,
            },
            PageRequest {
                url: "https://search.naver.com/search.naver?query=%EC%88%98%EB%82%A9%ED%95%A8".into(),
                referer: "https://www.naver.com/",
                raise_for_status: false,
            },
        ]
    );
}

#[test]
fn extended_analytics_match_pandas_on_api_rows() {
    let rows = rows_of(&expected("naver_api.json"));
    assert_extended_matches(&rows, "extended_api.json");
}

#[test]
fn extended_analytics_match_pandas_on_integrated_rows() {
    let rows = rows_of(&expected("naver_integrated.json"));
    assert_extended_matches(&rows, "extended_integrated.json");
}

#[test]
fn extended_single_row_reports_nan_std_error_like_python() {
    let rows = rows_of(&expected("naver_integrated.json"));
    assert_extended_matches(&rows[..1], "extended_single.json");
}

#[test]
fn extended_empty_rows_give_empty_stats() {
    assert_extended_matches(&[], "extended_empty.json");
}

#[test]
fn extended_fetch_failure_is_recorded_not_hidden() {
    let mut fetch = |_request: &PageRequest| -> Result<String, String> { Err("418 Client Error: I'm a teapot".to_string()) };
    let outcome = extended::extended_data_with("수납함", &NaverSample::default(), &mut fetch);
    let analytics = &outcome.analytics;
    assert_eq!(analytics["searchVolume"]["오류"], json!("418 Client Error: I'm a teapot"));
    assert_eq!(analytics["searchVolume"]["쇼핑_검색결과"], json!(0));
    assert_eq!(analytics["categoryCount"]["오류"], json!("418 Client Error: I'm a teapot"));
    // 소비자가 배열로 읽는 자리는 유지하고, 실패 사유는 형제 키에 남는다.
    assert_eq!(analytics["relatedKeywords"], json!([]));
    assert_eq!(analytics["relatedKeywordsError"], json!("418 Client Error: I'm a teapot"));
    assert!(!analytics.contains_key("newProductVelocity"));
    // 조회 3건이 모두 실패 — runner 가 naver_extended 를 ok=false 로 기록할 근거.
    assert_eq!(outcome.lookups_succeeded, 0);
    assert_eq!(
        outcome.lookup_errors,
        [
            "검색량: 418 Client Error: I'm a teapot",
            "카테고리 수: 418 Client Error: I'm a teapot",
            "관련검색어: 418 Client Error: I'm a teapot",
        ]
    );
}

#[test]
fn naver_errors_are_not_hidden_behind_empty_results() {
    let rows = rows_of(&expected("naver_integrated.json"));
    let teapot = vec!["페이지 1: 418 Client Error: I'm a teapot for url: x".to_string()];
    // API 418 → 폴백 성공: 결과는 쓰되 폴백 표본임과 API 실패를 사유로 남긴다.
    let fallback = naver::fallback_result(&teapot, Ok(rows.clone())).expect("폴백 결과");
    assert!(fallback.integrated_fallback);
    assert_eq!(fallback.rows.len(), 12);
    assert_eq!(
        fallback.warning.as_deref(),
        Some("통합검색 가격 카드 폴백 표본 — 쇼핑 검색 API 실패: 페이지 1: 418 Client Error: I'm a teapot for url: x")
    );
    // API 418 → 폴백도 실패/0건: 일반 문구가 아니라 두 오류를 그대로 실패 사유로.
    assert_eq!(
        naver::fallback_result(&teapot, Err("timed out".into())),
        Err("쇼핑 검색 API 실패: 페이지 1: 418 Client Error: I'm a teapot for url: x; 통합검색 폴백 실패: timed out".into())
    );
    assert_eq!(
        naver::fallback_result(&teapot, Ok(Vec::new())),
        Err("쇼핑 검색 API 실패: 페이지 1: 418 Client Error: I'm a teapot for url: x; 통합검색 폴백: 가격 카드 0건".into())
    );
    // 오류 없이 양쪽 모두 0건이면 정상적인 0건.
    let empty = naver::fallback_result(&[], Ok(Vec::new())).expect("0건");
    assert!(empty.rows.is_empty() && empty.warning.is_none());
    // API 로 일부라도 얻었으면 폴백 없이, 실패한 페이지는 사유로.
    let partial = naver::api_result(rows[..2].to_vec(), &["페이지 2: timed out".to_string()]);
    assert!(!partial.integrated_fallback);
    assert_eq!(partial.warning.as_deref(), Some("쇼핑 검색 API 일부 실패: 페이지 2: timed out"));
    assert_eq!(naver::api_result(rows[..2].to_vec(), &[]).warning, None);
}

#[test]
fn numpy_statistics_helpers() {
    // numpy 는 0 초기값 pairwise 합 — 순차 합과 끝자리가 다른 경우가 있다.
    let values: Vec<f64> = (0..200).map(|index| 0.1 * f64::from(index % 7) + 4.83).collect();
    let sequential: f64 = values.iter().sum();
    assert!((extended::pairwise_sum(&values) - sequential).abs() < 1e-9);
    assert_eq!(extended::median(&[3.0, 1.0, 2.0, 10.0]), 2.5);
    assert_eq!(extended::quantile(&[10000.0, 20000.0, 15000.0, 12000.0, 33000.0], 0.25), 12000.0);
    assert_eq!(extended::quantile(&[1.0, 2.0], 0.75), 1.75);
    assert!(extended::sample_std(&[5.0]).is_nan());
    let frame = Frame::from_rows(&[]);
    assert_eq!(extended::price_distribution(&frame), Ok(json!({})));
}

#[test]
fn python_value_helpers() {
    assert_eq!(pycompat::py_float_repr(12900.0), "12900.0");
    assert_eq!(pycompat::py_float_repr(0.1 + 0.2), "0.30000000000000004");
    assert_eq!(pycompat::py_float_repr(1e16), "1e+16");
    assert_eq!(pycompat::py_float_repr(1.5e-7), "1.5e-07");
    assert_eq!(pycompat::number(&json!("₩12,345원")), Some(12345.0));
    assert_eq!(pycompat::number(&json!("1.2.3")), None);
    assert_eq!(pycompat::number(&json!("")), None);
    assert_eq!(pycompat::number(&json!(true)), Some(1.0));
    assert_eq!(pycompat::integer(&json!("2.5")), Some(2));
    assert_eq!(pycompat::integer(&json!("3.5")), Some(4));
    assert_eq!(pycompat::text(&json!("  a \u{3000} b\n")), "a b");
    assert_eq!(pycompat::text(&json!(0)), "");
    assert_eq!(pycompat::text(&json!(4.0)), "4.0");
    assert_eq!(pycompat::np_round(4.407500000000001, 2), 4.41);
    assert_eq!(pycompat::np_round(0.125, 2), 0.12);
    assert_eq!(pycompat::py_int(" +1_000 "), Ok(1000));
    assert!(pycompat::py_int("1__0").is_err());
    assert_eq!(pycompat::thousands(-1234567), "-1,234,567");
    let stamp = chrono::DateTime::parse_from_rfc3339("2026-09-23T01:02:03Z").unwrap().with_timezone(&chrono::Utc);
    assert_eq!(pycompat::utc_isoformat(stamp), "2026-09-23T01:02:03+00:00");
    // id 는 Python sha256(f"{platform}\n{title}\n{url}\n{price}")[:20] — 기대값은 위 정규화 비교가 확인한다.
    assert_eq!(item_id("naver", "a", "", 1.0).len(), 20);
}

#[test]
fn request_url_encoding_matches_requests() {
    // requests.Request(..., params=...).prepare().url 결과.
    assert_eq!(
        http::build_url(
            "https://search.shopping.naver.com/api/search/all",
            &[("query", "storage box~*'!(수납)&x=1/2+3"), ("pagingIndex", "1")]
        ),
        "https://search.shopping.naver.com/api/search/all?query=storage+box~%2A%27%21%28%EC%88%98%EB%82%A9%29%26x%3D1%2F2%2B3&pagingIndex=1"
    );
    assert_eq!(
        http::requote_uri("https://search.naver.com/search.naver?query=수납 함\"<>|^`{}%zz[]&where=nexearch"),
        "https://search.naver.com/search.naver?query=%EC%88%98%EB%82%A9%20%ED%95%A8%22%3C%3E%7C%5E%60%7B%7D%25zz%5B%5D&where=nexearch"
    );
    assert_eq!(
        http::requote_uri("https://search.naver.com/search.naver?query=%ec%88%98%7e%41 b&where=nexearch"),
        "https://search.naver.com/search.naver?query=%EC%88%98~A%20b&where=nexearch"
    );
}

#[test]
fn response_text_decoding_follows_requests() {
    assert_eq!(http::decode_body(Some("text/html"), b"caf\xe9 \x80"), "caf\u{e9} \u{80}");
    let euc_kr = [0xBC, 0xF6, 0xB3, 0xB3];
    assert_eq!(http::decode_body(Some("text/html; charset=\"EUC-KR\""), &euc_kr), "수납");
    assert_eq!(http::decode_body(Some("application/json"), "수납".as_bytes()), "수납");
    assert_eq!(http::decode_body(None, "수납".as_bytes()), "수납");
}

#[test]
fn session_headers_follow_requests_merge_order() {
    let mut session = Session::new().expect("session");
    let names: Vec<&str> = session.headers().iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["User-Agent", "Accept-Encoding", "Accept", "Connection", "Accept-Language", "Cache-Control"]);
    assert!(useragent::ANTI_BLOCK_USER_AGENTS.contains(&session.headers()[0].1.as_str()));
    session.update_headers(&http::anti_block_headers("https://search.shopping.naver.com/"));
    let names: Vec<&str> = session.headers().iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names.last(), Some(&"Referer"));
    assert_eq!(names.len(), 7);
}

#[test]
fn fake_user_agent_pool_is_the_python_default_filter() {
    let pool = useragent::fake_pool();
    assert_eq!(pool.len(), 6933);
    assert!(pool[0].starts_with("Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2"));
    assert!(pool.contains(&useragent::fake_random()));
}

const OK: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 6\r\nConnection: close\r\n\r\n수납";
const UNAVAILABLE: &str = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const TEAPOT: &str = "HTTP/1.1 418 I'm a teapot\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const REDIRECT_LOOP: &str = "HTTP/1.1 302 Found\r\nLocation: /loop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

#[test]
fn redirect_loop_fails_once_without_retry() {
    let session = Session::new().expect("session");
    let (address, hits) = serve(vec![REDIRECT_LOOP; 80]);
    let error = session.get(&format!("{address}/loop"), None, 10).err().expect("리다이렉트 초과");
    assert!(error.to_string().starts_with("Exceeded 30 redirects."), "{error}");
    assert_eq!(error.status_code(), None);
    // 처음 요청 + 리다이렉트 30회 = 31. 재시도하면 62 가 된다.
    assert_eq!(hits.load(Ordering::SeqCst), 31);
}

#[test]
fn retry_policy_matches_urllib3_status_retry() {
    let session = Session::new().expect("session");
    // status=1: 503 한 번은 재시도해 성공.
    let (address, hits) = serve(vec![UNAVAILABLE, OK]);
    let response = session.get(&format!("{address}/a"), None, 10).expect("retry then ok");
    assert_eq!((response.status, response.text().as_str()), (200, "수납"));
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    // 503 이 두 번이면 RetryError (응답 없음 → 상태 코드 None).
    let (address, hits) = serve(vec![UNAVAILABLE, UNAVAILABLE, OK]);
    let error = session.get(&format!("{address}/b?x=1"), None, 10).err().expect("retry exhausted");
    assert_eq!(error.status_code(), None);
    assert!(error.to_string().ends_with("Max retries exceeded with url: /b?x=1 (Caused by ResponseError('too many 503 error responses'))"), "{error}");
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    // 418 은 재시도하지 않고 raise_for_status 가 requests 문구로.
    let (address, hits) = serve(vec![TEAPOT]);
    let response = session.get(&format!("{address}/c?q=1"), None, 10).expect("418 response");
    match response.raise_for_status() {
        Err(HttpError::Status { code, message }) => {
            assert_eq!(code, 418);
            assert_eq!(message, format!("418 Client Error: I'm a teapot for url: {address}/c?q=1"));
        }
        other => panic!("418 이 상태 오류가 아님: {other:?}"),
    }
    assert_eq!(hits.load(Ordering::SeqCst), 1);
}
