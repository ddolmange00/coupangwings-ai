import type { CoupangCategoryNode } from "../../../../lib/sourcingSeeds.ts";

/**
 * 쿠팡 전체 카테고리에서 이름으로 찾기 — 순수 함수(시험 대상). S8 등록의 카테고리 바꾸기에 쓴다.
 * 실사고(2026-09-24): "클리커"가 쿠팡 추천으로 반려동물용품(강아지 훈련 클리커)으로 잡혔다 — 계수기라면 사람이 이름으로 찾아 바꿔야 한다.
 */

export interface CategoryLeaf {
  code: string;
  /** 루트를 뺀 경로 */
  path: string[];
}

/** 판매 가능한 말단(하위 없음 · 활성) 전부 */
export function leavesOf(root: CoupangCategoryNode): CategoryLeaf[] {
  const out: CategoryLeaf[] = [];
  const walk = (n: CoupangCategoryNode, trail: string[]) => {
    if (n.status && n.status !== "ACTIVE") return;
    const here = n.name && n.name !== "ROOT" ? [...trail, n.name] : trail;
    const kids = n.child ?? [];
    if (!kids.length) {
      if (here.length) out.push({ code: String(n.displayItemCategoryCode), path: here });
      return;
    }
    for (const c of kids) walk(c, here);
  };
  walk(root, []);
  return out;
}

/**
 * 띄어쓴 낱말이 모두 경로에 들어 있는 말단 — 말단 이름에 든 것 먼저, 그다음 경로가 짧은 것.
 * 낱말 하나도 없으면 빈 목록.
 */
export function searchLeaves(leaves: readonly CategoryLeaf[], q: string, limit = 30): CategoryLeaf[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits = leaves.filter((l) => {
    const hay = l.path.join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const leafHit = (l: CategoryLeaf) => words.some((w) => (l.path.at(-1) ?? "").toLowerCase().includes(w));
  return hits.sort((a, b) => Number(leafHit(b)) - Number(leafHit(a)) || a.path.length - b.path.length || a.path.join().localeCompare(b.path.join(), "ko")).slice(0, limit);
}
