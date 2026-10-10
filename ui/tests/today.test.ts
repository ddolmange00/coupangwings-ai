import { test } from "node:test";
import assert from "node:assert/strict";
import { allClear, elapsed, stale } from "../src/lib/today/format.ts";

const now = new Date("2026-09-24T12:00:00Z");

test("경과 — 분·시간·일, 없거나 못 읽으면 —", () => {
  assert.equal(elapsed("2026-09-24T11:59:40Z", now), "방금");
  assert.equal(elapsed("2026-09-24T11:30:00Z", now), "30분 전");
  assert.equal(elapsed("2026-09-24T02:00:00Z", now), "10시간 전");
  assert.equal(elapsed("2026-09-21T12:00:00Z", now), "3일 전");
  assert.equal(elapsed(null, now), "—");
  assert.equal(elapsed("x", now), "—");
  assert.equal(stale("2026-09-23T10:00:00Z", now), true);
  assert.equal(stale("2026-09-24T10:00:00Z", now), false);
});

test("처리할 일 없음 — 실패가 하나라도 있으면 아니다", () => {
  assert.equal(allClear([{ count: 0, reason: null }]), true);
  assert.equal(allClear([{ count: 0, reason: null }, { count: null, reason: "429" }]), false);
  assert.equal(allClear([]), false);
});

test("홈 할 일 — 오늘 행 + 방식 할 일, 급한 순서 · 0건은 아래 · 국내 경고는 공급사 경보와 겹쳐 행을 만들지 않는다", async () => {
  const { buildTasks, sortTasks, modeCells } = await import("../src/lib/today/board.ts");
  const row = (id: string, count: number | null, reason: string | null = null) => ({ id, label: id, count, oldestAt: null, href: `/${id}`, spa: true, reason, note: "" }) as never;
  const rows = [row("review", 2), row("paid", 0), row("invoice", 1), row("return", null, "429")];
  const summary = {
    ok: true as const,
    asOf: "t",
    modes: [
      { mode: "domestic" as const, listed: 3, orders30d: 10, sales30d: 1000, todo: 0, alerts: 4, reason: null },
      { mode: "overseas_proxy" as const, listed: 1, orders30d: 2, sales30d: 500, todo: 2, alerts: 1, reason: null },
      { mode: "overseas_stock" as const, listed: 1, orders30d: null, sales30d: null, todo: null, alerts: 0, reason: "출고 조회 실패" },
    ],
  };
  const tasks = buildTasks(rows, summary);
  assert.equal(tasks.some((t) => t.id === "domestic-alert"), false);
  const { active, zero } = sortTasks(tasks);
  assert.deepEqual(active.map((t) => t.id), ["proxy-late", "proxy-todo", "stock-todo", "invoice", "return", "review"]);
  assert.equal(active.find((t) => t.id === "stock-todo")?.reason, "출고 조회 실패", "모르는 건수는 사유로 — 0 으로 채우지 않는다");
  assert.deepEqual(zero.map((t) => t.id), ["paid", "domestic-todo", "stock-low"]);
  assert.equal(tasks.find((t) => t.id === "proxy-todo")?.href, "/orders?mode=overseas_proxy");
  assert.equal(tasks.find((t) => t.id === "stock-low")?.href, "/stock");
  assert.equal(tasks.find((t) => t.id === "stock-todo")?.href, "/orders?mode=overseas_stock&tab=invoice", "사입 출고는 주문 화면 송장 입력에서");
  assert.equal(tasks.find((t) => t.id === "domestic-todo")?.href, "/orders?mode=domestic&tab=invoice", "도매 발주는 송장 입력 탭의 발주 안내에서");

  // 읽는 중: 방식 행은 자리만(처리할 일 쪽에 둔다) · 실패: 0 대신 사유 한 줄
  const loading = buildTasks(rows, null).filter((t) => t.mode !== null);
  assert.ok(loading.length > 0 && loading.every((t) => t.loading && t.count === null && t.reason === null));
  const failed = buildTasks(rows, { ok: false, reason: "HTTP 404" });
  assert.equal(failed.filter((t) => t.mode !== null).length, 0);
  assert.match(failed.find((t) => t.id === "modes")?.reason ?? "", /HTTP 404/);
  assert.deepEqual(modeCells({ ok: false, reason: "x" }).map((c) => [c.mode, c.todo, c.reason]), [
    ["domestic", null, "x"],
    ["overseas_proxy", null, "x"],
    ["overseas_stock", null, "x"],
  ]);
});

test("홈 할 일 — 반려된 상품은 검수 대기 다음, 가격 조정 제안은 공급사 경보 다음", async () => {
  const { buildTasks, sortTasks } = await import("../src/lib/today/board.ts");
  const row = (id: string, count: number) => ({ id, label: id, count, oldestAt: null, href: `/${id}`, spa: true, reason: null, note: "" }) as never;
  const tasks = buildTasks([row("review", 1), row("rejected", 1), row("blocked", 1), row("supplier", 1), row("priceCheck", 2), row("floor", 1)], { ok: false, reason: "x" });
  const order = sortTasks(tasks).active.map((t) => t.id).filter((id) => id !== "modes");
  assert.deepEqual(order, ["review", "rejected", "blocked", "supplier", "priceCheck", "floor"]);
});
