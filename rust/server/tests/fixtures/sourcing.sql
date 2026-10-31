-- 생성물: scratchpad gen_fixture.mjs 가 TS 스키마(ensureSourcingDb)로 만든 임시 DB 를 옮겼다.
-- 그 뒤 TS 쪽 변경을 손으로 맞췄다(2026-09-25): product_match 원가·예측 4열·category_rank_crawl·keyword_field 표(lib/sourcingSchema.ts),
-- keyword_score 소속 열(top/mid_category·category_source)을 새 생산자 규칙(lib/sourcingCollector.ts storeKeywordScores = lib/db.ts keywordLineageSql)으로.
-- 2026-09-26: market_item.shipping_fee · product_match 시장 근거 5열(market_link·market_mall·market_shipping_fee·market_review_count·predicted_sold_n).
-- 2026-09-26: 사유 카드 — keyword_score.reasons(JSON, NULL = 옛 행) · keyword_signal 표(lib/keywordSignals.ts — 확정 DDL 과 대조함).
--   사유 있는 행 = 냄비1 · 빈 배열 = 냄비3 · NULL(옛 행) = 그 밖 · keyword_lookup row_json 에 reasons 있는 행 = 냄비신상(나머지는 필드 없는 옛 행).
-- 스키마는 TS 스키마와 표·열·색인이 같아야 한다 — 바꿀 때 ensureSourcingDb 로 만든 DB 와 대조한다.
BEGIN;
CREATE TABLE keyword_daily (
        snapshot_date TEXT NOT NULL,
        keyword TEXT NOT NULL,
        pc_qc INTEGER NOT NULL DEFAULT 0,
        mobile_qc INTEGER NOT NULL DEFAULT 0,
        total_qc INTEGER NOT NULL DEFAULT 0,
        comp_idx TEXT NOT NULL DEFAULT '',
        pl_avg_depth REAL NOT NULL DEFAULT 0,
        mobile_clk REAL NOT NULL DEFAULT 0,
        pc_clk REAL NOT NULL DEFAULT 0,
        mobile_ctr REAL NOT NULL DEFAULT 0,
        pc_ctr REAL NOT NULL DEFAULT 0,
        seed TEXT NOT NULL DEFAULT '', bid1 INTEGER, bid3 INTEGER, bid_at TEXT,
        PRIMARY KEY (snapshot_date, keyword)
      );
CREATE TABLE keyword_category (
        keyword TEXT PRIMARY KEY,
        cat1 TEXT NOT NULL DEFAULT '',
        cat2 TEXT,
        cat_path TEXT,
        source TEXT,
        confidence REAL,
        is_product INTEGER,
        sourcing_fit INTEGER,
        topic_seed TEXT,
        product_note TEXT,
        classified_at TEXT NOT NULL DEFAULT ''
      , news_share REAL, adult INTEGER, screened_at TEXT);
CREATE TABLE seed_universe (
        seed TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        path TEXT NOT NULL DEFAULT '',
        cat1 TEXT,
        cat2 TEXT,
        first_seen TEXT NOT NULL,
        last_tried TEXT,
        last_yield INTEGER,
        tries INTEGER NOT NULL DEFAULT 0,
        productive INTEGER NOT NULL DEFAULT 1,
        active INTEGER NOT NULL DEFAULT 1
      );
CREATE TABLE collect_run (
        run_id INTEGER PRIMARY KEY AUTOINCREMENT,
        tier TEXT NOT NULL,
        snapshot_date TEXT NOT NULL,
        seeds_total INTEGER NOT NULL DEFAULT 0,
        seeds_ok INTEGER NOT NULL DEFAULT 0,
        seeds_failed INTEGER NOT NULL DEFAULT 0,
        rows_written INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error_text TEXT
      );
CREATE TABLE collect_error (
        run_id INTEGER NOT NULL,
        target TEXT NOT NULL,
        reason TEXT NOT NULL,
        at TEXT NOT NULL
      );
CREATE TABLE keyword_score (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      coverage REAL NOT NULL DEFAULT 0,
      verdict_auto TEXT,
      verdict_screen TEXT,
      reason_auto TEXT,
      reason_screen TEXT,
      top_category TEXT,
      mid_category TEXT,
      category_source TEXT,
      monthly_qc INTEGER NOT NULL DEFAULT 0,
      supply_count INTEGER,
      legal_blocked INTEGER NOT NULL DEFAULT 0,
      blocked_reason TEXT,
      scope_blocked INTEGER NOT NULL DEFAULT 0,
      scope_reason TEXT,
      components TEXT NOT NULL DEFAULT '[]',
      scored_at TEXT NOT NULL DEFAULT '',
      reasons TEXT,
      PRIMARY KEY (snapshot_date, keyword)
    );
CREATE TABLE keyword_signal (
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
CREATE TABLE keyword_trend_monthly (
      keyword TEXT NOT NULL,
      month TEXT NOT NULL,
      ratio REAL NOT NULL,
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (keyword, month)
    );
CREATE TABLE keyword_trend_fetch (
      keyword TEXT PRIMARY KEY,
      fetched_at TEXT NOT NULL,
      status TEXT NOT NULL,
      months INTEGER NOT NULL DEFAULT 0,
      reason TEXT
    );
CREATE INDEX idx_keyword_trend_fetch_at ON keyword_trend_fetch(fetched_at);
CREATE TABLE keyword_score_run (
      snapshot_date TEXT PRIMARY KEY,
      scored_at TEXT NOT NULL,
      stored INTEGER NOT NULL DEFAULT 0,
      legal_excluded INTEGER NOT NULL DEFAULT 0,
      unclassified INTEGER NOT NULL DEFAULT 0,
      elapsed_ms INTEGER NOT NULL DEFAULT 0
    );
CREATE TABLE keyword_category_predict (
      keyword TEXT PRIMARY KEY,
      category_id TEXT,
      category_path TEXT,
      top_category TEXT,
      mid_category TEXT,
      predicted_at TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      retry_after TEXT
    );
CREATE TABLE watchlist (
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
CREATE TABLE supply_daily (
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
CREATE TABLE market_price (
      snapshot_date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      source TEXT NOT NULL,
      sample_n INTEGER NOT NULL,
      median INTEGER NOT NULL,
      p25 INTEGER NOT NULL,
      p75 INTEGER NOT NULL,
      low INTEGER NOT NULL,
      high INTEGER NOT NULL, product_total INTEGER,
      PRIMARY KEY (snapshot_date, keyword, source)
    );
CREATE TABLE market_item (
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
CREATE TABLE market_segment (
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
CREATE TABLE product_match (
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
      margin_rate REAL, cost_source TEXT, predicted_price INTEGER, predicted_n INTEGER, predicted_samples TEXT,
      market_link TEXT, market_mall TEXT, market_shipping_fee INTEGER, market_review_count INTEGER, predicted_sold_n INTEGER,
      UNIQUE(matched_date, keyword, dome_no, market_source)
    );
CREATE TABLE signal_daily (
      date TEXT NOT NULL,
      keyword TEXT NOT NULL,
      kind TEXT NOT NULL,
      value REAL,
      note TEXT,
      PRIMARY KEY (date, keyword, kind)
    );
CREATE TABLE source_crawl_cache (
      cache_key TEXT PRIMARY KEY,
      keyword TEXT NOT NULL,
      mode TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      collected_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
CREATE TABLE watch_alert (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      coupang_product_id TEXT,
      dome_no TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT,
      resolved INTEGER NOT NULL DEFAULT 0
    );
CREATE TABLE category_node (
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
CREATE TABLE datalab_rank (
      snapshot_date TEXT NOT NULL,
      cid TEXT NOT NULL,
      category TEXT NOT NULL,
      rank INTEGER NOT NULL,
      keyword TEXT NOT NULL,
      PRIMARY KEY (snapshot_date, cid, rank)
    );
CREATE TABLE category_rank_crawl (
      cid TEXT PRIMARY KEY,
      crawled_at TEXT NOT NULL,
      status TEXT NOT NULL,
      keywords INTEGER NOT NULL DEFAULT 0,
      reason TEXT
    );
CREATE TABLE keyword_field (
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
CREATE TABLE source_product_seen (
      keyword TEXT NOT NULL,
      platform TEXT NOT NULL,
      item_id TEXT NOT NULL,
      title TEXT NOT NULL,
      payload_json TEXT,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      PRIMARY KEY (keyword, platform, item_id)
    );
CREATE TABLE product_draft (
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
      reviewed_at TEXT
    );
CREATE TABLE draft_agent_review (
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
CREATE INDEX idx_draft_agent_review_draft ON draft_agent_review(draft_id, id DESC);
CREATE TABLE sourcing_attempt (
      keyword TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      via TEXT NOT NULL,
      opened INTEGER NOT NULL DEFAULT 0,
      drafted INTEGER NOT NULL DEFAULT 0,
      seconds INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      PRIMARY KEY (keyword, snapshot_date)
    );
CREATE TABLE access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      name TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      detail TEXT
    );
CREATE TABLE screen_summary (
      key TEXT PRIMARY KEY,
      snapshot_date TEXT,
      computed_at TEXT NOT NULL,
      elapsed_ms INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
CREATE TABLE keyword_lookup (
      keyword TEXT PRIMARY KEY,
      looked_up_at TEXT NOT NULL,
      looked_up_by TEXT,
      row_json TEXT NOT NULL,
      candidate_json TEXT NOT NULL
    );
CREATE TABLE market_attempt (
      keyword TEXT PRIMARY KEY,
      attempted_at TEXT NOT NULL,
      ok INTEGER NOT NULL,
      reason TEXT,
      retry_after TEXT
    );
CREATE INDEX idx_keyword_daily_date_qc
        ON keyword_daily(snapshot_date, total_qc DESC);
CREATE INDEX idx_keyword_score_rank
      ON keyword_score(snapshot_date, legal_blocked, score DESC);
CREATE INDEX idx_keyword_score_mid
      ON keyword_score(snapshot_date, legal_blocked, mid_category, score DESC);
CREATE INDEX idx_keyword_score_qc
      ON keyword_score(snapshot_date, legal_blocked, monthly_qc);
CREATE INDEX idx_category_node_pid ON category_node(pid);
CREATE INDEX idx_keyword_field_cid ON keyword_field(cid, rank);
CREATE INDEX idx_access_log_target ON access_log(target, id DESC);
CREATE INDEX idx_draft_status ON product_draft(status, updated_at DESC);
CREATE INDEX idx_draft_keyword ON product_draft(keyword, created_at DESC);
CREATE INDEX idx_supply_keyword ON supply_daily(keyword, snapshot_date);
CREATE INDEX idx_market_price_keyword ON market_price(keyword, snapshot_date);
CREATE INDEX idx_market_item_keyword ON market_item(keyword, snapshot_date, source);
CREATE INDEX idx_product_match_keyword ON product_match(keyword, matched_date);
CREATE INDEX idx_signal_date ON signal_daily(date, kind);
CREATE INDEX idx_source_cache_expiry ON source_crawl_cache(expires_at);
CREATE INDEX idx_source_seen_keyword ON source_product_seen(keyword, first_seen);
CREATE INDEX idx_watch_alert_open ON watch_alert(resolved, created_at DESC);
CREATE INDEX idx_watch_alert_item ON watch_alert(dome_no, kind, resolved);
CREATE INDEX idx_watch_status ON watchlist(status, base_qc DESC);
CREATE UNIQUE INDEX idx_product_match_unique ON product_match(matched_date, keyword, dome_no, market_source);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비1',19209,38418,57627,'중간',1.5,13.5,3.5,0,0,'냄비',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비2',18751,37503,56254,'중간',2.5,14.5,7,0,0,'냄비',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비3',18293,36588,54881,'중간',3.5,15.5,0,0,0,'냄비',1011,587,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비4',17836,35672,53508,'중간',4.5,16.5,3.5,0,0,'냄비',NULL,NULL,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비5',17378,34757,52135,'중간',5.5,17.5,7,0,0,'냄비',1085,645,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비6',16920,33842,50762,'중간',6.5,18.5,0,0,0,'냄비',1122,674,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비7',266,534,800,'중간',7.5,19.5,3.5,0,0,'냄비',1159,703,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','냄비8',16005,32011,48016,'중간',8.5,20.5,7,0,0,'냄비',NULL,NULL,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','밀폐용기1',15547,31096,46643,'중간',1.5,13.5,3.5,0,0,'밀폐용기',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','밀폐용기2',15090,30180,45270,'중간',2.5,14.5,7,0,0,'밀폐용기',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','밀폐용기3',14632,29265,43897,'중간',3.5,15.5,0,0,0,'밀폐용기',1011,587,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','밀폐용기4',14174,28350,42524,'중간',4.5,16.5,3.5,0,0,'밀폐용기',NULL,NULL,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','밀폐용기5',13717,27434,41151,'중간',5.5,17.5,7,0,0,'밀폐용기',1085,645,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함1',13259,26519,39778,'중간',1.5,13.5,3.5,0,0,'수납함',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함2',12801,25604,38405,'중간',2.5,14.5,7,0,0,'수납함',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함3',12344,24688,37032,'중간',3.5,15.5,0,0,0,'수납함',1011,587,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함4',11886,23773,35659,'중간',4.5,16.5,3.5,0,0,'수납함',NULL,NULL,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함5',11428,22858,34286,'중간',5.5,17.5,7,0,0,'수납함',1085,645,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함6',10971,21942,32913,'중간',6.5,0,0,0,0,'수납함',1122,674,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','수납함7',10513,21027,31540,'중간',7.5,19.5,3.5,0,0,'수납함',1159,703,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','캠핑의자1',10055,20112,30167,'중간',1.5,13.5,3.5,0,0,'캠핑의자',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','캠핑의자2',9598,19196,28794,'중간',2.5,14.5,7,0,0,'캠핑의자',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','캠핑의자3',9140,18281,27421,'중간',3.5,15.5,0,0,0,'캠핑의자',1011,587,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','캠핑의자4',8682,17366,26048,'중간',4.5,16.5,3.5,0,0,'캠핑의자',NULL,NULL,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','캠핑의자5',23333,46667,70000,'중간',5.5,17.5,7,0,0,'캠핑의자',1085,645,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','캠핑의자6',7767,15535,23302,'중간',6.5,18.5,0,0,0,'캠핑의자',1122,674,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','세단기1',7309,14620,21929,'중간',1.5,13.5,3.5,0,0,'세단기',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','세단기2',6852,13704,20556,'중간',2.5,14.5,7,0,0,'세단기',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','세단기3',6394,12789,19183,'중간',3.5,15.5,0,0,0,'세단기',1011,587,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','인테리어소품1',5936,11874,17810,'중간',1.5,13.5,3.5,0,0,'인테리어소품',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','인테리어소품2',5479,10958,16437,'중간',2.5,14.5,7,0,0,'인테리어소품',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','인테리어소품3',5021,10043,15064,'중간',3.5,15.5,0,0,0,'인테리어소품',1011,587,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','인테리어소품4',4563,9128,13691,'중간',4.5,16.5,3.5,0,0,'인테리어소품',NULL,NULL,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','직접시드1',4106,8212,12318,'중간',1.5,13.5,3.5,0,0,'직접시드',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','직접시드2',3648,7297,10945,'중간',2.5,14.5,7,0,0,'직접시드',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','옛시드1',3190,6382,9572,'중간',1.5,13.5,3.5,0,0,'옛시드',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','생활잡화1',2733,5466,8199,'중간',1.5,13.5,3.5,0,0,'생활잡화',937,529,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-23','생활잡화2',2275,4551,6826,'중간',2.5,14.5,7,0,0,'생활잡화',974,558,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-22','냄비1',100,200,300,'낮음',2,1,1,0,0,'냄비',1000,700,NULL);
INSERT INTO "keyword_daily"("snapshot_date","keyword","pc_qc","mobile_qc","total_qc","comp_idx","pl_avg_depth","mobile_clk","pc_clk","mobile_ctr","pc_ctr","seed","bid1","bid3","bid_at") VALUES('2026-09-22','옛키워드',3000,4000,7000,'높음',6.5,5,4,0,0,'냄비',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비3','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비4','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비5','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비6','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비7','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('냄비8','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('밀폐용기1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('밀폐용기2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('밀폐용기3','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('밀폐용기4','LLM분류',NULL,NULL,NULL,NULL,0,1,NULL,'포괄 모호어','2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('밀폐용기5','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함3','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함4','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함5','LLM분류',NULL,NULL,NULL,NULL,1,0,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함6','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('수납함7','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('캠핑의자1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('캠핑의자2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('캠핑의자3','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('캠핑의자4','LLM분류',NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('캠핑의자5','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('캠핑의자6','LLM분류',NULL,NULL,NULL,NULL,1,NULL,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('세단기1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('세단기2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('세단기3','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('인테리어소품1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('인테리어소품2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('인테리어소품4','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('직접시드1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('직접시드2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('옛시드1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('생활잡화1','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('생활잡화2','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-23',NULL,NULL,NULL);
INSERT INTO "keyword_category"("keyword","cat1","cat2","cat_path","source","confidence","is_product","sourcing_fit","topic_seed","product_note","classified_at","news_share","adult","screened_at") VALUES('옛키워드','LLM분류',NULL,NULL,NULL,NULL,1,1,NULL,NULL,'2026-09-22',NULL,NULL,NULL);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('냄비','d3','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('밀폐용기','d3','주방용품 > 보관/밀폐용기 > 밀폐용기','주방용품','보관/밀폐용기','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('수납함','d3','생활용품 > 수납/정리 > 수납함','생활용품','수납/정리','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('캠핑의자','d3','스포츠/레져 > 캠핑 > 캠핑의자','스포츠/레져','캠핑','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('세단기','d3','문구/오피스 > 사무기기 > 세단기','문구/오피스','사무기기','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('인테리어소품','d3','가구/홈데코 > 인테리어용품 > 인테리어소품','가구/홈데코','인테리어용품','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('직접시드','custom','사용자 추가',NULL,NULL,'2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('옛시드','d3','주방용품 > 취사도구 > 옛','주방용품','취사도구','2026-09-01',NULL,NULL,0,1,0);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('생활잡화','d3','생활용품 > 생활잡화','생활용품','','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('냄비1','d3','주방용품 > 취사도구 > 냄비1','주방용품','취사도구','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "seed_universe"("seed","source","path","cat1","cat2","first_seen","last_tried","last_yield","tries","productive","active") VALUES('생활잡화1','d3','생활용품 > 생활잡화','생활용품','','2026-09-01',NULL,NULL,0,1,1);
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at","reasons") VALUES('2026-09-23','냄비1',77,0.62,'확인 대기','통과','근거 62% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 62% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','취사도구','seed',57627,10,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"57627"}]','2026-09-23T10:12:55.069Z','[{"signal":"salesVelocity","tone":"good","text":"최근 14일 같은 상품 3개 리뷰 +1,240건(주 +620) · 풀 상위 5%","asOf":"2026-09-23"},{"signal":"priceRoom","tone":"good","text":"시장 중앙가 대비 매입가 여유 38% · 표본 24개","asOf":"2026-09-23"},{"signal":"searchMomentum","tone":"good","text":"월 검색 4주 새 +18%(스냅샷 4개)","asOf":"2026-09-23"},{"signal":"overheat","tone":"caution","text":"광고 경쟁 깊이 15 — 풀 상위 10%","asOf":"2026-09-22"},{"signal":"myResults","tone":"unknown","text":"내 판매 기록 없음 — 이 키워드로 판 적이 없습니다","asOf":null}]');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','냄비2',59,0.75,'통과','통과','근거 75% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 75% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,56254,17,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"56254"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at","reasons") VALUES('2026-09-23','냄비3',77,0.8333333333333334,'통과','통과','근거 83% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 83% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','취사도구','coupang-predict',54881,24,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"54881"}]','2026-09-23T10:12:55.069Z','[]');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','냄비4',77,0.5,'확인 대기','확인 대기','근거 50% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 50% < 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','취사도구','coupang-predict',53508,31,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"53508"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','냄비5',0,0,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0,NULL,1,'생활용품 — KC 안전확인·안전기준준수 대상 여부 확인',0,NULL,'[]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','냄비8',61,0.75,'통과','통과','근거 75% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 75% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','취사도구','coupang-predict',48016,19,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"48016"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','밀폐용기1',43,0.8333333333333334,'통과','통과','근거 83% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 83% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','보관/밀폐용기','coupang-predict',46643,26,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"46643"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','밀폐용기2',80,0.5,'확인 대기','확인 대기','근거 50% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 50% < 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','보관/밀폐용기','coupang-predict',45270,NULL,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"45270"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','밀폐용기5',81,0.62,'확인 대기','통과','근거 62% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 62% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','주방용품','보관/밀폐용기','coupang-predict',41151,14,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"41151"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','수납함1',63,0.75,'통과','통과','근거 75% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 75% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','가구/홈데코','인테리어용품','coupang-predict',39778,21,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"39778"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','수납함2',45,0.8333333333333334,'통과','통과','근거 83% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 83% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,38405,NULL,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"38405"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','수납함3',82,0.5,'확인 대기','확인 대기','근거 50% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 50% < 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,37032,35,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"37032"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','수납함4',64,1,'통과','통과','근거 100% ≥ 기준 75%(auto) — 전 성분 확인','근거 100% ≥ 기준 60%(screen) — 전 성분 확인',NULL,NULL,NULL,35659,42,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"35659"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','수납함7',65,0.75,'통과','통과','근거 75% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 75% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,31540,NULL,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"31540"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','캠핑의자1',47,0.8333333333333334,'통과','통과','근거 83% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 83% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','스포츠/레져','캠핑','coupang-predict',30167,30,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"30167"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','캠핑의자2',84,0.5,'확인 대기','확인 대기','근거 50% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 50% < 기준 60%(screen) — 미확인: 광고 클릭단가','스포츠/레져','캠핑','coupang-predict',28794,37,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"28794"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','캠핑의자3',66,1,'통과','통과','근거 100% ≥ 기준 75%(auto) — 전 성분 확인','근거 100% ≥ 기준 60%(screen) — 전 성분 확인','생활용품','안전용품','coupang-predict',27421,4,0,NULL,1,'실제 카테고리 생활용품 > 안전용품 > 장갑 — 큐레이션 밖','[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"27421"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','세단기1',49,0.8333333333333334,'통과','통과','근거 83% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 83% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,21929,32,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"21929"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','세단기2',86,0.5,'확인 대기','확인 대기','근거 50% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 50% < 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,20556,39,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"20556"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','세단기3',68,1,'통과','통과','근거 100% ≥ 기준 75%(auto) — 전 성분 확인','근거 100% ≥ 기준 60%(screen) — 전 성분 확인',NULL,NULL,NULL,19183,6,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"19183"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','인테리어소품1',50,0.58,'확인 대기','확인 대기','근거 58% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 58% < 기준 60%(screen) — 미확인: 광고 클릭단가','가구/홈데코','인테리어용품','coupang-predict',17810,NULL,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"17810"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','인테리어소품2',87,0.62,'확인 대기','통과','근거 62% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 62% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','가구/홈데코','인테리어용품','coupang-predict',16437,20,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"16437"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','인테리어소품4',51,0.8333333333333334,'통과','통과','근거 83% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 83% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','가구/홈데코','인테리어용품','coupang-predict',13691,34,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"13691"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','직접시드1',88,0.5,'확인 대기','확인 대기','근거 50% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 50% < 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,12318,41,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"12318"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','직접시드2',70,1,'통과','통과','근거 100% ≥ 기준 75%(auto) — 전 성분 확인','근거 100% ≥ 기준 60%(screen) — 전 성분 확인',NULL,NULL,NULL,10945,NULL,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"10945"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','생활잡화1',89,0.62,'확인 대기','통과','근거 62% < 기준 75%(auto) — 미확인: 광고 클릭단가','근거 62% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가','생활용품','','seed',8199,22,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"8199"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score"("snapshot_date","keyword","score","coverage","verdict_auto","verdict_screen","reason_auto","reason_screen","top_category","mid_category","category_source","monthly_qc","supply_count","legal_blocked","blocked_reason","scope_blocked","scope_reason","components","scored_at") VALUES('2026-09-23','생활잡화2',71,0.75,'통과','통과','근거 75% ≥ 기준 75%(auto) — 미확인: 광고 클릭단가','근거 75% ≥ 기준 60%(screen) — 미확인: 광고 클릭단가',NULL,NULL,NULL,6826,29,0,NULL,0,NULL,'[{"key":"demand","label":"수요","value":0.7,"weight":25,"raw":"6826"}]','2026-09-23T10:12:55.069Z');
INSERT INTO "keyword_score_run"("snapshot_date","scored_at","stored","legal_excluded","unclassified","elapsed_ms") VALUES('2026-09-23','2026-09-23T10:12:55.069Z',26,1,2,1234);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('수납함1','101','가구/홈데코 > 인테리어용품 > 수납','가구/홈데코','인테리어용품','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비2',NULL,NULL,NULL,NULL,'2026-09-23','failed','추천 못 함',NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('캠핑의자3','202','생활용품 > 안전용품 > 장갑','생활용품','안전용품','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비3','301','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비4','301','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비5','301','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비6','301','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비7','301','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('냄비8','301','주방용품 > 취사도구 > 냄비','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('밀폐용기1','302','주방용품 > 보관/밀폐용기 > 밀폐용기','주방용품','보관/밀폐용기','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('밀폐용기2','302','주방용품 > 보관/밀폐용기 > 밀폐용기','주방용품','보관/밀폐용기','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('밀폐용기3','302','주방용품 > 보관/밀폐용기 > 밀폐용기','주방용품','보관/밀폐용기','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('밀폐용기4','302','주방용품 > 보관/밀폐용기 > 밀폐용기','주방용품','보관/밀폐용기','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('밀폐용기5','302','주방용품 > 보관/밀폐용기 > 밀폐용기','주방용품','보관/밀폐용기','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('옛시드1','303','주방용품 > 취사도구 > 옛','주방용품','취사도구','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('캠핑의자1','304','스포츠/레져 > 캠핑 > 캠핑의자','스포츠/레져','캠핑','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('캠핑의자2','304','스포츠/레져 > 캠핑 > 캠핑의자','스포츠/레져','캠핑','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('캠핑의자4','304','스포츠/레져 > 캠핑 > 캠핑의자','스포츠/레져','캠핑','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('캠핑의자5','304','스포츠/레져 > 캠핑 > 캠핑의자','스포츠/레져','캠핑','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('캠핑의자6','304','스포츠/레져 > 캠핑 > 캠핑의자','스포츠/레져','캠핑','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('인테리어소품1','305','가구/홈데코 > 인테리어용품 > 인테리어소품','가구/홈데코','인테리어용품','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('인테리어소품2','305','가구/홈데코 > 인테리어용품 > 인테리어소품','가구/홈데코','인테리어용품','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('인테리어소품3','305','가구/홈데코 > 인테리어용품 > 인테리어소품','가구/홈데코','인테리어용품','2026-09-23','ok',NULL,NULL);
INSERT INTO "keyword_category_predict"("keyword","category_id","category_path","top_category","mid_category","predicted_at","status","reason","retry_after") VALUES('인테리어소품4','305','가구/홈데코 > 인테리어용품 > 인테리어소품','가구/홈데코','인테리어용품','2026-09-23','ok',NULL,NULL);
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('냄비1','2026-09-22','후보','냄비',1000,2,1,'starred',NULL,NULL);
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('냄비3','2026-09-22','후보','냄비',1000,2,1,'starred',NULL,NULL);
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('수납함2','2026-09-22','후보','수납함',1000,2,1,'starred',NULL,NULL);
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('옛키워드','2026-09-22','후보','',7000,6.5,1,'starred',NULL,NULL);
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('밀폐용기3','2026-09-22','후보','밀폐용기',1000,2,1,'confirmed','키워드 통과: 검색 21,760회 · 공급 69건 — 상품 후보 검증으로 진행','2026-09-23');
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('냄비6','2026-09-22','후보','냄비',1000,2,1,'rejected','공급 0건 < 200 — 소싱 가능한 매물 부족','2026-09-23');
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('캠핑의자2','2026-09-22','후보','캠핑의자',1000,2,1,'candidate',NULL,NULL);
INSERT INTO "watchlist"("keyword","added_date","reason","seed","base_qc","base_depth","active","status","gate_note","gated_at") VALUES('수납함3','2026-09-22','후보','수납함',1000,2,1,'excluded','옛 판정 메모','2026-09-22');
INSERT INTO "supply_daily"("snapshot_date","keyword","market","supply_count","min_cost","median_cost","top_item_no","resale_min","ship_fee","ship_bearer") VALUES('2026-09-22','냄비1','supply',5,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "supply_daily"("snapshot_date","keyword","market","supply_count","min_cost","median_cost","top_item_no","resale_min","ship_fee","ship_bearer") VALUES('2026-09-23','냄비1','supply',42,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "supply_daily"("snapshot_date","keyword","market","supply_count","min_cost","median_cost","top_item_no","resale_min","ship_fee","ship_bearer") VALUES('2026-09-23','냄비2','dome',99,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "supply_daily"("snapshot_date","keyword","market","supply_count","min_cost","median_cost","top_item_no","resale_min","ship_fee","ship_bearer") VALUES('2026-09-22','밀폐용기3','supply',17,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "supply_daily"("snapshot_date","keyword","market","supply_count","min_cost","median_cost","top_item_no","resale_min","ship_fee","ship_bearer") VALUES('2026-09-23','캠핑의자1','supply',0,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "supply_daily"("snapshot_date","keyword","market","supply_count","min_cost","median_cost","top_item_no","resale_min","ship_fee","ship_bearer") VALUES('2026-09-23','옛키워드','supply',8,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "product_match"("id","matched_date","keyword","dome_no","dome_market","dome_name","dome_price","deli_fee","deli_who","market_source","market_name","market_price","similarity","verdict","verdict_note","breakeven","margin","margin_rate") VALUES(1,'2026-09-23','냄비4','d1','supply','냄비 A',5000,NULL,NULL,'naver',NULL,NULL,NULL,'matched',NULL,NULL,NULL,NULL);
INSERT INTO "product_match"("id","matched_date","keyword","dome_no","dome_market","dome_name","dome_price","deli_fee","deli_who","market_source","market_name","market_price","similarity","verdict","verdict_note","breakeven","margin","margin_rate") VALUES(2,'2026-09-23','냄비4','d2','supply','냄비 B',6000,NULL,NULL,'naver',NULL,NULL,NULL,'matched',NULL,NULL,NULL,NULL);
INSERT INTO "product_match"("id","matched_date","keyword","dome_no","dome_market","dome_name","dome_price","deli_fee","deli_who","market_source","market_name","market_price","similarity","verdict","verdict_note","breakeven","margin","margin_rate") VALUES(3,'2026-09-23','냄비4','d3','supply','냄비 C',7000,NULL,NULL,'naver',NULL,NULL,NULL,'rejected',NULL,NULL,NULL,NULL);
INSERT INTO "product_match"("id","matched_date","keyword","dome_no","dome_market","dome_name","dome_price","deli_fee","deli_who","market_source","market_name","market_price","similarity","verdict","verdict_note","breakeven","margin","margin_rate") VALUES(4,'2026-09-23','밀폐용기3','d4','dome','용기',3000,NULL,NULL,'coupang',NULL,NULL,NULL,'matched',NULL,NULL,NULL,NULL);
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(1,'2026-09-19T00:00:00.000Z','최','name-set',NULL,'첫 접속');
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(2,'2026-09-20T01:00:00.000Z','김대표','name-set',NULL,'첫 접속');
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(3,'2026-09-21T02:00:00.000Z','박알바','name-set',NULL,'첫 접속');
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(4,'2026-09-22T03:00:00.000Z','김대표','draft-approve','d1',NULL);
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(5,'2026-09-22T04:00:00.000Z','이름
나쁨','name-set',NULL,'첫 접속');
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(6,'2026-09-23T05:00:00.000Z','(이름 없음)','draft-reject','d2',NULL);
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(7,'2026-09-18T05:00:00.000Z','정','name-set',NULL,'첫 접속');
INSERT INTO "access_log"("id","at","name","action","target","detail") VALUES(8,'2026-09-17T05:00:00.000Z','한','name-set',NULL,'첫 접속');
INSERT INTO "screen_summary"("key","snapshot_date","computed_at","elapsed_ms","payload") VALUES('categoryReport','2026-09-23','2026-09-23T10:20:00.000Z',12,'{"snapshotDate":"2026-09-23","groups":[{"name":"주방용품","keywords":11,"totalQc":503462,"confirmed":1,"avgDepth":4.045454545454546,"matched":3,"strong":1,"room":3,"cat2":[{"name":"보관/밀폐용기","keywords":4,"totalQc":176961,"confirmed":1,"avgDepth":3.25,"matched":1,"strong":1,"room":1},{"name":"취사도구","keywords":7,"totalQc":326501,"confirmed":0,"avgDepth":4.5,"matched":2,"strong":0,"room":2}],"top":[{"keyword":"냄비1","total_qc":57627},{"keyword":"냄비3","total_qc":54881},{"keyword":"냄비4","total_qc":53508},{"keyword":"냄비5","total_qc":52135},{"keyword":"냄비6","total_qc":50762}]},{"name":"스포츠/레져","keywords":5,"totalQc":178311,"confirmed":0,"avgDepth":4.1,"matched":0,"strong":0,"room":2,"cat2":[{"name":"캠핑","keywords":5,"totalQc":178311,"confirmed":0,"avgDepth":4.1,"matched":0,"strong":0,"room":2}],"top":[{"keyword":"캠핑의자5","total_qc":70000},{"keyword":"캠핑의자1","total_qc":30167},{"keyword":"캠핑의자2","total_qc":28794},{"keyword":"캠핑의자4","total_qc":26048},{"keyword":"캠핑의자6","total_qc":23302}]},{"name":"가구/홈데코","keywords":5,"totalQc":102780,"confirmed":0,"avgDepth":2.7,"matched":0,"strong":0,"room":0,"cat2":[{"name":"인테리어용품","keywords":5,"totalQc":102780,"confirmed":0,"avgDepth":2.7,"matched":0,"strong":0,"room":0}],"top":[{"keyword":"수납함1","total_qc":39778},{"keyword":"인테리어소품1","total_qc":17810},{"keyword":"인테리어소품2","total_qc":16437},{"keyword":"인테리어소품3","total_qc":15064},{"keyword":"인테리어소품4","total_qc":13691}]},{"name":"생활용품","keywords":2,"totalQc":35620,"confirmed":0,"avgDepth":2.5,"matched":0,"strong":0,"room":0,"cat2":[{"name":"안전용품","keywords":1,"totalQc":27421,"confirmed":0,"avgDepth":3.5,"matched":0,"strong":0,"room":0},{"name":"(중분류 없음)","keywords":1,"totalQc":8199,"confirmed":0,"avgDepth":1.5,"matched":0,"strong":0,"room":0}],"top":[{"keyword":"캠핑의자3","total_qc":27421},{"keyword":"생활잡화1","total_qc":8199}]}],"inScope":23,"classified":38,"totalKeywords":38,"bySource":{"쿠팡 판정":21,"수집 계보":2},"matchReason":null}');
INSERT INTO "keyword_signal"("snapshot_date","keyword","signal","value","score","n","evidence","as_of") VALUES('2026-09-23','냄비1','salesVelocity',620,0.95,3,'최근 14일 같은 상품 3개 리뷰 +1,240건(주 +620)','2026-09-23'),('2026-09-23','냄비1','priceRoom',0.38,0.8,24,'판매 흔적 가격 중앙 18,900원 − 최소마진가 11,700원 = 여유 38%','2026-09-23'),('2026-09-23','냄비1','myResults',NULL,NULL,0,'판매 기록 없음',NULL);
INSERT INTO "keyword_lookup"("keyword","looked_up_at","looked_up_by","row_json","candidate_json") VALUES('냄비신상','2026-09-24T01:00:00.000Z','김대표','{"keyword":"냄비신상","top":null,"mid":null,"categorySource":null,"monthlyQc":12345,"bid3":640,"supplyCount":7,"coverage":0.75,"score":66,"grade":"B","lane":"통과","excludedKind":null,"reason":"근거 75% ≥ 기준 60%(screen) — 미확인: 유행","watch":null,"reasons":[{"signal":"searchMomentum","tone":"good","text":"월 검색 4주 새 +22%(스냅샷 4개)","asOf":"2026-09-23"},{"signal":"salesVelocity","tone":"unknown","text":"판매 흔적 재료 없음 — 같은 상품 리뷰를 아직 받지 않았습니다","asOf":null}]}','{}');
INSERT INTO "keyword_lookup"("keyword","looked_up_at","looked_up_by","row_json","candidate_json") VALUES('냄비2','2026-09-24T02:00:00.000Z','박알바','{"keyword":"냄비2","top":"주방용품","mid":"취사도구","categorySource":"수집 계보","monthlyQc":12345,"bid3":640,"supplyCount":7,"coverage":0.75,"score":91,"grade":"A","lane":"통과","excludedKind":null,"reason":"근거 75% ≥ 기준 60%(screen) — 미확인: 유행","watch":null}','{}');
INSERT INTO "keyword_lookup"("keyword","looked_up_at","looked_up_by","row_json","candidate_json") VALUES('냄비3','2026-09-22T02:00:00.000Z','박알바','{"keyword":"냄비3","top":"주방용품","mid":"취사도구","categorySource":"수집 계보","monthlyQc":12345,"bid3":640,"supplyCount":7,"coverage":0.75,"score":11,"grade":"B","lane":"통과","excludedKind":null,"reason":"근거 75% ≥ 기준 60%(screen) — 미확인: 유행","watch":null}','{}');
INSERT INTO "keyword_lookup"("keyword","looked_up_at","looked_up_by","row_json","candidate_json") VALUES('냄비위험','2026-09-24T03:00:00.000Z','김대표','{"keyword":"냄비위험","top":"주방용품","mid":"취사도구","categorySource":"수집 계보","monthlyQc":12345,"bid3":640,"supplyCount":7,"coverage":null,"score":null,"grade":null,"lane":"제외","excludedKind":"legal","reason":"전기용품: KC 인증 확인","watch":null}','{}');
COMMIT;
