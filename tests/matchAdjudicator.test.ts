import assert from "node:assert/strict";
import test from "node:test";

import { doubtBand, MAX_BAND_ASKS } from "../lib/matchAdjudicator.ts";

// ── 밴드 의심 ───────────────────────────────────────────────────────

const BAND = [
  { title: "센스2030 수저 정리함 길이조절 서랍 정리함", price: 21_980 },
  { title: "리빙공감 홈즈미 물빠짐 수저 통", price: 6_800 },
  { title: "쿠지나인 감성 수저 통 물빠짐 도자기", price: 14_200 },
];

test("🔴 한 건씩 묻는다 — 목록으로 물으면 문맥 효과로 판정이 뒤집힌다", async () => {
  // 실측(2026-09-03): 목록으로 묻자 같은 실행 안에서 같은 상품이 한 밴드에선 빠지고
  // 다른 밴드에선 남았다. 건별로 묻자 3회 반복 흔들림 0/4 로 안정됐다.
  const asked: string[] = [];
  await doubtBand("스텐 수저통", BAND, {
    ask: async (_s, user) => { asked.push(user); return "SAME: YES"; },
  });
  assert.equal(asked.length, 3, "후보 수만큼 물어야 한다");
  for (const user of asked) {
    const hits = BAND.filter((b) => user.includes(b.title));
    assert.equal(hits.length, 1, `한 질문에 한 후보만 담긴다 — 섞이면 문맥 효과가 생긴다
${user}`);
  }
  assert.equal(new Set(asked).size, 3, "같은 후보를 두 번 묻지 않는다");
});

test("NO 만 의심으로 올린다 — YES 는 아무것도 하지 않는다", async () => {
  const d = await doubtBand("스텐 수저통", BAND, {
    ask: async (_s, user) =>
      user.includes("서랍") ? "SAME: NO\nWHY: 서랍 안에 넣는 칸막이입니다" : "SAME: YES",
  });
  assert.equal(d.suspect.length, 1);
  assert.equal(d.suspect[0].item.price, 21_980);
  assert.match(d.suspect[0].why, /서랍 안에 넣는 칸막이/);
  assert.deepEqual(d.failures, []);
});

test("일부가 실패해도 나머지 판정은 살아남는다", async () => {
  const d = await doubtBand("스텐 수저통", BAND, {
    ask: async (_s, user) => {
      if (user.includes("서랍")) throw new Error("타임아웃");
      return "SAME: NO\nWHY: 재질이 아니라 형태가 다릅니다";
    },
  });
  assert.equal(d.suspect.length, 2);
  assert.equal(d.failures.length, 1);
  assert.match(d.failures[0], /타임아웃/);
});

test("형식이 깨진 답은 의심으로 세지 않는다 — 없는 지적을 만들지 않는다", async () => {
  const d = await doubtBand("스텐 수저통", BAND, { ask: async () => "글쎄요 비슷한 것 같기도 하고" });
  assert.deepEqual(d.suspect, []);
  assert.equal(d.failures.length, 3);
});

test("비용 상한이 있다 — 건별 호출이라 표본 수가 그대로 호출 수다", async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ title: `수저 통 ${i}`, price: 10_000 + i }));
  let calls = 0;
  const d = await doubtBand("스텐 수저통", many, { ask: async () => { calls++; return "SAME: YES"; } });
  assert.equal(calls, MAX_BAND_ASKS);
  assert.equal(d.asked, MAX_BAND_ASKS);
});

test("🔴 가격 양끝만 묻는다 — 가운데를 빼도 값이 안 움직인다", async () => {
  const many = [1_000, 5_000, 6_000, 7_000, 8_000, 20_000].map((price, i) => ({ title: `수저 통 ${i}`, price }));
  const asked: number[] = [];
  await doubtBand("스텐 수저통", many, {
    ask: async (_s, user) => { asked.push(Number(/— ([\d,]+)원/.exec(user)![1].replace(/,/g, ""))); return "SAME: YES"; },
  });
  assert.equal(asked.length, MAX_BAND_ASKS);
  assert.deepEqual(asked.sort((a, b) => a - b), [1_000, 5_000, 8_000, 20_000], "위 2 + 아래 2");
});

test("🔴 브랜드·디자인만 다르다는 사유는 지적으로 세지 않는다", async () => {
  // 실측(2026-09-03): 시스템 프롬프트에 "브랜드·디자인 차이는 괜찮다"고 적어도 모델이 어겼다.
  // 8건 중 5건이 지적으로 올라왔고 그중 2건이 이 사유였다. 지시로 못 막으면 출력에서 거른다.
  const d = await doubtBand("스텐 수저통", [{ title: "생활살림 북유럽 원목 3단 수저 통", price: 5_453 }], {
    ask: async () => "SAME: NO\nWHY: '생활살림' 브랜드의 '북유럽 스타일 원목 3단'이라 디자인이 다릅니다",
  });
  assert.deepEqual(d.suspect, [], "브랜드·디자인 차이는 같은 물건의 변형이다");
});

test("진짜 형태 차이는 그대로 지적으로 올라온다", async () => {
  const d = await doubtBand("스텐 수저통", [{ title: "센스2030 수저 정리함 길이조절 서랍", price: 21_980 }], {
    ask: async () => "SAME: NO\nWHY: 서랍 안에 넣는 칸막이라 용도가 다릅니다",
  });
  assert.equal(d.suspect.length, 1);
  assert.match(d.suspect[0].why, /서랍 안에 넣는 칸막이/);
});

test("재질·브랜드를 부정하며 형태를 말하는 지적은 살린다", async () => {
  const d = await doubtBand("스텐 수저통", [{ title: "원목 수저 통", price: 5_000 }], {
    ask: async () => "SAME: NO\nWHY: 소재가 아니라 세워 쓰는 형태가 아니어서 다릅니다",
  });
  assert.equal(d.suspect.length, 1, "'소재' 가 들어갔다고 정당한 형태 지적까지 죽이지 않는다");
});
