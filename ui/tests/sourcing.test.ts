import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeywordRow, KeywordsRes, TreeMarket } from "../src/lib/api/contract/keywords.ts";
import type { JobState } from "../src/lib/api/contract/status.ts";
import { countLine, enabledMarkets, numChipLabel, ratioText, recommendLine, scopeTitle, toggleNum, toggleVerdict } from "../src/lib/sourcing/filters.ts";
import { excludedParts, linePoints, periodLabel, trendView, vsMinText } from "../src/lib/sourcing/format.ts";
import { keywordJobs, runningKinds, settleJobs } from "../src/lib/sourcing/jobs.ts";
import { DEFAULT_QUERY, apiParams, clearFilters, filtersActive, groupRows, parseExplore, toSearchParams, withScope } from "../src/lib/sourcing/query.ts";

function row(keyword: string, lane: KeywordRow["lane"]): KeywordRow {
  return { keyword, top: "생활용품", mid: "침구", categorySource: "쿠팡 판정", monthlyQc: 1000, bid3: 300, supplyCount: 10, coverage: 0.8, score: 70, grade: "B", lane, excludedKind: lane === "제외" ? "legal" : null, reason: null, watch: null };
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
  assert.equal(numChipLabel("minQc", null), "월 검색 ≥ 10,000");
  assert.equal(numChipLabel("minCoverage", 45), "근거 ≥ 45%");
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
