import assert from "node:assert/strict";
import test from "node:test";

import {
  BACK_CHECK_FLOOR,
  glossary,
  papagoTranslate,
  translateProductTerm,
  type TranslateDeps,
} from "../lib/translate.ts";

const never: TranslateDeps["llm"] = async () => {
  throw new Error("용어집이 있으면 LLM 을 부르면 안 된다");
};

test("용어집에 있으면 LLM 을 부르지 않는다 — 한 번 고친 오역은 다시 안 겪는다", async () => {
  // 🔴 실사고(2026-09-02): LLM 이 "칼꽂이"를 "knife sharpener"(칼갈이)로 번역했다.
  const r = await translateProductTerm("칼꽂이", "en", { llm: never });
  assert.equal(r.query, "knife block");
  assert.equal(r.source, "glossary");
  assert.equal(r.note, null);
});

test("1688·타오바오용 중국어도 용어집에서 나온다 — 영어로는 중국 사이트를 못 찾는다", async () => {
  const r = await translateProductTerm("칼꽂이", "zh-CN", { llm: never });
  // 🔴 "刀架" 만 쓰면 1688 에서 공업용 툴홀더가 섞인다 — 분류어를 붙여 확정한다.
  assert.equal(r.query, "厨房刀架");
  assert.equal(r.source, "glossary");
});

test("한국어가 아니면 번역하지 않는다", async () => {
  const r = await translateProductTerm("knife block", "en", { llm: never });
  assert.equal(r.query, "knife block");
  assert.equal(r.source, "original");
});

test("파파고가 되면 파파고를 쓰고, 안 되면 이유를 들고 LLM 으로 내려간다", async () => {
  const ok = await translateProductTerm("보냉가방", "en", {
    llm: never,
    papago: async () => ({ ok: true, text: "cooler bag" }),
  });
  assert.equal(ok.query, "cooler bag");
  assert.equal(ok.source, "papago");

  const down = await translateProductTerm("보냉가방", "en", {
    llm: async () => "insulated bag",
    papago: async () => ({ ok: false, reason: "파파고 미구독", needsSubscription: true }),
  });
  assert.equal(down.query, "insulated bag");
  assert.equal(down.source, "llm");
  assert.match(down.note ?? "", /미구독/, "파파고가 왜 안 됐는지가 조용히 사라지면 안 된다");
});

test("역번역이 원문과 크게 다르면 의심 표시를 단다 — 버리지는 않는다", async () => {
  // "칼꽂이" → "knife sharpener" → 되돌리면 "칼갈이". 서로 다른 물건이다.
  const r = await translateProductTerm("칼꽂이류", "en", {
    llm: async () => "knife sharpener",
    back: async () => "칼갈이",
  });
  assert.equal(r.query, "knife sharpener", "의심스러워도 버리지 않는다 — 맞는 번역까지 버리게 된다");
  assert.equal(r.backCheck?.suspicious, true);
  assert.ok(r.backCheck!.similarity < BACK_CHECK_FLOOR);
  assert.match(r.note ?? "", /번역 확인 필요/);
  assert.match(r.note ?? "", /칼갈이/, "되돌린 말을 그대로 보여줘 사람이 알아보게 한다");
});

test("역번역이 원문과 통하면 의심 표시를 달지 않는다", async () => {
  const r = await translateProductTerm("보냉가방류", "en", {
    llm: async () => "cooler bag",
    back: async () => "보냉가방",
  });
  assert.equal(r.backCheck?.suspicious, false);
  assert.equal(r.note, null);
});

test("LLM 이 실패하거나 형태가 이상하면 한국어 원문으로 내려간다", async () => {
  // 실측(2026-09-02): 번역이 타임아웃돼 한국어로 검색한 회차가 오히려 진짜 상품을 찾았다.
  const dead = await translateProductTerm("보냉가방류", "en", {
    llm: async () => { throw new Error("timeout"); },
  });
  assert.equal(dead.query, "보냉가방류");
  assert.equal(dead.source, "original");
  assert.match(dead.note ?? "", /timeout/);

  const junk = await translateProductTerm("보냉가방류", "en", { llm: async () => "이건 한국어입니다" });
  assert.equal(junk.source, "original");
});

test("파파고 미구독은 키 문제와 구분해 알린다 — 신청만 하면 되는 것을 키 오류로 오해하지 않게", async () => {
  const r = await papagoTranslate(
    "칼꽂이",
    "en",
    (async () =>
      new Response(JSON.stringify({ error: { errorCode: "210", message: "Permission Denied" } }), { status: 401 })) as unknown as typeof fetch,
    { id: "k", secret: "s" },
  );
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.needsSubscription, true);
  assert.match(r.reason, /미구독/);
});

test("씨앗 용어집은 실측에서 틀렸던 것만 담는다 — 추측 사전을 만들지 않는다", () => {
  const g = glossary();
  assert.equal(g["칼꽂이"]?.en, "knife block");
  assert.equal(g["칼갈이"]?.en, "knife sharpener", "혼동한 두 말을 모두 넣어야 구별된다");
  assert.match(g["칼꽂이"]?.why ?? "", /실측/);
});

test("파파고 응답을 정상 파싱한다", async () => {
  const r = await papagoTranslate(
    "칼꽂이",
    "zh-CN",
    (async () =>
      new Response(JSON.stringify({ message: { result: { translatedText: "刀架" } } }), { status: 200 })) as unknown as typeof fetch,
    { id: "k", secret: "s" },
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.text, "刀架");
});
