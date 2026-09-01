import assert from "node:assert/strict";
import test from "node:test";
import {
  domesticRegistrationHref,
  productAnalysisHref,
  retrievalChannelLabel,
  targetRegistrationHref,
  wholesaleRegistrationHref,
} from "../lib/sourcingLinks.ts";

const target = {
  platform: "naver" as const,
  id: "nv:4432",
  title: "노바핏 러닝 벨트",
  url: "https://smartstore.example/products/4432",
  image: "https://img.example/4432.jpg",
  seller: "노바핏 공식몰",
};

test("네이버 수집 상품은 판매처 원문이 아니라 내부 분석 경로로 연결한다", () => {
  const item = { platform: "naver" as const, id: "abc:123", retrievalLabel: undefined };
  assert.equal(retrievalChannelLabel(item), "네이버 검색 경유");
  assert.equal(
    productAnalysisHref(item, "러닝 벨트"),
    "/sourcing/product/naver/abc%3A123?keyword=%EB%9F%AC%EB%8B%9D%20%EB%B2%A8%ED%8A%B8",
  );
});

test("선택한 도매 상품과 동일도 근거를 상세페이지 생성 작업대로 넘긴다", () => {
  const href = domesticRegistrationHref({
    no: "12345678",
    market: "supply",
    sellPrice: 24_900,
    keyword: "러닝벨트",
    target,
    sourceTitle: "스포츠 허리 러닝벨트",
    sourceUrl: "https://domeggook.com/12345678",
    sourceImage: "https://img.example/source.jpg",
    matchVerdict: "similar",
    confidence: 68.4,
  });
  const url = new URL(href, "https://local.invalid");
  assert.equal(url.pathname, "/products/new");
  assert.equal(url.searchParams.get("no"), "12345678");
  assert.equal(url.searchParams.get("market"), "supply");
  assert.equal(url.searchParams.get("price"), "24900");
  assert.equal(url.searchParams.get("match"), "similar");
  assert.equal(url.searchParams.get("confidence"), "68");
  assert.equal(url.searchParams.get("sourceTitle"), "스포츠 허리 러닝벨트");
  assert.equal(url.searchParams.get("sourceUrl"), "https://domeggook.com/12345678");
  assert.equal(url.searchParams.get("targetTitle"), target.title);
  assert.equal(url.searchParams.get("targetImage"), target.image);
  assert.equal(url.searchParams.get("targetSeller"), target.seller);
});

test("매입 후보가 없어도 선택한 판매상품 문맥으로 등록 준비를 시작한다", () => {
  const url = new URL(targetRegistrationHref(target, "러닝벨트"), "https://local.invalid");
  assert.equal(url.pathname, "/products/new");
  assert.equal(url.searchParams.get("no"), null);
  assert.equal(url.searchParams.get("targetId"), target.id);
  assert.equal(url.searchParams.get("targetUrl"), target.url);
});

test("도매상품에서 바로 등록할 때도 숫자뿐 아니라 원문을 함께 넘긴다", () => {
  const url = new URL(wholesaleRegistrationHref({
    no: "24190469",
    market: "supply",
    sellPrice: 12_900,
    keyword: "베개",
    sourceTitle: "포근한 경추 베개",
    sourceUrl: "https://domeggook.com/24190469",
    sourceImage: "https://img.example/pillow.jpg",
  }), "https://local.invalid");
  assert.equal(url.searchParams.get("no"), "24190469");
  assert.equal(url.searchParams.get("sourceTitle"), "포근한 경추 베개");
  assert.equal(url.searchParams.get("sourceUrl"), "https://domeggook.com/24190469");
});
