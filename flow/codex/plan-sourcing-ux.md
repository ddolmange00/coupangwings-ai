# 소싱 UX·키워드 루프·진짜 마진 심사 Implementation Plan

> **For agentic workers:** 이 계획은 `/executing-plans`(이 데크)로 태스크 단위 실행한다. Steps use checkbox (`- [ ]`) syntax for tracking. 구현 주체는 lead — 기계적 반복 작업만 `coder` 위임(AGENTS §3), 서브에이전트는 탐색·검증만.
> 설계 근거는 `flow/codex/design-sourcing-ux.md`(승인 완료)를 참조한다. 결정 번호(D1~D15)는 그 문서를 가리킨다.

**Goal:** 소싱 탐색기의 발견→심사→확정 흐름을 한 줄로 잇고(주제 드릴다운·온디맨드 분석), 광고비 반영 마진과 경쟁 지표로 "왜 이 상품인지"를 말하게 한다.

**Architecture:** lib 계산·수집 계층(파이프라인 확장) → Route Handler 신설 4종 → 서버 컴포넌트 화면 재구성(topics 신설, 심사 화면 강화). 계산은 margin.ts SSOT 재사용, 새 차트 라이브러리 없음(인라인 SVG).

**Tech Stack:** Next.js 16.3 App Router(async params 필수), TypeScript, node:sqlite(DatabaseSync), Node test runner(`node --test --experimental-strip-types`).

## Global Constraints

- 현재 설치 앱의 운영 DB와 외부 API를 개발 probe에서 호출·변경하지 않는다.
- 실패를 0건·빈값으로 치환 금지 — review_count/product_total 미수집은 NULL, API 실패는 ok:false+reason.
- 유니버스 축소 금지 — refreshWatchlist 게이트 조건을 변경하지 않는다(status 확장만).
- margin.ts 산식을 UI에서 재계산하지 않는다 — calcAdvanced 등 lib 함수를 호출해 값만 받는다.
- 기존 dirty worktree의 무관한 변경을 되돌리거나 커밋하지 않는다.
- 검증 명령: `npm run check`(tsc) · `npm run test:sourcing`.

---

### Task 1: 파이프라인 status 확장 + 단건 수집 함수

**Files:**
- Modify: `lib/sourcingPipeline.ts` (:120-148 refreshWatchlist/supplyTargets, :536-545 matchTargets, :652 persistSignals)
- Test: `tests/sourcingPipeline.test.ts`

**Interfaces:**
- Produces:
  - `collectMatchForKeyword(db, keyword, snapshotDate, deps?, emit?): Promise<StageResult>`
  - `collectSupplyForKeyword(db, keyword, snapshotDate, deps?, emit?): Promise<StageResult>`
- Changes: supplyTargets/matchTargets WHERE에 `'starred'` 추가, persistSignals confirmed→('confirmed','starred'), refreshWatchlist ON CONFLICT active CASE에 'starred' 포함

- [ ] **Step 1: 실패 테스트** — in-memory DB에서 starred 행이 supplyTargets/matchTargets/persistSignals 타깃에 포함되고 excluded는 배제됨을 단언. collectMatchForKeyword는 1건 타깃으로 deps.searchSupply mock 호출.
- [ ] **Step 2: 실행해 실패 확인** — `npm run test:sourcing`
- [ ] **Step 3: 최소 구현**
```ts
export async function collectMatchForKeyword(
  db: DatabaseSync, keyword: string, snapshotDate: string,
  deps: SourcingPipelineDeps = defaultSourcingPipelineDeps, emit?: Emit,
): Promise<StageResult> {
  // collectMatchStage 본체를 targets 매개변수로 추출해 재사용 — 로직 복제 금지
  return runMatchStage(db, [{ keyword }], snapshotDate, deps, emit);
}
```
(matchStage 내부를 `runMatchStage(db, targets, …)`로 리팩터하고 collectMatchStage는 `runMatchStage(db, matchTargets(db,date),…)` 얇은 래퍼가 된다. supply도 동일.)
- [ ] **Step 4: 통과 확인** · **Step 5: commit** `feat(sourcing): starred status + per-keyword collection`

### Task 2: schema 마이그레이션 + 시장가 파서 확장

**Files:**
- Modify: `lib/sourcingSchema.ts` (addColumn market_item.review_count, market_price.product_total)
- Modify: `lib/marketSearch.ts` (ShopItem.reviewCount?, normalizeNaverProduct 파싱 :198+, ShopSearchData.total은 이미 존재 — brightdata/serpapi만 실값, danawa는 null 처리)
- Modify: market_item/market_price write 경로(sourcingPipeline persist 함수들)
- Test: `tests/marketSearch.test.ts`, `tests/sourcingPipeline.test.ts`

- [ ] **Step 1: 실패 테스트** — normalizeNaverProduct가 reviewCount 파싱(있음/없음→null), ensureSourcingSchema 후 새 컬럼 존재, write 시 NULL 보존
- [ ] **Step 2: 실패 확인** · **Step 3: 구현**
```ts
// ShopItem에 추가
reviewCount?: number | null;
// normalizeNaverProduct 내
const reviewCount = [value.reviewCount, value.reviewTotal, value.ratingReviewCount]
  .map((v) => typeof v === "number" && Number.isFinite(v) ? v : null)
  .find((v) => v != null) ?? null;
```
- [ ] **Step 4: 통과** · **Step 5: commit** `feat(market): review count + product total capture`

### Task 3: comp_score — signal_daily kind='competition'

**Files:**
- Modify: `lib/sourcingPipeline.ts` (persistSignals 뒤 computeCompetitionSignals 신설, runSourcingPipeline 마무리에 호출)
- Test: `tests/sourcingPipeline.test.ts`

- [ ] **Step 1: 실패 테스트** — market_item 고정 fixture로 comp_score 공식 검증(출처 다양성↑·priceCV↓·reviewMed↑), review 전부 NULL이면 25점 40:35 재분배, note 문자열에 출처/격차/리뷰 중앙 포함
- [ ] **Step 2~4: RED→GREEN** — 공식: `40×norm(sources)+35×(1-norm(priceCV))+25×log-norm(reviewMed)`, norm은 관측 min-max(단일 표본=중립 0.5)
- [ ] **Step 5: commit** `feat(signals): competition intensity score`

### Task 4: settings.llmClassifyLimit

**Files:**
- Modify: `lib/settings.ts` (Settings 인터페이스 선택 필드 + readSettings 정규화), `lib/sourcingCollector.ts:298-358`
- Test: `tests/settings` 없으면 sourcingSeeds.test.ts에 케이스 추가

- [ ] 1줄 결정: `llmClassifyLimit?: number` — 부재/무효값은 60. collector가 `readSettings().llmClassifyLimit ?? 60`. commit `feat(collector): configurable llm classify limit`

### Task 5: API 라우트 4종

**Files:**
- Create: `app/api/watch-add/route.ts`, `app/api/watch-status/route.ts`, `app/api/keyword-match-run/route.ts`, `app/api/keyword-preview/route.ts`
- Test: `tests/watch.test.ts` 확장(라우트 핸들러 로직은 lib 함수로 빼서 테스트)

**Interfaces:**
- watch-add POST {keyword} → naver.keywordTool 1회(실패시 ok:false+reason) → keyword_daily 적재(writeRows 재사용 불가—seedInfo 필요하므로 전용 insert) → watchlist upsert(excluded 가드) → collectSupplyForKeyword 백그라운드(void, await 금지) → `{ok,totalQc,depth,status}`
- watch-status POST {keyword,status∈{starred,excluded,candidate}} → UPDATE, gate_note 불변
- keyword-match-run POST {keyword} → collectMatchForKeyword(await, 30~90s) → StageResult 축약 반환
- keyword-preview GET ?q= → DB 조회 먼저(있으면 found:true+row) → 없으면 keywordTool(q)(모듈 스코프 Map TTL 5분 캐시) → KeywordRow 축약 or ok:false+reason
- legal gate: watch-add/preview 모두 `legalGate.judge({title:keyword,…})` BLOCK이면 status:"blocked" 응답(후보화 차단)

- [ ] Step 1: lib 헬퍼(addWatchCandidate(db, keyword, today, deps)) TDD — excluded 가드·gate 차단·적재 검증
- [ ] Step 2: 4개 route.ts는 요청 검증+lib 호출 얇은 셸 (기존 api/market-refresh/route.ts 스타일 준수)
- [ ] Step 3: `npm run check` + tests 통과 · commit `feat(api): watch candidate lifecycle endpoints`

### Task 6: Track A/B UI

**Files:**
- Modify: `app/sourcing/SourcingRow.tsx`(키워드명→Link, ★/⊘ 버튼), `app/sourcing/category/[cat]/KeywordRow.tsx`(동일), `app/sourcing/Pipeline.tsx`(★/⊘ + 근거요약 C7), `app/sourcing/trends/LiveTrendPanel.tsx`·`BuzzPanel.tsx`(＋후보 버튼), `app/sourcing/keywords/page.tsx`(B0 프리뷰 카드)
- Create: `app/sourcing/[keyword]/SupplyAutoQuick.tsx`(MarketRefresh 패턴), `app/sourcing/[keyword]/WatchToggle.tsx`, `app/sourcing/AddCandidateButton.tsx`, `app/sourcing/keywords/DirectPreviewCard.tsx`
- Modify: `app/sourcing/[keyword]/page.tsx`(SupplyAutoQuick 삽입, suppliedToday 판정, ProductMatchTable 위 대조 실행 버튼)

- [ ] SupplyAutoQuick: MarketRefresh.tsx:45-83 복제 패턴 — started ref로 이중마운트 가드, done→router.refresh()
- [ ] WatchToggle: 낙관적 업데이트 없이 POST→router.refresh()(서버가 SSOT)
- [ ] B0 카드: /api/keyword-preview fetch, found=false여도 reason 노출, "심사하러 가기" Link
- [ ] commit `feat(ui): one-line flow — links, auto quick supply, watch toggles, direct preview`

### Task 7: Track C UI — 진짜 마진

**Files:**
- Modify: `app/sourcing/[keyword]/page.tsx`(결론블록 calcAdvanced 추가+가격사다리+E1 운전자본), `app/sourcing/SupplyPanel.tsx`(withAd/minRoas/tier 표시), `app/sourcing/Pipeline.tsx`(근거요약+목표기여 E2)
- Create: `app/sourcing/[keyword]/PriceLadder.tsx`

- [ ] 서버 컴포넌트에서 calcAdvanced 호출해 props로 전달(클라 재계산 금지)
- [ ] PriceLadder: 손익분기/최저/중앙−10%/중앙/+10% 행별 무광고·광고포함 마진 — market_segment 세그먼트 재사용, 데이터 부족행은 "—" 표시(빈값 치환 금지)
- [ ] tier 배지는 기존 emerald/amber/rose 문법
- [ ] commit `feat(ui): ad-aware margins + price ladder + working capital`

### Task 8: Track D UI — 주제 탐색

**Files:**
- Modify: `lib/db.ts`(topicStats 집계 쿼리, keywordSeries 시계열 조회, portfolioSummary)
- Create: `lib/topicStats.ts`(TopicStat 인터페이스+집계 — db.ts가 커서 lib으로), `app/sourcing/topics/page.tsx`(1단), `app/sourcing/topics/[seed]/page.tsx`(2단), `app/sourcing/topics/Sparkline.tsx`, `app/sourcing/topics/PortfolioCard.tsx`
- Modify: `app/sourcing/SourcingTabs.tsx`(탭 추가)

- [ ] topicStats: 최신 스냅샷 watchlist×keyword_daily seed GROUP BY {candidates,totalQc,avgOpp,trendPct}, 후보≥3만
- [ ] Sparkline: 순수 SVG polyline, snapshot≥2부터 렌더(1개면 "—"), prefers-reduced-motion 무관(정적)
- [ ] 2단 breadcrumb + 키워드 테이블(노출 스파크라인·opp등급·경쟁도·깊이·gap·변화율·★/⊘)
- [ ] PortfolioCard: starred 주제 분포 + ≥60% 집중 경고(E3)
- [ ] commit `feat(topics): drilldown discovery — topics list, keyword expansion, sparklines, portfolio`

### Task 9: 전체 검증

- [ ] `npm run check` 0 에러
- [ ] `npm run test:sourcing` 전부 통과
- [ ] `npm run build` 성공
- [ ] 수동 스모크: dev 서버에서 topics→키워드→심사→별표 플로우 (외부 API 키 없어도 화면 동작하는지 — reason 노출 확인)

---

## Self-Review

- 설계 D1~D15·E1~E4 ↔ Task 1~8 매핑: A(A2→T6, A3→T1+T5, A4→범위 조정 — WorkerPanel ETA는 폴링 데이터만으로 가능, T6에 포함), B(B0→T5+T6, B1/B2→T1+T5+T6, B3→T4), C(C1/C2→T2, C3→T3, C4/C5→T7), D(→T8), E(→T7/T8). ✓
- placeholder 없음 — 각 태스크에 파일·인터페이스·검증 명령 명시. ✓
- 타입 일치: collectMatchForKeyword/collectSupplyForKeyword(T1 생산→T5 소비), TopicStat(T8). ✓
