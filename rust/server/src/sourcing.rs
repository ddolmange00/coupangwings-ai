//! S2 소싱 탐색 — #9 트리 · #10 공용 키워드 표 · #13 ★ 확정/숨김. 계약: ui/src/lib/api/contract/keywords.ts.
//! GET 은 읽기 전용 연결 풀(저장분만, 외부 호출 0), #13 은 쓰기 연결 1개.

use std::collections::HashMap;
use std::path::PathBuf;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Value, json};

use crate::curated::{self, CuratedMarket, under_path};
use crate::db::table_exists;
use crate::keywords::{self, KeywordRow};
use crate::session::append_access_log;
use crate::worker::{self, js_trim};
use crate::{AppState, fail, json_bytes};

fn ok_body<T: Serialize>(body: &T) -> Response {
    match serde_json::to_vec(body) {
        Ok(bytes) => json_bytes(StatusCode::OK, bytes),
        Err(e) => fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("응답 직렬화 실패 — {e}"),
        ),
    }
}

// ─────────────────────────────────────────────────────────────────────────
// #10
// ─────────────────────────────────────────────────────────────────────────

/// 쿼리 문자열 — 같은 키가 여러 번이면 마지막 값(URLSearchParams.get 은 첫 값이지만 화면은 한 번만 보낸다).
fn last_values(pairs: Vec<(String, String)>) -> HashMap<String, String> {
    pairs.into_iter().collect()
}

/// route.ts text(): 앞뒤 공백 제거 · 100자까지 · 빈 값은 없음
fn text(q: &HashMap<String, String>, key: &str) -> Option<String> {
    let v = js_trim(q.get(key)?);
    if v.is_empty() {
        None
    } else {
        Some(v.chars().take(100).collect())
    }
}

/// 숫자 칸 — 비어 있으면 없음, 숫자가 아니면 400(옛 라우트처럼 조용히 버리지 않는다)
fn number(q: &HashMap<String, String>, key: &str) -> Result<Option<f64>, String> {
    let Some(raw) = q.get(key) else {
        return Ok(None);
    };
    let raw = js_trim(raw);
    if raw.is_empty() {
        return Ok(None);
    }
    match raw.parse::<f64>() {
        Ok(v) if v.is_finite() => Ok(Some(v)),
        _ => Err(format!("{key} 는 숫자여야 합니다 — '{raw}'")),
    }
}

/// sub(시장 안 기준 분류 경로) — 깊은 경로는 100자를 넘을 수 있어 text() 처럼 자르지 않는다(값은 keywords 가 시장 앵커 안인지 검사한다)
fn sub_path(q: &HashMap<String, String>) -> Option<String> {
    let v = js_trim(q.get("sub")?);
    if v.is_empty() { None } else { Some(v.to_string()) }
}

fn parse_query(q: &HashMap<String, String>, legal: keywords::LegalFiles) -> Result<keywords::Query, String> {
    let scope = text(q, "scope").unwrap_or_else(|| "recommend".to_string());
    if !matches!(scope.as_str(), "recommend" | "starred" | "cat" | "market" | "search") {
        return Err(format!(
            "scope 는 recommend|starred|cat|market|search 중 하나여야 합니다 — '{scope}'"
        ));
    }
    let verdict = text(q, "verdict");
    if let Some(v) = &verdict
        && !matches!(v.as_str(), "통과" | "확인 대기" | "제외")
    {
        return Err(format!("verdict 는 통과|확인 대기|제외 중 하나여야 합니다 — '{v}'"));
    }
    let min_coverage = number(q, "minCoverage")?;
    if let Some(c) = min_coverage
        && !(0.0..=1.0).contains(&c)
    {
        return Err(format!(
            "minCoverage 는 0~1 소수입니다(60% → 0.6) — '{c}'"
        ));
    }
    let limit = match number(q, "limit")? {
        None => keywords::RECOMMEND_DEFAULT_LIMIT,
        Some(v) if v > 0.0 => (v.round() as i64).clamp(1, keywords::RECOMMEND_MAX_LIMIT),
        Some(v) => return Err(format!("limit 은 1 이상이어야 합니다 — '{v}'")),
    };
    Ok(keywords::Query {
        scope,
        filters: keywords::Filters {
            top: text(q, "top"),
            mid: text(q, "mid"),
            market: text(q, "m"),
            sub: sub_path(q),
            q: text(q, "q"),
            verdict,
            min_qc: number(q, "minQc")?,
            min_supply: number(q, "minSupply")?,
            min_coverage,
        },
        limit,
        max_rows: keywords::MAX_ROWS,
        legal,
    })
}

/// #10 GET /api/v2/sourcing/keywords
pub async fn keywords(
    State(st): State<AppState>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    let query = match parse_query(&last_values(pairs), st.config.legal_files()) {
        Ok(q) => q,
        Err(reason) => return fail(StatusCode::BAD_REQUEST, &reason),
    };
    match tokio::fs::try_exists(st.db.path()).await {
        Ok(true) => {}
        Ok(false) => {
            return fail(
                StatusCode::CONFLICT,
                &format!("아직 수집된 스냅샷이 없습니다 — 저장소 파일이 없습니다({})", st.db.path().display()),
            );
        }
        Err(e) => {
            return fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("저장소 확인 실패 — {e}"),
            );
        }
    }
    let now = worker::now_iso();
    match st.db.read(move |conn| keywords::keywords(conn, &query, &now)).await {
        Ok(keywords::Outcome::Ok(body)) => ok_body(&body),
        Ok(keywords::Outcome::Fail(code, reason)) => fail(
            StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            &reason,
        ),
        Err(e) => fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("키워드 조회 실패 — {e}"),
        ),
    }
}

// ─────────────────────────────────────────────────────────────────────────
// #9
// ─────────────────────────────────────────────────────────────────────────

/// 시장 안 기준 분류 한 칸 — 표 위 칩. path 로 #10 scope=market&sub= 를 부르면 keywords 행이 나온다.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub label: String,
    pub path: String,
    pub keywords: i64,
    pub passed: Option<i64>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeMarket {
    pub label: String,
    pub note: String,
    pub enabled: bool,
    pub anchors: Vec<String>,
    pub keywords: Option<i64>,
    pub passed: Option<i64>,
    pub nodes: Vec<TreeNode>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeBody {
    pub ok: bool,
    pub as_of: String,
    pub snapshot_date: Option<String>,
    pub scored_snapshot_date: Option<String>,
    pub scope_label: String,
    pub counts_reason: Option<String>,
    pub markets: Vec<TreeMarket>,
    pub unknown_focus: Vec<String>,
    pub settings_reason: Option<String>,
}

/// DB 에서 읽은 트리 재료 — #10 market 범위와 같은 모집단(keywords::population_paths)
#[derive(Default)]
pub struct TreeCounts {
    snapshot: Option<String>,
    scored: Option<String>,
    rows: Vec<keywords::PathRow>,
}

pub fn read_tree_counts(conn: &Connection) -> Result<TreeCounts, String> {
    let snapshot = keywords::latest_snapshot(conn)?;
    let scored = keywords::latest_scored(conn)?;
    let rows = match &snapshot {
        Some(s) => keywords::population_paths(conn, s, scored.as_deref())?,
        None => Vec::new(),
    };
    Ok(TreeCounts { snapshot, scored, rows })
}

/// 시장 하나의 칸 — 앵커가 하나면 그 바로 아래 분류들(키워드 많은 순), 여럿이면 앵커마다 하나(파일 순서, 0 도 그대로).
/// 앵커 자리에 바로 붙은 키워드(더 깊은 경로 없음)는 칸 없이 시장 전체 수에만 들어간다.
fn market_nodes(anchors: &[String], rows: &[&keywords::PathRow], scored: bool) -> Vec<TreeNode> {
    let passed = |n: i64| scored.then_some(n);
    if let [anchor] = anchors {
        let mut children: Vec<(String, i64, i64)> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for r in rows {
            let Some(rest) = r.path.strip_prefix(anchor.as_str()).and_then(|x| x.strip_prefix(" > ")) else {
                continue;
            };
            let child = rest.split(" > ").next().unwrap_or(rest).to_string();
            let i = *at.entry(child.clone()).or_insert_with(|| {
                children.push((child, 0, 0));
                children.len() - 1
            });
            children[i].1 += 1;
            children[i].2 += i64::from(r.passed);
        }
        children.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        return children
            .into_iter()
            .map(|(label, k, p)| TreeNode {
                path: format!("{anchor} > {label}"),
                label,
                keywords: k,
                passed: passed(p),
            })
            .collect();
    }
    anchors
        .iter()
        .map(|a| {
            let under: Vec<_> = rows.iter().filter(|r| under_path(&r.path, a)).collect();
            TreeNode {
                label: a.rsplit(" > ").next().unwrap_or(a).to_string(),
                path: a.clone(),
                keywords: under.len() as i64,
                passed: passed(under.iter().filter(|r| r.passed).count() as i64),
            }
        })
        .collect()
}

/// 트리 조립(순수 함수 — 테스트 대상)
pub fn build_tree(
    markets: &[CuratedMarket],
    focus: &curated::Focus,
    counts: Option<&TreeCounts>,
    db_reason: Option<String>,
    now_iso: &str,
) -> TreeBody {
    let (enabled, unknown) = curated::resolve_focus(&focus.labels, markets);
    let snapshot = counts.and_then(|c| c.snapshot.clone());
    let scored = counts.and_then(|c| c.scored.clone());
    let counts_reason = db_reason.or_else(|| {
        if snapshot.is_none() {
            Some("아직 수집된 스냅샷이 없습니다 — 수집이 끝나면 셉니다".to_string())
        } else if scored.is_none() {
            Some("채점 전입니다 — 통과 수를 셀 저장된 채점이 없습니다(수집이 끝나면 채점됩니다)".to_string())
        } else {
            None
        }
    });
    let rows: &[keywords::PathRow] = match (counts, &snapshot) {
        (Some(c), Some(_)) => &c.rows,
        _ => &[],
    };
    let tree_markets = markets
        .iter()
        .map(|market| {
            let anchors = market.anchor_paths();
            let excludes = market.exclude_paths();
            let (keywords, passed, nodes) = if snapshot.is_some() {
                let mine: Vec<&keywords::PathRow> = rows
                    .iter()
                    .filter(|r| curated::in_market(&anchors, &excludes, &r.path))
                    .collect();
                let passed = scored
                    .is_some()
                    .then(|| mine.iter().filter(|r| r.passed).count() as i64);
                (
                    Some(mine.len() as i64),
                    passed,
                    market_nodes(&anchors, &mine, scored.is_some()),
                )
            } else {
                (None, None, Vec::new())
            };
            TreeMarket {
                label: market.label.clone(),
                note: market.note.clone(),
                enabled: enabled.contains(&market.label),
                anchors,
                keywords,
                passed,
                nodes,
            }
        })
        .collect();
    TreeBody {
        ok: true,
        as_of: now_iso.to_string(),
        snapshot_date: snapshot,
        scored_snapshot_date: scored,
        scope_label: keywords::report_scope_label(),
        counts_reason,
        markets: tree_markets,
        unknown_focus: unknown,
        settings_reason: focus.settings_reason.clone(),
    }
}

/// #9 GET /api/v2/sourcing/tree
pub async fn tree(State(st): State<AppState>) -> Response {
    let markets_file: PathBuf = st.config.curated_markets_path();
    let settings_file: PathBuf = st.config.settings_path();
    let files = tokio::task::spawn_blocking(move || {
        let markets = curated::load_markets(&markets_file)?;
        let focus = curated::read_focus(&settings_file, &markets);
        Ok::<_, String>((markets, focus))
    })
    .await;
    let (markets, focus) = match files {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => return fail(StatusCode::INTERNAL_SERVER_ERROR, &e),
        Err(e) => {
            return fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("시장 파일 작업 실패 — {e}"),
            );
        }
    };
    let now = worker::now_iso();
    let (counts, db_reason) = match tokio::fs::try_exists(st.db.path()).await {
        Ok(true) => match st.db.read(read_tree_counts).await {
            Ok(c) => (Some(c), None),
            Err(e) => {
                return fail(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!("저장소 조회 실패 — {e}"),
                );
            }
        },
        Ok(false) => (
            None,
            Some(format!("저장소 파일이 없습니다 — {}", st.db.path().display())),
        ),
        Err(e) => {
            return fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("저장소 확인 실패 — {e}"),
            );
        }
    };
    ok_body(&build_tree(&markets, &focus, counts.as_ref(), db_reason, &now))
}

// ─────────────────────────────────────────────────────────────────────────
// #13
// ─────────────────────────────────────────────────────────────────────────

pub const WATCH_STATUSES: [&str; 3] = ["starred", "excluded", "candidate"];

/// 쓰기 결과 — Ok(이전 상태 · 새로 추가했나) 또는 계약상 실패(상태 코드 · 사유)
pub enum WatchOutcome {
    Changed { previous: Option<String> },
    Refused(StatusCode, String),
}

/// 저장분에 남은 법무 차단 사유(최신 채점 · #11 조회 행)
fn legal_block(conn: &Connection, keyword: &str) -> Result<Option<String>, String> {
    if table_exists(conn, "keyword_score")? {
        let row: Option<(i64, Option<String>)> = conn
            .query_row(
                "SELECT legal_blocked, blocked_reason FROM keyword_score
                  WHERE keyword = ?1 ORDER BY snapshot_date DESC LIMIT 1",
                [keyword],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((1, reason)) = row {
            return Ok(Some(reason.unwrap_or_else(|| "법무 차단(사유 미기록)".to_string())));
        }
    }
    if let Some(row) = lookup_row(conn, keyword)?
        && row.excluded_kind.as_deref() == Some("legal")
    {
        return Ok(Some(row.reason.unwrap_or_else(|| "법무 차단(사유 미기록)".to_string())));
    }
    Ok(None)
}

fn lookup_row(conn: &Connection, keyword: &str) -> Result<Option<KeywordRow>, String> {
    if !table_exists(conn, "keyword_lookup")? {
        return Ok(None);
    }
    let json: Option<String> = conn
        .query_row(
            "SELECT row_json FROM keyword_lookup WHERE keyword = ?1",
            [keyword],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    json.map(|j| {
        serde_json::from_str::<KeywordRow>(&j).map_err(|e| {
            format!("keyword_lookup.row_json 이 계약 행(keywords.ts KeywordRow)과 다릅니다 — {keyword}: {e}")
        })
    })
    .transpose()
}

/// ★ 확정·숨김·해제 — watchlist 한 줄. 있으면 setWatchStatus 와 같은 UPDATE, 없으면 저장분으로 새 줄.
/// gate_note·gated_at(자동 판정 근거)은 어느 경우에도 쓰지 않는다.
pub fn set_watch(conn: &Connection, keyword: &str, status: &str, today: &str) -> Result<WatchOutcome, String> {
    if !table_exists(conn, "watchlist")? {
        return Err("후보 표(watchlist)가 없습니다 — Node 가 스키마(lib/sourcingSchema.ts)를 만든 뒤 쓸 수 있습니다".into());
    }
    if status == "starred"
        && let Some(reason) = legal_block(conn, keyword)?
    {
        return Ok(WatchOutcome::Refused(
            StatusCode::BAD_REQUEST,
            format!("법무 차단 키워드는 ★ 확정할 수 없습니다 — {reason}"),
        ));
    }
    let previous: Option<String> = conn
        .query_row("SELECT status FROM watchlist WHERE keyword = ?1", [keyword], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if previous.is_some() {
        conn.execute("UPDATE watchlist SET status=? WHERE keyword=?", params![status, keyword])
            .map_err(|e| e.to_string())?;
        return Ok(WatchOutcome::Changed { previous });
    }
    // 새 줄 — 저장된 수요 데이터(최신 keyword_daily, 없으면 #11 조회 행)로만 만든다. 외부 호출 0.
    let stored: Option<(Option<String>, Option<i64>, Option<f64>)> = if table_exists(conn, "keyword_daily")? {
        conn.query_row(
            "SELECT seed, total_qc, pl_avg_depth FROM keyword_daily
              WHERE keyword = ?1 ORDER BY snapshot_date DESC LIMIT 1",
            [keyword],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
    } else {
        None
    };
    let (seed, base_qc, base_depth) = match stored {
        Some((seed, qc, depth)) => (
            seed.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "직접 추가".to_string()),
            qc,
            depth,
        ),
        None => match lookup_row(conn, keyword)? {
            Some(row) => ("직접 추가".to_string(), row.monthly_qc.map(|v| v.round() as i64), None),
            None => {
                return Ok(WatchOutcome::Refused(
                    StatusCode::CONFLICT,
                    "먼저 조회하십시오 — 저장된 수요 데이터가 없습니다".to_string(),
                ));
            }
        },
    };
    conn.execute(
        "INSERT INTO watchlist(keyword, added_date, reason, seed, base_qc, base_depth, active, status)
         VALUES(?1, ?2, '화면에서 직접 판단', ?3, ?4, ?5, 1, ?6)",
        params![keyword, today, seed, base_qc, base_depth, status],
    )
    .map_err(|e| e.to_string())?;
    Ok(WatchOutcome::Changed { previous: None })
}

/// #13 POST /api/v2/sourcing/keywords/{kw}/watch
pub async fn watch(
    State(st): State<AppState>,
    Path(raw): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let keyword = js_trim(&raw).to_string();
    if keyword.is_empty() {
        return fail(StatusCode::BAD_REQUEST, "keyword 가 필요합니다");
    }
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return fail(StatusCode::BAD_REQUEST, "JSON 본문이 필요합니다"),
    };
    let Some(status) = parsed
        .get("status")
        .and_then(Value::as_str)
        .filter(|s| WATCH_STATUSES.contains(s))
        .map(str::to_string)
    else {
        return fail(
            StatusCode::BAD_REQUEST,
            "status 는 starred|excluded|candidate 중 하나여야 합니다",
        );
    };
    let who = worker::worker_name(&headers).unwrap_or_else(|| worker::NO_NAME.to_string());
    let today = jiff::Zoned::now().date().to_string();
    let now = worker::now_iso();
    let (kw, st_status, at) = (keyword.clone(), status.clone(), now.clone());
    let result = st
        .writer
        .write(move |conn| {
            let outcome = set_watch(conn, &kw, &st_status, &today)?;
            let log = match &outcome {
                WatchOutcome::Changed { previous } => {
                    let detail = format!(
                        "{} → {st_status}",
                        previous.as_deref().unwrap_or("(새 후보)")
                    );
                    append_access_log(
                        conn,
                        &at,
                        &who,
                        &format!("watch-{st_status}"),
                        Some(&kw),
                        Some(&detail),
                    )
                    .err()
                    .map(|e| format!("작업 기록 실패 — {e}"))
                }
                WatchOutcome::Refused(..) => None,
            };
            Ok((outcome, log))
        })
        .await;
    match result {
        Ok((WatchOutcome::Changed { previous }, log_reason)) => json_bytes(
            StatusCode::OK,
            json!({
                "ok": true,
                "asOf": now,
                "keyword": keyword,
                "status": status,
                "previous": previous,
                "logReason": log_reason,
            })
            .to_string()
            .into_bytes(),
        ),
        Ok((WatchOutcome::Refused(code, reason), _)) => fail(code, &reason),
        Err(e) => fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("판단 저장 중 오류 — {e}"),
        ),
    }
}
