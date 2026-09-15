import assert from "node:assert/strict";
import test from "node:test";

import { buildSections, copySections, factSections, type CopyFacts, categoryFits } from "../lib/draftCopy.ts";
import type { ProductDraft } from "../lib/productDraft.ts";

const draft = (over: Partial<ProductDraft> = {}): ProductDraft => ({
  id: "supply:1@2026-09-03",
  keyword: "칼꽂이",
  title: "로에드 스테인레스 칼블럭",
  supplySource: "도매매",
  supplyNo: "1",
  supplyUrl: "u",
  supplyCost: 1_000,
  priceBasis: "band",
  price: { low: 1_900, mid: 2_000, high: 2_100, floor: 1_400 },
  marginRate: 0.2,
  evidence: { matched: null, band: null, competition: null, alternatives: [], quality: null, marketQuality: null, collectedAt: "2026-09-03" },
  sections: null,
  status: "draft",
  reviewNotes: null,
  createdAt: "2026-09-03",
  updatedAt: "2026-09-03",
  reviewedAt: null,
  ...over,
});

const facts = (over: Partial<CopyFacts> = {}): CopyFacts => ({
  optionCount: 3,
  country: "중국",
  manufacturer: "로에드",
  model: null,
  categoryPath: ["주방", "정리"],
  shipFee: 3_000,
  shipBearer: "P",
  returnShippingFee: 3_000,
  // 실제 다나와 제목 그대로 — "주방"·"정리" 같은 말이 여기 들어 있어야 분류 판정이 현실과 맞는다.
  marketTitles: ["웰굿즈 싱크대 칼 꽂이 칼 블럭 주방 부착식 하부장", "로에드 원목 칼 블럭 칼 꽂이 정리대"],
  mainImage: "https://img.domeggook.com/main/roed.jpg",
  detailImages: ["https://img.domeggook.com/detail/roed_01.jpg", "https://img.domeggook.com/detail/roed_02.jpg"],
  ...over,
});

test("🔴 규격·원산지는 LLM 이 아니라 원문에서 온다 — 지어내면 허위표시다", () => {
  const s = factSections(draft(), facts());
  const spec = s.find((x) => x.kind === "spec")!;
  assert.equal(spec.from, "supply", "사실 조각은 원문 출처로 표시한다");
  assert.match(spec.body, /원산지 · 중국/);
  assert.match(spec.body, /제조 · 로에드/);
});

test("없는 값은 줄을 아예 뺀다 — 빈 항목을 남기면 정보 없는 상품처럼 보인다", () => {
  const s = factSections(draft(), facts({ model: null, manufacturer: "", country: "" }));
  const spec = s.find((x) => x.kind === "spec")!;
  assert.doesNotMatch(spec.body, /모델|제조|원산지/);
  assert.match(spec.body, /분류/);
});

test("옵션이 하나뿐이면 옵션 조각을 만들지 않는다", () => {
  assert.ok(!factSections(draft(), facts({ optionCount: 1 })).some((s) => s.kind === "option"));
  assert.ok(factSections(draft(), facts({ optionCount: 5 })).some((s) => s.kind === "option"));
});

test("🔴 해외 매입이면 리드타임·통관을 반드시 적는다 — 안 적으면 배송 지연 클레임이 된다", () => {
  const 국내 = factSections(draft({ supplySource: "도매매" }), facts());
  const 해외 = factSections(draft({ supplySource: "1688" }), facts());
  assert.ok(!국내.some((s) => s.kind === "caution"));
  const caution = 해외.find((s) => s.kind === "caution")!;
  assert.match(caution.body, /통관/);
  assert.equal(caution.from, "supply");
});

test("무료배송과 착불을 구별해 적는다", () => {
  const 무료 = factSections(draft(), facts({ shipFee: 0 })).find((s) => s.kind === "shipping")!;
  assert.match(무료.body, /배송비 무료/);
  const 착불 = factSections(draft(), facts({ shipFee: 3_000, shipBearer: "C" })).find((s) => s.kind === "shipping")!;
  assert.match(착불.body, /착불/);
});

test("카피는 LLM 이 쓰되 사실 조각과 구별해 저장한다", async () => {
  const r = await copySections(draft(), facts(), {
    write: async () => "HERO: 싱크대에 붙여 쓰는 스테인리스 칼꽂이\nSEO: 칼꽂이, 칼블럭, 싱크대칼꽂이, 주방정리, 칼거치대, 스텐칼꽂이",
  });
  const hero = r.sections.find((s) => s.kind === "hero")!;
  assert.equal(hero.from, "generated", "지어낸 문장과 원문을 구별해야 검수 AI 가 대조 대상을 가른다");
  assert.equal(hero.body, "싱크대에 붙여 쓰는 스테인리스 칼꽂이");
  assert.match(r.sections.find((s) => s.kind === "seo")!.body, /칼블럭/);
});

test("🔴 형식이 안 맞는 응답은 통째로 버린다 — 반쪽짜리를 상세페이지에 넣지 않는다", async () => {
  const r = await copySections(draft(), facts(), { write: async () => "네, 알겠습니다! 좋은 상품이네요." });
  assert.equal(r.sections.length, 0);
  assert.match(r.reason ?? "", /형식이 맞지 않아 버렸습니다/);
});

test("검색어가 3개 미만이면 넣지 않는다 — 두 개짜리 검색어는 의미가 없다", async () => {
  const r = await copySections(draft(), facts(), { write: async () => "HERO: 칼꽂이\nSEO: 칼꽂이, 칼블럭" });
  assert.ok(r.sections.some((s) => s.kind === "hero"));
  assert.ok(!r.sections.some((s) => s.kind === "seo"));
});

test("LLM 이 죽어도 사실 조각은 살아남는다 — 문장이 없다고 초안이 죽지 않는다", async () => {
  const r = await buildSections(draft(), facts(), {
    write: async () => { throw new Error("Ollama 연결 실패"); },
  });
  assert.ok(r.sections.length > 0, "사실 조각으로 사람이 검토하고 손으로 쓸 수 있다");
  assert.ok(r.sections.every((s) => s.from === "supply"));
  assert.match(r.reason ?? "", /Ollama 연결 실패/);
});

test("🔴 사실이 하나도 없으면 카피만으로 상세페이지를 만들지 않는다", async () => {
  // 사진도 사실이다 — 사진이 있으면 상세페이지가 성립하므로 여기선 함께 비운다.
  const empty = facts({ optionCount: 1, country: "", manufacturer: "", model: null, categoryPath: [], shipFee: null, returnShippingFee: null, mainImage: null, detailImages: [] });
  const r = await buildSections(draft(), empty, { write: async () => "HERO: 좋은 상품\nSEO: a, b, c" });
  assert.equal(r.sections.length, 0);
  assert.match(r.reason ?? "", /카피만으로는 상세페이지를 만들지 않습니다/);
});

test("🔴 자리표시자를 사실로 싣지 않는다 — '원산지 · 수입산'은 정보가 아니다", () => {
  // 실측(2026-09-03): 초안에 "원산지 · 수입산 / 제조 · 별도표기"가 그대로 실렸다.
  // 도매꾹은 빈 칸 대신 자리표시자를 넣는데, 그걸 실으면 쿠팡 원산지 표기 요건도 못 채운다.
  const s = factSections(draft(), facts({ country: "수입산", manufacturer: "별도표기", model: "상세페이지 참조" }));
  const spec = s.find((x) => x.kind === "spec")!;
  assert.doesNotMatch(spec.body, /원산지|제조|모델/, `자리표시자가 실렸다 — ${spec.body}`);
  assert.match(spec.body, /분류/, "진짜 값은 남는다");

  // 실제 국가명은 남아야 한다.
  const real = factSections(draft(), facts({ country: "중국" })).find((x) => x.kind === "spec")!;
  assert.match(real.body, /원산지 · 중국/);
});

test("🔴 자리표시자를 프롬프트에도 넣지 않는다 — 사실 조각만 거르면 카피에 새어 나간다", async () => {
  // 실측(2026-09-03): spec 에서는 "수입산"을 걸렀는데 프롬프트에는 그대로 넣어
  // 카피가 "수입산 스테인레스 칼꽂이"로 나왔다.
  let prompt = "";
  await copySections(draft(), facts({ country: "수입산" }), {
    write: async (_s, user) => { prompt = user; return "HERO: x\nSEO: a, b, c"; },
  });
  assert.doesNotMatch(prompt, /원산지/, `자리표시자가 프롬프트에 들어갔다 — ${prompt}`);

  let realPrompt = "";
  await copySections(draft(), facts({ country: "중국" }), {
    write: async (_s, user) => { realPrompt = user; return "HERO: x\nSEO: a, b, c"; },
  });
  assert.match(realPrompt, /원산지: 중국/, "진짜 값은 넣는다");
});

test("🔴 공급사가 잘못 넣은 분류를 상세페이지에 싣지 않는다", () => {
  // 실측(2026-09-03): "[cm00191] 수저통 수저정리함 주방 포크 수저통" 의 도매 원문 분류가
  // "디지털/가전 > 음향가전 > 이어폰" 이었다. 그대로 실으면 쿠팡에 잘못된 카테고리로 올라간다.
  const 수저시장 = ["사각 스텐 물빠짐 수저 통 정리함", "쿠지나인 감성 수저 통 도자기"];
  assert.equal(categoryFits(["디지털/가전", "음향가전", "이어폰"], "[cm00191] 수저통 수저정리함 주방 포크 수저통", "수저통", 수저시장), false);
  assert.equal(categoryFits(["생활용품", "주방용품", "식기", "수저"], "걸이형 타공 스텐 사각 수저통", "수저통", 수저시장), true);
  assert.equal(categoryFits(["생활용품", "주방용품", "칼/커팅기구", "칼꽂이/블럭"], "싱크대칼블럭 정리 칼꽂이", "칼꽂이"), true);
  assert.equal(categoryFits([], "무엇이든", "키워드"), true, "분류가 없으면 판정할 것도 없다");

  // 🔴 상품명만 보면 맞는 분류도 떨어진다 — 시장 제목이 그 상품군의 말을 갖고 있다.
  assert.equal(categoryFits(["주방", "정리"], "로에드 스테인레스 칼블럭", "칼꽂이"), false, "상품명만으로는 못 맞힌다");
  assert.equal(
    categoryFits(["주방", "정리"], "로에드 스테인레스 칼블럭", "칼꽂이", ["웰굿즈 싱크대 칼 꽂이 주방 부착식"]),
    true,
    "시장 제목에 '주방'이 있으면 맞는 분류로 본다",
  );

  const sections = factSections(
    draft({ title: "[cm00191] 수저통 수저정리함 주방 포크 수저통", keyword: "수저통" }),
    facts({ categoryPath: ["디지털/가전", "음향가전", "이어폰"], country: "중국", marketTitles: 수저시장 }),
  );
  const spec = sections.find((s) => s.kind === "spec");
  assert.ok(spec, "원산지는 남는다");
  assert.doesNotMatch(spec!.body, /이어폰/, `남의 분류가 실렸다 — ${spec!.body}`);
});

test("분류를 뺐으면 사유를 올린다 — 조용히 지우지 않는다", async () => {
  const r = await buildSections(
    draft({ title: "수저통 수저정리함", keyword: "수저통" }),
    facts({ categoryPath: ["디지털/가전", "음향가전", "이어폰"], country: "중국", marketTitles: ["스텐 수저 통 정리함"] }),
    { write: async () => "HERO: x\nSEO: a, b, c" },
  );
  assert.match(r.reason!, /분류가 상품과 맞지 않아 뺐습니다/);
  assert.match(r.reason!, /이어폰/);
});

test("🔴 사진이 없으면 상세페이지가 아니다 — 대표이미지와 상품 사진을 싣는다", () => {
  // 쿠팡은 대표이미지가 없으면 등록 자체가 안 되고, 상세 사진이 없으면 글만 있어서 안 팔린다.
  const s = factSections(draft(), facts());
  const main = s.find((x) => x.kind === "image" && x.heading === "대표이미지")!;
  const detail = s.find((x) => x.kind === "image" && x.heading === "상품 사진")!;
  assert.equal(main.body, "https://img.domeggook.com/main/roed.jpg");
  assert.equal(main.from, "supply", "사진은 공급사 원본이지 우리가 만든 것이 아니다");
  assert.deepEqual(detail.body.split("\n"), [
    "https://img.domeggook.com/detail/roed_01.jpg",
    "https://img.domeggook.com/detail/roed_02.jpg",
  ]);
});

test("사진이 없으면 그 조각을 만들지 않는다 — 빈 조각을 남기지 않는다", () => {
  const s = factSections(draft(), facts({ mainImage: null, detailImages: [] }));
  assert.ok(!s.some((x) => x.kind === "image"));
});

test("대표이미지만 있고 상세 사진이 없어도 대표는 싣는다", () => {
  const s = factSections(draft(), facts({ detailImages: [] }));
  const imgs = s.filter((x) => x.kind === "image");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].heading, "대표이미지");
});

test("🔴 대륙은 원산지가 아니다 — '아시아'가 이미지 판독 '중국'을 막고 있었다", () => {
  // 실측 2026-09-15: 초안 supply:60121660 의 원산지가 '아시아'였다. 도매꾹 원문이
  // '수입산_아시아'(하위 국가 칸이 빔)였고 parseCountry 가 '아시아'를 돌려준 값이다.
  // 같은 상품의 상세 이미지 하단에는 "제조국 : 중국"이 찍혀 있었고 비전도 그 표를 읽었는데,
  // 원산지 칸이 이미 차 있어 그 값이 버려졌다.
  const s = factSections(
    draft(),
    facts({ country: "아시아", visionSpec: { madeIn: "중국", material: "폴리에스터" } }),
  );
  const spec = s.find((x) => x.kind === "spec")!;
  assert.equal(spec.data?.["원산지"], "중국", `대륙이 국가를 막았다 — ${JSON.stringify(spec.data)}`);
  assert.doesNotMatch(spec.body, /아시아/);
  assert.match(spec.data?.["출처"] ?? "", /원산지/, "이미지에서 온 값이라는 출처가 없다");
});

test("판독값도 대륙이면 채우지 않는다 — 빈 칸으로 두고 사람에게 넘긴다", () => {
  const s = factSections(draft(), facts({ country: "아시아", visionSpec: { madeIn: "아시아" } }));
  const spec = s.find((x) => x.kind === "spec");
  assert.equal(spec?.data?.["원산지"], undefined, `대륙이 원산지로 실렸다 — ${JSON.stringify(spec?.data)}`);
});

test("국가는 그대로 싣는다 — 멀쩡한 값을 막지 않는다", () => {
  const s = factSections(draft(), facts({ country: "중국" }));
  assert.equal(s.find((x) => x.kind === "spec")!.data?.["원산지"], "중국");
  const kr = factSections(draft(), facts({ country: "국산" }));
  assert.equal(kr.find((x) => x.kind === "spec")!.data?.["원산지"], "국산");
});
