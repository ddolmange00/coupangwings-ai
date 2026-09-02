import assert from "node:assert/strict";
import test from "node:test";

import { finishRun, isRunning, readRun, startRun, updateRun } from "../lib/extractionRun.ts";

test("같은 키워드를 겹쳐 돌리지 않는다 — 다나와 간격 탓에 둘 다 느려질 뿐이다", () => {
  assert.equal(isRunning("겹침시험"), false);
  startRun("겹침시험");
  assert.equal(isRunning("겹침시험"), true);
  finishRun("겹침시험", { phase: "완료" });
  assert.equal(isRunning("겹침시험"), false);
});

test("진행이 실제로 나아가는 것을 보여준다 — 50초짜리 조회에 화면이 멈춘 것처럼 보이면 안 된다", () => {
  startRun("진행시험");
  updateRun("진행시험", { scanned: 60, phase: "정밀 조회" });
  updateRun("진행시험", { opened: 1, current: "첫 상품" });
  const mid = readRun("진행시험")!;
  assert.equal(mid.scanned, 60);
  assert.equal(mid.current, "첫 상품");
  assert.equal(mid.running, true);

  finishRun("진행시험", { phase: "완료", picked: 2 });
  const done = readRun("진행시험")!;
  assert.equal(done.running, false);
  assert.equal(done.picked, 2);
  assert.equal(done.current, null, "끝났는데 '무엇을 하는 중'이 남으면 안 된다");
  assert.ok(done.finishedAt);
});

test("실패도 상태로 남는다 — 조용히 멈추면 사용자가 계속 기다린다", () => {
  startRun("실패시험");
  finishRun("실패시험", { phase: "실패", reason: "도매꾹 키가 없습니다" });
  const r = readRun("실패시험")!;
  assert.equal(r.running, false);
  assert.equal(r.phase, "실패");
  assert.match(r.reason ?? "", /도매꾹/);
});

test("없는 실행을 물으면 null 이다 — 없는 것을 빈 진행으로 꾸미지 않는다", () => {
  assert.equal(readRun("돌린적없음"), null);
  // 없는 실행에 갱신을 걸어도 만들어내지 않는다.
  updateRun("돌린적없음", { opened: 5 });
  assert.equal(readRun("돌린적없음"), null);
});
