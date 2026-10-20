import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { badgeOf, compileBook, isGenericMark, judgeTrademark, matchLogoName, normalize, tokenize, unknownProperNouns, type BrandBook, type TrademarkInput } from "../lib/trademark.ts";
import { TRADEMARK_ACK_MIN, TRADEMARK_ACK_PRESETS, trademarkAckMissing, trademarkBlocks, trademarkGates } from "../ui/src/lib/api/contract/trademark.ts";
import { parseKiprisXml } from "../lib/kipris.ts";
import { askLogos, LOGO_MAX_IMAGES } from "../lib/trademarkLogo.ts";

const book = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "defaults", "brands.json"), "utf-8")) as BrandBook;
const c = compileBook(book);
const judge = (input: TrademarkInput) => judgeTrademark(c, input);
const levelOf = (title: string) => judge({ titles: [title] }).level;
const brandsOf = (title: string) => judge({ titles: [title] }).hits.filter((h) => h.level).map((h) => h.brandId);

// ── 사전 ──

test("사전 — 800개 이상 · id 중복 없음 · 범주별 · 모조품 정규식이 모두 컴파일된다", () => {
  assert.ok(book.brands.length >= 800, `브랜드 ${book.brands.length}개`);
  const own = c.brands.filter((_, i) => !book.brands[i]!.parent);
  assert.equal(new Set(own.map((b) => b.id)).size, own.length, "부모 줄 id 는 겹치지 않는다");
  const ids = new Set(own.map((b) => b.id));
  for (const b of book.brands) if (b.parent) assert.ok(ids.has(b.parent), `${b.name} 의 부모 ${b.parent} 가 사전에 있다`);
  const cats = new Set(book.brands.map((b) => b.cat));
  for (const need of ["luxury", "sports", "outdoor", "tech", "cosmetics", "retail", "character", "automotive", "toy"]) assert.ok(cats.has(need), need);
  for (const r of book.counterfeit) assert.doesNotThrow(() => new RegExp(r.pattern, "iu"), r.label);
  for (const name of ["Trader Joe's", "Starbucks", "Costco", "IKEA", "MUJI", "Daiso", "Disney", "Marvel", "Sanrio", "Hello Kitty", "Kuromi", "My Melody", "Cinnamoroll", "Pokemon", "Kakao Friends", "Line Friends", "BT21", "Crayon Shin-chan", "Pororo", "One Piece", "LEGO"]) {
    assert.ok(book.brands.some((b) => b.name === name), name);
  }
});

test("정규화 — 대소문자·아포스트로피·악센트·한글과 라틴/숫자 경계", () => {
  assert.equal(normalize("JOE’S"), "joes");
  assert.equal(normalize("Hermès"), "hermes");
  assert.deepEqual(tokenize("나이키NIKE 아이폰15프로"), ["나이키", "nike", "아이폰", "15", "프로"]);
  assert.deepEqual(tokenize("H&M x Dolce & Gabbana"), ["h&m", "x", "dolce", "&", "gabbana"]);
});

// ── 계기 사례: supply:68173981 (2026-10-11 운영 실데이터) ──

test("계기 사례 — 사진 'TRADER' / 'JOE'S'(두 줄) + 상품명 '정품 공장' = 차단", () => {
  const v = judge({
    titles: ["신상 대형 멋진 외삼촌 토트백 대용량 캔버스 가방 자수 패션 숄더백 정품 공장 제품"],
    desc: ["재질: 캔버스\n유행 요소: 자수, 배색\n안감 재질: 안감 천 없음"],
    photos: [
      { url: "https://img/1.jpg", lines: ["TRADER", "JOE'S"] },
      { url: "https://img/2.jpg", lines: ["TRADER", "JOE'S", "Reusable", "Tote Bag"] },
    ],
  });
  assert.equal(v.level, "BLOCK");
  const h = v.hits[0]!;
  assert.equal(h.brandId, "trader-joes");
  assert.equal(h.evidence[0]!.where, "photo");
  assert.equal(h.evidence[0]!.url, "https://img/1.jpg");
  assert.match(h.why, /정품 공장/);
  assert.deepEqual(v.signals.map((s) => [s.label, s.where]), [["정품 공장", "title"]]);
  assert.equal(trademarkBlocks(v).length, 1);
  assert.deepEqual(badgeOf(v), { level: "BLOCK", brands: ["트레이더조(Trader Joe's)"] });
});

test("같은 사진 글자라도 모조품 표기가 없으면 확인(GATE) — 사람이 이유를 적어야 등록", () => {
  const v = judge({ titles: ["캔버스 토트백 대용량"], photos: [{ url: "u", lines: ["TRADER", "JOE'S"] }] });
  assert.equal(v.level, "GATE");
  assert.deepEqual(trademarkAckMissing(v, []).map((h) => h.id), ["tm-trader-joes"]);
  assert.deepEqual(trademarkAckMissing(v, [{ id: "tm-trader-joes", reason: "짧음" }]).map((h) => h.id), ["tm-trader-joes"], `이유는 ${TRADEMARK_ACK_MIN}자 이상`);
  assert.deepEqual(trademarkAckMissing(v, { "tm-trader-joes": TRADEMARK_ACK_PRESETS[0]! }), []);
  for (const p of TRADEMARK_ACK_PRESETS) assert.ok(p.length >= TRADEMARK_ACK_MIN, p);
});

// ── 낱말 경계 ──

test("낱말 경계 — 다른 낱말 속에서는 걸리지 않는다", () => {
  assert.equal(levelOf("LGBT 무지개 깃발"), null, "LG ⊄ LGBT");
  assert.equal(levelOf("파인애플 슬라이서"), null, "애플 ⊄ 파인애플");
  assert.equal(levelOf("게스트 슬리퍼 10켤레"), null, "게스 ⊄ 게스트");
  assert.equal(levelOf("필라테스 매트"), null, "필라 ⊄ 필라테스");
  assert.equal(levelOf("닥스훈트 인형"), null);
});

test("한글 붙여 쓰기 — 브랜드 + 상품 낱말·조사는 잡고, 아무 꼬리나 잡지 않는다", () => {
  assert.deepEqual(brandsOf("나이키운동화 280"), ["nike"]);
  assert.deepEqual(brandsOf("구찌가방 정품"), ["gucci"]);
  assert.equal(levelOf("구찌뽕 열매"), null, "꼬리가 상품 낱말이 아니면 아니다");
});

test("여러 낱말 이름 · 붙여 쓴 이름 · 영어 소유격", () => {
  assert.deepEqual(brandsOf("Trader Joes 에코백"), ["trader-joes"]);
  assert.deepEqual(brandsOf("traderjoes mini tote"), ["trader-joes"]);
  assert.deepEqual(brandsOf("The North Face 눕시 패딩"), ["the-north-face"]);
  assert.deepEqual(brandsOf("Levi's 501"), ["levis"]);
});

// ── 흔한 낱말과 겹치는 이름 ──

test("weak — 상품 문맥이 있어야 센다(코치 가방 ○ · 헬스 코치 ×)", () => {
  assert.deepEqual(brandsOf("코치 가방 시그니처"), ["coach"]);
  assert.equal(levelOf("1:1 헬스 코치 상담권"), null);
  assert.equal(levelOf("코치자켓 바람막이"), null, "except — 코치자켓은 옷 이름");
  assert.equal(levelOf("갤럭시 고기불판 35cm"), null, "갤럭시는 갤럭시 문맥 없이 안 센다");
  assert.equal(levelOf("오메가3 영양제 케이스"), null, "except 오메가3");
});

test("strict — 그 브랜드 문맥이 있어야만(무지·폴로·미니·원피스·카카오)", () => {
  assert.equal(levelOf("무지 티셔츠 반팔 10장"), null, "무지 = 민무늬");
  assert.equal(levelOf("폴로 티셔츠 남성 반팔"), null, "폴로 = 카라 티");
  assert.deepEqual(brandsOf("폴로 랄프로렌 셔츠"), ["ralph-lauren"]);
  assert.equal(levelOf("미니 크로스백 데일리"), null);
  assert.equal(levelOf("앞치마 방수 원피스"), null);
  assert.deepEqual(brandsOf("원피스 루피 피규어"), ["one-piece"]);
  assert.equal(levelOf("카카오 닙스 500g"), null, "카카오 = 카카오 열매");
  assert.equal(levelOf("바비 인견훌라3부속바지"), null, "운영 실데이터 오탐(2026-10-11)");
  // 약한 일치는 보이기만 한다(level null)
  const v = judge({ titles: ["미니 화로 고기팬"] });
  assert.equal(v.level, null);
  assert.ok(v.hits.every((h) => h.level === null));
});

test("로고 판독은 흔한 낱말 이름도 센다 — 로고가 보였다는 것 자체가 근거", () => {
  const v = judge({ titles: ["반팔 티셔츠"], logo: { checkedAt: "t", model: "m", images: [{ url: "u", ok: true, names: ["Polo Ralph Lauren"], error: null }] } });
  assert.equal(v.level, "GATE");
  assert.equal(v.hits[0]!.evidence[0]!.where, "logo");
  assert.equal(matchLogoName(c, "MUJI")?.alias, "muji");
});

// ── 호환 표기 ──

test("호환 표기 — 전자·자동차 등은 경고만(IP), 명품은 호환이 없다", () => {
  assert.equal(levelOf("아이폰 15 호환 케이스 투명"), "IP");
  assert.equal(levelOf("갤럭시 S24 전용 강화유리"), "IP");
  assert.equal(levelOf("for iPhone 16 magnetic case"), "IP");
  assert.equal(levelOf("아이폰용 충전 케이블 1m"), "IP");
  assert.equal(levelOf("투싼 NX4 바닥매트 카매트"), "IP", "운영 실데이터 — 차종 이름은 쓰임새");
  assert.equal(levelOf("LG건조기받침대 4P"), "IP");
  assert.equal(levelOf("샤넬 호환 체인 스트랩"), "GATE", "명품은 호환 범주가 아니다");
  assert.equal(levelOf("정품 브라운 체온계 (필터21p포함)"), "GATE", "브랜드 옆 '정품' = 그 브랜드 물건을 판다");
  assert.equal(levelOf("40OZ 스탠리 텀블러 아이스 보온컵"), "GATE");
});

test("호환 + 모조품 — 강한 표기면 차단, 약한 표기(S급)는 확인", () => {
  assert.equal(levelOf("아이폰 호환 케이스 정품급"), "BLOCK");
  assert.equal(levelOf("아이폰 호환 케이스 S급 품질"), "IP");
  assert.equal(levelOf("샤넬 클래식 플랩백 S급"), "BLOCK");
});

// ── 모조품 표기 ──

test("모조품 표기 — 브랜드와 합치면 차단, 판매자 보증 문구는 아니다", () => {
  assert.equal(levelOf("구찌 마몽 미러급 숄더백"), "BLOCK");
  assert.equal(levelOf("나이키 덩크 1:1 제작"), "BLOCK");
  assert.equal(levelOf("샤넬st 트위드 자켓"), "BLOCK", "브랜드 + st");
  assert.equal(levelOf("샤넬 스타일 트위드 자켓"), "BLOCK", "브랜드 + 스타일");
  assert.equal(levelOf("나이키 운동화 가품 시 200% 보상"), "GATE", "가품 시 보상 = 정품 보증 문구");
  assert.equal(levelOf("특가품 수건 10장"), null, "특가품 ⊅ 가품");
  assert.equal(levelOf("사이드미러 제품 커버"), null, "미러 제품 = 자동차 거울");
  assert.equal(levelOf("정품 브라운 체온계"), "GATE", "정품만으로는 모조품 표기가 아니다");
});

test("브랜드를 못 찾은 강한 모조품 표기 — 확인(GATE)으로 사람이 본다 · 약한 표기만이면 없음", () => {
  const v = judge({ titles: ["레플리카 가방 숄더백"] });
  assert.equal(v.level, "GATE");
  assert.equal(v.hits[0]!.id, "tm-counterfeit");
  assert.equal(levelOf("이미테이션 귀걸이 진주"), null, "이미테이션 쥬얼리는 일반 범주");
});

// ── 사진·로고·판독 실패 ──

test("판독 실패는 '없음'이 아니다 — 로고 못 읽은 사진은 unreadable · 안 물어봤으면 not-run", () => {
  assert.equal(judge({ titles: ["토트백"] }).logo.status, "not-run");
  const v = judge({
    titles: ["토트백"],
    logo: { checkedAt: "t", model: "m", images: [{ url: "a", ok: true, names: [], error: null }, { url: "b", ok: false, names: [], error: "시간 초과" }] },
  });
  assert.equal(v.logo.status, "partial");
  assert.deepEqual(v.logo.unreadable, [{ url: "b", error: "시간 초과" }]);
  assert.match(v.logo.note, /없음' 아님/);
  const all = judge({ titles: ["토트백"], logo: { checkedAt: "t", model: null, images: [{ url: "b", ok: false, names: [], error: "Ollama 응답 없음" }] } });
  assert.equal(all.logo.status, "failed");
  assert.equal(all.level, null);
});

test("사전에 없는 로고 이름도 확인 대상 · 'none'은 무시", () => {
  const v = judge({ titles: ["가방"], logo: { checkedAt: "t", model: "m", images: [{ url: "a", ok: true, names: ["none"], error: null }, { url: "b", ok: true, names: ["Zorblax"], error: null }] } });
  assert.equal(v.level, "GATE");
  assert.equal(v.hits[0]!.id, "tm-logo-zorblax");
  assert.equal(v.hits[0]!.brandId, null);
});

test("상품명이 호환 표기면 같은 브랜드의 사진 글자도 호환 맥락 — 로고는 예외", () => {
  const t = { titles: ["맥세이프 호환 카드지갑"], photos: [{ url: "p", lines: ["MagSafe Card Wallet"] }] };
  assert.equal(judge(t).level, "IP");
  assert.equal(judge({ ...t, logo: { checkedAt: "t", model: "m", images: [{ url: "p", ok: true, names: ["Apple"], error: null }] } }).level, "GATE");
});

test("사전을 못 읽으면 판정 불가(reason) — 호출자가 등록을 막는다", () => {
  const v = judgeTrademark(null, { titles: ["나이키"] });
  assert.ok(v.reason);
  assert.equal(v.hits.length, 0);
});

// ── KIPRIS ──

test("사전에 없는 고유명사 후보 — 대문자 라틴 4자 이상, 흔한 영어·사전 이름 제외", () => {
  assert.deepEqual(unknownProperNouns(c, ["TRADER", "JOE'S", "Reusable", "Tote Bag", "Zorblax Studio", "MADE IN CHINA", "QUALITY"]), ["zorblax"], "studio 는 사전 이름(studio ghibli)의 낱말");
});

test("KIPRIS 키가 없으면 부르지 않고 그렇게 말한다 · 등록 상표 결과는 확인(GATE)만, 차단은 아니다", () => {
  const photos = [{ url: "p", lines: ["Zorblax"] }];
  assert.equal(judge({ titles: ["가방 정품 공장"], photos }).kipris.status, "no-key");
  assert.match(judge({ titles: ["가방"], photos }).kipris.note, /KIPRIS 키 없음 — 사전·사진 판독만/);
  const v = judge({ titles: ["가방 정품 공장"], photos, kipris: { keyPresent: true, results: [{ term: "zorblax", registered: true, marks: ["ZORBLAX"], error: null }] } });
  const h = v.hits.find((x) => x.id === "tm-kipris-zorblax");
  assert.equal(h?.level, "GATE");
  const failed = judge({ titles: ["가방"], photos, kipris: { keyPresent: true, results: [{ term: "zorblax", registered: null, marks: [], error: "HTTP 500" }] } });
  assert.equal(failed.kipris.status, "error");
  assert.equal(failed.level, null);
});

test("KIPRIS 응답 XML — 결과 코드 · 항목 · 키 미등록 오류", () => {
  const ok = parseKiprisXml(
    `<response><header><successYN>Y</successYN><resultCode>00</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></header><body><items><item><applicationNumber>4020200000001</applicationNumber><title>ZORBLAX</title><applicationStatus>등록</applicationStatus><applicantName>주식회사 조블락스</applicantName></item><item><title>ZORBLAX CAFE</title><applicationStatus>거절</applicationStatus></item></items><count><totalCount>2</totalCount></count></body></response>`,
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.items.length, 2);
    assert.equal(ok.items[0]!.title, "ZORBLAX");
    assert.equal(ok.items[0]!.applicationStatus, "등록");
  }
  const bad = parseKiprisXml(`<response><header><successYN>N</successYN><resultCode>30</resultCode><resultMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</resultMsg></header></response>`);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.reason, /30/);
});

// ── 등록 요청 모양(app/api/v2/_lib/register.ts parseRegister) ──

test("등록 요청 — trademarkAck 는 [{id, reason}] 배열만 받고, 이유는 다듬어 create 로 넘긴다", async () => {
  const { parseRegister } = await import("../app/api/v2/_lib/register.ts");
  const good = { draftId: "a", previewDigest: "a".repeat(64), notices: [], categoryCode: "7890", sellPrice: 12000, noticeGroup: "주방용품", certificationType: "", requestApproval: false, spec: { modelNo: "K" }, attributes: [], title: "캔버스 토트백" };
  const none = parseRegister(good);
  assert.ok(none.ok && none.req.trademarkAck === undefined, "안 보내면 확인 안 함(create 가 거절)");
  const ok = parseRegister({ ...good, trademarkAck: [{ id: "tm-trader-joes", reason: "  정품 매입 증빙 있음(거래명세서)  " }] });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.req.trademarkAck, [{ id: "tm-trader-joes", reason: "정품 매입 증빙 있음(거래명세서)" }]);
  assert.equal(parseRegister({ ...good, trademarkAck: "tm-trader-joes" }).ok, false);
  assert.equal(parseRegister({ ...good, trademarkAck: [{ id: "tm-x" }] }).ok, false);
  assert.equal(parseRegister({ ...good, trademarkAck: [{ id: "tm-x", reason: "x".repeat(301) }] }).ok, false);
});

// ── 로고 질문(비전 — 흉내) ──

test("로고 질문 — 대표 + 상세 최대 4장, 첫 조각만 · 실패는 판독 못 함으로", async () => {
  const asked: string[] = [];
  const r = await askLogos("hero", ["d1", "d2", "d3", "d4", "d5"], {
    tiles: async (u) => {
      if (u === "d2") throw new Error("HTTP 404");
      return [`${u}-t0`, `${u}-t1`];
    },
    ask: async (_p, b64) => {
      asked.push(b64);
      if (b64 === "d3-t0") return { ok: false, reason: "시간 초과" };
      if (b64 === "d4-t0") return { ok: true, text: "엉망", model: "m" };
      return { ok: true, text: b64 === "hero-t0" ? '{"visible":true,"names":["Trader Joe\'s"]}' : '{"visible":false,"names":[]}', model: "m" };
    },
  });
  assert.equal(LOGO_MAX_IMAGES, 4);
  assert.deepEqual(r.images.map((i) => i.url), ["hero", "d1", "d2", "d3", "d4"]);
  assert.deepEqual(r.images.map((i) => i.ok), [true, true, false, false, false]);
  assert.deepEqual(r.images[0]!.names, ["Trader Joe's"]);
  assert.match(r.images[2]!.error ?? "", /404/);
  assert.match(r.images[4]!.error ?? "", /형식/);
  assert.ok(!asked.includes("d1-t1"), "첫 조각만 묻는다");
  const v = judge({ titles: ["토트백"], logo: r });
  assert.equal(v.level, "GATE");
  assert.equal(v.logo.status, "partial");
  assert.equal(trademarkGates(v)[0]!.brandId, "trader-joes");
});

// ── 검수(2026-10-11) 지적 사항 ──

test("[검수 1] 공급사 상세는 상품 설명 칸(item)만 — 배송·행사 안내의 공지 문구와 사진은 판정에 넣지 않는다", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { ensureSourcingSchema } = await import("../lib/sourcingSchema.ts");
  const { trademarkInput } = await import("../lib/trademarkStore.ts");
  const db = new DatabaseSync(":memory:");
  ensureSourcingSchema(db);
  db.prepare(
    "INSERT INTO draft_supplier_read (draft_id, read_at, supply_no, market, desc_ok, desc_json, images_json, total, covered) VALUES (?, ?, ?, ?, 1, ?, ?, 3, 3)",
  ).run(
    "d1", "t", "1", "supply",
    JSON.stringify([{ key: "item", text: "재질: 캔버스" }, { key: "deli", text: "짝퉁 판매 업체와 다릅니다 · 나이키 정품급 문의 사절" }, { key: "event", text: "샤넬 이벤트" }]),
    JSON.stringify([
      { url: "item.jpg", section: "item", ok: true, lines: ["TRADER", "JOE'S"], error: null, readAt: "t" },
      { url: "deli.jpg", section: "deli", ok: true, lines: ["가품 판매 업체 신고"], error: null, readAt: "t" },
      { url: "event.jpg", section: "event", ok: true, lines: ["GUCCI 이벤트"], error: null, readAt: "t" },
    ]),
  );
  const input = trademarkInput(db, "d1", ["캔버스 토트백"], c);
  assert.deepEqual(input.desc, ["재질: 캔버스"]);
  assert.deepEqual(input.photos?.map((p) => p.url), ["item.jpg"]);
  const v = judgeTrademark(c, input);
  assert.deepEqual(v.hits.filter((h) => h.level).map((h) => [h.brandId, h.level]), [["trader-joes", "GATE"]], "행사 칸의 GUCCI·배송 칸의 정품급은 보지 않는다");
  db.close();
});

test("[검수 1] 모조품 표기의 부정 문맥(판매자 보증·공지)은 표기가 아니다 — 진짜 표기는 그대로 잡는다", () => {
  const sig = (t: string) => judge({ titles: [t] }).signals.map((s) => s.label);
  for (const t of [
    "나이키 운동화 가품 판매 시 200% 보상",
    "나이키 운동화 가품은 절대 취급하지 않습니다",
    "나이키 운동화 짝퉁 아님 정품만",
    "나이키 운동화 짝퉁 근절 캠페인",
    "나이키 운동화 모조품 판매 금지",
    "나이키 운동화 이미테이션 아닙니다",
    "나이키 운동화 가품 의심 시 신고",
  ]) {
    assert.deepEqual(sig(t), [], t);
    assert.equal(judge({ titles: [t] }).level, "GATE", `${t} — 브랜드 확인만`);
  }
  assert.deepEqual(sig("샤넬 레플리카 가방 흠집 없는 새상품"), ["레플리카"], "뒤에 '없는'이 멀리 있어도 진짜 표기");
  assert.equal(levelOf("샤넬 레플리카 가방 흠집 없는 새상품"), "BLOCK");
  assert.equal(levelOf("구찌 짝퉁 가방"), "BLOCK");
});

test("[검수 1] 차단은 브랜드와 모조품 표기가 같은 조각이거나 둘 다 상품 자체(상품명·사진·로고)에 있을 때만 — 공급사 글과 엮이면 확인(GATE)", () => {
  // 공급사 글 다른 줄끼리 — 사람이 본다
  assert.equal(judge({ titles: ["캔버스 가방"], desc: ["샤넬 스타일 아닌 기본 디자인입니다", "정품급 마감"] }).level, "GATE");
  const v = judge({ titles: ["샤넬 체인 숄더백"], desc: ["원단 정품급 마감"] });
  assert.equal(v.level, "GATE", "상품명 브랜드 + 공급사 글의 표기");
  assert.match(v.hits[0]!.why, /다른 칸\(공급사 글\)/);
  // 같은 줄이면 차단
  assert.equal(judge({ titles: ["체인 숄더백"], desc: ["샤넬 정품급 마감"] }).level, "BLOCK");
  // 상품명 + 사진(이 상품 자체)은 위치가 달라도 차단
  assert.equal(judge({ titles: ["체인 숄더백 정품급"], photos: [{ url: "p", lines: ["CHANEL"] }] }).level, "BLOCK");
  assert.equal(judge({ titles: ["샤넬 체인 숄더백"], photos: [{ url: "p", lines: ["미러급 퀄리티"] }] }).level, "BLOCK");
  // 사진 로고 + 상품명 표기
  assert.equal(judge({ titles: ["숄더백 미러급"], logo: { checkedAt: "t", model: "m", images: [{ url: "p", ok: true, names: ["Chanel"], error: null }] } }).level, "BLOCK");
});

test("[검수 1] 로고 답 'unknown'·'로고 없음'·'none' 같은 말은 상표 이름이 아니다", async () => {
  const { isNoLogoName } = await import("../lib/trademark.ts");
  for (const n of ["unknown", "Unknown brand", "로고 없음", "브랜드 없음", "알 수 없음", "none", "N/A", "식별 불가", "no visible logo", "generic", "-"]) assert.ok(isNoLogoName(n), n);
  for (const n of ["Nike", "Trader Joe's", "헬로키티", "Zorblax"]) assert.equal(isNoLogoName(n), false, n);
  const v = judge({ titles: ["가방"], logo: { checkedAt: "t", model: "m", images: [{ url: "a", ok: true, names: ["unknown", "로고 없음", "알 수 없는 로고"], error: null }] } });
  assert.equal(v.level, null);
  const r = await askLogos(null, ["d1"], { tiles: async () => ["t"], ask: async () => ({ ok: true, text: '{"visible":true,"names":["unknown","브랜드 미상"]}', model: "m" }) });
  assert.deepEqual(r.images[0]!.names, [], "파서도 거른다");
});

test("[검수 2] 등록 단계(requireLogo) — 로고를 안 물었거나 전부 못 읽었으면 사람 확인(GATE), 일부 못 읽음은 경고만", () => {
  const notRun = judge({ titles: ["캔버스 가방"], requireLogo: true });
  assert.deepEqual(notRun.hits.map((h) => [h.id, h.level]), [["tm-logo-unread", "GATE"]]);
  assert.match(notRun.hits[0]!.why, /로고 판독 안 됨 — 사진을 직접 보고 상표 없음을 확인하십시오/);
  assert.deepEqual(trademarkAckMissing(notRun, []).map((h) => h.id), ["tm-logo-unread"]);
  assert.deepEqual(trademarkAckMissing(notRun, [{ id: "tm-logo-unread", reason: "사진 12장을 직접 봤고 로고 없음" }]), []);
  const failed = judge({ titles: ["캔버스 가방"], requireLogo: true, logo: { checkedAt: "t", model: null, images: [{ url: "a", ok: false, names: [], error: "시간 초과" }] } });
  assert.equal(failed.hits[0]!.id, "tm-logo-unread");
  assert.equal(failed.hits[0]!.evidence[0]!.url, "a");
  const partial = judge({ titles: ["캔버스 가방"], requireLogo: true, logo: { checkedAt: "t", model: "m", images: [{ url: "a", ok: true, names: [], error: null }, { url: "b", ok: false, names: [], error: "x" }] } });
  assert.equal(partial.level, null);
  assert.equal(partial.logo.status, "partial");
  // 목록 배지·소싱(requireLogo 없음)은 이 항목을 만들지 않는다
  assert.equal(judge({ titles: ["캔버스 가방"] }).level, null);
});

test("[검수 3] 등록 거절 응답이 상표 항목을 그대로 넘긴다 — 화면이 이유 칸을 띄운다", async () => {
  const { rejection } = await import("../app/api/v2/_lib/register.ts");
  const hit = judge({ titles: ["스누피 수저통"] }).hits[0]!;
  const r = rejection(400, { error: "상표 확인이 필요합니다", field: "trademarkAck", hits: [hit.id], trademarkHits: [hit, { bad: true }] });
  assert.equal(r.field, "trademarkAck");
  assert.deepEqual(r.trademarkHits?.map((h) => h.id), [hit.id], "모양이 아닌 것은 버린다");
  assert.equal("trademarkHits" in rejection(400, { error: "x" }), false);
});

test("[검수 4] Lee — 홀로 선 '리'는 걸리지 않는다", () => {
  for (const t of ["리 모던 수납함", "스텐 냄비 리 뚜껑", "리 커튼 봉"]) assert.equal(levelOf(t), null, t);
  assert.deepEqual(brandsOf("Lee 청바지 빅로고"), ["lee"]);
});

test("🔴 로고 판독의 일반 표기(UV·LED·BPA FREE)는 상표 후보가 아니다 — 도시락 대표이미지 'UV'가 등록을 막았다(2026-10-20)", () => {
  for (const g of ["UV", "uv", "LED", "BPA FREE", "KC", "1+1", "USB-C", "PREMIUM™"]) assert.equal(isGenericMark(g), true, g);
  for (const b of ["CIMELAX", "m.doll", "UV클린", "짱구"]) assert.equal(isGenericMark(b), false, b);
  const c = compileBook(book);
  const v = judgeTrademark(c, { titles: ["보틀 도시락 1.2L"], logo: { checkedAt: "x", model: "m", images: [{ url: "https://img/h.jpg", ok: true, names: ["UV", "CIMELAX"] }] } } as TrademarkInput);
  assert.ok(!v.hits.some((h) => h.id === "tm-logo-uv"), JSON.stringify(v.hits.map((h) => h.id)));
  assert.ok(v.hits.some((h) => h.id === "tm-logo-cimelax" && h.level === "GATE"), "업체 로고는 계속 사람이 본다");
});
