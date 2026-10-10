import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestTitle, titleProblems } from "../ui/src/lib/api/contract/listingRules.ts";
import { checkDetailImages, judgeHero, whiteBorderRatio } from "../lib/heroImage.ts";
import { judgeClaims, judgeHeroVerdict, scanGate, scanImages, type StoredScan } from "../lib/imageClaims.ts";
import { judge } from "../lib/legalGate.ts";

// ── 1) 쿠팡 상품명 — 실측 초안 제목(2026-10-01 살아 있는 초안) ──

test("상품명 제안 — 판매자명·구매 유도·꾸밈 기호·상품코드·반복을 빼고, 뺀 것을 돌려준다", () => {
  const a = suggestTitle("[도매라인]최저가*여행용 화장품파우치/확장형 가방/다용도 멀티파우치/수납 가방/대용량 파우");
  assert.equal(a.title, "여행용 화장품파우치 확장형 가방 다용도 멀티파우치 수납 대용량 파우");
  assert.deepEqual(a.removed, ["[도매라인]", "*", "최저가", "가방"]);
  assert.equal(suggestTitle("[ABC0231] 애견유모차/강아지유모차/펫유모차 당일발송").title, "애견유모차 강아지유모차 펫유모차");
  assert.equal(suggestTitle("j0102 Grace 600소형 신발장").title, "Grace 600소형 신발장", "맨 앞 판매자 상품코드");
  assert.equal(suggestTitle("LND (당일출고) 모노바운드 캔버스백").title, "LND 모노바운드 캔버스백", "괄호 속 배송 문구는 괄호째");
  assert.equal(suggestTitle("정품 브라운 체온계 (필터21p포함)").title, "정품 브라운 체온계 (필터21p포함)", "구성 표기 괄호는 둔다");
  assert.equal(suggestTitle("장바구니 [디자인 타포린장바구니] 쇼핑백").title, "장바구니 디자인 타포린장바구니 쇼핑백", "대괄호 속 상품 말은 살린다");
  assert.equal(suggestTitle("세일러복 여아 코스프레").title, "세일러복 여아 코스프레", "합성어 속 '세일'은 건드리지 않는다");
  for (const t of ["[도매라인]최저가*여행용 가방", "도매 강아지 옷 공장 직판", "골프 골프 휴대용"]) {
    assert.deepEqual(titleProblems(suggestTitle(t).title), [], `제안은 규칙을 통과해야 한다 — ${t}`);
  }
});

test("상품명 검사 — 사람이 고친 제목도 같은 규칙으로 막는다", () => {
  const p = titleProblems("[도매라인]최저가*여행용 가방 가방");
  assert.equal(p.length, 3);
  assert.match(p.join(" "), /\[ \] \*/);
  assert.match(p.join(" "), /최저가/);
  assert.match(p.join(" "), /반복 '가방'/);
  assert.deepEqual(titleProblems(""), ["상품명이 비었습니다"]);
  assert.match(titleProblems("가".repeat(101))[0] ?? "", /100자까지/);
  assert.deepEqual(titleProblems("스테인리스 수저통 20cm 2+1 구성"), [], "+ 와 숫자 구성은 허용 기호");
});

// ── 3) 대표이미지 — 쿠팡 문서 규격(정사각형·3MB·JPG/PNG·500~5000px) ──

test("대표이미지 판정 — 규격 위반은 막고, 흰 배경 아님은 경고", () => {
  const ok = { width: 760, height: 760, bytes: 90_000, format: "jpeg", whiteBorder: 0.95 };
  assert.deepEqual(judgeHero(ok), { problems: [], warnings: [] }, "도매꾹 760×760 은 통과(권장 1000px 경고는 두지 않는다)");
  assert.match(judgeHero({ ...ok, width: 719 }).problems.join(), /정사각형/, "실측 하운드체크 리빙박스 719×760");
  assert.match(judgeHero({ ...ok, width: 400, height: 400 }).problems.join(), /최소 500/);
  assert.match(judgeHero({ ...ok, format: "webp" }).problems.join(), /JPG·PNG/);
  assert.match(judgeHero({ ...ok, bytes: 3.5 * 1024 * 1024 }).problems.join(), /3MB/);
  assert.match(judgeHero({ ...ok, whiteBorder: 0.1 }).warnings.join(), /흰색이 아닙니다/);
  assert.deepEqual(judgeHero({ ...ok, whiteBorder: null }).warnings, [], "못 잰 배경은 경고하지 않는다");
});

test("테두리 흰색 비율 — 가운데는 세지 않는다", () => {
  const w = 10, h = 10, c = 3;
  const px = new Uint8Array(w * h * c).fill(255);
  // 가운데 한 점만 검정 — 테두리는 전부 흰색
  px.set([0, 0, 0], (5 * w + 5) * c);
  assert.equal(whiteBorderRatio(px, w, h, c), 1);
  px.set([0, 0, 0], 0); // 모서리 한 점 검정
  assert.ok(whiteBorderRatio(px, w, h, c) < 1);
});

test("상세 사진 주소 — https 로 열리면 바꾸고, http 로만 열리거나 안 열리면 뺀다", async () => {
  const open = new Set(["https://a.com/1.jpg", "https://b.com/2.jpg"]);
  const r = await checkDetailImages(["https://a.com/1.jpg", "http://b.com/2.jpg", "http://c.com/3.jpg", "https://d.com/4.jpg"], async (u) => open.has(u));
  assert.deepEqual(r.kept, ["https://a.com/1.jpg", "https://b.com/2.jpg"]);
  assert.equal(r.upgraded, 1);
  assert.deepEqual(r.dropped.map((d) => d.url), ["http://c.com/3.jpg", "https://d.com/4.jpg"]);
  assert.match(r.dropped[0]!.why, /http 로만/);
});

// ── 4) 이미지 문구 — 모델이 옮겨 적은 줄을 규칙이 판정 ──

test("이미지 문구 판정 — 주장·순위·타 판매처·배송 약속은 찾고, 평범한 설명은 두지 않는다", () => {
  const f = judgeClaims([
    { url: "u1", lines: ["항균 99.9% 원단", "면 100%", "판매량 1위", "스마트스토어 톡톡 상담", "당일발송", "특허 등록 제10-1234567호", "혈액순환 개선"] },
  ]);
  const kinds = f.map((x) => `${x.kind}:${x.text}`);
  assert.ok(kinds.includes("claim:항균 99.9% 원단"));
  assert.ok(kinds.includes("rank:판매량 1위"));
  assert.ok(kinds.includes("contact:스마트스토어 톡톡 상담"));
  assert.ok(kinds.includes("shipping:당일발송"));
  assert.ok(kinds.includes("claim:특허 등록 제10-1234567호"));
  assert.ok(kinds.includes("claim:혈액순환 개선"));
  assert.ok(!kinds.some((k) => k.endsWith(":면 100%")), "혼용률 100% 는 단정 표현이 아니다");
  // 실측(2026-10-01 쿨매트 초안 사진을 qwen3.5:9b 가 옮겨 적은 줄) — 확인할 것이 없어야 한다
  const coolMat = ["여름을 시원하게!", "애견 쿨매트", "시원한 촉감", "Cat & Dog 공용", "통기성 소재", "세탁, 건조 용이", "쿨링 최적화 3단 구조", "미끄럼 방지", "소재", "폴리에스터외", "제조국", "중국"];
  assert.deepEqual(judgeClaims([{ url: "u", lines: coolMat }]), []);
  assert.equal(judgeClaims([{ url: "u", lines: ["고객센터 010-1234-5678"] }])[0]?.kind, "contact");
});

test("대표이미지 판정 — 덧붙인 글자·로고·워터마크가 있으면 확인할 것", () => {
  assert.deepEqual(judgeHeroVerdict("h", { text: false, logo: false, watermark: false, words: "" }), []);
  assert.match(judgeHeroVerdict("h", { text: true, logo: true, watermark: false, words: "1+1 특가" })[0]!.label, /글자·로고/);
  assert.deepEqual(judgeHeroVerdict("h", null), []);
});

test("이미지 문구 검사 — 읽기 실패·조각 상한은 통과로 두지 않고 error 에 적는다", async () => {
  const tiles = async (url: string) => (url === "long" ? Array.from({ length: 50 }, (_, i) => `t${i}`) : ["t"]);
  let calls = 0;
  const ask = async (prompt: string, b64: string) => {
    calls++;
    if (b64 === "t3") return { ok: false as const, reason: "시간 초과" };
    return prompt.includes("대표이미지")
      ? { ok: true as const, text: '{"text":false,"logo":false,"watermark":false,"words":""}', model: "m" }
      : { ok: true as const, text: '{"lines":["항균 99.9%"]}', model: "m" };
  };
  const r = await scanImages("hero", ["long"], { ask, tiles }, () => new Date("2026-10-01T00:00:00Z"));
  assert.equal(calls, 1 + 30 + 1, "대표 1 + 사진당 조각 상한 30(2026-10-11 — 사진 한 장이 상품 전체 조각 상한 40 을 다 쓰지 않게) + 실패한 조각 t3 한 번 더");
  assert.match(r.error ?? "", /시간 초과/);
  assert.match(r.error ?? "", /상한/);
  // 39개 조각이 같은 줄을 냈어도 규칙마다 한 번 — "항균 99.9%"는 효능 주장(항균)·시험 주장(99.9%) 두 규칙에 걸린다
  assert.equal(r.findings.length, 2, "같은 규칙·같은 줄은 한 번만");
  assert.deepEqual(r.urls, ["hero", "long"]);
});

test("등록 게이트(이미지 문구) — 검사 없음·검사 뒤 바뀐 사진·확인 안 한 발견은 막는다", () => {
  const clean: StoredScan = { scannedAt: "x", model: "m", urls: ["http://a/1.jpg", "https://a/2.jpg"], hero: null, findings: [], error: null };
  assert.equal(scanGate(null, [], false).ok, false);
  assert.equal(scanGate(clean, ["https://a/1.jpg", "https://a/2.jpg"], false).ok, true, "http→https 로 바뀐 주소는 같은 사진");
  assert.equal(scanGate(clean, ["https://a/3.jpg"], false).ok, false, "검사 안 한 사진");
  const found = { ...clean, findings: [{ kind: "claim" as const, label: "x", text: "항균 99.9%", url: "u" }] };
  assert.equal(scanGate(found, [], false).ok, false);
  assert.equal(scanGate(found, [], true).ok, true);
  assert.equal(scanGate({ ...clean, error: "사진 판독 실패" }, [], false).ok, false, "못 읽은 부분이 있으면 사람이 봐야 한다");
});

// ── 5) 법무 규칙표 — 오탐 표현(except)과 보강 품목(2026-10-01) ──

const levels = (name: string) => judge({ name }).hits.map((h) => `${h.level}:${h.id}`);

test("법무 규칙 — 오탐 표현은 지우고 진짜 단어는 남긴다", () => {
  assert.ok(!levels("퓨어 세미 소주잔 4P세트 크리스탈술잔").some((x) => x.startsWith("BLOCK")), "소주잔은 주류가 아니다");
  assert.ok(!levels("랩몬스터 남성 골프장갑 미끄럼방지").some((x) => x.startsWith("BLOCK")), "미끄럼의 '럼'");
  assert.ok(levels("소주잔 세트 + 소주 1병").includes("BLOCK:block-alcohol"), "오탐 표현을 지운 뒤 남은 진짜 단어는 걸린다");
  assert.ok(!levels("여행용 화장품파우치 확장형").includes("GATE:gate-cosmetic"));
  assert.ok(levels("해피바스 바디로션 보습").includes("GATE:gate-cosmetic"));
  assert.ok(!levels("엔터콘 목쿠션 등받이").includes("GATE:gate-cosmetic"));
  assert.ok(!levels("미니 파우치 생리대파우치").includes("GATE:gate-quasi-drug"));
  assert.ok(!levels("성인용 일회용 마스크 50매").some((x) => x.startsWith("AGE")), "'성인'만으로 19금이 되지 않는다");
});

test("법무 규칙 — 보강 품목(가스용품·생활화학제품)은 걸리고, 자가진단 체온계는 인허가 확인에서 뺀다", () => {
  assert.ok(levels("캠핑 가스난로 휴대용").includes("GATE:gate-gas-fire"));
  assert.ok(levels("자동차 부동액 사계절용 2L").includes("GATE:gate-chemical"));
  assert.ok(levels("차량용 워셔액 발수").includes("GATE:gate-chemical"));
  assert.ok(!levels("정품 브라운 체온계").includes("GATE:gate-medical-device"));
});

// ── 출고 소요일·공급사 휴가·공급사 이름 — 도매꾹 getItemView 원문(실측 2026-10-01 36144599) ──
import { parseShipAndSeller } from "../lib/domeggook.ts";
import { outboundDays, vacationStop, DEFAULT_OUTBOUND_DAYS } from "../lib/shippingLead.ts";

test("공급사 발송 속도·추가 배송비·사업자명·휴가를 원문에서 읽고, 없는 칸은 null 이다", () => {
  const g = {
    deli: { wating: "즉시배송가능", periodDeli: "0", sendAvg: "0.3", feeExtra: { jeju: "3000", islands: "7000" } },
    seller: { company: { name: "주식회사 디에이치트레이딩", cno: "648-86-01144", phone: "051-808-0928" } },
  };
  const r = parseShipAndSeller(g);
  assert.deepEqual(r.shipSpeed, { prepDays: 0, sendAvgDays: 0.3, waiting: "즉시배송가능" });
  assert.deepEqual(r.extraFee, { jeju: 3000, islands: 7000 });
  assert.equal(r.supplierCompany?.name, "주식회사 디에이치트레이딩");
  assert.equal(r.vacation, null);
  const empty = parseShipAndSeller({});
  assert.deepEqual(empty.shipSpeed, { prepDays: null, sendAvgDays: null, waiting: "" }, "모르는 것을 0(즉시)으로 메우지 않는다");
  assert.equal(empty.supplierCompany, null, "개인 정회원 공급사");
});

test("쿠팡 출고 소요일 = 공급사 발송일(준비기간·평균 발송일 중 큰 쪽, 올림) + 위탁 발주 하루", () => {
  assert.equal(outboundDays({ prepDays: 0, sendAvgDays: 0.3, waiting: "즉시배송가능" }).days, 2);
  assert.equal(outboundDays({ prepDays: 2, sendAvgDays: 1.4, waiting: "2일이상 소요" }).days, 3);
  const slow = outboundDays({ prepDays: 5, sendAvgDays: 2, waiting: "" });
  assert.equal(slow.days, 6);
  assert.match(slow.warning ?? "", /판매자 점수/);
  const unknown = outboundDays(null);
  assert.equal(unknown.days, DEFAULT_OUTBOUND_DAYS);
  assert.match(unknown.warning ?? "", /받지 못했습니다/);
});

test("공급사 휴가 — 중이면 막고, 1주 안 예정이면 경고, 끝났거나 먼 일정·날짜 못 읽음은 막지 않는다", () => {
  const now = new Date("2026-10-01T10:00:00+09:00");
  assert.equal(vacationStop({ start: "2026-09-30", end: "2026-10-03", days: 4 }, now)?.block, true);
  assert.equal(vacationStop({ start: "2026-10-05", end: "2026-10-07", days: 3 }, now)?.block, false);
  assert.equal(vacationStop({ start: "2026-09-01", end: "2026-09-03", days: 3 }, now), null);
  assert.equal(vacationStop({ start: "2026-12-01", end: "2026-12-03", days: 3 }, now), null);
  assert.equal(vacationStop({ start: "언젠가", end: "", days: null }, now)?.block, false);
  assert.equal(vacationStop(null, now), null);
});
