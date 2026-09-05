import assert from "node:assert/strict";
import test from "node:test";

import { reviewCopy, reviewDraft, reviewNote, type ReviewDeps } from "../lib/draftReview.ts";
import type { DraftEvidence, ProductDraft } from "../lib/productDraft.ts";

const AT = () => new Date("2026-09-03T09:00:00.000Z");

function draft(over: Partial<ProductDraft> = {}): ProductDraft {
  const evidence: DraftEvidence = {
    matched: null,
    band: { low: 8_000, median: 10_000, high: 13_000, sampleN: 5, soldSamples: 3, samples: [] },
    competition: null,
    alternatives: [],
    quality: null,
    marketQuality: null,
    collectedAt: "2026-09-01T00:00:00.000Z",
    ...(over.evidence ?? {}),
  };
  return {
    id: "supply:1",
    keyword: "칼꽂이",
    title: "스테인리스 칼블럭 칼꽂이",
    supplySource: "도매매",
    supplyNo: "1",
    supplyUrl: "https://domeggook.com/1",
    supplyCost: 5_000,
    priceBasis: "band",
    price: { low: 9_500, mid: 10_000, high: 10_500, floor: 7_000 },
    marginRate: 0.3,
    sections: null,
    status: "draft",
    reviewNotes: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    reviewedAt: null,
    ...over,
    evidence,
  };
}

const deps = (over: Partial<ReviewDeps> = {}): ReviewDeps => ({
  fetchSupply: async () => ({ alive: true, price: 5_000, shipFee: 0, shipBearer: "S" }),
  fetchMarket: async () => ({ median: 10_000, sampleN: 5 }),
  now: AT,
  ...over,
});

test("달라진 것이 없으면 ok — 잡을 것이 없는데 만들어 내지 않는다", async () => {
  const r = await reviewDraft(draft(), deps());
  assert.equal(r.verdict, "ok");
  assert.deepEqual(r.findings, []);
  assert.equal(r.revisedPrice, null);
  assert.match(reviewNote(r), /달라진 것이 없습니다/);
});

test("🔴 매입처가 내려갔으면 등록하면 안 된다", async () => {
  const r = await reviewDraft(
    draft(),
    deps({ fetchSupply: async () => ({ alive: false, price: null, shipFee: null, shipBearer: null }) }),
  );
  assert.equal(r.verdict, "drop");
  assert.ok(r.findings.some((f) => f.severity === "blocker" && /내려갔/.test(f.says)));
});

test("🔴 매입가가 오르면 마진을 다시 봐야 한다 — 대조값을 남긴다", async () => {
  const r = await reviewDraft(
    draft(),
    deps({ fetchSupply: async () => ({ alive: true, price: 6_500, shipFee: 0, shipBearer: "S" }) }),
  );
  const f = r.findings.find((x) => x.field === "supply")!;
  assert.equal(f.severity, "blocker");
  assert.deepEqual(f.compared, { then: "5,000원", now: "6,500원" });
  assert.equal(r.now.supplyCost, 6_500);
});

test("매입가가 내리면 알리되 막지 않는다 — 마진이 늘어난 것뿐이다", async () => {
  const r = await reviewDraft(
    draft(),
    deps({ fetchSupply: async () => ({ alive: true, price: 4_000, shipFee: 0, shipBearer: "S" }) }),
  );
  assert.equal(r.findings.find((x) => x.field === "supply")?.severity, "note");
  assert.notEqual(r.verdict, "drop");
});

test("잔파동으로는 가격을 안 흔든다 — 초안이 굳어야 한다", async () => {
  const r = await reviewDraft(draft(), deps({ fetchMarket: async () => ({ median: 10_400, sampleN: 5 }) }));
  assert.equal(r.revisedPrice, null, "4% 는 움직일 이유가 아니다");
  assert.equal(r.verdict, "ok");
});

test("시세가 크게 움직이면 대표님 가격 규칙(중앙값 ±5%)으로 다시 낸다", async () => {
  const r = await reviewDraft(draft(), deps({ fetchMarket: async () => ({ median: 14_000, sampleN: 6 }) }));
  assert.equal(r.verdict, "fix");
  assert.deepEqual(
    { low: r.revisedPrice?.low, mid: r.revisedPrice?.mid, high: r.revisedPrice?.high },
    { low: 13_300, mid: 14_000, high: 14_700 },
  );
  assert.equal(r.revisedPrice?.basis, "band");
});

test("🔴 그때 못 보던 시세가 지금 보이면 하한을 시세로 올린다", async () => {
  // floor 초안은 시세를 아예 못 본 상태다 — 검수의 존재 이유가 이걸 메우는 것이다.
  const d = draft({
    priceBasis: "floor",
    price: { low: 7_000, mid: 7_000, high: 7_000, floor: 7_000 },
    evidence: { band: null } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps({ fetchMarket: async () => ({ median: 12_000, sampleN: 7 }) }));
  assert.equal(r.revisedPrice?.mid, 12_000);
  assert.match(r.findings.find((f) => f.field === "price")!.says, /하한이 아니라 시세로/);
});

test("🔴 역마진으로 뒤집혔으면 접는다", async () => {
  const r = await reviewDraft(
    draft(),
    deps({
      fetchSupply: async () => ({ alive: true, price: 9_800, shipFee: 0, shipBearer: "S" }),
      fetchMarket: async () => ({ median: 10_000, sampleN: 5 }),
    }),
  );
  assert.equal(r.verdict, "drop");
  assert.ok(r.findings.some((f) => f.field === "margin"));
});

test("조회에 실패하면 정상으로 넘기지 않고 못 봤다고 남긴다", async () => {
  const r = await reviewDraft(
    draft(),
    deps({
      fetchSupply: async () => { throw new Error("타임아웃"); },
      fetchMarket: async () => null,
    }),
  );
  assert.equal(r.now.supplyAlive, null, "못 본 것을 '살아있음'으로 적지 않는다");
  assert.equal(r.now.failures.length, 2);
  assert.match(reviewNote(r), /확인 못 함/);
});

test("🔴 카피의 금지 표현은 등록을 막는다 — 표시광고 문제다", () => {
  const findings = reviewCopy([
    { kind: "hero", heading: "x", body: "국내 1위 최고의 항균 스테인리스 칼꽂이", from: "generated" },
    { kind: "seo", heading: "검색어", body: "칼꽂이, 칼블럭", from: "generated" },
  ]);
  // 같은 규칙에 두 번 걸려도 둘 다 짚는다 — 하나 고치고 또 걸리는 일을 막는다.
  assert.equal(findings.length, 3, `1위·최고·항균 — 실제: ${JSON.stringify(findings.map((f) => f.says))}`);
  assert.ok(findings.every((f) => f.severity === "blocker"));
});

test("원문에서 온 값은 카피 검수 대상이 아니다 — 우리가 쓴 말이 아니다", () => {
  const findings = reviewCopy([
    { kind: "spec", heading: "상품 정보", body: "원산지 · 중국\n제조 · 항균 코팅 1위 공장", from: "supply" },
  ]);
  assert.deepEqual(findings, []);
});

test("밴드 의심은 지적일 뿐 — 가격을 바꾸지 않는다", async () => {
  // 🔴 건별 판정은 안정적이지만(실측: 흔들림 0/4) 옳은지는 미검증이다.
  //    미검증 판정이 값을 조용히 움직이게 두지 않는다.
  const d = draft({
    evidence: {
      band: {
        low: 5_000, median: 10_000, high: 22_000, sampleN: 2, soldSamples: 2,
        samples: [{ title: "센스2030 수저 정리함 길이조절 서랍", price: 21_980 }, { title: "홈즈미 수저 통", price: 6_800 }],
      },
    } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps({
    doubtBand: async (_t, samples) => ({
      suspect: [{ item: samples[0], why: "서랍용 칸막이" }],
      failures: [],
    }),
  }));
  const f = r.findings.find((x) => x.field === "band")!;
  assert.equal(f.severity, "note", "지적이지 차단이 아니다");
  assert.match(f.says, /서랍용 칸막이/);
  assert.equal(r.revisedPrice, null, "밴드 의심만으로 가격을 바꾸지 않는다");
});

test("밴드 검사가 실패해도 검수 전체가 죽지 않는다", async () => {
  const r = await reviewDraft(
    draft({ evidence: { band: { low: 1, median: 2, high: 3, sampleN: 1, soldSamples: 1, samples: [{ title: "x", price: 2 }] } } as Partial<DraftEvidence> as DraftEvidence }),
    deps({
      fetchMarket: async () => ({ median: 2, sampleN: 1 }),
      doubtBand: async () => { throw new Error("Ollama 없음"); },
    }),
  );
  assert.ok(r.now.failures.some((f) => /밴드 검사 실패/.test(f)));
  assert.equal(r.verdict, "ok");
});

test("🔴 저장된 표본을 봤으면 '지금 시세'라 하지 않는다", async () => {
  // 조용한 폴백은 거짓 정상이다 — 아무것도 새로 안 보고 "달라진 것이 없습니다"가 나오면
  // 검수가 사람을 안심시키기만 한다.
  const r = await reviewDraft(
    draft(),
    deps({ fetchMarket: async () => ({ median: 10_000, sampleN: 40, asOf: "2026-08-20" }) }),
  );
  const f = r.findings.find((x) => /저장된 표본/.test(x.says))!;
  assert.equal(f.severity, "warning", "14일 전이면 경고다");
  assert.match(f.says, /14일 전/);
  assert.equal(r.now.marketAsOf, "2026-08-20");
});

test("어제 것이면 참고로만 남긴다 — 경고를 남발하지 않는다", async () => {
  const r = await reviewDraft(
    draft(),
    deps({ fetchMarket: async () => ({ median: 10_000, sampleN: 40, asOf: "2026-09-02" }) }),
  );
  assert.equal(r.findings.find((x) => /저장된 표본/.test(x.says))?.severity, "note");
});

test("지금 조회한 값이면 그런 말을 붙이지 않는다", async () => {
  const r = await reviewDraft(draft(), deps());
  assert.equal(r.now.marketAsOf, null);
  assert.ok(!r.findings.some((x) => /저장된 표본/.test(x.says)));
});

test("🔴 키워드 표본에 걸친 값은 이 상품의 시세가 아니라고 짚는다", async () => {
  const r = await reviewDraft(draft({ priceBasis: "pool" }), deps());
  const f = r.findings.find((x) => x.field === "evidence")!;
  assert.equal(f.severity, "warning");
  assert.match(f.says, /이 상품의 시세가 아닙니다/);
});

test("🔴 오래된 표본으로 가격을 옮기라 하지 않는다 — 앞뒤가 안 맞는다", () => {
  // "지금 시세가 아닙니다"라고 경고해 놓고 그 값으로 재산정을 제안하면 모순이다.
  // 저장된 표본은 이 상품의 시세도 아니고 지금 값도 아니다.
  return reviewDraft(draft(), deps({ fetchMarket: async () => ({ median: 30_000, sampleN: 40, asOf: "2026-08-20" }) }))
    .then((r) => {
      assert.equal(r.revisedPrice, null, "3배 차이가 나도 저장된 표본으로는 안 옮긴다");
      assert.ok(r.findings.some((f) => /지금 시세가 아닙니다/.test(f.says)), "대신 사람에게 알린다");
      assert.equal(r.verdict, "fix", "그래도 사람이 볼 일이다");
    });
});

test("🔴 별점이 낮으면 막는다 — 싸게 사도 반품으로 마진이 사라진다", async () => {
  // 대표님 2026-09-03: "싸다고 샀다가 상품이 개판이면 걍 무조건 반품이잖아."
  const r = await reviewDraft(
    draft({ evidence: { marketQuality: { rating: 3.2, reviewCount: 480 } } as Partial<DraftEvidence> as DraftEvidence }),
    deps(),
  );
  const f = r.findings.find((x) => x.field === "quality")!;
  assert.equal(f.severity, "blocker");
  assert.match(f.says, /별점 3\.2점/);
  assert.match(f.says, /480건/);
  assert.equal(r.verdict, "drop");
});

test("리뷰가 적으면 낮은 별점도 단정하지 않는다 — 3명 의견과 500명 의견은 다르다", async () => {
  const r = await reviewDraft(
    draft({ evidence: { marketQuality: { rating: 3.2, reviewCount: 4 } } as Partial<DraftEvidence> as DraftEvidence }),
    deps(),
  );
  assert.equal(r.findings.find((x) => x.field === "quality")?.severity, "warning");
  assert.notEqual(r.verdict, "drop");
});

test("별점이 좋으면 아무 말도 하지 않는다", async () => {
  const r = await reviewDraft(
    draft({ evidence: { marketQuality: { rating: 4.8, reviewCount: 9_112 } } as Partial<DraftEvidence> as DraftEvidence }),
    deps(),
  );
  assert.ok(!r.findings.some((x) => x.field === "quality"));
});

test("별점을 못 구했으면 나쁘다고 하지 않는다 — 다나와는 안 준다", async () => {
  const r = await reviewDraft(
    draft({ evidence: { marketQuality: null } as Partial<DraftEvidence> as DraftEvidence }),
    deps(),
  );
  assert.ok(!r.findings.some((x) => x.field === "quality"));
});

test("🔴 리뷰 0건짜리 확정 짝은 '팔리는 값'이 아니다 — 가짜 마진이 여기로 샌다", async () => {
  // 실측(2026-09-03): 네이버 배선 후 확정 짝 18/18 인데 리뷰가 붙은 것은 1건뿐이었다.
  // 도매 제목으로 검색하면 같은 도매 상품을 올린 다른 위탁셀러가 잡히고, 그들도 안 팔린다.
  // 매입 2,200원 상품에 17,100원(7.8배) 짝이 붙었는데 리뷰 0건이었다 —
  // 마진이 커 보여서 역마진 가드에는 안 걸린다.
  const d = draft({
    priceBasis: "confirmed",
    supplyCost: 2_200,
    price: { low: 17_100, mid: 17_100, high: 17_100, floor: 3_000 },
    evidence: {
      matched: { title: "같은 상품", price: 17_100, url: null, basis: "title", priceEvidence: "listed", reviewCount: 0 },
    } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps({ fetchSupply: async () => ({ alive: true, price: 2_200, shipFee: 0, shipBearer: "S" }) }));
  const f = r.findings.find((x) => /아무도 그 값에 사지 않았습니다/.test(x.says))!;
  assert.equal(f.severity, "warning");
  assert.equal(r.verdict, "fix", "막지는 않되 사람이 반드시 본다");
});

test("리뷰가 있는 확정 짝은 그대로 둔다 — 실제로 팔린 값이다", async () => {
  const d = draft({
    priceBasis: "confirmed",
    evidence: {
      matched: { title: "같은 상품", price: 10_000, url: null, basis: "title", priceEvidence: "sold", reviewCount: 1_377 },
    } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps());
  assert.ok(!r.findings.some((x) => /아무도 그 값에/.test(x.says)));
});

test("리뷰 수를 못 받았으면 트집잡지 않는다 — 모름은 나쁨이 아니다", async () => {
  const d = draft({
    priceBasis: "confirmed",
    evidence: {
      matched: { title: "같은 상품", price: 10_000, url: null, basis: "title", priceEvidence: "unknown", reviewCount: null },
    } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps());
  assert.ok(!r.findings.some((x) => /아무도 그 값에/.test(x.says)));
});

test("🔴 시세 표본이 전부 안 팔린 값이면 시세라고 부르지 않는다", async () => {
  const d = draft({
    priceBasis: "band",
    evidence: {
      band: { low: 26_000, median: 28_000, high: 30_000, sampleN: 5, soldSamples: 0, samples: [] },
    } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps({ fetchMarket: async () => ({ median: 28_000, sampleN: 5 }) }));
  const f = r.findings.find((x) => /팔린 흔적이 있는 것이 0건/.test(x.says))!;
  assert.equal(f.severity, "warning");
  assert.equal(r.verdict, "fix");
});

test("팔린 표본이 하나라도 있으면 트집잡지 않는다", async () => {
  const d = draft({
    priceBasis: "band",
    evidence: {
      band: { low: 9_000, median: 10_000, high: 12_000, sampleN: 5, soldSamples: 2, samples: [] },
    } as Partial<DraftEvidence> as DraftEvidence,
  });
  const r = await reviewDraft(d, deps());
  assert.ok(!r.findings.some((x) => /팔린 흔적이 있는 것이 0건/.test(x.says)));
});

test("🔴 의심 표본을 뺀 중앙값을 나란히 보여 주고, 초안 값과 20% 넘게 어긋나면 경고로 올린다 — 값은 바꾸지 않는다", async () => {
  const samples = [
    { title: "로티캠프 릴렉스 체어 1+1", price: 59_900, link: null },
    { title: "릴렉스 체어 와이드", price: 49_900, link: null },
    { title: "휴대용 접이식 간이 의자 A", price: 9_900, link: null },
    { title: "휴대용 접이식 간이 의자 B", price: 8_900, link: null },
  ];
  const r = await reviewDraft(
    draft({
      price: { low: 37_500, mid: 49_900, high: 62_400, floor: 9_900 },
      evidence: { band: { low: 8_900, median: 49_900, high: 59_900, sampleN: 4, soldSamples: 4, samples } } as Partial<DraftEvidence> as DraftEvidence,
    }),
    deps({
      fetchMarket: async () => null,
      doubtBand: async (_t, items) => ({
        suspect: items.filter((i) => /릴렉스/.test(i.title)).map((item) => ({ item, why: "간이 의자와 릴렉스 체어는 형태가 다릅니다" })),
        failures: [],
      }),
    }),
  );
  const shifted = r.findings.find((f) => f.field === "band" && /빼면 중앙값/.test(f.says))!;
  assert.equal(shifted.severity, "warning");
  assert.match(shifted.says, /중앙값 9,400원 \(초안 49,900원, -81%\)/);
  assert.deepEqual(shifted.compared, { then: "49,900원", now: "9,400원" });
  assert.equal(r.revisedPrice, null, "값은 자동으로 바꾸지 않는다");
  assert.equal(r.verdict, "fix");
});

test("의심 표본을 빼도 중앙값이 거의 같으면 note 로만 남긴다", async () => {
  const samples = [
    { title: "칼꽂이 A", price: 10_000, link: null },
    { title: "칼꽂이 B", price: 11_000, link: null },
    { title: "칼꽂이 C", price: 9_500, link: null },
    { title: "서랍 칸막이 정리함", price: 40_000, link: null },
  ];
  const r = await reviewDraft(
    draft({ evidence: { band: { low: 9_500, median: 10_500, high: 40_000, sampleN: 4, soldSamples: 4, samples } } as Partial<DraftEvidence> as DraftEvidence }),
    deps({
      doubtBand: async (_t, items) => ({ suspect: items.filter((i) => /서랍/.test(i.title)).map((item) => ({ item, why: "형태가 다릅니다" })), failures: [] }),
    }),
  );
  const shifted = r.findings.find((f) => f.field === "band" && /빼면 중앙값/.test(f.says))!;
  assert.equal(shifted.severity, "note");
  assert.match(shifted.says, /중앙값 10,000원 \(초안 10,000원, \+0%\)/);
  assert.equal(r.verdict, "ok");
});
