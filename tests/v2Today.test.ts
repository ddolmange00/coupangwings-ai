import assert from "node:assert/strict";
import test from "node:test";
import { buildGoal, buildRows, daysLeftInMonth, hint429, oldest } from "../app/api/v2/_lib/today.ts";

/** S1 #7 모양 — 8행 순서·실패 사유·업체코드 없음·목표 줄 */

test("8행 — 순서 고정, 실패는 0 이 아니라 null + 사유(429 는 대응까지)", () => {
  const rows = buildRows(
    {
      review: { count: 3, oldestAt: "2026-09-20T00:00:00.000Z" },
      paid: { error: "429 Too Many Requests" },
      floor: { count: 0, oldestAt: null, note: "상품 5개 중 5개 판정 불가" },
    },
    true,
  );
  assert.deepEqual(rows.map((r) => r.id), ["review", "paid", "invoice", "inquiry", "return", "blocked", "supplier", "floor", "rejected", "priceCheck"]);
  assert.equal(rows[8]?.href, "/products?filter=rejected");
  assert.equal(rows[9]?.href, "/products?filter=priceCheck");
  assert.equal(rows[0]?.count, 3);
  assert.equal(rows[0]?.spa, true);
  assert.equal(rows[1]?.count, null);
  assert.match(rows[1]?.reason ?? "", /잠시 뒤 새로고침/);
  assert.equal(rows[2]?.reason, "조회하지 않았습니다", "빠진 행도 빈칸이 아니라 사유");
  assert.match(rows[7]?.note ?? "", /판정 불가/);
});

test("업체코드가 없으면 쿠팡 행을 싣지 않는다", () => {
  assert.deepEqual(buildRows({}, false).map((r) => r.id), ["review", "supplier"]);
});

test("가장 오래된 시각 · 429 힌트 · 남은 날", () => {
  assert.equal(oldest(["2026-09-22T10:00:00+09:00", null, "x", "2026-09-21T10:00:00Z"]), "2026-09-21T10:00:00.000Z");
  assert.equal(oldest([]), null);
  assert.equal(hint429(" 500 오류 "), "500 오류");
  assert.equal(daysLeftInMonth(new Date(2026, 8, 24)), 7);
  assert.equal(daysLeftInMonth(new Date(2026, 8, 30)), 1);
});

test("목표 — 정산 실패면 매출·남은 거리 모름", () => {
  const ok = buildGoal(10_000_000, true, 2_500_000, null, new Date(2026, 8, 24));
  assert.equal(ok.gap, 7_500_000);
  const bad = buildGoal(10_000_000, false, null, "401 인증 실패", new Date(2026, 8, 24));
  assert.equal(bad.sales, null);
  assert.equal(bad.gap, null);
  assert.equal(bad.reason, "401 인증 실패");
});
