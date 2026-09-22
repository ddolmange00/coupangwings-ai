import assert from "node:assert/strict";
import test from "node:test";
import { judge } from "../lib/legalGate.ts";
import {
  buildCuratedTree,
  categoryScopeBlock,
  CURATED_MARKETS,
  expandCategorySeed,
  indexCategoryPaths,
  mergeCustomSeeds,
  parseCategoryTree,
  resolveFocusMarkets,
  type CoupangCategoryNode,
  assignTopicSeed,
  prepareTopicIndex,
} from "../lib/sourcingSeeds.ts";

test("복합 카테고리명은 원형과 접미사 승계형을 모두 만든다", () => {
  assert.deepEqual(expandCategorySeed("햄스터/토끼/기니피그용품"), [
    "햄스터",
    "햄스터용품",
    "토끼",
    "토끼용품",
    "기니피그용품",
  ]);
});

test("사용자 시드는 카테고리 시드를 대체하지 않고 중복 없이 추가된다", () => {
  const base = [{
    seed: "생활용품",
    source: "d3" as const,
    path: "생활용품 > 생활용품",
    cat1: "생활용품",
    cat2: "생활용품",
  }];
  const merged = mergeCustomSeeds(base, [" 생활 용품 ", "차", "여름시즌상품"]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].seed, "여름시즌상품");
  assert.equal(merged[1].source, "custom");
  assert.ok(!merged.some((item) => item.seed === "차"));
});

test("data로 감싼 카테고리 응답을 허용하고 잘못된 응답은 거부한다", () => {
  const root = { displayItemCategoryCode: 0, name: "ROOT", child: [] };
  assert.equal(parseCategoryTree({ data: root }).name, "ROOT");
  assert.throws(() => parseCategoryTree({ code: "SUCCESS" }), /루트 노드/);
});

test("소주제 재배정: 이름을 품은 가장 긴 시드로, 1글자 시드는 무시한다", () => {
  const index = prepareTopicIndex(["장", "계산기", "캠핑", "키링", "나이프"]);
  assert.equal(assignTopicSeed("말랑이키링", index), "키링");
  assert.equal(assignTopicSeed("부가세계산기", index), "계산기");
  assert.equal(assignTopicSeed("헬스장", index), null); // '장' 오염 금지
  assert.equal(assignTopicSeed("글로벌 나이프", index), "나이프");
  assert.equal(assignTopicSeed("말복", index), null); // 못 찾으면 발굴 시드 폴백
});

test("🔴 일반어 조각은 단독 시드가 되지 않는다 — 전부 일반어면 이름을 붙여 한 시드로", () => {
  assert.deepEqual(expandCategorySeed("낚시가방/잡화"), ["낚시가방"], "잡화 조각도, 잡화 접미사 조합도 만들지 않는다");
  assert.deepEqual(expandCategorySeed("욕실수납/정리"), ["욕실수납"]);
  assert.deepEqual(expandCategorySeed("위생/건강"), ["위생건강"]);
  assert.deepEqual(expandCategorySeed("비닐/하우스"), ["비닐하우스"]);
  assert.deepEqual(expandCategorySeed("베딩/화장실/기타위생용품"), ["베딩화장실기타위생용품"], "기타… 조각도 일반어");
  // 접미사가 붙은 형태는 문맥이 생기므로 남긴다.
  assert.deepEqual(expandCategorySeed("건조/생식/동결건조 사료"), ["건조사료", "생식사료", "동결건조사료"]);
  assert.deepEqual(expandCategorySeed("비닐/포장용품"), ["비닐용품", "포장용품"]);
});

// ─────────────────────────────────────────────────────────────────────────
// 큐레이션 3단 트리 — 쿠팡 실경로(2026-09-17 캐시)와 같은 이름으로 만든 축소판
// ─────────────────────────────────────────────────────────────────────────

let code = 0;
const node = (name: string, child: CoupangCategoryNode[] = [], status = "ACTIVE"): CoupangCategoryNode => ({
  displayItemCategoryCode: (code += 1),
  name,
  status,
  child,
});

const TREE: CoupangCategoryNode = node("ROOT", [
  node("출산/유아동", [
    node("유아가구/인테리어", [node("유아수납/정리함")]),
    node("유아목욕/스킨케어", [node("유아목욕/욕실용품")]),
  ]),
  node("주방용품", [
    node("조리용품", [node("조리도구"), node("휴대용가스레인지/토치")]),
    node("이유/유아식기", [node("스푼/포크"), node("이유식기세트")]),
    node("주방수납/정리", [node("냉장고/냉동실정리용품")]),
    node("커피/티/와인", [node("커피용품"), node("와인용품/주류용품")]),
    node("보관/밀폐용기", [node("기타보관용기")]),
    node("단종중위", [node("단종잎")], "INACTIVE"),
  ]),
  node("생활용품", [
    node("수납/정리", [node("공간박스/선반"), node("행거")]),
    node("욕실용품", [node("욕실수납/정리"), node("샤워/세면대/수전"), node("욕조/좌욕/족욕기")]),
    node("성인용품(19)", [
      node("콘돔"), node("러브젤"), node("마사지젤/오일"), node("흡연용품(19)"), node("성인 완구/게임(19)"), node("성인 가구(19)"),
    ]),
  ]),
  node("가구/홈데코", [
    node("원예/가드닝", [
      node("화병/화분"), node("제초/살충/살균제"), node("이벤트꽃"), node("식물재배기"), node("비닐/하우스"),
    ]),
    node("인테리어용품", [node("인테리어소품", [node("액자")])]),
  ]),
  node("패션의류잡화", [
    node("유니섹스/남녀공용 패션", [
      node("공용 잡화", [node("여행파우치/소품", [node("여권케이스")])]),
    ]),
  ]),
  node("스포츠/레져", [
    node("골프", [node("골프공"), node("골프클럽"), node("골프클럽 부품"), node("골프의류")]),
    node("낚시", [node("낚시가방/잡화"), node("낚싯대")]),
  ]),
  node("반려/애완용품", [
    node("강아지/고양이 겸용", [
      node("식기/물병/정수기"), node("반려동물전용가전"), node("위생/건강"), node("패션"), node("하우스/침대/방석"),
    ]),
    node("강아지 사료/간식/영양제", [node("건식사료"), node("영양제/건강보조제"), node("분유")]),
    node("강아지용품", [node("장난감")]),
    node("고양이용품", [node("장난감/낚싯대")]),
    node("관상어용품", [node("수조/어항"), node("히터/온도계"), node("펌프/모터/여과용품")]),
    node("거북이/달팽이용품", [node("은신처/조화/장식품/바닥재"), node("온도계/히터기"), node("여과기")]),
    node("파충류용품", [node("하우스"), node("위생용품")]),
  ]),
  node("자동차용품", [
    node("매트/시트/쿠션", [node("차량용쿠션"), node("바닥매트/카매트")]),
    node("공기청정/방향/탈취", [node("향균필터/에어컨필터"), node("차량용공기청정기"), node("차량용 블로워")]),
    node("차량용디지털기기", [
      node("블랙박스/액세서리"), node("차량용거치대"), node("하이패스/액세서리"), node("후방카메라/감지기"), node("스마트기기용품"),
    ]),
    node("세차/관리용품", [node("관리용품")]),
    node("실내용품", [node("인테리어용품")]),
    node("DIY/공구용품", [node("DIY용품")]),
    node("오토바이용품", [node("오토바이전자기기")]),
  ]),
  node("문구/오피스", [
    node("문구/학용품", [node("필기구/필통"), node("과목별준비물"), node("포장/파티용품")]),
    node("사무기기", [node("세단기/파쇄기"), node("팩스")]),
  ]),
]);

const markets = (...labels: string[]) => CURATED_MARKETS.filter((market) => labels.includes(market.label));
const ALL = buildCuratedTree(TREE, CURATED_MARKETS, judge);
const excludedReason = (path: string) => ALL.excluded.find((item) => item.path === path)?.reason ?? "";
const correctionOf = (path: string) => ALL.corrections.find((item) => item.path === path);
const hasSeed = (seed: string) => ALL.seeds.some((item) => item.seed === seed);

test("🔴 부분일치 누수 회귀 — 유아수납·유아욕실·제초/살충이 시드로 새지 않는다", () => {
  const tree = buildCuratedTree(TREE, markets("수납/정리", "욕실용품", "원예"), judge);
  // 옛 경로 부분일치는 "수납/정리"로 출산/유아동 > … > 유아수납/정리함을, "욕실용품"으로 유아목욕/욕실용품을 끌어왔다.
  assert.ok(tree.seeds.every((seed) => !seed.path.startsWith("출산/유아동")), JSON.stringify(tree.seeds));
  assert.ok(!tree.seeds.some((seed) => seed.seed === "유아수납" || seed.seed === "정리함"));
  // 원예의 농약 가지는 수동 제외 사유(농약관리법)로 빠진다.
  assert.ok(!tree.seeds.some((seed) => ["제초", "살충", "살균제"].includes(seed.seed)));
  const pesticide = tree.excluded.find((item) => item.path === "가구/홈데코 > 원예/가드닝 > 제초/살충/살균제");
  assert.equal(pesticide?.market, "원예");
  assert.match(pesticide?.reason ?? "", /농약관리법/);
  // 남는 것은 앵커 아래 하위뿐이다.
  assert.ok(tree.seeds.some((seed) => seed.seed === "공간박스" && seed.cat1 === "생활용품" && seed.cat2 === "수납/정리"));
  assert.ok(tree.seeds.some((seed) => seed.seed === "화병" && seed.cat2 === "원예/가드닝"));
});

test("앵커 depth별 하위 해석 — depth1·2는 그 아래 depth3 전부, depth3 이상은 앵커 자신", () => {
  const tree = buildCuratedTree(TREE, markets("주방용품", "인테리어소품", "여행용품"), judge);

  // depth1 앵커: 중위 = depth2, 하위 = depth3. 비활성 중위와 수동 제외한 중위(이유/유아식기)는 통째로 빠진다.
  const kitchen = tree.markets.find((market) => market.label === "주방용품")!;
  assert.deepEqual(kitchen.tops.map((top) => top.name), ["주방용품"]);
  assert.deepEqual(kitchen.tops[0].mids.map((mid) => mid.name), ["조리용품", "주방수납/정리", "커피/티/와인", "보관/밀폐용기"]);
  assert.deepEqual(kitchen.tops[0].mids[0].leaves.map((leaf) => leaf.name), ["조리도구"]);
  assert.ok(!tree.seeds.some((seed) => seed.path.includes("단종")));

  // depth3 앵커: 앵커 자신이 하위, 상위·중위는 경로의 depth1·2.
  const interior = tree.markets.find((market) => market.label === "인테리어소품")!;
  assert.equal(interior.leafCount, 1);
  const interiorSeed = tree.seeds.find((seed) => seed.seed === "인테리어소품");
  assert.deepEqual(
    [interiorSeed?.cat1, interiorSeed?.cat2, interiorSeed?.path],
    ["가구/홈데코", "인테리어용품", "가구/홈데코 > 인테리어용품 > 인테리어소품"],
  );

  // depth4 앵커도 자신이 하위. 트리에 없는 앵커는 조용히 버리지 않고 제외 목록에 사유와 함께 남는다.
  const pouch = tree.seeds.find((seed) => seed.seed === "여행파우치");
  assert.deepEqual([pouch?.cat1, pouch?.cat2], ["패션의류잡화", "유니섹스/남녀공용 패션"]);
  assert.ok(!tree.seeds.some((seed) => seed.seed === "여권케이스"), "하위 아래(depth5)는 시드로 펼치지 않는다");
  const missing = tree.excluded.find((item) => item.path.endsWith("여행용가방"));
  assert.equal(missing?.market, "여행용품");
  assert.match(missing?.reason ?? "", /트리에 없는 경로/);
});

test("법무 판정은 하위 이름만 — BLOCK·GATE·CERT 는 빠지고 AGE 는 남는다, 중위 이름으로는 안 지운다", () => {
  assert.match(excludedReason("주방용품 > 조리용품 > 휴대용가스레인지/토치"), /gate-gas-fire/);
  assert.match(excludedReason("생활용품 > 욕실용품 > 샤워/세면대/수전"), /gate-water-device/);
  // 중위 "커피/티/와인"의 "와인"이 커피용품을 지우지 않는다.
  assert.ok(hasSeed("커피용품"));
  // 성인용품은 AGE(19금 설정)만 — 남는다. 러브젤은 의료기기라 수동 제외 사유로 빠진다.
  assert.ok(hasSeed("콘돔"));
  assert.match(excludedReason("생활용품 > 성인용품(19) > 러브젤"), /의료기기/);
  // 골프: 조사 근거(클럽·의류 제외 잡화 위주)의 수동 제외
  assert.ok(hasSeed("골프공"));
  for (const leaf of ["골프클럽", "골프클럽 부품", "골프의류"]) {
    assert.match(excludedReason(`스포츠/레져 > 골프 > ${leaf}`), /클럽·의류/, leaf);
  }
  assert.ok(ALL.excluded.every((item) => item.reason.trim().length > 0));
});

test("🔴 수동 제외 — 이유/유아식기 중위 전체·과목별준비물은 빠지고 일반 문구는 남는다", () => {
  for (const leaf of ["스푼/포크", "이유식기세트"]) {
    assert.match(excludedReason(`주방용품 > 이유/유아식기 > ${leaf}`), /어린이제품/, leaf);
  }
  assert.match(excludedReason("문구/오피스 > 문구/학용품 > 과목별준비물"), /어린이 학용품/);
  assert.ok(hasSeed("필기구") && hasSeed("필통"), "일반 문구(성인용)는 남긴다");
  const stationery = ALL.markets.find((market) => market.label === "문구/오피스")!;
  assert.ok(stationery.tops[0].mids.some((mid) => mid.leaves.some((leaf) => leaf.name === "포장/파티용품")));
});

test("🔴 규칙표 이름에 안 걸리는 전기·전파·화장품·담배 인접 품목은 수동 제외로 빠진다", () => {
  const expected: [string, RegExp][] = [
    ["생활용품 > 욕실용품 > 욕조/좌욕/족욕기", /전기용품/],
    ["가구/홈데코 > 원예/가드닝 > 식물재배기", /전기용품/],
    ["반려/애완용품 > 강아지/고양이 겸용 > 반려동물전용가전", /전기용품/],
    ["자동차용품 > 공기청정/방향/탈취 > 차량용공기청정기", /전기용품/],
    ["자동차용품 > 차량용디지털기기 > 블랙박스/액세서리", /전파법/],
    ["문구/오피스 > 사무기기 > 세단기/파쇄기", /전파법/],
    ["문구/오피스 > 사무기기 > 팩스", /전파법/],
    ["생활용품 > 성인용품(19) > 마사지젤/오일", /화장품/],
    ["생활용품 > 성인용품(19) > 흡연용품(19)", /담배사업법/],
  ];
  for (const [path, reason] of expected) assert.match(excludedReason(path), reason, path);
  assert.ok(hasSeed("차량용거치대"), "같은 중위의 비전기 하위는 남는다");
});

test("🔴 오탐 보정 — 사료·반려 장난감·낚시가방·차량 쿠션은 남고, 보정 목록에 사유가 남는다", () => {
  // 반려: gate-health-food·cert-kids 무시(시장 단위)
  assert.ok(hasSeed("건식사료"));
  const supplement = correctionOf("반려/애완용품 > 강아지 사료/간식/영양제 > 영양제/건강보조제");
  assert.equal(supplement?.kind, "ignoreRule");
  assert.match(supplement?.rules ?? "", /gate-health-food/);
  assert.match(correctionOf("반려/애완용품 > 강아지 사료/간식/영양제 > 분유")?.rules ?? "", /cert-kids/);
  assert.match(correctionOf("반려/애완용품 > 고양이용품 > 장난감/낚싯대")?.reason ?? "", /어린이제품/);
  // 낚시: block-tobacco("시가") 무시
  assert.ok(hasSeed("낚시가방"));
  assert.match(correctionOf("스포츠/레져 > 낚시 > 낚시가방/잡화")?.rules ?? "", /block-tobacco/);
  // 차량: gate-cosmetic("쿠션") 무시
  assert.ok(hasSeed("차량용쿠션"));
  assert.match(correctionOf("자동차용품 > 매트/시트/쿠션 > 차량용쿠션")?.rules ?? "", /gate-cosmetic/);
  // 노드 단위 keep — cert-electric 에 걸린 것도 이름 오탐이면 남긴다
  for (const path of [
    "주방용품 > 주방수납/정리 > 냉장고/냉동실정리용품",
    "주방용품 > 커피/티/와인 > 와인용품/주류용품",
    "자동차용품 > 공기청정/방향/탈취 > 향균필터/에어컨필터",
    "반려/애완용품 > 거북이/달팽이용품 > 은신처/조화/장식품/바닥재",
  ]) {
    const correction = correctionOf(path);
    assert.equal(correction?.kind, "keep", path);
    assert.ok((correction?.reason ?? "").length > 0, path);
  }
  assert.ok(ALL.corrections.every((item) => item.reason.trim().length > 0 && item.rules.trim().length > 0));
});

test("🔴 실제 전기용품은 보정하지 않는다 — cert-electric 은 반려에서도 빠지고, 시장 단위 무시는 거부된다", () => {
  assert.match(excludedReason("반려/애완용품 > 관상어용품 > 히터/온도계"), /cert-electric/);
  assert.match(excludedReason("반려/애완용품 > 관상어용품 > 펌프/모터/여과용품"), /cert-electric/);
  assert.match(excludedReason("반려/애완용품 > 거북이/달팽이용품 > 온도계/히터기"), /cert-electric/);
  assert.match(excludedReason("반려/애완용품 > 강아지/고양이 겸용 > 식기/물병/정수기"), /gate-water-device/);
  // 관상어 용품은 "관상어" 중위 이름이 아니라 하위 이름으로 판정된다 — 수조·어항은 남는다.
  assert.ok(hasSeed("수조") && hasSeed("어항"));

  const unsafe = [{ ...CURATED_MARKETS[0], ignoreRules: [{ ruleId: "cert-electric", reason: "시험" }] }];
  assert.throws(() => buildCuratedTree(TREE, unsafe, judge), /무시할 수 없습니다/);
});

test("일반어 시드 미생성 + 같은 시드는 이름이 곧 그 시드인 하위의 계보를 쓴다", () => {
  for (const generic of ["잡화", "정리", "수납", "위생", "건강", "소품", "하우스", "장난감", "비닐", "영양제"]) {
    assert.ok(!hasSeed(generic), generic);
  }
  assert.ok(hasSeed("비닐하우스") && hasSeed("위생건강"));
  // 반려 시장이 낚시보다 먼저지만, 고양이용품 > 장난감/낚싯대 가 "낚싯대" 계보를 가져가지 않는다.
  const rod = ALL.seeds.find((seed) => seed.seed === "낚싯대");
  assert.deepEqual([rod?.cat1, rod?.cat2], ["스포츠/레져", "낚시"]);
});

test("🔴 이름 전체가 일반어인 하위는 중위(그것도 일반어면 시장)의 앞말을 붙인 시드가 된다", () => {
  assert.deepEqual(expandCategorySeed("분유", ["강아지 사료/간식/영양제", "반려동물용품"]), ["강아지분유"]);
  assert.deepEqual(expandCategorySeed("장난감", ["고양이용품", "반려동물용품"]), ["고양이장난감"]);
  assert.deepEqual(expandCategorySeed("관리용품", ["세차/관리용품", "차량용품"]), ["세차관리용품"]);
  assert.deepEqual(expandCategorySeed("인테리어용품", ["실내용품", "차량용품"]), ["차량인테리어용품"], "실내는 일반어 — 시장 앞말로");
  assert.deepEqual(expandCategorySeed("DIY용품", ["DIY/공구용품", "차량용품"]), ["차량DIY용품"], "앞말이 이미 이름에 있으면 다음 문맥");
  assert.deepEqual(expandCategorySeed("기타보관용기", ["보관/밀폐용기", "주방용품"]), ["보관용기"], "기타를 떼고 남은 말이 상품이면 그대로");
  assert.deepEqual(expandCategorySeed("분유"), ["분유"], "문맥이 없으면 붙일 것이 없다");

  for (const seed of ["강아지분유", "강아지장난감", "강아지패션", "파충류하우스", "파충류위생용품", "세차관리용품", "차량인테리어용품", "차량DIY용품", "보관용기"]) {
    assert.ok(hasSeed(seed), seed);
  }
  for (const seed of ["분유", "패션", "위생용품", "관리용품", "인테리어용품", "DIY용품", "스마트기기용품", "기타보관용기"]) {
    assert.ok(!hasSeed(seed), seed);
  }
});

test("🔴 규칙표에 안 걸린 차량·반려 전기·전파 품목도 제외된다", () => {
  const expected: [string, RegExp][] = [
    ["자동차용품 > 차량용디지털기기 > 하이패스/액세서리", /전파법/],
    ["자동차용품 > 차량용디지털기기 > 후방카메라/감지기", /전파법/],
    ["자동차용품 > 오토바이용품 > 오토바이전자기기", /전파법/],
    ["자동차용품 > 공기청정/방향/탈취 > 차량용 블로워", /전기용품/],
    ["반려/애완용품 > 거북이/달팽이용품 > 여과기", /전기용품/],
  ];
  for (const [path, reason] of expected) assert.match(excludedReason(path), reason, path);
  assert.ok(hasSeed("차량용거치대"), "같은 중위의 비전기 하위는 남는다");
});

test("keep 추가 — 반려 하우스/침대/방석·성인 완구는 남고, 성인 가구는 제외를 유지한다", () => {
  const bed = correctionOf("반려/애완용품 > 강아지/고양이 겸용 > 하우스/침대/방석");
  assert.equal(bed?.kind, "keep");
  assert.match(bed?.rules ?? "", /cert-living/);
  const toy = correctionOf("생활용품 > 성인용품(19) > 성인 완구/게임(19)");
  assert.equal(toy?.kind, "keep");
  assert.match(toy?.rules ?? "", /cert-kids/);
  assert.ok(hasSeed("성인완구"));
  assert.match(excludedReason("생활용품 > 성인용품(19) > 성인 가구(19)"), /cert-living/);
});

test("🔴 보정으로 살린 하위의 규칙표 단어 조각은 문맥 없이 나가지 않는다 — 침대 → 강아지침대", () => {
  assert.ok(!hasSeed("침대"), "사람용 침대(매트리스 안전기준 대상) 키워드를 끌어오는 맨 단어 시드 금지");
  assert.ok(hasSeed("강아지침대"));
});

test("규칙표를 못 읽으면 전부 통과시키지 않고 멈춘다", () => {
  const broken = () => ({ hits: [], worst: null, reason: "규칙표 없음" });
  assert.throws(() => buildCuratedTree(TREE, markets("주방용품"), broken), /규칙표/);
});

test("집중 시장 설정은 라벨 정확 일치 — 모르는 라벨은 따로 돌려준다", () => {
  const resolved = resolveFocusMarkets(["주방용품", "골프용품", " 캠핑 "]);
  assert.deepEqual(resolved.markets.map((market) => market.label), ["주방용품", "캠핑"]);
  assert.deepEqual(resolved.unknown, ["골프용품"]);
});

test("시장 라벨은 기존 settings.json 의 16개 라벨과 같다 — 저장된 설정이 그대로 읽힌다", () => {
  assert.deepEqual(CURATED_MARKETS.map((market) => market.label), [
    "주방용품", "수납/정리", "청소용품", "욕실용품", "인테리어소품", "반려동물용품", "캠핑", "낚시",
    "골프", "차량용품", "문구/오피스", "포장용품", "여행용품", "파티/이벤트", "원예", "성인용품",
  ]);
});

// ─────────────────────────────────────────────────────────────────────────
// 실제 카테고리(쿠팡 카테고리 추천) — 코드 → 경로 색인과 큐레이션 범위 판정
// ─────────────────────────────────────────────────────────────────────────

test("쿠팡 카테고리 코드 → 전체 경로 색인 — 루트는 경로에 넣지 않는다", () => {
  const small: CoupangCategoryNode = {
    displayItemCategoryCode: 0,
    name: "ROOT",
    child: [
      {
        displayItemCategoryCode: 10,
        name: "자동차용품",
        child: [{ displayItemCategoryCode: 11, name: "매트/시트/쿠션", child: [{ displayItemCategoryCode: 12, name: "바닥매트/카매트" }] }],
      },
    ],
  };
  const index = indexCategoryPaths(small);
  assert.deepEqual(index.get("12"), ["자동차용품", "매트/시트/쿠션", "바닥매트/카매트"]);
  assert.deepEqual(index.get("10"), ["자동차용품"]);
  assert.equal(index.has("0"), false);
});

test("🔴 범위 판정 — 켜진 시장 밖은 '큐레이션 밖', 팔지 않기로 뺀 하위는 '제외 하위', 사유를 한 줄로 준다", () => {
  const kitchenCar = markets("주방용품", "차량용품");
  const tree = buildCuratedTree(TREE, kitchenCar, judge);
  const scope = (path: string, customSeed = false) => categoryScopeBlock(path, kitchenCar, tree.excluded, customSeed);

  assert.equal(scope("주방용품 > 주방수납/정리 > 냉장고/냉동실정리용품"), null);
  assert.equal(scope("자동차용품 > 매트/시트/쿠션 > 바닥매트/카매트 > 코일매트"), null, "하위보다 깊은 예측 경로도 앵커 안이면 범위 안");
  // 층간소음매트가 시드 계보로는 자동차용품이었지만 실제 카테고리는 켜진 시장 밖이다.
  assert.equal(scope("생활용품 > 생활잡화 > 매트 > 층간소음매트"), "실제 카테고리 생활용품 > 생활잡화 > 매트 > 층간소음매트 — 큐레이션 밖");
  assert.equal(scope("생활용품 > 수납/정리 > 행거"), "실제 카테고리 생활용품 > 수납/정리 > 행거 — 큐레이션 밖", "꺼진 시장도 밖이다");
  // 수동 제외(전파법)와 규칙표 제외(가스)는 모두 '팔지 않기로 뺀 하위'다.
  assert.match(
    scope("자동차용품 > 차량용디지털기기 > 후방카메라/감지기 > 후방카메라") ?? "",
    /^실제 카테고리가 제외 하위\(자동차용품 > 차량용디지털기기 > 후방카메라\/감지기 — 전파법/,
  );
  assert.match(scope("주방용품 > 조리용품 > 휴대용가스레인지/토치") ?? "", /^실제 카테고리가 제외 하위\(.*gate-gas-fire/);
  // 사용자 추가 시드는 큐레이션에 빠진 상품군을 보강하려고 넣은 것 — 밖이어도 막지 않지만, 제외 하위는 막는다.
  assert.equal(scope("가전디지털 > 조명 > 캠핑랜턴", true), null);
  assert.match(scope("자동차용품 > 차량용디지털기기 > 후방카메라/감지기", true) ?? "", /제외 하위/);
});

test("시장이 겹치면 한 시장이라도 받아 주면 범위 안 — 트리가 시드를 만드는 규칙과 같다", () => {
  const office = markets("문구/오피스", "파티/이벤트");
  const tree = buildCuratedTree(TREE, office, judge);
  assert.equal(categoryScopeBlock("문구/오피스 > 문구/학용품 > 포장/파티용품 > 풍선", office, tree.excluded, false), null);
  assert.match(categoryScopeBlock("문구/오피스 > 사무기기 > 세단기/파쇄기", office, tree.excluded, false) ?? "", /제외 하위/);
});

test("구조 사유로 뺀 하위(이름이 짧아 시드를 못 만든 '랩')는 팔지 말라는 뜻이 아니다 — 범위 판정이 막지 않는다", () => {
  const small = node("ROOT", [node("주방용품", [node("주방일회용품", [node("랩"), node("위생장갑")]), node("조리용품", [node("휴대용가스레인지/토치")])])]);
  const kitchen = markets("주방용품");
  const tree = buildCuratedTree(small, kitchen, judge);
  assert.equal(tree.excluded.find((item) => item.path === "주방용품 > 주방일회용품 > 랩")?.kind, "structural");
  assert.equal(tree.excluded.find((item) => item.path === "주방용품 > 조리용품 > 휴대용가스레인지/토치")?.kind, "policy");
  assert.equal(categoryScopeBlock("주방용품 > 주방일회용품 > 랩", kitchen, tree.excluded, false), null);
  assert.ok(ALL.excluded.every((item) => item.kind === "policy" || item.kind === "structural"));
});
