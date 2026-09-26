import { test } from "node:test";
import assert from "node:assert/strict";
import type { MarketSellerRow } from "../src/lib/api/contract/market.ts";
import type { OverseasAlt } from "../src/lib/api/contract/skus.ts";
import { mallText, overseasFromCrosscheck, pricePosition, shippingText, soldBadge, totalText } from "../src/lib/market/evidence.ts";

/** 시장 근거 패널 표시 규칙 — 모름(null)·기록 없음(옛 초안)·무료(0)를 다른 말로 */

const row = (patch: Partial<MarketSellerRow>): MarketSellerRow => ({
  role: "sample", title: "컵홀더", price: 5_700, mall: "쿠팡", shippingFee: 0, total: 5_700, reviewCount: 12, sold: "sold",
  link: { url: "https://www.coupang.com/vp/products/1", linkKind: "product" }, usedForPrice: true, unrecorded: [], ...patch,
});

test("판매처 칸 — 0 은 무료 · null 은 모름 · 옛 기록은 기록 없음(합계도 따라간다)", () => {
  const free = row({});
  assert.deepEqual([mallText(free), shippingText(free), totalText(free)], ["쿠팡", "무료", "5,700원"]);
  const paid = row({ shippingFee: 3_000, total: 8_700 });
  assert.deepEqual([shippingText(paid), totalText(paid)], ["3,000원", "8,700원"]);
  const unknown = row({ mall: null, shippingFee: null, total: null });
  assert.deepEqual([mallText(unknown), shippingText(unknown), totalText(unknown)], ["모름", "모름", "모름"]);
  const old = row({ mall: null, shippingFee: null, total: null, reviewCount: null, sold: "unknown", unrecorded: ["mall", "shippingFee", "reviewCount"] });
  assert.deepEqual([mallText(old), shippingText(old), totalText(old)], ["기록 없음", "기록 없음", "기록 없음"]);
  assert.deepEqual(soldBadge(old), { text: "판매 흔적 기록 없음", tone: "warn", count: "기록 없음" });
});

test("판매 흔적 배지 — 리뷰 1건 이상 있음 · 0건 없음 · 모름", () => {
  assert.deepEqual(soldBadge(row({})), { text: "판매 흔적 있음", tone: "ok", count: "리뷰 12" });
  assert.deepEqual(soldBadge(row({ reviewCount: 0, sold: "listed" })), { text: "판매 흔적 없음", tone: "bad", count: "리뷰 0" });
  assert.deepEqual(soldBadge(row({ reviewCount: null, sold: "unknown" })), { text: "판매 흔적 모름", tone: "warn", count: "리뷰 모름" });
});

test("내 판매가 위치 — 가격대 안(최저에서 %)·아래·위 · 모르면 null", () => {
  const range = { low: 5_500, high: 5_900, n: 8, label: "같은 종류 표본 8건" };
  assert.equal(pricePosition(5_700, range), "내 판매가 5,700원 — 시장 5,500원~5,900원(같은 종류 표본 8건) 중 최저에서 50% 지점");
  assert.equal(pricePosition(5_000, range), "내 판매가 5,000원 — 시장 5,500원~5,900원(같은 종류 표본 8건) 최저보다 500원 낮음");
  assert.equal(pricePosition(6_400, range), "내 판매가 6,400원 — 시장 5,500원~5,900원(같은 종류 표본 8건) 최고보다 500원 높음");
  assert.equal(pricePosition(5_500, { ...range, high: 5_500 }), "내 판매가 5,500원 — 시장 5,500원~5,500원(같은 종류 표본 8건)와 같음");
  assert.equal(pricePosition(null, range), null);
  assert.equal(pricePosition(5_700, null), null);
});

test("해외 교차 확인 → 해외 칸 — 수입원가 싼 순(모르는 값 뒤) · 원가 못 낸 사유·같은 판매가 마진을 주석으로", () => {
  const alt = (patch: Partial<OverseasAlt>): OverseasAlt => ({
    name: "cup holder", site: "AliExpress", url: "https://www.aliexpress.com/item/1.html", currency: "USD", priceValue: 1, krw: 1_350, landedKrw: 1_500,
    shippingMissing: true, dutyLabel: "관세 8%", vatPrepay: 150, moq: "2", landedReason: null, marginUnit: 2_000, marginRate: 0.35, pass: true, ...patch,
  });
  const o = overseasFromCrosscheck([alt({ site: "Temu", landedKrw: null, landedReason: "가격을 읽지 못했습니다", marginUnit: null, marginRate: null, pass: null, moq: null }), alt({ site: "1688", landedKrw: 900 }), alt({})], "검색어 \"cup holder\"");
  assert.deepEqual(o.rows.map((r) => [r.platform, r.landedCost, r.moq]), [["1688", 900, "2"], ["AliExpress", 1_500, "2"], ["Temu", null, null]]);
  assert.equal(o.rows[1]?.priceNote, "국제배송 미표기 — 원가는 하한 · 관세 8% · 같은 판매가 기준 개당 2,000원 · 35.0% 최소마진 이상");
  assert.equal(o.rows[2]?.priceNote, "가격을 읽지 못했습니다 · 관세 8%");
  assert.equal(o.rows[2]?.moqRecorded, true, "교차 확인은 늘 최소 주문 칸이 있다(null = 모름)");
  assert.deepEqual([o.origin, o.note], ["crosscheck", "검색어 \"cup holder\""]);
  assert.equal(overseasFromCrosscheck([], null).note, "해외 후보가 없습니다");
});
