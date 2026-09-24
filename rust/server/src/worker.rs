//! 작업자 이름 — lib/worker.ts 의 이식(TS 가 정본). 🔴 로그인이 아니다: 둘이 같은 권한으로 쓰고 "누가 눌렀나"만 남긴다.
//!
//! - 이름 규칙 `normalize_worker_name` = normalizeWorkerName(lib/worker.ts:30-43): JS `trim()` → 빈 값 거절 →
//!   `/\p{C}/u` 거절 → 코드포인트 20개 초과 거절. 거절 문장은 TS 와 글자 그대로 같다.
//! - 쿠키 `kaibra_worker` 는 Next(`cookies()`, @edge-runtime/cookies)와 **같은 바이트**로 읽고 쓴다 —
//!   값은 encodeURIComponent, 읽을 때 decodeURIComponent(실패한 쌍은 무시), 같은 이름이 여럿이면 마지막 것.
//!   Set-Cookie 속성 순서도 Next 와 같다(Path · Expires · Max-Age · HttpOnly · SameSite=lax).
//! - 시각은 JS `toISOString()` 모양(밀리초 3자리 + Z) — access_log.at 을 Node 가 쓴 줄과 같은 형식으로 남긴다.

use axum::http::header::COOKIE;
use axum::http::{HeaderMap, HeaderValue};
use jiff::Timestamp;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};

use crate::unicode_other::is_other;

/// lib/worker.ts WORKER_COOKIE
pub const WORKER_COOKIE: &str = "kaibra_worker";
/// lib/worker.ts WORKER_COOKIE_MAX_AGE — 5년(초)
pub const WORKER_COOKIE_MAX_AGE: i64 = 60 * 60 * 24 * 365 * 5;
/// lib/worker.ts WORKER_NAME_MAX
pub const WORKER_NAME_MAX: usize = 20;
/// 쿠키 이름이 없을 때 access_log 처리자 — app/api/drafts/review/route.ts:59 와 같은 말
pub const NO_NAME: &str = "(이름 없음)";
/// normalizeWorkerName 이 문자열이 아닌 입력에 주는 사유
pub const NAME_NOT_TEXT: &str = "이름은 글자로 보내야 합니다";

/// JS `String.prototype.trim` 이 지우는 글자(WhiteSpace + LineTerminator, ECMA-262 §12.2·12.3).
/// Rust `str::trim` 과 다르다 — JS 는 U+FEFF 를 지우고 U+0085 는 남긴다.
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'
            | '\u{A}'
            | '\u{B}'
            | '\u{C}'
            | '\u{D}'
            | '\u{20}'
            | '\u{A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// JS `trim()`
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// normalizeWorkerName(문자열 입력) — 통과면 정리된 이름, 거절이면 TS 와 같은 사유 문장.
/// 문자열이 아닌 입력의 거절("이름은 글자로 보내야 합니다")은 JSON 을 받는 쪽(session)이 한다.
pub fn normalize_worker_name(raw: &str) -> Result<String, String> {
    let name = js_trim(raw);
    if name.is_empty() {
        return Err("이름을 입력하십시오 — 빈 값은 저장하지 않습니다".to_string());
    }
    if name.chars().any(is_other) {
        return Err("이름에 제어문자가 들어 있습니다 — 눈에 보이는 글자만 씁니다".to_string());
    }
    let length = name.chars().count();
    if length > WORKER_NAME_MAX {
        return Err(format!(
            "이름은 {WORKER_NAME_MAX}자 이하여야 합니다 — 지금 {length}자입니다"
        ));
    }
    Ok(name.to_string())
}

/// workerNameFromCookie — 규칙을 못 지키는 값은 이름이 없는 것으로 친다.
pub fn worker_name_from_value(raw: Option<&str>) -> Option<String> {
    normalize_worker_name(raw.unwrap_or("")).ok()
}

/// JS `decodeURIComponent` — 잘못된 `%` 나 UTF-8 이 아닌 바이트열이면 None(JS 는 URIError).
/// 퍼센트 바이트와 그대로 둔 글자를 한 버퍼에 모아 UTF-8 로 읽는다: 그대로 둔 글자는 언제나 완결된 UTF-8 이라
/// 퍼센트로 시작한 불완전 수열을 채울 수 없고, 따라서 JS 가 던지는 경우와 정확히 같은 경우에 실패한다.
pub fn decode_uri_component(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            let text = std::str::from_utf8(hex).ok()?;
            if !text.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u8::from_str_radix(text, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// JS `encodeURIComponent` 가 그대로 두는 글자: 영숫자와 `- _ . ! ~ * ' ( )`
const URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

/// JS `encodeURIComponent`(대문자 16진)
pub fn encode_uri_component(s: &str) -> String {
    utf8_percent_encode(s, URI_COMPONENT).to_string()
}

/// Next `RequestCookies`(parseCookie) 와 같은 규칙으로 쿠키 하나를 읽는다.
/// Cookie 헤더가 여럿이면(HTTP/2) `; ` 로 이어 붙인 한 줄로 본다. 헤더 바이트는 Node 처럼 latin1 로 읽는다.
pub fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    let joined = headers
        .get_all(COOKIE)
        .iter()
        .map(|v| v.as_bytes().iter().map(|&b| b as char).collect::<String>())
        .collect::<Vec<_>>()
        .join("; ");
    let mut found: Option<String> = None;
    // `split(/; */)` — 세미콜론 뒤의 공백만 먹는다(맨 앞 조각의 앞 공백은 남는다).
    for (index, piece) in joined.split(';').enumerate() {
        let pair = if index == 0 {
            piece
        } else {
            piece.trim_start_matches(' ')
        };
        if pair.is_empty() {
            continue;
        }
        let (key, value) = match pair.find('=') {
            Some(at) => (&pair[..at], &pair[at + 1..]),
            None => (pair, "true"),
        };
        if key != name {
            continue;
        }
        // decodeURIComponent 가 던지면 그 쌍만 건너뛴다(앞서 읽은 값은 남는다).
        if let Some(decoded) = decode_uri_component(value) {
            found = Some(decoded);
        }
    }
    found
}

/// 요청 쿠키의 작업자 이름(규칙을 못 지키면 None).
pub fn worker_name(headers: &HeaderMap) -> Option<String> {
    worker_name_from_value(cookie_value(headers, WORKER_COOKIE).as_deref())
}

/// Next `cookies().set(WORKER_COOKIE, name, { httpOnly, sameSite: "lax", path: "/", maxAge })` 가 만드는 Set-Cookie.
pub fn worker_set_cookie(name: &str, now: Timestamp) -> Result<HeaderValue, String> {
    let expires = now
        .checked_add(jiff::SignedDuration::from_secs(WORKER_COOKIE_MAX_AGE))
        .map_err(|e| format!("쿠키 만료 시각 계산 실패: {e}"))?;
    let value = format!(
        "{WORKER_COOKIE}={}; Path=/; Expires={}; Max-Age={WORKER_COOKIE_MAX_AGE}; HttpOnly; SameSite=lax",
        encode_uri_component(name),
        http_date(expires)
    );
    HeaderValue::from_str(&value).map_err(|e| format!("Set-Cookie 생성 실패: {e}"))
}

/// JS `Date.prototype.toUTCString()` — "Wed, 24 Sep 2031 05:00:00 GMT"
pub fn http_date(t: Timestamp) -> String {
    t.strftime("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

/// JS `Date.prototype.toISOString()` — "2026-09-24T05:00:00.123Z"
pub fn iso(t: Timestamp) -> String {
    t.strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// 지금 — JS toISOString 모양
pub fn now_iso() -> String {
    iso(Timestamp::now())
}
