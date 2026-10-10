//! #10 공용 키워드 표 — 저장분만 읽어 다섯 범위(recommend·cat·market·starred·search)를 **같은 행**으로 만든다.
//! 계약: ui/src/lib/api/contract/keywords.ts. TS 가 정본인 이식:
//!   keywordLineageSql lib/db.ts:176-196 · productFilter :112-121 · SCOPE_SQL/REPORT_SCOPE_LABEL :849-850 ·
//!   categoryKeywords :1108-1187 · keywordScores :1060-1102 · starredPortfolio :503-513 · portfolioVerdict lib/topicStats.ts:42-58 ·
//!   recommendKeywords·poolFilter·poolExclusion lib/sourcingRun.ts · gradeByPercentile/gradeByReference lib/grade.ts:101-136 ·
//!   행 변환 app/sourcing/category/[cat]/CategoryKeywords.tsx:96-124(+ 비상품 규칙) · readStored 의 공급 읽기 lib/keywordResolve.ts:263-302.
//! 모든 함수는 읽기 전용 연결에서 돈다(쓰기 0, 외부 호출 0).

use std::collections::HashMap;
use std::sync::LazyLock;

use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OptionalExtension, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::{column_exists, table_exists};

/// lib/sourcingPolicy.ts KEYWORD_POLICY 중 이 서버가 쓰는 값 — tests/equivalence.rs 가 TS 값과 대조한다.
pub const INTAKE_MIN_MONTHLY_QC: i64 = 1_000;
pub const MAX_MONTHLY_QC: i64 = 60_000;
pub const MAX_PER_MID_CATEGORY: i64 = 3;
/// lib/db.ts NO_CAT2
pub const NO_CAT2: &str = "(중분류 없음)";
/// 한 응답의 행 상한(계약 — categoryKeywords 기본 limit 과 같다)
pub const MAX_ROWS: usize = 400;
/// app/api/keywords/resolve/route.ts RECOMMEND_DEFAULT_LIMIT
pub const RECOMMEND_DEFAULT_LIMIT: i64 = 12;
pub const RECOMMEND_MAX_LIMIT: i64 = 300;

type R<T> = Result<T, String>;

fn e2s(e: rusqlite::Error) -> String {
    e.to_string()
}

/// `toLocaleString("ko-KR")` — 정수의 세 자리 쉼표
pub fn thousands(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    if n < 0 { format!("-{out}") } else { out }
}

/// lib/db.ts REPORT_SCOPE_LABEL
pub fn report_scope_label() -> String {
    format!(
        "월 {}회 이상 · 광고 클릭이 있는 탐색 키워드",
        thousands(INTAKE_MIN_MONTHLY_QC)
    )
}

fn scope_sql() -> String {
    format!("k.total_qc >= {INTAKE_MIN_MONTHLY_QC} AND (k.pc_clk > 0 OR k.mobile_clk > 0)")
}

/// keywordLineageSql 의 SQL 조각
pub struct Lineage {
    pub joins: String,
    pub top: String,
    pub mid: String,
    pub path: String,
    pub source: String,
}

/// 소속 = ① 쿠팡 판정 ② 키워드 자신이 큐레이션 시드면 그 계보(lself) ③ 없으면 None(분류 대기).
/// 발굴 시드(ls)의 계보는 물려주지 않는다 — ls 는 풀 판정(발굴 시드 켜짐·법무 경로, load_rows)만 읽는다.
pub fn lineage(conn: &Connection, kd: &str) -> R<Lineage> {
    let seed_joins = format!(
        "LEFT JOIN seed_universe ls ON ls.seed = {kd}.seed \
         LEFT JOIN seed_universe lself ON lself.seed = {kd}.keyword AND lself.cat1 IS NOT NULL"
    );
    let seed_path = "lself.path".to_string();
    let seed_source = "CASE WHEN lself.seed IS NOT NULL THEN 'seed' END".to_string();
    if !table_exists(conn, "keyword_category_predict")? {
        return Ok(Lineage {
            joins: seed_joins,
            top: "lself.cat1".into(),
            mid: "lself.cat2".into(),
            path: seed_path,
            source: seed_source,
        });
    }
    let predicted = "lp.keyword IS NOT NULL";
    Ok(Lineage {
        joins: format!(
            "LEFT JOIN keyword_category_predict lp ON lp.keyword = {kd}.keyword AND lp.status = 'ok' {seed_joins}"
        ),
        top: format!("CASE WHEN {predicted} THEN lp.top_category ELSE lself.cat1 END"),
        mid: format!("CASE WHEN {predicted} THEN lp.mid_category ELSE lself.cat2 END"),
        path: format!("CASE WHEN {predicted} THEN lp.category_path ELSE {seed_path} END"),
        source: format!("CASE WHEN {predicted} THEN 'coupang-predict' ELSE {seed_source} END"),
    })
}

/// lib/db.ts productFilter
pub fn product_filter(conn: &Connection, alias: &str) -> R<String> {
    let mut sql = String::new();
    if column_exists(conn, "keyword_category", "is_product")? {
        sql.push_str(&format!(" AND COALESCE({alias}.is_product, 1) = 1"));
    }
    if column_exists(conn, "keyword_category", "sourcing_fit")? {
        sql.push_str(&format!(" AND COALESCE({alias}.sourcing_fit, 1) = 1"));
    }
    Ok(sql)
}

/// keyword_daily 최신 스냅샷(표가 없으면 None)
pub fn latest_snapshot(conn: &Connection) -> R<Option<String>> {
    if !table_exists(conn, "keyword_daily")? {
        return Ok(None);
    }
    conn.query_row("SELECT MAX(snapshot_date) FROM keyword_daily", [], |r| r.get(0))
        .map_err(e2s)
}

/// keyword_score 최신 채점 스냅샷 — keywordScores 와 같은 기준(표가 없으면 None)
pub fn latest_scored(conn: &Connection) -> R<Option<String>> {
    if !table_exists(conn, "keyword_score")? {
        return Ok(None);
    }
    conn.query_row("SELECT MAX(snapshot_date) FROM keyword_score", [], |r| r.get(0))
        .map_err(e2s)
}

/// 채점 스냅샷의 채점 시각(keyword_score_run.scored_at)
pub fn scored_at(conn: &Connection, snapshot: &str) -> R<Option<String>> {
    if !table_exists(conn, "keyword_score_run")? {
        return Ok(None);
    }
    conn.query_row(
        "SELECT scored_at FROM keyword_score_run WHERE snapshot_date = ?1",
        [snapshot],
        |r| r.get(0),
    )
    .optional()
    .map_err(e2s)
}

// ─────────────────────────────────────────────────────────────────────────
// recommendKeywords(screen) 이식
// ─────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default)]
pub struct RecommendFilters {
    pub min_monthly_qc: Option<f64>,
    pub max_monthly_qc: Option<f64>,
    pub min_supply_count: Option<f64>,
    pub min_coverage: Option<f64>,
    pub top_category: Option<String>,
    pub mid_category: Option<String>,
    pub verdict: Option<String>,
    pub keyword_like: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub keyword: String,
    pub score: i64,
    pub coverage: f64,
    pub top: Option<String>,
    pub mid: Option<String>,
    pub verdict: String,
    pub reason: String,
    pub monthly_qc: i64,
    pub supply_count: Option<i64>,
    pub components: Value,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecommendTotals {
    pub passed: i64,
    pub pending: i64,
    pub legal_excluded: i64,
    pub scope_excluded: i64,
    pub unclassified: i64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecommendResult {
    pub rows: Vec<Pick>,
    pub snapshot_date: Option<String>,
    pub scored_at: Option<String>,
    pub reason: Option<String>,
    pub pool_size: i64,
    pub totals: RecommendTotals,
}

/// LIKE 부분일치 인자 — 사용자가 친 `\ % _` 는 글자 그대로(sourcingRun.ts likeArg)
pub fn like_arg(value: &str) -> String {
    let mut out = String::from("%");
    for ch in value.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('%');
    out
}

fn pool_filter(exclude: &[String], f: &RecommendFilters) -> (String, Vec<SqlValue>) {
    let mut clauses: Vec<String> = Vec::new();
    let mut params: Vec<SqlValue> = Vec::new();
    if !exclude.is_empty() {
        clauses.push(format!(
            "keyword NOT IN ({})",
            vec!["?"; exclude.len()].join(",")
        ));
        params.extend(exclude.iter().map(|k| SqlValue::Text(k.clone())));
    }
    if let Some(v) = f.min_monthly_qc {
        clauses.push("monthly_qc >= ?".into());
        params.push(SqlValue::Real(v));
    }
    if let Some(v) = f.max_monthly_qc {
        clauses.push("monthly_qc <= ?".into());
        params.push(SqlValue::Real(v));
    }
    if let Some(v) = f.min_supply_count {
        clauses.push("supply_count IS NOT NULL AND supply_count >= ?".into());
        params.push(SqlValue::Real(v));
    }
    if let Some(v) = f.min_coverage {
        clauses.push("coverage >= ?".into());
        params.push(SqlValue::Real(v));
    }
    if let Some(v) = f.top_category.as_ref().filter(|s| !s.is_empty()) {
        clauses.push("top_category = ?".into());
        params.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = f.mid_category.as_ref().filter(|s| !s.is_empty()) {
        clauses.push("mid_category = ?".into());
        params.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = f.keyword_like.as_ref().filter(|s| !s.is_empty()) {
        clauses.push("keyword LIKE ? ESCAPE '\\'".into());
        params.push(SqlValue::Text(like_arg(v)));
    }
    let sql = if clauses.is_empty() {
        String::new()
    } else {
        format!(" AND {}", clauses.join(" AND "))
    };
    (sql, params)
}

/// recommendKeywords(db, { lane: "screen", limit, snapshotDate, filters }) — 화면 레인만(자동 레인은 Node 자동 소싱 몫).
pub fn recommend(
    conn: &Connection,
    limit: i64,
    snapshot_date: Option<&str>,
    filters: &RecommendFilters,
) -> R<RecommendResult> {
    let empty = |snapshot: Option<String>, reason: &str| RecommendResult {
        rows: Vec::new(),
        snapshot_date: snapshot,
        scored_at: None,
        reason: Some(reason.to_string()),
        pool_size: 0,
        totals: RecommendTotals::default(),
    };
    if !table_exists(conn, "keyword_score")? || !table_exists(conn, "keyword_score_run")? {
        return Ok(empty(
            None,
            "아직 채점 전입니다 — 수집이 한 번도 끝나지 않았습니다(점수 저장 표 없음)",
        ));
    }
    let snapshot = match snapshot_date {
        Some(s) => Some(s.to_string()),
        None => latest_snapshot(conn)?,
    };
    let Some(snapshot) = snapshot else {
        return Ok(empty(None, "아직 수집된 스냅샷이 없습니다"));
    };
    let run: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT scored_at, unclassified FROM keyword_score_run WHERE snapshot_date = ?1",
            [&snapshot],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(e2s)?;
    let Some((run_scored_at, run_unclassified)) = run else {
        let reason = format!(
            "아직 채점 전입니다 — {snapshot} 스냅샷의 저장된 점수가 없습니다(수집이 끝나면 저장됩니다)"
        );
        return Ok(empty(Some(snapshot), &reason));
    };
    if !column_exists(conn, "keyword_score", "scope_blocked")? {
        return Ok(empty(
            Some(snapshot),
            "채점 표가 옛 형식입니다 — 범위 제외 열(scope_blocked)이 없습니다. 수집기 초기화(ensureSourcingDb)를 거친 뒤 다시 읽으십시오",
        ));
    }

    let exclude: Vec<String> = Vec::new();
    let (base_sql, base_params) = pool_filter(&exclude, filters);
    let pool_where = format!("snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 0{base_sql}");
    let mut pool_params = vec![SqlValue::Text(snapshot.clone())];
    pool_params.extend(base_params);

    let count = |where_: &str, params: &[SqlValue]| -> R<i64> {
        conn.query_row(
            &format!("SELECT COUNT(*) AS n FROM keyword_score WHERE {where_}"),
            params_from_iter(params.iter()),
            |r| r.get::<_, i64>(0),
        )
        .map_err(e2s)
    };
    let (before_sql, before_params) = pool_filter(&exclude, &RecommendFilters::default());
    let mut before = vec![SqlValue::Text(snapshot.clone())];
    before.extend(before_params);
    let pool_size = count(
        &format!("snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 0{before_sql}"),
        &before,
    )?;
    let legal_excluded = count(&format!("snapshot_date = ? AND legal_blocked = 1{before_sql}"), &before)?;
    let scope_excluded = count(
        &format!("snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 1{before_sql}"),
        &before,
    )?;
    let passed = count(&format!("{pool_where} AND verdict_screen = '통과'"), &pool_params)?;
    let pending = count(&format!("{pool_where} AND verdict_screen = '확인 대기'"), &pool_params)?;

    // 상위›중위당 MAX_PER_MID_CATEGORY — keyword_score.top/mid_category 는 lineage() 와 같은 소속 식으로 적힌다
    // (lib/sourcingCollector.ts storeKeywordScores). 소속이 없는 분류 대기(top NULL)는 한 분야가 아니므로 키워드마다 따로
    // 세어 상한에 묶지 않는다 — 한 묶음으로 세면 분류 대기가 3개만 남고 나머지가 추천에서 숨는다.
    let select_sql = format!(
        "WITH pool AS (
           SELECT keyword, score, coverage, top_category, mid_category, monthly_qc, supply_count,
                  verdict_screen AS verdict, reason_screen AS reason, components
             FROM keyword_score
            WHERE {pool_where} AND verdict_screen = ?
         ),
         ranked AS (
           SELECT *, ROW_NUMBER() OVER (
                       PARTITION BY CASE WHEN top_category IS NULL THEN keyword END, top_category, mid_category
                       ORDER BY score DESC, monthly_qc DESC, keyword ASC) AS rn
             FROM pool
         )
         SELECT keyword, score, coverage, top_category, mid_category, monthly_qc, supply_count, verdict, reason, components
           FROM ranked
          WHERE rn <= ?
          ORDER BY score DESC, monthly_qc DESC, keyword ASC
          LIMIT ?"
    );
    let mut stmt = conn.prepare(&select_sql).map_err(e2s)?;
    let wanted: Vec<String> = match &filters.verdict {
        Some(v) => vec![v.clone()],
        None => vec!["통과".to_string(), "확인 대기".to_string()],
    };
    let mut rows = Vec::new();
    for verdict in wanted {
        let mut params = pool_params.clone();
        params.push(SqlValue::Text(verdict));
        params.push(SqlValue::Integer(MAX_PER_MID_CATEGORY));
        params.push(SqlValue::Integer(limit));
        let mapped = stmt
            .query_map(params_from_iter(params.iter()), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, f64>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                ))
            })
            .map_err(e2s)?;
        for row in mapped {
            let (keyword, score, coverage, top, mid, monthly_qc, supply_count, verdict, reason, components) =
                row.map_err(e2s)?;
            let components: Value = serde_json::from_str(&components)
                .map_err(|e| format!("{keyword} 성분(components) JSON 해석 실패: {e}"))?;
            rows.push(Pick {
                keyword,
                score,
                coverage,
                top,
                mid,
                verdict,
                reason,
                monthly_qc,
                supply_count,
                components,
            });
        }
    }
    Ok(RecommendResult {
        rows,
        snapshot_date: Some(snapshot),
        scored_at: Some(run_scored_at),
        reason: None,
        pool_size,
        totals: RecommendTotals {
            passed,
            pending,
            legal_excluded,
            scope_excluded,
            unclassified: run_unclassified.unwrap_or(0),
        },
    })
}

/// 추천 풀 창(scoreKeywordSnapshot 의 풀 조건) 안에서 분류는 끝났는데 비상품·소싱 부적합으로 빠진 수.
/// 분류 대기(NULL)는 totals.unclassified 가 센다 — 겹치지 않게 둘 다 NOT NULL 인 것만.
pub fn recommend_non_product(conn: &Connection, snapshot: &str) -> R<i64> {
    for table in ["keyword_daily", "seed_universe", "keyword_category"] {
        if !table_exists(conn, table)? {
            return Ok(0);
        }
    }
    conn.query_row(
        "SELECT COUNT(*)
           FROM keyword_daily d
           JOIN seed_universe su ON su.seed = d.seed AND su.active = 1
           JOIN keyword_category c ON c.keyword = d.keyword
          WHERE d.snapshot_date = ?1
            AND d.total_qc BETWEEN ?2 AND ?3
            AND (COALESCE(d.mobile_clk, 0) + COALESCE(d.pc_clk, 0)) > 0
            AND c.is_product IS NOT NULL AND c.sourcing_fit IS NOT NULL
            AND (c.is_product = 0 OR c.sourcing_fit = 0)",
        rusqlite::params![snapshot, INTAKE_MIN_MONTHLY_QC, MAX_MONTHLY_QC],
        |r| r.get(0),
    )
    .map_err(e2s)
}

// ─────────────────────────────────────────────────────────────────────────
// categoryKeywords · keywordScores · starredPortfolio 이식
// ─────────────────────────────────────────────────────────────────────────

/// categoryKeywords 의 한 줄(TS CategoryKeywordRow)
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct CategoryKeywordRow {
    pub keyword: String,
    pub cat2: Option<String>,
    pub cat_path: Option<String>,
    pub source: Option<String>,
    pub total_qc: i64,
    pub pl_avg_depth: f64,
    pub comp_idx: String,
    pub status: Option<String>,
    pub gate_note: Option<String>,
    pub match_n: Option<i64>,
}

/// 범위 모집단을 고르는 기준 — 카테고리 범위(cat)와 시장 범위(market)가 같은 모집단 식(스냅샷 · SCOPE_SQL · 비상품 제외)을 쓴다.
pub enum CatPick<'a> {
    /// 소속 상위 = cat1, 중위 = cat2(NO_CAT2 = 중위 없음)
    TopMid { cat1: &'a str, cat2: Option<&'a str> },
    /// 소속 경로(lineage path)가 include 중 하나와 같거나 그 아래(" > " 경계) — exclude 아래는 뺀다(큐레이션 시장 앵커·제외)
    Paths { include: &'a [String], exclude: &'a [String] },
}

/// 경로 접두 일치 SQL — curated::under_path 와 같은 규칙(같은 경로 또는 `prefix > ` 로 시작). LIKE 를 쓰지 않아 경로 글자를 이스케이프할 일이 없다.
fn under_path_sql(path_expr: &str, param: usize) -> String {
    format!("({path_expr} = ?{param} OR substr({path_expr}, 1, length(?{param}) + 3) = ?{param} || ' > ')")
}

/// 모집단 WHERE 조각 — 스냅샷과 고르는 기준의 인자를 params 뒤에 붙인다.
fn pick_where(lin: &Lineage, snapshot: &str, pick: &CatPick, params: &mut Vec<SqlValue>) -> Vec<String> {
    params.push(SqlValue::Text(snapshot.into()));
    let mut where_ = vec![format!("k.snapshot_date = ?{}", params.len()), scope_sql()];
    match pick {
        CatPick::TopMid { cat1, cat2 } => {
            params.push(SqlValue::Text((*cat1).into()));
            where_.push(format!("{} = ?{}", lin.top, params.len()));
            if let Some(c2) = cat2 {
                if *c2 == NO_CAT2 {
                    where_.push(format!("TRIM(COALESCE({},'')) = ''", lin.mid));
                } else {
                    params.push(SqlValue::Text((*c2).into()));
                    where_.push(format!("TRIM(COALESCE({},'')) = ?{}", lin.mid, params.len()));
                }
            }
        }
        CatPick::Paths { include, exclude } => {
            if include.is_empty() {
                where_.push("0".into());
            } else {
                let mut any = Vec::new();
                for p in include.iter() {
                    params.push(SqlValue::Text(p.clone()));
                    any.push(under_path_sql(&lin.path, params.len()));
                }
                where_.push(format!("({})", any.join(" OR ")));
            }
            for p in exclude.iter() {
                params.push(SqlValue::Text(p.clone()));
                where_.push(format!("NOT {}", under_path_sql(&lin.path, params.len())));
            }
        }
    }
    where_
}

/// categoryKeywords(cat1, cat2) — `limit` 이 None 이면 상한 없이 전부(정렬: 월 검색↓ · 키워드↑ — 같은 검색량의 순서를 고정한다).
pub fn category_keywords(
    conn: &Connection,
    snapshot: &str,
    cat1: &str,
    cat2: Option<&str>,
    limit: Option<i64>,
) -> R<Vec<CategoryKeywordRow>> {
    pick_keywords(conn, snapshot, &CatPick::TopMid { cat1, cat2 }, limit)
}

/// 고른 모집단의 키워드 행(categoryKeywords 와 같은 열·정렬)
pub fn pick_keywords(
    conn: &Connection,
    snapshot: &str,
    pick: &CatPick,
    limit: Option<i64>,
) -> R<Vec<CategoryKeywordRow>> {
    let has_match = table_exists(conn, "product_match")?;
    let has_watch = table_exists(conn, "watchlist")?;
    let lin = lineage(conn, "k")?;
    let match_col = if has_match {
        "(SELECT COUNT(*) FROM product_match pm WHERE pm.keyword = k.keyword AND pm.verdict='matched') AS match_n"
    } else {
        "NULL AS match_n"
    };
    let mut params: Vec<SqlValue> = Vec::new();
    let mut where_ = pick_where(&lin, snapshot, pick, &mut params);
    where_.push(format!("1=1{}", product_filter(conn, "c")?));
    let limit_sql = match limit {
        Some(n) => {
            params.push(SqlValue::Integer(n));
            format!("LIMIT ?{}", params.len())
        }
        None => String::new(),
    };
    let sql = format!(
        "SELECT k.keyword AS keyword, {mid} AS cat2, {path} AS cat_path, {source} AS source,
                COALESCE(k.total_qc,0) AS total_qc,
                COALESCE(k.pl_avg_depth,0) AS pl_avg_depth,
                COALESCE(k.comp_idx,'—') AS comp_idx,
                {watch_cols},
                {match_col}
         FROM keyword_daily k
         LEFT JOIN keyword_category c ON c.keyword = k.keyword
         {joins}
         {watch_join}
         WHERE {where_}
         ORDER BY total_qc DESC, keyword ASC
         {limit_sql}",
        mid = lin.mid,
        path = lin.path,
        source = lin.source,
        watch_cols = if has_watch {
            "w.status, w.gate_note"
        } else {
            "NULL AS status, NULL AS gate_note"
        },
        joins = lin.joins,
        watch_join = if has_watch {
            "LEFT JOIN watchlist w ON w.keyword = k.keyword"
        } else {
            ""
        },
        where_ = where_.join(" AND "),
    );
    let mut stmt = conn.prepare(&sql).map_err(e2s)?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), |r| {
            Ok(CategoryKeywordRow {
                keyword: r.get(0)?,
                cat2: r.get(1)?,
                cat_path: r.get(2)?,
                source: r.get(3)?,
                total_qc: r.get(4)?,
                pl_avg_depth: r.get(5)?,
                comp_idx: r.get(6)?,
                status: r.get(7)?,
                gate_note: r.get(8)?,
                match_n: r.get(9)?,
            })
        })
        .map_err(e2s)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(e2s)
}

/// 비상품 제외를 빼고 센 카테고리 모집단 수 — "비상품으로 빠진 수" = 이것 − categoryKeywords 행 수
pub fn category_count(conn: &Connection, snapshot: &str, cat1: &str, cat2: Option<&str>) -> R<i64> {
    pick_count(conn, snapshot, &CatPick::TopMid { cat1, cat2 })
}

/// 비상품 제외를 빼고 센 모집단 수 — "비상품으로 빠진 수" = 이것 − pick_keywords 행 수
pub fn pick_count(conn: &Connection, snapshot: &str, pick: &CatPick) -> R<i64> {
    let lin = lineage(conn, "k")?;
    let mut params: Vec<SqlValue> = Vec::new();
    let where_ = pick_where(&lin, snapshot, pick, &mut params);
    conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM keyword_daily k {joins} WHERE {where_}",
            joins = lin.joins,
            where_ = where_.join(" AND ")
        ),
        params_from_iter(params.iter()),
        |r| r.get(0),
    )
    .map_err(e2s)
}

/// 시장 트리 재료 한 줄 — 모집단(pick_keywords 와 같은 스냅샷·SCOPE_SQL·비상품 제외) 키워드의 소속 경로와 채점 통과 여부
pub struct PathRow {
    pub path: String,
    /// 채점 스냅샷의 통과(법무·범위 제외 아님)
    pub passed: bool,
}

/// 소속 경로가 있는 모집단 전부 — 시장 트리가 Rust 에서 시장·노드별로 나눈다(한 번만 읽는다).
pub fn population_paths(conn: &Connection, snapshot: &str, scored: Option<&str>) -> R<Vec<PathRow>> {
    let lin = lineage(conn, "k")?;
    let mut params: Vec<SqlValue> = vec![SqlValue::Text(snapshot.into())];
    let where_ = [
        "k.snapshot_date = ?1".to_string(),
        scope_sql(),
        format!("{} IS NOT NULL", lin.path),
        format!("1=1{}", product_filter(conn, "c")?),
    ];
    let (score_join, passed) = match scored {
        Some(s) if table_exists(conn, "keyword_score")? => {
            params.push(SqlValue::Text(s.into()));
            let scope = if column_exists(conn, "keyword_score", "scope_blocked")? {
                " AND s.scope_blocked = 0"
            } else {
                ""
            };
            (
                format!("LEFT JOIN keyword_score s ON s.snapshot_date = ?{} AND s.keyword = k.keyword", params.len()),
                format!("CASE WHEN s.verdict_screen = '통과' AND s.legal_blocked = 0{scope} THEN 1 ELSE 0 END"),
            )
        }
        _ => (String::new(), "0".to_string()),
    };
    let sql = format!(
        "SELECT {path} AS path, {passed} AS passed
           FROM keyword_daily k
           LEFT JOIN keyword_category c ON c.keyword = k.keyword
           {joins}
           {score_join}
          WHERE {where_}",
        path = lin.path,
        joins = lin.joins,
        where_ = where_.join(" AND "),
    );
    let mut stmt = conn.prepare(&sql).map_err(e2s)?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), |r| {
            Ok(PathRow {
                path: r.get(0)?,
                passed: r.get::<_, i64>(1)? == 1,
            })
        })
        .map_err(e2s)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(e2s)
}

/// categoryKeywords 의 cat2s — 범위 안에 실제로 키워드가 있는 중분류(이름순)
pub fn category_mids(conn: &Connection, snapshot: &str, cat1: &str) -> R<Vec<String>> {
    let lin = lineage(conn, "k")?;
    let sql = format!(
        "SELECT DISTINCT COALESCE(NULLIF(TRIM({mid}),''), ?3) AS c2
           FROM keyword_daily k
           LEFT JOIN keyword_category c ON c.keyword = k.keyword
           {joins}
          WHERE {top} = ?1
            AND k.snapshot_date = ?2 AND {scope}{pf}
          ORDER BY 1",
        mid = lin.mid,
        joins = lin.joins,
        top = lin.top,
        scope = scope_sql(),
        pf = product_filter(conn, "c")?,
    );
    let mut stmt = conn.prepare(&sql).map_err(e2s)?;
    let rows = stmt
        .query_map(rusqlite::params![cat1, snapshot, NO_CAT2], |r| r.get::<_, String>(0))
        .map_err(e2s)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(e2s)
}

/// keywordScores 한 줄(TS KeywordScoreRow)
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeywordScoreRow {
    pub score: i64,
    pub coverage: f64,
    pub verdict: Option<String>,
    pub reason: Option<String>,
    pub top: Option<String>,
    pub mid: Option<String>,
    pub supply_count: Option<i64>,
    pub legal_blocked: bool,
    pub blocked_reason: Option<String>,
    pub scope_blocked: bool,
    pub scope_reason: Option<String>,
}

/// keywordScores(keywords) — 최신 채점 스냅샷에서 읽는다. 표·채점이 없으면 빈 map.
pub fn keyword_scores(conn: &Connection, keywords: &[String]) -> R<HashMap<String, KeywordScoreRow>> {
    let mut out = HashMap::new();
    if keywords.is_empty() || !table_exists(conn, "keyword_score")? {
        return Ok(out);
    }
    let Some(snap) = latest_scored(conn)? else {
        return Ok(out);
    };
    let has_scope = column_exists(conn, "keyword_score", "scope_blocked")?;
    let sql = format!(
        "SELECT keyword, score, coverage, verdict_screen, reason_screen, top_category, mid_category,
                supply_count, legal_blocked, blocked_reason,
                {}
           FROM keyword_score WHERE snapshot_date = ?1 AND keyword = ?2",
        if has_scope {
            "scope_blocked, scope_reason"
        } else {
            "0 AS scope_blocked, NULL AS scope_reason"
        }
    );
    let mut stmt = conn.prepare(&sql).map_err(e2s)?;
    for keyword in keywords {
        let row = stmt
            .query_row(rusqlite::params![snap, keyword], |r| {
                Ok(KeywordScoreRow {
                    score: r.get(1)?,
                    coverage: r.get(2)?,
                    verdict: r.get(3)?,
                    reason: r.get(4)?,
                    top: r.get(5)?,
                    mid: r.get(6)?,
                    supply_count: r.get(7)?,
                    legal_blocked: r.get::<_, i64>(8)? == 1,
                    blocked_reason: r.get(9)?,
                    scope_blocked: r.get::<_, i64>(10)? == 1,
                    scope_reason: r.get(11)?,
                })
            })
            .optional()
            .map_err(e2s)?;
        if let Some(row) = row {
            out.insert(keyword.clone(), row);
        }
    }
    Ok(out)
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PortfolioTopic {
    pub topic: String,
    pub n: i64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Portfolio {
    pub topics: Vec<PortfolioTopic>,
    pub total: i64,
    pub warning: Option<String>,
}

/// starredPortfolio — 표가 없으면 빈 목록
pub fn starred_portfolio(conn: &Connection) -> R<Vec<PortfolioTopic>> {
    if !table_exists(conn, "watchlist")? {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT COALESCE(NULLIF(seed,''),'미지정') AS topic, COUNT(*) AS n
               FROM watchlist WHERE status='starred' GROUP BY 1 ORDER BY n DESC",
        )
        .map_err(e2s)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PortfolioTopic {
                topic: r.get(0)?,
                n: r.get(1)?,
            })
        })
        .map_err(e2s)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(e2s)
}

/// portfolioVerdict(topics, 0.6)
pub fn portfolio_verdict(topics: Vec<PortfolioTopic>) -> Portfolio {
    let total: i64 = topics.iter().map(|t| t.n).sum();
    if total == 0 {
        return Portfolio {
            topics,
            total,
            warning: None,
        };
    }
    // [...topics].sort((a,b) => b.n - a.n)[0] — 안정 정렬이라 같은 수면 앞의 것
    let mut top = &topics[0];
    for t in &topics {
        if t.n > top.n {
            top = t;
        }
    }
    let share = top.n as f64 / total as f64;
    let warning = if share >= 0.6 && topics.len() > 1 {
        // Math.round — 양수에서 반올림(.5 는 올림)
        let pct = (share * 100.0 + 0.5).floor() as i64;
        Some(format!(
            "{} 집중도 {pct}% — 공급사·정책 변동에 함께 영향을 받습니다",
            top.topic
        ))
    } else {
        None
    };
    Portfolio {
        topics,
        total,
        warning,
    }
}

// ─────────────────────────────────────────────────────────────────────────
// 등급 — lib/grade.ts
// ─────────────────────────────────────────────────────────────────────────

pub type Grade = &'static str;

#[derive(Deserialize)]
struct GradeCutoffs<T> {
    a: T,
    b: T,
    c: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GradePolicy {
    reference_cutoffs: GradeCutoffs<i64>,
    percentile_cutoffs: GradeCutoffs<f64>,
    minimum_population: usize,
}

// TS lib/grade.ts와 같은 파일을 빌드에 포함한다. 복사된 상수가 조용히 뒤처지지 않게 한다.
static GRADE_POLICY: LazyLock<GradePolicy> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../ui/src/lib/api/contract/keywordPolicy.json"))
        .expect("keyword grade policy must be valid")
});
pub static REFERENCE_CUTOFFS: LazyLock<(i64, i64, i64)> = LazyLock::new(|| {
    let c = &GRADE_POLICY.reference_cutoffs;
    (c.a, c.b, c.c)
});
pub static DEFAULT_CUTOFFS: LazyLock<(f64, f64, f64)> = LazyLock::new(|| {
    let c = &GRADE_POLICY.percentile_cutoffs;
    (c.a, c.b, c.c)
});

/// gradeByReference
pub fn grade_by_reference(score: i64) -> Grade {
    let (a, b, c) = *REFERENCE_CUTOFFS;
    if score >= a {
        "A"
    } else if score >= b {
        "B"
    } else if score >= c {
        "C"
    } else {
        "D"
    }
}

/// 등급 모집단 — gradeByPercentile 의 컷 점수(표본 20 미만이면 None)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Grader {
    pub cuts: Option<(i64, i64, i64)>,
}

impl Grader {
    pub fn from_scores(mut scores: Vec<i64>) -> Self {
        scores.sort_by(|a, b| b.cmp(a));
        if scores.len() < GRADE_POLICY.minimum_population {
            return Self { cuts: None };
        }
        let at = |ratio: f64| {
            let i = ((scores.len() as f64) * ratio).floor() as usize;
            scores[i.min(scores.len() - 1)]
        };
        let (a, b, c) = *DEFAULT_CUTOFFS;
        Self {
            cuts: Some((at(a), at(b), at(c))),
        }
    }

    /// byPercentile(score) ?? gradeByReference(score)
    pub fn grade(&self, score: i64) -> Grade {
        match self.cuts {
            Some((ta, tb, tc)) => {
                if score >= ta {
                    "A"
                } else if score >= tb {
                    "B"
                } else if score >= tc {
                    "C"
                } else {
                    "D"
                }
            }
            None => grade_by_reference(score),
        }
    }

    pub fn basis(&self) -> &'static str {
        if self.cuts.is_some() { "percentile" } else { "reference" }
    }
}

/// 채점 스냅샷의 추천 풀(법무·범위 제외 뺀 keyword_score) 점수로 등급 모집단을 만든다.
pub fn grader(conn: &Connection, score_snapshot: &str) -> R<Grader> {
    let scope = if column_exists(conn, "keyword_score", "scope_blocked")? {
        " AND scope_blocked = 0"
    } else {
        ""
    };
    let mut stmt = conn
        .prepare(&format!(
            "SELECT score FROM keyword_score WHERE snapshot_date = ?1 AND legal_blocked = 0{scope}"
        ))
        .map_err(e2s)?;
    let rows = stmt
        .query_map([score_snapshot], |r| r.get::<_, i64>(0))
        .map_err(e2s)?;
    Ok(Grader::from_scores(
        rows.collect::<Result<Vec<_>, _>>().map_err(e2s)?,
    ))
}

// ─────────────────────────────────────────────────────────────────────────
// 공용 행
// ─────────────────────────────────────────────────────────────────────────

/// 계약 KeywordRow — keyword_lookup.row_json 도 이 모양(모르는 필드는 거절한다).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeywordRow {
    pub keyword: String,
    pub top: Option<String>,
    pub mid: Option<String>,
    pub category_source: Option<String>,
    #[serde(serialize_with = "num")]
    pub monthly_qc: Option<f64>,
    #[serde(serialize_with = "num")]
    pub bid3: Option<f64>,
    #[serde(serialize_with = "num")]
    pub supply_count: Option<f64>,
    #[serde(serialize_with = "num")]
    pub coverage: Option<f64>,
    #[serde(serialize_with = "num")]
    pub score: Option<f64>,
    pub grade: Option<String>,
    pub lane: Option<String>,
    pub excluded_kind: Option<String>,
    pub reason: Option<String>,
    pub watch: Option<String>,
    /// "왜 지금 추천하나" 사유 카드 — keyword_score.reasons(수집 끝 채점 때 굳힌 JSON) 그대로. 채점 행이 없거나 옛 행이면 빈 배열.
    /// keyword_lookup.row_json 은 사유가 생기기 전에 저장된 행이 남아 있다 — 그 행은 필드가 없으므로 빈 배열(= 옛 행, 화면 "사유 기록 없음").
    #[serde(default)]
    pub reasons: Vec<KeywordReason>,
}

/// 계약 SignalKind — 모르는 이름은 역직렬화에서 거절한다(조용히 버리지 않는다)
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SignalKind {
    SalesVelocity,
    /// 폐기(2026-10-11) — 옛 채점 행을 읽으려고 이름만 남긴다. parse_reasons 가 읽을 때 뺀다(lib/db.ts RETIRED_SIGNALS 와 같다)
    PriceRoom,
    SearchMomentum,
    Seasonality,
    Overheat,
    SupplyStability,
    MyResults,
}

/// 계약 KeywordReason.tone
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReasonTone {
    Good,
    Caution,
    Unknown,
}

/// 계약 KeywordReason — 사유 한 줄(순서·개수는 쓰는 쪽 lib/keywordSignals.ts 가 정한 그대로 싣는다)
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeywordReason {
    pub signal: SignalKind,
    pub tone: ReasonTone,
    pub text: String,
    /// 🔴 키 필수(값은 날짜 글자 또는 null) — serde 는 Option 필드가 빠지면 None 으로 받는데, 그러면 Node 엄격 파서
    /// (lib/db.ts parseKeywordReasons — asOf 키가 없으면 해석 실패)와 판정이 갈린다. deserialize_with 를 달면 빠진 키가 오류가 된다.
    #[serde(deserialize_with = "Option::deserialize")]
    pub as_of: Option<String>,
}

/// keyword_score.reasons 한 칸 → 사유 목록. NULL(옛 행) = 빈 배열.
/// 🔴 해석 실패는 빈 배열로 삼키지 않는다 — 같은 표의 components 해석 실패(recommend)와 같이 응답 오류(500)로 올린다.
///    쓰는 쪽이 우리 서버(수집 끝 채점) 하나라 손상 = 결함이고, 빈 카드로 보이면 "사유 기록 없음"(옛 행)과 구분되지 않는다.
///    계약에 행 단위 오류 칸이 없어(SignalKind 에 "기록 손상"이 없다) 행에 가짜 사유 줄을 만들지 않는다.
pub fn parse_reasons(keyword: &str, raw: Option<&str>) -> R<Vec<KeywordReason>> {
    match raw {
        None => Ok(Vec::new()),
        Some(json) => serde_json::from_str::<Vec<KeywordReason>>(json)
            .map(|v| v.into_iter().filter(|r| r.signal != SignalKind::PriceRoom).collect())
            .map_err(|e| format!("{keyword} 사유 카드(keyword_score.reasons) JSON 해석 실패: {e}")),
    }
}

/// 행 하나를 만들 재료(저장분 그대로)
#[derive(Clone, Debug, Default)]
pub struct RowData {
    pub keyword: String,
    /// 행 스냅샷(keyword_daily)에 있는가
    pub in_snapshot: bool,
    pub total_qc: Option<i64>,
    pub bid3: Option<i64>,
    pub top: Option<String>,
    pub mid: Option<String>,
    /// 소속 경로(keywordLineageSql path)
    pub path: Option<String>,
    pub source: Option<String>,
    pub score: Option<ScoreData>,
    pub is_product: Option<i64>,
    pub sourcing_fit: Option<i64>,
    pub product_note: Option<String>,
    pub status: Option<String>,
    pub gate_note: Option<String>,
    pub supply: Option<i64>,
    pub match_n: Option<i64>,
    /// 풀 판정 재료(행 스냅샷) — 광고 클릭 합 · 발굴 시드 켜짐 · 시드 경로 · 성인 판정 · 분류 행 존재
    pub clicks: Option<f64>,
    pub seed_active: Option<i64>,
    pub seed_path: Option<String>,
    pub adult: Option<i64>,
    pub has_category: bool,
    /// 채점 행이 없는 키워드의 풀 판정(poolExclusion) — 채점 행이 있으면 None
    pub pool: Option<Pool>,
}

#[derive(Clone, Debug, Default)]
pub struct ScoreData {
    pub score: i64,
    pub coverage: f64,
    pub verdict: Option<String>,
    pub reason: Option<String>,
    pub legal_blocked: bool,
    pub blocked_reason: Option<String>,
    pub scope_blocked: bool,
    pub scope_reason: Option<String>,
    pub scored_at: Option<String>,
    /// keyword_score.reasons 해석본(열이 없거나 NULL 이면 빈 배열)
    pub reasons: Vec<KeywordReason>,
}

/// lib/lineageLabel.ts LINEAGE_SOURCE_LABEL
pub fn lineage_label(source: Option<&str>) -> Option<String> {
    match source? {
        "coupang-predict" => Some("쿠팡 판정".into()),
        "seed" => Some("수집 계보".into()),
        "datalab" => Some("데이터랩 분야".into()),
        _ => None,
    }
}

/// 키워드 목록의 행 재료를 읽는다. `kd` = 월 검색·클릭단가·소속을 읽을 스냅샷, `scored` = 점수를 읽을 채점 스냅샷.
pub fn load_rows(
    conn: &Connection,
    kd: Option<&str>,
    scored: Option<&str>,
    keywords: &[String],
) -> R<Vec<RowData>> {
    let has_kd = kd.is_some() && table_exists(conn, "keyword_daily")?;
    let mut kd_stmt = if has_kd {
        let lin = lineage(conn, "k")?;
        let bid3 = if column_exists(conn, "keyword_daily", "bid3")? {
            "k.bid3"
        } else {
            "NULL"
        };
        Some(
            conn.prepare(&format!(
                "SELECT k.total_qc, {bid3}, {top}, {mid}, {source},
                        COALESCE(k.mobile_clk, 0) + COALESCE(k.pc_clk, 0), ls.active, ls.path, {path}
                   FROM keyword_daily k {joins}
                  WHERE k.snapshot_date = ?1 AND k.keyword = ?2",
                top = lin.top,
                mid = lin.mid,
                source = lin.source,
                path = lin.path,
                joins = lin.joins
            ))
            .map_err(e2s)?,
        )
    } else {
        None
    };
    let has_score = scored.is_some() && table_exists(conn, "keyword_score")?;
    let mut score_stmt = if has_score {
        let scope = if column_exists(conn, "keyword_score", "scope_blocked")? {
            "scope_blocked, scope_reason"
        } else {
            "0 AS scope_blocked, NULL AS scope_reason"
        };
        let at = if column_exists(conn, "keyword_score", "scored_at")? {
            "scored_at"
        } else {
            "NULL AS scored_at"
        };
        // 사유 카드 열은 옛 채점 표에 없다 — 없으면 NULL(= 빈 배열)
        let reasons = if column_exists(conn, "keyword_score", "reasons")? {
            "reasons"
        } else {
            "NULL AS reasons"
        };
        Some(
            conn.prepare(&format!(
                "SELECT score, coverage, verdict_screen, reason_screen, legal_blocked, blocked_reason, {scope}, {at}, {reasons}
                   FROM keyword_score WHERE snapshot_date = ?1 AND keyword = ?2"
            ))
            .map_err(e2s)?,
        )
    } else {
        None
    };
    let mut cat_stmt = if table_exists(conn, "keyword_category")? {
        let col = |name: &str| -> R<String> {
            Ok(if column_exists(conn, "keyword_category", name)? {
                name.to_string()
            } else {
                format!("NULL AS {name}")
            })
        };
        Some(
            conn.prepare(&format!(
                "SELECT {}, {}, {}, {} FROM keyword_category WHERE keyword = ?1",
                col("is_product")?,
                col("sourcing_fit")?,
                col("product_note")?,
                col("adult")?
            ))
            .map_err(e2s)?,
        )
    } else {
        None
    };
    let mut watch_stmt = if table_exists(conn, "watchlist")? {
        Some(
            conn.prepare("SELECT status, gate_note FROM watchlist WHERE keyword = ?1")
                .map_err(e2s)?,
        )
    } else {
        None
    };
    let mut supply_stmt = if table_exists(conn, "supply_daily")? {
        Some(
            conn.prepare(
                "SELECT s.supply_count FROM supply_daily s
                  WHERE s.keyword = ?1 AND s.market = 'supply'
                  ORDER BY s.snapshot_date DESC LIMIT 1",
            )
            .map_err(e2s)?,
        )
    } else {
        None
    };
    let mut match_stmt = if table_exists(conn, "product_match")? {
        Some(
            conn.prepare(
                "SELECT COUNT(*) FROM product_match pm WHERE pm.keyword = ?1 AND pm.verdict = 'matched'",
            )
            .map_err(e2s)?,
        )
    } else {
        None
    };

    let mut out = Vec::with_capacity(keywords.len());
    for keyword in keywords {
        let mut row = RowData {
            keyword: keyword.clone(),
            ..RowData::default()
        };
        if let (Some(stmt), Some(snap)) = (kd_stmt.as_mut(), kd) {
            let hit = stmt
                .query_row(rusqlite::params![snap, keyword], |r| {
                    Ok((
                        r.get::<_, Option<i64>>(0)?,
                        r.get::<_, Option<i64>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<f64>>(5)?,
                        r.get::<_, Option<i64>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                    ))
                })
                .optional()
                .map_err(e2s)?;
            if let Some((qc, bid3, top, mid, source, clicks, active, seed_path, path)) = hit {
                row.path = path;
                row.in_snapshot = true;
                row.total_qc = qc;
                row.bid3 = bid3;
                row.top = top;
                row.mid = mid;
                row.source = source;
                row.clicks = clicks;
                row.seed_active = active;
                row.seed_path = seed_path;
            }
        }
        if let (Some(stmt), Some(snap)) = (score_stmt.as_mut(), scored) {
            let hit = stmt
                .query_row(rusqlite::params![snap, keyword], |r| {
                    Ok((
                        ScoreData {
                            score: r.get(0)?,
                            coverage: r.get(1)?,
                            verdict: r.get(2)?,
                            reason: r.get(3)?,
                            legal_blocked: r.get::<_, i64>(4)? == 1,
                            blocked_reason: r.get(5)?,
                            scope_blocked: r.get::<_, i64>(6)? == 1,
                            scope_reason: r.get(7)?,
                            scored_at: r.get(8)?,
                            reasons: Vec::new(),
                        },
                        r.get::<_, Option<String>>(9)?,
                    ))
                })
                .optional()
                .map_err(e2s)?;
            row.score = match hit {
                Some((mut data, raw)) => {
                    data.reasons = parse_reasons(keyword, raw.as_deref())?;
                    Some(data)
                }
                None => None,
            };
        }
        if let Some(stmt) = cat_stmt.as_mut()
            && let Some((is_product, fit, note, adult)) = stmt
                .query_row([keyword], |r| {
                    Ok((
                        r.get::<_, Option<i64>>(0)?,
                        r.get::<_, Option<i64>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                    ))
                })
                .optional()
                .map_err(e2s)?
        {
            row.has_category = true;
            row.is_product = is_product;
            row.sourcing_fit = fit;
            row.product_note = note;
            row.adult = adult;
        }
        if let Some(stmt) = watch_stmt.as_mut()
            && let Some((status, note)) = stmt
                .query_row([keyword], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })
                .optional()
                .map_err(e2s)?
        {
            row.status = Some(status);
            row.gate_note = note;
        }
        if let Some(stmt) = supply_stmt.as_mut() {
            row.supply = stmt
                .query_row([keyword], |r| r.get::<_, Option<i64>>(0))
                .optional()
                .map_err(e2s)?
                .flatten();
        }
        if let Some(stmt) = match_stmt.as_mut() {
            row.match_n = Some(stmt.query_row([keyword], |r| r.get(0)).map_err(e2s)?);
        }
        out.push(row);
    }
    Ok(out)
}

/// 숫자를 JS 가 쓰는 모양으로 — 정수면 `1234`(Rust f64 기본은 `1234.0`), 아니면 그대로.
pub fn num<S: serde::Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match v {
        Some(x) if x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 => s.serialize_i64(*x as i64),
        Some(x) => s.serialize_f64(*x),
        None => s.serialize_none(),
    }
}

// ─────────────────────────────────────────────────────────────────────────
// 채점 풀 판정 — 채점 행(keyword_score)이 없는 키워드가 왜 풀 밖인가
// lib/sourcingRun.ts poolExclusion(채점 scoreKeywordSnapshot 의 풀 진입 조건과 같은 함수) 이식.
// ─────────────────────────────────────────────────────────────────────────

/// 풀 판정 결과
#[derive(Clone, Debug, PartialEq)]
pub enum Pool {
    /// 풀 밖 — (excludedKind, 사유)
    Excluded(&'static str, String),
    /// 상품성 분류(LLM)를 아직 못 받았다 — lane null, 사유 "분류 대기"
    Unclassified,
    /// 풀 조건은 다 통과(아직 채점 전) — 자동 게이트 상태로 넘긴다
    InPool,
}

/// lib/grade.ts SERVICE_SUFFIX — `(?<!메모)리폼` 은 아래에서 따로 본다
const SERVICE_SUFFIX: &[&str] = &[
    "제작", "인쇄", "시공", "수리", "출장", "대행", "견적", "학원", "자격증", "과외", "강의", "병원", "의원", "치과",
    "시술", "성형", "교정", "치료", "보험", "대출", "채용", "알바", "구인", "분양", "임대", "여행", "숙소", "펜션",
    "호텔", "맛집", "대여", "렌탈", "렌트", "설치", "교체", "공사", "청소", "수선", "철거", "세탁", "이사", "배송",
    "납품", "예약", "상담", "촬영", "편집", "번역", "레슨", "클래스", "교실", "체험", "창업", "가맹", "모집", "점검",
    "검사", "시험", "디자인", "교육", "리폼",
];
/// lib/grade.ts PLACE_SUFFIX
const PLACE_SUFFIX: &[&str] = &[
    "매장", "센터", "판매점", "백화점", "아울렛", "대리점", "공장", "농장", "캠핑장", "주차장", "박물관", "전시회", "축제", "샵",
];
/// lib/grade.ts RESEARCH_SUFFIX
const RESEARCH_SUFFIX: &[&str] = &[
    "추천", "후기", "비용", "가격", "요금", "방법", "뜻", "디시", "나무위키", "순위", "비교",
];

/// lib/grade.ts keywordShape
pub fn keyword_shape(keyword: &str) -> Option<&'static str> {
    let k = crate::worker::js_trim(keyword);
    let service = SERVICE_SUFFIX.iter().any(|s| {
        k.ends_with(s) && !(*s == "리폼" && k.ends_with("메모리폼"))
    });
    if service {
        Some("service")
    } else if PLACE_SUFFIX.iter().any(|s| k.ends_with(s)) {
        Some("place")
    } else if RESEARCH_SUFFIX.iter().any(|s| k.ends_with(s)) {
        Some("research")
    } else {
        None
    }
}

/// lib/sourcingRun.ts SHAPE_LABEL
fn shape_label(shape: &str) -> &'static str {
    match shape {
        "service" => "서비스·용역",
        "place" => "장소",
        _ => "정보 탐색",
    }
}

/// gradeKeyword(sourcingFit: true).blocked 가운데 풀 판정에 남는 것 — 성인(형태는 poolExclusion 이 먼저 본다)
const ADULT_GATE: &str = "성인 검색어 — 취급 대상이 아닙니다";

/// lib/keywordLookup.ts UNCLASSIFIED_REASON
pub const UNCLASSIFIED_REASON: &str =
    "분류 대기 — 상품성 분류(비상품·소싱 적합) 전이라 추천 풀에 아직 들어가지 않았습니다";

/// 법무 판정에 쓰는 규칙표·시장(필요할 때 한 번 읽는다)
pub struct LegalFiles {
    pub user_gates: std::path::PathBuf,
    pub bundled_gates: std::path::PathBuf,
    pub markets: std::path::PathBuf,
}

struct Legal<'a> {
    files: &'a LegalFiles,
    loaded: Option<(crate::legal::GateBook, Vec<crate::curated::CuratedMarket>)>,
}

impl Legal<'_> {
    fn block(&mut self, keyword: &str, seed_path: Option<&str>) -> R<Option<String>> {
        if self.loaded.is_none() {
            let book = crate::legal::load_book(&crate::legal::gates_file(
                &self.files.user_gates,
                &self.files.bundled_gates,
            ))?;
            let markets = crate::curated::load_markets(&self.files.markets)?;
            self.loaded = Some((book, markets));
        }
        let (book, markets) = self.loaded.as_ref().ok_or("규칙표를 읽지 못했습니다")?;
        Ok(crate::legal::keyword_legal_block(book, markets, keyword, seed_path))
    }
}

/// lib/sourcingRun.ts PoolExclusionInput — tests/fixtures/pool_exclusion_cases.json 의 input 과 같은 모양
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolInput {
    pub keyword: String,
    pub monthly_qc: Option<f64>,
    pub clicks: Option<f64>,
    pub is_product: Option<i64>,
    pub sourcing_fit: Option<i64>,
    pub product_note: Option<String>,
    pub seed_path: Option<String>,
    pub supply_count: Option<f64>,
    pub hard_gate: Option<String>,
    /// 발굴 시드 켜짐(seed_universe.active). 시드 행이 없으면(직접 검색) None — 판정 대상 아님
    #[serde(default)]
    pub seed_active: Option<bool>,
}

/// 켜진 시드가 아니어서 풀 밖(poolExclusion 첫 조건 — lib/sourcingRun.ts 와 같은 문장)
pub const SEED_OFF_REASON: &str = "꺼진 수집 시장의 시드 — 수집 범위 밖";

/// 법무 판정 콜백 — (키워드, 시드 경로) → 막을 사유
pub type LegalCheck<'a> = dyn FnMut(&str, Option<&str>) -> R<Option<String>> + 'a;

/// lib/sourcingRun.ts poolExclusion 이식 — 처음 걸린 것 하나(순서가 규칙): 발굴 시드 꺼짐(scope) → 검색량 창 → 광고 클릭 →
/// 비상품·소싱 부적합 → 검색어 형태 → 법무 → 도매 매물 0건 → 하드 게이트. 분류 없음은 제외가 아니다(None).
pub fn pool_exclusion(
    input: &PoolInput,
    legal: &mut LegalCheck,
) -> R<Option<(&'static str, String)>> {
    if input.seed_active == Some(false) {
        return Ok(Some(("scope", SEED_OFF_REASON.to_string())));
    }
    match input.monthly_qc {
        None => return Ok(Some(("outOfRange", "월 검색량 미확인".to_string()))),
        Some(qc) if qc < INTAKE_MIN_MONTHLY_QC as f64 || qc > MAX_MONTHLY_QC as f64 => {
            return Ok(Some((
                "outOfRange",
                format!(
                    "월 검색 {}회 — 추천 풀 창({}~{}회) 밖",
                    thousands(qc as i64),
                    thousands(INTAKE_MIN_MONTHLY_QC),
                    thousands(MAX_MONTHLY_QC)
                ),
            )));
        }
        Some(_) => {}
    }
    if input.clicks.unwrap_or(0.0) <= 0.0 {
        return Ok(Some((
            "outOfRange",
            "광고 클릭 0 — 탐색 키워드 범위 밖(정보성 의심)".to_string(),
        )));
    }
    let note = match &input.product_note {
        Some(n) if !n.is_empty() => format!(" — {n}"),
        _ => String::new(),
    };
    if input.is_product == Some(0) {
        return Ok(Some(("nonProduct", format!("비상품 판정{note}"))));
    }
    if input.sourcing_fit == Some(0) {
        return Ok(Some(("nonProduct", format!("소싱 부적합 판정{note}"))));
    }
    if let Some(shape) = keyword_shape(&input.keyword) {
        return Ok(Some((
            "nonProduct",
            format!("{} 검색어 — 상품을 등록할 말이 아닙니다", shape_label(shape)),
        )));
    }
    if let Some(reason) = legal(&input.keyword, input.seed_path.as_deref())? {
        return Ok(Some(("legal", reason)));
    }
    if input.supply_count == Some(0.0) {
        return Ok(Some(("noSupply", "도매 매물 0건 — 팔 물건이 없습니다".to_string())));
    }
    if let Some(gate) = &input.hard_gate {
        return Ok(Some(("hardGate", gate.clone())));
    }
    Ok(None)
}

/// 저장 행 → 풀 판정. 법무 시장 보정의 열쇠는 켜진 발굴 시드 경로, 없으면 소속 경로(lib/keywordLookup.ts 와 같다).
/// 하드 게이트는 gradeKeyword(sourcingFit: true).blocked 가운데 형태 뒤에 남는 성인만.
fn row_pool(d: &RowData, legal: &mut Legal) -> R<Pool> {
    let input = PoolInput {
        keyword: d.keyword.clone(),
        monthly_qc: d.total_qc.map(|v| v as f64),
        clicks: d.clicks,
        is_product: d.is_product,
        sourcing_fit: d.sourcing_fit,
        product_note: d.product_note.clone(),
        seed_path: if d.seed_active == Some(1) {
            d.seed_path.clone()
        } else {
            d.path.clone()
        },
        supply_count: d.supply.map(|v| v as f64),
        hard_gate: (d.adult == Some(1)).then(|| ADULT_GATE.to_string()),
        seed_active: d.seed_active.map(|a| a == 1),
    };
    let mut check = |keyword: &str, seed_path: Option<&str>| legal.block(keyword, seed_path);
    if let Some((kind, reason)) = pool_exclusion(&input, &mut check)? {
        return Ok(Pool::Excluded(kind, reason));
    }
    if !d.has_category || d.is_product.is_none() || d.sourcing_fit.is_none() {
        return Ok(Pool::Unclassified);
    }
    Ok(Pool::InPool)
}

/// 채점 행이 없고 행 스냅샷에 있는 행마다 풀 판정을 붙인다(법무 규칙표는 필요할 때 한 번 읽는다).
pub fn judge_pool(rows: &mut [RowData], files: &LegalFiles) -> R<()> {
    let mut legal = Legal { files, loaded: None };
    for d in rows.iter_mut() {
        if d.score.is_none() && d.in_snapshot {
            d.pool = Some(row_pool(d, &mut legal)?);
        }
    }
    Ok(())
}

fn non_product_reason(d: &RowData) -> String {
    let head = if d.is_product == Some(0) {
        "비상품 판정"
    } else {
        "소싱 부적합 판정"
    };
    match &d.product_note {
        Some(note) if !note.is_empty() => format!("{head} — {note}"),
        _ => head.to_string(),
    }
}

/// 자동 게이트·사용자 상태(watchlist.status) → 판정(app/sourcing/category/[cat]/CategoryKeywords.tsx STATUS_LANE)
fn status_lane(status: Option<&str>) -> (Option<&'static str>, Option<&'static str>) {
    match status {
        Some("confirmed") | Some("starred") => (Some("통과"), None),
        Some("candidate") => (Some("확인 대기"), None),
        Some("rejected") | Some("hidden") => (Some("제외"), Some("rejected")),
        _ => (None, None),
    }
}

/// 재료 → 계약 행(규칙은 keywords.ts KeywordRow 머리말).
pub fn assemble(d: &RowData, grader: Option<&Grader>) -> KeywordRow {
    let s = d.score.as_ref();
    // (판정, 제외 종류, 사유) — 사유가 비면 아래에서 gate_note → 동일상품 수로 채운다
    let (lane, kind, primary): (Option<&str>, Option<&str>, Option<String>) = match (s, &d.pool) {
        (Some(sc), _) if sc.legal_blocked => (
            Some("제외"),
            Some("legal"),
            Some(sc.blocked_reason.clone().unwrap_or_else(|| "법무 차단(사유 미기록)".into())),
        ),
        (Some(sc), _) if sc.scope_blocked => (
            Some("제외"),
            Some("scope"),
            Some(sc.scope_reason.clone().unwrap_or_else(|| "범위 제외(사유 미기록)".into())),
        ),
        // 채점 행이 있거나 행 스냅샷에 없는 행 — 지금 분류가 비상품이면 제외(풀 판정 행은 풀 순서대로 아래에서)
        (Some(_), _) | (None, None) if d.is_product == Some(0) || d.sourcing_fit == Some(0) => {
            (Some("제외"), Some("nonProduct"), Some(non_product_reason(d)))
        }
        (Some(sc), _) if matches!(sc.verdict.as_deref(), Some("통과")) => (Some("통과"), None, sc.reason.clone()),
        (Some(sc), _) if matches!(sc.verdict.as_deref(), Some("확인 대기")) => {
            (Some("확인 대기"), None, sc.reason.clone())
        }
        (None, Some(Pool::Excluded(k, reason))) => (Some("제외"), Some(*k), Some(reason.clone())),
        (None, Some(Pool::Unclassified)) => (None, None, Some(UNCLASSIFIED_REASON.to_string())),
        _ => {
            let (lane, kind) = status_lane(d.status.as_deref());
            (lane, kind, None)
        }
    };
    let reason = primary.or_else(|| d.gate_note.clone()).or_else(|| {
        d.match_n
            .filter(|n| *n > 0)
            .map(|n| format!("동일상품 확인 SKU {}개", thousands(n)))
    });
    let legal = kind == Some("legal");
    let score = if legal { None } else { s.map(|x| x.score) };
    let coverage = if legal { None } else { s.map(|x| x.coverage) };
    let grade = match (lane, score, grader) {
        (Some("제외"), _, _) => None,
        (_, Some(sc), Some(g)) => Some(g.grade(sc).to_string()),
        _ => None,
    };
    KeywordRow {
        keyword: d.keyword.clone(),
        top: d.top.clone(),
        mid: d.mid.clone(),
        category_source: lineage_label(d.source.as_deref()),
        monthly_qc: d.total_qc.map(|v| v as f64),
        bid3: d.bid3.map(|v| v as f64),
        supply_count: d.supply.map(|v| v as f64),
        coverage,
        score: score.map(|v| v as f64),
        grade,
        lane: lane.map(str::to_string),
        excluded_kind: kind.map(str::to_string),
        reason,
        watch: match d.status.as_deref() {
            Some("starred") => Some("starred".into()),
            Some("excluded") => Some("excluded".into()),
            _ => None,
        },
        // 채점 행의 사유 그대로(판정·제외와 무관하게 같은 행의 기록) — 채점 행이 없으면 빈 배열
        reasons: s.map(|x| x.reasons.clone()).unwrap_or_default(),
    }
}

// ─────────────────────────────────────────────────────────────────────────
// #10 범위별 조립
// ─────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default)]
pub struct Filters {
    pub top: Option<String>,
    pub mid: Option<String>,
    /// market 범위의 시장 이름(m)과 그 안 기준 분류 경로(sub)
    pub market: Option<String>,
    pub sub: Option<String>,
    pub q: Option<String>,
    pub verdict: Option<String>,
    pub min_qc: Option<f64>,
    pub min_supply: Option<f64>,
    pub min_coverage: Option<f64>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FiltersOut {
    pub top: Option<String>,
    pub mid: Option<String>,
    pub market: Option<String>,
    pub sub: Option<String>,
    pub q: Option<String>,
    pub verdict: Option<String>,
    pub min_qc: Option<f64>,
    pub min_supply: Option<f64>,
    pub min_coverage: Option<f64>,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedSummary {
    /// 아래 제외 수의 합(분류 대기는 제외가 아니라 넣지 않는다)
    pub total: i64,
    pub legal: i64,
    pub scope: i64,
    pub non_product: i64,
    /// recommend 범위는 채점 풀 밖을 전수로 세지 않는다 — null(모름)
    pub hard_gate: Option<i64>,
    pub no_supply: Option<i64>,
    pub out_of_range: Option<i64>,
    pub rejected: Option<i64>,
    /// 분류 대기(lane null)
    pub unclassified: i64,
}

impl ExcludedSummary {
    fn count(rows: &[KeywordRow]) -> Self {
        let mut s = Self {
            hard_gate: Some(0),
            no_supply: Some(0),
            out_of_range: Some(0),
            rejected: Some(0),
            ..Self::default()
        };
        let bump = |slot: &mut Option<i64>| *slot = Some(slot.unwrap_or(0) + 1);
        for r in rows {
            match r.excluded_kind.as_deref() {
                Some("legal") => s.legal += 1,
                Some("scope") => s.scope += 1,
                Some("nonProduct") => s.non_product += 1,
                Some("hardGate") => bump(&mut s.hard_gate),
                Some("noSupply") => bump(&mut s.no_supply),
                Some("outOfRange") => bump(&mut s.out_of_range),
                Some("rejected") => bump(&mut s.rejected),
                _ if r.lane.is_none() && r.reason.as_deref() == Some(UNCLASSIFIED_REASON) => s.unclassified += 1,
                _ => {}
            }
        }
        s.retotal();
        s
    }

    fn retotal(&mut self) {
        self.total = self.legal
            + self.scope
            + self.non_product
            + self.hard_gate.unwrap_or(0)
            + self.no_supply.unwrap_or(0)
            + self.out_of_range.unwrap_or(0)
            + self.rejected.unwrap_or(0);
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecommendSummary {
    pub pool_size: i64,
    pub totals: RecommendTotals,
    pub limit: i64,
    pub per_mid: i64,
    pub unresolved: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeywordsBody {
    pub ok: bool,
    pub as_of: String,
    pub scope: String,
    pub snapshot_date: Option<String>,
    pub scored_snapshot_date: Option<String>,
    pub scored_at: Option<String>,
    pub population_label: String,
    pub filters: FiltersOut,
    pub rows: Vec<KeywordRow>,
    pub total: usize,
    pub truncated: bool,
    pub excluded: ExcludedSummary,
    pub grade_basis: Option<String>,
    pub recommend: Option<RecommendSummary>,
    pub portfolio: Option<Portfolio>,
}

/// #10 의 결과 — 계약상 실패(409·200 Fail)는 `Fail`
pub enum Outcome {
    Ok(Box<KeywordsBody>),
    Fail(u16, String),
}

pub struct Query {
    pub scope: String,
    pub filters: Filters,
    pub limit: i64,
    pub max_rows: usize,
    /// 채점 행 없는 키워드의 법무 판정(poolExclusion)에 쓰는 규칙표·시장 파일
    pub legal: LegalFiles,
}

fn mid_matches(row_mid: Option<&str>, want: &str) -> bool {
    let got = row_mid.map(|m| m.trim_matches(' ')).unwrap_or("");
    if want == NO_CAT2 { got.is_empty() } else { got == want }
}

/// SQLite LIKE 부분일치(ASCII 대소문자 무시)
fn like_contains(hay: &str, needle: &str) -> bool {
    hay.to_ascii_lowercase().contains(&needle.to_ascii_lowercase())
}

fn passes(row: &KeywordRow, f: &Filters, skip_top_mid: bool, skip_q: bool) -> bool {
    if !skip_top_mid {
        if let Some(top) = &f.top
            && row.top.as_deref() != Some(top.as_str())
        {
            return false;
        }
        if let Some(mid) = &f.mid
            && !mid_matches(row.mid.as_deref(), mid)
        {
            return false;
        }
    }
    if !skip_q
        && let Some(q) = &f.q
        && !like_contains(&row.keyword, q)
    {
        return false;
    }
    if let Some(v) = &f.verdict
        && row.lane.as_deref() != Some(v.as_str())
    {
        return false;
    }
    let at_least = |value: Option<f64>, min: Option<f64>| match min {
        None => true,
        Some(m) => value.is_some_and(|v| v >= m),
    };
    at_least(row.monthly_qc, f.min_qc)
        && at_least(row.supply_count, f.min_supply)
        && at_least(row.coverage, f.min_coverage)
}

fn by_qc_then_keyword(a: &KeywordRow, b: &KeywordRow) -> std::cmp::Ordering {
    // 월 검색↓(null 뒤) · 키워드↑
    match (a.monthly_qc, b.monthly_qc) {
        (Some(x), Some(y)) => y.total_cmp(&x),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
    .then_with(|| a.keyword.cmp(&b.keyword))
}

fn filters_out(f: &Filters) -> FiltersOut {
    FiltersOut {
        top: f.top.clone(),
        mid: f.mid.clone(),
        market: f.market.clone(),
        sub: f.sub.clone(),
        q: f.q.clone(),
        verdict: f.verdict.clone(),
        min_qc: f.min_qc,
        min_supply: f.min_supply,
        min_coverage: f.min_coverage,
    }
}

fn cap(mut rows: Vec<KeywordRow>, max_rows: usize) -> (Vec<KeywordRow>, usize, bool) {
    let total = rows.len();
    let truncated = total > max_rows;
    rows.truncate(max_rows);
    (rows, total, truncated)
}

/// cat·market 범위의 행 — 같은 모집단 식(pick_keywords)·같은 행 조립·같은 제외 집계
struct Picked {
    rows: Vec<KeywordRow>,
    excluded: ExcludedSummary,
    scored: Option<String>,
    grader: Option<Grader>,
    scored_at: Option<String>,
}

fn picked_rows(conn: &Connection, q: &Query, snap: &str, pick: &CatPick, skip_top_mid: bool) -> R<Picked> {
    let population = pick_keywords(conn, snap, pick, None)?;
    let unfiltered = pick_count(conn, snap, pick)?;
    let scored = latest_scored(conn)?;
    let keywords: Vec<String> = population.iter().map(|r| r.keyword.clone()).collect();
    let mut data = load_rows(conn, Some(snap), scored.as_deref(), &keywords)?;
    judge_pool(&mut data, &q.legal)?;
    let grader = match &scored {
        Some(s) => Some(grader(conn, s)?),
        None => None,
    };
    let all: Vec<KeywordRow> = data.iter().map(|d| assemble(d, grader.as_ref())).collect();
    let mut excluded = ExcludedSummary::count(&all);
    excluded.non_product += unfiltered - population.len() as i64;
    excluded.retotal();
    let rows: Vec<KeywordRow> = all
        .into_iter()
        .filter(|r| passes(r, &q.filters, skip_top_mid, false))
        .collect();
    let scored_at = match &scored {
        Some(s) => scored_at(conn, s)?,
        None => None,
    };
    Ok(Picked {
        rows,
        excluded,
        scored,
        grader,
        scored_at,
    })
}

/// #10 — 범위별 행 조립. 검증된 입력만 들어온다(scope·숫자 해석은 호출자).
pub fn keywords(conn: &Connection, q: &Query, now_iso: &str) -> R<Outcome> {
    let f = &q.filters;
    let kd_snapshot = latest_snapshot(conn)?;
    let body = |scope: &str,
                snapshot: Option<String>,
                scored_snapshot: Option<String>,
                scored_at_v: Option<String>,
                label: String,
                rows: Vec<KeywordRow>,
                excluded: ExcludedSummary,
                grader: Option<&Grader>,
                recommend: Option<RecommendSummary>,
                portfolio: Option<Portfolio>| {
        let (rows, total, truncated) = cap(rows, q.max_rows);
        let as_of = scored_at_v
            .clone()
            .or_else(|| snapshot.clone())
            .unwrap_or_else(|| now_iso.to_string());
        Outcome::Ok(Box::new(KeywordsBody {
            ok: true,
            as_of,
            scope: scope.to_string(),
            snapshot_date: snapshot,
            scored_snapshot_date: scored_snapshot,
            scored_at: scored_at_v,
            population_label: label,
            filters: filters_out(f),
            rows,
            total,
            truncated,
            excluded,
            grade_basis: grader.map(|g| g.basis().to_string()),
            recommend,
            portfolio,
        }))
    };

    match q.scope.as_str() {
        "recommend" => {
            let Some(snap) = kd_snapshot else {
                return Ok(Outcome::Fail(409, "아직 수집된 스냅샷이 없습니다".into()));
            };
            let picked = recommend(
                conn,
                q.limit,
                Some(&snap),
                &RecommendFilters {
                    min_monthly_qc: f.min_qc,
                    max_monthly_qc: None,
                    min_supply_count: f.min_supply,
                    min_coverage: f.min_coverage,
                    top_category: f.top.clone(),
                    mid_category: f.mid.clone(),
                    verdict: f.verdict.clone(),
                    keyword_like: f.q.clone(),
                },
            )?;
            if let Some(reason) = picked.reason {
                return Ok(Outcome::Fail(200, reason));
            }
            let keywords: Vec<String> = picked.rows.iter().map(|p| p.keyword.clone()).collect();
            let data = load_rows(conn, Some(&snap), Some(&snap), &keywords)?;
            let g = grader(conn, &snap)?;
            let mut rows = Vec::new();
            let mut unresolved = Vec::new();
            for d in &data {
                if d.in_snapshot {
                    rows.push(assemble(d, Some(&g)));
                } else {
                    unresolved.push(d.keyword.clone());
                }
            }
            let non_product = recommend_non_product(conn, &snap)?;
            let t = &picked.totals;
            let mut excluded = ExcludedSummary {
                legal: t.legal_excluded,
                scope: t.scope_excluded,
                non_product,
                unclassified: t.unclassified,
                ..ExcludedSummary::default()
            };
            excluded.retotal();
            let label = format!(
                "오늘 추천 · 채점 {snap} · 통과 → 확인 대기 · 상위›중위당 최대 {MAX_PER_MID_CATEGORY}개 · 판정별 {}개",
                q.limit
            );
            Ok(body(
                "recommend",
                Some(snap.clone()),
                Some(snap),
                picked.scored_at,
                label,
                rows,
                excluded,
                Some(&g),
                Some(RecommendSummary {
                    pool_size: picked.pool_size,
                    totals: picked.totals,
                    limit: q.limit,
                    per_mid: MAX_PER_MID_CATEGORY,
                    unresolved,
                }),
                None,
            ))
        }
        "cat" => {
            let Some(top) = f.top.clone() else {
                return Ok(Outcome::Fail(400, "scope=cat 에는 top(상위)이 필요합니다".into()));
            };
            let Some(snap) = kd_snapshot else {
                return Ok(Outcome::Fail(409, "아직 수집된 스냅샷이 없습니다".into()));
            };
            let pick = CatPick::TopMid {
                cat1: &top,
                cat2: f.mid.as_deref(),
            };
            let p = picked_rows(conn, q, &snap, &pick, true)?;
            let label = format!(
                "{top}{} · {}",
                f.mid.as_ref().map(|m| format!(" › {m}")).unwrap_or_default(),
                report_scope_label()
            );
            Ok(body(
                "cat",
                Some(snap),
                p.scored,
                p.scored_at,
                label,
                p.rows,
                p.excluded,
                p.grader.as_ref(),
                None,
                None,
            ))
        }
        "market" => {
            let Some(name) = f.market.clone() else {
                return Ok(Outcome::Fail(400, "scope=market 에는 m(시장 이름)이 필요합니다".into()));
            };
            let markets = crate::curated::load_markets(&q.legal.markets)?;
            let Some(market) = markets.iter().find(|m| m.label == name) else {
                let known: Vec<&str> = markets.iter().map(|m| m.label.as_str()).collect();
                return Ok(Outcome::Fail(
                    400,
                    format!("모르는 시장 '{name}' — 큐레이션 시장 목록에 없습니다(있는 시장: {})", known.join(", ")),
                ));
            };
            let anchors = market.anchor_paths();
            let sub = match &f.sub {
                Some(raw) => {
                    let s = crate::curated::norm_path(raw);
                    if !anchors.iter().any(|a| crate::curated::under_path(&s, a)) {
                        return Ok(Outcome::Fail(
                            400,
                            format!(
                                "sub '{raw}' 는 {name} 시장의 기준 분류 안이 아닙니다 — 기준 분류: {}",
                                anchors.join(" · ")
                            ),
                        ));
                    }
                    Some(s)
                }
                None => None,
            };
            let Some(snap) = kd_snapshot else {
                return Ok(Outcome::Fail(409, "아직 수집된 스냅샷이 없습니다".into()));
            };
            let include = match &sub {
                Some(s) => vec![s.clone()],
                None => anchors,
            };
            let exclude = market.exclude_paths();
            let pick = CatPick::Paths {
                include: &include,
                exclude: &exclude,
            };
            let p = picked_rows(conn, q, &snap, &pick, false)?;
            let label = format!(
                "{name}{} · {}",
                sub.as_deref()
                    .and_then(|s| s.rsplit(" > ").next())
                    .map(|last| format!(" › {last}"))
                    .unwrap_or_default(),
                report_scope_label()
            );
            Ok(body(
                "market",
                Some(snap),
                p.scored,
                p.scored_at,
                label,
                p.rows,
                p.excluded,
                p.grader.as_ref(),
                None,
                None,
            ))
        }
        "starred" => {
            let keywords: Vec<String> = if table_exists(conn, "watchlist")? {
                let mut stmt = conn
                    .prepare("SELECT keyword FROM watchlist WHERE status = 'starred' ORDER BY keyword")
                    .map_err(e2s)?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(e2s)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(e2s)?
            } else {
                Vec::new()
            };
            let scored = latest_scored(conn)?;
            let mut data = load_rows(conn, kd_snapshot.as_deref(), scored.as_deref(), &keywords)?;
            judge_pool(&mut data, &q.legal)?;
            let g = match &scored {
                Some(s) => Some(grader(conn, s)?),
                None => None,
            };
            let all: Vec<KeywordRow> = data.iter().map(|d| assemble(d, g.as_ref())).collect();
            let excluded = ExcludedSummary::count(&all);
            let mut rows: Vec<KeywordRow> = all
                .into_iter()
                .filter(|r| passes(r, f, false, false))
                .collect();
            rows.sort_by(by_qc_then_keyword);
            let portfolio = portfolio_verdict(starred_portfolio(conn)?);
            let scored_at_v = match &scored {
                Some(s) => scored_at(conn, s)?,
                None => None,
            };
            let label = format!("★ 확정 {}개", thousands(keywords.len() as i64));
            Ok(body(
                "starred",
                kd_snapshot,
                scored,
                scored_at_v,
                label,
                rows,
                excluded,
                g.as_ref(),
                None,
                Some(portfolio),
            ))
        }
        "search" => {
            let Some(term) = f.q.clone() else {
                return Ok(Outcome::Fail(400, "scope=search 에는 q(검색어)가 필요합니다".into()));
            };
            let scored = latest_scored(conn)?;
            // ① 채점 저장분
            let stored_keywords: Vec<String> = match &scored {
                Some(s) => {
                    let mut stmt = conn
                        .prepare(
                            "SELECT keyword FROM keyword_score
                              WHERE snapshot_date = ?1 AND keyword LIKE ?2 ESCAPE '\\'
                              ORDER BY keyword",
                        )
                        .map_err(e2s)?;
                    let rows = stmt
                        .query_map(rusqlite::params![s, like_arg(&term)], |r| r.get::<_, String>(0))
                        .map_err(e2s)?;
                    rows.collect::<Result<Vec<_>, _>>().map_err(e2s)?
                }
                None => Vec::new(),
            };
            let data = load_rows(conn, scored.as_deref(), scored.as_deref(), &stored_keywords)?;
            let g = match &scored {
                Some(s) => Some(grader(conn, s)?),
                None => None,
            };
            let mut merged: Vec<KeywordRow> = Vec::new();
            let mut stored_at: HashMap<String, (usize, Option<String>)> = HashMap::new();
            for d in &data {
                stored_at.insert(
                    d.keyword.clone(),
                    (merged.len(), d.score.as_ref().and_then(|s| s.scored_at.clone())),
                );
                merged.push(assemble(d, g.as_ref()));
            }
            // ② #11 조회 저장분(keyword_lookup.row_json — 계약 행 그대로)
            let mut lookups = 0usize;
            if table_exists(conn, "keyword_lookup")? {
                let mut stmt = conn
                    .prepare(
                        "SELECT keyword, looked_up_at, row_json FROM keyword_lookup
                          WHERE keyword LIKE ?1 ESCAPE '\\' ORDER BY keyword",
                    )
                    .map_err(e2s)?;
                let rows = stmt
                    .query_map([like_arg(&term)], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                    })
                    .map_err(e2s)?;
                for row in rows {
                    let (keyword, looked_up_at, json) = row.map_err(e2s)?;
                    let parsed: KeywordRow = serde_json::from_str(&json).map_err(|e| {
                        format!("keyword_lookup.row_json 이 계약 행(keywords.ts KeywordRow)과 다릅니다 — {keyword}: {e}")
                    })?;
                    if parsed.keyword != keyword {
                        return Err(format!(
                            "keyword_lookup 행의 키워드가 row_json 과 다릅니다 — {keyword} ≠ {}",
                            parsed.keyword
                        ));
                    }
                    lookups += 1;
                    match stored_at.get(&keyword) {
                        Some((index, at)) => {
                            let newer = at.as_deref().is_none_or(|at| looked_up_at.as_str() > at);
                            if newer {
                                merged[*index] = parsed;
                            }
                        }
                        None => merged.push(parsed),
                    }
                }
            }
            let excluded = ExcludedSummary::count(&merged);
            let mut rows: Vec<KeywordRow> = merged
                .into_iter()
                .filter(|r| passes(r, f, false, true))
                .collect();
            rows.sort_by(|a, b| {
                (b.keyword == term)
                    .cmp(&(a.keyword == term))
                    .then_with(|| by_qc_then_keyword(a, b))
            });
            let scored_at_v = match &scored {
                Some(s) => scored_at(conn, s)?,
                None => None,
            };
            let label = format!(
                "\"{term}\" 포함 저장분 — 채점 {}건 · 직접 조회 {}건",
                thousands(stored_keywords.len() as i64),
                thousands(lookups as i64)
            );
            Ok(body(
                "search",
                scored.clone(),
                scored,
                scored_at_v,
                label,
                rows,
                excluded,
                g.as_ref(),
                None,
                None,
            ))
        }
        other => Ok(Outcome::Fail(
            400,
            format!("scope 는 recommend|starred|cat|market|search 중 하나여야 합니다 — {other}"),
        )),
    }
}
