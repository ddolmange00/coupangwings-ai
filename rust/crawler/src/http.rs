//! common.py 의 `create_session()`·`AntiBlock` 과 requests/urllib3 동작을 옮긴 HTTP 세션.
//!
//! * 헤더: requests 기본 헤더(User-Agent·Accept-Encoding·Accept·Connection) 위에
//!   `AntiBlock.get_headers()` 를 덮어쓴 순서 그대로 보낸다. 세션 헤더 갱신과 요청별 헤더
//!   병합도 requests 규칙(같은 키는 자리 유지, 새 키는 뒤에)을 따른다.
//! * 재시도: urllib3 `Retry(total=2, connect=2, read=1, status=1, backoff_factor=0.7,
//!   status_forcelist=(429,500,502,503,504), respect_retry_after_header=True)`.
//! * 쿠키: 세션 단위 쿠키 저장소, 리다이렉트 최대 30회(requests 기본).
//! * 본문 해석: requests `Response.text` 의 charset 규칙(헤더 charset → text/* 는 ISO-8859-1 →
//!   application/json 은 utf-8 → 그 밖은 UTF-8).
//! * 시간 제한: requests 의 `timeout=t` 는 연결·읽기 간격 각 t초다. reqwest 차단형 클라이언트는
//!   읽기 간격 제한이 없어 요청 전체 t초로 건다. 요청 시간과 재시도 대기(Retry-After 포함)는
//!   실행 전체 예산([`crate::budget`]) 안으로 자르고, 못 마치면 기다리지 않고 실패한다.
//! * 리다이렉트 30회 초과는 재시도하지 않고 곧바로 실패한다 (requests TooManyRedirects).

use std::fmt;
use std::fmt::Write as _;
use std::time::Duration;

use reqwest::StatusCode;
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;

use crate::{budget, useragent};

pub const ACCEPT: &str = "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8";
pub const ACCEPT_LANGUAGE: &str = "ko-KR,ko;q=0.9,en-US;q=0.7,en;q=0.6";

const RETRY_STATUS_FORCELIST: [u16; 5] = [429, 500, 502, 503, 504];
const RETRY_AFTER_STATUS_CODES: [u16; 3] = [413, 429, 503];
const BACKOFF_FACTOR: f64 = 0.7;
const BACKOFF_MAX_SECONDS: f64 = 120.0;
/// requests `Session.max_redirects`.
const MAX_REDIRECTS: usize = 30;

pub type Headers = Vec<(String, String)>;

/// `AntiBlock.get_headers(referer)`
pub fn anti_block_headers(referer: &str) -> Headers {
    let mut headers: Headers = vec![
        ("User-Agent".into(), useragent::anti_block_random().into()),
        ("Accept".into(), ACCEPT.into()),
        ("Accept-Language".into(), ACCEPT_LANGUAGE.into()),
        ("Cache-Control".into(), "no-cache".into()),
    ];
    if !referer.is_empty() {
        headers.push(("Referer".into(), referer.into()));
    }
    headers
}

/// `AntiBlock.human_delay(min, max)` — `time.sleep(random.uniform(min, max))`.
pub fn human_delay(min_seconds: f64, max_seconds: f64) {
    std::thread::sleep(Duration::from_secs_f64(rand::random_range(min_seconds..max_seconds)));
}

/// requests `CaseInsensitiveDict.update` — 같은 키는 자리를 지키며 값만 바꾸고 새 키는 뒤에 붙인다.
pub fn merge_headers(base: &mut Headers, update: &[(String, String)]) {
    for (name, value) in update {
        match base.iter_mut().find(|(existing, _)| existing.eq_ignore_ascii_case(name)) {
            Some(slot) => slot.1 = value.clone(),
            None => base.push((name.clone(), value.clone())),
        }
    }
}

/// `urllib.parse.quote_plus` (safe 없음).
pub fn quote_plus(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for &byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || b"_.-~".contains(&byte) {
            out.push(byte as char);
        } else if byte == b' ' {
            out.push('+');
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// requests `params=` 인코딩 — `base?k=v&...` (urlencode + quote_plus).
pub fn build_url(base: &str, params: &[(&str, &str)]) -> String {
    let query = params
        .iter()
        .map(|(key, value)| format!("{}={}", quote_plus(key), quote_plus(value)))
        .collect::<Vec<_>>()
        .join("&");
    format!("{base}?{query}")
}

fn is_unreserved(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"-._~".contains(&byte)
}

/// f-string 으로 만든 URL 을 requests 가 보내는 모양으로 — urllib3 `parse_url` 의 허용 외 문자
/// 인코딩 + `requote_uri` 의 비예약 문자 복원.
pub fn requote_uri(uri: &str) -> String {
    const ALLOWED: &[u8] = b"-._~!$&'()*+,;=:@/?#";
    let bytes = uri.as_bytes();
    let is_hex_at = |index: usize| {
        bytes.get(index + 1).is_some_and(u8::is_ascii_hexdigit)
            && bytes.get(index + 2).is_some_and(u8::is_ascii_hexdigit)
    };
    let percent_count = bytes.iter().filter(|byte| **byte == b'%').count();
    let valid_percent = (0..bytes.len()).filter(|index| bytes[*index] == b'%' && is_hex_at(*index)).count();
    let keep_percent = percent_count == valid_percent;
    let mut out = String::with_capacity(uri.len());
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b'%' && keep_percent {
            let hex = &uri[index + 1..index + 3];
            let decoded = u8::from_str_radix(hex, 16).expect("검사한 16진 두 자리");
            if is_unreserved(decoded) {
                out.push(decoded as char);
            } else {
                out.push('%');
                out.push_str(&hex.to_ascii_uppercase());
            }
            index += 3;
            continue;
        }
        if byte.is_ascii_alphanumeric() || ALLOWED.contains(&byte) {
            out.push(byte as char);
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
        index += 1;
    }
    out
}

#[derive(Debug, Clone)]
pub enum HttpError {
    /// `raise_for_status()` 의 HTTPError — 상태 코드를 들고 있다.
    Status { code: u16, message: String },
    /// 연결·읽기 실패와 재시도 소진 (requests ConnectionError/RetryError — response 없음).
    Transport(String),
    /// 본문 해석 실패 (JSONDecodeError 등).
    Decode(String),
}

impl HttpError {
    pub fn status_code(&self) -> Option<u16> {
        match self {
            HttpError::Status { code, .. } => Some(*code),
            HttpError::Transport(_) | HttpError::Decode(_) => None,
        }
    }
}

impl fmt::Display for HttpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            HttpError::Status { message, .. } | HttpError::Transport(message) | HttpError::Decode(message) => {
                f.write_str(message)
            }
        }
    }
}

impl From<HttpError> for String {
    fn from(error: HttpError) -> String {
        error.to_string()
    }
}

pub struct Response {
    pub status: u16,
    pub url: String,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
}

impl Response {
    /// requests `raise_for_status()`.
    pub fn raise_for_status(&self) -> Result<(), HttpError> {
        let reason = StatusCode::from_u16(self.status)
            .ok()
            .and_then(|status| status.canonical_reason())
            .unwrap_or("");
        let kind = match self.status {
            400..=499 => "Client",
            500..=599 => "Server",
            _ => return Ok(()),
        };
        Err(HttpError::Status {
            code: self.status,
            message: format!("{} {kind} Error: {reason} for url: {}", self.status, self.url),
        })
    }

    /// requests `Response.text`.
    pub fn text(&self) -> String {
        decode_body(self.content_type.as_deref(), &self.body)
    }

    /// requests `Response.json()`.
    pub fn json(&self) -> Result<Value, HttpError> {
        serde_json::from_str(&self.text()).map_err(|error| HttpError::Decode(error.to_string()))
    }
}

fn charset_param(content_type: &str) -> Option<String> {
    content_type.split(';').skip(1).find_map(|param| {
        let (key, value) = param.split_once('=')?;
        key.trim()
            .eq_ignore_ascii_case("charset")
            .then(|| value.trim().trim_matches(|c| c == '\'' || c == '"').to_string())
    })
}

fn is_latin1_label(label: &str) -> bool {
    let normalized = label.trim().to_ascii_lowercase().replace('_', "-");
    matches!(
        normalized.as_str(),
        "iso-8859-1" | "iso8859-1" | "8859" | "cp819" | "latin" | "latin1" | "latin-1" | "l1" | "iso-ir-100"
    )
}

/// requests 의 `Response.text` 해석 규칙.
pub fn decode_body(content_type: Option<&str>, body: &[u8]) -> String {
    if body.is_empty() {
        return String::new();
    }
    let label = content_type.and_then(|value| {
        charset_param(value).or_else(|| {
            let media = value.split(';').next().unwrap_or_default().to_ascii_lowercase();
            if media.contains("text") {
                Some("ISO-8859-1".to_string())
            } else if media.contains("application/json") {
                Some("utf-8".to_string())
            } else {
                None
            }
        })
    });
    match label {
        Some(label) if is_latin1_label(&label) => body.iter().map(|byte| char::from(*byte)).collect(),
        Some(label) => match encoding_rs::Encoding::for_label(label.as_bytes()) {
            Some(encoding) => encoding.decode_without_bom_handling(body).0.into_owned(),
            None => String::from_utf8_lossy(body).into_owned(),
        },
        None => String::from_utf8_lossy(body).into_owned(),
    }
}

fn error_chain(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        let _ = write!(text, ": {cause}");
        source = cause.source();
    }
    text
}

fn pool_message(url: &str, cause: &str) -> String {
    let parsed = reqwest::Url::parse(url);
    let (scheme, host, port, path) = match &parsed {
        Ok(parsed) => (
            parsed.scheme().to_ascii_uppercase(),
            parsed.host_str().unwrap_or_default().to_string(),
            parsed.port_or_known_default().unwrap_or_default(),
            match parsed.query() {
                Some(query) => format!("{}?{query}", parsed.path()),
                None => parsed.path().to_string(),
            },
        ),
        Err(_) => ("HTTP".to_string(), String::new(), 0, url.to_string()),
    };
    format!("{scheme}ConnectionPool(host='{host}', port={port}): Max retries exceeded with url: {path} (Caused by {cause})")
}

/// urllib3 `Retry.get_backoff_time()` — 연속 오류 1회까지는 0초.
fn backoff_seconds(consecutive_errors: u32) -> f64 {
    if consecutive_errors <= 1 {
        return 0.0;
    }
    (BACKOFF_FACTOR * 2f64.powi(consecutive_errors as i32 - 1)).min(BACKOFF_MAX_SECONDS)
}

/// urllib3 `Retry.parse_retry_after()` — 초 정수 또는 HTTP 날짜.
fn retry_after_seconds(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if !trimmed.is_empty() && trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        return trimmed.parse::<f64>().ok();
    }
    let at = chrono::DateTime::parse_from_rfc2822(trimmed).ok()?;
    let seconds = (at.with_timezone(&chrono::Utc) - chrono::Utc::now()).num_milliseconds() as f64 / 1000.0;
    Some(seconds.max(0.0))
}

/// 재시도 전 대기 (Retry-After 또는 백오프). 남은 실행 예산 안에 끝낼 수 없으면 기다리지 않고 실패한다.
fn sleep_before_retry(wait_seconds: f64, url: &str) -> Result<(), HttpError> {
    let wanted = Duration::from_secs_f64(wait_seconds);
    if budget::cap(wanted) < wanted {
        return Err(HttpError::Transport(format!(
            "시간 예산 소진 — 재시도 대기 {wait_seconds:.1}초를 남은 실행 예산 안에 마칠 수 없어 중단했습니다: {url}"
        )));
    }
    std::thread::sleep(wanted);
    Ok(())
}

pub struct Session {
    client: Client,
    headers: Headers,
}

impl Session {
    /// common.py `create_session()`.
    pub fn new() -> Result<Session, HttpError> {
        let client = Client::builder()
            .cookie_store(true)
            .http1_title_case_headers()
            .redirect(reqwest::redirect::Policy::limited(MAX_REDIRECTS))
            .timeout(None::<Duration>)
            .build()
            .map_err(|error| HttpError::Transport(format!("HTTP 클라이언트 생성 실패: {}", error_chain(&error))))?;
        let mut headers: Headers = vec![
            ("User-Agent".into(), "python-requests/2.32.5".into()),
            ("Accept-Encoding".into(), "gzip, deflate".into()),
            ("Accept".into(), "*/*".into()),
            ("Connection".into(), "keep-alive".into()),
        ];
        merge_headers(&mut headers, &anti_block_headers(""));
        Ok(Session { client, headers })
    }

    pub fn headers(&self) -> &Headers {
        &self.headers
    }

    /// `session.headers.update(...)`
    pub fn update_headers(&mut self, update: &[(String, String)]) {
        merge_headers(&mut self.headers, update);
    }

    fn header_map(&self, request_headers: Option<&[(String, String)]>) -> Result<HeaderMap, HttpError> {
        let mut merged = self.headers.clone();
        if let Some(extra) = request_headers {
            merge_headers(&mut merged, extra);
        }
        let mut map = HeaderMap::new();
        for (name, value) in merged {
            let name = HeaderName::from_bytes(name.as_bytes())
                .map_err(|error| HttpError::Transport(format!("잘못된 헤더 이름 {name}: {error}")))?;
            let value = HeaderValue::from_str(&value)
                .map_err(|error| HttpError::Transport(format!("잘못된 헤더 값 {value}: {error}")))?;
            map.append(name, value);
        }
        Ok(map)
    }

    /// `session.get(url, headers=..., timeout=t)` + urllib3 재시도.
    pub fn get(
        &self,
        url: &str,
        request_headers: Option<&[(String, String)]>,
        timeout_seconds: u64,
    ) -> Result<Response, HttpError> {
        let headers = self.header_map(request_headers)?;
        let mut total: i32 = 2;
        let mut connect: i32 = 2;
        let mut read: i32 = 1;
        let mut status: i32 = 1;
        let mut consecutive_errors: u32 = 0;
        loop {
            // 요청 시간도 실행 전체 예산 안으로 자른다.
            let timeout = budget::cap(Duration::from_secs(timeout_seconds));
            if timeout.is_zero() {
                return Err(HttpError::Transport(format!("시간 예산 소진 — 요청을 보내지 않았습니다: {url}")));
            }
            let sent = self.client.get(url).headers(headers.clone()).timeout(timeout).send();
            match sent {
                Ok(response) => {
                    let code = response.status().as_u16();
                    let retry_after = response
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|value| value.to_str().ok())
                        .filter(|value| !value.is_empty())
                        .map(str::to_string);
                    let should_retry = total > 0
                        && ((retry_after.is_some() && RETRY_AFTER_STATUS_CODES.contains(&code))
                            || RETRY_STATUS_FORCELIST.contains(&code));
                    if should_retry {
                        total -= 1;
                        status -= 1;
                        consecutive_errors += 1;
                        if total < 0 || status < 0 {
                            return Err(HttpError::Transport(pool_message(
                                url,
                                &format!("ResponseError('too many {code} error responses')"),
                            )));
                        }
                        let wait = retry_after
                            .as_deref()
                            .and_then(retry_after_seconds)
                            .filter(|seconds| *seconds > 0.0)
                            .unwrap_or_else(|| backoff_seconds(consecutive_errors));
                        eprintln!("  [HTTP] {code} 응답 — {wait:.1}초 뒤 재시도: {url}");
                        sleep_before_retry(wait, url)?;
                        continue;
                    }
                    let final_url = response.url().to_string();
                    let content_type = response
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string);
                    let body = response
                        .bytes()
                        .map_err(|error| HttpError::Transport(pool_message(url, &error_chain(&error))))?;
                    return Ok(Response { status: code, url: final_url, content_type, body: body.to_vec() });
                }
                // requests TooManyRedirects — 재시도해도 같은 고리를 다시 도므로 곧바로 실패.
                Err(error) if error.is_redirect() => {
                    return Err(HttpError::Transport(format!(
                        "Exceeded {MAX_REDIRECTS} redirects. ({})",
                        error_chain(&error)
                    )));
                }
                Err(error) => {
                    total -= 1;
                    if error.is_connect() {
                        connect -= 1;
                    } else {
                        read -= 1;
                    }
                    consecutive_errors += 1;
                    let cause = error_chain(&error);
                    if total < 0 || connect < 0 || read < 0 {
                        return Err(HttpError::Transport(pool_message(url, &cause)));
                    }
                    let wait = backoff_seconds(consecutive_errors);
                    eprintln!("  [HTTP] 요청 실패 — {wait:.1}초 뒤 재시도: {cause}");
                    sleep_before_retry(wait, url)?;
                }
            }
        }
    }
}
