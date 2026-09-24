import type { SkuVerdict } from "@/ui/src/lib/api/contract/keywordDetail";

/** S5 #18·#19 — 경로 해석과 판정(순수, 시험 대상) */

export function skuFromPath(pathname: string): { ok: true; origin: "supply" | "dome"; no: string } | { ok: false; reason: string; status: number } {
  const parts = pathname.split("/");
  const at = parts.indexOf("skus");
  const origin = parts[at + 1];
  const no = parts[at + 2];
  if (!origin || !no) return { ok: false, reason: "경로는 /api/v2/sourcing/skus/{origin}/{no} 입니다", status: 400 };
  if (origin !== "supply" && origin !== "dome") return { ok: false, reason: `해외 SKU(${origin})는 /api/v2/sourcing/overseas/${origin}/{id}?keyword= 로 읽습니다`, status: 400 };
  if (!/^\d{1,20}$/.test(no)) return { ok: false, reason: "상품번호는 숫자여야 합니다", status: 400 };
  return { ok: true, origin, no };
}

/**
 * SKU 판정(C-2 가정 · contract/keywordDetail.ts SkuRow.verdict 와 같은 규칙):
 * 법무 BLOCK·최소마진 미달 → 탈락 · 최소마진 이상+EXACT → S급 · 최소마진 이상+신규 → 검토 · 판매가 미확인 → 관찰
 */
export function skuVerdictOf(input: { legalBlocked: boolean; marginRate: number | null; minRate: number; exact: boolean }): { verdict: SkuVerdict; reason: string } {
  if (input.legalBlocked) return { verdict: "탈락", reason: "법무 차단 품목" };
  if (input.marginRate === null) return { verdict: "관찰", reason: "판매가 근거가 없어 마진을 모릅니다 — [시장가 대조]" };
  if (input.marginRate < input.minRate) return { verdict: "탈락", reason: `마진율 ${(input.marginRate * 100).toFixed(1)}% — 최소마진 ${(input.minRate * 100).toFixed(0)}% 미달` };
  return input.exact
    ? { verdict: "S급", reason: "최소마진 이상 + 같은 상품 확인(EXACT)" }
    : { verdict: "검토", reason: "최소마진 이상 + 신규등록 — 시세 근거 확인 필요" };
}
