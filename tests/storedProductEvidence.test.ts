import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { revalidateStoredProductEvidence, parseSamples, type StoredSample } from "../lib/storedProductEvidence.ts";
import { judgeSale } from "../lib/margin.ts";
import { buildSkuList } from "../app/api/v2/_lib/skuList.ts";
import { readSkuDrafts } from "../app/api/v2/_lib/skus.ts";
import { storedSameSkuCount } from "../app/api/v2/_lib/keywordDetail.ts";
import { pickSkuMatches, skuSaleInputs, skuMarketEvidence } from "../app/api/v2/_lib/marketEvidence.ts";

const sourceTitle = "모벵스턴 스텐 수저통 원형";
const samples: StoredSample[] = [10_000, 12_000, 14_000].map((price, i) => ({ title: sourceTitle, price, mall: `판매처${i}`, shippingFee: 3000, reviewCount: 20 }));
const base = { sourceTitle, keyword: "수저통", cost: 5000, same: null };

test("잘린 저장 표본은 3개가 모두 그럴듯해도 전체 6개 시세로 복구하지 않는다", () => {
  const checked = revalidateStoredProductEvidence({ ...base, band: { sampleN: 6, samples } });
  assert.equal(checked.predicted, null);
  assert.equal(checked.band, null);
  assert.deepEqual(checked.samples, []);
  assert.match(checked.notes.join(" "), /6건 중 3건만 저장.*전체 시세를 재검증할 수 없습니다/);
});

test("전체 표본은 현 수량·규격·중복 기준으로 재계산하고 상품가와 배송합계를 구별한다", () => {
  const raw = [...samples, samples[0], { ...samples[0], title: `${sourceTitle} 20세트`, price: 30_000 }, { ...samples[0], title: "대형 사무용 책상", price: 150_000 }];
  const checked = revalidateStoredProductEvidence({ ...base, band: { sampleN: raw.length, samples: raw } });
  assert.equal(checked.predicted?.sampleN, 3);
  assert.equal(checked.predicted?.price, 12_000);
  assert.deepEqual(checked.predicted?.shipped, { n: 3, median: 15_000 });
  assert.equal(checked.predicted?.soldN, 3);
  assert.equal(checked.band?.excluded?.duplicate, 1);
  assert.match(checked.notes.join(" "), /6건 중 현재 기준을 통과한 3건/);
  const sale = judgeSale({ cost: 5000, shippingFee: 3000, shippingBearer: "P", minMarginRate: 0.1, same: checked.same, predicted: checked.predicted });
  assert.equal(sale.price, 15_000, "무료배송 판매가는 시장 고객부담 합계와 비교한다");
});

test("옛 선택 칸 기록 없음은 검증 뒤에도 null이나 0으로 채워지지 않는다", () => {
  const raw = parseSamples(JSON.stringify([10_000, 12_000, 14_000].map((price) => ({ title: sourceTitle, price }))));
  const checked = revalidateStoredProductEvidence({ ...base, band: { sampleN: 3, samples: raw } });
  assert.equal(checked.samples.length, 3);
  assert.equal("shippingFee" in checked.samples[0], false);
  assert.equal("reviewCount" in checked.samples[0], false);
  assert.throws(() => parseSamples("[null]"), /항목 모양/);
});

test("운영 #1407 재현 — ABC0339와 카시오 FX-991CW 저장 매칭은 SKU 목록·상세에서 마진을 만들지 않는다", () => {
  const row = {
    id: 1407, keyword: "계산기", matched_date: "2026-10-07", dome_no: "13101751", dome_market: "supply",
    dome_name: "[ABC0339] 공학용계산기 전자계산기 계산기 한국당일발송", dome_price: 2900,
    deli_fee: 3000, deli_who: "P", cost_source: "detail", market_source: "naver",
    market_name: "카시오 공학용계산기 FX-991CW 전자계산기 본사직영 스토어", market_price: 39040,
    market_review_count: 650, market_shipping_fee: 3000, similarity: 0.94,
    verdict: "matched", verdict_note: "확정 짝", breakeven: null, margin: 27641, margin_rate: 0.708,
    predicted_price: 31630, predicted_n: 6, predicted_sold_n: 6,
    predicted_samples: JSON.stringify([31630, 31630, 32520].map((price, i) => ({ title: "카시오 공학용계산기 FX-570CW", price, mall: `판매처${i}`, reviewCount: 2000 }))),
  };
  const { rows } = buildSkuList({ matches: [row], seedOf: () => null, activeSeeds: new Set(), legalBlocked: () => false,
    legalOf: () => ({ blocked: false, reason: null, summary: "허용" }), competition: {}, starred: new Set(), drafts: new Map() });
  assert.deepEqual([rows[0].sellPrice, rows[0].marginRate, rows[0].route, rows[0].lane], [null, null, null, "unpriced"]);
  assert.match(rows[0].judge.reason, /동일상품 연결.*통과하지 못해 제외.*6건 중 3건/);
  const picked = pickSkuMatches([{ ...row, market: "supply", name: row.dome_name, cost: row.dome_price }], "supply");
  const decision = judgeSale({ cost: 2900, shippingFee: 3000, shippingBearer: "P", minMarginRate: 0.1, ...skuSaleInputs(picked) });
  const panel = skuMarketEvidence({ no: row.dome_no, picked, decision, basisLabel: decision.basisLabel });
  assert.equal(decision.price, null);
  assert.equal(panel.sellers.length, 0);
  assert.equal(panel.sale.range, null);
  assert.match(panel.sellersNote ?? "", /현재 상품명·모델·규격 기준/);
});

test("키워드 동일상품 집계와 휴지통 바로가기는 시장·상품번호별 최신 기록만 쓴다", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE product_match(keyword TEXT,dome_no TEXT,dome_market TEXT,dome_name TEXT,market_name TEXT,verdict TEXT,matched_date TEXT);
      CREATE TABLE product_draft(id TEXT,supply_source TEXT,supply_no TEXT,status TEXT,updated_at TEXT);`);
    const put = db.prepare("INSERT INTO product_match VALUES('수저통',?,?,?,?,?,?)");
    put.run("1", "supply", sourceTitle, sourceTitle, "matched", "2026-10-01");
    put.run("1", "supply", sourceTitle, sourceTitle, "matched", "2026-10-02");
    put.run("1", "supply", sourceTitle, null, "no_match", "2026-10-02");
    put.run("1", "dome", sourceTitle, sourceTitle, "matched", "2026-10-02");
    put.run("2", "supply", "모델 AA100 수저통", "모델 BB200 수저통", "matched", "2026-10-02");
    assert.equal(storedSameSkuCount(db, "수저통"), 1, "과거 matched 중복·최신 실패·모델 불일치를 세지 않는다");
    db.exec(`INSERT INTO product_draft VALUES('supply-old','도매매','1','draft','2026-10-01'),('dome','도매꾹','1','approved','2026-10-02'),('supply-trash','도매매','1','trashed','2026-10-03');`);
    const drafts = readSkuDrafts(db, ["1"]);
    assert.equal(drafts.get("supply:1")?.id, "supply-old");
    assert.equal(drafts.get("dome:1")?.id, "dome");
    assert.equal(drafts.has("1"), false);
  } finally { db.close(); }
});

test("SKU 상세의 최신 불일치는 오래된 같은 상품으로 되살리지 않는다", () => {
  const latest = { market: "supply", name: "계산기 ABC0339", cost: 2900, keyword: "계산기", verdict: "matched", market_name: "계산기 FX-991CW", market_price: 39_040, market_source: "naver", similarity: .9, matched_date: "2026-10-02" };
  const older = { ...latest, market_name: latest.name, matched_date: "2026-10-01", market_review_count: 50 };
  const picked = pickSkuMatches([latest, older], "supply");
  assert.equal(picked.same, null);
  assert.equal(picked.count, 2);
});
