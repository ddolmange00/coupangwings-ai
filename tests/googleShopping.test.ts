import assert from "node:assert/strict";
import test from "node:test";
import { parseGoogleShopping, parseReviewCount, parseWon, rankGoogleShopping, searchGoogleShopping } from "../lib/googleShopping.ts";

// 실측(2026-09-26) Bright Data 구글 쇼핑 응답에서 뽑은 행 — 이미지(base64)는 뺐다
const RAW = JSON.stringify({
  general: {},
  input: {},
  shopping: [
    { title: "Insta360 GO 3", link: "https://www.google.com/search?ibp=oshop&q=Insta360+GO+3", price: "₩33,000", shop: "제이포엔터테인먼트", rating: 4.7, reviews_cnt: 291 },
    { title: "내맘대로 360도 회전 유모차 자전거 컵홀더 유모차 컵홀더 PP", link: "https://www.google.com/search?ibp=oshop&q=a", price: "₩4,800", shop: "gsshop" },
    { title: "유모차 / 카시트 / 자전거 2in1 360도 회전 컵홀더", link: "https://www.google.com/search?ibp=oshop&q=b", price: "₩3,870", shop: "coupang.com" },
    { title: "360도 유모차 컵홀더 음료홀더, 360도 유모차자전..., 1", link: "https://www.google.com/search?ibp=oshop&q=c", price: "₩2,790", shop: "coupang.com" },
    { title: "가격 없는 행", link: "https://www.google.com/x", shop: "x" },
  ],
});
const OURS = "내맘대로 360도 회전 유모차 자전거 컵홀더 음료 커피 물통 텀블러 바이크 오토바이 거치대 케이지";

test("구글 쇼핑 — 가격 '₩4,800' 을 읽고 가격 없는 행은 버린 수로, 리뷰 수는 없으면 null(0 이 아니다)", () => {
  assert.equal(parseWon("₩4,800"), 4800);
  assert.equal(parseWon("4,800원"), 4800);
  assert.equal(parseWon(""), null);
  const p = parseGoogleShopping(RAW);
  assert.ok(p.ok);
  if (!p.ok) return;
  assert.equal(p.items.length, 4);
  assert.equal(p.dropped, 1);
  assert.equal(p.items[1]?.reviewCount, null);
  assert.equal(p.items[0]?.reviewCount, 291);
  assert.equal(parseGoogleShopping("<html>").ok, false);
  assert.equal(parseGoogleShopping(JSON.stringify({ organic: [] })).ok, false, "shopping 목록이 없으면 사유");
});

test("🔴 구글 쇼핑 — 가격 범위는 첫 가격만(숫자를 이어 붙이지 않는다) · 축약 리뷰 수(1.2천·1.2만·3k)는 모름(추측 환산 금지)", () => {
  assert.equal(parseWon("₩4,800 – ₩9,000"), 4800);
  assert.equal(parseWon("₩4,800 - ₩9,000"), 4800);
  assert.equal(parseWon(5200), 5200);
  assert.equal(parseWon("가격 없음"), null);
  assert.equal(parseReviewCount(291), 291);
  assert.equal(parseReviewCount("1,234"), 1234);
  assert.equal(parseReviewCount("(87)"), 87);
  for (const abbreviated of ["1.2천", "1.2만", "3k", "3.4K", "2만"]) assert.equal(parseReviewCount(abbreviated), null, abbreviated);
  assert.equal(parseReviewCount("1.5"), null, "소수는 개수가 아니다");
  assert.equal(parseReviewCount(""), null);
  const p = parseGoogleShopping(JSON.stringify({ shopping: [{ title: "범위 상품", price: "₩4,800 – ₩9,000", reviews_cnt: "1.2천" }] }));
  assert.ok(p.ok);
  if (p.ok) assert.deepEqual([p.items[0]?.price, p.items[0]?.reviewCount], [4800, null]);
});

test("구글 쇼핑 — 우리 상품명과 비슷한 것만: 같은 상품 후보 먼저, 관련 없는 것(검색어 '360' 의 카메라)은 버린 수로", () => {
  const p = parseGoogleShopping(RAW);
  assert.ok(p.ok);
  if (!p.ok) return;
  const r = rankGoogleShopping(p.items, OURS);
  assert.equal(r.unrelated, 1, "Insta360 카메라");
  assert.deepEqual(r.items.map((i) => [i.mall, i.price, i.kind]), [
    ["gsshop", 4800, "same"],
    ["coupang.com", 2790, "related"],
    ["coupang.com", 3870, "related"],
  ]);
});

test("구글 쇼핑 — 크레딧 장부를 먼저 적고, 상한이면 부르지 않는다", async () => {
  let called = 0;
  const fetchImpl = (async () => {
    called += 1;
    return new Response(RAW, { status: 200 });
  }) as typeof fetch;
  const full = { reserve: () => ({ ok: false, used: 5000, remaining: 0, reason: "월 5,000 credits 로컬 상한 도달" }) };
  process.env.BRIGHTDATA_API_KEY = "k";
  process.env.BRIGHTDATA_SERP_ZONE = "z";
  const blocked = await searchGoogleShopping("컵홀더", OURS, fetchImpl, full as never);
  assert.equal(blocked.ok, false);
  assert.equal(called, 0);
  const open = { reserve: () => ({ ok: true, used: 10, remaining: 4990 }) };
  const r = await searchGoogleShopping("컵홀더", OURS, fetchImpl, open as never);
  assert.ok(r.ok);
  assert.equal(called, 1);
  if (r.ok) assert.equal(r.remaining, 4990);
});
