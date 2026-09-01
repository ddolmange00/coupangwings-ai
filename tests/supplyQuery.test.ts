import assert from "node:assert/strict";
import test from "node:test";
import { hasPlausibleSupplyCandidate, supplySearchQueries } from "../lib/supplyQuery.ts";

test("선택 상품 공급 검색은 모호한 제목 1단어보다 사용자가 발견한 키워드를 먼저 쓴다", () => {
  const queries = supplySearchQueries("밀착형 노바핏 러닝 벨트", "러닝벨트");
  assert.equal(queries[0], "밀착형 노바핏 러닝 벨트");
  assert.equal(queries[1], "러닝벨트");
  assert.ok(queries.indexOf("러닝벨트") < queries.indexOf("밀착형"));
});

test("첫 검색 결과가 있어도 제목상 전혀 다른 상품뿐이면 검색어 사다리를 계속 탄다", () => {
  assert.equal(
    hasPlausibleSupplyCandidate("노바핏 러닝 벨트", ["차량용 안전벨트 클립", "가죽 정장 벨트"]),
    false,
  );
  assert.equal(
    hasPlausibleSupplyCandidate("노바핏 러닝 벨트", ["스포츠 러닝벨트 허리가방"]),
    true,
  );
});
