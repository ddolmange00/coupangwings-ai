import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import { pickKeywords, runSourcing, type RunDeps } from "../lib/sourcingRun.ts";
import { ensureSourcingSchema } from "../lib/sourcingSchema.ts";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  ensureSourcingSchema(database);
  return database;
}

/**
 * 키워드 테이블은 수집기(lib/sourcingCollector.ts)가 소유한다 — ensureSourcingSchema 에 없다.
 * pickKeywords 가 읽는 컬럼만 최소로 만든다.
 */
function withKeywordTables(database: DatabaseSync): DatabaseSync {
  database.exec(`
    CREATE TABLE IF NOT EXISTS keyword_daily (snapshot_date TEXT, keyword TEXT, total_qc INTEGER);
    CREATE TABLE IF NOT EXISTS keyword_category (keyword TEXT PRIMARY KEY, is_product INTEGER, sourcing_fit INTEGER);
  `);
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

test("🔴 재료가 갖춰져도 검수가 접으면 등록 준비가 아니다", async () => {
  // 실측(2026-09-03): 검수를 빼고 돌렸더니 "등록 준비 완료" 2건의 마진이
  // -13.3%(역마진)와 +72%(리뷰 0건 짝이라 아무도 안 사는 값)였다.
  // 재료만 보고 준비됐다고 하면 사람이 그대로 올린다.
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    // 매입가가 판매가에 근접 — 역마진이다
    supplyDetail: async () => {
      const base = await deps().supplyDetail("1", "supply");
      return base.ok ? { ok: true, data: { ...base.data, priceSupply: 11_900, priceDome: 11_900 } } : base;
    },
  }));
  const step = r.steps[0];
  assert.ok(step.draft, step.note);
  assert.equal(step.review?.verdict, "drop", JSON.stringify(step.review?.findings));
  assert.equal(step.ok, false, "검수가 접었는데 등록 준비라고 하면 안 된다");
  assert.equal(r.ready, 0);
  assert.equal(r.dropped, 1);
  assert.match(step.note, /검수가 접었습니다/);
  database.close();
});

test("🔴 검수가 '확인 못 함'으로 남긴 것이 러너 요약에 올라온다", async () => {
  // 검수는 조회 실패를 삼키도록 설계돼 있다(못 봤다고 죽지 않게). 그래서 러너가
  // 명시적으로 올리지 않으면 "확인 못 함"이 조용히 사라진다.
  const database = db();
  const r = await runSourcing(database, { keyword: "수저통", take: 1 }, deps({
    supplyDetail: (() => {
      let n = 0;
      return async (no: string, market: "supply" | "dome") => {
        n += 1;
        // 첫 호출(상세)은 성공, 두 번째(검수 재조회)는 실패시킨다
        if (n > 1) throw new Error("도매꾹 타임아웃");
        return deps().supplyDetail(no, market);
      };
    })() as never,
  }));
  assert.ok(r.steps[0].draft, "초안은 살아야 한다");
  assert.ok(
    r.failures.some((f) => /검수: .*도매꾹 타임아웃/.test(f)),
    `검수가 못 본 것이 요약에 없다 — ${JSON.stringify(r.failures)}`,
  );
  database.close();
});

test("🔴 LLM 이 한 번 죽으면 그 실행에서는 다시 부르지 않는다", async () => {
  // 실측(2026-09-03): Ollama 무응답 상태에서 카피 180초 + 밴드검사 180초씩 기다렸다 —
  // 상품 한 건에 6분이 날아간다. 죽은 줄 알면서 계속 부르는 것은 "매끄럽게"의 반대다.
  const database = db();
  let calls = 0;
  const r = await runSourcing(database, { keyword: "수저통", take: 2 }, deps({
    searchSupply: async () => ({
      ok: true,
      data: { totalCount: 2, items: [SUPPLY as never, { ...SUPPLY, no: "2" } as never] },
    }),
    write: async () => { calls += 1; throw new Error("Ollama 타임아웃"); },
  }));
  assert.equal(r.drafted, 2, "초안은 둘 다 나온다");
  assert.equal(calls, 1, `죽은 뒤에도 ${calls}번 불렀다 — 한 번이어야 한다`);
  assert.ok(r.failures.some((f) => /건너뜁니다/.test(f)), JSON.stringify(r.failures));
  database.close();
});

test("밴드 검사가 전부 실패해도 같은 회로 차단기를 탄다", async () => {
  const database = db();
  let asked = 0;
  await runSourcing(database, { keyword: "수저통", take: 2 }, deps({
    searchSupply: async () => ({
      ok: true,
      data: { totalCount: 2, items: [SUPPLY as never, { ...SUPPLY, no: "2" } as never] },
    }),
    // 확정 짝 없이 **밴드만** 서게 한다 — doubtBand 는 밴드가 있어야 불린다.
    searchMarket: async () => ({
      ok: true,
      data: {
        source: "brightdata_naver",
        items: [
          { title: "스텐 수저통 물빠짐 2구형", price: 11_000, link: null, reviewCount: 120 },
          { title: "스텐 수저통 걸이형 대형", price: 13_000, link: null, reviewCount: 90 },
          { title: "스텐 수저통 사각 물빠짐", price: 12_500, link: null, reviewCount: 200 },
          { title: "스텐 수저통 원형 보관", price: 12_000, link: null, reviewCount: 60 },
        ],
      },
    }),
    doubtBand: async () => {
      asked += 1;
      return { suspect: [], failures: ["Ollama 타임아웃"] };
    },
  }));
  assert.equal(asked, 1, `죽은 뒤에도 ${asked}번 물었다`);
  database.close();
});

test("🔴 자동 키워드 선택 — 분류가 1순위, 접미사 규칙이 그 위에 얹힌다", () => {
  // 실측(2026-09-03): 접미사 규칙만으로는 상위 60건 중 3건만 막혔고
  // "고양이의날·장염증상·포메라니안"이 그대로 남았다. is_product/sourcing_fit 을 함께 쓰면
  // 상위 25건 중 비상품이 "속눈썹연장" 정도로 줄었다(약 92%).
  const database = withKeywordTables(db());
  database.exec(`
    INSERT INTO keyword_daily(snapshot_date, keyword, total_qc) VALUES
      ('2026-09-01','경추베개',55200),
      ('2026-09-01','속눈썹연장',55020),
      ('2026-09-01','반도체',80000),
      ('2026-09-01','소품샵',40000),
      ('2026-09-01','모니터',45700),
      ('2026-09-01','키링',45100),
      ('2026-09-01','단체티주문제작',30000);
    INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES
      ('경추베개',1,1), ('속눈썹연장',1,1), ('반도체',0,0), ('소품샵',0,0), ('모니터',1,1), ('키링',1,1), ('단체티주문제작',1,1);
  `);
  const picked = pickKeywords(database, { limit: 10 });
  assert.ok(picked.includes("경추베개"));
  assert.ok(picked.includes("모니터"));
  assert.ok(!picked.includes("반도체"), "is_product=0 은 안 고른다");
  assert.ok(!picked.includes("소품샵"), "장소는 안 고른다");
  // 🔴 "속눈썹연장"은 **걸러지지 않는다.** SERVICE_SUFFIX 가 "연장"을 일부러 뺐기 때문이다
  //    (넣으면 물호스연장·수도꼭지연장 같은 진짜 부품이 함께 죽는다 — grade.ts 주석).
  //    사전 판정으로 다 잡으려 하지 않는다는 뜻이고, 도매 검색이 0건이면 파이프라인이 버린다.
  assert.ok(picked.includes("속눈썹연장"), "규칙이 못 잡는 것은 못 잡는다고 고정해 둔다");
  // 접미사가 결정적인 것은 분류가 통과시켜도 규칙이 잡는다.
  assert.ok(!picked.includes("단체티주문제작"), "'제작' 은 규칙이 잡는다");
  database.close();
});

test("검색량 창을 벗어나면 안 고른다 — 너무 크면 대기업이 잡고 있다", () => {
  const database = withKeywordTables(db());
  database.exec(`
    INSERT INTO keyword_daily(snapshot_date, keyword, total_qc) VALUES
      ('2026-09-01','거대키워드',500000), ('2026-09-01','미세키워드',100), ('2026-09-01','적정키워드',20000);
    INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES
      ('거대키워드',1,1), ('미세키워드',1,1), ('적정키워드',1,1);
  `);
  assert.deepEqual(pickKeywords(database, { limit: 10 }), ["적정키워드"]);
  database.close();
});

test("이미 돌린 키워드는 건너뛴다", () => {
  const database = withKeywordTables(db());
  database.exec(`
    INSERT INTO keyword_daily(snapshot_date, keyword, total_qc) VALUES
      ('2026-09-01','수저통',30000), ('2026-09-01','칼꽂이',20000);
    INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES ('수저통',1,1), ('칼꽂이',1,1);
  `);
  assert.deepEqual(pickKeywords(database, { limit: 10, exclude: ["수저통"] }), ["칼꽂이"]);
  database.close();
});
