import type { GateLevel, GateVerdict } from "./legalGateView.ts";

export interface CoupangCategoryNode {
  displayItemCategoryCode: number;
  name: string;
  status?: string;
  child?: CoupangCategoryNode[];
}

export interface SourcingSeed {
  seed: string;
  /** d3 = 큐레이션 3단 트리의 하위(쿠팡 depth3, 여행용품처럼 앵커가 더 깊으면 그 앵커) · custom = 사용자 추가 */
  source: "d3" | "custom";
  path: string;
  cat1: string | null;
  cat2: string | null;
}

const SEARCH_SUFFIX = /(용품|의류|잡화|신발|가구|기기|식품|사료|도구|부품|제품|세트)$/;

export function normalizeSeed(value: string): string {
  return value.replace(/\s+/g, "").trim();
}

/**
 * 쿠팡 분류명을 "/"로 쪼갠 조각 중 **단독으로는 상품을 특정하지 못하는 말** — 단독 시드로 쓰지 않는다.
 *   묶음어(잡화·소품·부품·액세서리·소모품) · 속성어(밀폐·보온·건조·냉장) · 행위어(정리·수납·보관·튜닝·정비) ·
 *   다른 시장·어린이제품과 겹치는 말(캐리어·장난감·분유·유모차·영양제·간식·게임).
 * 근거(실측 2026-09-22, 2026-09-17 카테고리 캐시로 푼 큐레이션 트리): 이런 조각이 그대로 시드가 되어
 *   반려 "패션"·원예 "나무"·문구 "카드"·자동차 "공구/장비/캠핑" 처럼 검색광고 연관어를 시장 밖으로 끌어왔다.
 * 조각에서만 뺀다 — 접미사를 붙인 형태(건조사료·포장용품)는 문맥이 생기므로 남긴다.
 * "기타…"로 시작하는 조각(쿠팡의 나머지 묶음 이름)도 같은 취급이다.
 * 이름 **전체**가 일반어인 하위(위생용품·관리용품·청소도구·세트상품·인테리어용품·DIY용품·스마트기기용품·
 *   하우스용품, 실내·실외 같은 위치어 포함)는 단독 시드로 두지 않고 문맥(중위·시장의 앞말)을 붙인다.
 */
const GENERIC_SEED_WORDS = new Set([
  "패션", "잡화", "정리", "수납", "보관", "위생", "건강", "소품", "부품", "공구", "장비", "포장", "비닐", "나무",
  "부자재", "케이스", "연료", "세트", "캐릭터", "밀폐", "보온", "홀더", "캐리어", "서버", "압축", "커버", "스틱",
  "클리너", "하우스", "미용", "목욕", "건조", "생식", "냉장", "간식", "영양제", "건강보조제", "장난감", "분유",
  "유모차", "화장실", "급식", "베딩", "장식품", "바닥재", "캠핑", "비상", "액세서리", "감지기", "첨가제", "오일",
  "튜닝", "정비", "카드", "보드", "점포", "소모품", "지류", "축하", "조각", "게임",
  "위생용품", "관리용품", "청소도구", "세트상품", "인테리어용품", "DIY용품", "스마트기기용품", "하우스용품", "실내", "실외",
]);

const isGenericPart = (seed: string) => GENERIC_SEED_WORDS.has(seed) || seed.startsWith("기타");

/**
 * 이름 전체가 일반어인 하위에 문맥을 붙인다 — lead 결정 2026-09-22: 중위의 앞말, 그것도 일반어면 시장 라벨의 앞말.
 *   강아지 사료/간식/영양제 > 분유 → 강아지분유 · 고양이용품 > 장난감 → 고양이장난감 · 실내용품 > 인테리어용품 → 차량인테리어용품.
 * "기타"는 떼고 본다 — 떼고 남은 말이 일반어가 아니면 그 말이 곧 시드다(기타일회용품 → 일회용품).
 * 앞말이 이미 이름에 들어 있으면(DIY/공구용품 > DIY용품) 다음 문맥으로 넘어간다.
 */
/** 문맥(중위 → 시장 라벨 순)의 앞말을 붙인다. 쓸 만한 앞말이 없으면 그대로 둔다. */
const prefixContext = (core: string, context: string[]): string => {
  for (const label of context) {
    const head = normalizeSeed(label.split("/")[0].trim().split(/\s+/)[0] ?? "").replace(SEARCH_SUFFIX, "");
    if (head.length >= 2 && !isGenericPart(head) && !core.includes(head)) return `${head}${core}`;
  }
  return core;
};

const withContext = (seed: string, context: string[]): string => {
  const core = seed.replace(/^기타/, "");
  if (core.length >= 2 && !isGenericPart(core)) return core;
  return prefixContext(core, context);
};

/**
 * 쿠팡의 분류 라벨을 네이버 키워드 도구가 확장할 수 있는 검색어로 바꾼다.
 * 일반어 조각(GENERIC_SEED_WORDS)은 빼고, 조각이 전부 일반어면 원래 이름을 붙여 한 시드로 쓴다(비닐/하우스 → 비닐하우스).
 * 이름 전체가 일반어 한 단어면 context(중위, 시장 라벨 순)의 앞말을 붙인다(분유 → 강아지분유).
 */
export function expandCategorySeed(name: string, context: string[] = []): string[] {
  const base = name.replace(/\([^)]*\)/g, "").trim();
  const parts = base.split("/").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) {
    const seed = normalizeSeed(base);
    if (!seed) return [];
    return [isGenericPart(seed) ? withContext(seed, context) : seed];
  }
  if (parts.every((part) => isGenericPart(normalizeSeed(part)))) return [normalizeSeed(parts.join(""))];

  // 마지막 조각이 일반어면 그 접미사도 쓰지 않는다(낚시가방/잡화 → "낚시가방잡화" 같은 조합 방지).
  const last = parts.at(-1) ?? "";
  const suffix = isGenericPart(normalizeSeed(last)) ? "" : (SEARCH_SUFFIX.exec(last)?.[1] ?? "");
  const result: string[] = [];
  for (const part of parts) {
    const candidates = [part, suffix && !part.endsWith(suffix) ? `${part}${suffix}` : ""];
    for (const candidate of candidates) {
      const seed = normalizeSeed(candidate);
      if (seed && !isGenericPart(seed) && !result.includes(seed)) result.push(seed);
    }
  }
  return result;
}

function isCategoryNode(value: unknown): value is CoupangCategoryNode {
  if (!value || typeof value !== "object") return false;
  const node = value as Partial<CoupangCategoryNode>;
  return typeof node.name === "string" && Number.isFinite(Number(node.displayItemCategoryCode));
}

/** API가 루트를 직접 주거나 data로 감싸는 두 응답 형상을 모두 검증한다. */
export function parseCategoryTree(value: unknown): CoupangCategoryNode {
  if (isCategoryNode(value)) return value;
  if (value && typeof value === "object" && "data" in value) {
    return parseCategoryTree((value as { data: unknown }).data);
  }
  throw new Error("쿠팡 카테고리 응답에 유효한 루트 노드가 없습니다");
}

/**
 * 전시카테고리 코드 → 전체 경로(루트 제외, depth1 부터). 쿠팡 카테고리 추천 API 는 코드만 주므로
 * 이 색인으로 "상위 > 중위 > 하위 > …" 를 만든다. 코드는 트리 안에서 유일하다(실측 2026-09-23 캐시 19,473노드 중복 0).
 */
export function indexCategoryPaths(root: CoupangCategoryNode): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const walk = (node: CoupangCategoryNode, trail: string[]) => {
    for (const child of node.child ?? []) {
      const path = [...trail, child.name];
      index.set(String(child.displayItemCategoryCode), path);
      walk(child, path);
    }
  };
  walk(root, []);
  return index;
}

// ─────────────────────────────────────────────────────────────────────────
// 큐레이션 시장 — 미리 짜둔 상위 > 중위 > 하위 3단 트리
// ─────────────────────────────────────────────────────────────────────────

export interface CuratedExclusion {
  /** 쿠팡 경로(" > " 구분) — 앞부분 일치. 하위 전체 경로면 그 하위만, 중위 경로면 그 아래 하위 전부 */
  path: string;
  reason: string;
}

export interface CuratedRuleIgnore {
  /** legal_gates.json 규칙 id — 이 시장의 하위 이름에서 걸리면 부분일치 오탐으로 보고 무시한다 */
  ruleId: string;
  reason: string;
}

export interface CuratedMarket {
  /** 화면·settings.sourcingFocus 에 저장되는 이름 — 정확 일치로만 켠다 */
  label: string;
  /**
   * 쿠팡 전체 경로(" > " 구분, 2026-09-17 카테고리 캐시에서 존재 확인).
   * depth1·2 앵커 = 그 아래 depth3 전부가 하위 · depth3 이상 앵커 = 앵커 자신이 하위.
   */
  anchors: string[];
  /** 규칙표(legal_gates.json)가 못 잡는 조사 근거의 수동 제외 — 경로 앞부분 일치 */
  exclude: CuratedExclusion[];
  /** 시장 단위 규칙 무시(보정). cert-electric 은 넣을 수 없다(NEVER_IGNORED_RULES) */
  ignoreRules: CuratedRuleIgnore[];
  /** 노드 단위 보정 — 규칙표에 걸려도 남긴다. 경로 앞부분 일치 */
  keep: CuratedExclusion[];
  /** 인허가 조사 근거 한 줄 */
  note: string;
}

const GOLF_EXCLUDE_REASON =
  "조사 근거(2026-08-18 인허가 전수 조사): 골프는 클럽·의류 제외 잡화 위주 — 의류는 섬유 안전기준준수 대상";
const ELECTRIC_KC = "전안법 전기용품 KC — 미인증 판매는 3년/3천만원(규칙표 이름에 안 걸리는 전기 품목)";
const RADIO_KC = "전파법 적합성평가 + 전안법 전기용품 KC — 미인증 판매 3년/3천만원(규칙표 이름에 안 걸리는 전기·전파 품목)";

/**
 * 수집 시장 16개 — 2026-08-18 인허가 전수 조사 기반 "진짜 바로 팔 수 있는" 시장만(대표님 지시).
 *
 * 대표님 2026-09-21: "카테고리 전체 다 하는게 아니라 몇개 카테고리에서 미리 구조를 맞춰두고
 * 상위,중위,하위 까지는 미리 세팅을 해두고 그 밑에서 키워드 수집을 돌리면돼".
 *
 * 🔴 경로 **부분일치**(옛 filterSeedsByFocus)로 되돌리지 않는다. "수납/정리"가 `출산/유아동 >
 *    유아가구/인테리어 > 유아수납/정리함`을, "원예"가 `원예/가드닝 > 제초/살충/살균제`(농약)를
 *    끌어왔다(실측 2026-09-21: 활성 시드 612개 중 출산/유아동 5 · 완구/취미 1). 앵커는 쿠팡 실경로로 못 박는다.
 *
 * 제외한 시장과 이유: 가전디지털·조명(전기 KC — 판매·중개도 형사처벌), 완구/출산유아(어린이제품
 * '기타 포괄' 조항으로 사실상 전부 KC), 뷰티(국내 재판매는 가능하나 가품·표시광고 리스크),
 * 패션잡화·침구·가구(섬유·가죽·매트리스 = 안전기준준수 대상), 스포츠 보호구·헬스기구·
 * 자전거(안전확인 대상), 세탁용품(세제류 = 생활화학제품 신고 대상).
 * 남긴 시장 안의 인증 품목은 buildCuratedTree 가 하위 이름을 규칙표(BLOCK·GATE·CERT)에 대조해 다시 거르고,
 * 규칙표가 이름으로 못 잡는 품목은 exclude, 이름 부분일치 오탐은 ignoreRules·keep 으로 사유와 함께 보정한다.
 */
export const CURATED_MARKETS: CuratedMarket[] = [
  {
    label: "주방용품",
    anchors: ["주방용품"],
    exclude: [
      { path: "주방용품 > 이유/유아식기", reason: "어린이제품 안전특별법 — 유아 전용 식기는 어린이제품 KC 대상(중위 전체)" },
    ],
    ignoreRules: [],
    keep: [
      {
        path: "주방용품 > 주방수납/정리 > 냉장고/냉동실정리용품",
        reason: "\"냉장고\" 부분일치 오탐 — 냉장고 안 정리용품이지 전기용품이 아니다",
      },
      {
        path: "주방용품 > 커피/티/와인 > 와인용품/주류용품",
        reason: "\"와인·주류\" 부분일치 오탐 — 오프너·잔·보관 도구이지 주류가 아니다",
      },
    ],
    note: "압력솥만 KC — 규칙표가 거른다",
  },
  { label: "수납/정리", anchors: ["생활용품 > 수납/정리"], exclude: [], ignoreRules: [], keep: [], note: "대형 서랍장만 대상 — 규칙표가 거른다" },
  { label: "청소용품", anchors: ["생활용품 > 청소용품"], exclude: [], ignoreRules: [], keep: [], note: "도구류. 세제는 규칙표가 거른다" },
  {
    label: "욕실용품",
    anchors: ["생활용품 > 욕실용품"],
    exclude: [{ path: "생활용품 > 욕실용품 > 욕조/좌욕/족욕기", reason: `${ELECTRIC_KC} — 족욕기` }],
    ignoreRules: [],
    keep: [],
    note: "수건·발매트 등 도구류",
  },
  {
    label: "인테리어소품",
    anchors: ["가구/홈데코 > 인테리어용품 > 인테리어소품"],
    exclude: [],
    ignoreRules: [],
    keep: [],
    note: "가구 본체는 제외 — 소품만",
  },
  {
    label: "반려동물용품",
    anchors: ["반려/애완용품"],
    exclude: [
      { path: "반려/애완용품 > 강아지/고양이 겸용 > 반려동물전용가전", reason: ELECTRIC_KC },
      { path: "반려/애완용품 > 거북이/달팽이용품 > 여과기", reason: `${ELECTRIC_KC} — 수조 여과 펌프` },
    ],
    ignoreRules: [
      {
        ruleId: "gate-health-food",
        reason: "반려동물 영양제·간식은 사료관리법 대상이지 건강기능식품이 아니다 — 조사 확정: 사료 판매업 등록 불요",
      },
      { ruleId: "cert-kids", reason: "반려동물용 장난감·유모차·분유는 어린이제품(만 13세 이하 사용)이 아니다" },
    ],
    keep: [
      {
        path: "반려/애완용품 > 강아지/고양이 겸용 > 하우스/침대/방석",
        reason: "\"침대\" 규칙은 사람용 매트리스 안전기준 — 반려동물 방석·하우스는 대상이 아니다",
      },
      {
        path: "반려/애완용품 > 거북이/달팽이용품 > 은신처/조화/장식품/바닥재",
        reason: "카테고리 \"식품\" 부분일치 오탐(장식품) — 사육장 장식이지 식품이 아니다",
      },
    ],
    note: "사료 포함 판매업 등록 불요(사료관리법 원문 확인)",
  },
  { label: "캠핑", anchors: ["스포츠/레져 > 캠핑"], exclude: [], ignoreRules: [], keep: [], note: "텐트·가스는 규칙표가 거른다 — 침낭·의자·소품" },
  {
    label: "낚시",
    anchors: ["스포츠/레져 > 낚시"],
    exclude: [],
    ignoreRules: [{ ruleId: "block-tobacco", reason: "\"시가\" 부분일치 오탐 — 낚시가방(낚-시-가-방)이지 담배가 아니다" }],
    keep: [],
    note: "추가 인허가 없음",
  },
  {
    label: "골프",
    anchors: ["스포츠/레져 > 골프"],
    exclude: [
      { path: "스포츠/레져 > 골프 > 골프클럽", reason: GOLF_EXCLUDE_REASON },
      { path: "스포츠/레져 > 골프 > 골프클럽 부품", reason: GOLF_EXCLUDE_REASON },
      { path: "스포츠/레져 > 골프 > 골프의류", reason: GOLF_EXCLUDE_REASON },
    ],
    ignoreRules: [],
    keep: [],
    note: "클럽·의류 제외 잡화 위주",
  },
  {
    label: "차량용품",
    anchors: ["자동차용품"],
    exclude: [
      { path: "자동차용품 > 비상/안전/차량가전 > 차량가전용품", reason: ELECTRIC_KC },
      { path: "자동차용품 > 공기청정/방향/탈취 > 차량용공기청정기", reason: ELECTRIC_KC },
      { path: "자동차용품 > 차량용디지털기기 > 블랙박스/액세서리", reason: RADIO_KC },
      { path: "자동차용품 > 차량용디지털기기 > 내비게이션/액세서리", reason: RADIO_KC },
      { path: "자동차용품 > 차량용디지털기기 > 하이패스/액세서리", reason: `${RADIO_KC} — 하이패스 단말기(무선 통신)` },
      { path: "자동차용품 > 차량용디지털기기 > 후방카메라/감지기", reason: `${RADIO_KC} — 카메라·센서` },
      { path: "자동차용품 > 차량용디지털기기 > 경보기/스마트키", reason: `${RADIO_KC} — 무선 리모컨·스마트키` },
      { path: "자동차용품 > 차량용디지털기기 > 차량용음향기기", reason: `${RADIO_KC} — 블루투스·FM 송신기` },
      { path: "자동차용품 > 차량용디지털기기 > 차량용스마트기기", reason: RADIO_KC },
      { path: "자동차용품 > 차량용디지털기기 > 카플레이/안드로이드오토", reason: `${RADIO_KC} — 무선 동글` },
      { path: "자동차용품 > 오토바이용품 > 오토바이전자기기", reason: RADIO_KC },
      { path: "자동차용품 > 공기청정/방향/탈취 > 차량용 블로워", reason: `${ELECTRIC_KC} — 전동 송풍기` },
    ],
    ignoreRules: [{ ruleId: "gate-cosmetic", reason: "\"쿠션\" 부분일치 오탐 — 차량용 방석·쿠션이지 화장품(쿠션 팩트)이 아니다" }],
    keep: [
      {
        path: "자동차용품 > 공기청정/방향/탈취 > 향균필터/에어컨필터",
        reason: "\"에어컨\" 부분일치 오탐 — 교체용 필터이지 전기용품이 아니다",
      },
    ],
    note: "인테리어 액세서리. 안전부품은 규칙표가 거른다",
  },
  {
    label: "문구/오피스",
    anchors: ["문구/오피스"],
    exclude: [
      { path: "문구/오피스 > 사무기기", reason: `${RADIO_KC} — 세단기·코팅기·제본기 등 전동, 팩스·카드단말기 전파(중위 전체)` },
      {
        path: "문구/오피스 > 문구/학용품 > 과목별준비물",
        reason: "어린이제품 안전특별법 — 어린이 학용품(공급자적합성확인). 일반 문구는 성인용이라 남긴다",
      },
    ],
    ignoreRules: [],
    keep: [],
    note: "성인용 일반 문구. 어린이 학용품만 제외",
  },
  { label: "포장용품", anchors: ["생활용품 > 생활잡화 > 비닐/포장용품"], exclude: [], ignoreRules: [], keep: [], note: "사업자 반복 구매" },
  {
    label: "여행용품",
    anchors: [
      "패션의류잡화 > 유니섹스/남녀공용 패션 > 공용 잡화 > 여행파우치/소품",
      "패션의류잡화 > 유니섹스/남녀공용 패션 > 공용 잡화 > 여행용가방",
    ],
    exclude: [],
    ignoreRules: [],
    keep: [],
    note: "쿠팡에서 depth4 에 처음 나타난다 — 앵커 자신이 하위",
  },
  {
    label: "파티/이벤트",
    anchors: ["문구/오피스 > 문구/학용품 > 포장/파티용품", "가구/홈데코 > 원예/가드닝 > 이벤트꽃"],
    exclude: [],
    ignoreRules: [],
    keep: [],
    note: "포장·파티용품과 이벤트꽃",
  },
  {
    label: "원예",
    anchors: ["가구/홈데코 > 원예/가드닝"],
    exclude: [
      {
        path: "가구/홈데코 > 원예/가드닝 > 제초/살충/살균제",
        reason: "농약관리법 §21③ 농약 통신판매 금지 · 살균·살충제는 생활화학제품(화학제품안전법) 신고 대상",
      },
      { path: "가구/홈데코 > 원예/가드닝 > 식물재배기", reason: `${ELECTRIC_KC} — LED·펌프` },
      { path: "가구/홈데코 > 원예/가드닝 > 잔디깎기/예초기", reason: `${ELECTRIC_KC} — 전동 잔디깎기·예초기` },
    ],
    ignoreRules: [],
    keep: [],
    note: "농약·전기 가지 제외",
  },
  {
    label: "성인용품",
    anchors: ["생활용품 > 성인용품(19)"],
    exclude: [
      {
        path: "생활용품 > 성인용품(19) > 러브젤",
        reason: "러브젤(개인용 윤활제)은 의료기기 3등급 — 의료기기 판매업 신고 전 취급 불가(legal_gates.json age-adult 조사 원문)",
      },
      {
        path: "생활용품 > 성인용품(19) > 마사지젤/오일",
        reason: "화장품 — 조사 근거: 뷰티는 가품·표시광고 리스크로 제외한 시장",
      },
      {
        path: "생활용품 > 성인용품(19) > 흡연용품(19)",
        reason: "담배사업법 인접 — 전자담배 기기·액상은 통신판매 금지(§12③), 흡연용품과 경계가 겹친다",
      },
    ],
    ignoreRules: [],
    keep: [
      {
        path: "생활용품 > 성인용품(19) > 성인 완구/게임(19)",
        reason: "\"완구\" 규칙은 어린이제품 — 성인용품은 19금 설정만 필요(조사 확정)",
      },
    ],
    note: "19금 설정만 — 추가 자격 불요(쿠팡 정책 원문 확인). 러브젤(의료기기)·마사지젤(화장품)·흡연용품 제외",
  },
];

/** settings.sourcingFocus 기본값 — 켜진 시장 라벨 전부 */
export const CURATED_MARKET_LABELS: string[] = CURATED_MARKETS.map((market) => market.label);

/** 저장된 라벨을 시장으로 바꾼다 — 정확 일치(앞뒤 공백만 무시). 모르는 라벨은 버리지 않고 따로 돌려준다. */
export function resolveFocusMarkets(focus: string[]): { markets: CuratedMarket[]; unknown: string[] } {
  const wanted = new Set(focus.map((label) => label.trim()).filter(Boolean));
  return {
    markets: CURATED_MARKETS.filter((market) => wanted.has(market.label)),
    unknown: [...wanted].filter((label) => !CURATED_MARKET_LABELS.includes(label)),
  };
}

export type CuratedJudge = (input: { keyword: string; categoryPath: string[] }) => GateVerdict;

export interface CuratedLeaf {
  name: string;
  /** 쿠팡 전체 경로 */
  path: string;
  seeds: string[];
}

export interface CuratedMid {
  name: string;
  leaves: CuratedLeaf[];
}

export interface CuratedTop {
  name: string;
  mids: CuratedMid[];
}

export interface CuratedMarketTree {
  label: string;
  note: string;
  tops: CuratedTop[];
  midCount: number;
  leafCount: number;
  /** 이 시장 하위에서 나온 고유 시드 수(다른 시장과 겹칠 수 있다) */
  seedCount: number;
}

export interface CuratedTreeExclusion {
  market: string;
  path: string;
  reason: string;
  /**
   * policy = 팔지 않기로 한 하위(수동 제외 exclude · 규칙표 BLOCK/GATE/CERT) ·
   * structural = 트리·시드 사정(앵커 끊김·하위 없음·시드 못 만듦 — 랩·꽃)이라 팔아도 되는 하위.
   * 예측 카테고리 범위 판정(categoryScopeBlock)은 policy 만 막는다.
   */
  kind: "policy" | "structural";
}

export interface CuratedTreeCorrection {
  market: string;
  path: string;
  /** ignoreRule = 시장 단위 규칙 무시 · keep = 노드 단위 보정 */
  kind: "ignoreRule" | "keep";
  /** 무시한 규칙표 판정(규칙 id·라벨·걸린 말) */
  rules: string;
  reason: string;
}

export interface CuratedTree {
  markets: CuratedMarketTree[];
  /** 수집 시드 — 전 시장 합집합. 같은 시드는 이름이 곧 그 시드인 하위, 없으면 먼저 나온 하위의 계보를 쓴다 */
  seeds: SourcingSeed[];
  /** 하위 단위로 뺀 것과 해석 못 한 앵커 — 전부 사유가 있다 */
  excluded: CuratedTreeExclusion[];
  /** 규칙표에 걸렸지만 보정(ignoreRules·keep)으로 남긴 하위 — 전부 사유가 있다 */
  corrections: CuratedTreeCorrection[];
}

/** 규칙표 수준 중 하위를 수집에서 빼는 것. AGE(19금 설정)·IP(상표 확인)는 남긴다. */
const EXCLUDING_LEVELS: GateLevel[] = ["BLOCK", "GATE", "CERT"];

/** 시장 단위로는 무시할 수 없는 규칙 — 실제 전기용품을 통째로 가린다(노드 단위 keep 만 허용). */
const NEVER_IGNORED_RULES = ["cert-electric"];

const isActive = (node: CoupangCategoryNode) => !node.status || node.status === "ACTIVE";

/** 경로 앞부분 일치 — 하위 경로 자체이거나 그 조상(중위 등) 경로 */
const underPath = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix} > `);

const describeHits = (hits: GateVerdict["hits"]) =>
  hits.map((h) => `${h.id} ${h.label} (${h.level} · ${h.matchedOn})`).join(" · ");

/**
 * 키워드 한 개의 법무 차단 — 카테고리를 걸러도 그 아래서 수집된 **키워드 자체**는 인증 품목일 수 있다
 * (실측 2026-09-22: 핸드폰거치대 계보에서 "맥세이프보조배터리", 여행소품 계보에서 "EMS마사지기").
 * 트리와 같은 수준(BLOCK·GATE·CERT)으로 막되, 발굴 시드가 속한 시장의 ignoreRules 는 똑같이 적용한다
 * (반려 "강아지분유"의 cert-kids "분유"는 오탐). 막을 규칙이 없으면 null.
 */
export function keywordLegalBlock(
  keyword: string,
  seedPath: string | null,
  judgeFn: CuratedJudge,
  markets: CuratedMarket[] = CURATED_MARKETS,
): GateVerdict["hits"][number] | null {
  const verdict = judgeFn({ keyword, categoryPath: [] });
  if (verdict.reason) {
    throw new Error(`합법성 규칙표를 읽지 못해 키워드를 거를 수 없습니다 — ${verdict.reason}`);
  }
  const market = seedPath
    ? markets.find((entry) => entry.anchors.some((anchor) => underPath(seedPath, anchor)))
    : undefined;
  // 트리와 같은 방어 — 실제 전기용품 규칙은 시장 단위로 무시할 수 없다.
  const ignored = new Set(
    (market?.ignoreRules ?? []).map((rule) => rule.ruleId).filter((id) => !NEVER_IGNORED_RULES.includes(id)),
  );
  return verdict.hits.find((h) => EXCLUDING_LEVELS.includes(h.level) && !ignored.has(h.id)) ?? null;
}

/**
 * 큐레이션 시장 → 상위(쿠팡 depth1) > 중위(depth2) > 하위(depth3) 트리와 수집 시드.
 *
 * 순서: 수동 제외(exclude, 경로 앞부분 일치) → 규칙표 판정 → 보정(keep, ignoreRules) → 시드.
 * 규칙표 판정은 **하위 이름만** 본다(lead 결정 2026-09-22): 카테고리 이름은 묶음이고 규칙표는 상품 단어 목록이라
 * 경로를 넣으면 "커피/티/와인"의 와인이 커피용품을, "매트/시트/쿠션"의 쿠션(화장품)이 차량 매트를 지웠다
 * (실측 2026-09-22: 경로 판정 104건 → 이름 판정 54건). 품목 단위 법무 게이트는 키워드·등록 단계에서 그대로 돈다.
 * 이름이 규칙표에 안 걸리는 인증 품목(전기·전파·어린이)은 exclude 로, 이름 부분일치 오탐은 보정으로 사유와 함께 다룬다.
 */
export function buildCuratedTree(
  root: CoupangCategoryNode,
  markets: CuratedMarket[],
  judgeFn: CuratedJudge,
): CuratedTree {
  const bySeed = new Map<string, SourcingSeed>();
  const exactSeeds = new Set<string>();
  const excluded: CuratedTreeExclusion[] = [];
  const corrections: CuratedTreeCorrection[] = [];
  const trees: CuratedMarketTree[] = [];

  for (const market of markets) {
    const forbidden = market.ignoreRules.filter((rule) => NEVER_IGNORED_RULES.includes(rule.ruleId));
    if (forbidden.length) {
      throw new Error(
        `${market.label}: ${forbidden.map((rule) => rule.ruleId).join(", ")} 는 시장 단위로 무시할 수 없습니다 — 실제 전기용품을 가립니다(노드 단위 keep 을 쓰십시오)`,
      );
    }
    const tops: CuratedTop[] = [];
    const marketSeeds = new Set<string>();
    // 쿠팡 트리에는 같은 이름·경로의 노드가 코드만 달리 두 번 있는 곳이 있다(예: 욕실용품 > 샤워/세면대/수전).
    const exclude = (path: string, reason: string, kind: CuratedTreeExclusion["kind"]) => {
      if (!excluded.some((item) => item.market === market.label && item.path === path)) {
        excluded.push({ market: market.label, path, reason, kind });
      }
    };

    const place = (segments: string[]) => {
      const path = segments.join(" > ");
      const name = segments.at(-1) ?? "";
      const manual = market.exclude.find((entry) => underPath(path, entry.path));
      if (manual) return exclude(path, manual.reason, "policy");

      const verdict = judgeFn({ keyword: name, categoryPath: [name] });
      if (verdict.reason) {
        throw new Error(`합법성 규칙표를 읽지 못해 하위 카테고리를 거를 수 없습니다 — ${verdict.reason}`);
      }
      const hits = verdict.hits.filter((h) => EXCLUDING_LEVELS.includes(h.level));
      let correction: CuratedTreeCorrection | null = null;
      if (hits.length) {
        const kept = market.keep.find((entry) => underPath(path, entry.path));
        if (kept) {
          correction = { market: market.label, path, kind: "keep", rules: describeHits(hits), reason: kept.reason };
        } else {
          const ignoredRules = market.ignoreRules.filter((rule) => hits.some((h) => h.id === rule.ruleId));
          const remaining = hits.filter((h) => !ignoredRules.some((rule) => rule.ruleId === h.id));
          // hits 는 심각도순이다(legalGate.judge) — 남은 것 중 첫 번째가 가장 무겁다.
          if (remaining.length) return exclude(path, describeHits([remaining[0]]), "policy");
          correction = {
            market: market.label,
            path,
            kind: "ignoreRule",
            rules: describeHits(hits),
            reason: ignoredRules.map((rule) => rule.reason).join(" · "),
          };
        }
      }

      const [topName, midName] = segments;
      // 검색광고 도구에 한 글자만 보내면 의미가 갈라진다(실측: 식품의 `차` → 자동차 111건).
      // 이름 전체가 일반어면 중위 → 시장 라벨 순으로 앞말을 붙인다(분유 → 강아지분유).
      const context = [midName, market.label];
      // 🔴 보정(keep·ignoreRules)으로 살린 하위에서, 규칙표 단어 그 자체인 조각(하우스/침대/방석 → "침대")은
      //    문맥 없이 내보내면 사람용 품목(매트리스 KC 대상) 키워드를 끌어온다 — 그 조각에만 앞말을 붙인다(강아지침대).
      const overridden = correction
        ? new Set(correction.rules.match(/"([^"]+)"/g)?.map((word) => normalizeSeed(word.slice(1, -1))) ?? [])
        : null;
      const seeds = expandCategorySeed(name, context)
        .map((seed) => (overridden?.has(seed) ? prefixContext(seed, context) : seed))
        .filter((seed) => seed.length >= 2);
      if (seeds.length === 0) return exclude(path, "검색 시드를 만들 수 없음 — 이름이 2글자 미만", "structural");

      let top = tops.find((t) => t.name === topName);
      if (!top) tops.push((top = { name: topName, mids: [] }));
      let mid = top.mids.find((m) => m.name === midName);
      if (!mid) top.mids.push((mid = { name: midName, leaves: [] }));
      if (mid.leaves.some((leaf) => leaf.path === path)) return;
      mid.leaves.push({ name, path, seeds });
      if (correction) corrections.push(correction);
      const exactName = normalizeSeed(name.replace(/\([^)]*\)/g, ""));
      for (const seed of seeds) {
        marketSeeds.add(seed);
        // 같은 시드가 여러 하위에서 나오면 이름이 곧 그 시드인 하위의 계보를 쓴다 —
        // 고양이용품 > 장난감/낚싯대 의 "낚싯대"가 낚시 > 낚싯대 보다 먼저 나와도 계보는 낚시다.
        const exact = seed === exactName;
        if (!bySeed.has(seed) || (exact && !exactSeeds.has(seed))) {
          bySeed.set(seed, { seed, source: "d3", path, cat1: topName, cat2: midName });
          if (exact) exactSeeds.add(seed);
        }
      }
    };

    for (const anchor of market.anchors) {
      const segments = anchor.split(" > ").map((segment) => segment.trim());
      let node: CoupangCategoryNode = root;
      let broken: string | null = null;
      for (const segment of segments) {
        const next = (node.child ?? []).find((child) => child.name === segment);
        if (!next) {
          broken = `쿠팡 카테고리 트리에 없는 경로 — "${segment}"에서 끊김`;
          break;
        }
        if (!isActive(next)) {
          broken = `비활성 카테고리 — "${segment}" (${next.status})`;
          break;
        }
        node = next;
      }
      if (broken) {
        exclude(anchor, broken, "structural");
        continue;
      }

      if (segments.length >= 3) {
        place(segments);
        continue;
      }
      const mids = segments.length === 1 ? (node.child ?? []).filter(isActive) : [node];
      for (const mid of mids) {
        const midSegments = segments.length === 1 ? [...segments, mid.name] : segments;
        const leaves = (mid.child ?? []).filter(isActive);
        if (leaves.length === 0) {
          exclude(midSegments.join(" > "), "하위(depth3) 카테고리가 없음", "structural");
          continue;
        }
        for (const leaf of leaves) place([...midSegments, leaf.name]);
      }
    }

    trees.push({
      label: market.label,
      note: market.note,
      tops,
      midCount: tops.reduce((sum, top) => sum + top.mids.length, 0),
      leafCount: tops.reduce((sum, top) => sum + top.mids.reduce((n, mid) => n + mid.leaves.length, 0), 0),
      seedCount: marketSeeds.size,
    });
  }

  return { markets: trees, seeds: [...bySeed.values()], excluded, corrections };
}

/**
 * **실제 카테고리 범위 판정** — 쿠팡 카테고리 추천 API 가 준 경로가 켜진 큐레이션 시장 안에 있는가.
 *
 * 키워드의 상위·중위는 원래 "그 키워드를 발견한 수집 시드"의 계보였다. 네이버 연관어 수집 특성상 계보가
 * 어긋난다(실측 2026-09-23: 층간소음매트·돗자리 → 자동차용품 › 매트/시트/쿠션, 현관문도어락 → 차량용디지털기기).
 * 예측 경로가 나오면 트리와 **같은 잣대**(앵커·제외 하위)로 다시 본다.
 *
 * - 켜진 시장 앵커 어디에도 안 들어가면 큐레이션 밖. 단 발굴 시드가 사용자 추가(customSeed)면 막지 않는다 —
 *   사용자 시드는 원래 큐레이션에 빠진 상품군을 보강하려고 넣는 것이다(mergeCustomSeeds).
 * - 앵커 안이어도 그 시장이 **팔지 않기로 뺀 하위**(excluded 중 kind=policy — 법무·조사 근거)면 막는다.
 *   여러 시장이 겹치면(문구/오피스 ⊃ 포장/파티용품) 한 시장이라도 받아 주면 범위 안이다 — 트리가 시드를 만드는 규칙과 같다.
 *
 * @param excluded buildCuratedTree(같은 markets).excluded
 * @returns 막을 사유 한 줄, 범위 안이면 null
 */
export function categoryScopeBlock(
  path: string,
  markets: CuratedMarket[],
  excluded: CuratedTreeExclusion[],
  customSeed: boolean,
): string | null {
  const covering = markets.filter((market) => market.anchors.some((anchor) => underPath(path, anchor)));
  if (covering.length === 0) return customSeed ? null : `실제 카테고리 ${path} — 큐레이션 밖`;
  const blocks = covering.map((market) =>
    excluded.find((item) => item.kind === "policy" && item.market === market.label && underPath(path, item.path)),
  );
  const [block] = blocks;
  if (!block || blocks.some((item) => !item)) return null;
  return `실제 카테고리가 제외 하위(${block.path} — ${block.reason})`;
}

/** 사용자 입력은 큐레이션 시드를 대체하지 않고 빠진 상품군을 보강한다. */
export function mergeCustomSeeds(categorySeeds: SourcingSeed[], customSeeds: string[]): SourcingSeed[] {
  const bySeed = new Map(categorySeeds.map((item) => [item.seed, item]));
  for (const value of customSeeds) {
    const seed = normalizeSeed(value);
    if (seed.length < 2 || bySeed.has(seed)) continue;
    bySeed.set(seed, { seed, source: "custom", path: "사용자 추가", cat1: null, cat2: null });
  }
  return [...bySeed.values()];
}

/**
 * 키워드 → 소주제(시드) 재배정 — "말랑이키링" 은 발굴 시드가 무엇이든 소주제 "키링" 이다
 * (대표님 2026-08-26: 세부 키워드가 미리 짜둔 카테고리에 정확히 매칭돼야 한다).
 * 규칙: 키워드가 **이름을 통째로 품은** 시드 중 가장 긴 것. 결정적이라 실행마다 안 뒤집힌다.
 * 🔴 1글자 시드는 제외 — 실측에서 '헬스장→장', '전기차→차' 같은 오염이 나왔다(2026-08-26).
 * 실측 커버 36.5%(재배정 1.8만) — 못 찾으면 null 을 주고 소비처가 발굴 시드로 폴백한다.
 */
export interface TopicIndexEntry {
  seed: string;
  norm: string;
}

/** 시드 정규화를 1회만 — 10만 키워드 × 수백 시드 배정의 성능 전제 */
export function prepareTopicIndex(seeds: string[]): TopicIndexEntry[] {
  return seeds
    .map((seed) => ({ seed, norm: normalizeSeed(seed).toLowerCase() }))
    .filter((x) => x.norm.length >= 2) // 1글자 시드 오염 차단
    .sort((a, b) => b.norm.length - a.norm.length);
}

export function assignTopicSeed(keyword: string, index: TopicIndexEntry[]): string | null {
  const nk = normalizeSeed(keyword).toLowerCase();
  if (!nk) return null;
  for (const entry of index) {
    if (nk.includes(entry.norm)) return entry.seed; // 길이 내림차순이라 첫 일치가 최장
  }
  return null;
}
