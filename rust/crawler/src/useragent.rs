//! User-Agent 정책 — Python 과 같은 두 갈래.
//!
//! * HTTP 소스(common.py `AntiBlock.USER_AGENTS`): 고정 Chrome UA 2종 중 무작위.
//! * 브라우저 소스(coupang/aliexpress/temu `UserAgent().random`): fake-useragent 2.2.0 의
//!   기본 필터 통과 항목(6,933건, 모바일 포함) 중 항목 단위 균등 추출.

use std::sync::LazyLock;

pub const ANTI_BLOCK_USER_AGENTS: [&str; 2] = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
];

static FAKE_POOL_SOURCE: &str = include_str!("../data/fake_useragent_pool.txt");

static FAKE_POOL: LazyLock<Vec<&'static str>> = LazyLock::new(|| {
    FAKE_POOL_SOURCE
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect()
});

/// `random.choice(AntiBlock.USER_AGENTS)`
pub fn anti_block_random() -> &'static str {
    ANTI_BLOCK_USER_AGENTS[rand::random_range(0..ANTI_BLOCK_USER_AGENTS.len())]
}

/// `fake_useragent.UserAgent().random`
pub fn fake_random() -> &'static str {
    FAKE_POOL[rand::random_range(0..FAKE_POOL.len())]
}

pub fn fake_pool() -> &'static [&'static str] {
    &FAKE_POOL
}

/// 휴대폰·태블릿 UA 표지.
const MOBILE_MARKERS: [&str; 10] =
    ["mobile", "android", "iphone", "ipad", "ipod", "silk", "kindle", "opera mini", "blackberry", "tablet"];

pub fn is_mobile(user_agent: &str) -> bool {
    let lower = user_agent.to_ascii_lowercase();
    MOBILE_MARKERS.iter().any(|marker| lower.contains(marker))
}

static FAKE_DESKTOP_POOL: LazyLock<Vec<&'static str>> =
    LazyLock::new(|| FAKE_POOL.iter().copied().filter(|user_agent| !is_mobile(user_agent)).collect());

/// fake 풀에서 데스크톱 항목만 — moli 엔진 전용(모바일 페이지를 그리지 못한다).
pub fn fake_desktop_random() -> &'static str {
    FAKE_DESKTOP_POOL[rand::random_range(0..FAKE_DESKTOP_POOL.len())]
}

pub fn fake_desktop_pool() -> &'static [&'static str] {
    &FAKE_DESKTOP_POOL
}
