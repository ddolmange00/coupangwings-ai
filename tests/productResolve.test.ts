import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  attachDomesticPrice,
  resolveOverseas,
  classifyMarket,
  priceBand,
  marketPriceEvidence,
  pairWithMarket,
  resolveProductDetail,
  resolveProducts,
  suggestedPrice,
  type MarketRow,
  type ProductDetailDeps,
  type ResolveProductsDeps,
} from "../lib/productResolve.ts";
import {
  evaluateProductMatch,
  headIsGeneric,
  isBundle,
  leadBrand,
  matchSignal,
  packSpec,
  productSimilarity,
  quantityVerdict,
  specConflict,
} from "../lib/productMatch.ts";
import { productSearchQueries } from "../lib/marketSearch.ts";
import { SEARCH_CRITERIA, judge } from "../lib/criteria.ts";
import { calcMargin } from "../lib/margin.ts";
import { offerComparisonIssue, regularOfferIssue } from "../lib/marketOffer.ts";

const DATE = "2026-09-02";

test("유사상품 밴드도 수량·규격·중복을 제외하고 전체 표본의 배송비를 집계한다", () => {
  const title = "스텐 수저통 물빠짐 3구";
  const rows: MarketRow[] = Array.from({ length: 12 }, (_, i) => ({
    name: `판매처${i} 스텐 수저통 물빠짐 3구`, source: "brightdata_naver", productId: `p${i}`,
    link: null, price: 10_000, shippingFee: i < 8 ? null : 3_000, reviewCount: 10,
  }));
  const bad: MarketRow[] = [
    { ...rows[0], productId: "quantity", name: `${title} 30개입`, price: 90_000 },
    { ...rows[0], productId: "spec", name: "스텐 수저통 물빠짐 9구", price: 50_000 },
    { ...rows[0], productId: "set", name: `${title} 세트`, price: 40_000 },
    { ...rows[0], productId: "invalid", price: Infinity },
    { ...rows[0] },
  ];
  const band = priceBand(title, [...rows, ...bad], 4_000, "수저통");
  assert.ok(band);
  assert.equal(band.sampleN, 12);
  assert.equal(band.samples.length, 8, "화면 표본 상한만 유지");
  assert.equal(band.allSamples?.length, 12, "저장/재계산은 전 표본");
  assert.deepEqual(band.shipped, { n: 4, median: 13_000, mean: 13_000 }, "화면 뒤에 있는 배송비도 집계한다(합계 중앙값·평균)");
  assert.equal(band.median, 10_000);
  assert.deepEqual(band.excluded, { invalid: 1, duplicate: 1, unrelated: 0, quantity: 1, specification: 1, bundle: 1, terms: 0, outlier: 0, noReview: 0 });
  assert.equal(priceBand(title, Array.from({ length: 5 }, () => ({ ...rows[0] })), 4_000), null,
    "동일 오퍼 5회 노출을 독립 표본 5건으로 부풀리지 않는다");
});

test("신품 가격 대조는 렌탈·조건부가·다른 상품 상태를 섞지 않고 같은 중고 상태 비교는 보존한다", () => {
  const title = "로에드 스테인레스 칼블럭 칼꽂이 칼집";
  for (const prefix of ["[렌탈]", "[회원전용가]", "[쿠폰적용가]", "[보증중고]", "[리퍼]", "[전시품]"]) {
    const candidate = `${prefix} ${title}`;
    assert.equal(matchSignal(title, candidate).confidence, null, candidate);
    const result = evaluateProductMatch(title, [{ title: candidate, lowestPrice: 20_000, reviewCount: 100, shippingFee: 0, link: "", image: "", mallName: "몰", productId: prefix }], { cost: 5_000, shippingFee: 3_000, shippingBearer: "P" });
    assert.equal(result.margin, null);
    assert.match(result.note, /조건|상태|렌탈/);
  }
  assert.equal(matchSignal(`[중고] ${title}`, `[보증중고] ${title}`).confidence, "same");
  assert.equal(offerComparisonIssue("벤틀러스 전기자전거 XT10 12.8AH", "[보증중고] 벤틀러스 전기자전거 XT10 12.8AH")?.includes("중고"), true);
  for (const title of ["홀츠클로츠 A27 커피드리퍼 핸드드립세트", "크록스 바야밴드 슬라이드 슬리퍼 205392-4CC", "플라워리퍼블릭 화환", "중고등학생 연습장"]) {
    assert.equal(regularOfferIssue(title), null, title);
  }
});

test("동일품이 없는 시세도 렌탈·중고·회원가를 제외한 일반 구매 표본에서 계산한다", () => {
  const title = "스텐 수저통 물빠짐 3구";
  const rows = ["", "", "", "[렌탈]", "[중고]", "[회원가]"].map((prefix, i) => ({
    name: `${prefix} ${title}`, price: i < 3 ? 10_000 + i * 1_000 : 3_000,
    source: "brightdata_naver", productId: String(i), link: null, reviewCount: 10,
  }));
  const band = priceBand(title, rows, 4_000);
  assert.ok(band);
  assert.equal(band.sampleN, 3);
  assert.equal(band.median, 11_000);
  assert.equal(band.excluded?.terms, 3);
  assert.equal(priceBand(title, rows.slice(3), 4_000), null);
});

test("동일상품 배송비가 판정·표시·등급 마진에 한 번만 적용된다", async () => {
  const database = db();
  try {
    const r = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, detailDeps({
      searchMarket: async () => ({ ok: true, data: { source: "brightdata_naver", items: [{
        title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", price: 10_000, shippingFee: 3_000,
        reviewCount: 10, link: "https://smartstore.naver.com/shop/products/123", productId: "123",
      }] } }),
    }));
    assert.ok(r.ok);
    // 판매수수료는 도매꾹 분류(주방 > 정리)로 맺은 쿠팡 주방용품 10.8%(CP-35) — 키워드 추천 경로가 없는 DB 라 도매꾹 분류가 근거다
    assert.equal(r.data.saleDecision.fee?.source, "supplier-path");
    assert.equal(r.data.saleDecision.fee?.rate, 0.108);
    const expected = calcMargin({ sellPrice: 13_000, costPrice: 5_900, shippingFee: 3_000, shippingBearer: "P", categoryFeeRate: 0.108 });
    assert.equal(r.data.saleDecision.price, 13_000);
    assert.equal(r.data.sale?.price, 10_000, "원문 상품가는 보존한다");
    assert.equal(r.data.margin?.amount, expected.margin);
    assert.equal(r.data.saleDecision.margin?.margin, expected.margin);
    assert.equal(r.data.margin?.rate, r.data.saleDecision.margin?.marginRate);
  } finally { database.close(); }
});

test("CP-35 — 키워드의 쿠팡 카테고리 추천 경로로 수수료를 고르고, 동일상품 합계(13,000원) 바로 아래 12,900원을 추천가로 낸다", async () => {
  const database = db();
  try {
    database.exec(`CREATE TABLE keyword_category_predict (keyword TEXT PRIMARY KEY, category_id TEXT, category_path TEXT, top_category TEXT,
      mid_category TEXT, predicted_at TEXT NOT NULL, status TEXT NOT NULL, reason TEXT, retry_after TEXT);
      CREATE TABLE keyword_daily (snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL, bid1 INTEGER, bid3 INTEGER, PRIMARY KEY (snapshot_date, keyword));`);
    database.prepare("INSERT INTO keyword_category_predict(keyword, category_path, predicted_at, status) VALUES(?,?,?,?)")
      .run("칼꽂이", "가구/홈데코 > 수납/정리 > 주방수납 > 칼꽂이", DATE, "ok");
    database.prepare("INSERT INTO keyword_daily(snapshot_date, keyword, bid1, bid3) VALUES(?,?,?,?)").run(DATE, "칼꽂이", 900, 600);
    const r = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1", adCvr: 0.02 }, detailDeps({
      searchMarket: async () => ({ ok: true, data: { source: "brightdata_naver", items: [{
        title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", price: 10_000, shippingFee: 3_000,
        reviewCount: 10, link: "https://smartstore.naver.com/shop/products/123", productId: "123",
      }] } }),
    }));
    assert.ok(r.ok);
    // 2026 이름 '가구/홈데코' → 2019 표 '가구/홈인테리어' 기본 10.8%(도매꾹 분류보다 쿠팡 경로가 먼저)
    assert.equal(r.data.saleDecision.fee?.source, "coupang-path");
    assert.equal(r.data.saleDecision.fee?.rate, 0.108);
    assert.match(r.data.saleDecision.fee!.label, /키워드 «칼꽂이»/);
    const p = r.data.pricing!;
    assert.equal(p.salePrice, 12_900);
    assert.equal(p.originalPrice, 12_900, "기준가 근거가 없으면 정가 = 판매가");
    assert.equal(p.position.diff, -100);
    const m = calcMargin({ sellPrice: 12_900, costPrice: 5_900, shippingFee: 3_000, shippingBearer: "P", categoryFeeRate: 0.108 });
    assert.equal(p.expected?.margin, m.margin);
    // 광고: 네이버 3위 입찰가 600원 ÷ 2% = 주문당 30,000원 — 시나리오로만, 기대 이익에서 빼지 않는다
    assert.equal(p.ad.status, "assumed");
    assert.equal(p.ad.perOrder, 30_000);
    assert.equal(p.ad.marginAfterAd, m.margin - 30_000);
    assert.equal(p.ad.includedInMargin, false);
  } finally { database.close(); }
});

function db(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE market_item (
      snapshot_date TEXT NOT NULL, keyword TEXT NOT NULL, source TEXT, name TEXT,
      price INTEGER, mall_name TEXT, link TEXT, product_id TEXT, channel TEXT,
      review_count INTEGER, rating REAL, category_path TEXT, category_cid TEXT);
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
    searchOverseas: async () => ({ ok: true, data: { query: "", translated: false, translateNote: null, items: [] } }),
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
        resaleMinimum: 0,
        priceSupply: 5_900,
        priceDome: 5_500,
        priceSupplyTiers: [],
        priceDomeTiers: [{ qty: 1, price: 5_500 }, { qty: 50, price: 5_100 }],
        supplyUnit: 1,
        domeUnit: 1,
        shippingFee: 3_000,
        shippingBearer: "P",
        shippingRule: { type: "고정배송비", fee: 3_000, perUnits: null, bearer: "P", raw: "fixture", unknown: null },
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
  // 매입 5,900 + 배송 3,000 + 수수료 11.99% > 판매 7,760 → 적자.
  // 표본 짝(제우스원목 22,410원)을 썼다면 +45% 흑자로 보였을 자리다.
  // 🔴 동일상품은 리뷰 수와 무관하게 기준가다(대표님 2026-10-18) — 리뷰 수를 몰라도 적자는 적자로 보인다
  assert.equal(row.saleDecision.basis, "same");
  assert.ok(row.margin && row.margin.rate < 0, `같은 물건 7,760원으로는 적자 — ${JSON.stringify(row.margin)}`);
  assert.equal(row.saleDecision.judgement, "비추천");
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

test("짝도 같은 종류 상품군도 없으면 판매가 미상 — 최소마진가를 임시로 적되 판매가로 쓰지 않는다(판단 보류)", async () => {
  // 🔴 규칙 변경(대표님 2026-09-24): 키워드 전체 표본(DB market_item)은 다른 물건이 섞여 판매가 예측이 아니다.
  //    예전에는 그 중앙값을 추천 판매가로 냈다 — 지금은 판매가 미상이고 판정은 판단 보류다.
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
  assert.ok(row.suggested, "최소마진가는 임시로 적는다");
  assert.equal(row.suggested!.saleBasis, "unknown", "키워드 표본은 판매가 예측이 아니다");
  assert.equal(row.suggested!.price, row.suggested!.floor, "임시값 = 최소마진가");
  assert.equal(row.suggested!.marketEvidence!.source, "none");
  assert.match(row.suggested!.basis, /판매가 미상 — .*임시로 적었습니다\(판매가 근거 아님 · 판단 보류\)/);
  assert.ok(row.suggested!.low <= row.suggested!.price && row.suggested!.price <= row.suggested!.high, "권장 폭 안에 권장가가 있어야 한다");
  // 판정 — 판매가를 최소마진가로 채우지 않는다. 목록 단계라 원가도 미확인이다.
  assert.equal(row.saleDecision.basis, "unknown");
  assert.equal(row.saleDecision.price, null);
  assert.equal(row.saleDecision.judgement, "판단 보류");
  assert.match(row.saleDecision.reason, /원가 미확인 — 도매꾹 목록가뿐입니다/);
  assert.equal(row.margin, null, "추천가로 마진을 확정하지 않는다");
  database.close();
});

test("목록 단계는 판매가 미상·원가 미확인이다 — 키워드 시세를 가격 근거로 쓰지 않는다", async () => {
  // 목록에서는 시장을 조회하지 않는다(10초 간격 × 60건 = 10분). 🔴 규칙 변경(2026-09-24): 예전에는 키워드 시세 중앙값으로
  // 추천가·등급을 매겼다 — 키워드 표본은 다른 물건이 섞여 판매가 예측이 아니므로 이제 판매가 미상(최소마진가 임시값)이다.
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
  // 🔴 순서를 단정하지 않는다. 권장가를 중앙값에 맞추면(2026-09-03 규칙) 매입가가 달라도
  //    둘 다 마진 상한에 닿아 그 축으로는 안 갈린다 — 그때는 다른 성분이 순서를 정한다.
  //    확인할 것은 "싼 쪽이 더 남는다"이지 "싼 쪽이 위에 온다"가 아니다.
  const cheap = result.data.find((r) => r.supply?.price === 3_000)!;
  const pricey = result.data.find((r) => r.supply?.price === 5_900)!;
  for (const r of [cheap, pricey]) {
    assert.equal(r.suggested!.saleBasis, "unknown");
    assert.equal(r.suggested!.marketEvidence!.source, "none", "키워드 시세(16,000원 중앙값)를 가격 근거로 남기지 않는다");
    assert.equal(r.suggested!.marketEvidence!.sampleN, 0);
    assert.equal(r.saleDecision.judgement, "판단 보류");
    assert.equal(r.saleDecision.price, null);
  }
  assert.ok(cheap.suggested!.floor < pricey.suggested!.floor, "최소마진가는 원가를 따른다");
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

test("사다리는 앵커 있는 단과 없는 단을 함께 태운다 — 어느 쪽이 맞는지는 해봐야 안다", () => {
  // 🔴 앵커가 필요한 이유: 앞 토큰만 잘라 내려가면 상품 명사를 잃는다.
  //    실측(2026-09-02): "모던 안심 위생 칼블럭 … 칼꽂이" 의 3토큰 단이 "모던 안심 위생"이 되어
  //    다나와가 "모던 하우스 안심 계란보관함"(유사도 0.23)을 물어 왔다.
  // 🔴 그런데 앵커를 **강제하면** 반대 사고가 난다. 실측(2026-09-03):
  //    "모벵스턴 스텐레스 수저통 … 칼꽂이 블럭" 을 앵커(칼꽂이)와 치면 0건인데,
  //    앵커 없이 "모벵스턴 스텐 수저통" 으로 치면 2건이 나온다 — 그게 그 상품이다.
  //    다나와가 그 상품을 "수저통"으로 분류하고 있기 때문이다.
  //    도매 제목의 상품명과 시장의 분류가 다를 수 있으므로 양쪽을 다 태운다.
  const bare = productSearchQueries("모던 안심 위생 칼블럭 블랙 칼꽂이 칼보관함 칼집 거치대");
  assert.ok(bare.includes("모던 안심 위생"), "앵커가 없으면 종전 동작을 유지한다");

  const both = productSearchQueries("모던 안심 위생 칼블럭 블랙 칼꽂이 칼보관함 칼집 거치대", "칼꽂이");
  assert.ok(both.some((q) => q.includes("칼꽂이")), `앵커 단이 있어야 한다 — ${JSON.stringify(both)}`);
  assert.ok(both.some((q) => !q.includes("칼꽂이")), `앵커 없는 단도 있어야 한다 — ${JSON.stringify(both)}`);
  // 앵커 단이 먼저다 — 대개 맞고, 아닐 때만 뒤로 넘어간다.
  assert.ok(both[0].includes("칼꽂이"));
});

test("특정 상품 검색은 1건이면 충분하다 — 시세 분포와 목적이 다르다", async () => {
  // 🔴 실사고(2026-09-03): 최소 3건 규칙이 진짜 짝을 버렸다.
  //    다나와에 "모벵스턴 스텐 수저통" 2건 · "토끼 국자 거치대" 1건이 **실제로 있었는데**
  //    "가격 표본 0건 (최소 3건)" 으로 폐기됐다. 상품 검색 실패 44% 의 주범이었다.
  const { PRODUCT_MIN_SAMPLES } = await import("../lib/marketSearch.ts");
  assert.equal(PRODUCT_MIN_SAMPLES, 1, "그게 그 상품이면 1건으로 끝이다");
});

test("동일상품이 없으면 권장가는 최소마진가(100원 올림) — 같은 종류 시세 평균은 넘지 않는지만 본다(대표님 2026-10-18)", () => {
  // 🔴 대표님 재확정(2026-10-18): "동일상품 진짜 없으면 비슷한 상품의 시세 가운데로 정하는 게 아니라, 비슷한 시세 평균을 보긴 하는데
  //    그보다 최소마진가로만 세팅". 폐기: 2026-09-03 "비슷한 상품군 중앙값 ±5%에 건다".
  const market: MarketRow[] = [1_800, 1_900, 2_000, 2_100, 2_200].map((price) => ({
    name: "x", price, source: "danawa_live", link: null,
  }));
  const r = suggestedPrice(1_000, 0, "C", market, 0.15);
  assert.ok(r);
  assert.equal(r!.price, Math.ceil(r!.floor / 100) * 100, "최소마진가를 100원 올려 건다");
  assert.equal(r!.price, 1_400);
  assert.equal(r!.low, r!.price, "폭 없음 — 한 값");
  assert.equal(r!.high, r!.price, "폭 없음 — 한 값");
  assert.equal(r!.saleBasis, "predicted");
  assert.equal(r!.withinMarket, true, "평균 2,000원 이하");
  assert.equal(r!.basis, "최소마진가 1,400원 — 동일상품 없음 · 같은 종류 상품 5건(1,800~2,200원) 평균 2,000원 아래");
});

test("신규등록 가격은 유사상품의 사분위 가격대를 함께 남긴다", () => {
  const market: MarketRow[] = [8_000, 12_000, 20_000, 30_000].map((price) => ({
    name: "x", price, source: "danawa_live", link: null,
  }));
  const e = marketPriceEvidence(market);
  assert.equal(e.sampleN, 4);
  assert.equal(e.low, 8_000);
  assert.equal(e.p25, 8_000);
  assert.equal(e.median, 16_000, "짝수 표본은 가운데 두 값의 평균");
  assert.equal(e.p75, 20_000);
  assert.equal(e.high, 30_000);
});

test("최소마진가가 같은 종류 시세 평균보다 비싸면 이길 수 없다 — 권장가는 최소마진가 그대로, 문구가 비추천(등록 안 함)을 말한다", () => {
  // 🔴 대표님 2026-10-18: 판매가는 최소마진가. 평균보다 비싸면 판정이 비추천이고 등록하지 않는다(lib/margin.ts judgeSale · lib/pricing.ts).
  const market: MarketRow[] = [1_800, 1_900, 2_000, 2_100, 2_200].map((price) => ({
    name: "x", price, source: "danawa_live", link: null,
  }));
  // 매입 1,800 이면 마진 15% 를 내려면 평균 2,000원보다 높게 걸어야 한다(최소마진가 2,466원).
  const r = suggestedPrice(1_800, 0, "C", market, 0.15);
  assert.ok(r);
  assert.equal(r!.floor, 2_466);
  assert.equal(r!.price, 2_500, "최소마진가 100원 올림 — 평균(2,000원)으로 깎지 않는다");
  assert.equal(r!.low, 2_500);
  assert.match(r!.basis, /평균 2,000원 · 평균보다 비싸 비추천\(등록 안 함\)$/);
  assert.equal(r!.withinMarket, false);
});

test("최소마진가(100원 올림)가 같은 종류 평균 이하면 시장 안, 바로 위(평균 초과)는 비추천(대표님 2026-10-18)", () => {
  const market: MarketRow[] = [1_800, 1_900, 2_000, 2_100, 2_200].map((price) => ({
    name: "x", price, source: "danawa_live", link: null,
  }));
  // 경계 — 매입 1,460 → 최소마진가 ⌈1,460 ÷ 0.7301⌉ = 2,000원 = 평균: 추천 쪽.
  const at = suggestedPrice(1_460, 0, "C", market, 0.15);
  assert.ok(at);
  assert.equal(at!.floor, 2_000);
  assert.equal(at!.price, 2_000);
  assert.equal(at!.low, 2_000, `권장가(${at!.low})가 최소마진가(${at!.floor}) 아래면 안 된다`);
  assert.equal(at!.withinMarket, true);
  assert.doesNotMatch(at!.basis, /비추천/);
  // 바로 다음 — 매입 1,461 → 역산 2,001원이지만 calcMargin 반올림으로 마진율 14.99% 라 최소마진가는 2,002원(lib/margin.ts minMarginPrice)
  //    → 100원 올림 2,100원 > 평균 2,000원: 평균으로 깎지 않고 문구가 비추천
  const over = suggestedPrice(1_461, 0, "C", market, 0.15);
  assert.ok(over);
  assert.equal(over!.floor, 2_002);
  assert.equal(over!.price, 2_100);
  assert.equal(over!.low, 2_100);
  assert.equal(over!.withinMarket, false);
  assert.match(over!.basis, /평균보다 비싸 비추천\(등록 안 함\)/);
});

test("같은 종류 상품군 표본이 없으면 판매가 미상 — 최소마진가를 임시로 적고 그렇게 말한다", () => {
  const r = suggestedPrice(1_000, 0, "C", [], 0.2);
  assert.ok(r);
  assert.equal(r!.withinMarket, false);
  assert.equal(r!.saleBasis, "unknown");
  assert.match(r!.basis, /판매가 미상 — 같은 종류 상품군 시세가 없어 최소마진가 [\d,]+원\(최소마진 20%\)을 임시로 적었습니다\(판매가 근거 아님 · 판단 보류\)/);
  assert.equal(r!.price, r!.floor);
  // 표본이 밴드 최소치(3건)에 못 미치면 같은 결과 — 2건은 분포가 아니다
  const row = (price: number): MarketRow => ({ name: "x", price, source: "danawa_live", link: null });
  const two = suggestedPrice(1_000, 0, "C", [row(5_000), row(6_000)], 0.2);
  assert.equal(two!.saleBasis, "unknown");
  const three = suggestedPrice(1_000, 0, "C", [row(5_000), row(6_000), row(7_000)], 0.2);
  assert.equal(three!.saleBasis, "predicted", "3건부터 같은 종류 시세(평균 6,000원)를 기준으로 본다");
  assert.equal(three!.price, Math.ceil(three!.floor / 100) * 100, "판매가는 시세 중앙값(6,000원)이 아니라 최소마진가(100원 올림) — 대표님 2026-10-18");
  assert.equal(three!.withinMarket, true);
});

test("후보가 하나도 안 닮았으면 1등을 고르지 않고 짝 없음으로 둔다", () => {
  const rows: MarketRow[] = [
    { name: "모던 하우스 안심 계란보관함 2구", price: 1_387, source: "danawa_live", link: null },
  ];
  assert.equal(pairWithMarket("모던 안심 위생 칼블럭 블랙 칼꽂이", rows, "칼꽂이"), null);
});

test("판매가 상한은 전 판매처 최저 합계다 — 쿠팡 판매처만 보지 않고, 쿠팡 최저는 따로 적는다(대표님 2026-10-18)", async () => {
  // 실측(2026-09-02, 모벵스턴 수저통 pcode=30983516): 다나와 검색 대표가 9,900원(데몬하우스, 배송비 3,000원) ·
  //    롯데ON 10,900원 무료배송 · 쿠팡 11,860원 + 3,000원. 옛 규칙은 쿠팡 게시가(11,860원)를 우선했다.
  // 🔴 2026-10-18: 같은 물건을 고객이 가장 싸게 사는 값(가격+배송비)이 우리 판매가 상한이다 — 롯데ON 합계 10,900원.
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
          inventory: 300, domeMoq: 1, returnShippingFee: 3_000, resaleMinimum: 0,
          priceSupply: 6_000, priceDome: 6_000, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1,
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
            image: "https://img.danuri.io/catalog-image/x.jpg",
          },
        };
      },
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const row = result.data;
  assert.equal(row.competition?.priceUsed, 10_900, "전 판매처 최저 합계(롯데ON 10,900 + 0)를 판매가 상한으로 쓴다");
  assert.equal(row.competition?.priceSource, "전 판매처 최저가", "최저가 쿠팡 오퍼가 아니면 쿠팡 게시가라 부르지 않는다");
  assert.equal(row.competition?.coupangLowest, 11_860, "쿠팡 최저는 따로 적는다");
  assert.equal(row.competition?.sellerCount, 3, "판매처 수가 곧 경쟁 상황이다");
  assert.equal(row.sale?.price, 10_900);
  assert.equal(row.sale?.shippingFee, 0, "선택한 바로 그 오퍼(롯데ON) 배송비를 보존한다");
  assert.equal(row.saleDecision.basis, "same", "리뷰 수를 몰라도 동일상품이 기준");
  assert.ok(row.margin, "동일상품이 있으면 마진을 낸다");
  // 🔴 화면에 보이는 판매가와 판정 기준가는 같아야 한다. 검색 대표가 9,900원은 데몬하우스 오퍼이고 판매처 목록에서
  //    그 배송비가 3,000원(합계 12,900원)으로 확인됐다 — 배송비를 모른다고 0원으로 보면 상한이 3,000원 낮게 잡힌다.
  assert.equal(row.saleDecision.price, 10_900, "동일상품 최저 합계 = 롯데ON 10,900원(데몬하우스 9,900 + 3,000 = 12,900원이 아니다)");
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
          inventory: 300, domeMoq: 1, returnShippingFee: 3_000, resaleMinimum: 0,
          priceSupply: 6_000, priceDome: 6_000, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1,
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
          image: null,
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
          inventory: 0, domeMoq: 1, returnShippingFee: 0, resaleMinimum: 0,
          priceSupply: 5_900, priceDome: 5_900, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1,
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
  assert.ok(blockers.includes("공급사 재고 0 — 품절"), "재고 0 은 품절 게이트다");
  assert.equal(result.data.operations?.stockRisk, "미확인");
  // 채점도 같은 게이트를 본다 — 목록에서 좋아 보여도 상세에서 품절이면 최하위다.
  assert.match(result.data.scored.blocked ?? "", /공급사 재고 0 — 품절/);
  assert.equal(result.data.grade, "D");
  assert.equal(result.data.operations?.resaleMinimum, null, "최소 재판매가 0 은 '없음'이다");
});

test("공급사 최소 재판매가는 신규등록 하한을 올리고 그 하한으로 사업성을 다시 판다", async () => {
  const database = db();
  const band = [
    { title: "웰굿즈 싱크대 칼 꽂이 칼 블럭 부착식", price: 8_400, link: null },
    { title: "키밍 싱크대 칼 꽂이 칼 블럭 걸이형", price: 9_900, link: null },
    { title: "우일 씽크대 위생 칼집 칼 꽂이", price: 11_200, link: null },
  ];
  const cheap = (resaleMinimum: number) =>
    detailDeps({
      searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: band } }),
      supplyDetail: async () => ({
        ok: true,
        data: {
          title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", thumbOriginal: "https://cdn/x.jpg", imageReusable: true,
          optionCount: 1, categoryPath: [], countryName: "중국", manufacturer: "로에드", model: "",
          inventory: 500, domeMoq: 1, returnShippingFee: 3_000, resaleMinimum,
          priceSupply: 3_000, priceDome: 3_000, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1,
          shippingFee: 0, shippingBearer: "C",
        },
      }),
    });

  const free = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, cheap(0));
  assert.ok(free.ok && free.data.suggested);
  if (!free.ok || !free.data.suggested) return;
  assert.ok(free.data.suggested.floor < 9_900, `마진 하한만이면 시세 안이다 — 실제 ${free.data.suggested.floor}`);
  assert.notEqual(free.data.suggested.viability, "uncompetitive");

  const bound = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, cheap(12_000));
  assert.ok(bound.ok && bound.data.suggested);
  if (!bound.ok || !bound.data.suggested) return;
  assert.equal(bound.data.operations?.resaleMinimum, 12_000);
  assert.equal(bound.data.suggested.floor, 12_000, "하한 = max(최소마진가, 최소 재판매가)");
  // 🔴 동일상품이 없으면 판매가 = 하한(최소마진가·재판매가 중 큰 값, 100원 올림 — 대표님 2026-10-18). 같은 종류 평균 9,833원보다 비싸 시장 밖이다.
  assert.equal(bound.data.suggested.price, 12_000, "판매가는 하한(재판매가 12,000원) — 시세 중앙값(9,900원)이 아니다");
  assert.equal(bound.data.suggested.withinMarket, false);
  assert.equal(bound.data.suggested.viability, "uncompetitive", "하한이 유사상품 상위 25%(9,900원)보다 비싸다");
  assert.equal(bound.data.saleDecision.judgement, "비추천", "최소마진은 넘어도 공급사 규정이 시세 평균보다 비싸면 비추천");
  // 재판매가는 판정 단일 규칙(lib/margin.ts judgeSale) 안에서 본다 — 판정이 받은 재판매가를 그대로 싣는다
  assert.match(bound.data.saleDecision.reason, /^같은 종류 시세 평균 9,833원 < 공급사 최소 재판매가 12,000원/);
  assert.equal(free.data.suggested.price, Math.ceil(free.data.suggested.floor / 100) * 100, "재판매가가 없으면 최소마진가(100원 올림)");
  assert.equal(bound.data.saleDecision.resaleMinimum, 12_000);
  assert.equal(free.data.saleDecision.resaleMinimum, null, "0 = 미설정");
  assert.equal(free.data.saleDecision.judgement, "추천", "규정이 없으면 같은 판매가가 추천");
  database.close();
});

test("동일상품 실판매가가 공급사 최소 재판매가보다 낮으면 조건에서 떨어진다 — 그 가격엔 못 판다", async () => {
  const database = db();
  const result = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, detailDeps({
    // "네 갈래 판정" ① 과 같은 표본 — 브랜드가 같은 1건이 확정 짝, 나머지는 밴드다.
    searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [
      { title: "로에드 스테인레스 칼 블럭 칼 꽂이 칼집", price: 7_920, link: null },
      { title: "웰굿즈 싱크대 칼 꽂이 칼 블럭 부착식", price: 8_400, link: null },
      { title: "키밍 싱크대 칼 꽂이 칼 블럭 걸이형", price: 9_900, link: null },
      { title: "우일 씽크대 위생 칼집 칼 꽂이", price: 11_200, link: null },
    ] } }),
    supplyDetail: async () => ({
      ok: true,
      data: {
        title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", thumbOriginal: "https://cdn/x.jpg", imageReusable: true,
        optionCount: 1, categoryPath: [], countryName: "중국", manufacturer: "로에드", model: "",
        inventory: 500, domeMoq: 1, returnShippingFee: 3_000, resaleMinimum: 9_000,
        priceSupply: 3_000, priceDome: 3_000, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1,
        shippingFee: 0, shippingBearer: "C",
      },
    }),
  }));
  assert.ok(result.ok && result.data.sale, `확정 짝이어야 한다 — ${result.ok ? result.data.quadrant : result.reason}`);
  if (!result.ok) return;
  const v = judge(result.data, SEARCH_CRITERIA);
  assert.equal(v.pass, false);
  assert.ok(
    v.failures.some((f) => /공급사 최소 재판매가 9,000원 > 시장 게시가 7,920원/.test(f.why)),
    JSON.stringify(v.failures),
  );
  database.close();
});

test("판매 방식별 최소마진 — 사입은 사입 기준으로 하한·등급을 매기고, 생략하면 위탁 기준을 따른다", async () => {
  const database = db();
  seedMarket(database, "칼꽂이", [
    ["칼블럭 A", 8_000],
    ["칼블럭 B", 12_000],
    ["칼블럭 C", 20_000],
    ["칼블럭 D", 30_000],
  ]);
  const both = deps({
    searchSupply: async () => ({
      ok: true,
      data: { totalCount: 1, items: [{ no: "1", title: "로에드 스테인레스 칼블럭 칼꽂이 칼집", price: 5_900, moq: 1, shipFee: 3_000, shipBearer: "P", url: null }] },
    }),
  });
  const floors = (rows: { id: string; suggested: { floor: number } | null; scored: { components: { key: string; formula: string }[] } }[]) => {
    const supply = rows.find((r) => r.id === "supply:1")!;
    const dome = rows.find((r) => r.id === "dome:1")!;
    return {
      supply: supply.suggested!.floor,
      dome: dome.suggested!.floor,
      domeFormula: dome.scored.components.find((c) => c.key === "margin")!.formula,
      supplyFormula: supply.scored.components.find((c) => c.key === "margin")!.formula,
    };
  };

  const split = await resolveProducts(database, { keyword: "칼꽂이", minMarginRate: 0.10, minMarginRateDome: 0.15 }, both);
  assert.ok(split.ok);
  if (!split.ok) return;
  const s = floors(split.data);
  assert.ok(s.dome > s.supply, `사입 15% 하한(${s.dome})이 위탁 10% 하한(${s.supply})보다 높다`);
  assert.match(s.domeFormula, /최소 15%/);
  assert.match(s.supplyFormula, /최소 10%/);

  // 기존 호출(minMarginRate=0 으로 전부 보기)은 사입도 같은 값을 쓴다.
  const all = await resolveProducts(database, { keyword: "칼꽂이", minMarginRate: 0 }, both);
  assert.ok(all.ok);
  if (!all.ok) return;
  const a = floors(all.data);
  assert.equal(a.dome, a.supply);
  database.close();
});

test("5배 차이 나는 후보는 짝이 아니라 시세 밴드로 간다", async () => {
  // 🔴 실사고(2026-09-02): 매입 3,500원 도매 상품에 16,700원(유사도 0.46)이 붙어
  //    "마진 48.9%"로 표시됐다. 4.8배는 같은 물건의 유통 배수가 아니다.
  //    어중간하게 닮은 것을 하나 골라 "그 상품"이라 부르지 않는다 — 전부 모아 시세로 쓴다.
  const rows: MarketRow[] = [
    { name: "나인딜즈 쿠지나인 모던 칼 블럭 물빠짐 보관함", price: 16_700, source: "danawa_live", link: null },
    { name: "웰굿즈 싱크대 칼 꽂이 칼 블럭 부착식", price: 8_400, source: "danawa_live", link: null },
    { name: "키밍 싱크대 칼 꽂이 칼 블럭 걸이형", price: 9_900, source: "danawa_live", link: null },
    { name: "우일 씽크대 위생 칼집 칼 꽂이 보관함", price: 11_200, source: "danawa_live", link: null },
  ];
  const { confirmed, band } = classifyMarket("모던 안심 위생 칼블럭 블랙 칼꽂이", rows, 3_500, "칼꽂이");

  assert.equal(confirmed, null, "브랜드도 안 맞고 유사도도 낮으면 확정 짝이 아니다");
  assert.ok(band, "대신 비슷한 상품들이 시세를 말한다");
  assert.equal(band!.samples.length, 4);
  assert.equal(band!.low, 8_400);
  assert.equal(band!.high, 16_700);
  // 매입 3,500 기준 배수의 중앙값 — 이 상품군의 통상 유통 배수
  assert.ok(band!.ratioMedian > 2 && band!.ratioMedian < 4, `실제 ${band!.ratioMedian.toFixed(2)}배`);
});

test("확정 짝이 있으면 그것만 짝이고 나머지는 밴드다", () => {
  const rows: MarketRow[] = [
    { name: "로에드 스테인레스 칼 블럭 칼 꽂이 칼집", price: 7_920, source: "danawa_live", link: null },
    { name: "제우스원목 칼 블럭 소나무칼집", price: 22_410, source: "danawa_live", link: null },
    { name: "푸코 스텐 칼 꽂이 보관함", price: 18_490, source: "danawa_live", link: null },
    { name: "살림마녀 스텐 칼 블럭 칼 꽂이 보관함", price: 31_800, source: "danawa_live", link: null },
    { name: "웰굿즈 싱크대 칼 꽂이 칼 블럭 부착식", price: 8_400, source: "danawa_live", link: null },
    { name: "키밍 스테인레스 칼 블럭 칼 꽂이", price: 9_900, source: "danawa_live", link: null },
  ];
  const { confirmed, band } = classifyMarket("로에드 스테인레스 칼블럭 칼꽂이 칼집", rows, 5_900, "칼꽂이");
  assert.equal(confirmed?.row.price, 7_920, "브랜드가 같은 것이 확정 짝이다");
  assert.ok(band, "나머지는 밴드");
  assert.ok(!band!.samples.some((x) => x.price === 7_920), "확정 짝은 밴드에서 뺀다");
});

test("표본이 2건 이하면 밴드로 치지 않는다 — 분포가 아니라 우연이다", () => {
  const rows: MarketRow[] = [
    { name: "웰굿즈 싱크대 칼 꽂이 칼 블럭", price: 8_400, source: "danawa_live", link: null },
    { name: "키밍 싱크대 칼 꽂이 칼 블럭", price: 9_900, source: "danawa_live", link: null },
  ];
  const { band } = classifyMarket("모던 안심 위생 칼블럭 칼꽂이", rows, 3_500, "칼꽂이");
  assert.equal(band, null);
});

test("네 갈래 판정 — 확정 / 시세 / 미지", async () => {
  const database = db();
  const three = [
    ["웰굿즈 싱크대 칼 꽂이 칼 블럭 부착식", 8_400],
    ["키밍 싱크대 칼 꽂이 칼 블럭 걸이형", 9_900],
    ["우일 씽크대 위생 칼집 칼 꽂이", 11_200],
  ];

  // ① 확정 — 브랜드가 같은 상품이 시장에 있다
  const a = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, detailDeps({
    searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [
      { title: "로에드 스테인레스 칼 블럭 칼 꽂이 칼집", price: 7_920, link: null },
      ...three.map(([title, price]) => ({ title: title as string, price: price as number, link: null })),
    ] } }),
  }));
  assert.ok(a.ok && a.data.quadrant === "confirmed", `실제 ${a.ok ? a.data.quadrant : a.reason}`);

  // ② 시세 — 같은 상품은 없고 비슷한 것만 있다
  const b = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, detailDeps({
    searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items:
      three.map(([title, price]) => ({ title: title as string, price: price as number, link: null })) } }),
  }));
  assert.ok(b.ok && b.data.quadrant === "band", `실제 ${b.ok ? b.data.quadrant : b.reason}`);
  assert.ok(b.ok && b.data.band, "밴드가 채워진다");
  assert.ok(b.ok && b.data.suggested, "밴드에서 추천가가 나온다");
  assert.equal(b.ok && b.data.sale, null, "확정 짝은 없다");
  if (b.ok && b.data.suggested) {
    assert.equal(b.data.suggested.marketEvidence!.source, "band", "동일상품 대신 직접검색 유사상품 밴드를 우선한다");
    assert.equal(b.data.suggested.marketEvidence!.sampleN, 3);
    assert.equal(b.data.suggested.marketEvidence!.median, 9_900);
    assert.equal(b.data.suggested.viability, "uncompetitive", "최소마진가가 유사상품 상위 25%보다 비싸면 내린다");
  }

  // ③ 미지 — 비슷한 것조차 없다
  const c = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, detailDeps({
    searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [
      { title: "전혀 다른 물건 계란보관함", price: 1_387, link: null },
    ] } }),
  }));
  assert.ok(c.ok && c.data.quadrant === "unknown", `실제 ${c.ok ? c.data.quadrant : c.reason}`);
  database.close();
});

test("추천가는 키워드 표본보다 이 상품의 시세 밴드를 먼저 쓴다", async () => {
  const database = db();
  // 키워드 표본은 훨씬 비싼 물건들 — 이걸 쓰면 추천가가 부풀려진다.
  seedMarket(database, "칼꽂이", [
    ["비싼 칼블럭 A", 40_000], ["비싼 칼블럭 B", 50_000],
    ["비싼 칼블럭 C", 60_000], ["비싼 칼블럭 D", 70_000],
  ]);
  const result = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "1" }, detailDeps({
    searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [
      { title: "웰굿즈 싱크대 칼 꽂이 칼 블럭", price: 8_400, link: null },
      { title: "키밍 싱크대 칼 꽂이 칼 블럭", price: 9_900, link: null },
      { title: "우일 씽크대 위생 칼집 칼 꽂이", price: 11_200, link: null },
    ] } }),
  }));
  assert.ok(result.ok);
  if (!result.ok) return;
  // 밴드(8,400~11,200)에서 나와야지 키워드 표본(40,000~70,000)에서 나오면 안 된다.
  assert.ok(result.data.suggested!.price < 20_000, `실제 ${result.data.suggested!.price.toLocaleString()}원`);
  database.close();
});

test("해외 후보에 국내 시세를 붙여 기회인지 판정한다", async () => {
  // 대표님 지시: "해외에 싸게 파는게 있으면 그 물건을 국내 판매처 검색해서 얼마에 팔리는지".
  const overseas = [
    { title: "Knife Block Holder", site: "aliexpress", url: "https://x", priceKrw: 3_000,
      landedKrw: 3_560, shippingMissing: true, note: "국제배송비 미반영", domestic: null },
    { title: "Cheap Rack", site: "temu", url: "https://y", priceKrw: null,
      landedKrw: null, shippingMissing: true, note: "국제배송비 미반영", domestic: null },
  ];
  const out = await attachDomesticPrice("칼꽂이", overseas, {
    searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [
      { title: "칼블럭 A", price: 8_000, link: null },
      { title: "칼블럭 B", price: 12_000, link: null },
      { title: "칼블럭 C", price: 20_000, link: null },
      { title: "칼블럭 D", price: 30_000, link: null },
    ] } }),
  });
  assert.equal(out[0].domestic?.entryPrice, 12_000, "국내 하위 25% 지점에 건다고 본다");
  assert.equal(out[0].domestic?.sampleN, 4);
  assert.ok(out[0].domestic!.marginRate > 0.5, `해외 3,560 → 국내 12,000 = ${(out[0].domestic!.marginRate*100).toFixed(1)}%`);
  assert.equal(out[0].domestic?.worth, true, "최소 마진을 넘기면 해외 신규상품 후보로 유지한다");
  // 원가를 모르는 후보는 국내 시세를 붙여도 판정할 수 없다 — 지어내지 않는다.
  assert.equal(out[1].domestic, null);
});

test("가격 격차가 커도 해외 신규상품 후보는 죽이지 않고 경고만 남긴다", async () => {
  // 🔴 실사고(2026-09-02): "칼꽂이"가 Exa 번역에서 "knife sharpener"(칼갈이)로 오역돼
  //    831원짜리 숫돌이 12,370원짜리 칼꽂이 시세와 붙어 "마진 78.1% 해볼 만함"으로 나왔다.
  //    번역 오류는 여기서 못 잡지만, 비현실적인 배수는 잡아 판정을 보류할 수 있다.
  const out = await attachDomesticPrice(
    "칼꽂이",
    [{ title: "Diamond Sharpening Stone", site: "aliexpress", url: "https://x", priceKrw: 700,
       landedKrw: 831, shippingMissing: true, note: "", domestic: null }],
    {
      searchMarket: async () => ({ ok: true, data: { source: "danawa_live", items: [
        { title: "칼꽂이 A", price: 9_000, link: null },
        { title: "칼꽂이 B", price: 12_370, link: null },
        { title: "칼꽂이 C", price: 20_000, link: null },
        { title: "칼꽂이 D", price: 30_000, link: null },
      ] } }),
    },
  );
  const d = out[0].domestic!;
  assert.ok(d.ratio > 8, `국내 12,370 ÷ 해외 831 = ${d.ratio.toFixed(1)}배`);
  assert.equal(d.implausible, true, "가격 격차가 큰 것은 경고 신호로 남긴다");
  assert.equal(d.worth, true, "신규상품 발굴은 동일 SKU 매칭이 아니므로 가격 격차만으로 기회를 죽이지 않는다");
  assert.ok(d.marginRate > 0.5);
});

test("해외 검색어를 그대로 올려 오역을 사람이 알아볼 수 있게 한다", async () => {
  const r = await resolveOverseas("칼꽂이", {
    searchOverseas: async () => ({
      ok: true,
      data: {
        query: "knife sharpener",
        translated: true,
        translateNote: null,
        items: [{ title: "Knife Sharpener", site: "aliexpress", url: "u",
                  priceKrw: 1_000, landedKrw: 1_200, shippingMissing: true }],
      },
    }),
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  // "칼꽂이"를 "knife sharpener"(칼갈이)로 번역한 것이 화면에 그대로 보여야 한다.
  assert.equal(r.data.query, "knife sharpener");
  assert.equal(r.data.translated, true);
});

test("사진이 다르면 확정을 거두고 시세 밴드로 내린다 — 틀린 마진을 내느니 모른다고 한다", async () => {
  // 🔴 실측(2026-09-02): 제목·브랜드가 다 맞아도 규격이 다를 수 있다.
  //    로에드 스테인레스 ↔ 로에드 스테인레스 = 거리 1(same)
  //    로에드 스테인레스 ↔ 로에드 원목 = 25 · ↔ 로에드 서랍형 = 27(different)
  //    제목으로는 셋 다 "로에드 칼블럭"이라 구별이 불가능하다.
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps({
      searchMarket: async () => ({
        ok: true,
        data: {
          source: "danawa_live",
          items: [
            { title: "로에드 스테인레스 칼 블럭 칼 꽂이 칼집", price: 7_760, link: null },
            { title: "웰굿즈 싱크대 칼 꽂이 칼 블럭", price: 8_400, link: null },
            { title: "키밍 스테인레스 칼 블럭 칼 꽂이", price: 9_900, link: null },
            { title: "우일 씽크대 위생 칼집 칼 꽂이", price: 11_200, link: null },
          ],
        },
      }),
      compareImages: async () => ({ distance: 25, verdict: "different", reason: null }),
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.sale, null, "사진이 다르면 짝이 아니다");
  assert.equal(result.data.margin, null, "짝이 아니면 마진을 만들지 않는다");
  assert.equal(result.data.quadrant, "band", "대신 시세로 내려간다");
  assert.match(result.data.missing.find((m) => m.field === "sale")!.reason, /대표이미지가 다릅니다/);
  database.close();
});

test("사진까지 맞으면 근거 등급이 image 로 올라간다", async () => {
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps({ compareImages: async () => ({ distance: 1, verdict: "same", reason: null }) }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.sale?.basis, "image", "제목이 아니라 사진이 근거다");
  assert.equal(result.data.sale?.imageMatch?.distance, 1);
  const certainty = result.data.scored.components.find((c) => c.key === "certainty");
  assert.equal(certainty?.value, 1, "1급 근거는 확실성 만점");
  database.close();
});

test("사진을 못 읽었으면 확정을 거두지 않는다 — 못 본 것과 다른 것은 다르다", async () => {
  const database = db();
  const result = await resolveProductDetail(
    database,
    { keyword: "칼꽂이", origin: "supply", no: "1" },
    detailDeps({
      compareImages: async () => ({ distance: Number.NaN, verdict: "unclear", reason: "시장 상품에 대표이미지가 없습니다" }),
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.data.sale, "사진을 못 봤다고 짝을 버리면 멀쩡한 짝이 떨어진다");
  assert.equal(result.data.sale?.basis, "title", "다만 근거는 제목까지다");
  assert.match(result.data.sale?.imageMatch?.reason ?? "", /대표이미지가 없습니다/);
  database.close();
});

test("🔴 칼이 든 세트는 빈 칼꽂이의 시세가 아니다 — 밴드에서 뺀다", () => {
  // 실측(2026-09-03): 매입 11,600원짜리 **빈 칼꽂이**의 밴드에 칼 세트 4건이 들어가
  // 중앙값이 29,850원(2.6배)이 됐다. 그 값에 올리면 안 팔린다.
  const rows: MarketRow[] = [
    { name: "조셉조셉 듀오 칼 블럭 나이프 5종", price: 56_910, source: "danawa_live", link: null },
    { name: "로얄티라인 스위스 8종 스테인레스 칼 블럭 세트", price: 93_900, source: "danawa_live", link: null },
    { name: "도루코 마이셰프 뉴베이직 4-1호 칼 블럭 4종", price: 26_940, source: "danawa_live", link: null },
    { name: "푸코 스텐 칼 꽂이 칼 블럭 보관함 지문방지", price: 19_090, source: "danawa_live", link: null },
    { name: "살림마녀 스텐 칼 꽂이 보관함 칼 블럭", price: 31_800, source: "danawa_live", link: null },
    { name: "나인딜즈 쿠지나인 스테인리스 멀티 칼 블럭", price: 12_590, source: "danawa_live", link: null },
    { name: "푸코 스텐레스 칼 블럭 칼 꽂이 멀티홀더", price: 27_900, source: "danawa_live", link: null },
  ];
  const { band } = classifyMarket("스테인리스 칼블럭 칼꽂이", rows, 11_600, "칼꽂이");
  assert.ok(band);
  const titles = band!.samples.map((s) => s.title);
  for (const set of ["나이프 5종", "8종", "4종"]) {
    assert.ok(!titles.some((t) => t.includes(set)), `세트가 남았다 — ${titles.join(" / ")}`);
  }
  assert.equal(band!.samples.length, 4, "꽂이 4건만 남는다");
  assert.ok(band!.median < 29_000, `세트를 빼면 중앙값이 내려간다 — 실제 ${band!.median}`);
});

test("🔴 자릿수가 다른 이상치는 밴드에서 잘린다", () => {
  // 실측(2026-09-03): "드라이작 칼블럭 847,680원"이 밴드 상한에 앉아 있었다.
  // 중앙값은 버텼지만 상한이 오염되고, 추천가 범위가 거기서 나온다.
  const rows: MarketRow[] = [
    { name: "드라이작 칼 블럭 칼집 나이프 홀더 너도밤나무 우드", price: 847_680, source: "danawa_live", link: null },
    { name: "로에드 원목 칼 블럭 칼 꽂이 칼집 정리대", price: 8_440, source: "danawa_live", link: null },
    { name: "NHB 스테인레스 칼 꽂이 칼 블럭 칼집", price: 15_360, source: "danawa_live", link: null },
    { name: "우일 씽크대 위생 칼집 칼 꽂이 보관함", price: 3_500, source: "danawa_live", link: null },
    { name: "하우스데코 대나무 칼 꽂이 칼집 원목 칼 꽂이", price: 5_140, source: "danawa_live", link: null },
  ];
  const { band } = classifyMarket("칼꽂이 칼블럭 칼집 칼보관함 거치대", rows, 16_900, "칼꽂이");
  assert.ok(band);
  assert.ok(band!.high < 100_000, `847,680원이 상한에 남았다 — 실제 ${band!.high}`);
});

test("도매 상품 자체가 세트면 세트끼리 비교한다", () => {
  const rows: MarketRow[] = [
    { name: "조셉조셉 듀오 칼 블럭 나이프 5종", price: 56_910, source: "danawa_live", link: null },
    { name: "도루코 마이셰프 칼 블럭 5종", price: 26_940, source: "danawa_live", link: null },
    { name: "락앤락 원목 칼 블럭 세트", price: 56_060, source: "danawa_live", link: null },
  ];
  const { band } = classifyMarket("주방 칼블럭 칼세트 5종", rows, 20_000, "칼블럭");
  assert.ok(band, "세트 상품에는 세트가 시세다");
  assert.equal(band!.samples.length, 3);
});

test("세트를 빼고 표본이 부족하면 시세를 만들지 않는다 — 다른 구성 가격을 되살리지 않는다", () => {
  const rows: MarketRow[] = [
    { name: "조셉조셉 듀오 칼 블럭 나이프 5종", price: 56_910, source: "danawa_live", link: null },
    { name: "도루코 마이셰프 칼 블럭 4종", price: 46_940, source: "danawa_live", link: null },
    { name: "푸코 스텐 칼 꽂이 칼 블럭 보관함", price: 39_090, source: "danawa_live", link: null },
  ];
  const { band } = classifyMarket("스테인리스 칼블럭 칼꽂이", rows, 20_000, "칼꽂이");
  assert.equal(band, null, "비교 가능한 상품이 1건뿐이면 밴드는 미확인이다");
});

test("'2개입'은 세트가 아니다 — 같은 물건을 여러 개 파는 것이다", () => {
  assert.equal(isBundle("스텐 수저통 2개입"), false);
  assert.equal(isBundle("칼꽂이 3개 묶음"), false);
  assert.equal(isBundle("조셉조셉 듀오 칼 블럭 나이프 5종"), true);
  assert.equal(isBundle("락앤락 원목 칼 블럭 세트"), true);
});

test("🔴 팔린 흔적이 있는 표본만으로 시세를 낸다 — 아무도 안 산 값은 시세가 아니다", () => {
  // 실측(2026-09-03, 네이버 배선 후 18건): 확정 짝은 18/18 인데 리뷰가 붙은 것은 1건뿐이었다.
  // 도매 제목으로 검색하면 같은 도매 상품을 올린 다른 위탁셀러가 잡히고 그들도 안 판다.
  const rows: MarketRow[] = [
    // 안 팔리는 위탁셀러들 — 값이 제각각이다
    { name: "스텐 수저통 물빠짐 3구", price: 30_000, source: "brightdata_naver", link: null, reviewCount: 0 },
    { name: "스텐 수저통 물빠짐 3구형", price: 28_000, source: "brightdata_naver", link: null, reviewCount: 0 },
    { name: "스텐 수저통 3구 걸이", price: 26_000, source: "brightdata_naver", link: null, reviewCount: 0 },
    // 실제로 팔리는 상품들
    { name: "퓨어셀 304 올스텐 3구 물빠짐 수저통", price: 12_000, source: "brightdata_naver", link: null, reviewCount: 1_791, rating: 4.84 },
    { name: "퓨애리 스텐304 물빠짐 수저통 수저정리함", price: 11_000, source: "brightdata_naver", link: null, reviewCount: 5_368, rating: 4.85 },
    { name: "밧드야 304 스텐 세로형 수저통", price: 13_000, source: "brightdata_naver", link: null, reviewCount: 1_739, rating: 4.87 },
  ];
  const band = priceBand("스텐 수저통 3구 물빠짐", rows, 5_000, "수저통");
  assert.ok(band);
  assert.equal(band!.soldSamples, 3, "리뷰 있는 3건만 남는다");
  assert.equal(band!.samples.length, 3);
  assert.ok(band!.samples.every((x) => (x.reviewCount ?? 0) > 0), `안 팔린 표본이 남았다 — ${JSON.stringify(band!.samples.map((x) => x.reviewCount))}`);
  assert.equal(band!.median, 12_000, "실판매 중앙값이지 위탁셀러 희망가가 아니다");
});

test("팔린 표본이 부족하면 있는 대로 쓴다 — 시세 없음(floor)보다는 낫다", () => {
  const rows: MarketRow[] = [
    { name: "스텐 수저통 물빠짐 3구", price: 30_000, source: "brightdata_naver", link: null, reviewCount: 0 },
    { name: "스텐 수저통 물빠짐 3구형", price: 28_000, source: "brightdata_naver", link: null, reviewCount: 0 },
    { name: "스텐 수저통 3구 걸이", price: 26_000, source: "brightdata_naver", link: null, reviewCount: 0 },
    { name: "퓨어셀 304 올스텐 3구 수저통", price: 12_000, source: "brightdata_naver", link: null, reviewCount: 1_791 },
  ];
  const band = priceBand("스텐 수저통 3구 물빠짐", rows, 5_000, "수저통");
  assert.ok(band, "리뷰 표본이 1건뿐이면 전부 쓴다");
  assert.equal(band!.samples.length, 4);
  assert.equal(band!.soldSamples, 1, "다만 몇 건이 진짜인지는 남긴다");
});

test("리뷰 수를 아예 못 받으면(다나와) 예전처럼 동작한다 — 모름이 표본을 죽이지 않는다", () => {
  const rows: MarketRow[] = [
    { name: "화인센스 웨이브 스텐 수저 통", price: 9_950, source: "danawa_live", link: null },
    { name: "빈플러스 스텐 물빠짐 수저 통", price: 19_394, source: "danawa_live", link: null },
    { name: "까사니 멜라 스텐 수저 통", price: 10_496, source: "danawa_live", link: null },
  ];
  const band = priceBand("스텐 수저통 3구 물빠짐", rows, 5_000, "수저통");
  assert.ok(band);
  assert.equal(band!.samples.length, 3);
  assert.equal(band!.soldSamples, 0, "모름은 0으로 세되 표본은 살린다");
});

test("확정 짝으로 쓴 상품은 밴드에서 뺀다 — 같은 것을 두 번 세지 않는다", () => {
  const same: MarketRow = { name: "로에드 스테인레스 칼블럭 칼꽂이", price: 7_920, source: "brightdata_naver", link: null, reviewCount: 12 };
  const rows: MarketRow[] = [
    same,
    // 실측에서 실제로 밴드에 들던 제목들이다(유사도 0.43~0.57).
    { name: "로에드 원목 칼블럭 칼꽂이 칼걸이 칼집 정리대", price: 8_440, source: "brightdata_naver", link: null, reviewCount: 30 },
    { name: "NHB 스테인레스 칼꽂이 칼블럭 칼집", price: 15_360, source: "brightdata_naver", link: null, reviewCount: 44 },
    { name: "하우스데코 대나무 칼꽂이 칼집 원목 칼블럭", price: 5_140, source: "brightdata_naver", link: null, reviewCount: 21 },
  ];
  const band = priceBand("로에드 스테인레스 칼블럭 칼꽂이 칼집", rows, 5_900, "칼꽂이", same);
  assert.ok(band);
  assert.ok(!band!.samples.some((x) => x.price === 7_920), "확정 짝이 밴드에 또 들어갔다");
  assert.equal(band!.samples.length, 3);
});

test("🔴 수량이 다르면 같은 값으로 비교하지 않는다 — 30캔 값과 1캔 값", () => {
  // 실측(product_match, 2026-09-03): 아래 두 짝이 verdict=matched 로 저장돼
  // 마진율 43.3% · 66.5% 라는 없는 이익을 만들었다.
  assert.equal(
    quantityVerdict("일화 프레주 스위트 복숭아 175ml x 30캔", "일화 프레주 스위트 복숭아 175ml"),
    "different",
  );
  assert.equal(
    quantityVerdict("이레 복숭아 아이스티 100입", "이레 복숭아 아이스 티 100T x8봉"),
    "different",
  );
  // 🔴 제목이 진짜로 같은 것은 통과시킨다. 이 건의 문제는 짝이 아니라 **시장가 쪽**이었다
  //    (900g 짜리에 36,690원이 붙어 있었다) — 매처가 할 일이 아니다.
  assert.equal(
    quantityVerdict("희창 아이스티 복숭아 900g x 1개", "희창 유업 희창 아이스 티 복숭아 900g"),
    "same",
  );
  // "3구"는 수량이 아니라 규격이다 — 여기서 세면 멀쩡한 짝이 다 죽는다.
  assert.equal(quantityVerdict("스텐 수저통 3구 물빠짐", "모벵스턴 스텐 수저통 3구"), "same");
  assert.equal(packSpec("100T x8봉").count, 800, "곱해야 실제 개수가 나온다");
});

test("🔴 수량이 다르면 마진을 계산하지 않는다", () => {
  const result = evaluateProductMatch(
    "일화 프레주 스위트 복숭아 175ml x 30캔",
    [{ title: "일화 프레주 스위트 복숭아 175ml", lowestPrice: 26_750, link: "", image: "", mallName: "m", productId: "1", reviewCount: null }],
    { cost: 8_100, shippingFee: 0, shippingBearer: "C" },
  );
  assert.equal(result.verdict, "no_match");
  assert.equal(result.marginRate, null, "적자든 흑자든 이 짝으로는 마진을 내면 안 된다");
  assert.match(result.note, /수량·용량이 다릅니다/);
});

test("🔴 일반명사 세 마디짜리 제목은 유사도가 1.0 이어도 확정 짝이 아니다", () => {
  // 실측: 도매 "남자 헬스장 신발"(9,000원)이 브랜드 운동화(25,760원)와 유사도 1.0 으로 붙어
  // 마진율 38.2% 가 나왔다. 토큰 3개가 상대 제목에 다 들어 있었을 뿐이다.
  const brandShoe = "라일리 Rly 남자 운동화 헬스장 신발 조깅화 가벼운 트레이닝화 S9662143";
  assert.equal(productSimilarity("남자 헬스장 신발", brandShoe), 1);
  assert.equal(matchSignal("남자 헬스장 신발", brandShoe).confidence, "comparable");
  const result = evaluateProductMatch(
    "남자 헬스장 신발",
    [{ title: brandShoe, lowestPrice: 25_760, link: "", image: "", mallName: "m", productId: "1", reviewCount: null }],
    { cost: 9_000, shippingFee: 0, shippingBearer: "C" },
  );
  assert.equal(result.verdict, "ambiguous");
  assert.equal(result.marginRate, null);
  // 🔴 브랜드가 맞으면 짧아도 근거가 있다 — 이건 계속 확정으로 남아야 한다.
  assert.equal(
    matchSignal("모벵스턴 스텐레스 수저통", "모벵스턴 스텐 수저통 홀더").confidence,
    "same",
  );
});

test("네이버 nvMid를 다나와 pcode로 사용하지 않는다", async()=>{
  const database=db();let offersCalled=false;
  const result=await resolveProductDetail(database,{keyword:"수저통",origin:"supply",no:"9",supplyPreference:{maxMoq:null,maxInitialCapital:null,allow:{consign:true,purchase:true,overseas:false}}},detailDeps({
    supplyDetail:async()=>({ok:true,data:{title:"모벵스턴 스텐레스 수저통 조리도구 홀더",thumbOriginal:"",imageReusable:true,optionCount:1,categoryPath:["주방"],countryName:"중국",manufacturer:"",model:"",inventory:10,domeMoq:1,returnShippingFee:3000,resaleMinimum:0,priceSupply:6000,priceDome:6000,priceSupplyTiers:[],priceDomeTiers:[],supplyUnit:1,domeUnit:1,shippingFee:0,shippingBearer:"C"}}),
    searchMarket:async()=>({ok:true,data:{source:"brightdata_naver",items:[{title:"모벵스턴 스텐 수저통 조리도구 홀더",price:9900,link:null,productId:"8899001122",reviewCount:10,rating:4.8}]}}),
    fetchOffers:async()=>{offersCalled=true;throw new Error("Naver id must not reach Danawa offers");}
  }));
  assert.equal(result.ok,true);assert.equal(offersCalled,false);database.close();
});

test("리뷰 0 동일상품가도 랭킹 마진·채점의 근거다(대표님 2026-10-18 — 판매 흔적 규칙 폐기)",async()=>{
  const database=db();const result=await resolveProductDetail(database,{keyword:"칼꽂이",origin:"supply",no:"9",supplyPreference:{maxMoq:null,maxInitialCapital:null,allow:{consign:true,purchase:true,overseas:false}}},detailDeps({
    supplyDetail:async()=>({ok:true,data:{title:"브랜드X 스텐 칼꽂이",thumbOriginal:"",imageReusable:true,optionCount:1,categoryPath:["주방"],countryName:"중국",manufacturer:"브랜드X",model:"",inventory:100,domeMoq:1,returnShippingFee:3000,resaleMinimum:0,priceSupply:5900,priceDome:5500,priceSupplyTiers:[],priceDomeTiers:[],supplyUnit:1,domeUnit:1,shippingFee:3000,shippingBearer:"P"}}),
    searchMarket:async()=>({ok:true,data:{source:"brightdata_naver",items:[{title:"브랜드X 스텐 칼꽂이",price:20000,link:null,productId:"n1",reviewCount:0},{title:"푸코 스텐 칼꽂이",price:9000,link:null,reviewCount:100},{title:"대건 스텐 칼꽂이",price:9500,link:null,reviewCount:80},{title:"모던 스텐 칼꽂이",price:10000,link:null,reviewCount:60}]}})
  }));assert.equal(result.ok,true);if(!result.ok)return;assert.equal(result.data.sale?.priceEvidence,"listed");assert.equal(result.data.saleDecision.basis,"same","리뷰 0 이어도 같은 물건이 그 값에 걸려 있다");assert.equal(result.data.margin?.rate,0.4362,"동일상품 20,000원 기준 마진 — 같은 종류(9,000~10,000원)로 내려가지 않는다");const raw=result.data.scored.components.find(x=>x.key==="margin")?.raw??"";assert.match(raw,/^43\.6%/);assert.equal(result.data.grade,"B");database.close();
});

test("리뷰 0 동일상품이고 팔린 동종 밴드도 없어도 동일상품 마진으로 등급을 매긴다(대표님 2026-10-18)",async()=>{
  const database=db();const result=await resolveProductDetail(database,{keyword:"칼꽂이",origin:"supply",no:"9",supplyPreference:{maxMoq:null,maxInitialCapital:null,allow:{consign:true,purchase:true,overseas:false}}},detailDeps({
    supplyDetail:async()=>({ok:true,data:{title:"브랜드X 스텐 칼꽂이",thumbOriginal:"",imageReusable:true,optionCount:1,categoryPath:["주방"],countryName:"중국",manufacturer:"브랜드X",model:"",inventory:100,domeMoq:1,returnShippingFee:3000,resaleMinimum:0,priceSupply:3000,priceDome:2800,priceSupplyTiers:[],priceDomeTiers:[],supplyUnit:1,domeUnit:1,shippingFee:0,shippingBearer:"C"}}),
    searchMarket:async()=>({ok:true,data:{source:"brightdata_naver",items:[{title:"브랜드X 스텐 칼꽂이",price:20000,link:null,productId:"n1",reviewCount:0}]}}),searchMarketByKeyword:undefined
  }));assert.equal(result.ok,true);if(!result.ok)return;assert.equal(result.data.sale?.priceEvidence,"listed");assert.equal(result.data.saleDecision.basis,"same");assert.equal(result.data.margin?.rate,0.7312,"동일상품 기준 마진은 낸다(대표님 2026-10-18)");assert.equal(result.data.band,null);assert.notEqual(result.data.grade,null,"리뷰 0 동일상품도 판매가 상한이라 그 마진으로 채점한다");database.close();
});

test("🔴 리뷰 0 동일상품가도 판매가 기준이다 — 같은 종류 시세로 내려가지 않는다(대표님 2026-10-18 · 도매매 24218943 모양)", async () => {
  // 실측(2026-09-26): 동일상품 10,200원 리뷰 0 · 판매 흔적 있는 같은 종류 6건 1,580~4,180원(중앙 2,250).
  // 옛 규칙(판매 흔적)은 같은 종류로 내려갔다 — 2026-10-18 폐기: 같은 물건이 걸린 값을 무시하면 우리만 비싸게(또는 엉뚱하게) 걸린다.
  const soldPrices = [1_580, 1_900, 2_100, 2_400, 3_300, 4_180];
  const detailOf = (resaleMinimum = 0) => async () => ({ ok: true as const, data: { title: "브랜드X 스텐 칼꽂이", thumbOriginal: "", imageReusable: true, optionCount: 1, categoryPath: ["주방"], countryName: "중국", manufacturer: "브랜드X", model: "", inventory: 100, domeMoq: 1, returnShippingFee: 3000, resaleMinimum, priceSupply: 1_000, priceDome: 900, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1, shippingFee: 0, shippingBearer: "C" } });
  const database = db();
  const result = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "24218943", supplyPreference: { maxMoq: null, maxInitialCapital: null, allow: { consign: true, purchase: true, overseas: false } } }, detailDeps({
    supplyDetail: detailOf(),
    searchMarket: async () => ({ ok: true, data: { source: "brightdata_naver", items: [
      { title: "브랜드X 스텐 칼꽂이", price: 10_200, link: "https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=1&cat_id=2", productId: "n0", reviewCount: 0, mallName: "등록만몰", shippingFee: 3_000 },
      ...soldPrices.map((price, i) => ({ title: `스텐 칼꽂이 꽂이형 ${i + 1}호`, price, link: `https://smartstore.naver.com/main/products/${i + 10}`, productId: `n${i + 1}`, reviewCount: 10 + i, mallName: `몰${i}`, shippingFee: i % 2 ? 0 : 3_000 })),
    ] } }),
    searchMarketByKeyword: undefined,
  }));
  database.close();
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const d = result.data;
  assert.equal(d.sale?.priceEvidence, "listed", "짝은 그대로 보인다");
  assert.equal(d.sale?.price, 10_200);
  assert.equal(d.sale?.mall, "등록만몰");
  assert.equal(d.sale?.shippingFee, 3_000);
  assert.equal(d.sale?.linkKind, "search", "중계 주소(cr3)는 상품명 검색 주소로 바뀐다");
  assert.ok(d.sale?.url?.startsWith("https://search.shopping.naver.com/search/all?query="));
  assert.equal(d.band?.soldSamples, 6);
  assert.equal(d.band?.samples[0]?.linkKind, "product");
  assert.equal(d.saleDecision.basis, "same", "리뷰 0 이어도 동일상품이 기준");
  // 무료배송 비교(2026-10-01) — 동일상품 10,200원 + 배송비 3,000원 = 고객 부담 합계
  assert.equal(d.saleDecision.price, 13_200);
  assert.equal(d.saleDecision.judgement, "추천");
  assert.ok(d.saleDecision.basisLabel.includes("리뷰 0건(그래도 같은 물건이 이 값에 걸려 있다)"), d.saleDecision.basisLabel);
  assert.ok(d.margin && Math.abs(d.margin.rate - 0.8054) < 1e-3, `마진도 동일상품 합계 13,200원 기준 — ${d.margin?.rate}`);

  // 같은 종류 표본에 판매 흔적이 없어도 마찬가지 — 동일상품이 기준이다(옛 규칙은 판단 보류 · 최소마진가 임시 기입이었다)
  const database2 = db();
  const all0 = await resolveProductDetail(database2, { keyword: "칼꽂이", origin: "supply", no: "24218943", supplyPreference: { maxMoq: null, maxInitialCapital: null, allow: { consign: true, purchase: true, overseas: false } } }, detailDeps({
    supplyDetail: detailOf(),
    searchMarket: async () => ({ ok: true, data: { source: "brightdata_naver", items: [
      { title: "브랜드X 스텐 칼꽂이", price: 10_200, link: null, productId: "n0", reviewCount: 0 },
      ...soldPrices.map((price, i) => ({ title: `스텐 칼꽂이 꽂이형 ${i + 1}호`, price, link: null, productId: `n${i + 1}`, reviewCount: 0 })),
    ] } }),
    searchMarketByKeyword: undefined,
  }));
  database2.close();
  assert.equal(all0.ok, true);
  if (!all0.ok) return;
  assert.equal(all0.data.saleDecision.basis, "same");
  assert.equal(all0.data.saleDecision.price, 10_200, "배송비를 모르면 상품가 그대로");
  assert.equal(all0.data.saleDecision.judgement, "추천");
  assert.ok(all0.data.margin, "판단 보류가 아니다 — 마진을 낸다");
});

test("판매 흔적 있는 동일상품가는 그대로 판매가 근거다 — 무료배송 비교라 '가격 + 배송비' 합계로 본다", async () => {
  const database = db();
  const result = await resolveProductDetail(database, { keyword: "칼꽂이", origin: "supply", no: "9", supplyPreference: { maxMoq: null, maxInitialCapital: null, allow: { consign: true, purchase: true, overseas: false } } }, detailDeps({
    supplyDetail: async () => ({ ok: true, data: { title: "브랜드X 스텐 칼꽂이", thumbOriginal: "", imageReusable: true, optionCount: 1, categoryPath: ["주방"], countryName: "중국", manufacturer: "브랜드X", model: "", inventory: 100, domeMoq: 1, returnShippingFee: 3000, resaleMinimum: 0, priceSupply: 3_000, priceDome: 2_800, priceSupplyTiers: [], priceDomeTiers: [], supplyUnit: 1, domeUnit: 1, shippingFee: 0, shippingBearer: "C" } }),
    searchMarket: async () => ({ ok: true, data: { source: "brightdata_naver", items: [{ title: "브랜드X 스텐 칼꽂이", price: 12_000, link: "https://smartstore.naver.com/main/products/7", productId: "n1", reviewCount: 40, mallName: "팔리는몰", shippingFee: 2_500 }] } }),
    searchMarketByKeyword: undefined,
  }));
  database.close();
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.saleDecision.basis, "same");
  assert.equal(result.data.saleDecision.price, 14_500, "시장 12,000 + 배송비 2,500 = 고객 부담 합계(무료배송인 우리 판매가와 비교)");
  assert.equal(result.data.sale?.linkKind, "product");
  assert.ok(result.data.saleDecision.reason.includes("시장 12,000원 + 배송비 2,500원 = 고객 부담 합계"), result.data.saleDecision.reason);
});

import { matchSignal as signalOf } from "../lib/productMatch.ts";

test("🔴 같은 상품 — 제목이 거의 같아도 크기·규격 수치가 다르면 같은 종류로만(정답지 400쌍 벤치 2026-09-27)", () => {
  // 실제로 "같다"로 틀렸던 쌍(정답 담당 판정: 다른 상품)
  const fry = ["튀김 받침대 튀김망 채반 돈까스 기름망 13.5x11.5cm", "튀김 받침대 튀김망 채반 돈까스 기름망 45.5x25.5cm"] as const;
  const spam = ["[CJ 추석 명절 선물세트 ] 스팸 3호 네이버에디션, 1개", "[CJ 추석 명절 선물세트 ] 스팸 6호 네이버에디션, 1개"] as const;
  assert.match(specConflict(...fry) ?? "", /크기 13.5x11.5 vs 45.5x25.5/);
  assert.match(specConflict(...spam) ?? "", /호 3 vs 6/);
  assert.equal(signalOf(...fry).confidence, "comparable");
  assert.equal(signalOf(...spam).confidence, "comparable");
  // 한쪽에만 수치가 있으면 어긋남이 아니다 · 같은 수치면 그대로
  assert.equal(specConflict("데코지오 쉐도우 100% 거실 암막커튼 260x160", "데코지오 쉐도우 아일렛형 100% 암막커튼 260x160cm"), null);
  assert.equal(specConflict("스텐 수저통 20cm", "스텐 수저통 원형"), null);
  assert.equal(specConflict("무선 선풍기 20cm 5000mAh", "무선 선풍기 20cm 5000mah 저소음"), null);
});


test("개수 별칭은 중복 곱하지 않고 모호한 수량은 자동 비교에서 제외한다", () => {
  assert.equal(packSpec("브랜드X 물티슈 100매 100장").count, 100);
  assert.equal(packSpec("브랜드X 물티슈 100매 x 8팩 800매").count, 800);
  assert.equal(quantityVerdict("브랜드X 물티슈 100매 80장", "브랜드X 물티슈 100매"), "unknown");
  assert.equal(matchSignal("브랜드X 물티슈 100매 80장", "브랜드X 물티슈 100매").confidence, null);
});

test("수동 대조도 자동 대조의 규격·리뷰·배송비 기준으로 마진을 계산한다", () => {
  const item = { title: "브랜드X 스텐 철제 수납 선반 30cm", lowestPrice: 10_000, shippingFee: 3_000, reviewCount: 7, link: "", image: "", mallName: "m", productId: "1" };
  const cost = { cost: 5_000, shippingFee: 3_000, shippingBearer: "C" };
  const same = evaluateProductMatch(item.title, [item], cost);
  assert.equal(same.verdict, "matched");
  assert.equal(same.margin, calcMargin({ sellPrice: 13_000, costPrice: 5_000, shippingFee: 3_000, shippingBearer: "C" }).margin);
  assert.equal(evaluateProductMatch(item.title, [{ ...item, reviewCount: 0 }], cost).margin, null);
  const wrong = { ...item, title: item.title.replace("30cm", "60cm") };
  assert.equal(evaluateProductMatch(item.title, [wrong], cost).margin, null);
  assert.equal(evaluateProductMatch(item.title, [{ ...item, lowestPrice: Infinity }, item], cost).marketPrice, 10_000);
});


test("규격 비교는 길이와 전력의 단위를 환산한다", () => {
  assert.equal(specConflict("선반 30cm", "선반 300mm"), null);
  assert.ok(specConflict("선반 30cm", "선반 600mm"));
  assert.equal(specConflict("히터 2kw", "히터 2000w"), null);
  assert.equal(specConflict("받침대 20x30cm", "받침대 200x300mm"), null);
  assert.ok(specConflict("받침대 20x30cm", "받침대 20x30mm"));
});

test("운영 #1407 계산기 모델 오대조와 #587 태극기 20세트 가격을 차단한다", () => {
  const supply = "[ABC0339] 공학용계산기 전자계산기 계산기 한국당일발송";
  const casio = "카시오 공학용계산기 FX-991CW 전자계산기 본사직영 스토어";
  assert.notEqual(matchSignal(supply, casio, "계산기").confidence, "same");
  assert.match(specConflict(supply, casio) ?? "", /모델\/상품코드/);
  assert.equal(specConflict("카시오 공학용계산기 FX-991CW", "카시오 FX991CW 공학용계산기"), null);
  const rows: MarketRow[] = [casio, casio.replace("991CW", "570CW"), "휴대용 사무 일반 전자 계산기 사칙연산 기본", "사무용 탁상용 칼라 전자 계산기 휴대용"]
    .map((name, i) => ({ name, price: 31_630, source: "brightdata_naver", productId: String(i), link: null, reviewCount: 100 }));
  assert.equal(priceBand(supply, rows, 2900, "계산기"), null, "다른 모델·기능의 가격을 모아 예상 판매가를 만들지 않는다");
  const flag = "미니사이즈 태극기 행사 학교 경축일";
  assert.equal(packSpec(`(20 세트) ${flag}`).count, 20);
  assert.equal(matchSignal(flag, `(20 세트) ${flag}`, "태극기").confidence, null);
});


test("1+1 묶음을 단품가로 대조하지 않고 수동도 검색어·브랜드 우선순위를 지킨다", () => {
  assert.equal(packSpec("브랜드X 스텐 수저통 물빠짐 3구 1+1").count, 2);
  assert.equal(matchSignal("브랜드X 스텐 수저통 물빠짐 3구", "브랜드X 스텐 수저통 물빠짐 3구 1+1").confidence, null);
  const item = (title: string, price: number) => ({ title, lowestPrice: price, reviewCount: 10, link: "", image: "", mallName: "m", productId: title });
  const cost = { cost: 1000, shippingFee: 0, shippingBearer: "S" };
  assert.equal(evaluateProductMatch("칼꽂이 스테인리스", [item("칼꽂이 스테인리스",5000)], cost, "칼꽂이").verdict, "ambiguous");
  const found = evaluateProductMatch("브랜드X 스텐 수저통 물빠짐 홀더", [item("브랜드Y 스텐 수저통 물빠짐 홀더",14000), item("브랜드X 스텐 수저통 홀더",7000)], cost, "수저통");
  assert.equal(found.marketPrice, 7000);
});

test("배송 포함 예측가와 시장 안 여부·사업성이 같은 분포를 비교한다", async () => {
  const database = db();
  const seed = detailDeps();
  try {
    const r = await resolveProductDetail(database, { keyword: "수저통", origin: "supply", no: "1" }, detailDeps({
      supplyDetail: async (no, market) => {
        const d = await seed.supplyDetail(no, market);
        return d.ok ? { ok: true, data: { ...d.data, title: "스텐 수저통", priceSupply: 6000 } } : d;
      },
      searchMarket: async () => ({ ok: true, data: { source: "brightdata_naver", items: Array.from({length:6}, (_,i) => ({title:`판매처${i} 스텐 수저통`, price:10000, shippingFee:3000, reviewCount:10, link:null, productId:String(i)})) } }),
    }));
    assert.ok(r.ok);
    assert.equal(r.data.saleDecision.price, 13000);
    assert.equal(r.data.suggested?.withinMarket, true);
    assert.equal(r.data.suggested?.marketEvidence?.median, 13000);
    assert.notEqual(r.data.suggested?.viability, "uncompetitive");
  } finally { database.close(); }
});
