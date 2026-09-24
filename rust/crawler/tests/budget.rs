//! 실행 전체 시간 예산 — 전역 마감을 쓰므로 다른 테스트와 프로세스를 나누고, 한 함수에서 차례로 확인한다.
//! 외부 요청 없음 (예산 0 이면 소스를 시작하지 않고, HTTP 확인은 로컬 루프백 서버).

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use kaibra_crawler::budget;
use kaibra_crawler::browser::Engine;
use kaibra_crawler::cli::CliArgs;
use kaibra_crawler::http::Session;
use kaibra_crawler::runner::{DEFAULT_BUDGET, EXTENDED_PLATFORM, NAVER_ONLY_BUDGET, RunSettings, budget_for, run_with_budget};
use serde_json::Value;

mod common;
use common::serve;

const RETRY_LATER: &str =
    "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 3600\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

#[test]
fn run_budget_follows_bridge_timeouts_and_stops_waiting() {
    // 브리지: 모든 소스가 naver 면 90초, 하나라도 다르면 6분.
    let sources = |list: &[&str]| list.iter().map(|source| (*source).to_string()).collect::<Vec<_>>();
    assert_eq!(budget_for(&sources(&["naver"])), NAVER_ONLY_BUDGET);
    assert_eq!(budget_for(&sources(&["naver", "temu"])), DEFAULT_BUDGET);
    assert_eq!(budget_for(&sources(&["foo"])), DEFAULT_BUDGET);
    assert!(NAVER_ONLY_BUDGET < Duration::from_secs(90) && DEFAULT_BUDGET < Duration::from_secs(360));

    // Retry-After 3600초는 남은 예산(2초) 안에 못 끝나므로 기다리지 않고 실패한다.
    let session = Session::new().expect("session");
    budget::set_deadline(Instant::now() + Duration::from_secs(2));
    let (address, hits) = serve(vec![RETRY_LATER, RETRY_LATER]);
    let started = Instant::now();
    let error = session.get(&format!("{address}/slow"), None, 10).err().expect("예산 소진");
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
    assert!(error.to_string().starts_with("시간 예산 소진 — 재시도 대기 3600.0초"), "{error}");
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    // 예산이 0 이면 요청 자체를 보내지 않는다.
    budget::set_deadline(Instant::now());
    let (address, hits) = serve(vec![RETRY_LATER]);
    let error = session.get(&format!("{address}/none"), None, 10).err().expect("예산 0");
    assert!(error.to_string().starts_with("시간 예산 소진 — 요청을 보내지 않았습니다"), "{error}");
    assert_eq!(hits.load(Ordering::SeqCst), 0);

    // 예산 0 으로 실행하면 모든 단계를 "시간 예산 소진" 으로 기록하고 곧바로 결과를 낸다.
    let settings = RunSettings::from_args(&CliArgs {
        keyword: "수납함".into(),
        overseas_keyword: "storage box".into(),
        sources: "naver,temu,foo".into(),
        max_pages: 1,
        max_items: 5,
        extended: true,
        engine: None,
    }, Engine::Moli);
    let started = Instant::now();
    let payload = serde_json::to_value(run_with_budget(&settings, Duration::ZERO)).unwrap();
    assert!(started.elapsed() < Duration::from_secs(1));
    assert_eq!(payload["ok"], Value::Bool(false));
    let attempts = payload["attempts"].as_array().unwrap();
    let platforms: Vec<&str> = attempts.iter().map(|attempt| attempt["platform"].as_str().unwrap()).collect();
    assert_eq!(platforms, ["naver", "temu", "foo", EXTENDED_PLATFORM]);
    for attempt in [&attempts[0], &attempts[1], &attempts[3]] {
        assert_eq!(attempt["ok"], Value::Bool(false));
        assert_eq!(attempt["reason"], "시간 예산 소진 — 전체 0초 예산을 앞 단계가 다 써서 시작하지 못했습니다");
    }
    assert_eq!(attempts[2]["reason"], "지원하지 않는 소스");
}
