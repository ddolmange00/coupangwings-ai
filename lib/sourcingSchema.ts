import type { DatabaseSync } from "node:sqlite";

function columnNames(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as unknown as {
      name: string;
    }[]).map((column) => column.name),
  );
}

function addColumn(db: DatabaseSync, table: string, name: string, declaration: string): void {
  if (!columnNames(db, table).has(name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
  }
}

/**
 * 추천 신호 표 — 생산은 lib/keywordSignals.ts 한 곳(수집 끝 채점 직전), 소비는 채점(lib/sourcingRun.ts scoreKeywordSnapshot)·
 * 검색 행(lib/keywordLookup.ts)·Rust 서버(읽기만). 채점 표(keyword_score)처럼 수집이 끝날 때 한 번 굳히고 화면은 다시 재지 않는다.
 *
 * keyword_signal — 스냅샷 × 추천 풀 키워드 × 신호 7종(ui/src/lib/api/contract/keywords.ts SignalKind) 한 줄.
 *   value    신호 원값(신호마다 뜻이 다르다 — keywordSignals.ts 각 함수 머리말). 재료가 없으면 NULL
 *   score    0~1(1 = 유리 · 경쟁 과열도 "과열이 낮을수록 1"로 뒤집어 둔다). 재료가 없으면 NULL — 0 이 아니라 모름
 *   n        그 판정에 쓴 표본 수(상품 수·스냅샷 수·개월 수)
 *   evidence 사람이 읽는 문장(숫자·기간·표본 수 포함). 모름이면 무엇이 없는지
 *   as_of    그 신호 재료의 기준 날짜(YYYY-MM-DD). 재료가 없으면 NULL
 * keyword_trend_monthly — 데이터랩 검색어 트렌드 월별 상대지표(키워드 1개씩 요청 — 그 키워드 24개월 안의 최대 달 = 100).
 *   🔴 상대지표라 **키워드 사이 비교가 아니라 같은 키워드의 기간 비교**에만 쓴다(메모리: 네이버 API HUB 확정 사실 — 쇼핑인사이트 상대지표 함정).
 * keyword_trend_fetch — 키워드별 마지막 조회(ok·empty·failed + 사유). 최근에 받은 키워드를 건너뛰고 실패 사유를 숨기지 않는 자리.
 */
export function ensureSignalTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS keyword_signal (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      signal TEXT NOT NULL,
      value REAL,
      score REAL,
      n INTEGER NOT NULL DEFAULT 0,
      evidence TEXT NOT NULL,
      as_of TEXT,
      PRIMARY KEY (snapshot_date, keyword, signal)
    );
    CREATE TABLE IF NOT EXISTS keyword_trend_monthly (
      keyword TEXT NOT NULL,
      month TEXT NOT NULL,
      ratio REAL NOT NULL,
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (keyword, month)
    );
    CREATE TABLE IF NOT EXISTS keyword_trend_fetch (
      keyword TEXT PRIMARY KEY,
      fetched_at TEXT NOT NULL,
      status TEXT NOT NULL,
      months INTEGER NOT NULL DEFAULT 0,
      reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_keyword_trend_fetch_at ON keyword_trend_fetch(fetched_at);
  `);
}

/**
 * 등록 상품 상태 점검(lib/listingCheckStore.ts) — 이 앱이 쿠팡에 올린 상품의 **마지막으로 읽은** 쿠팡 상태. 상품당 한 줄.
 *   status_name·status_at  상품 조회 statusName · 그 상태가 된 시각(상태 이력 최신 줄)
 *   reject_reason·reject_at 반려면 이력의 반려 줄 설명(쿠팡 응답에 반려 사유 칸이 따로 없다)
 *   history_json           상태 이력(새것 먼저, 최대 20줄) · items_json 옵션(옵션ID·이름·판매가) — 가격 점검이 이 판매가를 쓴다
 *   category_code          상품 조회의 displayCategoryCode(판매수수료 경로)
 *   checked_at             마지막으로 쿠팡을 읽은 시각 · error·error_at 마지막 조회 실패(그 전 상태는 지우지 않는다)
 *   approval_requested_*   이 앱에서 승인요청을 보낸 시각·사람(쿠팡 쓰기 원장은 approvals.log — 여기는 화면 표시용 사본)
 * 쓰는 곳은 상태 점검 실행(POST /api/v2/products/checks)과 승인요청(POST …/approval) 두 곳. 읽는 쪽(내 상품·오늘)은 표가 없으면 "점검 전"으로 본다.
 */
export function ensureListingCheckTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS listing_check (
      seller_product_id TEXT PRIMARY KEY,
      status_name TEXT,
      status_at TEXT,
      reject_reason TEXT,
      reject_at TEXT,
      history_json TEXT,
      items_json TEXT,
      category_code TEXT,
      checked_at TEXT,
      error TEXT,
      error_at TEXT,
      approval_requested_at TEXT,
      approval_requested_by TEXT
    );
  `);
  // 2026-10-18 가산 — 노출상품ID · 같은 상품 페이지(아이템위너) 읽기
  const cols = new Set((db.prepare("PRAGMA table_info(listing_check)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("product_id")) db.exec("ALTER TABLE listing_check ADD COLUMN product_id TEXT");
  if (!cols.has("catalog_json")) db.exec("ALTER TABLE listing_check ADD COLUMN catalog_json TEXT");
}

/** 소싱 화면이 소비하는 T2~T5 영속 스키마. 기존 Python DB와 새 설치 DB를 모두 마이그레이션한다. */
export function ensureSourcingSchema(db: DatabaseSync): void {
  ensureSignalTables(db);
  ensureListingCheckTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist (
      keyword TEXT PRIMARY KEY,
      added_date TEXT NOT NULL,
      reason TEXT,
      seed TEXT,
      base_qc INTEGER,
      base_depth REAL,
      active INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'candidate',
      gate_note TEXT,
      gated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS supply_daily (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      market TEXT NOT NULL,
      supply_count INTEGER NOT NULL,
      min_cost INTEGER,
      median_cost INTEGER,
      top_item_no TEXT,
      resale_min INTEGER,
      ship_fee INTEGER,
      ship_bearer TEXT,
      PRIMARY KEY (snapshot_date, keyword, market)
    );

    CREATE TABLE IF NOT EXISTS market_price (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      source TEXT NOT NULL,
      sample_n INTEGER NOT NULL,
      median INTEGER NOT NULL,
      p25 INTEGER NOT NULL,
      p75 INTEGER NOT NULL,
      low INTEGER NOT NULL,
      high INTEGER NOT NULL,
      PRIMARY KEY (snapshot_date, keyword, source)
    );

    CREATE TABLE IF NOT EXISTS market_item (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      source TEXT NOT NULL,
      name TEXT NOT NULL,
      price INTEGER NOT NULL,
      mall_name TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL DEFAULT '',
      product_id TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT '',
      review_count INTEGER,
      rating REAL,
      category_path TEXT,
      category_cid TEXT,
      shipping_fee INTEGER,
      PRIMARY KEY (snapshot_date, keyword, source, name)
    );

    CREATE TABLE IF NOT EXISTS market_segment (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      source TEXT NOT NULL,
      seg INTEGER NOT NULL,
      label TEXT,
      low INTEGER NOT NULL,
      high INTEGER NOT NULL,
      median INTEGER NOT NULL,
      n INTEGER NOT NULL,
      PRIMARY KEY (snapshot_date, keyword, source, seg)
    );

    CREATE TABLE IF NOT EXISTS product_match (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      matched_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      dome_no TEXT NOT NULL,
      dome_market TEXT NOT NULL,
      dome_name TEXT NOT NULL,
      dome_price INTEGER NOT NULL,
      deli_fee INTEGER,
      deli_who TEXT,
      market_source TEXT NOT NULL,
      market_name TEXT,
      market_price INTEGER,
      similarity REAL,
      verdict TEXT NOT NULL,
      verdict_note TEXT,
      breakeven INTEGER,
      margin INTEGER,
      margin_rate REAL,
      UNIQUE(matched_date, keyword, dome_no, market_source)
    );

    CREATE TABLE IF NOT EXISTS signal_daily (
      date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      kind TEXT NOT NULL,
      value REAL,
      note TEXT,
      PRIMARY KEY (date, keyword, kind)
    );

    CREATE TABLE IF NOT EXISTS source_crawl_cache (
      cache_key TEXT PRIMARY KEY,
      keyword TEXT NOT NULL,
      mode TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    /**
     * 공급사 감시 경보 — 적재는 lib/watch.ts, 소비는 lib/db.ts:watchAlerts().
     * 🔴 컬럼은 watchAlerts() 의 SELECT(created_at·coupang_product_id·dome_no·kind·detail·resolved)와
     *    정확히 같아야 한다. 이름이 어긋나면 화면이 'schema drift' 사유로 죽는다.
     */
    CREATE TABLE IF NOT EXISTS watch_alert (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      coupang_product_id TEXT,
      dome_no TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT,
      resolved INTEGER NOT NULL DEFAULT 0
    );

    -- 네이버 쇼핑 분야 트리. 발굴의 출발점이자 검색기의 드릴다운 뼈대다.
    -- 🔴 키워드를 모아 놓고 나중에 분류하는 대신, **분야에서 키워드를 내려받아** 소속을
    --    태생부터 확정한다. 시드 연관어 확장이 만들던 오염(실측 79.7%)이 원천적으로 없다.
    CREATE TABLE IF NOT EXISTS category_node (
      cid TEXT PRIMARY KEY,
      pid TEXT NOT NULL,
      name TEXT NOT NULL,
      full_path TEXT NOT NULL,
      level INTEGER NOT NULL,
      leaf INTEGER NOT NULL,
      -- 네이버가 이 분야의 인기검색어를 제공하는가. 0이면 랭킹 수집 대상이 아니다.
      rank_available INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_category_node_pid ON category_node(pid);

    CREATE TABLE IF NOT EXISTS datalab_rank (
      snapshot_date TEXT NOT NULL,
      cid TEXT NOT NULL,
      category TEXT NOT NULL,
      rank INTEGER NOT NULL,
      keyword TEXT NOT NULL,
      PRIMARY KEY (snapshot_date, cid, rank)
    );

    -- 분야 사전 배치(lib/categoryDiscovery.ts runFieldDictionaryBatch)가 분야별 인기검색어 500위를 받은 기록.
    -- 7일 안에 받은 분야는 다시 부르지 않는다. status = ok | failed(사유 reason — 빈 랭킹·미제공·차단 의심).
    CREATE TABLE IF NOT EXISTS category_rank_crawl (
      cid TEXT PRIMARY KEY,
      crawled_at TEXT NOT NULL,
      status TEXT NOT NULL,
      keywords INTEGER NOT NULL DEFAULT 0,
      reason TEXT
    );

    -- 🔴 분야 사전 — 키워드 → 네이버 분야 하나. category_rank_crawl status=ok 로 배치가 받은 분야별 스냅샷에서 만든다
    --    (lib/categoryDiscovery.ts buildFieldDictionary — 화면의 1쪽 조회 스냅샷은 쓰지 않는다).
    --    여러 분야에 나오면 가장 깊은 분야, 같은 깊이면 순위가 높은 분야. ambiguous=1 과 경쟁 분야(alternatives JSON [{cid,path,rank}]):
    --    ① 같은 깊이의 다른 분야 순위가 FIELD_AMBIGUOUS_RANK_RATIO 배 안 ② 고른 분야의 조상이 아닌 더 얕은 분야에도 나옴(순위 무관).
    --    네이버 분야 이름이라 쿠팡 카테고리(상위·중위) 표에는 아직 직접 쓰지 않는다 — 분야 ↔ 쿠팡 연결이 따로 필요하다.
    CREATE TABLE IF NOT EXISTS keyword_field (
      keyword TEXT PRIMARY KEY,
      cid TEXT NOT NULL,
      full_path TEXT NOT NULL,
      level INTEGER NOT NULL,
      rank INTEGER NOT NULL,
      snapshot_date TEXT NOT NULL,
      ambiguous INTEGER NOT NULL DEFAULT 0,
      alternatives TEXT,
      built_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_keyword_field_cid ON keyword_field(cid, rank);

    CREATE TABLE IF NOT EXISTS source_product_seen (
      keyword TEXT NOT NULL,
      platform TEXT NOT NULL,
      item_id TEXT NOT NULL,
      title TEXT NOT NULL,
      payload_json TEXT,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      PRIMARY KEY (keyword, platform, item_id)
    );

    /**
     * 등록 초안 — 상세페이지 생성부터 사람 승인까지가 여기서 산다.
     *
     * 🔴 **재검증에 필요한 것을 함께 저장한다.** 초안만 읽고 문장을 다듬는 것은 검수가 아니라
     *    윤문이다. 나중에 도는 AI 검수가 "이 가격이 아직 타당한가"를 판정하려면
     *    당시의 매입 원문 URL·수집 시각·시세 근거가 있어야 그때와 지금을 대조할 수 있다.
     */
    CREATE TABLE IF NOT EXISTS product_draft (
      id TEXT PRIMARY KEY,
      keyword TEXT NOT NULL,
      title TEXT NOT NULL,
      /** 어디서 사기로 했나 — 도매매·도매꾹·1688·알리 등 */
      supply_source TEXT NOT NULL,
      supply_no TEXT NOT NULL,
      supply_url TEXT NOT NULL,
      /** 실질 원가(관세·배송비 반영). 표시가가 아니다. */
      supply_cost INTEGER NOT NULL,
      /** 가격 근거 — confirmed(동일상품) · band(동종 시세) · floor(하한만) */
      price_basis TEXT NOT NULL,
      price_low INTEGER NOT NULL,
      price_mid INTEGER NOT NULL,
      price_high INTEGER NOT NULL,
      /** 손익분기 — 이 아래로는 어떤 이유로도 못 내린다 */
      price_floor INTEGER NOT NULL,
      margin_rate REAL,
      /** 판정 당시의 근거 전량(짝·밴드·경쟁·품질). 재검증 때 지금과 대조한다. */
      evidence_json TEXT NOT NULL,
      /** 상세페이지 — 섹션 배열. 통짜 HTML 이 아니라 조각이라 부분 재생성이 된다. */
      sections_json TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      review_notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      reviewed_at TEXT,
      registration_json TEXT,
      sourcing_mode TEXT NOT NULL DEFAULT 'domestic',
      overseas_json TEXT
    );

    /**
     * 초안 이미지 문구 검사(lib/imageClaims.ts) — 공급사 사진 속 "특허·항균 99.9%·1위·타 쇼핑몰 연락처" 같은 문구와
     * 대표이미지의 글자·로고·워터마크를 비전 모델로 읽은 결과. 🔴 판매자가 광고주다 — 사진 속 문구도 우리 표시광고다.
     * 등록(create)이 이 행을 본다: 검사한 주소(urls_json)에 없는 사진이 실리면 다시 검사해야 한다.
     */
    CREATE TABLE IF NOT EXISTS draft_image_scan (
      draft_id TEXT PRIMARY KEY,
      scanned_at TEXT NOT NULL,
      model TEXT,
      /** 검사한 주소 — 대표이미지 + 상세 사진 */
      urls_json TEXT NOT NULL,
      /** 대표이미지 판정 {text, logo, watermark, words} · 못 읽었으면 NULL */
      hero_json TEXT,
      /** 판정 [{kind, label, text, url}] — 사람이 확인할 것 */
      findings_json TEXT NOT NULL,
      /** 읽은 글자 원문 [{url, lines}] — 판정 근거 */
      lines_json TEXT,
      /** 검사 자체를 못 한 사유(모델 없음 등). 있으면 사람이 직접 보고 확인해야 등록된다 */
      error TEXT
    );

    /**
     * 공급사 상세 원문 읽기(lib/supplierRead.ts) — 빈 칸 자동 채우기가 '공급사 미제공'이라고 말해도 되는지의 근거.
     * 상세설명 글(태그 뺀 것)과 상세 사진 **전부**(초안 사진 고르기·파일명 거르기·장수 상한 없이)의 글자를 사진마다 상태와 함께 남긴다.
     * 🔴 covered < total 이면(못 읽은 사진이 있으면) 미제공이라고 하지 않는다 — 대표님 2026-10-11 "봇이 오류나서 못 가져온 것을 미제공으로 오판하지 않게".
     */
    CREATE TABLE IF NOT EXISTS draft_supplier_read (
      draft_id TEXT PRIMARY KEY,
      read_at TEXT NOT NULL,
      supply_no TEXT NOT NULL,
      market TEXT NOT NULL,
      /** 상세설명 글을 받았나(1) — 못 받았으면 0 + error */
      desc_ok INTEGER NOT NULL,
      /** 칸별 글 [{key, text}] */
      desc_json TEXT,
      /** 사진마다 [{url, section, ok, lines, error, readAt}] */
      images_json TEXT NOT NULL,
      /** 읽을 사진 수 · 다 읽은 사진 수 — "N장 중 M장" */
      total INTEGER NOT NULL,
      covered INTEGER NOT NULL,
      model TEXT,
      error TEXT
    );

    /**
     * 상표 판독(lib/trademark.ts) 중 **비전 결과만** 남긴다 — 사진 로고 질문(lib/trademarkLogo.ts, 대표 + 상세 앞 4장).
     * 글자 대조(상품명·공급사 글·사진 글자)는 사전이 바뀌면 달라지므로 저장하지 않고 매번 다시 판정한다.
     * logo_json = [{url, ok, names, error}] — ok false 는 '판독 못 함'(없음 아님). 행이 없거나 logo_checked_at NULL = 아직 안 물어봄.
     */
    CREATE TABLE IF NOT EXISTS draft_trademark (
      draft_id TEXT PRIMARY KEY,
      logo_checked_at TEXT,
      logo_model TEXT,
      logo_json TEXT
    );

    /**
     * 외부 에이전트 검수(POST /api/v2/drafts/{id}/agent-review · lib/agentReview.ts).
     * 🔴 조언만 남긴다. 이 표에 쓰는 일은 product_draft 의 status·판매가·registration_json·확인 표시를 바꾸지 않는다.
     *    승인·반려는 decision 라우트만 한다. 이미 승인된 초안에 검수를 남겨도 승인이 풀리지 않는다.
     * verdict = recommend_approve · recommend_reject · needs_fix
     * evidence_json = [{url, price, note}] · blockers_json = 문자열 배열
     * margin_json = {summary, supplyCost, salePrice, marginRate} 또는 NULL(marginRate 는 0~1)
     */
    CREATE TABLE IF NOT EXISTS draft_agent_review (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_id TEXT NOT NULL,
      reviewer TEXT NOT NULL,
      verdict TEXT NOT NULL,
      notes TEXT NOT NULL,
      suggested_price INTEGER,
      price_rationale TEXT,
      evidence_json TEXT NOT NULL,
      blockers_json TEXT NOT NULL,
      margin_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_draft_agent_review_draft ON draft_agent_review(draft_id, id DESC);

    /**
     * KIPRIS 상표 조회 저장(lib/kipris.ts) — 같은 낱말을 30일 동안 다시 묻지 않는다. registered NULL = 조회 실패(error) — '없음' 아님.
     */
    CREATE TABLE IF NOT EXISTS kipris_lookup (
      term TEXT PRIMARY KEY,
      checked_at TEXT NOT NULL,
      registered INTEGER,
      marks_json TEXT,
      error TEXT
    );

    /**
     * 매일 소싱이 **열어 본 키워드** — 초안이 안 생긴 키워드도 여기 남는다.
     * 🔴 초안(product_draft)만으로 "최근에 봤다"를 판정하면 후보가 전부 막힌 키워드가 매일 다시 뽑힌다
     *    (실측 2026-09-05: 행거가 3회 연속). 시도 자체를 기록해 7일 동안 다른 키워드로 돈다.
     */
    CREATE TABLE IF NOT EXISTS sourcing_attempt (
      keyword TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      via TEXT NOT NULL,
      opened INTEGER NOT NULL DEFAULT 0,
      drafted INTEGER NOT NULL DEFAULT 0,
      seconds INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      PRIMARY KEY (keyword, snapshot_date)
    );

    /**
     * 누가 언제 무엇을 했는가 — 이름만 받는 접속(쿠키)과 화면 판정의 기록. 적재·조회는 lib/worker.ts.
     * 🔴 계정·권한 표가 아니다. 둘이 **같은 권한**으로 쓰는 링크라 "누가 눌렀나"만 남긴다.
     * 🔴 쿠팡 쓰기의 전/후 스냅샷은 여기로 옮기지 않는다 — data/approvals.log 가 계속 소유하고
     *    그 장부에 worker(작업자 이름)만 더했다. 같은 사건을 두 장부에 쌓지 않는다.
     */
    CREATE TABLE IF NOT EXISTS access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      name TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_access_log_target ON access_log(target, id DESC);

    /**
     * 화면 요약 — 수집 끝에 한 번 계산해 둔 집계(lib/db.ts SCREEN_SUMMARY_KEYS). 화면·Rust 서버는 읽기만 한다.
     * payload = 계산 결과 JSON. 쓰는 곳은 lib/sourcingCollector.ts storeScreenSummaries 한 곳.
     */
    CREATE TABLE IF NOT EXISTS screen_summary (
      key TEXT PRIMARY KEY,
      snapshot_date TEXT,
      computed_at TEXT NOT NULL,
      elapsed_ms INTEGER NOT NULL,
      payload TEXT NOT NULL
    );

    /**
     * 직접 검색(POST /api/v2/sourcing/search)이 그 자리에서 조회한 키워드 — 키워드당 마지막 1건. 적재·조회는 lib/keywordLookup.ts.
     * row_json = 공용 키워드 표 한 줄(Rust #10 scope=search 가 그대로 싣는다) · candidate_json = KeywordCandidate 전체(12개월 추이 포함, #12 가 읽는다).
     */
    CREATE TABLE IF NOT EXISTS keyword_lookup (
      keyword TEXT PRIMARY KEY,
      looked_up_at TEXT NOT NULL,
      looked_up_by TEXT,
      row_json TEXT NOT NULL,
      candidate_json TEXT NOT NULL
    );

    -- 시세(시장가) 수집 마지막 시도 — 키워드당 한 줄(lib/sourcingPipeline.ts collectMarketForKeyword 가 성공·실패 모두 적는다).
    --   attempted_at 시각 · ok 1/0 · reason 실패 사유 · retry_after 실패면 다시 시도할 수 있는 시각(성공은 NULL)
    --   시세 배치 순서(orderMarketTargets)가 "마지막 시도 시각"으로 돈다 — 매번 실패하는 키워드가 맨 앞에 붙박이지 않게.
    --   collect_error 는 실패만(run 단위)이고 market_price 는 성공만이라 둘로는 "마지막 시도"를 못 잰다.
    CREATE TABLE IF NOT EXISTS market_attempt (
      keyword TEXT PRIMARY KEY,
      attempted_at TEXT NOT NULL,
      ok INTEGER NOT NULL,
      reason TEXT,
      retry_after TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_draft_status ON product_draft(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_draft_keyword ON product_draft(keyword, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_supply_keyword ON supply_daily(keyword, snapshot_date);
    CREATE INDEX IF NOT EXISTS idx_market_price_keyword ON market_price(keyword, snapshot_date);
    CREATE INDEX IF NOT EXISTS idx_market_item_keyword ON market_item(keyword, snapshot_date, source);
    CREATE INDEX IF NOT EXISTS idx_product_match_keyword ON product_match(keyword, matched_date);
    CREATE INDEX IF NOT EXISTS idx_signal_date ON signal_daily(date, kind);
    CREATE INDEX IF NOT EXISTS idx_source_cache_expiry ON source_crawl_cache(expires_at);
    CREATE INDEX IF NOT EXISTS idx_source_seen_keyword ON source_product_seen(keyword, first_seen);
    CREATE INDEX IF NOT EXISTS idx_watch_alert_open ON watch_alert(resolved, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_watch_alert_item ON watch_alert(dome_no, kind, resolved);
  `);

  // 구 Python 스키마와 중간 개발본은 일부 열만 있을 수 있다. 화면 계약에 필요한 열만 가산한다.
  addColumn(db, "watchlist", "status", "TEXT NOT NULL DEFAULT 'candidate'");
  addColumn(db, "watchlist", "gate_note", "TEXT");
  addColumn(db, "watchlist", "gated_at", "TEXT");
  addColumn(db, "watchlist", "active", "INTEGER NOT NULL DEFAULT 1");
  addColumn(db, "market_item", "mall_name", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "market_item", "link", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "market_item", "product_id", "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "market_item", "channel", "TEXT NOT NULL DEFAULT ''");
  // 품질·카테고리 근거는 공급자가 줄 때만 채워진다 — 미수집은 NULL(모름)로 둔다.
  addColumn(db, "market_item", "review_count", "INTEGER");
  addColumn(db, "market_item", "rating", "REAL");
  addColumn(db, "market_item", "category_path", "TEXT");
  addColumn(db, "market_item", "category_cid", "TEXT");
  // 배송비(원). 0 = 무료배송 · NULL = 공급자가 안 줬다(모름) — 0 과 구별한다(2026-09-26 가산, 옛 행은 NULL).
  addColumn(db, "market_item", "shipping_fee", "INTEGER");
  addColumn(db, "market_price", "product_total", "INTEGER");
  // 상품 목록에서 내부 분석 화면으로 이동한 뒤에도 선택한 판매가·판매처·원문을 복원한다.
  // 예전 DB는 제목만 보관하므로 JSON 스냅샷 열을 가산하고, 이후 수집분부터 채운다.
  addColumn(db, "source_product_seen", "payload_json", "TEXT");
  // 쿠팡 등록 입력(카테고리·고시·구매옵션·인증·판매가·추가 이미지 — ui/src/lib/api/contract/registration.ts DraftRegistration).
  // 예전에는 등록 화면 상태로만 살아 새로고침하면 사라졌다(2026-10-10). 옛 행은 NULL = 아직 안 정함.
  addColumn(db, "product_draft", "registration_json", "TEXT");
  // 매입 방식(CP-28 2단계 · 대표님 2026-10-10 해외 사입·구매대행 둘 다) — domestic(도매꾹·도매매) · overseas_stock(사입) · overseas_proxy(구매대행).
  // 🔴 방식은 이 열에서만 읽는다(supply_source 글자로 추정하지 않는다). 옛 행은 기본값 domestic.
  // overseas_json = 해외 매입 원문(ui/src/lib/api/contract/overseas.ts OverseasDraftSource — 환율 출처·운영자 입력·원가 분해·법무 경로). 국내 초안은 NULL.
  addColumn(db, "product_draft", "sourcing_mode", "TEXT NOT NULL DEFAULT 'domestic'");
  addColumn(db, "product_draft", "overseas_json", "TEXT");
  // 구 파이썬 워처가 만든 watch_alert 가 이미 있으면 열이 모자랄 수 있다.
  // 화면 SELECT 가 읽는 열만 가산한다(기존 행이 있으므로 NOT NULL 은 붙이지 않는다).
  addColumn(db, "watch_alert", "created_at", "TEXT");
  addColumn(db, "watch_alert", "coupang_product_id", "TEXT");
  addColumn(db, "watch_alert", "dome_no", "TEXT");
  addColumn(db, "watch_alert", "kind", "TEXT");
  addColumn(db, "watch_alert", "detail", "TEXT");
  addColumn(db, "watch_alert", "resolved", "INTEGER DEFAULT 0");
  // 원가 단일화·판매가 예측(2026-09-24) — 원가 출처(detail=도매꾹 상세 확정 · list=목록가, 원가 미확인)와
  // 같은 종류 상품군의 판매가 예측(중앙값·표본 수·대표 표본 JSON). 옛 행은 NULL = 원가 미확인·예측 없음.
  addColumn(db, "product_match", "cost_source", "TEXT");
  addColumn(db, "product_match", "predicted_price", "INTEGER");
  addColumn(db, "product_match", "predicted_n", "INTEGER");
  addColumn(db, "product_match", "predicted_samples", "TEXT");
  // 시장 근거 보존(2026-09-26) — 대조한 시장 상품의 링크(광고·중계 주소 아님, lib/marketLinks.ts)·판매처·배송비·리뷰 수와
  // 판매가 예측 표본 중 판매 흔적(리뷰 1건 이상)이 있는 수. 옛 행은 NULL = 모름(리뷰 수를 모르면 판매 흔적 미확인 — 동일상품가를 판매가 근거로 쓰지 않는다).
  addColumn(db, "product_match", "market_link", "TEXT");
  addColumn(db, "product_match", "market_mall", "TEXT");
  addColumn(db, "product_match", "market_shipping_fee", "INTEGER");
  addColumn(db, "product_match", "market_review_count", "INTEGER");
  addColumn(db, "product_match", "predicted_sold_n", "INTEGER");
  db.exec("CREATE INDEX IF NOT EXISTS idx_watch_status ON watchlist(status, base_qc DESC)");

  // 🔴 구 DB 의 product_match 는 CREATE TABLE IF NOT EXISTS 를 그냥 지나쳐
  //    UNIQUE(matched_date,keyword,dome_no,market_source) 제약이 없을 수 있다.
  //    저장(lib/sourcingPipeline.ts persistProductMatchRow)은 ON CONFLICT(matched_date,keyword,dome_no,market_source) upsert 라
  //    유니크 인덱스(또는 제약)가 없으면 **저장이 오류로 실패한다**(조용히 행이 쌓이지 않는다).
  //    유니크 인덱스는 제약과 같은 충돌 판정을 만든다. 기존 중복 행 때문에 생성이 실패하면
  //    다음 기동에서 다시 시도한다(읽기 경로는 영향 없음 — 그 사이 대조 저장은 오류 사유로 드러난다).
  try {
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_product_match_unique " +
        "ON product_match(matched_date, keyword, dome_no, market_source)",
    );
  } catch {
    // 기존 중복 행이 있는 구 DB — 기동은 막지 않는다(대조 저장만 upsert 오류로 실패해 사유가 남는다).
    // 조회 계층에 ROW_NUMBER 파티션으로 1건만 고르는 경로가 있어 화면이 곧장 깨지지는 않는다.
  }
  ensurePhase2Tables(db);
}

/**
 * 2단계 — 승인 대기 컷·동일상품 실판매가·가격 근거·에이전트 작업.
 * 초안 행은 지우지 않는다. 탈락·보류는 상태와 이 표의 사유로만 남긴다.
 */
export function ensurePhase2Tables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS draft_queue (
      draft_id TEXT PRIMARY KEY,
      disposition TEXT NOT NULL,
      reason TEXT NOT NULL,
      prev_status TEXT,
      rank INTEGER,
      profit_won INTEGER,
      decided_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS draft_exact_offer (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_id TEXT NOT NULL,
      url TEXT NOT NULL,
      seller TEXT NOT NULL,
      price INTEGER NOT NULL,
      shipping INTEGER NOT NULL,
      source TEXT NOT NULL,
      confidence TEXT NOT NULL,
      matched_json TEXT NOT NULL,
      exclude_reason TEXT,
      checked_at TEXT NOT NULL,
      in_stock INTEGER,
      overseas INTEGER,
      saved_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_exact_offer_draft ON draft_exact_offer(draft_id, id);

    CREATE TABLE IF NOT EXISTS draft_price_rule (
      draft_id TEXT PRIMARY KEY,
      basis TEXT,
      sale_price INTEGER,
      min_margin_price INTEGER,
      lowest_exact INTEGER,
      note TEXT NOT NULL,
      auto_drop INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_task (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_id TEXT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      title TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_task_status ON agent_task(status, id);
  `);
}

/**
 * **실행 중단 표지** — collect_run.error_text 맨 앞에만 붙는다. 붙이는 곳: 수집 예외(lib/sourcingCollector.ts runSourcingCollection)·
 * 매일 소싱 예외(lib/dailySourcing.ts startDailySourcing)·미종료 행 정리(closeInterruptedRuns·ensureSourcingDb).
 * 🔴 error_text 는 실패 사유만 담지 않는다 — 수집 진행 메모(단계별 "중단(인증·키 오류…)"·"중단: 한도")와 매일 소싱 요약(고른 키워드와
 *    사유 문장 — "중단발 가발" 같은 키워드)이 같은 칸에 들어간다. 그래서 "중단" 글자 부분 일치로 판정하면 오판한다(2026-09-26 검수).
 *    읽는 쪽(ranToday·app/api/v2/_lib/status.ts)은 isInterruptedRun 으로 이 접두만 본다.
 */
export const RUN_INTERRUPTED_MARK = "[중단] ";

/** 실행 행이 중단으로 끝났나 — 접두 표지만 본다(글자 부분 일치 금지, RUN_INTERRUPTED_MARK 머리말) */
export function isInterruptedRun(errorText: string | null | undefined): boolean {
  return typeof errorText === "string" && errorText.startsWith(RUN_INTERRUPTED_MARK);
}

/** 새 서버 프로세스에는 in-memory 수집 Promise가 없으므로 미종료 행은 이전 실행의 잔여물이다. 중단 표지를 맨 앞에 붙인다. */
export function closeInterruptedRuns(db: DatabaseSync, finishedAt: string): number {
  const result = db.prepare(
    `UPDATE collect_run
     SET finished_at=?,
         error_text=? || CASE WHEN error_text IS NULL OR error_text='' THEN '' ELSE error_text || ' | ' END
                      || '앱 종료로 중단된 수집을 재시작 전에 정리했습니다'
     WHERE finished_at IS NULL`,
  ).run(finishedAt, RUN_INTERRUPTED_MARK);
  return Number(result.changes);
}
