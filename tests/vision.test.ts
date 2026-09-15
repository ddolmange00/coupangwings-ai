import assert from "node:assert/strict";
import test from "node:test";

import { acceptBrand, acceptKc, interleaveTiles, isDiagramDump, isNoticeImage, isNotAMaker, isTableHit, MAX_TABLE_CALLS, mergeSpec, normalizeVisionRow, specFieldCount } from "../lib/vision.ts";

/**
 * 비전 판독의 **순수 부분**만 검증한다 — 모델 호출은 벤치(scratchpad, 2026-09-05)로 실측했고 여기서는
 * 그 실측 출력(원문 그대로)이 사양으로 어떻게 정규화되는지를 고정한다. 아래 입력은 실제 모델 출력을 복사한 것이다.
 */

test("qwen3.5 고시표 출력 — 자리표시자는 빠지고 진짜 값만 남는다 (스푼저울 54318976)", () => {
  const spec = normalizeVisionRow({
    brand: "", modelNo: "스푼형 디지털저울", kcCert: "해당없음", material: "ABS 외", color: "상품페이지 참조",
    power: "", size: "상품페이지 참조", weight: "상품페이지 참조", madeIn: "중국", maker: "별도표기", productName: "스푼형 디지털저울",
  });
  assert.deepEqual(spec, { modelNo: "스푼형 디지털저울", material: "ABS 외", madeIn: "중국" });
  assert.equal(isTableHit(spec), true);
});

test("KC 번호 두 줄은 ' / ' 로 이어지고, '상세이미지 참조' 크기는 빠진다 (로봇청소기 11350587)", () => {
  const spec = normalizeVisionRow({
    brand: "", modelNo: "ES32", kcCert: "MSIP-REI-PO7-SWEEPING-ROBOT\nXU101361-18001C", material: "ABS,플라스틱", color: "",
    power: "5V1A이하 아답터 사용\n1500mAh 3.7V", size: "상세이미지 참조", weight: "약820g", madeIn: "중국", maker: "(주)포커스글로벌", productName: "이에스 로봇청소기",
  });
  assert.equal(spec.kcCert, "MSIP-REI-PO7-SWEEPING-ROBOT / XU101361-18001C");
  assert.equal(spec.power, "5V1A이하 아답터 사용 / 1500mAh 3.7V");
  assert.equal(spec.size, undefined);
  assert.equal(spec.maker, "(주)포커스글로벌");
  assert.equal(specFieldCount(spec), 7);
});

test("🔴 라벨을 값으로 지어낸 출력은 버린다 (gemma4 실측: '쇼핑몰_브랜드_공지' / 'KC_전파_안전인증_번호_공지')", () => {
  const spec = normalizeVisionRow({ brand: "쇼핑몰_브랜드_공지", kcCert: "KC_전파_안전인증_번호_공지", modelNo: "", productName: "" });
  assert.deepEqual(spec, {});
  assert.equal(isTableHit(spec), false);
});

test("표 없는 조각(치수 하나)은 표 판정이 아니고, 상품명 속 기본모델명은 모델명으로 건진다", () => {
  assert.equal(isTableHit(normalizeVisionRow({ size: "7.0cm" })), false);
  const spec = normalizeVisionRow({ modelNo: "", productName: "자외선 광파 모기 퇴치기 (기본모델명:203)" });
  assert.equal(spec.modelNo, "203");
});

test("합치기는 먼저 읽은 값(표 조각)을 유지한다", () => {
  const merged = mergeSpec({ modelNo: "ES32", size: "10cm" }, { modelNo: "WRONG", color: "블랙", size: "" });
  assert.deepEqual(merged, { modelNo: "ES32", size: "10cm", color: "블랙" });
});

test("따로 물은 KC 답은 인증번호 꼴일 때만 받는다 — 틀린 번호는 빈칸보다 나쁘다", () => {
  assert.equal(acceptKc("MSIP-REI-PO7-SWEEPING-ROBOT"), "MSIP-REI-PO7-SWEEPING-ROBOT");
  assert.equal(acceptKc("XU101361-18001C 입니다"), "XU101361-18001C");
  assert.equal(acceptKc("R-R-ABC-2024001."), "R-R-ABC-2024001");
  assert.equal(acceptKc("없음"), undefined);
  assert.equal(acceptKc("KC_전파_안전인증_번호_공지"), undefined);
  assert.equal(acceptKc("인증번호는 이미지에 없습니다"), undefined);
  assert.equal(acceptKc("ABCDEFG"), undefined, "숫자 없는 토큰은 번호가 아니다");
});

test("따로 물은 브랜드 답은 짧은 한 단어만 받고 라벨어·없음은 버린다", () => {
  assert.equal(acceptBrand("젠카"), "젠카");
  assert.equal(acceptBrand("브랜드: MOBENSTON"), "MOBENSTON");
  assert.equal(acceptBrand("없음"), undefined);
  assert.equal(acceptBrand("쇼핑몰_브랜드_공지"), undefined);
  assert.equal(acceptBrand("로고가 보이지 않습니다"), undefined);
});

// ── 어느 이미지를 보느냐 ────────────────────────────────────────────────────
// 실측 2026-09-15 (데이터셋 180조각 스크리닝): 사양표의 93%(26/28)가 각 이미지의 최하단
// 조각에 있었고, 그 표가 실린 이미지의 순번은 0~5 에 고르게 흩어져 있었다.
// 옛 순서는 호출 예산을 앞 두 장에 다 쓰고 나머지 장의 표를 아예 못 봤다.

test("🔴 각 장의 맨 아래를 먼저 훑는다 — 한 장을 파고들지 않는다", () => {
  const order = interleaveTiles([["A0", "A1"], ["B0", "B1"], ["C0"]]);
  assert.deepEqual(order, ["A0", "B0", "C0", "A1", "B1"]);
  // 호출 예산 4 이면 A0·B0·C0 까지 본다(옛 순서는 A0·A1·B0·B1 로 C 를 못 봤다)
  assert.deepEqual(order.slice(0, MAX_TABLE_CALLS), ["A0", "B0", "C0", "A1"]);
});

test("길이가 다른 장이 섞여도 순서가 무너지지 않는다", () => {
  assert.deepEqual(interleaveTiles([["A0"], [], ["C0", "C1"]]), ["A0", "C0", "C1"]);
  assert.deepEqual(interleaveTiles([]), []);
  assert.deepEqual(interleaveTiles([[], []]), []);
});

test("🔴 공지·배송 이미지는 후보에서 뺀다 — 수전의 최대 파일이 배송안내였다", () => {
  // 실측: http://gi.esmplus.com/dyoung2020/CS/CS_B2B_ON.jpg (985KB) 가 크기 1위였다
  assert.equal(isNoticeImage("http://gi.esmplus.com/dyoung2020/CS/CS_B2B_ON.jpg"), true);
  assert.equal(isNoticeImage("http://gi.esmplus.com/dyoung2020/CS/DELIVERY_B2B.jpg"), true);
  // 퍼센트 인코딩된 한글 파일명도 잡는다 — 실측 '도매매 필독사항.jpg'
  assert.equal(isNoticeImage("https://gi.esmplus.com/dad/%EB%8F%84%EB%A7%A4%EB%A7%A4%20%ED%95%84%EB%8F%85%EC%82%AC%ED%95%AD.jpg"), true);
  // 상세 이미지는 통과해야 한다
  assert.equal(isNoticeImage("https://gi.esmplus.com/dyoung2020/HAELIM_B2B/01_HN_HL5036_DETAIL_03.jpg"), false);
  assert.equal(isNoticeImage("https://cdn.domeggook.com/main.jpg"), false);
});

// ── 판독 후처리 ─────────────────────────────────────────────────────────────
// 실측 2026-09-15 (gold 8건 평가): 사양표에 크기 행이 없는 상품에서 모델이 제품 그림의
// 치수들을 긁어 size 로 냈고, '제조국/제조사' 결합 행에서 국가명을 maker 로 냈다.
// 둘 다 그대로 두면 쿠팡 고시에 틀린 표기가 나간다.

test("🔴 치수 도해를 긁어온 크기는 버린다", () => {
  // 실측된 오답 그대로 — Q4 는 4개, Q8 은 9개까지 긁었다
  assert.equal(isDiagramDump("53mm x 150mm x 143mm x 36mm"), true);
  assert.equal(isDiagramDump("53mm x 150mm x 143mm / 36mm / 70mm / 215mm / 19mm / 32mm / 500mm"), true);
  // 정상 크기는 남는다 — gold 에서 관측된 최대 토큰 수는 3 이다
  assert.equal(isDiagramDump("17cm x 34cm, 두께 6mm"), false);
  assert.equal(isDiagramDump("25x12x11 cm"), false);
  assert.equal(isDiagramDump("25cm*25cm*2cm"), false);
  assert.equal(isDiagramDump(undefined), false);
});

test("🔴 제조사 자리에 온 국가명·안내문구는 버린다", () => {
  assert.equal(isNotAMaker("중국 수입제품"), true);
  assert.equal(isNotAMaker("판매자 연락처 참조"), true);
  assert.equal(isNotAMaker("상세페이지 참조"), true);
  // 진짜 제조사는 남는다 — gold 에서 확인된 값들
  assert.equal(isNotAMaker("(주)리예코퍼레이션 협력업체"), false);
  assert.equal(isNotAMaker("(주)한담컴퍼니"), false);
  assert.equal(isNotAMaker("(주)트리노바"), false);
  assert.equal(isNotAMaker("KLAND"), false);
  assert.equal(isNotAMaker(undefined), false);
});

test("후처리가 normalizeVisionRow 안에서 실제로 걸린다", () => {
  const spec = normalizeVisionRow({
    size: "53mm x 150mm x 143mm x 36mm",
    maker: "중국 수입제품",
    material: "구리합금(황동)",
  });
  assert.equal(spec.size, undefined, "도해 치수가 남았다");
  assert.equal(spec.maker, undefined, "국가명이 제조사로 남았다");
  assert.equal(spec.material, "구리합금(황동)", "멀쩡한 값까지 지웠다");
});
