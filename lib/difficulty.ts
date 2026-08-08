/**
 * 운영 난이도 — "내가 감당 가능한가"(SOURCING-REPORT §1 5축 · §7 P1-3).
 *
 * 🔴 부피/무게는 **쓰지 않는다.** 도매꾹 detail.size/weight 는 전건 존재하지만 값이
 *    플레이스홀더다 — 실사 20건 중 10건이 size='0.9' & weight='15000' 로 동일했고,
 *    미니제습기와 페인트 250ml 이 같은 값이었다(데이터 일꾼 실측 2026-08-04).
 *    쓰면 난이도 판정이 통째로 거짓이 된다. 옵션 수 + 카테고리 감점만으로 간다.
 *
 * 🔴 합성 점수를 그대로 노출하지 않는다 — 구성요소를 전부 툴팁에 편다(툴 불만 1위,
 *    레포트 §7 "하지 않을 것").
 */

export type DifficultyTier = "easy" | "normal" | "hard";

export interface DifficultyFactor {
  label: string;
  /** 감점(양수 = 어려워짐) */
  penalty: number;
  reason: string;
}

export interface DifficultyResult {
  tier: DifficultyTier;
  label: string;
  score: number;
  factors: DifficultyFactor[];
  /** 아직 반영 못 한 축 — 화면이 "미반영"으로 밝힌다 */
  missing: string[];
}

/** 감성재 — "이성적 판단으로 구매하는 상품을 하라"(레포트 §2 S6, 20년차 대담) */
const EMOTIONAL = [
  "향수", "방향제", "디퓨저", "화장품", "스킨", "에센스", "세럼", "파운데이션", "립스틱",
  "의류", "티셔츠", "원피스", "바지", "자켓", "코트", "니트", "블라우스", "패션",
];
/** 파손성 */
const FRAGILE = ["유리", "도자기", "머그", "화병", "액자", "거울", "전구", "led전구", "세라믹"];
/** 신선·유통기한 */
const PERISHABLE = ["신선", "냉장", "냉동", "생물", "야채", "과일", "정육", "수산", "유통기한"];
/** 사이즈·옵션 CS 폭증 */
const SIZED = ["사이즈", "s/m/l", "신발", "운동화", "속옷", "브라", "반지", "장갑"];

function has(hay: string, list: string[]): string | null {
  const h = hay.toLowerCase().replace(/\s+/g, "");
  for (const k of list) if (h.includes(k.toLowerCase().replace(/\s+/g, ""))) return k;
  return null;
}

export function judgeDifficulty(input: {
  name?: string | null;
  categoryPath?: string[] | null;
  /** 도매꾹 selectOpt 조합 수 — 많을수록 CS·품절 감시 부담이 커진다. 없으면 1 */
  optionCount?: number | null;
}): DifficultyResult {
  const hay = [input.name ?? "", ...(input.categoryPath ?? [])].join(" ");
  const factors: DifficultyFactor[] = [];

  const e = has(hay, EMOTIONAL);
  if (e)
    factors.push({
      label: "감성재",
      penalty: 2,
      reason: `"${e}" — 후기·취향으로 팔리는 상품이라 초보가 이성적으로 판정하기 어렵습니다`,
    });

  const f = has(hay, FRAGILE);
  if (f)
    factors.push({
      label: "파손 위험",
      penalty: 2,
      reason: `"${f}" — 배송 파손 시 왕복비·분쟁 부담이 셀러에게 옵니다`,
    });

  const p = has(hay, PERISHABLE);
  if (p)
    factors.push({
      label: "신선·유통기한",
      penalty: 3,
      reason: `"${p}" — 유통기한·콜드체인 관리가 필요합니다`,
    });

  const s = has(hay, SIZED);
  if (s)
    factors.push({
      label: "사이즈 옵션",
      penalty: 1,
      reason: `"${s}" — 사이즈 교환·반품 CS가 늘어납니다`,
    });

  const oc = input.optionCount ?? null;
  if (oc != null && oc >= 10)
    factors.push({
      label: `옵션 ${oc}개`,
      penalty: oc >= 30 ? 2 : 1,
      reason: "옵션이 많을수록 품절 감시·CS 대응 부담이 커집니다",
    });

  const score = factors.reduce((n, x) => n + x.penalty, 0);
  const tier: DifficultyTier = score >= 4 ? "hard" : score >= 2 ? "normal" : "easy";

  return {
    tier,
    label: tier === "easy" ? "쉬움" : tier === "normal" ? "보통" : "어려움",
    score,
    factors,
    // 화면이 "왜 안 들어갔는지"를 밝힌다 — 빠진 축을 침묵으로 두지 않는다
    missing: [
      "부피·무게: 도매꾹 데이터 불량으로 미반영 [실측 2026-08-04 — size/weight 가 플레이스홀더]",
    ],
  };
}

export const DIFFICULTY_STYLE: Record<DifficultyTier, string> = {
  easy: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-400",
  normal: "bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
  hard: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-400",
};
