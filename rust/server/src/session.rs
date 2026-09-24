//! S0 이름 게이트 — #1 GET /api/v2/me · #2 GET /api/v2/session/recent · #3 POST /api/v2/session.
//! 계약: ui/src/lib/api/contract/session.ts. 대응 TS: lib/worker.ts(workerNameFromCookie·recentWorkers) ·
//! app/api/session/route.ts(POST).

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use jiff::Timestamp;
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::{Value, json};

use crate::db::table_exists;
use crate::worker::{self, normalize_worker_name, worker_name};
use crate::{AppState, fail, json_bytes};

fn ok_json(body: Value) -> Response {
    json_bytes(StatusCode::OK, body.to_string().into_bytes())
}

/// #1 — 쿠키의 이름. 규칙을 못 지키는 값이면 null.
pub async fn me(headers: HeaderMap) -> Response {
    ok_json(json!({ "ok": true, "asOf": worker::now_iso(), "name": worker_name(&headers) }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRow {
    pub name: String,
    pub last_seen_at: String,
}

/// recentWorkers(lib/worker.ts:122-144) 의 조회 — 이름별 마지막 기록 5개, 규칙을 못 지키는 이름은 뺀다(LIMIT 뒤에 거른다 — TS 와 같다).
/// 표가 없으면(첫 설치) 빈 목록.
pub fn recent_rows(conn: &Connection, limit: i64) -> Result<Vec<RecentRow>, String> {
    if !table_exists(conn, "access_log")? {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare("SELECT name, MAX(at) AS at FROM access_log GROUP BY name ORDER BY MAX(at) DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([limit], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        let (name, at) = row.map_err(|e| e.to_string())?;
        if worker::worker_name_from_value(Some(&name)).is_some() {
            out.push(RecentRow {
                name,
                last_seen_at: at,
            });
        }
    }
    Ok(out)
}

/// #2 — 최근 들어온 사람(최대 5). DB 파일이 없으면(첫 설치) 빈 목록, 읽기 실패는 500 + 사유.
pub async fn recent(State(st): State<AppState>) -> Response {
    let as_of = worker::now_iso();
    let path = st.db.path().to_path_buf();
    match tokio::fs::try_exists(&path).await {
        Ok(false) => return ok_json(json!({ "ok": true, "asOf": as_of, "rows": [] })),
        Ok(true) => {}
        Err(e) => {
            return fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("최근 접속 목록을 읽지 못했습니다 — {}: {e}", path.display()),
            );
        }
    }
    match st.db.read(|conn| recent_rows(conn, 5)).await {
        Ok(rows) => ok_json(json!({ "ok": true, "asOf": as_of, "rows": rows })),
        Err(e) => fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("최근 접속 목록을 읽지 못했습니다 — {e}"),
        ),
    }
}

/// access_log 한 줄(lib/worker.ts appendAccessLog). 표가 없으면 만들지 않고 사유를 돌려준다.
pub fn append_access_log(
    conn: &Connection,
    at: &str,
    name: &str,
    action: &str,
    target: Option<&str>,
    detail: Option<&str>,
) -> Result<(), String> {
    if !table_exists(conn, "access_log")? {
        return Err(
            "access_log 표가 없습니다 — Node 가 스키마(lib/sourcingSchema.ts)를 만든 뒤에 기록됩니다".to_string(),
        );
    }
    conn.execute(
        "INSERT INTO access_log (at, name, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![at, name, action, target, detail],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// #3 — 이름 저장. 거절은 400 + 사유, 성공이면 쿠키 + access_log 1줄(실패는 logReason — 이름 저장은 성공).
pub async fn set_session(State(st): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return fail(StatusCode::BAD_REQUEST, "JSON 본문이 필요합니다"),
    };
    let Some(raw) = parsed.get("name").and_then(Value::as_str) else {
        return fail(StatusCode::BAD_REQUEST, worker::NAME_NOT_TEXT);
    };
    let name = match normalize_worker_name(raw) {
        Ok(n) => n,
        Err(reason) => return fail(StatusCode::BAD_REQUEST, &reason),
    };
    let previous = worker_name(&headers);
    let now = Timestamp::now();
    let cookie = match worker::worker_set_cookie(&name, now) {
        Ok(c) => c,
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let at = worker::iso(now);
    let (action, detail) = match &previous {
        Some(prev) => ("name-change", format!("{prev} → {name}")),
        None => ("name-set", "첫 접속".to_string()),
    };
    let log_name = name.clone();
    let log_reason = st
        .writer
        .write(move |conn| append_access_log(conn, &at, &log_name, action, None, Some(&detail)))
        .await
        .err()
        .map(|e| format!("접속 기록 실패 — {e}"));
    let mut resp = ok_json(json!({
        "ok": true,
        "asOf": worker::iso(now),
        "name": name,
        "logReason": log_reason,
    }));
    resp.headers_mut().append(SET_COOKIE, cookie);
    resp
}
