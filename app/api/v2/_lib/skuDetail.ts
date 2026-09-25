import type { SkuVerdict } from "@/ui/src/lib/api/contract/keywordDetail";
import type { SaleJudgementView } from "@/ui/src/lib/api/contract/skus";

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
 * SKU 판정 — 판매가 판정(lib/margin.ts judgeSale: 추천·비추천·판단 보류)을 화면 등급으로 옮긴다.
 * 법무 BLOCK → 탈락 · 판단 보류 → 관찰 · 비추천 → 탈락 · 추천+동일상품(EXACT) → S급 · 추천+판매가 예측 → 검토.
 * 🔴 판정은 등록을 막지 않는다 — 등록 버튼은 항상 있고(registerHrefOf) 사유는 경고로 보인다(대표님 2026-09-24).
 */
export function skuVerdictOf(input: { legalBlocked: boolean; judge: SaleJudgementView; exact: boolean }): { verdict: SkuVerdict; reason: string } {
  if (input.legalBlocked) return { verdict: "탈락", reason: "법무 차단 품목" };
  const j = input.judge;
  if (j.judgement === "판단 보류") return { verdict: "관찰", reason: `판단 보류 — ${j.reason}` };
  if (j.judgement === "비추천") return { verdict: "탈락", reason: `비추천 — ${j.reason}` };
  return input.exact ? { verdict: "S급", reason: `추천(동일상품) — ${j.reason}` } : { verdict: "검토", reason: `추천(판매가 예측) — ${j.reason}` };
}

/** [등록 준비] 주소 — 판정과 무관하게 항상 만든다. 판정·사유를 실어 초안 만들기 화면이 경고로 보인다 */
export function registerHrefOf(origin: "supply" | "dome", no: string, keyword: string | null, judge: SaleJudgementView): string {
  return `/review/new?${new URLSearchParams({
    origin,
    no,
    ...(keyword ? { keyword } : {}),
    judgement: judge.judgement,
    reason: judge.reason,
  }).toString()}`;
}
