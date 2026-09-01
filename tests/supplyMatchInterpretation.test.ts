import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSupplyMatches } from "../lib/supplyMatchInterpretation.ts";

test("LLM 공급 매칭 출력은 입력 ID와 허용 verdict만 남긴다", () => {
  const rows = normalizeSupplyMatches(
    {
      rows: [
        { id: "dome:1", verdict: "exact", confidence: 1, reason: "동일 모델", missingSpecs: [] },
        { id: "made-up", verdict: "exact", confidence: 99, reason: "환각", missingSpecs: [] },
        { id: "dome:1", verdict: "different", confidence: 10, reason: "중복", missingSpecs: [] },
        { id: "global:2", verdict: "maybe", confidence: 50, reason: "잘못된 값", missingSpecs: [] },
      ],
    },
    new Set(["dome:1", "global:2"]),
  );
  assert.deepEqual(rows, [
    { id: "dome:1", verdict: "exact", confidence: 100, reason: "동일 모델", missingSpecs: [] },
  ]);
});
