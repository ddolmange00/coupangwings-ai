//! `/api/v2/*` 읽기 API. 새 화면 API 는 여기에 핸들러를 두고 `router` 에 라우트를 더한다.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::value::RawValue;

use crate::{AppState, VERSION, fail, json_bytes};

/// 화면 요약 key — lib/db.ts `SCREEN_SUMMARY_KEYS` 와 같은 목록.
pub const SUMMARY_KEYS: [&str; 3] = ["dbStatus", "activeSeedTree", "categoryReport"];
/// lib/db.ts `SCREEN_SUMMARY_NOT_READY` 와 같은 문장.
pub const SUMMARY_NOT_READY: &str = "요약 준비 중 — 오늘 수집이 끝나면 계산됩니다";
/// Next 응답 확인 경로 — serve.mjs probe·관제 헬스와 같은 곳.
pub const NODE_PROBE_PATH: &str = "/api/llm-status";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SummaryOk<'a> {
    ok: bool,
    key: &'a str,
    snapshot_date: Option<String>,
    computed_at: String,
    elapsed_ms: i64,
    /// 수집기가 쓴 payload JSON 을 다시 직렬화하지 않고 그대로 싣는다(키 순서·숫자 표기 보존).
    data: Box<RawValue>,
}

/// 요약 행을 읽어 응답 본문(JSON 바이트)을 만든다. 표나 행이 없으면 Ok(None).
fn summary_body(conn: &Connection, key: &str) -> Result<Option<Vec<u8>>, String> {
    let has_table: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'screen_summary')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !has_table {
        return Ok(None);
    }
    let row = conn
        .query_row(
            "SELECT snapshot_date, computed_at, elapsed_ms, payload FROM screen_summary WHERE key = ?1",
            [key],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((snapshot_date, computed_at, elapsed_ms, payload)) = row else {
        return Ok(None);
    };
    let data =
        RawValue::from_string(payload).map_err(|e| format!("{key} payload JSON 파싱 실패: {e}"))?;
    let body = SummaryOk {
        ok: true,
        key,
        snapshot_date,
        computed_at,
        elapsed_ms,
        data,
    };
    serde_json::to_vec(&body)
        .map(Some)
        .map_err(|e| format!("{key} 응답 직렬화 실패: {e}"))
}

/// `GET /api/v2/summary/{key}` — 수집 끝에 계산해 둔 화면 요약(`screen_summary`)을 읽기만 한다.
pub async fn summary(State(st): State<AppState>, Path(key): Path<String>) -> Response {
    if !SUMMARY_KEYS.contains(&key.as_str()) {
        return fail(
            StatusCode::NOT_FOUND,
            &format!(
                "알 수 없는 요약 '{key}' — 가능한 값: {}",
                SUMMARY_KEYS.join(", ")
            ),
        );
    }
    match st.db.read(move |conn| summary_body(conn, &key)).await {
        Ok(Some(body)) => json_bytes(StatusCode::OK, body),
        Ok(None) => fail(StatusCode::OK, SUMMARY_NOT_READY),
        Err(e) => fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("저장소 조회 실패 — {e}"),
        ),
    }
}

/// `GET /api/v2/health` — 게이트웨이 생존 + Next 응답 여부 + DB 파일 존재.
pub async fn health(State(st): State<AppState>) -> Response {
    let path = st.db.path().to_path_buf();
    let (node, db) = tokio::join!(
        st.upstream
            .responds(NODE_PROBE_PATH, st.config.node_probe_timeout),
        tokio::fs::try_exists(&path),
    );
    let db = match db {
        Ok(b) => b,
        Err(e) => {
            return fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("DB 파일 확인 실패 — {}: {e}", path.display()),
            );
        }
    };
    let body = serde_json::json!({ "ok": true, "node": node, "db": db, "version": VERSION });
    json_bytes(StatusCode::OK, body.to_string().into_bytes())
}
