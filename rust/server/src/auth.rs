//! 동업자 접근 — ui/README.md E-2 (2026-09-24 목업 확정).
//!
//! **리스너가 둘이다.** Funnel(공개 https)로 들어온 요청과 대표님 기기(테일넷 serve·로컬)에서 온 요청은
//! 둘 다 127.0.0.1 에서 오므로 주소로는 가를 수 없다. 그래서 포트로 가른다.
//!
//! - 주인 포트(`PORT`, 기본 3000) — 로컬과 `tailscale serve`(테일넷 전용)만 가리킨다. 들어온 요청은 전부 주인.
//!   Funnel 이 잘못 이 포트를 가리키는 사고에 대비해 `Tailscale-Funnel-Request` 헤더가 붙은 요청은 거부한다.
//! - 공개 포트(`KAIBRA_PUBLIC_PORT`) — Funnel 이 가리키는 곳. 로그인한 동업자만 통과하고, 주인 전용 경로는 403.
//!   헤더(Tailscale-User-*)는 믿지 않고 지운다 — 공개 포트에서는 누구도 주인이 될 수 없다.
//!
//! 저장소는 `KAIBRA_DATA_DIR/auth.db` — Rust 가 스키마를 소유한다(sourcing.db 는 Node 소유라 건드리지 않는다).
//! 비밀번호는 argon2id(PHC 문자열)로만 저장하고, 세션·요청 토큰은 SHA-256 해시만 저장한다.
//! 모든 DB 작업(해시 계산 포함)은 spawn_blocking 에서 도는 연결 하나로 줄 세운다 — 사람 두 명이 쓰는 규모다.

// 실패 응답을 Err 로 바로 돌려주는 패턴(Response 는 크다) — 요청당 한 번이라 상자에 담을 이득이 없다.
#![allow(clippy::result_large_err)]

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use axum::body::{Body, Bytes};
use axum::extract::{Extension, Path, Query, Request, State};
use axum::http::header::{COOKIE, HOST, LOCATION, ORIGIN, SET_COOKIE, USER_AGENT};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use jiff::Timestamp;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::unicode_other::is_other;
use crate::worker::{self, encode_uri_component, js_trim, normalize_worker_name};
use crate::{AppState, fail, json_bytes};

pub const SESSION_COOKIE: &str = "ddolx_session";
pub const REQUEST_COOKIE: &str = "ddolx_request";
/// 주인의 표시 이름(작업자 이름 쿠키가 없을 때) — 동업자는 이 이름을 쓸 수 없다.
pub const OWNER_NAME: &str = "대표";

const SESSION_TTL: i64 = 30 * 24 * 3600;
const REQUEST_TTL: i64 = 7 * 24 * 3600;
/// 로그인·가입 요청 제한 창과 횟수 — 같은 IP 10분 5회
const WINDOW: i64 = 600;
const MAX_TRIES: i64 = 5;
/// 거절된 IP 의 재요청 금지 시간
const REJECT_COOLDOWN: i64 = 24 * 3600;
/// 승인 대기 요청 상한(공개 주소에 요청이 쌓이는 것을 막는다)
const PENDING_CAP: i64 = 20;
/// 세션 last_seen 을 이 간격보다 자주 쓰지 않는다
const SEEN_EVERY: i64 = 300;
const NAME_MIN: usize = 2;
const NAME_MAX: usize = 12;
const PASSWORD_MIN: usize = 8;
const PASSWORD_MAX: usize = 128;
const NOTE_MAX: usize = 40;
const RESERVED: &[&str] = &["대표", "주인", "관리자", "admin", "owner", "root"];

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS auth_user(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'partner',
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  req_ip TEXT NOT NULL DEFAULT '',
  req_ua TEXT NOT NULL DEFAULT '',
  req_token_hash TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_user_live_name ON auth_user(name_key)
  WHERE status IN ('pending', 'active', 'blocked');
CREATE INDEX IF NOT EXISTS auth_user_req_token ON auth_user(req_token_hash);
CREATE TABLE IF NOT EXISTS auth_session(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  ua TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS auth_session_user ON auth_session(user_id);
CREATE TABLE IF NOT EXISTS auth_attempt(
  id INTEGER PRIMARY KEY,
  ip TEXT NOT NULL,
  kind TEXT NOT NULL,
  ok INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_attempt_ip ON auth_attempt(ip, kind, at);
CREATE TABLE IF NOT EXISTS auth_log(
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  who TEXT NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  ip TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
";

// ───────────────────────── 요청에 붙는 값 ─────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Listener {
    Owner,
    Public,
}

/// 이 요청을 보낸 사람. 가드가 모든 요청에 넣는다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Principal {
    Owner { name: String },
    Partner { id: i64, name: String },
    Anonymous,
}

impl Principal {
    pub fn role(&self) -> Option<&'static str> {
        match self {
            Principal::Owner { .. } => Some("owner"),
            Principal::Partner { .. } => Some("partner"),
            Principal::Anonymous => None,
        }
    }
    pub fn name(&self) -> Option<&str> {
        match self {
            Principal::Owner { name } | Principal::Partner { name, .. } => Some(name),
            Principal::Anonymous => None,
        }
    }
}

/// 접속 정보 — 기록·요청 화면에 쓴다.
#[derive(Clone, Debug)]
pub struct Client {
    pub ip: String,
    pub ua: String,
}

/// 가드가 쿠키를 지우기 전에 꺼내 둔 토큰(인증 핸들러만 쓴다).
#[derive(Clone, Debug, Default)]
pub struct Tokens {
    pub session: Option<String>,
    pub request: Option<String>,
}

// ───────────────────────── 저장소 ─────────────────────────

pub struct AuthDb {
    path: PathBuf,
    conn: Mutex<Option<Connection>>,
}

impl AuthDb {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            conn: Mutex::new(None),
        }
    }

    fn open(&self) -> Result<Connection, String> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(&self.path, flags)
            .map_err(|e| format!("{} 열기 실패: {e}", self.path.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| format!("busy_timeout 설정 실패: {e}"))?;
        let _: String = conn
            .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
            .map_err(|e| format!("journal_mode=WAL 설정 실패: {e}"))?;
        conn.execute_batch(SCHEMA)
            .map_err(|e| format!("로그인 저장소 표 만들기 실패: {e}"))?;
        Ok(conn)
    }

    /// 연결 하나로 `f` 를 블로킹 스레드에서 실행한다(한 번에 하나).
    pub async fn run<T, F>(self: &Arc<Self>, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let me = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let mut slot = me.conn.lock().unwrap_or_else(PoisonError::into_inner);
            if slot.is_none() {
                *slot = Some(me.open()?);
            }
            match slot.as_ref() {
                Some(conn) => f(conn),
                None => Err("로그인 저장소를 열지 못했습니다".to_string()),
            }
        })
        .await
        .map_err(|e| format!("로그인 저장소 작업이 중단됐습니다: {e}"))?
    }
}

fn db_err(e: rusqlite::Error) -> String {
    format!("로그인 저장소 오류: {e}")
}

// ───────────────────────── 비밀번호 · 토큰 ─────────────────────────

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| format!("난수를 만들지 못했습니다: {e}"))?;
    Ok(b)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// argon2id(기본 매개변수) PHC 문자열
pub fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::encode_b64(&random_bytes::<16>()?)
        .map_err(|e| format!("솔트 생성 실패: {e}"))?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("비밀번호 해시 실패: {e}"))
}

pub fn verify_password(password: &str, stored: &str) -> bool {
    match PasswordHash::new(stored) {
        Ok(h) => Argon2::default()
            .verify_password(password.as_bytes(), &h)
            .is_ok(),
        Err(_) => false,
    }
}

/// 없는 이름으로 로그인할 때도 같은 시간이 걸리게 대신 검증할 해시.
fn dummy_hash() -> &'static str {
    static H: OnceLock<String> = OnceLock::new();
    H.get_or_init(|| hash_password("ddolx-timing-dummy").unwrap_or_default())
}

fn new_token() -> Result<String, String> {
    Ok(hex(&random_bytes::<32>()?))
}

fn token_hash(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

fn now_s() -> i64 {
    Timestamp::now().as_second()
}

fn iso_s(sec: i64) -> String {
    Timestamp::from_second(sec)
        .map(worker::iso)
        .unwrap_or_default()
}

fn name_key(name: &str) -> String {
    name.to_lowercase()
}

// ───────────────────────── 쿠키 · 헤더 ─────────────────────────

fn set_cookie(name: &str, value: &str, max_age: i64) -> Result<HeaderValue, String> {
    // Lax: 카카오톡 등 바깥 링크로 들어올 때도 로그인이 유지된다. 쓰기의 교차 사이트 방어는 Origin 검사가 맡는다.
    HeaderValue::from_str(&format!(
        "{name}={value}; Path=/; Max-Age={max_age}; HttpOnly; Secure; SameSite=Lax"
    ))
    .map_err(|e| format!("Set-Cookie 생성 실패: {e}"))
}

fn clear_cookie(name: &str) -> Result<HeaderValue, String> {
    set_cookie(name, "", 0)
}

fn header_str(h: &HeaderMap, name: impl axum::http::header::AsHeaderName) -> Option<&str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

fn client_of(h: &HeaderMap, listener: Listener) -> Client {
    let ua: String = header_str(h, USER_AGENT).unwrap_or("").chars().take(200).collect();
    let ip = match listener {
        // 공개 포트는 Funnel 만 가리킨다 — Tailscale 이 붙인 X-Forwarded-For 의 마지막 값이 실제 접속 주소다
        // (앞 값은 클라이언트가 지어낼 수 있다).
        Listener::Public => h
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .rfind(|v| !v.is_empty())
            .unwrap_or("알 수 없음")
            .chars()
            .take(64)
            .collect(),
        Listener::Owner => {
            if h.contains_key("tailscale-user-login") {
                "Tailscale".to_string()
            } else {
                "로컬".to_string()
            }
        }
    };
    Client { ip, ua }
}

/// 쓰기 요청의 Origin 이 Host 와 같은가(없으면 브라우저 밖 요청 — 통과).
fn same_origin(h: &HeaderMap) -> bool {
    let Some(origin) = header_str(h, ORIGIN) else {
        return true;
    };
    let Some(host) = header_str(h, HOST) else {
        return false;
    };
    let authority = origin
        .split_once("://")
        .map(|(_, rest)| rest.trim_end_matches('/'))
        .unwrap_or("");
    !authority.is_empty() && authority.eq_ignore_ascii_case(host)
}

/// Cookie 헤더를 다시 쓴다 — 로그인 토큰은 뒤(Next·핸들러 기록)로 넘기지 않고, 작업자 이름은 로그인한 사람으로 고정한다.
fn rewrite_cookies(h: &mut HeaderMap, worker_name: Option<&str>) {
    let mut pairs: Vec<String> = h
        .get_all(COOKIE)
        .iter()
        .map(|v| v.as_bytes().iter().map(|&b| b as char).collect::<String>())
        .flat_map(|line| {
            line.split(';')
                .map(|p| p.trim().to_string())
                .collect::<Vec<_>>()
        })
        .filter(|p| !p.is_empty())
        .filter(|p| {
            let key = p.split('=').next().unwrap_or("");
            key != worker::WORKER_COOKIE && key != SESSION_COOKIE && key != REQUEST_COOKIE
        })
        .collect();
    if let Some(name) = worker_name {
        pairs.push(format!(
            "{}={}",
            worker::WORKER_COOKIE,
            encode_uri_component(name)
        ));
    }
    h.remove(COOKIE);
    if pairs.is_empty() {
        return;
    }
    // Latin-1 로 읽은 값을 그대로 되돌린다(바이트 보존).
    let bytes: Vec<u8> = pairs.join("; ").chars().map(|c| c as u32 as u8).collect();
    if let Ok(v) = HeaderValue::from_bytes(&bytes) {
        h.insert(COOKIE, v);
    }
}

// ───────────────────────── 경로 분류 ─────────────────────────

#[derive(Debug, PartialEq, Eq)]
enum Class {
    /// 로그인 없이 — 로그인 화면(SPA)과 인증 API
    Open,
    /// 주인만
    OwnerOnly,
    /// 로그인한 사람
    Member,
}

fn under(path: &str, prefix: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

fn classify(method: &Method, path: &str) -> Class {
    let read = *method == Method::GET || *method == Method::HEAD;
    if under(path, "/api/v2/auth") || under(path, "/v2") || path == "/favicon.ico" {
        return Class::Open;
    }
    if under(path, "/api/v2/people")
        || under(path, "/api/v2/activity")
        || under(path, "/api/v2/security")
        || under(path, "/api/v2/session")
        // S14 연결·키(읽기도) — 키 상태·데이터 경로·목표는 주인만
        || under(path, "/api/v2/settings")
        || under(path, "/settings")
        || under(path, "/api/config")
        || (under(path, "/api/settings") && !read)
        // 2단계 에이전트 쓰기·작업 큐. 주인 포트(127.0.0.1)는 가드를 타지 않는다.
        || under(path, "/api/v2/agent")
        || under(path, "/api/v2/register/check")
        || (under(path, "/api/v2/drafts/shortlist") && !read)
        || (!read && (path.contains("/exact-offers") || path.contains("/reprice") || path.contains("/auto-drop")))
    {
        return Class::OwnerOnly;
    }
    Class::Member
}

fn is_api(path: &str) -> bool {
    under(path, "/api")
}

fn redirect(to: &'static str) -> Response {
    let mut resp = Response::new(Body::empty());
    *resp.status_mut() = StatusCode::SEE_OTHER;
    resp.headers_mut()
        .insert(LOCATION, HeaderValue::from_static(to));
    resp
}

fn need_login(method: &Method, path: &str) -> Response {
    if !is_api(path) && (*method == Method::GET || *method == Method::HEAD) {
        return redirect("/v2/login");
    }
    json_bytes(
        StatusCode::UNAUTHORIZED,
        json!({ "ok": false, "reason": "로그인이 필요합니다", "login": true })
            .to_string()
            .into_bytes(),
    )
}

fn owner_only(method: &Method, path: &str) -> Response {
    if !is_api(path) && (*method == Method::GET || *method == Method::HEAD) {
        return redirect("/v2/denied");
    }
    fail(
        StatusCode::FORBIDDEN,
        "대표님(주인) 전용입니다 — 설정·작업 기록·계정 관리는 동업자 계정으로 열 수 없습니다",
    )
}

// ───────────────────────── 가드 ─────────────────────────

fn tokens_of(h: &HeaderMap) -> Tokens {
    Tokens {
        session: worker::cookie_value(h, SESSION_COOKIE).filter(|v| !v.is_empty()),
        request: worker::cookie_value(h, REQUEST_COOKIE).filter(|v| !v.is_empty()),
    }
}

/// 주인 포트 — 로컬·테일넷만. 들어온 요청은 주인이다.
pub async fn owner_guard(mut req: Request, next: Next) -> Response {
    if req.headers().contains_key("tailscale-funnel-request") {
        return fail(
            StatusCode::FORBIDDEN,
            "주인 포트에 공개 주소(Funnel) 요청이 들어왔습니다 — Funnel 은 공개 포트(KAIBRA_PUBLIC_PORT)만 가리키게 하십시오",
        );
    }
    let name = worker::worker_name(req.headers()).unwrap_or_else(|| OWNER_NAME.to_string());
    let client = client_of(req.headers(), Listener::Owner);
    let tokens = tokens_of(req.headers());
    let ext = req.extensions_mut();
    ext.insert(Principal::Owner { name });
    ext.insert(client);
    ext.insert(tokens);
    ext.insert(Listener::Owner);
    next.run(req).await
}

/// 공개 포트 — 로그인한 동업자만, 주인 전용 경로는 막는다.
pub async fn public_guard(State(st): State<AppState>, mut req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    for h in [
        "tailscale-user-login",
        "tailscale-user-name",
        "tailscale-user-profile-pic",
    ] {
        req.headers_mut().remove(h);
    }
    if method != Method::GET && method != Method::HEAD && !same_origin(req.headers()) {
        return fail(
            StatusCode::FORBIDDEN,
            "다른 사이트에서 보낸 쓰기 요청은 받지 않습니다",
        );
    }
    let client = client_of(req.headers(), Listener::Public);
    let tokens = tokens_of(req.headers());
    let principal = match &tokens.session {
        None => Principal::Anonymous,
        Some(token) => match session_principal(&st, token.clone(), client.clone()).await {
            Ok(p) => p,
            Err(e) => {
                return fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    &format!("로그인 상태를 확인하지 못했습니다 — {e}"),
                );
            }
        },
    };
    match classify(&method, &path) {
        Class::Open => {}
        Class::OwnerOnly => return owner_only(&method, &path),
        Class::Member => {
            if principal == Principal::Anonymous {
                return need_login(&method, &path);
            }
        }
    }
    rewrite_cookies(req.headers_mut(), principal.name());
    let ext = req.extensions_mut();
    ext.insert(principal);
    ext.insert(client);
    ext.insert(tokens);
    ext.insert(Listener::Public);
    next.run(req).await
}

async fn session_principal(st: &AppState, token: String, client: Client) -> Result<Principal, String> {
    let hash = token_hash(&token);
    st.auth
        .run(move |conn| {
            let now = now_s();
            let row = conn
                .query_row(
                    "SELECT s.user_id, s.expires_at, s.last_seen_at, u.name, u.status
                       FROM auth_session s JOIN auth_user u ON u.id = s.user_id
                      WHERE s.token_hash = ?1",
                    [&hash],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    },
                )
                .optional()
                .map_err(db_err)?;
            let Some((user_id, expires, seen, name, status)) = row else {
                return Ok(Principal::Anonymous);
            };
            if expires <= now || status != "active" {
                conn.execute("DELETE FROM auth_session WHERE token_hash = ?1", [&hash])
                    .map_err(db_err)?;
                return Ok(Principal::Anonymous);
            }
            if now - seen >= SEEN_EVERY {
                conn.execute(
                    "UPDATE auth_session SET last_seen_at = ?1, ip = ?2, ua = ?3 WHERE token_hash = ?4",
                    params![now, client.ip, client.ua, hash],
                )
                .map_err(db_err)?;
            }
            Ok(Principal::Partner { id: user_id, name })
        })
        .await
}

// ───────────────────────── 공통 ─────────────────────────

fn log(conn: &Connection, who: &str, role: &str, kind: &str, action: &str, target: &str, ip: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO auth_log(at, who, role, kind, action, target, ip) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![now_s(), who, role, kind, action, target, ip],
    )
    .map(|_| ())
    .map_err(db_err)
}

fn attempt(conn: &Connection, ip: &str, kind: &str, ok: bool) -> Result<(), String> {
    conn.execute(
        "INSERT INTO auth_attempt(ip, kind, ok, at) VALUES (?1, ?2, ?3, ?4)",
        params![ip, kind, ok as i64, now_s()],
    )
    .map(|_| ())
    .map_err(db_err)
}

/// 창 안의 시도(실패만 또는 전부) — (횟수, 가장 이른 시각)
fn recent_tries(conn: &Connection, ip: &str, kind: &str, failures_only: bool) -> Result<(i64, Option<i64>), String> {
    let since = now_s() - WINDOW;
    let sql = if failures_only {
        "SELECT count(*), min(at) FROM auth_attempt WHERE ip = ?1 AND kind = ?2 AND at > ?3 AND ok = 0"
    } else {
        "SELECT count(*), min(at) FROM auth_attempt WHERE ip = ?1 AND kind = ?2 AND at > ?3"
    };
    conn.query_row(sql, params![ip, kind, since], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_err)
}

fn locked_reason(first: Option<i64>) -> String {
    let until = first.unwrap_or_else(now_s) + WINDOW;
    let minutes = ((until - now_s()).max(1) + 59) / 60;
    format!("{MAX_TRIES}번 틀려서 이 기기는 10분 동안 잠겼습니다 · {minutes}분 뒤 다시 시도하십시오")
}

fn parse_body(body: &Bytes) -> Result<Value, Response> {
    serde_json::from_slice::<Value>(body)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| fail(StatusCode::BAD_REQUEST, "JSON 객체 본문이 필요합니다"))
}

fn text_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn with_cookies(mut resp: Response, cookies: Vec<HeaderValue>) -> Response {
    for c in cookies {
        resp.headers_mut().append(SET_COOKIE, c);
    }
    resp
}

fn ok_json(v: Value) -> Response {
    json_bytes(StatusCode::OK, v.to_string().into_bytes())
}

/// 핸들러 안에서 쓰는 결과 — 실패는 이미 만든 응답.
type Handled = Result<Response, Response>;

fn unwrap(r: Handled) -> Response {
    r.unwrap_or_else(|e| e)
}

fn store_fail(e: String) -> Response {
    fail(StatusCode::SERVICE_UNAVAILABLE, &e)
}

fn require_owner(p: &Principal) -> Result<(), Response> {
    match p {
        Principal::Owner { .. } => Ok(()),
        _ => Err(fail(
            StatusCode::FORBIDDEN,
            "대표님(주인) 전용입니다 — 설정·작업 기록·계정 관리는 동업자 계정으로 열 수 없습니다",
        )),
    }
}

// ───────────────────────── 인증 API ─────────────────────────

/// GET /api/v2/auth/me — 지금 누구인가. 주인에게는 대기 중 가입 요청 수(상단 알림)를 함께 싣는다(동업자·로그인 전은 null).
pub async fn me(State(st): State<AppState>, Extension(p): Extension<Principal>) -> Response {
    let pending = match &p {
        Principal::Owner { .. } => match st
            .auth
            .run(|conn| {
                conn.query_row("SELECT count(*) FROM auth_user WHERE status = 'pending'", [], |r| {
                    r.get::<_, i64>(0)
                })
                .map_err(db_err)
            })
            .await
        {
            Ok(n) => Some(n),
            Err(e) => return store_fail(e),
        },
        _ => None,
    };
    ok_json(json!({
        "ok": true,
        "asOf": worker::now_iso(),
        "role": p.role(),
        "name": p.name(),
        "pendingRequests": pending,
    }))
}

/// POST /api/v2/auth/login `{ name, password }`
pub async fn login(
    State(st): State<AppState>,
    Extension(client): Extension<Client>,
    body: Bytes,
) -> Response {
    unwrap(login_inner(st, client, body).await)
}

enum LoginOutcome {
    Locked(String),
    Wrong(String),
    Pending,
    Blocked,
    Ok { token: String, name: String },
}

async fn login_inner(st: AppState, client: Client, body: Bytes) -> Handled {
    let v = parse_body(&body)?;
    let name = text_field(&v, "name").map(|s| js_trim(s).to_string()).unwrap_or_default();
    let password = text_field(&v, "password").unwrap_or("").to_string();
    if name.is_empty() {
        return Err(fail(StatusCode::BAD_REQUEST, "이름을 입력해 주십시오"));
    }
    if password.is_empty() {
        return Err(fail(StatusCode::BAD_REQUEST, "비밀번호를 입력해 주십시오"));
    }
    let outcome = st
        .auth
        .run(move |conn| {
            let (fails, first) = recent_tries(conn, &client.ip, "login", true)?;
            if fails >= MAX_TRIES {
                return Ok(LoginOutcome::Locked(locked_reason(first)));
            }
            let row = conn
                .query_row(
                    "SELECT id, name, pw_hash, status FROM auth_user
                      WHERE name_key = ?1 AND status IN ('pending', 'active', 'blocked')",
                    [name_key(&name)],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
                )
                .optional()
                .map_err(db_err)?;
            let verified = match &row {
                Some((_, _, hash, _)) => verify_password(&password, hash),
                None => {
                    let _ = verify_password(&password, dummy_hash());
                    false
                }
            };
            let Some((id, real_name, _, status)) = row.filter(|_| verified) else {
                attempt(conn, &client.ip, "login", false)?;
                log(conn, &name, "partner", "login", "로그인 실패", "", &client.ip)?;
                let left = MAX_TRIES - (fails + 1);
                if left <= 0 {
                    log(conn, &name, "partner", "login", "로그인 실패 5회 → 10분 잠김", "", &client.ip)?;
                    let (_, first) = recent_tries(conn, &client.ip, "login", true)?;
                    return Ok(LoginOutcome::Locked(locked_reason(first)));
                }
                return Ok(LoginOutcome::Wrong(format!(
                    "이름 또는 비밀번호가 맞지 않습니다 · 남은 시도 {left}번"
                )));
            };
            match status.as_str() {
                "pending" => return Ok(LoginOutcome::Pending),
                "blocked" => {
                    log(conn, &real_name, "partner", "login", "차단된 계정 로그인 시도", "", &client.ip)?;
                    return Ok(LoginOutcome::Blocked);
                }
                _ => {}
            }
            let token = new_token()?;
            let now = now_s();
            conn.execute(
                "INSERT INTO auth_session(token_hash, user_id, created_at, last_seen_at, expires_at, ip, ua)
                 VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6)",
                params![token_hash(&token), id, now, now + SESSION_TTL, client.ip, client.ua],
            )
            .map_err(db_err)?;
            // 성공하면 이 IP 의 실패 기록을 지운다 — 오타 몇 번으로 다음 로그인이 잠기지 않게.
            conn.execute(
                "DELETE FROM auth_attempt WHERE ip = ?1 AND kind = 'login' AND ok = 0",
                [&client.ip],
            )
            .map_err(db_err)?;
            log(conn, &real_name, "partner", "login", "로그인 성공", "", &client.ip)?;
            Ok(LoginOutcome::Ok { token, name: real_name })
        })
        .await
        .map_err(store_fail)?;
    match outcome {
        LoginOutcome::Locked(reason) => Err(fail(StatusCode::TOO_MANY_REQUESTS, &reason)),
        LoginOutcome::Wrong(reason) => Err(fail(StatusCode::UNAUTHORIZED, &reason)),
        LoginOutcome::Pending => Err(fail(
            StatusCode::FORBIDDEN,
            "아직 대표님 승인 전입니다 — 승인되면 들어올 수 있습니다",
        )),
        LoginOutcome::Blocked => Err(fail(
            StatusCode::FORBIDDEN,
            "차단된 계정입니다 — 대표님께 문의하십시오",
        )),
        LoginOutcome::Ok { token, name } => {
            let cookie = set_cookie(SESSION_COOKIE, &token, SESSION_TTL)
                .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
            Ok(with_cookies(
                ok_json(json!({ "ok": true, "asOf": worker::now_iso(), "name": name, "role": "partner" })),
                vec![cookie],
            ))
        }
    }
}

/// POST /api/v2/auth/logout — 이 기기의 세션만 지운다.
pub async fn logout(
    State(st): State<AppState>,
    Extension(tokens): Extension<Tokens>,
    Extension(client): Extension<Client>,
) -> Response {
    if let Some(token) = tokens.session {
        let hash = token_hash(&token);
        let r = st
            .auth
            .run(move |conn| {
                let who: Option<String> = conn
                    .query_row(
                        "SELECT u.name FROM auth_session s JOIN auth_user u ON u.id = s.user_id WHERE s.token_hash = ?1",
                        [&hash],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(db_err)?;
                conn.execute("DELETE FROM auth_session WHERE token_hash = ?1", [&hash])
                    .map_err(db_err)?;
                if let Some(who) = who {
                    log(conn, &who, "partner", "login", "로그아웃", "", &client.ip)?;
                }
                Ok(())
            })
            .await;
        if let Err(e) = r {
            return store_fail(e);
        }
    }
    let cookie = match clear_cookie(SESSION_COOKIE) {
        Ok(c) => c,
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    with_cookies(ok_json(json!({ "ok": true, "asOf": worker::now_iso() })), vec![cookie])
}

fn validate_request(v: &Value) -> Result<(String, String, String), String> {
    let raw = text_field(v, "name").ok_or("이름은 글자로 보내야 합니다")?;
    let name = normalize_worker_name(raw)?;
    let length = name.chars().count();
    if !(NAME_MIN..=NAME_MAX).contains(&length) {
        return Err(format!("이름은 {NAME_MIN}~{NAME_MAX}자로 적어 주십시오 — 지금 {length}자입니다"));
    }
    if RESERVED.iter().any(|r| name_key(r) == name_key(&name)) {
        return Err("쓸 수 없는 이름입니다 — 다른 이름을 적어 주십시오".to_string());
    }
    let password = text_field(v, "password").ok_or("비밀번호는 글자로 보내야 합니다")?;
    let plen = password.chars().count();
    if plen < PASSWORD_MIN {
        return Err(format!("비밀번호는 {PASSWORD_MIN}자 이상이어야 합니다"));
    }
    if plen > PASSWORD_MAX {
        return Err(format!("비밀번호는 {PASSWORD_MAX}자 이하여야 합니다"));
    }
    let note = js_trim(text_field(v, "note").unwrap_or("")).to_string();
    if note.chars().count() > NOTE_MAX {
        return Err(format!("한마디는 {NOTE_MAX}자 이하로 적어 주십시오"));
    }
    if note.chars().any(is_other) {
        return Err("한마디에 제어문자가 들어 있습니다".to_string());
    }
    Ok((name, password.to_string(), note))
}

enum RequestOutcome {
    Refused(StatusCode, String),
    Sent { token: String, name: String, at: i64 },
}

fn signup_open(conn: &Connection) -> Result<bool, String> {
    let v: Option<String> = conn
        .query_row("SELECT value FROM auth_setting WHERE key = 'signup_open'", [], |r| r.get(0))
        .optional()
        .map_err(db_err)?;
    Ok(v.as_deref() != Some("0"))
}

/// POST /api/v2/auth/requests `{ name, password, note }` — 가입 요청(승인 대기)
pub async fn create_request(
    State(st): State<AppState>,
    Extension(client): Extension<Client>,
    body: Bytes,
) -> Response {
    unwrap(create_request_inner(st, client, body).await)
}

async fn create_request_inner(st: AppState, client: Client, body: Bytes) -> Handled {
    let v = parse_body(&body)?;
    let (name, password, note) =
        validate_request(&v).map_err(|e| fail(StatusCode::BAD_REQUEST, &e))?;
    let outcome = st
        .auth
        .run(move |conn| {
            if !signup_open(conn)? {
                return Ok(RequestOutcome::Refused(
                    StatusCode::FORBIDDEN,
                    "지금은 가입 요청을 받지 않습니다 — 대표님께 문의하십시오".to_string(),
                ));
            }
            let (tries, _) = recent_tries(conn, &client.ip, "signup", false)?;
            if tries >= MAX_TRIES {
                return Ok(RequestOutcome::Refused(
                    StatusCode::TOO_MANY_REQUESTS,
                    "요청을 너무 자주 보냈습니다 — 10분 뒤 다시 시도하십시오".to_string(),
                ));
            }
            let rejected: i64 = conn
                .query_row(
                    "SELECT count(*) FROM auth_user WHERE status = 'rejected' AND req_ip = ?1 AND decided_at > ?2",
                    params![client.ip, now_s() - REJECT_COOLDOWN],
                    |r| r.get(0),
                )
                .map_err(db_err)?;
            if rejected > 0 {
                return Ok(RequestOutcome::Refused(
                    StatusCode::TOO_MANY_REQUESTS,
                    "거절된 요청이 있어 24시간 동안 다시 보낼 수 없습니다".to_string(),
                ));
            }
            let pending: i64 = conn
                .query_row("SELECT count(*) FROM auth_user WHERE status = 'pending'", [], |r| r.get(0))
                .map_err(db_err)?;
            if pending >= PENDING_CAP {
                return Ok(RequestOutcome::Refused(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "승인을 기다리는 요청이 너무 많습니다 — 대표님께 문의하십시오".to_string(),
                ));
            }
            attempt(conn, &client.ip, "signup", true)?;
            let taken: i64 = conn
                .query_row(
                    "SELECT count(*) FROM auth_user WHERE name_key = ?1 AND status IN ('pending', 'active', 'blocked')",
                    [name_key(&name)],
                    |r| r.get(0),
                )
                .map_err(db_err)?;
            if taken > 0 {
                return Ok(RequestOutcome::Refused(
                    StatusCode::CONFLICT,
                    "이미 있는 이름입니다 — 다른 이름을 적어 주십시오".to_string(),
                ));
            }
            let hash = hash_password(&password)?;
            let token = new_token()?;
            let at = now_s();
            conn.execute(
                "INSERT INTO auth_user(name, name_key, pw_hash, status, note, req_ip, req_ua, req_token_hash, created_at)
                 VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8)",
                params![name, name_key(&name), hash, note, client.ip, client.ua, token_hash(&token), at],
            )
            .map_err(db_err)?;
            let target = if note.is_empty() { String::new() } else { format!("“{note}”") };
            log(conn, &name, "partner", "account", "가입 요청", &target, &client.ip)?;
            Ok(RequestOutcome::Sent { token, name, at })
        })
        .await
        .map_err(store_fail)?;
    match outcome {
        RequestOutcome::Refused(code, reason) => Err(fail(code, &reason)),
        RequestOutcome::Sent { token, name, at } => {
            let cookie = set_cookie(REQUEST_COOKIE, &token, REQUEST_TTL)
                .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
            Ok(with_cookies(
                ok_json(json!({
                    "ok": true,
                    "asOf": worker::now_iso(),
                    "status": "pending",
                    "name": name,
                    "sentAt": iso_s(at),
                })),
                vec![cookie],
            ))
        }
    }
}

enum MineOutcome {
    None,
    Status { status: String, name: String, note: String, sent: i64, session: Option<String> },
}

/// GET /api/v2/auth/requests/mine — 승인 대기 화면. 승인됐으면 이 자리에서 세션을 한 번 만들어 준다.
pub async fn my_request(
    State(st): State<AppState>,
    Extension(tokens): Extension<Tokens>,
    Extension(client): Extension<Client>,
) -> Response {
    let Some(token) = tokens.request else {
        return fail(StatusCode::NOT_FOUND, "이 기기에서 보낸 가입 요청이 없습니다");
    };
    let hash = token_hash(&token);
    let r = st
        .auth
        .run(move |conn| {
            let row = conn
                .query_row(
                    "SELECT id, name, note, status, created_at FROM auth_user WHERE req_token_hash = ?1",
                    [&hash],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, i64>(4)?)),
                )
                .optional()
                .map_err(db_err)?;
            let Some((id, name, note, status, sent)) = row else {
                return Ok(MineOutcome::None);
            };
            let mut session = None;
            if status == "active" {
                // 요청 토큰은 한 번만 세션으로 바꾼다.
                let token = new_token()?;
                let now = now_s();
                conn.execute(
                    "INSERT INTO auth_session(token_hash, user_id, created_at, last_seen_at, expires_at, ip, ua)
                     VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6)",
                    params![token_hash(&token), id, now, now + SESSION_TTL, client.ip, client.ua],
                )
                .map_err(db_err)?;
                conn.execute("UPDATE auth_user SET req_token_hash = NULL WHERE id = ?1", [id])
                    .map_err(db_err)?;
                log(conn, &name, "partner", "login", "승인 뒤 첫 입장", "", &client.ip)?;
                session = Some(token);
            }
            Ok(MineOutcome::Status { status, name, note, sent, session })
        })
        .await;
    match r {
        Err(e) => store_fail(e),
        Ok(MineOutcome::None) => with_cookies(
            fail(StatusCode::NOT_FOUND, "이 기기에서 보낸 가입 요청이 없습니다"),
            clear_cookie(REQUEST_COOKIE).into_iter().collect(),
        ),
        Ok(MineOutcome::Status { status, name, note, sent, session }) => {
            let mut cookies = Vec::new();
            if let Some(token) = &session {
                match set_cookie(SESSION_COOKIE, token, SESSION_TTL) {
                    Ok(c) => cookies.push(c),
                    Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e),
                }
            }
            if status != "pending" {
                cookies.extend(clear_cookie(REQUEST_COOKIE));
            }
            with_cookies(
                ok_json(json!({
                    "ok": true,
                    "asOf": worker::now_iso(),
                    "status": status,
                    "name": name,
                    "note": note,
                    "sentAt": iso_s(sent),
                    "entered": session.is_some(),
                })),
                cookies,
            )
        }
    }
}

/// DELETE /api/v2/auth/requests/mine — 대기 중인 요청 취소
pub async fn cancel_request(
    State(st): State<AppState>,
    Extension(tokens): Extension<Tokens>,
    Extension(client): Extension<Client>,
) -> Response {
    let Some(token) = tokens.request else {
        return fail(StatusCode::NOT_FOUND, "이 기기에서 보낸 가입 요청이 없습니다");
    };
    let hash = token_hash(&token);
    let r = st
        .auth
        .run(move |conn| {
            let name: Option<String> = conn
                .query_row(
                    "SELECT name FROM auth_user WHERE req_token_hash = ?1 AND status = 'pending'",
                    [&hash],
                    |r| r.get(0),
                )
                .optional()
                .map_err(db_err)?;
            if let Some(name) = &name {
                conn.execute(
                    "DELETE FROM auth_user WHERE req_token_hash = ?1 AND status = 'pending'",
                    [&hash],
                )
                .map_err(db_err)?;
                log(conn, name, "partner", "account", "가입 요청 취소", "", &client.ip)?;
            }
            Ok(name.is_some())
        })
        .await;
    let cookies: Vec<HeaderValue> = clear_cookie(REQUEST_COOKIE).into_iter().collect();
    match r {
        Err(e) => store_fail(e),
        Ok(false) => with_cookies(
            fail(StatusCode::CONFLICT, "취소할 대기 중 요청이 없습니다"),
            cookies,
        ),
        Ok(true) => with_cookies(ok_json(json!({ "ok": true, "asOf": worker::now_iso() })), cookies),
    }
}

// ───────────────────────── 주인 전용 ─────────────────────────

/// GET /api/v2/people — 가입 요청 + 계정
pub async fn people(State(st): State<AppState>, Extension(p): Extension<Principal>) -> Response {
    if let Err(r) = require_owner(&p) {
        return r;
    }
    let r = st
        .auth
        .run(|conn| {
            let now = now_s();
            let mut stmt = conn
                .prepare(
                    "SELECT id, name, note, req_ip, req_ua, created_at,
                            (SELECT count(*) FROM auth_attempt a
                              WHERE a.ip = u.req_ip AND a.kind = 'login' AND a.ok = 0 AND a.at > ?1)
                       FROM auth_user u WHERE status = 'pending' ORDER BY created_at",
                )
                .map_err(db_err)?;
            let requests = stmt
                .query_map([now - REJECT_COOLDOWN], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "note": r.get::<_, String>(2)?,
                        "ip": r.get::<_, String>(3)?,
                        "userAgent": r.get::<_, String>(4)?,
                        "requestedAt": iso_s(r.get::<_, i64>(5)?),
                        "loginFailures24h": r.get::<_, i64>(6)?,
                    }))
                })
                .map_err(db_err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_err)?;
            let mut stmt = conn
                .prepare(
                    "SELECT id, name, status, created_at, decided_at,
                            (SELECT max(last_seen_at) FROM auth_session s WHERE s.user_id = u.id),
                            (SELECT count(*) FROM auth_session s WHERE s.user_id = u.id AND s.expires_at > ?1),
                            (SELECT ua FROM auth_session s WHERE s.user_id = u.id ORDER BY last_seen_at DESC LIMIT 1)
                       FROM auth_user u WHERE status IN ('active', 'blocked') ORDER BY decided_at",
                )
                .map_err(db_err)?;
            let accounts = stmt
                .query_map([now], |r| {
                    Ok(json!({
                        "id": r.get::<_, i64>(0)?,
                        "name": r.get::<_, String>(1)?,
                        "role": "partner",
                        "status": r.get::<_, String>(2)?,
                        "requestedAt": iso_s(r.get::<_, i64>(3)?),
                        "decidedAt": r.get::<_, Option<i64>>(4)?.map(iso_s),
                        "lastSeenAt": r.get::<_, Option<i64>>(5)?.map(iso_s),
                        "sessions": r.get::<_, i64>(6)?,
                        "lastUserAgent": r.get::<_, Option<String>>(7)?,
                    }))
                })
                .map_err(db_err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_err)?;
            Ok((requests, accounts))
        })
        .await;
    match r {
        Err(e) => store_fail(e),
        Ok((requests, accounts)) => ok_json(json!({
            "ok": true,
            "asOf": worker::now_iso(),
            "owner": { "name": OWNER_NAME, "role": "owner", "login": "tailscale" },
            "requests": requests,
            "accounts": accounts,
        })),
    }
}

enum ActionOutcome {
    Missing,
    Conflict(String),
    Done(String),
}

/// POST /api/v2/people/{id}/{action} — approve · reject · logout-all · block · unblock
pub async fn people_action(
    State(st): State<AppState>,
    Extension(p): Extension<Principal>,
    Extension(client): Extension<Client>,
    Path((id, action)): Path<(i64, String)>,
) -> Response {
    if let Err(r) = require_owner(&p) {
        return r;
    }
    let (from, to, label): (&'static [&'static str], Option<&'static str>, &'static str) = match action.as_str() {
        "approve" => (&["pending"], Some("active"), "가입 승인"),
        "reject" => (&["pending"], Some("rejected"), "가입 거절"),
        "logout-all" => (&["active", "blocked"], None, "로그아웃시키기"),
        "block" => (&["active"], Some("blocked"), "차단"),
        "unblock" => (&["blocked"], Some("active"), "차단 풀기"),
        _ => return fail(StatusCode::NOT_FOUND, "모르는 동작입니다 — approve · reject · logout-all · block · unblock"),
    };
    let owner = p.name().unwrap_or(OWNER_NAME).to_string();
    let r = st
        .auth
        .run(move |conn| {
            let row = conn
                .query_row("SELECT name, status FROM auth_user WHERE id = ?1", [id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .optional()
                .map_err(db_err)?;
            let Some((name, status)) = row else {
                return Ok(ActionOutcome::Missing);
            };
            if !from.contains(&status.as_str()) {
                return Ok(ActionOutcome::Conflict(format!(
                    "지금 상태({status})에서는 {label}을(를) 할 수 없습니다"
                )));
            }
            if let Some(to) = to {
                conn.execute(
                    "UPDATE auth_user SET status = ?1, decided_at = ?2, decided_by = ?3 WHERE id = ?4",
                    params![to, now_s(), owner, id],
                )
                .map_err(db_err)?;
            }
            if matches!(to, Some("blocked") | Some("rejected")) || to.is_none() {
                conn.execute("DELETE FROM auth_session WHERE user_id = ?1", [id])
                    .map_err(db_err)?;
            }
            let target = match to {
                Some("active") if status == "pending" => format!("{name} · 동업자"),
                _ => name.clone(),
            };
            log(conn, &owner, "owner", "account", label, &target, &client.ip)?;
            Ok(ActionOutcome::Done(to.unwrap_or(status.as_str()).to_string()))
        })
        .await;
    match r {
        Err(e) => store_fail(e),
        Ok(ActionOutcome::Missing) => fail(StatusCode::NOT_FOUND, "그런 계정·요청이 없습니다"),
        Ok(ActionOutcome::Conflict(reason)) => fail(StatusCode::CONFLICT, &reason),
        Ok(ActionOutcome::Done(status)) => ok_json(json!({
            "ok": true,
            "asOf": worker::now_iso(),
            "id": id,
            "status": status,
        })),
    }
}

#[derive(Deserialize)]
pub struct ActivityQuery {
    who: Option<String>,
    kind: Option<String>,
}

/// GET /api/v2/activity?who=&kind=login|account — 계정·로그인 기록(최근 500줄).
/// 쿠팡 쓰기 기록(approvals.log · access_log)은 Node 소유라 화면이 붙일 때 합친다.
pub async fn activity(
    State(st): State<AppState>,
    Extension(p): Extension<Principal>,
    Query(q): Query<ActivityQuery>,
) -> Response {
    if let Err(r) = require_owner(&p) {
        return r;
    }
    let r = st
        .auth
        .run(move |conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT at, who, role, kind, action, target, ip FROM auth_log
                      WHERE (?1 IS NULL OR who = ?1) AND (?2 IS NULL OR kind = ?2)
                      ORDER BY id DESC LIMIT 500",
                )
                .map_err(db_err)?;
            stmt.query_map(params![q.who, q.kind], |r| {
                Ok(json!({
                    "at": iso_s(r.get::<_, i64>(0)?),
                    "who": r.get::<_, String>(1)?,
                    "role": r.get::<_, String>(2)?,
                    "kind": r.get::<_, String>(3)?,
                    "action": r.get::<_, String>(4)?,
                    "target": r.get::<_, String>(5)?,
                    "ip": r.get::<_, String>(6)?,
                }))
            })
            .map_err(db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)
        })
        .await;
    match r {
        Err(e) => store_fail(e),
        Ok(rows) => ok_json(json!({ "ok": true, "asOf": worker::now_iso(), "rows": rows })),
    }
}

/// GET /api/v2/security — 가입 요청 받기 여부
pub async fn security(State(st): State<AppState>, Extension(p): Extension<Principal>) -> Response {
    if let Err(r) = require_owner(&p) {
        return r;
    }
    match st.auth.run(signup_open).await {
        Err(e) => store_fail(e),
        Ok(open) => ok_json(json!({ "ok": true, "asOf": worker::now_iso(), "signupOpen": open })),
    }
}

/// PUT /api/v2/security `{ signupOpen }`
pub async fn set_security(
    State(st): State<AppState>,
    Extension(p): Extension<Principal>,
    Extension(client): Extension<Client>,
    body: Bytes,
) -> Response {
    if let Err(r) = require_owner(&p) {
        return r;
    }
    let v = match parse_body(&body) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let Some(open) = v.get("signupOpen").and_then(Value::as_bool) else {
        return fail(StatusCode::BAD_REQUEST, "signupOpen 은 true/false 여야 합니다");
    };
    let owner = p.name().unwrap_or(OWNER_NAME).to_string();
    let r = st
        .auth
        .run(move |conn| {
            conn.execute(
                "INSERT INTO auth_setting(key, value) VALUES ('signup_open', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [if open { "1" } else { "0" }],
            )
            .map_err(db_err)?;
            log(
                conn,
                &owner,
                "owner",
                "account",
                if open { "가입 요청 받기 켬" } else { "가입 요청 받기 끔" },
                "",
                &client.ip,
            )
        })
        .await;
    match r {
        Err(e) => store_fail(e),
        Ok(()) => ok_json(json!({ "ok": true, "asOf": worker::now_iso(), "signupOpen": open })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_paths() {
        let g = Method::GET;
        let p = Method::POST;
        assert_eq!(classify(&g, "/v2"), Class::Open);
        assert_eq!(classify(&g, "/v2/login"), Class::Open);
        assert_eq!(classify(&p, "/api/v2/auth/login"), Class::Open);
        assert_eq!(classify(&g, "/v2x"), Class::Member);
        assert_eq!(classify(&g, "/api/v2/people"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/people/3/approve"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/api/v2/peoplex"), Class::Member);
        assert_eq!(classify(&g, "/settings"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/settings/keys"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/config"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/api/settings"), Class::Member);
        assert_eq!(classify(&p, "/api/settings"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/session"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/api/v2/settings"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/settings/keys"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/api/v2/settingsx"), Class::Member);
        assert_eq!(classify(&g, "/api/v2/activity/work"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/sourcing"), Class::Member);
        assert_eq!(classify(&g, "/api/v2/agent/tasks"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/register/check"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/drafts/shortlist"), Class::OwnerOnly);
        assert_eq!(classify(&g, "/api/v2/drafts/shortlist"), Class::Member);
        assert_eq!(classify(&p, "/api/v2/drafts/x/exact-offers"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/drafts/x/reprice"), Class::OwnerOnly);
        assert_eq!(classify(&p, "/api/v2/drafts/x/auto-drop"), Class::OwnerOnly);
    }

    #[test]
    fn origin_must_match_host() {
        let mut h = HeaderMap::new();
        assert!(same_origin(&h));
        h.insert(HOST, HeaderValue::from_static("a.ts.net"));
        h.insert(ORIGIN, HeaderValue::from_static("https://a.ts.net"));
        assert!(same_origin(&h));
        h.insert(ORIGIN, HeaderValue::from_static("https://evil.example"));
        assert!(!same_origin(&h));
        h.insert(ORIGIN, HeaderValue::from_static("null"));
        assert!(!same_origin(&h));
    }

    #[test]
    fn cookies_are_rewritten() {
        let mut h = HeaderMap::new();
        h.insert(
            COOKIE,
            HeaderValue::from_static("a=1; kaibra_worker=%EB%8C%80%ED%91%9C; ddolx_session=abc; b=2"),
        );
        rewrite_cookies(&mut h, Some("민수"));
        let v = h.get(COOKIE).expect("cookie").to_str().expect("ascii");
        assert_eq!(v, "a=1; b=2; kaibra_worker=%EB%AF%BC%EC%88%98");
        rewrite_cookies(&mut h, None);
        assert_eq!(h.get(COOKIE).expect("cookie"), "a=1; b=2");
    }

    #[test]
    fn password_roundtrip() {
        let h = hash_password("correct horse").expect("hash");
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse", &h));
        assert!(!verify_password("wrong horse", &h));
        assert!(!verify_password("x", "not-a-hash"));
    }

    #[test]
    fn xff_last_hop_is_client() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", HeaderValue::from_static("1.2.3.4, 211.234.5.6"));
        assert_eq!(client_of(&h, Listener::Public).ip, "211.234.5.6");
        assert_eq!(client_of(&HeaderMap::new(), Listener::Owner).ip, "로컬");
    }
}
