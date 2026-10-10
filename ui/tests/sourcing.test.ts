import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeywordReason, KeywordRow, KeywordsRes, TreeMarket } from "../src/lib/api/contract/keywords.ts";
import type { JobState } from "../src/lib/api/contract/status.ts";
import { countLine, enabledMarkets, foldAfter, numChipLabel, ratioText, recommendLine, scopeTitle, toggleNum, toggleVerdict, topExpanded, topToggle } from "../src/lib/sourcing/filters.ts";
import { NO_REASONS, costWarning, excludedParts, linePoints, periodLabel, reasonAsOf, reasonSummary, saleJudgeView, searchCategoryView, skuSpaPath, trendView, vsMinText } from "../src/lib/sourcing/format.ts";
import type { SearchCategory } from "../src/lib/api/contract/keywordDetail.ts";
import { keywordJobs, runningKinds, settleJobs } from "../src/lib/sourcing/jobs.ts";
import { DEFAULT_QUERY, apiParams, clearFilters, filtersActive, groupRows, parseExplore, toSearchParams, withScope } from "../src/lib/sourcing/query.ts";

function row(keyword: string, lane: KeywordRow["lane"]): KeywordRow {
  return { keyword, top: "생활용품", mid: "침구", categorySource: "쿠팡 판정", monthlyQc: 1000, bid3: 300, supplyCount: 10, coverage: 0.8, score: 70, grade: "B", lane, excludedKind: lane === "제외" ? "legal" : null, reason: null, watch: null, reasons: [] };
}

test("주소 → 상태 → 주소가 같은 문자열로 돈다(뒤로가기 복원)", () => {
  const sp = new URLSearchParams("scope=cat&top=생활용품&mid=침구&verdict=통과&minQc=10000&minCoverage=60");
  const { query, problems } = parseExplore(sp);
  assert.deepEqual(problems, []);
  assert.equal(toSearchParams(query).toString(), sp.toString());
  // #10 에는 근거를 0~1 로
  assert.match(apiParams(query), /minCoverage=0\.6/);
  assert.match(apiParams(DEFAULT_QUERY), /^scope=recommend$/);
});

test("읽지 못한 주소 값은 버리지 않고 문장으로 알린다", () => {
  const { query, problems } = parseExplore(new URLSearchParams("scope=cat&verdict=좋음&minQc=abc"));
  assert.equal(query.scope, "recommend");
  assert.equal(query.verdict, null);
  assert.equal(query.minQc, null);
  assert.equal(problems.length, 3);
});

test("범위를 바꾸면 범위에 딸린 것만 비우고 공통 필터는 남긴다", () => {
  const q = { ...DEFAULT_QUERY, verdict: "통과" as const, minQc: 5000, limit: 30 };
  const next = withScope(q, "cat", { top: "가구/인테리어" });
  assert.equal(next.top, "가구/인테리어");
  assert.equal(next.limit, null);
  assert.equal(next.minQc, 5000);
  assert.equal(filtersActive(next), true);
  assert.equal(filtersActive(clearFilters(next)), false);
});

test("필터 칩 — 숫자는 기본 문턱으로 켜고 끄며, 판정은 하나만", () => {
  const on = toggleNum(DEFAULT_QUERY, "minQc");
  assert.equal(on.minQc, 10000);
  assert.equal(toggleNum(on, "minQc").minQc, null);
  assert.equal(numChipLabel("minQc", null), "월 검색 10,000회 이상");
  assert.equal(numChipLabel("minSupply", null), "도매 매물 10개 이상");
  assert.equal(numChipLabel("minCoverage", 45), "판단 재료 45% 이상");
  const pass = toggleVerdict(DEFAULT_QUERY, "통과");
  assert.equal(toggleVerdict(pass, "확인 대기").verdict, "확인 대기");
  assert.equal(toggleVerdict(pass, "통과").verdict, null);
  assert.equal(scopeTitle({ ...DEFAULT_QUERY, scope: "cat", top: "생활용품", mid: "침구" }), "생활용품 › 침구");
  assert.equal(scopeTitle({ ...DEFAULT_QUERY, scope: "search", q: "도마" }), "검색 ‘도마’");
});

test("표 묶음과 분모 한 줄 — 서버 순서를 지키고 잘림을 알린다", () => {
  const rows = [row("a", "통과"), row("b", "확인 대기"), row("c", null), row("d", "제외"), row("e", "통과")];
  const g = groupRows(rows);
  assert.deepEqual(g.pass.map((r) => r.keyword), ["a", "e"]);
  assert.equal(g.unclassified.length, 1);
  const res = { ok: true, asOf: "", rows, total: 900, truncated: true, recommend: null } as unknown as Extract<KeywordsRes, { ok: true }>;
  assert.equal(countLine(res), "통과 2 · 확인 대기 1 · 분류 대기 1 · 제외 1 · 900행 중 5행만");
  assert.equal(recommendLine(res), null);
});

test("제외 요약 — 0 은 빼고, 세지 않은 종류는 모름으로 따로", () => {
  const p = excludedParts({ total: 5, legal: 3, scope: 2, nonProduct: 0, hardGate: null, noSupply: null, outOfRange: null, rejected: null, unclassified: 1 });
  assert.deepEqual(p.parts.map((x) => `${x.label} ${x.n}`), ["법무 차단 3", "범위 밖 2"]);
  assert.deepEqual(p.unknown, ["하드 게이트", "매물 0건", "풀 창 밖", "게이트 제외"]);
});

test("범위 목록 — 켜진 시장만, 모르는 수는 —", () => {
  const m = (label: string, enabled: boolean) => ({ label, enabled }) as TreeMarket;
  const { on, off } = enabledMarkets([m("a", true), m("b", false), m("c", true)]);
  assert.deepEqual(on.map((x) => x.label), ["a", "c"]);
  assert.equal(off, 1);
  assert.equal(ratioText(null, 40), "—/40");
  assert.equal(ratioText(3, 1200), "3/1,200");
});

test("추이 — 추정치가 모두 있을 때만 추정치, 섞지 않는다", () => {
  const full = [{ period: "2025-10-01", ratio: 50, estimatedQc: 1000 }, { period: "2025-11-01", ratio: 60, estimatedQc: 1200 }];
  assert.equal(trendView(full).unit, "estimated");
  assert.equal(trendView([...full, { period: "2025-12-01", ratio: 70, estimatedQc: null }]).unit, "ratio");
  const pts = linePoints([1, 1, 1], 100, 40, 0, 0, 5);
  assert.ok(pts.every((p) => p.y === 20));
  assert.equal(periodLabel("2025-10-01"), "25년 10월");
  assert.equal(periodLabel("2026-09-24", true), "9월 24일");
  assert.equal(periodLabel("모름"), "모름");
});

test("최소마진 대비 — 미달은 글자로도 알린다", () => {
  assert.deepEqual(vsMinText(-0.089), { text: "미달 −8.9%p", below: true });
  assert.deepEqual(vsMinText(0.1), { text: "+10.0%p", below: false });
  assert.equal(vsMinText(null), null);
});

test("긴 작업 — 이 키워드 것만 고르고, 끝나거나 사라지면 정리", () => {
  const j = (patch: Partial<JobState>): JobState => ({ kind: "lookup", jobId: "j1", target: "요가매트", label: "상품 조회", running: true, phase: null, done: null, total: null, failed: null, current: null, startedAt: null, finishedAt: null, lastError: null, ...patch });
  const status = { ok: true as const, asOf: "", jobs: [j({}), j({ jobId: "j2", target: "도마" }), j({ kind: "collect", jobId: null, target: null })] };
  const jobs = keywordJobs(status, "요가매트");
  assert.equal(jobs.length, 1);
  assert.deepEqual(runningKinds(jobs), { lookup: true, match: false });
  // 아직 못 본 작업은 기다린다
  assert.deepEqual(settleJobs([], [{ id: "x", seen: false }]).waiting, [{ id: "x", seen: false }]);
  // 본 적 있는데 사라졌으면 끝
  assert.deepEqual(settleJobs([], [{ id: "x", seen: true }]).finished, [{ id: "x", job: null }]);
  const done = settleJobs([j({ running: false, lastError: "시간 초과" })], [{ id: "j1", seen: true }]);
  assert.equal(done.finished[0]?.job?.lastError, "시간 초과");
});

test("범위 목록 상위 — 펼쳐진 상위를 다시 누르면 접히고, 접힌 지금 상위를 누르면 이동 없이 편다", () => {
  const atTop = withScope(DEFAULT_QUERY, "cat", { top: "생활용품" });
  assert.equal(topExpanded(atTop, "생활용품", null), true);
  // 펼쳐진 지금 상위 → 접기(이동 없음)
  const folded = topToggle(atTop, "생활용품", null);
  assert.deepEqual(folded, { go: null, fold: { top: "생활용품", armed: true } });
  assert.equal(topExpanded(atTop, "생활용품", folded.fold), false);
  // 접힌 지금 상위 → 이동 없이 다시 펴기
  assert.deepEqual(topToggle(atTop, "생활용품", { top: "생활용품", armed: true }), { go: null, fold: null });
  // 중위를 보던 중 상위를 누르면 접으면서 상위로 올라간다(숨긴 중위가 선택된 채 남지 않게)
  const atMid = withScope(DEFAULT_QUERY, "cat", { top: "생활용품", mid: "침구" });
  const up = topToggle(atMid, "생활용품", null);
  assert.deepEqual(up.fold, { top: "생활용품", armed: false });
  assert.equal(up.go?.top, "생활용품");
  assert.equal(up.go?.mid, null);
  // 이동 중(주소가 아직 중위) 접힘은 유지, 상위 주소에 닿으면 armed
  assert.equal(foldAfter(atMid, up.fold), up.fold);
  const landed = foldAfter(atTop, up.fold);
  assert.deepEqual(landed, { top: "생활용품", armed: true });
  assert.equal(topExpanded(atTop, "생활용품", landed), false);
  // 뒤로가기로 top=X&mid=Y 에 돌아오면 접힘을 풀고 편다(선택된 중위가 숨지 않게)
  assert.equal(topExpanded(atMid, "생활용품", landed), true);
  assert.equal(foldAfter(atMid, landed), null);
  // 다른 상위 → 그 상위로 가서 편다
  const other = topToggle(atTop, "가구/인테리어", { top: "생활용품", armed: true });
  assert.equal(other.fold, null);
  assert.equal(other.go?.top, "가구/인테리어");
  assert.equal(foldAfter(withScope(DEFAULT_QUERY, "cat", { top: "가구/인테리어" }), landed), null);
  assert.equal(topExpanded(DEFAULT_QUERY, "생활용품", null), false, "추천 범위에서는 어느 상위도 펼치지 않는다");
});

test("검색 팝업 카테고리 — 확정은 쿠팡 경로, 실패는 사유를 그대로(빈칸 금지)", () => {
  const base: SearchCategory = { status: "ok", categoryId: "63927", path: "패션의류잡화 > 여성패션 > 여성의류 > 원피스", top: "패션의류잡화", mid: "여성패션", reason: null, predictedAt: "2026-09-24T01:00:00.000Z", retryAfter: null, cached: false };
  assert.deepEqual(searchCategoryView(base), { ok: true, text: "패션의류잡화 › 여성패션 › 여성의류 › 원피스", note: "쿠팡 판정 · 방금 추천" });
  assert.match(searchCategoryView({ ...base, cached: true }).note, /저장분\(2026-09-24\)/);
  const failed = searchCategoryView({ ...base, status: "failed", path: null, top: null, mid: null, reason: "HTTP 500 — 일시 장애" });
  assert.equal(failed.ok, false);
  assert.equal(failed.text, "쿠팡 카테고리 추천 실패 — HTTP 500 — 일시 장애");
  assert.equal(failed.note, "다음 검색·수집 때 다시 묻습니다");
  const definite = searchCategoryView({ ...base, status: "failed", path: "주방용품", top: null, mid: null, reason: "예측 카테고리가 1단계(주방용품)뿐이라 상위·중위를 정할 수 없음", retryAfter: "2026-10-24T01:00:00.000Z", cached: true });
  assert.match(definite.text, /1단계\(주방용품\)뿐/);
  assert.match(definite.note, /2026-10-24 이후 다시 묻습니다\(저장분\)/);
  // ok 로 적혔는데 경로가 비면 숨기지 않고 실패로 알린다
  assert.equal(searchCategoryView({ ...base, path: null }).ok, false);
});

test("사유 카드 요약 — 좋은 점 첫 줄 + 주의 수, 좋은 점이 없으면 주의·미확인, 빈 배열은 기록 없음(빈칸 아님)", () => {
  const good = (text: string): KeywordReason => ({ signal: "salesVelocity", tone: "good", text, asOf: "2026-09-25" });
  const caution = (text: string): KeywordReason => ({ signal: "overheat", tone: "caution", text, asOf: "2026-09-04" });
  const unknown: KeywordReason = { signal: "myResults", tone: "unknown", text: "내 판매 기록 없음", asOf: null };
  assert.equal(reasonSummary([]), null, "빈 배열은 요약 없음 — 칸은 — + NO_REASONS 툴팁");
  assert.match(NO_REASONS, /^사유 기록 없음/);
  const full = reasonSummary([good("리뷰 +1,240건"), good("가격 여유 38%"), caution("광고 과열"), caution("매물 감소"), unknown]);
  assert.equal(full?.text, "✓ 리뷰 +1,240건 · 주의 2");
  assert.equal(full?.title, "✓ 리뷰 +1,240건 (9/25 기준)\n✓ 가격 여유 38% (9/25 기준)\n! 광고 과열 (9/4 기준)\n! 매물 감소 (9/4 기준)\n? 내 판매 기록 없음");
  assert.equal(reasonSummary([caution("광고 과열")])?.text, "! 광고 과열", "유일한 주의 줄이면 수를 다시 붙이지 않는다");
  assert.equal(reasonSummary([caution("광고 과열"), caution("매물 감소")])?.text, "! 광고 과열 · 주의 2");
  assert.equal(reasonSummary([unknown, unknown])?.text, "? 미확인 2건");
  assert.equal(reasonAsOf("2026-09-05"), "9/5 기준");
  assert.equal(reasonAsOf(null), null, "재료가 없는 신호는 날짜를 붙이지 않는다");
  assert.equal(reasonAsOf("어제"), "어제 기준", "날짜 모양이 아니면 받은 글자 그대로");
});

test("SKU 후보 행 → 해외도 새 SKU 상세(키워드 문맥 포함)", () => {
  assert.equal(skuSpaPath({ origin: "1688", no: "A 1" }, "원피스"), "/sourcing/sku/1688/A%201?keyword=%EC%9B%90%ED%94%BC%EC%8A%A4");
  assert.equal(skuSpaPath({ origin: "dome", no: "123" }, null), "/sourcing/sku/dome/123");
});

test("판매 판정 표시 — 법무 차단이 판매 판정보다 앞서고, 원가 미확인은 숨기지 않는다", () => {
  const rec = { judgement: "추천" as const, reason: "동일상품가 11,500원 ≥ 최소마진가 7,440원(최소마진 10%)" };
  assert.deepEqual(saleJudgeView(rec), { badge: "추천", text: rec.reason, tone: "ok", repriced: false });
  assert.equal(saleJudgeView({ judgement: "비추천", reason: "r" }).tone, "bad");
  assert.equal(saleJudgeView({ judgement: "판단 보류", reason: "r" }).tone, "warn");
  // 법무 차단 + 추천 → 배지를 내리고 참고 줄로만(탈락 배지 옆에 추천이 나란히 서지 않게)
  const blocked = saleJudgeView(rec, true);
  assert.equal(blocked.badge, null);
  assert.equal(blocked.tone, "muted");
  assert.match(blocked.text, /^법무 차단이 먼저입니다 — 판매 판정\(참고\) 추천: 동일상품가/);
  assert.equal(costWarning(true), null);
  assert.equal(costWarning(false), "원가 확인 안 됨 — 마진 계산 불가");
});

test("등록 판매가 재판정 — 서버 판정은 초안 권장가 기준, 입력가가 문턱 아래면 입력가로 비추천", () => {
  const judge = { judgement: "추천" as const, reason: "동일상품가 12,000원 ≥ 최소마진가 9,000원", minMarginPrice: 9000, resaleMinimum: 10000 };
  // 문턱 위면 서버 판정 그대로(입력가를 올려도 시장 근거는 그대로다)
  assert.deepEqual(saleJudgeView(judge, false, 12000), { badge: "추천", text: judge.reason, tone: "ok", repriced: false });
  // 최소 재판매가 미만 — 서버가 거절하므로 마진보다 먼저
  const resale = saleJudgeView(judge, false, 8500);
  assert.equal(resale.badge, "비추천");
  assert.equal(resale.repriced, true);
  assert.match(resale.text, /^입력 판매가 8,500원 < 공급사 최소 재판매가 10,000원 — .*400/);
  // 최소마진가 미만(재판매가 미설정)
  const low = saleJudgeView({ ...judge, resaleMinimum: null }, false, 8500);
  assert.deepEqual(low, { badge: "비추천", text: "입력 판매가 8,500원 < 최소마진가 9,000원 — 최소마진 미달", tone: "bad", repriced: true });
  // 원가 미확인(문턱 없음)이면 서버 판정(판단 보류) 그대로
  assert.equal(saleJudgeView({ judgement: "판단 보류", reason: "원가 미확인", minMarginPrice: null, resaleMinimum: null }, false, 100).badge, "판단 보류");
  // 법무 차단이 여전히 먼저
  assert.equal(saleJudgeView(judge, true, 8500).tone, "muted");
});
