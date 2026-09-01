export interface CoupangCategoryNode {
  displayItemCategoryCode: number;
  name: string;
  status?: string;
  child?: CoupangCategoryNode[];
}

export interface SourcingSeed {
  seed: string;
  source: "d2" | "d3" | "custom";
  path: string;
  cat1: string | null;
  cat2: string | null;
}

const SEARCH_SUFFIX = /(용품|의류|잡화|신발|가구|기기|식품|사료|도구|부품|제품|세트)$/;

export function normalizeSeed(value: string): string {
  return value.replace(/\s+/g, "").trim();
}

/**
 * 화면의 사람이 읽는 집중 카테고리와 쿠팡 카테고리 트리의 실제 표기 차이.
 *
 * 일반 부분일치로 되돌리면 `차량용품 → 차`, `욕실용품 → 실` 같은 1글자 오염이
 * 다시 생긴다. 표기가 실제로 다른 범주만 여기서 명시적으로 연결한다.
 */
const FOCUS_ALIASES: Record<string, string[]> = {
  반려동물용품: ["반려/애완용품"],
  차량용품: ["자동차용품"],
  여행용품: ["여행용가방", "여행파우치/소품", "공용 잡화 > 캐리어"],
  "파티/이벤트": ["포장/파티용품", "이벤트꽃"],
};

export function focusMatchTerms(focus: string): string[] {
  const label = focus.trim();
  const normalized = normalizeSeed(label);
  return [...new Set([normalized, ...(FOCUS_ALIASES[label] ?? []).map(normalizeSeed)])]
    .filter((term) => term.length >= 2);
}

/** 한 집중 카테고리가 이 시드의 이름 또는 전체 계보를 실제로 포함하는가. */
export function seedMatchesFocus(item: SourcingSeed, focus: string): boolean {
  const haystack = normalizeSeed(`${item.seed} ${item.path}`);
  return focusMatchTerms(focus).some((term) => haystack.includes(term));
}

/** 쿠팡의 분류 라벨을 네이버 키워드 도구가 확장할 수 있는 검색어로 바꾼다. */
export function expandCategorySeed(name: string): string[] {
  const base = name.replace(/\([^)]*\)/g, "").trim();
  const parts = base.split("/").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) {
    const seed = normalizeSeed(base);
    return seed ? [seed] : [];
  }

  const suffix = SEARCH_SUFFIX.exec(parts.at(-1) ?? "")?.[1] ?? "";
  const result: string[] = [];
  for (const part of parts) {
    const candidates = [part, suffix && !part.endsWith(suffix) ? `${part}${suffix}` : ""];
    for (const candidate of candidates) {
      const seed = normalizeSeed(candidate);
      if (seed && !result.includes(seed)) result.push(seed);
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

/** 기존 파이프라인과 같은 범위: 중분류(depth 2) + 소분류(depth 3). */
export function buildCategorySeedUniverse(root: CoupangCategoryNode): SourcingSeed[] {
  const bySeed = new Map<string, SourcingSeed>();

  const walk = (node: CoupangCategoryNode, depth: number, ancestors: string[]) => {
    if (node.status && node.status !== "ACTIVE") return;
    const path = node.name === "ROOT" ? ancestors : [...ancestors, node.name];
    if (depth === 2 || depth === 3) {
      for (const seed of expandCategorySeed(node.name)) {
        // 검색광고 도구에 한 글자만 보내면 의미가 갈라진다(실측: 식품의 `차` → 자동차 111건).
        // 카테고리 탐색은 네이버 분야 랭킹이 맡고, 자동 수집에는 문맥 없는 1글자 시드를 넣지 않는다.
        if (seed.length < 2) continue;
        if (!bySeed.has(seed)) {
          bySeed.set(seed, {
            seed,
            source: depth === 2 ? "d2" : "d3",
            path: path.join(" > "),
            cat1: path[0] ?? null,
            cat2: path[1] ?? null,
          });
        }
      }
    }
    for (const child of node.child ?? []) walk(child, depth + 1, path);
  };

  walk(root, 0, []);
  if (bySeed.size === 0) throw new Error("쿠팡 카테고리 트리에서 중·소분류 시드를 만들지 못했습니다");
  return [...bySeed.values()];
}

/**
 * 기본 depth 2~3에 카테고리 표기가 전혀 없는 등록 범주만 더 깊게 보강한다.
 * 예: 쿠팡의 여행용품은 `패션의류잡화 > ... > 공용 잡화 > 여행파우치/소품`처럼
 * depth 4에 처음 나타난다. 모든 범주를 깊게 펼치면 API 호출량이 폭증하므로 누락 범주만
 * depth 4~5에서 추가한다.
 */
export function buildMissingFocusSeedSupplements(
  root: CoupangCategoryNode,
  focus: string[],
  baseSeeds: SourcingSeed[],
): SourcingSeed[] {
  const missing = focus.filter((label) => !baseSeeds.some((seed) => seedMatchesFocus(seed, label)));
  if (missing.length === 0) return [];
  const bySeed = new Map<string, SourcingSeed>();

  const walk = (node: CoupangCategoryNode, depth: number, ancestors: string[]) => {
    if (node.status && node.status !== "ACTIVE") return;
    const segments = node.name === "ROOT" ? ancestors : [...ancestors, node.name];
    const path = segments.join(" > ");
    if (
      depth >= 4 &&
      depth <= 5 &&
      missing.some((label) => focusMatchTerms(label).some((term) => normalizeSeed(path).includes(term)))
    ) {
      for (const seed of expandCategorySeed(node.name)) {
        if (seed.length < 2) continue;
        if (!bySeed.has(seed)) {
          bySeed.set(seed, {
            seed,
            source: "d3",
            path,
            cat1: segments[0] ?? null,
            // 바깥 root는 등록 카테고리가 맡으므로 깊은 가지의 실질 상품군을 중주제로 쓴다.
            cat2: segments[3] ?? segments.at(-1) ?? null,
          });
        }
      }
    }
    for (const child of node.child ?? []) walk(child, depth + 1, segments);
  };

  walk(root, 0, []);
  return [...bySeed.values()].filter((seed) => !baseSeeds.some((base) => base.seed === seed.seed));
}

/**
 * 집중 수집 기본 카테고리 30개 — **큼직한 시장 단위**다(대표님 2026-08-17 정정:
 * "생활, 가전 이런 큼직한 카테고리 30개 세팅해두고 그 안에 세부 키워드가 전부 뜨게").
 *
 * 경로 부분일치 필터(filterSeedsByFocus)라 대분류 이름 하나를 고르면 그 가지의
 * 중·소분류 시드가 **전부** 걸린다 — 좁은 키워드가 아니라 시장을 고르는 단위.
 * 구성 = 쿠팡 대분류급 12개 + 큼직한 중분류급 18개. 화면(FocusPicker)에서 빼고
 * 더하는 것은 자유고, 인증·반품 리스크가 있는 시장(가전·뷰티 등)은 남겨두되
 * 등록 단계의 법무·인증 게이트가 다시 거른다.
 */
export const RECOMMENDED_FOCUS: string[] = [
  // 2026-08-18 인허가 전수 조사 기반 — "진짜 바로 팔 수 있는" 시장만(대표님 지시).
  // 제외와 이유: 가전디지털·조명(전기 KC — 판매·중개도 형사처벌), 완구/출산유아(어린이제품
  // '기타 포괄' 조항으로 사실상 전부 KC), 뷰티(국내 재판매는 가능하나 가품·표시광고 리스크),
  // 패션잡화·침구·가구(섬유·가죽·매트리스 = 안전기준준수 대상), 스포츠 보호구·헬스기구·
  // 자전거(안전확인 대상), 세탁용품(세제류 = 생활화학제품 신고 대상).
  // 성인용품은 조사 결과 추가 인허가 없음(성인 카테고리 + 19금 설정만) — 포함(대표님 지시).
  "주방용품",       // 압력솥만 KC — 게이트가 거른다
  "수납/정리",      // 대형 서랍장만 대상 — 게이트가 거른다
  "청소용품",       // 도구류. 세제는 게이트가 거른다
  "욕실용품",       // 수건·발매트 등 도구류
  "인테리어소품",
  "반려동물용품",   // 사료 포함 판매업 등록 불요(사료관리법 원문 확인)
  "캠핑",           // 텐트·가스는 게이트가 거른다 — 침낭·의자·소품
  "낚시",
  "골프",           // 클럽·의류 제외 잡화 위주
  "차량용품",       // 인테리어 액세서리. 안전부품은 게이트가 거른다
  "문구/오피스",    // 성인용. 학용품(어린이)은 게이트가 거른다
  "포장용품",       // 사업자 반복 구매
  "여행용품",
  "파티/이벤트",
  "원예",
  "성인용품",       // 19금 설정만 — 추가 자격 불요(쿠팡 정책 원문 확인)
];

/**
 * 집중 수집 필터 — 선택 카테고리(focus)에 걸리는 시드만 남긴다.
 * 🔴 focus 가 비면 **전체 수집**(기존 동작)이다. 사용자 추가 시드(custom)는 항상 남긴다 —
 *    사용자가 직접 넣은 것을 필터가 조용히 버리면 안 된다.
 * 매칭 = 정규화(공백 제거) 후 시드명·경로가 집중 카테고리 또는 검증된 별칭을 포함할 때만.
 * 짧은 시드가 집중 카테고리 안에 들어간다는 이유로 역방향 매칭하지 않는다.
 */
export function filterSeedsByFocus(seeds: SourcingSeed[], focus: string[]): SourcingSeed[] {
  const terms = [...new Set(focus.map(normalizeSeed).filter(Boolean))];
  if (terms.length === 0) return seeds;
  return seeds.filter((item) => {
    if (item.source === "custom") return true;
    return focus.some((category) => seedMatchesFocus(item, category));
  });
}

/** 사용자 입력은 전체 카테고리를 대체하지 않고 빠진 상품군을 보강한다. */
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
