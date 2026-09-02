import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { runSourcing, type RunDeps } from "../lib/sourcingRun.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  return database;
}

const SUPPLY = {
  no: "1",
  title: "스텐 수저통 3구 물빠짐",
  price: 5_000,
  thumb: "https://cdn1.domeggook.com/t.jpg",
};

const deps = (over: Partial<RunDeps> = {}): RunDeps => ({
  searchSupply: async () => ({ ok: true, data: { totalCount: 1, items: [SUPPLY as never] } }),
  searchMarket: async () => ({
    ok: true,
    data: {
      source: "brightdata_naver",
      items: [
        { title: "스텐 수저통 3구 물빠짐", price: 12_000, link: null, reviewCount: 300, rating: 4.7 },
        { title: "스텐 수저통 물빠짐 2구", price: 11_000, link: null, reviewCount: 120 },
        { title: "스텐 수저통 3구 걸이형", price: 13_000, link: null, reviewCount: 90 },
      ],
    },
  }),
  // 실제 계약 그대로 — items 가 없으면 상세가 .map 에서 죽는다.
  searchOverseas: async () => ({ ok: true, data: { query: "spoon holder", translated: true, translateNote: null, items: [] } }),
  fetchOffers: async () => ({ ok: false, reason: "없음" }),
  supplyDetail: async () => ({
    ok: true,
    data: {
      no: "1", title: SUPPLY.title, shippingFee: 0, shippingBearer: "S",
      priceDome: 5_000, priceSupply: 5_000, priceDomeTiers: [], priceSupplyTiers: [],
      resaleMinimum: 0, returnShippingFee: 3_000, inventory: 50, domeMoq: 1,
      // 🔴 필드명은 countryName 이다(country 가 아니다) — 실제 SupplyDetail 계약 그대로 쓴다.
      countryName: "중국", manufacturer: "데몬하우스", model: "K-3",
      thumbOriginal: "https://cdn1.domeggook.com/main.jpg", imageReusable: true,
      hasSafetyCert: false, categoryPath: ["생활용품", "주방용품"], optionCount: 5,
    } as never,
  }),
  detailImages: async () => [
    "https://x.com/common/event_01.jpg",
    "https://x.com/prod_01.jpg",
    "https://x.com/prod_02.jpg",
  ],
  write: async () => "HERO: 물빠짐 스텐 수저통입니다.\nSEO: 수저통, 스텐수저통, 물빠짐수저통",
  now: () => new Date("2026-09-03T00:00:00.000Z"),
  ...over,
});

test("🔴 키워드 하나로 등록 직전까지 한 번에 흐른다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps());
  assert.equal(r.opened, 1, JSON.stringify(r.steps));
  assert.equal(r.drafted, 1);
  const step = r.steps[0];
  assert.ok(step.draft, step.note);
  // 사진이 실렸고 배너는 빠졌다
  const images = step.draft!.sections!.filter((s) => s.kind === "image");
  assert.equal(images.length, 2, "대표이미지 + 상품 사진");
  assert.ok(!images.some((s) => s.body.includes("event_01")), "배너가 실렸다");
  // 카피도 붙었다
  assert.ok(step.draft!.sections!.some((s) => s.kind === "hero"));
  assert.equal(r.ready, 1, `등록 준비가 안 됐다 — ${JSON.stringify(step.missing)}`);
  database.close();
});

test("🔴 이미지 사용권이 없으면 사진을 싣지 않는다 — 저작권 문제다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, imageReusable: false } } : base;
    },
  }));
  assert.match(r.steps[0].note, /이미지 사용권 없음/);
  assert.ok(!r.steps[0].draft!.sections!.some((s) => s.kind === "image"));
  assert.ok(r.steps[0].missing.some((m) => /대표이미지/.test(m)), "없으면 없다고 말해야 한다");
  database.close();
});

test("카피가 죽어도 초안은 산다 — 사실 조각만으로도 사람이 이어 쓸 수 있다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    write: async () => { throw new Error("Ollama 타임아웃"); },
  }));
  assert.equal(r.drafted, 1);
  assert.ok(r.steps[0].draft!.sections!.some((s) => s.kind === "spec"));
  assert.ok(r.failures.some((f) => /Ollama 타임아웃/.test(f)), "조용히 넘기지 않는다");
  database.close();
});

test("사진 조회가 실패해도 멈추지 않고 사유를 남긴다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    detailImages: async () => { throw new Error("도매꾹 429"); },
  }));
  assert.equal(r.drafted, 1);
  assert.ok(r.failures.some((f) => /도매꾹 429/.test(f)));
  database.close();
});

test("도매 검색이 실패하면 사유를 그대로 낸다 — 빈 결과로 위장하지 않는다", async () => {
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    searchSupply: async () => ({ ok: false, reason: "도매꾹 인증 실패" }),
  }));
  assert.equal(r.drafted, 0);
  assert.deepEqual(r.failures, ["도매꾹 인증 실패"]);
  database.close();
});
