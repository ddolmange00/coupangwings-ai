//! runner.py `main()` — 소스를 순차 실행하고 stdout 계약(lib/crawlerBridge.ts
//! `validateCrawlerPayload`) 한 덩어리를 만든다.
//!
//! Python 에서 고친 점: 실행 전체 시간 예산(브리지 제한시간보다 짧게)을 두어 넘기면 남은 단계를
//! "시간 예산 소진" 실패로 기록하고 결과를 낸다(죽어서 앞 소스 결과까지 잃지 않게). `ok` 는 상품
//! 소스로만 계산하고, naver_extended 는 네이버 조회가 1건 이상 성공했을 때만 ok 다.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::browser::Engine;
use crate::cli::CliArgs;
use crate::extended::NaverSample;
use crate::normalize::{RawRow, SourceItem, normalize};
use crate::pycompat::{elapsed_ms, guard, slice_chars, text, utc_isoformat_now};
use crate::{ali1688, aliexpress, coupang, extended, naver, temu};

/// runner.py `SOURCE_NAMES` 순서 (기본 `--sources`).
pub const SOURCE_NAMES: [&str; 5] = ["naver", "coupang", "1688", "temu", "aliexpress"];
/// 해외 키워드로 검색하는 소스.
const OVERSEAS_SOURCES: [&str; 3] = ["1688", "temu", "aliexpress"];
pub const EMPTY_REASON: &str = "상품 결과가 없거나 접근이 차단되었습니다";
pub const UNSUPPORTED_REASON: &str = "지원하지 않는 소스";
pub const EXTENDED_PLATFORM: &str = "naver_extended";
/// lib/crawlerBridge.ts 가 naver 만이면 90초, 그 밖이면 6분 뒤 수집기를 죽인다 — 출력할 여유를 남긴 예산.
pub const NAVER_ONLY_BUDGET: Duration = Duration::from_secs(80);
pub const DEFAULT_BUDGET: Duration = Duration::from_secs(330);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub platform: String,
    pub ok: bool,
    pub item_count: usize,
    pub reason: String,
    pub elapsed_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    pub ok: bool,
    pub keyword: String,
    pub overseas_keyword: String,
    pub items: Vec<SourceItem>,
    pub attempts: Vec<Attempt>,
    pub analytics: Map<String, Value>,
    pub collected_at: String,
}

/// 정규화된 실행 설정 (runner.py main 앞부분).
#[derive(Debug, Clone, PartialEq)]
pub struct RunSettings {
    pub keyword: String,
    pub overseas_keyword: String,
    pub max_pages: u32,
    pub max_items: usize,
    pub requested: Vec<String>,
    pub extended: bool,
    /// 브라우저 소스(쿠팡·테무·알리)의 헤드리스 엔진.
    pub engine: Engine,
}

impl RunSettings {
    /// `engine` 은 [`crate::browser::resolve_engine`] 으로 CLI·환경변수에서 정한 값.
    pub fn from_args(args: &CliArgs, engine: Engine) -> RunSettings {
        let keyword = slice_chars(&text(&Value::from(args.keyword.as_str())), 100);
        let overseas = slice_chars(&text(&Value::from(args.overseas_keyword.as_str())), 100);
        let overseas_keyword = if overseas.is_empty() { keyword.clone() } else { overseas };
        RunSettings {
            keyword,
            overseas_keyword,
            max_pages: args.max_pages.clamp(1, 2) as u32,
            max_items: args.max_items.clamp(1, 80) as usize,
            requested: args
                .sources
                .split(',')
                .map(|value| crate::pycompat::py_strip(value).to_lowercase())
                .filter(|value| !value.is_empty())
                .collect(),
            extended: args.extended,
            engine,
        }
    }
}

/// 소스 하나의 원시 결과.
struct Crawled {
    rows: Vec<RawRow>,
    /// 결과는 있지만 도중에 실패한 사유.
    warning: Option<String>,
    /// 네이버: 통합검색 가격 카드 폴백 표본인지.
    integrated_fallback: bool,
}

impl Crawled {
    fn plain(rows: Vec<RawRow>) -> Crawled {
        Crawled { rows, warning: None, integrated_fallback: false }
    }
}

/// runner.py `crawl(platform, keyword, max_pages)`.
fn crawl(platform: &str, keyword: &str, max_pages: u32, engine: Engine) -> Result<Crawled, String> {
    match platform {
        "naver" => naver::search(keyword, max_pages).map(|found| Crawled {
            rows: found.rows,
            warning: found.warning,
            integrated_fallback: found.integrated_fallback,
        }),
        "coupang" => coupang::search(keyword, max_pages, engine).map(Crawled::plain),
        "1688" => ali1688::search(keyword, max_pages).map(Crawled::plain),
        "temu" => temu::search(keyword, max_pages, engine).map(Crawled::plain),
        "aliexpress" => aliexpress::search(keyword, max_pages, engine).map(Crawled::plain),
        other => Err(format!("지원하지 않는 소스: {other}")),
    }
}

/// 정규화까지 마친 소스 결과.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceResult {
    pub items: Vec<SourceItem>,
    pub warning: Option<String>,
}

/// 소스 하나의 수집 결과를 시도 기록으로 (성공이어도 상품이 0건이면 ok=false, 중간 실패는 reason).
pub fn attempt_from(platform: &str, outcome: &Result<SourceResult, String>, elapsed_ms: i64) -> Attempt {
    match outcome {
        Ok(result) => {
            let reason = match (&result.warning, result.items.is_empty()) {
                (None, true) => EMPTY_REASON.to_string(),
                (None, false) => String::new(),
                (Some(warning), true) => format!("{EMPTY_REASON} — {warning}"),
                (Some(warning), false) => warning.clone(),
            };
            Attempt {
                platform: platform.to_string(),
                ok: !result.items.is_empty(),
                item_count: result.items.len(),
                reason: slice_chars(&reason, 500),
                elapsed_ms,
            }
        }
        Err(error) => failed(platform, error, elapsed_ms),
    }
}

fn failed(platform: &str, reason: &str, elapsed_ms: i64) -> Attempt {
    Attempt { platform: platform.to_string(), ok: false, item_count: 0, reason: slice_chars(reason, 500), elapsed_ms }
}

/// `ok` 는 상품 소스 시도로만 정한다 — 추가 통계(naver_extended)만 성공한 실패 결과가 성공으로
/// 캐시되지 않게 한다 (Python 은 naver_extended 를 늘 ok 로 넣어 이 값이 늘 true 였다).
pub fn build_payload(settings: &RunSettings, items: Vec<SourceItem>, attempts: Vec<Attempt>, analytics: Map<String, Value>) -> Payload {
    Payload {
        ok: attempts.iter().any(|attempt| attempt.ok && attempt.platform != EXTENDED_PLATFORM),
        keyword: settings.keyword.clone(),
        overseas_keyword: settings.overseas_keyword.clone(),
        items,
        attempts,
        analytics,
        collected_at: utc_isoformat_now(),
    }
}

/// 요청 소스에 맞는 실행 전체 예산 (브리지의 제한시간 규칙과 같은 판정).
pub fn budget_for(requested: &[String]) -> Duration {
    if requested.iter().all(|source| source == "naver") { NAVER_ONLY_BUDGET } else { DEFAULT_BUDGET }
}

enum Budgeted<T> {
    Finished(Result<T, String>),
    /// 시작 전에 예산이 이미 없었다.
    NotStarted,
    /// 예산 안에 끝나지 않았다 — 작업 스레드는 버리고(프로세스 종료 때 정리) 결과를 낸다.
    TimedOut,
}

/// 작업을 별도 스레드에서 돌리고 마감까지만 기다린다. 한 번에 한 작업만 돌린다 — 마감을 넘긴
/// 작업이 생기면 뒤 단계는 모두 NotStarted 라 소스가 겹쳐 돌지 않는다.
fn within_deadline<T: Send + 'static>(
    deadline: Instant,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Budgeted<T> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Budgeted::NotStarted;
    }
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        // 마감이 지나 받는 쪽이 사라졌으면 결과는 버린다(이미 "시간 예산 소진" 으로 기록됨).
        let _ = sender.send(guard(work));
    });
    match receiver.recv_timeout(remaining) {
        Ok(result) => Budgeted::Finished(result),
        Err(RecvTimeoutError::Timeout) => Budgeted::TimedOut,
        Err(RecvTimeoutError::Disconnected) => Budgeted::Finished(Err("수집 작업이 결과 없이 끝났습니다".to_string())),
    }
}

fn budget_reason(budget: Duration, started: bool) -> String {
    if started {
        format!("시간 예산 소진 — 전체 {}초 예산 안에 끝나지 않아 결과를 기다리지 않았습니다", budget.as_secs())
    } else {
        format!("시간 예산 소진 — 전체 {}초 예산을 앞 단계가 다 써서 시작하지 못했습니다", budget.as_secs())
    }
}

fn budgeted_attempt<T>(platform: &str, outcome: &Budgeted<T>, budget: Duration, elapsed: i64) -> Option<Attempt> {
    match outcome {
        Budgeted::Finished(Ok(_)) => None,
        Budgeted::Finished(Err(error)) => Some(failed(platform, error, elapsed)),
        Budgeted::NotStarted => Some(failed(platform, &budget_reason(budget, false), 0)),
        Budgeted::TimedOut => Some(failed(platform, &budget_reason(budget, true), elapsed)),
    }
}

/// runner.py `main()` 의 수집 루프와 `--extended` — 브리지 제한시간에 맞춘 예산으로.
pub fn run(settings: &RunSettings) -> Payload {
    run_with_budget(settings, budget_for(&settings.requested))
}

/// 예산을 지정해 실행한다. 예산이 떨어지면 남은 단계는 실패로 기록하고 곧바로 결과를 낸다.
pub fn run_with_budget(settings: &RunSettings, budget: Duration) -> Payload {
    let deadline = Instant::now() + budget;
    crate::budget::set_deadline(deadline);
    let mut all_items = Vec::new();
    let mut attempts = Vec::new();
    let mut naver_sample = NaverSample::default();

    for platform in &settings.requested {
        let started = Instant::now();
        if !SOURCE_NAMES.contains(&platform.as_str()) {
            attempts.push(failed(platform, UNSUPPORTED_REASON, 0));
            continue;
        }
        let source_keyword = if OVERSEAS_SOURCES.contains(&platform.as_str()) {
            settings.overseas_keyword.clone()
        } else {
            settings.keyword.clone()
        };
        let (name, pages, limit, engine) = (platform.clone(), settings.max_pages, settings.max_items, settings.engine);
        let outcome = within_deadline(deadline, move || {
            let crawled = crawl(&name, &source_keyword, pages, engine)?;
            let mut items = normalize(&name, &crawled.rows);
            items.truncate(limit);
            Ok((crawled, items))
        });
        let elapsed = elapsed_ms(started);
        if let Some(attempt) = budgeted_attempt(platform, &outcome, budget, elapsed) {
            attempts.push(attempt);
            continue;
        }
        if let Budgeted::Finished(Ok((crawled, items))) = outcome {
            let result = SourceResult { items, warning: crawled.warning };
            attempts.push(attempt_from(platform, &Ok(result.clone()), elapsed));
            all_items.extend(result.items);
            if platform == "naver" {
                naver_sample = NaverSample { rows: crawled.rows, integrated_fallback: crawled.integrated_fallback };
            }
        }
    }

    let mut analytics = Map::new();
    if settings.extended {
        let started = Instant::now();
        let keyword = settings.keyword.clone();
        let outcome = within_deadline(deadline, move || extended::extended_data(&keyword, &naver_sample));
        let elapsed = elapsed_ms(started);
        if let Some(attempt) = budgeted_attempt(EXTENDED_PLATFORM, &outcome, budget, elapsed) {
            attempts.push(attempt);
        } else if let Budgeted::Finished(Ok(extended)) = outcome {
            analytics = extended.analytics;
            attempts.push(Attempt {
                platform: EXTENDED_PLATFORM.to_string(),
                ok: extended.lookups_succeeded > 0,
                item_count: extended.lookups_succeeded,
                reason: slice_chars(&extended.lookup_errors.join(" / "), 500),
                elapsed_ms: elapsed,
            });
        }
    }

    build_payload(settings, all_items, attempts, analytics)
}

#[cfg(test)]
mod tests {
    use super::{Budgeted, within_deadline};
    use std::time::{Duration, Instant};

    #[test]
    fn slow_step_times_out_and_later_steps_do_not_start() {
        let deadline = Instant::now() + Duration::from_millis(200);
        let started = Instant::now();
        let slow = within_deadline(deadline, || {
            std::thread::sleep(Duration::from_secs(5));
            Ok(1)
        });
        assert!(matches!(slow, Budgeted::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(matches!(within_deadline(deadline, || Ok(2)), Budgeted::NotStarted));
        let later = Instant::now() + Duration::from_secs(5);
        assert!(matches!(within_deadline(later, || Ok(3)), Budgeted::Finished(Ok(3))));
        let panicked = within_deadline(later, || -> Result<i32, String> { panic!("boom") });
        assert!(matches!(panicked, Budgeted::Finished(Err(message)) if message.contains("boom")));
    }
}
