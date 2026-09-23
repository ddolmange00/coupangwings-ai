//! 실행 전체 시간 예산.
//!
//! lib/crawlerBridge.ts 는 naver 만이면 90초, 그 밖이면 6분 뒤 수집기를 죽인다. 죽으면 이미 끝난
//! 소스의 결과까지 잃으므로, runner 가 그보다 짧은 마감을 여기 걸고 HTTP 재시도 대기·요청 시간이
//! 마감을 넘지 않게 한다. 마감을 걸지 않았으면(라이브러리 단독 사용·테스트) 제한하지 않는다.

use std::sync::Mutex;
use std::time::{Duration, Instant};

static DEADLINE: Mutex<Option<Instant>> = Mutex::new(None);

fn slot() -> std::sync::MutexGuard<'static, Option<Instant>> {
    DEADLINE.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub fn set_deadline(deadline: Instant) {
    *slot() = Some(deadline);
}

/// 남은 시간. 마감이 없으면 None.
pub fn remaining() -> Option<Duration> {
    slot().map(|deadline| deadline.saturating_duration_since(Instant::now()))
}

/// `wanted` 를 남은 예산으로 자른다.
pub fn cap(wanted: Duration) -> Duration {
    remaining().map_or(wanted, |left| wanted.min(left))
}
