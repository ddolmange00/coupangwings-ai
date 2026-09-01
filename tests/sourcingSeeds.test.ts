import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCategorySeedUniverse,
  buildMissingFocusSeedSupplements,
  expandCategorySeed,
  filterSeedsByFocus,
  mergeCustomSeeds,
  parseCategoryTree,
  seedMatchesFocus,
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

test("중분류와 소분류 전 범위를 카테고리 계보와 함께 만든다", () => {
  const tree: CoupangCategoryNode = {
    displayItemCategoryCode: 0,
    name: "ROOT",
    status: "ACTIVE",
    child: [
      {
        displayItemCategoryCode: 1,
        name: "생활용품",
        status: "ACTIVE",
        child: [
          {
            displayItemCategoryCode: 2,
            name: "방향/탈취/제습용품",
            status: "ACTIVE",
            child: [
              { displayItemCategoryCode: 3, name: "제습제", status: "ACTIVE", child: [] },
              { displayItemCategoryCode: 4, name: "종료상품", status: "INACTIVE", child: [] },
            ],
          },
        ],
      },
    ],
  };

  const seeds = buildCategorySeedUniverse(tree);
  assert.ok(seeds.some((item) => item.seed === "방향" && item.source === "d2"));
  assert.ok(seeds.some((item) => item.seed === "제습제" && item.source === "d3"));
  assert.ok(seeds.every((item) => item.seed.length >= 2));
  assert.ok(seeds.every((item) => item.cat1 === "생활용품"));
  assert.ok(seeds.every((item) => item.cat2 === "방향/탈취/제습용품"));
  assert.ok(!seeds.some((item) => item.seed === "종료상품"));
});

test("자동 수집 유니버스는 문맥 없는 한 글자 카테고리 시드를 만들지 않는다", () => {
  const tree: CoupangCategoryNode = {
    displayItemCategoryCode: 0,
    name: "ROOT",
    child: [{
      displayItemCategoryCode: 1,
      name: "식품",
      child: [{
        displayItemCategoryCode: 2,
        name: "커피/차",
        child: [{ displayItemCategoryCode: 3, name: "차", child: [] }],
      }],
    }],
  };

  const seeds = buildCategorySeedUniverse(tree);
  assert.ok(seeds.some((item) => item.seed === "커피"));
  assert.ok(!seeds.some((item) => item.seed === "차"));
});

test("사용자 시드는 전체 유니버스를 대체하지 않고 중복 없이 추가된다", () => {
  const base = [{
    seed: "생활용품",
    source: "d2" as const,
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

test("집중 수집 필터: 선택 카테고리에 걸리는 시드만 남기고, 사용자 시드는 항상 남긴다", () => {
  const seeds = [
    { seed: "주방수납", source: "d2" as const, path: "주방용품 > 주방수납/정리", cat1: "주방용품", cat2: "주방수납/정리" },
    { seed: "낚시릴", source: "d3" as const, path: "스포츠/레저 > 낚시 > 릴", cat1: "스포츠/레저", cat2: "낚시" },
    { seed: "커스텀시드", source: "custom" as const, path: "사용자 추가", cat1: null, cat2: null },
  ];
  // 빈 선택 = 전체 수집(기존 동작)
  assert.equal(filterSeedsByFocus(seeds, []).length, 3);
  // "주방수납" 선택 → 경로 부분일치로 주방만 + custom 은 항상
  const focused = filterSeedsByFocus(seeds, ["주방수납"]);
  assert.deepEqual(focused.map((s) => s.seed).sort(), ["주방수납", "커스텀시드"]);
  // 공백·표기 차이("주방 수납")도 정규화로 걸린다
  assert.equal(filterSeedsByFocus(seeds, ["주방 수납"]).length, 2);
});

test("집중 수집 필터: 1글자 역방향 오염은 막고 검증된 쿠팡 별칭은 연결한다", () => {
  const seeds = [
    { seed: "차", source: "d2" as const, path: "식품 > 커피/차", cat1: "식품", cat2: "커피/차" },
    { seed: "실", source: "d3" as const, path: "가구/홈데코 > 수선도구 > 실", cat1: "가구/홈데코", cat2: "수선도구" },
    { seed: "티", source: "d3" as const, path: "식품 > 커피/차 > 티", cat1: "식품", cat2: "커피/차" },
    { seed: "차량용수납용품", source: "d2" as const, path: "자동차용품 > 실내용품 > 차량용수납용품", cat1: "자동차용품", cat2: "실내용품" },
    { seed: "하우스", source: "d3" as const, path: "반려/애완용품 > 강아지/고양이 겸용 > 하우스", cat1: "반려/애완용품", cat2: "강아지/고양이 겸용" },
    { seed: "여권케이스", source: "d3" as const, path: "패션의류잡화 > 공용 잡화 > 여행파우치/소품", cat1: "패션의류잡화", cat2: "공용 잡화" },
    { seed: "파티용품", source: "d3" as const, path: "문구/오피스 > 포장/파티용품 > 파티용품", cat1: "문구/오피스", cat2: "포장/파티용품" },
  ];

  assert.deepEqual(filterSeedsByFocus(seeds, ["차량용품"]).map((item) => item.seed), ["차량용수납용품"]);
  assert.deepEqual(filterSeedsByFocus(seeds, ["욕실용품"]), []);
  assert.deepEqual(filterSeedsByFocus(seeds, ["파티/이벤트"]).map((item) => item.seed), ["파티용품"]);
  assert.equal(seedMatchesFocus(seeds[4], "반려동물용품"), true);
  assert.equal(seedMatchesFocus(seeds[5], "여행용품"), true);
});

test("기본 depth에 없는 여행용품만 깊은 쿠팡 가지에서 보강한다", () => {
  const tree: CoupangCategoryNode = {
    displayItemCategoryCode: 0,
    name: "ROOT",
    child: [{
      displayItemCategoryCode: 1,
      name: "패션의류잡화",
      child: [{
        displayItemCategoryCode: 2,
        name: "유니섹스/남녀공용 패션",
        child: [{
          displayItemCategoryCode: 3,
          name: "공용 잡화",
          child: [{
            displayItemCategoryCode: 4,
            name: "여행파우치/소품",
            child: [{ displayItemCategoryCode: 5, name: "여권케이스", child: [] }],
          }],
        }],
      }],
    }],
  };
  const base = buildCategorySeedUniverse(tree);
  assert.equal(base.some((seed) => seedMatchesFocus(seed, "여행용품")), false);
  const extra = buildMissingFocusSeedSupplements(tree, ["여행용품"], base);
  assert.ok(extra.some((seed) => seed.seed === "여행파우치" && seed.cat2 === "여행파우치/소품"));
  assert.ok(extra.some((seed) => seed.seed === "여권케이스"));
  assert.equal(buildMissingFocusSeedSupplements(tree, ["문구/오피스"], base).length, 0);
});

test("소주제 재배정: 이름을 품은 가장 긴 시드로, 1글자 시드는 무시한다", () => {
  const index = prepareTopicIndex(["장", "계산기", "캠핑", "키링", "나이프"]);
  assert.equal(assignTopicSeed("말랑이키링", index), "키링");
  assert.equal(assignTopicSeed("부가세계산기", index), "계산기");
  assert.equal(assignTopicSeed("헬스장", index), null); // '장' 오염 금지
  assert.equal(assignTopicSeed("글로벌 나이프", index), "나이프");
  assert.equal(assignTopicSeed("말복", index), null); // 못 찾으면 발굴 시드 폴백
});
