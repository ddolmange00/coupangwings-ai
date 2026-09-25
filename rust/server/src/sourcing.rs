//! S2 소싱 탐색 — #9 트리 · #10 공용 키워드 표 · #13 ★ 확정/숨김. 계약: ui/src/lib/api/contract/keywords.ts.
//! GET 은 읽기 전용 연결 풀(저장분만, 외부 호출 0), #13 은 쓰기 연결 1개.

use std::collections::HashMap;
use std::path::PathBuf;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::curated::{self, CuratedMarket, under_path};
use crate::db::{column_exists, table_exists};
use crate::keywords::{self, KeywordRow, NO_CAT2};
use crate::session::append_access_log;
use crate::worker::{self, js_trim};
use crate::{AppState, api::SUMMARY_NOT_READY, fail, json_bytes};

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

fn parse_query(q: &HashMap<String, String>, legal: keywords::LegalFiles) -> Result<keywords::Query, String> {
    let scope = text(q, "scope").unwrap_or_else(|| "recommend".to_string());
    if !matches!(scope.as_str(), "recommend" | "starred" | "cat" | "search") {
        return Err(format!(
            "scope 는 recommend|starred|cat|search 중 하나여야 합니다 — '{scope}'"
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

#[derive(Deserialize)]
struct ReportMid {
    name: String,
    keywords: i64,
}

#[derive(Deserialize)]
struct ReportGroup {
    name: String,
    cat2: Vec<ReportMid>,
}

/// screen_summary 'categoryReport' payload 중 트리가 쓰는 칸(lib/db.ts CategoryReport)
#[derive(Deserialize)]
struct Report {
    groups: Vec<ReportGroup>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeMid {
    pub name: String,
    pub keywords: i64,
    pub passed: Option<i64>,
    pub partial: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeTop {
    pub name: String,
    pub keywords: i64,
    pub passed: Option<i64>,
    pub mids: Vec<TreeMid>,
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
    pub tops: Vec<TreeTop>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeBody {
    pub ok: bool,
    pub as_of: String,
    pub snapshot_date: Option<String>,
    pub summary_computed_at: Option<String>,
    pub scored_snapshot_date: Option<String>,
    pub scope_label: String,
    pub counts_reason: Option<String>,
    pub markets: Vec<TreeMarket>,
    pub unknown_focus: Vec<String>,
    pub settings_reason: Option<String>,
}

/// DB 에서 읽은 트리 재료
#[derive(Default)]
pub struct TreeCounts {
    report: Option<(Option<String>, String, Report)>,
    scored: Option<String>,
    passed: HashMap<(String, String), i64>,
}

fn read_tree_counts(conn: &Connection) -> Result<TreeCounts, String> {
    let mut out = TreeCounts::default();
    if table_exists(conn, "screen_summary")? {
        let row: Option<(Option<String>, String, String)> = conn
            .query_row(
                "SELECT snapshot_date, computed_at, payload FROM screen_summary WHERE key = 'categoryReport'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((snap, computed, payload)) = row {
            let report: Report = serde_json::from_str(&payload)
                .map_err(|e| format!("categoryReport 요약 JSON 해석 실패: {e}"))?;
            out.report = Some((snap, computed, report));
        }
    }
    out.scored = keywords::latest_scored(conn)?;
    if let Some(snap) = &out.scored {
        let scope = if column_exists(conn, "keyword_score", "scope_blocked")? {
            " AND s.scope_blocked = 0"
        } else {
            ""
        };
        // 통과 수도 카드 수(categoryReport)와 같은 소속 식(keywords::lineage — 쿠팡 판정 → 키워드 자신인 시드)으로 센다.
        // keyword_score.top/mid_category 도 같은 식으로 적히지만 채점·계보 교체 시점의 값이다 — 그 뒤 확정된 쿠팡 판정(직접 검색)까지
        // 카드와 같게 반영하려고 지금의 소속 식으로 다시 읽는다.
        let lin = keywords::lineage(conn, "k")?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {top} AS top, COALESCE(NULLIF(TRIM({mid}),''), ?2) AS mid, COUNT(*)
                   FROM keyword_score s
                   JOIN keyword_daily k ON k.snapshot_date = s.snapshot_date AND k.keyword = s.keyword
                   {joins}
                  WHERE s.snapshot_date = ?1 AND s.legal_blocked = 0{scope} AND s.verdict_screen = '통과'
                    AND {top} IS NOT NULL
                  GROUP BY 1, 2",
                top = lin.top,
                mid = lin.mid,
                joins = lin.joins,
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![snap, NO_CAT2], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (top, mid, n) = row.map_err(|e| e.to_string())?;
            out.passed.insert((top, mid), n);
        }
    }
    Ok(out)
}

/// 시장 앵커가 (상위, 중위)를 덮는가 — Some(partial)
fn covers(market: &CuratedMarket, top: &str, mid: &str) -> Option<bool> {
    let mut hit: Option<bool> = None;
    for anchor in &market.anchors {
        let segs: Vec<&str> = anchor.split(" > ").map(str::trim).collect();
        let partial = match segs.as_slice() {
            [a] if *a == top => Some(false),
            [a, b] if *a == top && *b == mid => Some(false),
            [a, b, _, ..] if *a == top && *b == mid => Some(true),
            _ => None,
        };
        if let Some(p) = partial {
            hit = Some(hit.map_or(p, |h| h && p));
        }
    }
    let path = format!("{top} > {mid}");
    // 수동 제외가 중위(또는 상위) 전체를 가리키면 뺀다. 하위 단위 제외는 행의 "제외" 판정이 보여 준다.
    let excluded = market
        .exclude
        .iter()
        .any(|e| e.path.split(" > ").count() <= 2 && under_path(&path, &e.path));
    if excluded { None } else { hit }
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
    let report = counts.and_then(|c| c.report.as_ref());
    let scored = counts.and_then(|c| c.scored.clone());
    let counts_reason = db_reason.or_else(|| {
        if report.is_none() {
            Some(SUMMARY_NOT_READY.to_string())
        } else if scored.is_none() {
            Some("채점 전입니다 — 통과 수를 셀 저장된 채점이 없습니다(수집이 끝나면 채점됩니다)".to_string())
        } else {
            None
        }
    });
    let passed_of = |top: &str, mid: &str| -> Option<i64> {
        let c = counts?;
        c.scored.as_ref()?;
        Some(*c.passed.get(&(top.to_string(), mid.to_string())).unwrap_or(&0))
    };
    let sum = |values: &mut dyn Iterator<Item = Option<i64>>| -> Option<i64> {
        let mut total = 0;
        for v in values {
            total += v?;
        }
        Some(total)
    };
    let tree_markets = markets
        .iter()
        .map(|market| {
            let mut tops: Vec<TreeTop> = Vec::new();
            if let Some((_, _, rep)) = report {
                for group in &rep.groups {
                    let mids: Vec<TreeMid> = group
                        .cat2
                        .iter()
                        .filter_map(|m| {
                            covers(market, &group.name, &m.name).map(|partial| TreeMid {
                                name: m.name.clone(),
                                keywords: m.keywords,
                                passed: passed_of(&group.name, &m.name),
                                partial,
                            })
                        })
                        .collect();
                    if mids.is_empty() {
                        continue;
                    }
                    tops.push(TreeTop {
                        name: group.name.clone(),
                        keywords: mids.iter().map(|m| m.keywords).sum(),
                        passed: sum(&mut mids.iter().map(|m| m.passed)),
                        mids,
                    });
                }
            }
            TreeMarket {
                label: market.label.clone(),
                note: market.note.clone(),
                enabled: enabled.contains(&market.label),
                anchors: market.anchors.clone(),
                keywords: report.map(|_| tops.iter().map(|t| t.keywords).sum()),
                passed: if report.is_some() {
                    sum(&mut tops.iter().map(|t| t.passed))
                } else {
                    None
                },
                tops,
            }
        })
        .collect();
    TreeBody {
        ok: true,
        as_of: report
            .map(|(_, computed, _)| computed.clone())
            .unwrap_or_else(|| now_iso.to_string()),
        snapshot_date: report.and_then(|(snap, _, _)| snap.clone()),
        summary_computed_at: report.map(|(_, computed, _)| computed.clone()),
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
