import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeywordReason, KeywordRow, TreeMarket } from "../src/lib/api/contract/keywords.ts";
import type { KeywordCandidate, KeywordEconomics } from "../src/lib/api/contract/skus.ts";
import type { DraftListRow } from "../src/lib/api/contract/drafts.ts";
import { keywordDecision, priceRatioAlert, rankWithin, reasonLine, type EconState } from "../src/lib/sourcing/decision.ts";
import { marketEntries, marketOf, partOn, partQuery, scopeTitle } from "../src/lib/sourcing/filters.ts";
import { DEFAULT_QUERY, apiParams, clearFilters, filtersActive, parseExplore, toSearchParams } from "../src/lib/sourcing/query.ts";
import { STATUS_TABS, filterDrafts, marginBand, runNote, sortDrafts, triageCounts, triageDraft, unitProfit } from "../src/lib/review/labels.ts";

/** S2 키워드 표 한 줄 결론·순위 · S7 검수 목록 볼 순서(대표님 2026-10-10 개편) */

function kw(keyword: string, lane: KeywordRow["lane"], score: number | null, reasons: KeywordReason[] = []): KeywordRow {
  return { keyword, top: "생활용품", mid: "수납/정리", categorySource: "쿠팡 판정", monthlyQc: 10000, bid3: 500, supplyCount: 20, coverage: 0.7, score, grade: "A", lane, excludedKind: lane === "제외" ? "legal" : null, reason: null, watch: null, reasons };
}

function cand(x: Partial<KeywordCandidate> & Pick<KeywordCandidate, "judgement">): KeywordCandidate {
  return { source: "draft", id: "d1", title: "상품", cost: 9000, sellPrice: 19900, marginUnit: 6000, marginRate: 0.3, basisLabel: "판매가 예측", reason: "사유", path: "/review/d1", draftStatus: "ai_reviewed", ...x };
}

const econ = (e: Partial<KeywordEconomics> & Pick<KeywordEconomics, "best">): EconState => ({
  kind: "ok",
  row: { keyword: "k", candidates: 1, recommended: 1, below: 0, unpriced: 0, items: [e.best], ...e },
  competition: null,
});
const none: EconState = { kind: "ok", row: null, competition: null };

test("결론 — 남는 후보가 있으면 팔 만함, 없으면 '아직 상품을 안 찾음'(0 이 아니라 안 찾음)", () => {
  const go = keywordDecision(kw("a", "통과", 90), econ({ best: cand({ judgement: "추천" }), recommended: 2 }));
  assert.equal(go.tone, "go");
  assert.equal(go.head, "팔 만함 · 남는 상품 2개");
  assert.doesNotMatch(go.next, /원/, "키워드 결론에 상품 하나의 돈을 싣지 않는다");
  const empty = keywordDecision(kw("a", "통과", 90), none);
  assert.equal(empty.tone, "wait");
  assert.match(empty.head, /아직 상품을 안 찾음/);
  assert.match(keywordDecision(kw("a", "확인 대기", 90), none).head, /판단 재료 부족/);
});

test("결론 — 미달·값 확인 전·제외·분류 대기·읽기 실패를 각자 말한다", () => {
  assert.equal(keywordDecision(kw("a", "통과", 90), econ({ best: cand({ judgement: "비추천" }), recommended: 0, below: 2, candidates: 2 })).head, "찾은 상품 2개 최소마진 미달");
  assert.equal(keywordDecision(kw("a", "통과", 90), econ({ best: cand({ judgement: "판단 보류", marginUnit: null }), recommended: 0, unpriced: 3, candidates: 3 })).head, "찾은 상품 3개 · 원가·판매가 확인 전");
  const stop = keywordDecision(kw("a", "제외", null), none);
  assert.equal(stop.tone, "stop");
  assert.equal(stop.head, "팔지 않음 — 법무 차단");
  assert.match(keywordDecision(kw("a", null, null), none).head, /분류 대기/);
  const failed = keywordDecision(kw("a", "통과", 90), { kind: "failed", reason: "표 없음" });
  assert.match(failed.head, /못 읽음/);
  assert.match(failed.next, /표 없음/);
});

test("🔴 판매가가 매입가의 5배 이상이면 '팔 만함'으로 세우지 않고 확인 필요", () => {
  const sus = cand({ judgement: "추천", cost: 6300, sellPrice: 121000, marginUnit: 100192 });
  assert.match(priceRatioAlert(sus) ?? "", /19배/);
  assert.equal(priceRatioAlert(cand({ judgement: "추천", cost: 10000, sellPrice: 49000 })), null, "4.9배는 그대로");
  assert.equal(priceRatioAlert(cand({ judgement: "추천", cost: null })), null, "원가 모르면 판단 안 함");
  const d = keywordDecision(kw("a", "통과", 90), econ({ best: sus }));
  assert.equal(d.tone, "check");
  assert.match(d.next, /같은 상품/);
  // 남는 상품 중 판매가가 정상인 것이 하나라도 있으면 팔 만함
  const ok = keywordDecision(kw("a", "통과", 90), econ({ best: sus, items: [sus, cand({ judgement: "추천", id: "d2" })], recommended: 2, candidates: 2 }));
  assert.equal(ok.tone, "go");
});

test("사유 한 줄 — 좋은 점 문장을 자르지 않고, 주의·미확인 수를 따로 센다", () => {
  const long = "판매 흔적 상품 11개 중앙 73,000원 − 최소마진가 15,939원(도매 목록 중앙 8,925원·위탁 10%) = 여유 +58% · 5개 묶음이면 여유 +66%";
  const r = reasonLine([
    { signal: "salesVelocity", tone: "good", text: long, asOf: null },
    { signal: "overheat", tone: "caution", text: "광고 과열", asOf: null },
    { signal: "myResults", tone: "unknown", text: "판매 기록 없음", asOf: null },
  ]);
  assert.equal(r?.text, long);
  assert.equal(r?.cautions, 1);
  assert.equal(r?.unknowns, 1);
  assert.equal(reasonLine([{ signal: "myResults", tone: "unknown", text: "x", asOf: null }])?.text, "판단 재료가 없습니다 — 미확인 1건");
  assert.equal(reasonLine([]), null);
});

test("목록 안 순위 — 모두 A 여도 점수로 갈리고, 같은 점수는 같은 순위, 점수 없는 행은 순위 없음", () => {
  const rows = [kw("a", "통과", 93), kw("b", "통과", 90), kw("c", "통과", 90), kw("d", "통과", 86), kw("e", "통과", null)];
  const r = rankWithin(rows, (x) => x.keyword, (x) => x.score);
  assert.deepEqual(["a", "b", "c", "d"].map((k) => r.get(k)?.rank), [1, 2, 2, 4]);
  assert.equal(r.get("a")?.tier, "상위 25%");
  assert.equal(r.get("d")?.tier, "하위 25%");
  assert.equal(r.get("e"), undefined);
  assert.equal(rankWithin(rows.slice(0, 3), (x) => x.keyword, (x) => x.score).get("a")?.tier, null, "3행 이하는 사분위 말을 붙이지 않는다");
});

test("후보 상품 있는 것만 — 주소에 남고 #10 요청에는 실리지 않는다", () => {
  const { query } = parseExplore(new URLSearchParams("cand=1"));
  assert.equal(query.cand, true);
  assert.equal(toSearchParams(query).toString(), "cand=1");
  assert.equal(apiParams(query), "scope=recommend");
  assert.equal(filtersActive(query), true);
  assert.equal(clearFilters(query).cand, false);
  assert.equal(DEFAULT_QUERY.cand, false);
});

test("좌측 시장 — 시장마다 한 줄 · 누르면 시장 범위(앵커 경로 아래만) · 칸은 기준 분류 · 통과 많은 순", () => {
  const node = (path: string, keywords: number, passed: number | null) => ({ label: path.split(" > ").at(-1)!, path, keywords, passed });
  const markets: TreeMarket[] = [
    { label: "수납/정리", note: "", enabled: true, anchors: ["생활용품 > 수납/정리"], keywords: 88, passed: 25, nodes: [node("생활용품 > 수납/정리 > 행거", 6, 1)] },
    { label: "주방용품", note: "", enabled: true, anchors: ["주방용품"], keywords: 648, passed: 156, nodes: [node("주방용품 > 수저/컵/식기", 100, 19), node("주방용품 > 취사도구", 84, 29)] },
    {
      label: "파티/이벤트", note: "", enabled: true, anchors: ["문구/오피스 > 문구/학용품 > 포장/파티용품", "가구/홈데코 > 원예/가드닝 > 이벤트꽃"], keywords: 28, passed: 6,
      nodes: [node("문구/오피스 > 문구/학용품 > 포장/파티용품", 28, 6), node("가구/홈데코 > 원예/가드닝 > 이벤트꽃", 0, 0)],
    },
    { label: "원예", note: "", enabled: true, anchors: ["가구/홈데코 > 원예/가드닝"], keywords: 315, passed: null, nodes: [] },
    { label: "꺼짐", note: "", enabled: false, anchors: [], keywords: 1, passed: 999, nodes: [] },
  ];
  const e = marketEntries(markets);
  assert.deepEqual(e.map((x) => x.label), ["주방용품", "수납/정리", "파티/이벤트", "원예"], "켜진 시장만, 한 번씩, 통과 많은 순(모름은 뒤)");
  assert.deepEqual(e[0]?.parts.map((p) => p.label), ["전체", "수저/컵/식기", "취사도구"]);
  assert.deepEqual(e[0]?.parts[0], { market: "주방용품", path: null, label: "전체", passed: 156, keywords: 648 });
  const party = e[2]!;
  assert.deepEqual(party.parts.map((p) => `${p.label}|${p.keywords}|${p.passed}`), ["전체|28|6", "포장/파티용품|28|6", "이벤트꽃|0|0"], "앵커가 여럿이면 앵커마다 · 0 개 칸도 그대로");
  assert.deepEqual(e[3]?.parts.map((p) => p.label), ["전체"], "칸이 없어도 시장 전체로는 간다");

  // 시장을 누르면 market 범위 — 시장 이름(m)이 주소와 #10 요청 둘 다에 실린다
  const whole = partQuery(DEFAULT_QUERY, party, party.parts[0]);
  assert.equal(whole.scope, "market");
  assert.equal(whole.market, "파티/이벤트");
  assert.equal(whole.sub, null);
  assert.equal(apiParams(whole), new URLSearchParams({ scope: "market", m: "파티/이벤트" }).toString());
  assert.equal(marketOf(e, whole)?.label, "파티/이벤트");
  assert.equal(partOn(party.parts[0], whole), true);
  assert.equal(partOn(party.parts[1]!, whole), false);
  assert.equal(scopeTitle(whole), "파티/이벤트");
  // 칸 — 그 경로를 sub 로
  const deco = partQuery(whole, party, party.parts[1]!);
  assert.equal(deco.sub, "문구/오피스 > 문구/학용품 > 포장/파티용품");
  assert.match(apiParams(deco), /(^|&)m=/);
  assert.match(apiParams(deco), /sub=%EB%AC%B8%EA%B5%AC%2F/);
  assert.equal(partOn(party.parts[1]!, deco), true);
  assert.equal(partOn(e[0]!.parts[0], deco), false, "다른 시장의 전체 칸이 아니다");
  assert.equal(scopeTitle(deco), "파티/이벤트 › 포장/파티용품");
  // 주소로 돌아도 같다(뒤로가기 복원)
  const back = parseExplore(toSearchParams(deco));
  assert.deepEqual(back.problems, []);
  assert.deepEqual(back.query, deco);
  // 시장이 아닌 범위는 시장 선택 없음 — S3 "같은 중위 보기"(cat)도
  assert.equal(marketOf(e, DEFAULT_QUERY), null);
  assert.equal(marketOf(e, { ...DEFAULT_QUERY, scope: "cat", top: "주방용품", mid: "취사도구" }), null);
});

// ── S7 ──

function draft(id: string, x: Partial<DraftListRow> = {}): DraftListRow {
  return {
    id, keyword: "수저통", title: id, supplySource: "도매매", supplyNo: id, supplyCost: 6000, price: { low: 13000, mid: 14000, high: 15000, floor: 8000 },
    marginRate: 0.3, priceBasis: "band", status: "ai_reviewed", heroImage: null, blockers: 0, warnings: 0, handled: null, createdAt: "2026-10-09T00:00:00Z", updatedAt: "2026-10-09T00:00:00Z", ...x,
  };
}

test("1개당 남는 돈 = 권장 판매가 × 마진율(초안 판정이 price.mid 로 계산한 값)", () => {
  assert.equal(unitProfit(draft("a")), 4200);
  assert.equal(unitProfit(draft("a", { marginRate: null })), null);
});

test("판정 보류여도 이 판매가 기준 마진은 보이고 '확인할 것'으로 — 근거 없는 floor 가격은 여전히 계산 불가", () => {
  const held = draft("held", { marginRate: null, marginRateAtPrice: 0.25, priceBasis: "confirmed" });
  assert.equal(unitProfit(held), 3500);
  const t = triageDraft(held);
  assert.equal(t.issue, "check");
  assert.match(t.notes.join(), /팔린 증거 없음/);
  assert.equal(triageDraft(draft("floor", { marginRate: null, marginRateAtPrice: null, priceBasis: "floor" })).issue, "blocked");
  assert.equal(marginBand(0.25), "mid");
  assert.equal(triageCounts([held]).mid, 1, "구간 칩도 이 가격 기준 마진으로 센다");
});

test("볼 순서 — 걸린 것 없음 → 확인할 것 있음 → 막힘, 같은 묶음은 남는 돈 큰 순", () => {
  const rows = [
    draft("blocked-rich", { blockers: 1, price: { low: 0, mid: 90000, high: 0, floor: 0 }, supplyCost: 40000 }),
    draft("ready-small", { price: { low: 0, mid: 10000, high: 0, floor: 0 }, supplyCost: 5000 }),
    draft("ready-big", { price: { low: 0, mid: 30000, high: 0, floor: 0 }, supplyCost: 15000 }),
    draft("warn", { warnings: 2 }),
    draft("suspicious", { supplyCost: 2000, price: { low: 0, mid: 50000, high: 0, floor: 0 } }),
    draft("nomargin", { marginRate: null }),
  ];
  assert.deepEqual(sortDrafts(rows, "triage").map((r) => r.id), ["ready-big", "ready-small", "suspicious", "warn", "blocked-rich", "nomargin"]);
  assert.equal(triageDraft(rows[4]!).issue, "check", "판매가가 매입가의 25배 — 확인할 것");
  assert.match(triageDraft(rows[4]!).notes.join(), /25배/);
  assert.equal(sortDrafts(rows, "profit")[0]?.id, "blocked-rich", "남는 돈 순은 막힘도 섞는다");
  const c = triageCounts(rows);
  assert.deepEqual([c.ready, c.check, c.blocked], [2, 2, 2]);
});

test("거르기 — 상태·마진 구간·키워드", () => {
  const rows = [draft("a", { marginRate: 0.35 }), draft("b", { marginRate: 0.2, keyword: "도마" }), draft("c", { marginRate: null })];
  assert.equal(marginBand(0.35), "high");
  assert.equal(marginBand(0.15), "mid");
  assert.equal(marginBand(null), "low");
  assert.deepEqual(filterDrafts(rows, { issue: null, band: "mid", keyword: null }).map((r) => r.id), ["b"]);
  assert.deepEqual(filterDrafts(rows, { issue: "blocked", band: null, keyword: null }).map((r) => r.id), ["c"]);
  assert.deepEqual(filterDrafts(rows, { issue: null, band: null, keyword: "도마" }).map((r) => r.id), ["b"]);
});

test("자동 실행 기록 — 한 줄 요약과 고른 이유 목록으로 나눈다(못 나누면 전부 요약)", () => {
  const note = "키워드-퍼스트 12개 · 초안 22건 · 38분 · 고른 이유 — 고양이사료: ✓ 판매 흔적 | 2단선반: ✓ 리뷰 주 +42건";
  const r = runNote(note);
  assert.equal(r.head, "키워드-퍼스트 12개 · 초안 22건 · 38분");
  assert.deepEqual(r.picks, ["고양이사료: ✓ 판매 흔적", "2단선반: ✓ 리뷰 주 +42건"]);
  assert.deepEqual(runNote("중단 — 네이버 429"), { head: "중단 — 네이버 429", picks: [] });
});

test("탭 이름 — 할 일로 부르고 내부 말(사람이 볼 차례·검수 전·접음)을 쓰지 않는다", () => {
  const labels = STATUS_TABS.map((t) => t.label);
  assert.deepEqual(labels, ["검수할 것", "검사 통과", "승인 대기 보류", "승인함", "쿠팡 등록됨", "AI 확인 전", "보류·접음", "휴지통"]);
  assert.ok(!labels.includes("사람이 볼 차례"));
});
