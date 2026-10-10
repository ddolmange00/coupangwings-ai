import assert from "node:assert/strict";
import test from "node:test";
import type { DraftRegistration } from "../ui/src/lib/api/contract/registration.ts";
import { bottleneckOf, buildFunnel, conversion, parseBatchDetail, statusBucket, storedBlockers, topChips, type FunnelInput } from "../lib/funnel.ts";

/** 판매 퍼널 조립(lib/funnel.ts) — 모르는 값은 0 이 아니라 null + 사유, 비율은 같은 단위로 셀 수 있을 때만 */

const NOW = new Date("2026-10-11T03:00:00.000Z");

function reg(patch: Partial<DraftRegistration> = {}): DraftRegistration {
  return {
    category: { code: "62681", name: null, how: "predicted" },
    title: "t",
    generalProductName: null,
    spec: {},
    sellPrice: 7900,
    attributes: {},
    options: null,
    bundleUnits: [1],
    notice: null,
    certification: { type: "NOT_REQUIRED", exemptReason: "" },
    extraImages: null,
    updatedAt: "2026-10-10T18:00:00.000Z",
    ...patch,
  };
}

function input(patch: Partial<FunnelInput> = {}): FunnelInput {
  return {
    now: NOW,
    recommend: {
      ok: true,
      passed: 12,
      pending: 40,
      legalExcluded: 3,
      scopeExcluded: 0,
      unclassified: 6322,
      scoredAt: "2026-10-10T10:14:26.036Z",
      snapshotDate: "2026-10-10",
      poolKeywords: new Set(["a", "b", "c", "d"]),
    },
    economics: {
      ok: true,
      rows: [
        { keyword: "a", recommended: 1, below: 0, unpriced: 0 },
        { keyword: "b", recommended: 0, below: 0, unpriced: 2 },
        { keyword: "z", recommended: 0, below: 1, unpriced: 0 },
      ],
      computedAt: "2026-10-11T02:59:00.000Z",
      reason: null,
    },
    drafts: {
      ok: true,
      counts: { draft: 1, ai_reviewed: 9, approved: 3, listed: 1, dropped: 2 },
      oldestReviewAt: "2026-10-08T03:00:00.000Z",
      keywords: new Set(["a", "z", "q"]),
    },
    approved: {
      ok: true,
      rows: [
        { id: "d1", registration: reg(), scan: { findings: 0, error: false } },
        { id: "d2", registration: reg({ sellPrice: null }), scan: { findings: 2, error: false } },
        { id: "d3", registration: null, scan: null },
      ],
    },
    batch: { ok: true, log: { at: "2026-10-10T19:12:52.512Z", detail: "3건 · 바뀜 1 · 등록 가능 1 · 사람 확인만 1 · 문구 검사 포함" } },
    listings: { ok: true, ids: ["p1", "p2", "p3"], requested: new Map([["p1", true], ["p2", false]]) },
    coupang: null,
    orders: { ok: true, lines: [], lastOkAt: "2026-10-10T10:20:37.521Z", firstRunAt: "2026-10-01T10:00:00.000Z" },
    ...patch,
  };
}

const stageOf = (r: ReturnType<typeof buildFunnel>, id: string) => {
  const s = r.stages.find((x) => x.id === id);
  assert.ok(s, id);
  return s;
};

test("단계 6개 · 순서 고정 · 링크는 걸러진 일하는 곳", () => {
  const r = buildFunnel(input());
  assert.deepEqual(r.stages.map((s) => s.id), ["keywords", "candidates", "drafts", "ready", "listed", "sold"]);
  assert.equal(stageOf(r, "keywords").href, "/sourcing?verdict=통과");
  assert.equal(stageOf(r, "candidates").href, "/sourcing?cand=1");
  assert.equal(stageOf(r, "drafts").href, "/review?status=ai_reviewed");
  assert.equal(stageOf(r, "ready").href, "/review?status=approved");
});

test("추천 키워드 — 통과가 큰 숫자, 확인 대기는 나눔, 분류 대기는 참고 칩", () => {
  const s = stageOf(buildFunnel(input()), "keywords");
  assert.equal(s.count, 12);
  assert.deepEqual(s.parts.map((p) => [p.label, p.count]), [["통과", 12], ["확인 대기", 40]]);
  assert.equal(s.blockers[0]?.label, "상품성 분류 대기");
  assert.ok(!s.blockers.some((b) => b.label === "범위 밖"), "0건 칩은 싣지 않는다");
  assert.equal(s.conversion, null, "첫 단계는 비율 없음");
});

test("후보 키워드 — 비율은 오늘 풀과 겹친 것으로(풀 밖 키워드는 비율에 넣지 않고 덧말로)", () => {
  const s = stageOf(buildFunnel(input()), "candidates");
  assert.equal(s.count, 3);
  assert.equal(s.conversion?.from, 4);
  assert.equal(s.conversion?.to, 2);
  assert.match(s.note ?? "", /풀 밖.*1개/);
  assert.equal(s.blockers.find((b) => b.tone === "block")?.count, 1, "판단 보류만 = 남는 돈 모름");
});

test("초안 — 검수할 것 + 승인, 비율은 후보 키워드 중 초안 있는 키워드(같은 단위)", () => {
  const s = stageOf(buildFunnel(input()), "drafts");
  assert.equal(s.count, 13);
  assert.equal(s.conversion?.from, 3);
  assert.equal(s.conversion?.to, 2, "q 는 후보 행이 없어 빠진다");
  assert.match(s.blockers[0]?.label ?? "", /가장 오래 3일/);
  assert.match(s.note ?? "", /접은 초안 2건/);
});

test("등록 준비 — 게이트 판정은 마지막 자동 채우기 기록, 칩은 저장값의 막힘", () => {
  const s = stageOf(buildFunnel(input()), "ready");
  assert.equal(s.count, 1);
  assert.equal(s.asOf, "2026-10-10T19:12:52.512Z");
  assert.deepEqual(s.parts.map((p) => p.count), [1, 1, 1]);
  const labels = s.blockers.map((b) => `${b.label}:${b.count}:${b.tone}`);
  assert.ok(labels.includes("이미지 문구 확인:1:human"));
  assert.ok(!labels.some((l) => l.startsWith("판매가")), "판매가 null 은 권장가를 쓴다는 뜻 — 막힘이 아니다");
  assert.ok(labels.includes("등록 입력 없음:1:block"));
});

test("등록 준비 — 기록이 없으면 0 이 아니라 모름 + 사유, 칩은 그대로", () => {
  const s = stageOf(buildFunnel(input({ batch: { ok: true, log: null } })), "ready");
  assert.equal(s.count, null);
  assert.match(s.reason ?? "", /자동 채우기/);
  assert.ok(s.parts.every((p) => p.count === null));
  assert.ok(s.blockers.length > 0);
  const broken = stageOf(buildFunnel(input({ batch: { ok: true, log: { at: "x", detail: "다른 형식" } } })), "ready");
  assert.equal(broken.count, null);
  const failed = stageOf(buildFunnel(input({ batch: { ok: false, reason: "표 없음" } })), "ready");
  assert.equal(failed.reason, "표 없음");
});

test("등록 준비 — 판정 뒤 등록 입력을 고친 초안은 덧말로 알린다", () => {
  const rows = [{ id: "d1", registration: reg({ updatedAt: "2026-10-11T01:00:00.000Z" }), scan: { findings: 0, error: false } }];
  const s = stageOf(buildFunnel(input({ approved: { ok: true, rows } })), "ready");
  assert.match(s.note ?? "", /바뀐 초안 1건/);
  assert.match(s.note ?? "", /지금 1건/);
});

test("못 채운 칸 — 아직 빈 칸만 자료 필요로 센다", () => {
  const r = reg({ spec: { modelNo: "AB-1" } as DraftRegistration["spec"], autoLeft: [
    { field: "spec.modelNo", label: "모델명", reason: "" },
    { field: "spec.madeIn", label: "원산지", reason: "" },
  ] });
  const b = storedBlockers({ id: "x", registration: r, scan: { findings: 0, error: true } });
  assert.deepEqual(b.data, ["원산지 비어 있음"]);
  assert.deepEqual(b.human, ["이미지 문구 확인"]);
});

test("쿠팡 등록 — 캐시가 없으면 상태 모름(등록 때 요청 방식만), 있으면 상태별", () => {
  const none = stageOf(buildFunnel(input()), "listed");
  assert.equal(none.count, 3);
  assert.equal(none.asOf, NOW.toISOString(), "장부는 지금 읽은 것");
  assert.match(none.note ?? "", /상태 모름/);
  assert.deepEqual(none.parts.map((p) => p.count), [1, 1, 1]);
  assert.equal(none.conversion?.from, 4, "승인 3 + 등록 1");
  const cached = stageOf(
    buildFunnel(input({ coupang: { fetchedAt: "2026-10-11T02:00:00.000Z", truncated: false, status: new Map([["p1", "승인완료"], ["p2", "승인반려"]]) } })),
    "listed",
  );
  assert.deepEqual(cached.parts.map((p) => `${p.label}:${p.count}`), ["승인완료:1", "승인대기:0", "임시저장:0", "반려:1", "목록에 없음:1"]);
  assert.equal(cached.blockers[0]?.label, "반려");
  assert.equal(cached.asOf, "2026-10-11T02:00:00.000Z");
});

test("판매 — 적재 성공이 없으면 모름, 있으면 0 도 확인된 0", () => {
  const never = stageOf(buildFunnel(input({ orders: { ok: true, lines: [], lastOkAt: null, firstRunAt: null } })), "sold");
  assert.equal(never.count, null);
  const zero = stageOf(buildFunnel(input()), "sold");
  assert.equal(zero.count, 0);
  assert.equal(zero.conversion?.pct, 0);
  assert.match(zero.note ?? "", /2026-10-01부터/);
  const some = stageOf(
    buildFunnel(input({ orders: { ok: true, lastOkAt: "x", firstRunAt: null, lines: [
      { orderId: "o1", sellerProductId: "p1", qty: 2 },
      { orderId: "o1", sellerProductId: "p2", qty: 1 },
      { orderId: "o2", sellerProductId: "p1", qty: 1 },
    ] } })),
    "sold",
  );
  assert.equal(some.count, 2, "주문 수는 주문번호로");
  assert.deepEqual(some.parts.map((p) => p.count), [2, 4]);
  assert.equal(some.conversion?.to, 2);
});

test("한 단계 실패는 그 단계만 모름 — 나머지는 싣는다", () => {
  const r = buildFunnel(input({ economics: { ok: false, reason: "대조 표 없음" } }));
  const s = stageOf(r, "candidates");
  assert.equal(s.count, null);
  assert.equal(s.reason, "대조 표 없음");
  assert.equal(stageOf(r, "drafts").conversion, null, "후보를 모르면 초안 비율도 지어내지 않는다");
  assert.equal(stageOf(r, "keywords").count, 12);
});

test("조각 함수 — 기록 해석 · 비율 · 칩 · 상태어 · 막힌 곳", () => {
  assert.deepEqual(parseBatchDetail("12건 · 바뀜 5 · 등록 가능 1 · 사람 확인만 1 · 문구 검사 포함"), { total: 12, changed: 5, registerable: 1, humanOnly: 1 });
  assert.equal(parseBatchDetail("2건 · 바뀜 0 · 등록 가능 2 · 사람 확인만 1"), null, "합이 전체를 넘으면 버린다");
  assert.equal(conversion(0, 0, "x"), null);
  assert.equal(conversion(4, 1, "x")?.pct, 25);
  assert.deepEqual(topChips([{ label: "a", count: 0, tone: "info", href: null }, { label: "b", count: null, tone: "info", href: null }, { label: "c", count: 3, tone: "block", href: null }]).map((c) => c.label), ["c", "b"]);
  assert.equal(statusBucket("부분승인완료"), "ok");
  assert.equal(statusBucket("승인대기"), "pending");
  assert.equal(statusBucket("임시저장"), "temp");
  assert.equal(statusBucket("승인반려"), "rejected");
  assert.equal(statusBucket(null), "other");
  const r = buildFunnel(input());
  assert.equal(bottleneckOf(r.stages), "sold", "주문 0 이면 판매가 가장 낮다");
  assert.equal(r.bottleneck, "sold");
});
