import { test } from "node:test";
import assert from "node:assert/strict";
import { bandLines, failureKey, foldProgress, phaseLabel, progressRatio } from "../src/lib/shell/band.ts";
import { initialOf, submitName } from "../src/lib/shell/nameFlow.ts";
import { crossesScreens } from "../src/lib/shell/nav.ts";
import { formatAsOf } from "../src/lib/shell/time.ts";
import type { JobState, StatusRes } from "../src/lib/api/contract/status.ts";

function job(patch: Partial<JobState>): JobState {
  return {
    kind: "collect",
    jobId: null,
    target: null,
    label: "키워드 수집",
    running: false,
    phase: null,
    done: null,
    total: null,
    failed: null,
    current: null,
    startedAt: null,
    finishedAt: null,
    lastError: null,
    ...patch,
  };
}
const ok = (jobs: JobState[]): StatusRes => ({ ok: true, asOf: "t", jobs });
const none = new Set<string>();

test("평상(진행·실패 없음)이면 띠 줄 0개", () => {
  assert.deepEqual(bandLines("open", ok([job({}), job({ kind: "daily", label: "매일 소싱" })]), none), []);
  assert.deepEqual(bandLines("connecting", null, none), []);
});

test("진행 중 작업은 모두 1줄씩 — 키워드 작업은 target 을 싣고 단계는 화면 말로", () => {
  const lines = bandLines(
    "open",
    ok([
      job({ running: true, phase: "bids", done: 412, total: 1280, failed: 3 }),
      job({ kind: "lookup", jobId: "lk-1", target: "차박 매트", label: "상품 조회", running: true, phase: "1688" }),
    ]),
    none,
  );
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], {
    kind: "progress",
    key: "run|collect|",
    label: "키워드 수집",
    target: null,
    phase: "클릭단가 수집",
    done: 412,
    total: 1280,
    failed: 3,
    current: null,
  });
  assert.equal(lines[1]?.kind === "progress" && lines[1].target, "차박 매트");
  assert.equal(lines[1]?.kind === "progress" && lines[1].phase, "1688");
});

test("실패는 확인 전까지 뜨고, 확인하면 같은 실패는 다시 뜨지 않는다 — 새 실패는 다시 뜬다", () => {
  const failed = job({ kind: "match", jobId: "mt-9", target: "캠핑 의자", label: "상품단위 대조", finishedAt: "t1", lastError: "시장가 체인 응답 없음" });
  const first = bandLines("open", ok([failed]), none);
  assert.equal(first[0]?.kind, "failed");
  assert.equal(first[0]?.kind === "failed" && first[0].target, "캠핑 의자");
  assert.deepEqual(bandLines("open", ok([failed]), new Set([failureKey(failed)])), []);
  const again = { ...failed, finishedAt: "t2" };
  assert.equal(bandLines("open", ok([again]), new Set([failureKey(failed)])).length, 1);
});

test("상태 확인 실패 · 연결 끊김은 각각 1줄, 끊기면 낡은 진행 값을 그리지 않는다", () => {
  assert.deepEqual(bandLines("open", { ok: false, reason: "Node 무응답" }, none), [
    { kind: "status-failed", key: "status", reason: "Node 무응답" },
  ]);
  const running = ok([job({ running: true })]);
  assert.deepEqual(bandLines("retrying", running, none), [{ kind: "disconnected", key: "conn|retrying", closed: false }]);
  assert.deepEqual(bandLines("closed", running, none), [{ kind: "disconnected", key: "conn|closed", closed: true }]);
});

test("진행 줄이 max 를 넘으면 (max-1)줄 + 외 N건, 실패 줄은 접지 않는다", () => {
  const lines = bandLines(
    "open",
    ok([
      job({ running: true }),
      job({ kind: "lookup", jobId: "a", running: true }),
      job({ kind: "lookup", jobId: "b", running: true }),
      job({ kind: "match", jobId: "c", running: true }),
      job({ kind: "daily", label: "매일 소싱", finishedAt: "t", lastError: "429" }),
    ]),
    none,
  );
  const folded = foldProgress(lines, 3, false);
  assert.equal(folded.hiddenCount, 2);
  assert.deepEqual(folded.visible.map((l) => l.kind), ["progress", "progress", "failed"]);
  assert.equal(foldProgress(lines, 3, true).hiddenCount, 0);
  assert.equal(foldProgress(lines.slice(0, 3), 3, false).hiddenCount, 0);
});

test("진행 비율은 전체를 모르면 null(막대를 지어내지 않는다)", () => {
  assert.equal(progressRatio(412, 1280), 412 / 1280);
  assert.equal(progressRatio(5, null), null);
  assert.equal(progressRatio(null, 10), null);
  assert.equal(progressRatio(3, 0), null);
  assert.equal(progressRatio(20, 10), 1);
  assert.equal(phaseLabel("categoryPredict"), "카테고리 판정");
  assert.equal(phaseLabel("모르는단계"), "모르는단계");
});

test("이름 저장 — 거절은 서버 사유 그대로, 기록 실패는 알림, 성공은 이름", async () => {
  const rejected = await submitName("", async () => ({ ok: false, reason: "이름을 입력하십시오 — 빈 값은 저장하지 않습니다" }));
  assert.deepEqual(rejected, { kind: "rejected", reason: "이름을 입력하십시오 — 빈 값은 저장하지 않습니다" });
  const notice = await submitName("김하늘", async () => ({ ok: true, asOf: "t", name: "김하늘", logReason: "database is locked" }));
  assert.deepEqual(notice, { kind: "saved-with-notice", name: "김하늘", notice: "database is locked · 이름은 저장했습니다" });
  const saved = await submitName(" 이정민 ", async () => ({ ok: true, asOf: "t", name: "이정민", logReason: null }));
  assert.deepEqual(saved, { kind: "saved", name: "이정민" });
  assert.equal(initialOf(" 이정민"), "이");
  assert.equal(initialOf("   "), "?");
});

test("기준 시각 표기 — 오늘 · 어제 · 올해 · 다른 해 · 형식 오류", () => {
  const now = new Date(2026, 8, 24, 1, 41, 0);
  assert.equal(formatAsOf(new Date(2026, 8, 24, 0, 6, 5).toISOString(), now).text, "오늘 00:06");
  assert.equal(formatAsOf(new Date(2026, 8, 23, 23, 35).toISOString(), now).text, "어제 23:35");
  assert.equal(formatAsOf(new Date(2026, 7, 2, 9, 5).toISOString(), now).text, "8월 2일 09:05");
  assert.equal(formatAsOf(new Date(2025, 11, 31, 18, 0).toISOString(), now).text, "2025년 12월 31일");
  assert.equal(formatAsOf(new Date(2026, 8, 24, 0, 6, 5).toISOString(), now).full, "2026년 9월 24일 00:06:05");
  assert.equal(formatAsOf("not-a-date", now).text, "시각 형식 오류");
});

test("화면 전환 연출은 다른 화면으로 갈 때만 — 같은 라우트(query 만)·같은 (묶음) 레이아웃 안·처음 진입은 제외", () => {
  assert.equal(crossesScreens("/", "/orders"), true);
  assert.equal(crossesScreens("/products", "/products/[id]"), true);
  assert.equal(crossesScreens("/sourcing/skus", "/sourcing/sku/[origin]/[no]"), true);
  // 묶음 밖 ↔ 묶음 안은 다른 화면
  assert.equal(crossesScreens("/sourcing/skus", "/sourcing/(explore)"), true);
  assert.equal(crossesScreens("/sourcing/(explore)/k/[keyword]", "/sourcing/setup"), true);
  // 탭(?tab=)·필터 — 같은 라우트
  assert.equal(crossesScreens("/orders", "/orders"), false);
  // 분할 칸 목록 ↔ 상세 — 같은 (explore) 레이아웃
  assert.equal(crossesScreens("/sourcing/(explore)", "/sourcing/(explore)/k/[keyword]"), false);
  assert.equal(crossesScreens("/sourcing/(explore)/k/[keyword]", "/sourcing/(explore)"), false);
  assert.equal(crossesScreens(null, "/"), false);
  assert.equal(crossesScreens("/", null), false);
});

test("내비 — 브리핑 · 소싱 · 판매현황 · CS · 설정, 동업자는 설정 대신 파트너", async () => {
  const { navSections, navItemFor } = await import("../src/lib/shell/nav.ts");
  const owner = navSections("owner", [], true);
  assert.deepEqual(owner.flatMap((g) => g.items.map((i) => i.label)), [
    "브리핑",
    "추천 키워드",
    "검색",
    "AI 소싱",
    "내 상품",
    "주문·발주",
    "사입재고",
    "성과",
    "운영 현황",
    "CS",
    "설정",
  ]);
  assert.equal(navSections("partner", [], true).some((g) => g.items.some((i) => i.id === "settings")), false);
  assert.equal(navSections("partner", [], true).some((g) => g.items.some((i) => i.id === "partner")), true);
  assert.equal(navItemFor("/stock")?.id, "stock");
  assert.equal(navItemFor("/orders")?.id, "orders");
  assert.equal(navItemFor("/orders", "?tab=inquiry")?.id, "cs");
  assert.equal(navItemFor("/sourcing")?.id, "keywords");
  assert.equal(navItemFor("/sourcing", "?scope=search")?.id, "find");
  assert.equal(navItemFor("/sourcing/ai")?.id, "ai");
  assert.equal(navItemFor("/sourcing/setup")?.id, "setup");
});

test("아래 탭 막대 — 브리핑 · 소싱 · 판매 · 설정, 검수 초안 화면에서는 숨김", async () => {
  const { DOCK_ITEMS, dockItemsFor, dockTabFor, hidesDock, navSections } = await import("../src/lib/shell/nav.ts");
  assert.deepEqual(DOCK_ITEMS.map((d) => d.label), ["브리핑", "소싱", "판매", "설정"]);
  assert.equal(dockTabFor("/"), "briefing");
  assert.equal(dockTabFor("/orders"), "selling");
  assert.equal(dockTabFor("/orders", "owner", "?tab=inquiry"), "more");
  assert.equal(dockTabFor("/products/123"), "selling");
  assert.equal(dockTabFor("/review/supply:1@x"), "sourcing");
  assert.equal(dockTabFor("/sourcing/skus"), "sourcing");
  assert.equal(dockTabFor("/sourcing/setup"), "settings");
  assert.equal(dockTabFor("/partner", "owner"), "settings");
  assert.equal(dockTabFor("/partner", "partner"), "partner");
  assert.equal(dockTabFor("/denied"), null);
  const rest = navSections("owner", dockItemsFor("owner").map((d) => d.id), false).flatMap((g) => g.items.map((i) => i.id));
  assert.ok(rest.includes("review"));
  assert.ok(rest.includes("partner"));
  assert.equal(rest.includes("briefing"), false);
  assert.equal(hidesDock("/review/[draftId]"), true);
  assert.equal(hidesDock("/review"), false);
  assert.equal(hidesDock(null), false);
});
