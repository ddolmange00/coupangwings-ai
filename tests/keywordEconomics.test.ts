import assert from "node:assert/strict";
import test from "node:test";
import { candidateFromDraft, pickBest, summarizeKeywordEconomics, supplyKeyOfDraft } from "../app/api/v2/_lib/keywordEconomics.ts";
import type { DraftListRow, DraftSaleView } from "../ui/src/lib/api/contract/drafts.ts";
import type { KeywordCandidate, SkuListRow } from "../ui/src/lib/api/contract/skus.ts";

/** #17k 키워드별 대표 후보 — 숫자는 구체 상품 하나의 것, SKU·초안이 같은 상품이면 초안, 대표 = 추천 → 비추천 → 보류 · 남는 돈 큰 순 */

function sku(no: string, keyword: string, x: Partial<SkuListRow> = {}, judgement: "추천" | "비추천" | "판단 보류" = "추천"): SkuListRow {
  return {
    id: `supply:${no}`, origin: "supply", no, title: `상품 ${no}`, keyword, route: "EXACT", buyVia: "위탁", cost: 5000, costConfirmed: true, costNote: null, shipBorne: 3000,
    sellPrice: 15000, saleLabel: "동일상품", similarity: 0.9, breakEven: 9000, marginUnit: 4000, marginRate: 0.27, minMarginRate: 0.1, vsMin: 0.17,
    lane: judgement === "추천" ? "pass" : judgement === "비추천" ? "below" : "unpriced", verdict: "S급", verdictReason: "", competition: null, starred: false, draft: null,
    matchedDate: "2026-10-09",
    judge: { basis: "same", basisLabel: "동일상품 · 네이버 15,000원", price: 15000, sampleN: null, samples: [], minMarginPrice: 9900, judgement, reason: "사유" },
    registerHref: null, registerDisabledReason: null, ...x,
  };
}

function draft(id: string, keyword: string, supplyNo: string, mid: number, cost: number, rate: number | null, judgement: "추천" | "비추천" | "판단 보류" = "추천"): { row: DraftListRow; sale: DraftSaleView } {
  const row: DraftListRow = {
    id, keyword, title: `초안 ${id}`, supplySource: "도매매", supplyNo, supplyCost: cost, price: { low: mid, mid, high: mid, floor: 0 }, marginRate: rate, priceBasis: "band",
    status: "ai_reviewed", heroImage: null, blockers: 0, warnings: 0, handled: null, createdAt: "", updatedAt: "",
  };
  const sale = { costUnit: null, shipBorne: null, realCost: cost, basis: rate === null ? "unknown" : "predicted", basisLabel: "판매가 예측", price: mid, minMarginPrice: 9000, judgement, reason: "초안 사유" } as DraftSaleView;
  return { row, sale };
}

test("초안 → 후보: 남는 돈 = 권장가 × 마진율, 매입가 = 실질원가, 판매가 미상이면 판매가 null", () => {
  const { row, sale } = draft("supply:1@2026-10-09", "수저통", "1", 20000, 8000, 0.35);
  const c = candidateFromDraft(row, sale);
  assert.equal(c.marginUnit, 7000);
  assert.equal(c.cost, 8000);
  assert.equal(c.sellPrice, 20000);
  assert.equal(c.path, "/review/supply%3A1%402026-10-09");
  const u = draft("supply:2@2026-10-09", "수저통", "2", 20000, 8000, null, "판단 보류");
  assert.equal(candidateFromDraft(u.row, u.sale).sellPrice, null);
  assert.equal(candidateFromDraft(u.row, u.sale).marginUnit, null);
});

test("대표 후보 — 추천이 비추천보다 먼저, 같은 판정이면 남는 돈 큰 것, 같으면 초안", () => {
  const base: KeywordCandidate = { source: "sku", id: "a", title: "", cost: 1, sellPrice: 2, marginUnit: 100, marginRate: 0.1, judgement: "비추천", basisLabel: "", reason: "", path: "/", draftStatus: null };
  const pick = pickBest([base, { ...base, id: "b", judgement: "추천", marginUnit: 10 }, { ...base, id: "c", judgement: "추천", marginUnit: 50 }]);
  assert.equal(pick?.id, "c");
  assert.equal(pickBest([{ ...base, id: "s", judgement: "추천" }, { ...base, id: "d", source: "draft", judgement: "추천" }])?.id, "d");
  assert.equal(pickBest([]), null);
});

test("키워드별 요약 — 같은 공급 상품의 SKU·초안은 하나로(초안), 판정별 수, 매입가는 원가+셀러 배송비", () => {
  const rows = summarizeKeywordEconomics(
    [sku("1", "수저통"), sku("2", "수저통", { marginUnit: 900 }, "비추천"), sku("9", "도마", { costConfirmed: false }, "판단 보류")],
    [draft("supply:1@2026-10-09", "수저통", "1", 20000, 8000, 0.35)],
  );
  assert.deepEqual(rows.map((r) => r.keyword), ["도마", "수저통"]);
  const s = rows.find((r) => r.keyword === "수저통");
  assert.equal(s?.candidates, 2);
  assert.equal(s?.recommended, 1);
  assert.equal(s?.below, 1);
  assert.equal(s?.best.source, "draft");
  assert.equal(s?.best.marginUnit, 7000);
  assert.deepEqual(s?.items.map((c) => c.judgement), ["추천", "비추천"], "펼침 상품 목록 = 대표 후보부터 같은 순서");
  assert.equal(s?.items[0], s?.best);
  const d = rows.find((r) => r.keyword === "도마");
  assert.equal(d?.best.cost, null, "원가 미확인 SKU 는 매입가를 만들지 않는다");
  assert.equal(supplyKeyOfDraft({ supplySource: "도매꾹", supplyNo: "5" }), "dome:5");
  assert.equal(candidateFromSkuCost(), 8000);
});

function candidateFromSkuCost(): number | null {
  return summarizeKeywordEconomics([sku("3", "컵")], [])[0]?.best.cost ?? null;
}
