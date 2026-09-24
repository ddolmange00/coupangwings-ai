//! 테스트 공용 — 픽스처 읽기와 Python 기대값(tests/fixtures/expected) 비교.
//!
//! 기대값은 incoming_crawlers 의 Python 코드를 같은 픽스처에 돌려 만든 결과다
//! (HTTP 소스는 requests 세션 응답만 픽스처로 바꾸고, 브라우저 소스는 Selenium 이 file:// 픽스처를 연다).

#![allow(dead_code)] // 테스트 파일마다 쓰는 도우미가 다르다.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use kaibra_crawler::normalize::{RawRow, normalize};
use serde_json::Value;

pub fn fixture_path(name: &str) -> String {
    format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))
}

pub fn fixture(name: &str) -> String {
    std::fs::read_to_string(fixture_path(name)).expect(name)
}

pub fn expected(name: &str) -> Value {
    serde_json::from_str(&fixture(&format!("expected/{name}"))).expect(name)
}

pub fn rows_of(value: &Value) -> Vec<RawRow> {
    value["rows"].as_array().expect("rows").iter().map(|row| row.as_object().expect("row").clone()).collect()
}

pub fn keys(value: &Value) -> Vec<String> {
    value.as_object().expect("object").keys().cloned().collect()
}

pub fn assert_rows_eq(got: &[RawRow], want: &[RawRow], label: &str) {
    assert_eq!(got.len(), want.len(), "{label} 행 수");
    for (row, expected_row) in got.iter().zip(want) {
        let got_keys: Vec<&String> = row.keys().collect();
        let want_keys: Vec<&String> = expected_row.keys().collect();
        assert_eq!(got_keys, want_keys, "{label} 행 키 순서");
        assert_eq!(row, expected_row, "{label} 행");
    }
}

/// 정규화 결과를 Python `normalize()` 결과와 비교 (collectedAt 은 실행 시각이라 제외, 키 순서까지 확인).
pub fn assert_items_match(platform: &str, rows: &[RawRow], oracle: &Value) {
    let items = normalize(platform, rows);
    let expected_items = oracle["items"].as_array().expect("items");
    assert_eq!(items.len(), expected_items.len(), "{platform} 정규화 건수");
    for (item, want) in items.iter().zip(expected_items) {
        let mut got = serde_json::to_value(item).expect("직렬화");
        let collected = got.as_object_mut().expect("object").shift_remove("collectedAt").expect("collectedAt");
        assert!(collected.as_str().is_some_and(|at| at.ends_with("+00:00")));
        assert_eq!(keys(&got), keys(want), "{platform} 필드 순서");
        assert_eq!(&got, want, "{platform} 항목");
    }
}

/// 픽스처 행과 정규화 결과를 한 번에 비교.
pub fn assert_matches_oracle(platform: &str, rows: &[RawRow], oracle_name: &str) {
    let oracle = expected(oracle_name);
    assert_rows_eq(rows, &rows_of(&oracle), oracle_name);
    assert_items_match(platform, rows, &oracle);
}

/// tests/fixtures 를 경로 그대로 내주는 루프백 HTTP 서버 (moli 는 file:// 이동을 거부한다).
/// 없는 파일은 404. 테스트 프로세스가 끝날 때까지 돈다.
pub fn serve_fixtures() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).is_err() {
                continue;
            }
            let mut header = String::new();
            while reader.read_line(&mut header).map(|read| read > 2).unwrap_or(false) {
                header.clear();
            }
            let path = request_line.split_whitespace().nth(1).unwrap_or("/").trim_start_matches('/');
            let found = (!path.is_empty() && !path.contains("..")).then(|| std::fs::read(fixture_path(path)).ok()).flatten();
            let (status, body) = match found {
                Some(body) => ("200 OK", body),
                None => ("404 Not Found", b"not found".to_vec()),
            };
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(&body));
        }
    });
    address
}

/// 로컬 루프백 서버 — 응답 목록을 차례로 돌려주고 받은 요청 수를 센다.
pub fn serve(responses: Vec<&'static str>) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = format!("http://{}", listener.local_addr().unwrap());
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&hits);
    std::thread::spawn(move || {
        for (stream, response) in listener.incoming().zip(responses) {
            let mut stream = stream.expect("accept");
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).map(|read| read > 2).unwrap_or(false) {
                line.clear();
            }
            counter.fetch_add(1, Ordering::SeqCst);
            stream.write_all(response.as_bytes()).unwrap();
            let _ = reader.read(&mut [0u8; 1]);
        }
    });
    (address, hits)
}
