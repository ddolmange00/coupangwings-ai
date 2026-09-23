//! 카이브라 다중 소스 수집기 — Python `incoming_crawlers`(runner.py 외 6개 파일)의 Rust 이식.
//!
//! CLI·stdout JSON 계약은 lib/crawlerBridge.ts 가 기대하는 것과 같다. 진행 로그는 stderr,
//! 최종 JSON 한 덩어리만 stdout 으로 낸다. 소스는 요청 순서대로 하나씩 실행한다.

pub mod ali1688;
pub mod aliexpress;
pub mod browser;
pub mod budget;
pub mod cli;
pub mod coupang;
pub mod extended;
pub mod http;
pub mod naver;
pub mod normalize;
pub mod pycompat;
pub mod runner;
pub mod temu;
pub mod useragent;
