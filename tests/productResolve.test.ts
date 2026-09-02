import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  pairWithMarket,
  resolveProductDetail,
  resolveProducts,
  suggestedPrice,
  type MarketRow,
  type ProductDetailDeps,
  type ResolveProductsDeps,
} from "../lib/productResolve.ts";
import { headIsGeneric, leadBrand, matchSignal } from "../lib/productMatch.ts";
import { productSearchQueries } from "../lib/marketSearch.ts";

const DATE = "2026-09-02";

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE market_item (
      snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL, source TEXT, name TEXT,
      price INTEGER, mall_name TEXT, link TEXT, product_id TEXT, channel TEXT, review_count INTEGER);
  `);
  return database;
}

function seedMarket(database: DatabaseSync, keyword: string, rows: [string, number][]) {
  const stmt = database.prepare(
    "INSERT INTO market_item(snapshot_date,keyword,source,name,price,link) VALUES(?,?,?,?,?,?)",
  );
  for (const [name, price] of rows) stmt.run(DATE, keyword, "danawa_live", name, price, null);
}

function deps(over: Partial<ResolveProductsDeps> = {}): ResolveProductsDeps {
  return {
    searchSupply: async (_k, market) =>
      market === "supply"
        ? {
            ok: true,
            data: {
              totalCount: 1,
              items: [
                // 배송비는 실제 도매꾹 값(3,000원 선불)을 쓴다 — 0 으로 두면 적자가 흑자로 보인다.
                { no: "1", title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", price: 5_900, moq: 1, shipFee: 3_000, shipBearer: "P", url: null },
              ],
            },
          }
        : { ok: true, data: { totalCount: 0, items: [] } },
    searchMarket: async () => ({
      ok: true,
      data: {
        source: "danawa_live",
        items: [
          { title: "로에드 스테인레스 칼 블럭 칼 꽂이 칼집 칼 걸이", price: 7_760, link: null },
          { title: "제우스원목 칼 블럭 소나무칼집 나무보관집", price: 22_410, link: null },
        ],
      },
    }),
    // 판매처 목록을 안 주는 상황이 기본 — 검색 대표가로 계산한다.
    fetchOffers: async () => ({ ok: false, reason: "테스트에서는 판매처 목록을 부르지 않는다" }),
    searchOverseas: async () => ({ ok: true, data: [] }),
    now: () => new Date(DATE),
    ...over,
  };
}

function detailDeps(over: Partial<ProductDetailDeps> = {}): ProductDetailDeps {
  return {
    ...deps(),
    supplyDetail: async () => ({
      ok: true,
      data: {
        title: "로에드 스테인레스 칼블럭 칼꽂이 칼집",
        thumbOriginal: "https://cdn/x.jpg",
        imageReusable: true,
        optionCount: 3,
        categoryPath: ["주방", "정리"],
        countryName: "중국",
        manufacturer: "로에드",
        model: "상세페이지 참조",
        inventory: 500,
        domeMoq: 1,
        returnShippingFee: 3_000,
        priceSupply: 5_900,
        priceDome: 5_500,
        priceSupplyTiers: [],
        priceDomeTiers: [{ qty: 1, price: 5_500 }, { qty: 50, price: 5_100 }],
        shippingFee: 3_000,
        shippingBearer: "P",
      },
    }),
    ...over,
  };
}

test("짝은 직접검색 결과에서만 만든다 — 키워드 표본의 '가장 닮은 남'을 쓰지 않는다", async () => {
  // 🔴 실사고(2026-09-02): 표본 40건에서 고르니 "로에드 스테인레스 칼블럭"(매입 5,900원)의
  //    1등이 "제우스원목 칼 블럭"(22,410원)이었다 — 브랜드도 재질도 다른데 유사도 0.50 으로
  //    1등이라 마진 +45.1% 라는 없는 이익이 나왔다. 직접 검색하면 같은 상품이 7,760원이고
  //    실제로는 적자다. 표본을 짝짓기에 쓰면 손실이 이익으로 뒤집힌다.
  const database = db();
  seedMarket(database, "칼꽂이", [
    ["제우스원목 칼 블럭 소나무칼집 나무보관집", 22_410],
    ["푸코 스텐 칼 꽂이 칼 블럭 보관함", 18_490],
    ["대건 나두요 싱크대 칼 꽂이 5구", 4_320],
    ["도루코 마이셰프 세이프 항균 칼 블럭", 9_660],
  ]);

  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps(),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const row = result.data;
  assert.equal(row.sale?.via, "live", "짝의 출처는 직접검색이어야 한다");
  assert.equal(row.sale?.price, 7_760, "같은 브랜드 상품을 골라야 한다");
  assert.equal(row.sale?.confidence, "same");
  // 매입 5,900 + 배송 3,000 + 수수료 15.2% > 판매 7,760 → 적자.
  // 표본 짝(제우스원목 22,410원)을 썼다면 +45% 흑자로 보였을 자리다.
  assert.ok(row.margin!.rate < 0, `적자여야 한다 — 실제 ${(row.margin!.rate * 100).toFixed(1)}%`);
  database.close();
});

test("직접검색이 실패하면 표본으로 몰래 대체하지 않고 사유를 남긴다", async () => {
  const database = db();
  seedMarket(database, "칼꽂이", [
    ["제우스원목 칼 블럭 소나무칼집", 22_410],
    ["푸코 스텐 칼 꽂이 칼 블럭", 18_490],
    ["대건 나두요 싱크대 칼 꽂이 5구", 4_320],
    ["도루코 마이셰프 항균 칼 블럭", 9_660],
  ]);

  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps({ searchMarket: async () => ({ ok: false, reason: "다나와 403 — 요청 간격 초과" }) }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const row = result.data;
  assert.equal(row.sale, null, "조회 실패를 표본 짝으로 메우지 않는다");
  assert.equal(row.margin, null, "판매가를 모르면 마진을 만들지 않는다");
  assert.match(row.missing.find((m) => m.field === "sale")!.reason, /403/, "실패 사유가 그대로 남는다");
  database.close();
});

test("짝이 없으면 비우지 않고 추천 판매가를 낸다", async () => {
  const database = db();
  seedMarket(database, "칼꽂이", [
    ["칼블럭 A", 8_000],
    ["칼블럭 B", 12_000],
    ["칼블럭 C", 20_000],
    ["칼블럭 D", 30_000],
  ]);

  const result = await resolveProducts(
    database,
    { keyword: "칼꽂이" },
    deps({ searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [] } }) }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const [row] = result.data;
  assert.equal(row.sale, null);
  assert.ok(row.suggested, "짝이 없어도 얼마에 걸면 되는지는 낸다");
  assert.ok(row.suggested!.marginRate >= 0.15, "추천가는 최소 마진을 넘긴다");
  assert.match(row.suggested!.basis, /시장|최소 마진/, "근거 문장이 붙는다");
  // 🔴 추천가는 제안이지 확정 마진이 아니다 — margin 칸은 비어 있어야 한다.
  assert.equal(row.margin, null, "추천가로 마진을 확정하지 않는다");
  database.close();
});

test("목록은 추천가 기준으로 등급을 매긴다 — 정밀 조회 전에도 고를 수 있어야 한다", async () => {
  // 목록에서는 시장을 조회하지 않는다(10초 간격 × 60건 = 10분). 그래도 등급이 없으면
  // 아무것도 못 고르므로 "시세대로 걸면 얼마 남나"로 매긴다. 상세가 실제 짝으로 덮어쓴다.
  const database = db();
  seedMarket(database, "칼꽂이", [
    ["칼블럭 A", 8_000],
    ["칼블럭 B", 12_000],
    ["칼블럭 C", 20_000],
    ["칼블럭 D", 30_000],
  ]);
  const result = await resolveProducts(
    database,
    { keyword: "칼꽂이" },
    deps({
      searchSupply: async (_k, market) =>
        market === "supply"
          ? {
              ok: true,
              data: {
                totalCount: 2,
                items: [
                  { no: "1", title: "로에드 스테인레스 칼블럭 칼꽂이", price: 5_900, moq: 1, shipFee: 0, shipBearer: "P", url: null },
                  { no: "2", title: "이름이 전혀 다른 매물", price: 3_000, moq: 1, shipFee: 0, shipBearer: "P", url: null },
                ],
              },
            }
          : { ok: true, data: { totalCount: 0, items: [] } },
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].sale, null, "목록에서는 시장을 조회하지 않는다");
  assert.ok(result.data[0].suggested, "대신 추천가를 낸다");
  assert.ok(result.data[0].grade != null, "추천가만으로도 등급이 나온다");
  // 매입 3,000 이 5,900 보다 싸니 같은 시세에서 더 남는다 → 먼저 온다.
  assert.equal(result.data[0].supply?.price, 3_000);
  database.close();
});

test("브랜드가 같으면 수식어가 달라도 같은 상품으로 본다", () => {
  // 실측: 도매 "모벵스턴 스텐레스 수저통…" ↔ 시장 "모벵스턴 모벵스턴 스텐 수저통…" 은
  // 제목 유사도가 0.63 밖에 안 나오지만 브랜드가 같으면 사실상 같은 제품군이다.
  const s = matchSignal("모벵스턴 스텐레스 수저통 조리도구 홀더", "모벵스턴 스텐 수저통 조리도구통");
  assert.equal(s.brandHit, true);
  assert.equal(s.confidence, "same");

  // 반대로 브랜드가 다르면 비슷해 보여도 동종까지만.
  const t = matchSignal("로에드 스테인레스 칼블럭 칼꽂이", "제우스원목 칼 블럭 소나무칼집");
  assert.equal(t.brandHit, false);
  assert.notEqual(t.confidence, "same");
});

test("재질·상품명은 브랜드가 아니다 — 앞 토큰이라고 다 브랜드로 세지 않는다", () => {
  assert.equal(leadBrand("스테인리스 칼블럭 칼꽂이"), null, "재질");
  assert.equal(leadBrand("모던 안심 위생 칼블럭"), null, "형용사");
  assert.equal(leadBrand("칼꽂이 스테인레스 칼정리함", "칼꽂이"), null, "찾는 상품 이름 자체가 머리");
  assert.equal(leadBrand("로에드 스테인레스 칼블럭"), "로에드");
});

test("흔한 머리말은 브랜드로 치지 않는다 — 목록으로 못 막는 것을 빈도로 막는다", () => {
  // "칼블럭"은 재질도 형용사도 아니라 금지목록에 안 걸리지만 브랜드도 아니다.
  // 후보 대부분에 나오면 그건 그 바닥의 상품 이름이다.
  const corpus = [
    "칼블럭 스테인레스 칼꽂이",
    "칼블럭 원목 칼집",
    "칼블럭 6구 칼정리함",
    "칼블럭 자석 칼걸이",
    "로에드 스테인레스 칼 꽂이",
  ];
  assert.equal(headIsGeneric("칼블럭", corpus), true);
  assert.equal(headIsGeneric("로에드", corpus), false);

  const generic = matchSignal("칼블럭 스테인레스 칼꽂이", "칼블럭 원목 칼집", "칼꽂이", corpus);
  assert.equal(generic.brandHit, false, "둘 다 머리가 '칼블럭'이어도 브랜드 일치가 아니다");

  const real = matchSignal("로에드 스테인레스 칼블럭", "로에드 스테인레스 칼 블럭 칼 꽂이", "칼꽂이", corpus);
  assert.equal(real.brandHit, true);
});

test("검색어 사다리가 내려가도 상품 명사를 잃지 않는다", () => {
  // 🔴 실측(2026-09-02): "모던 안심 위생 칼블럭 블랙 칼꽂이 …" 의 3토큰 사다리가
  //    "모던 안심 위생" 이 되어 다나와가 "모던 하우스 안심 계란보관함"(유사도 0.23)을 물어 왔다.
  const bare = productSearchQueries("모던 안심 위생 칼블럭 블랙 칼꽂이 칼보관함 칼집 거치대");
  assert.ok(bare.includes("모던 안심 위생"), "앵커가 없으면 종전 동작을 유지한다");

  const anchored = productSearchQueries("모던 안심 위생 칼블럭 블랙 칼꽂이 칼보관함 칼집 거치대", "칼꽂이");
  assert.ok(
    anchored.every((q) => q.includes("칼꽂이")),
    `모든 단에 상품 명사가 남아야 한다 — 실제: ${JSON.stringify(anchored)}`,
  );
});

test("추천가는 최소 마진 하한과 시장 하위 25% 중 높은 쪽이고 근거를 말한다", () => {
  const market: MarketRow[] = [8_000, 12_000, 20_000, 30_000].map((price) => ({
    name: "x", price, source: "danawa_live", link: null,
  }));
  // 매입이 싸면 시장 하위 25% 가 하한보다 높다 → 시장 기준.
  const cheap = suggestedPrice(2_000, 0, "P", market, 0.15);
  assert.ok(cheap);
  assert.equal(cheap!.price, 12_000);
  assert.match(cheap!.basis, /하위 25%/);

  // 매입이 비싸면 하한이 시장보다 높다 → 경쟁이 어렵다고 말해야 한다.
  const pricey = suggestedPrice(15_000, 0, "P", market, 0.15);
  assert.ok(pricey);
  assert.ok(pricey!.price > 12_000);
  assert.match(pricey!.basis, /가격 경쟁이 어렵습니다/);
});

test("후보가 하나도 안 닮았으면 1등을 고르지 않고 짝 없음으로 둔다", () => {
  const rows: MarketRow[] = [
    { name: "모던 하우스 안심 계란보관함 2구", price: 1_387, source: "danawa_live", link: null },
  ];
  assert.equal(pairWithMarket("모던 안심 위생 칼블럭 블랙 칼꽂이", rows, "칼꽂이"), null);
});

test("판매가는 검색 대표가가 아니라 쿠팡 실판매가를 쓴다", async () => {
  // 🔴 실측(2026-09-02, 모벵스턴 수저통 pcode=30983516): 다나와 검색 대표가는 9,900원
  //    (데몬하우스)인데 우리가 파는 쿠팡의 실판매가는 11,860원이다. 대표가로 마진을 내면
  //    우리 진입가와 무관한 숫자가 된다 — 판매처 목록에서 쿠팡 값을 뽑아 기준으로 삼는다.
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "수저통", origin: "supply", no: "9" },
    detailDeps({
      supplyDetail: async () => ({
        ok: true,
        data: {
          title: "모벵스턴 스텐레스 수저통 조리도구 홀더",
          thumbOriginal: "https://cdn/y.jpg", imageReusable: true, optionCount: 1,
          categoryPath: ["주방"], countryName: "중국", manufacturer: "모벵스턴", model: "",
          inventory: 300, domeMoq: 1, returnShippingFee: 3_000,
          priceSupply: 6_000, priceDome: 6_000, priceSupplyTiers: [], priceDomeTiers: [],
          shippingFee: 0, shippingBearer: "C",
        },
      }),
      searchMarket: async () => ({
        ok: true,
        data: {
          source: "danawa_live",
          items: [{ title: "모벵스턴 스텐 수저통 키친 커트러리 홀더", price: 9_900, link: null, productId: "30983516" }],
        },
      }),
      fetchOffers: async (pcode) => {
        assert.equal(pcode, "30983516", "짝지은 상품의 pcode 로 판매처를 부른다");
        return {
          ok: true,
          data: {
            offers: [
              { mall: "데몬하우스", price: 9_900, shippingFee: 3_000, title: "모벵스턴 스텐 수저통" },
              { mall: "롯데ON", price: 10_900, shippingFee: 0, title: "모벵스턴 스텐 수저통" },
              { mall: "쿠팡", price: 11_860, shippingFee: 3_000, title: "모벵스턴 스텐레스 수저통" },
            ],
            lowestTotal: 10_900,
            sellerCount: 3,
            coupang: { lowest: 11_860, listings: 2 },
          },
        };
      },
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const row = result.data;
  assert.equal(row.competition?.priceUsed, 11_860, "쿠팡 실판매가를 판매가로 쓴다");
  assert.equal(row.competition?.priceSource, "쿠팡 실판매가");
  assert.equal(row.competition?.sellerCount, 3, "판매처 수가 곧 경쟁 상황이다");
  assert.equal(row.sale?.price, 11_860, "화면에 보이는 판매가도 마진에 쓴 값과 같아야 한다");
  // 11,860 − 6,000 − 0(착불) − 수수료 15.2% ≈ +4,059
  assert.ok(row.margin!.rate > 0.3, `실제 ${(row.margin!.rate * 100).toFixed(1)}%`);
  database.close();
});

test("쿠팡에 안 걸린 상품은 전 판매처 최저가로 내리고 출처를 밝힌다", async () => {
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "수저통", origin: "supply", no: "9" },
    detailDeps({
      supplyDetail: async () => ({
        ok: true,
        data: {
          title: "모벵스턴 스텐레스 수저통",
          thumbOriginal: "https://cdn/y.jpg", imageReusable: true, optionCount: 1,
          categoryPath: ["주방"], countryName: "중국", manufacturer: "모벵스턴", model: "",
          inventory: 300, domeMoq: 1, returnShippingFee: 3_000,
          priceSupply: 6_000, priceDome: 6_000, priceSupplyTiers: [], priceDomeTiers: [],
          shippingFee: 0, shippingBearer: "C",
        },
      }),
      searchMarket: async () => ({
        ok: true,
        data: { source: "danawa_live", items: [{ title: "모벵스턴 스텐 수저통 홀더", price: 9_900, link: null, productId: "30983516" }] },
      }),
      fetchOffers: async () => ({
        ok: true,
        data: {
          offers: [{ mall: "데몬하우스", price: 9_900, shippingFee: 3_000, title: null }],
          lowestTotal: 12_900,
          sellerCount: 1,
          coupang: null,
        },
      }),
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.competition?.priceSource, "전 판매처 최저가");
  assert.equal(result.data.competition?.coupangLowest, null);
  database.close();
});

test("상세는 상세페이지 재료와 운영 부담을 함께 낸다", async () => {
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "dome", no: "1" },
    detailDeps(),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const d = result.data;

  // 상세페이지 재료
  assert.equal(d.listing?.image, "https://cdn/x.jpg", "목록 썸네일(150px)이 아니라 원본이어야 등록된다");
  assert.equal(d.listing?.optionCount, 3);
  assert.equal(d.listing?.country, "중국");
  // 🔴 도매꾹 model 은 대부분 '상세페이지 참조' 같은 자리표시자다 — 값이 있는 척하지 않는다.
  assert.equal(d.listing?.model, null);
  assert.deepEqual(d.listing?.blockers, [], "이미지 사용 허용·재고 있음이면 막을 게 없다");

  // 운영 부담 — 사입은 초기 발주금이 묶인다
  assert.equal(d.operations?.model, "사입");
  assert.equal(d.operations?.initialCapital, 5_500, "매입가 × 최소주문");
  assert.equal(d.operations?.stockRisk, "낮음", "재고 500");
  assert.equal(d.operations?.tiers.length, 2, "많이 살수록 싸지는 구간");
  database.close();
});

test("위탁은 초기 발주금이 0 이다 — 사입과 부담이 다르다", async () => {
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps(),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.operations?.model, "위탁");
  assert.equal(result.data.operations?.initialCapital, 0, "위탁은 재고를 안 갖는다");
});

test("이미지 사용 불가·재고 0 은 경고가 아니라 등록 게이트다", async () => {
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps({
      supplyDetail: async () => ({
        ok: true,
        data: {
          title: "로에드 스테인레스 칼블럭", thumbOriginal: "", imageReusable: false,
          optionCount: 1, categoryPath: [], countryName: "중국", manufacturer: "", model: "",
          inventory: 0, domeMoq: 1, returnShippingFee: 0,
          priceSupply: 5_900, priceDome: 5_900, priceSupplyTiers: [], priceDomeTiers: [],
          shippingFee: 3_000, shippingBearer: "P",
        },
      }),
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const blockers = result.data.listing!.blockers;
  assert.equal(blockers.length, 3, `이미지 사용권·대표이미지·재고 — 실제: ${JSON.stringify(blockers)}`);
  assert.match(blockers[0], /이미지 외부 사용/);
  assert.equal(result.data.operations?.stockRisk, "미확인");
});
