import { test } from "node:test";
import assert from "node:assert/strict";
import type { FunnelStage } from "../src/lib/api/contract/funnel.ts";
import { STAGE_SKELETON, pctText, stageAria } from "../src/lib/today/funnel.ts";

const stage = (patch: Partial<FunnelStage> = {}): FunnelStage => ({
  id: "ready",
  label: "등록 준비 완료",
  count: 1,
  countLabel: "바로 등록 가능",
  unit: "건",
  reason: null,
  conversion: { from: 12, to: 1, pct: 8.333, label: "승인 초안 12건 중 바로 등록 가능 1건" },
  parts: [],
  blockers: [{ label: "이미지 문구 확인", count: 9, tone: "human", href: null }],
  href: "/review?status=approved",
  linkLabel: "승인 초안",
  asOf: null,
  source: "",
  note: null,
  ...patch,
});

test("넘어온 비율 — 10% 미만 소수 한 자리, 0 은 0%, 그 위 정수", () => {
  assert.equal(pctText(0), "0%");
  assert.equal(pctText(0.44), "0.4%");
  assert.equal(pctText(8.333), "8.3%");
  assert.equal(pctText(15.72), "16%");
  assert.equal(pctText(Number.NaN), "—");
});

test("낭독 줄 — 모르면 0 이 아니라 모름 + 사유, 막힌 곳 표시", () => {
  assert.equal(stageAria(stage(), true), "등록 준비 완료: 바로 등록 가능 1건 · 승인 초안 12건 중 바로 등록 가능 1건 · 8.3% · 막힘 이미지 문구 확인 9 · 가장 많이 빠지는 단계");
  assert.match(stageAria(stage({ count: null, reason: "기록 없음", conversion: null, blockers: [] }), false), /^등록 준비 완료: 모름\(기록 없음\)$/);
});

test("자리 막대는 여섯 단계", () => {
  assert.equal(STAGE_SKELETON.length, 6);
});
