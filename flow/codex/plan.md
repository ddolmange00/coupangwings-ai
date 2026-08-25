# Sourcing Pipeline Completion Implementation Plan

> **For agentic workers:** 이 계획은 `/executing-plans`(이 데크)로 태스크 단위 실행한다. Steps use checkbox (`- [ ]`) syntax for tracking. 구현 주체는 lead — 기계적 반복 작업만 `coder` 위임(AGENTS §3·PIPELINE 구현행), 서브에이전트는 탐색·검증·병렬 기계작업만.

**Goal:** 전체 카테고리 키워드 수집 뒤 후보 선별, 도매 공급 검증, 네이버 시장가, 상품 단위 매칭, 변화 신호가 SQLite와 소싱 화면까지 끊김 없이 이어지게 한다.

**Architecture:** `sourcingCollector`는 전체 실행 오케스트레이터로 유지하고, 영속 스키마는 `sourcingSchema`, T2~T5 단계는 `sourcingPipeline`, 상품명 매칭 계산은 `productMatch`로 분리한다. 외부 API 함수는 의존성으로 주입할 수 있게 해 테스트에서는 네트워크 없이 메모리 SQLite와 결정적 mock으로 전체 데이터 흐름을 검증한다.

**Tech Stack:** Next.js 16.3 Route Handlers, TypeScript, Node 24 `node:sqlite`, Node test runner, 네이버 검색광고·쇼핑 API, 도매꾹 API.

## Global Constraints

- 현재 설치 앱의 운영 DB와 외부 API를 개발 probe에서 호출하거나 변경하지 않는다.
- 전체 쿠팡 중·소분류 시드 유니버스는 사용자 추가 시드와 합치되 축소하지 않는다.
- 공급 실패를 공급 0건으로 치환하지 않고 `collect_error`와 단계 실행 사유에 남긴다.
- `matched`만 성공 마진으로 사용하고 `ambiguous`와 `no_match`도 저장한다.
- 기존 dirty worktree와 관련 없는 사용자 변경을 되돌리거나 커밋하지 않는다.

---

### Task 1: Downstream schema and migration

**Files:**
- Create: `lib/sourcingSchema.ts`
- Modify: `lib/sourcingCollector.ts`
- Test: `tests/sourcingPipeline.test.ts`

**Interfaces:**
- Produces: `ensureSourcingSchema(db: DatabaseSync): void`
- Creates: `watchlist`, `supply_daily`, `market_price`, `market_item`, `market_segment`, `product_match`, `signal_daily` and their indexes.

- [x] **Step 1: Write a failing in-memory schema test**

```ts
test("소싱 화면이 소비하는 모든 테이블을 만든다", () => {
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)));
  for (const name of ["watchlist", "supply_daily", "market_price", "market_item", "market_segment", "product_match", "signal_daily"])
    assert.equal(names.has(name), true, name);
});
```

- [x] **Step 2: Run the test and confirm the missing module failure**

Run: `node --test --experimental-strip-types tests/sourcingPipeline.test.ts`

Expected: FAIL because `lib/sourcingSchema.ts` does not exist.

- [x] **Step 3: Implement the idempotent schema function**

```ts
export function ensureSourcingSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS watchlist (...);
           CREATE TABLE IF NOT EXISTS supply_daily (...);
           CREATE TABLE IF NOT EXISTS market_price (...);
           CREATE TABLE IF NOT EXISTS market_item (...);
           CREATE TABLE IF NOT EXISTS market_segment (...);
           CREATE TABLE IF NOT EXISTS product_match (...);
           CREATE TABLE IF NOT EXISTS signal_daily (...);`);
}
```

Use the exact column names consumed by `lib/db.ts`; preserve existing rows with `CREATE TABLE IF NOT EXISTS` and additive `ALTER TABLE` migration only.

- [x] **Step 4: Call `ensureSourcingSchema(db)` from `ensureSourcingDb()` and rerun the test**

Run: `node --test --experimental-strip-types tests/sourcingPipeline.test.ts`

Expected: PASS and a second call remains idempotent.

### Task 2: Candidate and supply gate

**Files:**
- Create: `lib/sourcingPipeline.ts`
- Modify: `lib/sourcingCollector.ts`
- Test: `tests/sourcingPipeline.test.ts`

**Interfaces:**
- Produces: `refreshWatchlist(db, snapshotDate): number`
- Produces: `collectSupplyStage(db, snapshotDate, deps, emit): Promise<StageResult>`
- Consumes: `searchSupply(keyword, "supply", 20)` through `SourcingPipelineDeps`.

- [x] **Step 1: Add failing gate tests**

```ts
test("수요 게이트를 통과한 키워드만 candidate가 된다", () => {
  seedKeyword(db, { keyword: "무선청소기", qc: 10000, depth: 6, clicks: 1 });
  seedKeyword(db, { keyword: "비상업어", qc: 10000, depth: 0, clicks: 0 });
  assert.equal(refreshWatchlist(db, "2026-08-09"), 1);
});

test("공급 200건 이상은 confirmed, 미만은 rejected이며 실패는 candidate로 남는다", async () => {
  const deps = fakeDeps({ good: 250, bad: 12, error: "timeout" });
  const result = await collectSupplyStage(db, "2026-08-09", deps);
  assert.deepEqual(statuses(db), { good: "confirmed", bad: "rejected", error: "candidate" });
  assert.equal(result.failed, 1);
});
```

- [x] **Step 2: Implement deterministic candidate upsert**

`keyword_daily`의 최신 스냅샷에서 `total_qc >= 3000`, `pl_avg_depth BETWEEN 5 AND 10`, 광고 클릭 발생 조건을 적용한다. 충돌 시 최신 수요 기준값만 갱신하고 기존 `confirmed/rejected` 상태와 판정 사유는 보존한다.

- [x] **Step 3: Implement supply collection and strict failure handling**

For each `candidate|confirmed` target, store a `supply_daily` row from valid item prices, then set:

```ts
const status = totalCount >= 200 ? "confirmed" : "rejected";
const gateNote = status === "confirmed"
  ? `자동확정: 공급 ${totalCount.toLocaleString("ko-KR")}건 (${snapshotDate} supply 측정)`
  : `공급 ${totalCount.toLocaleString("ko-KR")}건 < 200 — 소싱 가능한 물건 부족 (${snapshotDate} supply 측정)`;
```

API failure or missing `numberOfItems` writes `collect_error` and does not demote the candidate.

- [x] **Step 4: Run gate tests**

Run: `node --test --experimental-strip-types tests/sourcingPipeline.test.ts`

Expected: all candidate/supply assertions pass.

### Task 3: Market quote, price segments, and product matching

**Files:**
- Create: `lib/productMatch.ts`
- Modify: `app/api/product-match/route.ts`
- Modify: `app/api/market-live/route.ts`
- Modify: `lib/sourcingPipeline.ts`
- Modify: `lib/db.ts`
- Modify: `app/sourcing/[keyword]/page.tsx`
- Test: `tests/sourcingPipeline.test.ts`

**Interfaces:**
- Produces: `productSimilarity(source, candidate): number`
- Produces: `evaluateProductMatch(input, items): ProductMatchEvaluation`
- Produces: `marketQuote(keyword, items): MarketQuoteResult`
- Produces: `segmentMarketItems(items): MarketSegmentInput[]`
- Consumes: `shopItems(query, display)` through dependency injection.

- [x] **Step 1: Add failing quote and match tests**

```ts
test("시장 가격 분포와 상품 단위 매칭을 영속한다", async () => {
  await collectMarketStage(db, date, deps);
  await collectMatchStage(db, date, deps);
  assert.equal(Number(db.prepare("SELECT COUNT(*) n FROM market_price").get().n), 1);
  assert.equal(db.prepare("SELECT verdict FROM product_match").get().verdict, "matched");
});
```

- [x] **Step 2: Move shared similarity logic to `lib/productMatch.ts`**

Use normalized token coverage and 2-gram Dice. Verdict cutoffs are `matched >= 0.58`, `ambiguous >= 0.38`, otherwise `no_match`; margin uses the existing `calcMargin` SSOT.

- [x] **Step 3: Persist Naver Shopping market data**

Store individual positive-price results in `market_item`, aggregate `median/p25/p75/low/high/sample_n` in `market_price` with source `naver_shopping`, and write deterministic price-gap segments to `market_segment`. A sample under three prices is a recorded failure, not a zero-price quote.

- [x] **Step 4: Persist product matches**

For confirmed keywords, evaluate up to six relevance-ordered supply items against Naver Shopping results. Store every verdict and reason in `product_match`; only `matched` rows get calculated margin.

- [x] **Step 5: Make all market consumers accept `naver_shopping`**

Update `confirmedSupply`, `marketBand`, and source labels to select the latest supported source instead of hard-coding `danawa` only.

- [x] **Step 6: Run quote and match tests**

Run: `node --test --experimental-strip-types tests/sourcingPipeline.test.ts`

Expected: distribution, segments, all verdicts, and margin assertions pass.

### Task 4: Signals, orchestration, and progress contract

**Files:**
- Modify: `lib/sourcingPipeline.ts`
- Modify: `lib/sourcingCollector.ts`
- Modify: `app/api/refresh/route.ts`
- Modify: `app/RefreshControls.tsx`
- Modify: `app/sourcing/Pipeline.tsx`
- Test: `tests/sourcingPipeline.test.ts`

**Interfaces:**
- Produces: `persistSignals(db, snapshotDate): number`
- Produces: `runSourcingPipeline(db, options): Promise<PipelineResult>`
- Expands: `CollectionProgress.phase` to `keywords|watchlist|supply|category|market|match|signals` with generic `unitsTotal/unitsDone/unitsFailed`.

- [x] **Step 1: Add failing orchestration tests**

Verify stage order, per-stage `collect_run` rows, failure isolation, `collect_error`, and completion after a market failure.

- [x] **Step 2: Implement signal persistence**

Persist current demand/supply gap and, when two snapshots exist, demand and supply change ratios with explicit percentage notes. Never invent a previous value when only one snapshot exists.

- [x] **Step 3: Connect the stages after keyword collection**

Run `refreshWatchlist → collectSupplyStage → classifyTopKeywords → collectMarketStage → collectMatchStage → persistSignals`. Each stage records its own `collect_run`; one enrichment failure is surfaced but does not erase completed upstream data.

- [x] **Step 4: Align API and UI progress fields**

Return `unitsTotal`, `unitsDone`, `unitsFailed`, `phase`, and `previousError`; keep legacy seed counters only for stored history compatibility. Update Korean phase labels and remove the stale “Python collector” wording.

- [x] **Step 5: Run orchestration tests**

Run: `node --test --experimental-strip-types tests/sourcingPipeline.test.ts`

Expected: all stages complete in order and partial failure evidence remains queryable.

### Task 5: Regression and packaging verification

**Files:**
- Modify: `package.json`
- Modify: `README.md`
- Verify: all changed sourcing files

**Interfaces:**
- `npm run test:sourcing` runs seed and pipeline suites.
- README describes full-category demand plus gated enrichment honestly.

- [x] **Step 1: Run focused tests**

Run: `npm run test:sourcing`

Expected: zero failed tests.

- [x] **Step 2: Run static and whitespace checks**

Run: `npm run check`

Run: `git diff --check`

Expected: both exit 0.

- [x] **Step 3: Run production build**

Run: `npm run build`

Expected: Next.js production build completes and `/api/refresh`, `/sourcing`, `/sourcing/[keyword]` are generated.

- [x] **Step 4: Run an isolated end-to-end DB probe**

Set `KAIBRA_DATA_DIR` and `KAIBRA_CONFIG_DIR` to a validated temporary directory, execute the pipeline with mock dependencies, and assert nonzero rows in every required table. Confirm the real app-data DB mtime and size are unchanged.

- [x] **Step 5: Build the Windows installer without installing it**

Run: `npm run dist:win`

Expected: `dist/Kaibra-AI-Setup-0.1.0.exe` has a new timestamp. Do not overwrite the running installed application or migrate its DB until the user explicitly authorizes installation.
