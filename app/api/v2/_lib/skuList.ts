import type { SkuLane, SkuListRow, SkuSort } from "@/ui/src/lib/api/contract/skus";
import type { DraftStatus } from "@/ui/src/lib/api/contract/keywordDetail";
import type { ProductMatch } from "../../../../lib/db.ts";
import { priceComparable } from "../../../../lib/goal.ts";
import { calcMargin } from "../../../../lib/margin.ts";
import { minMarginRateFor } from "../../../../lib/sourcingPolicy.ts";

/**
 * S4 #17 모양 — app/sourcing/Pipeline.tsx:41-137 조합을 순수 함수로 옮겼다(시험 대상).
 * SKU 하나 = 행 하나. 키워드는 발견 문맥일 뿐 가격·마진의 주어가 아니다.
 * 🔴 등록 카테고리(켜진 시드) 밖·인증 품목 키워드에서 나온 SKU 는 빼고 제외 요약에 센다(Pipeline 과 같은 게이트).
 */

export interface SkuListInput {
  matches: readonly ProductMatch[];
  /** 키워드 → 발견 시드(최신 수집 스냅샷). 모르면 null(직접 추가 = 항상 남긴다) */
  seedOf: (keyword: string) => string | null;
  /** 켜진 시드(비었으면 전부 켜진 것으로) */
  activeSeeds: ReadonlySet<string>;
  /** 키워드가 인증·판매금지 품목이면 true */
  legalBlocked: (keyword: string, seed: string | null) => boolean;
  competition: Readonly<Record<string, { value: number }>>;
  starred: ReadonlySet<string>;
  /** 도매 상품번호 → 최신 초안 */
  drafts: ReadonlyMap<string, { id: string; status: DraftStatus }>;
}

export function competitionLabel(value: number | undefined): string | null {
  if (value === undefined) return null;
  return value >= 70 ? "경쟁 치열" : value >= 40 ? "경쟁 보통" : "경쟁 여유";
}

export function buildSkuList(input: SkuListInput): { rows: SkuListRow[]; excluded: { outOfFocus: number; legal: number } } {
  const rows: SkuListRow[] = [];
  const excluded = { outOfFocus: 0, legal: 0 };
  const seen = new Set<string>();
  for (const m of input.matches) {
    if (m.dome_no == null || m.dome_price == null || m.dome_price <= 0) continue;
    const origin = m.dome_market === "dome" ? "dome" : "supply";
    const id = `${origin}:${m.dome_no}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const seed = input.seedOf(m.keyword);
    if (input.activeSeeds.size > 0 && seed !== null && !input.activeSeeds.has(seed)) {
      excluded.outOfFocus += 1;
      continue;
    }
    if (input.legalBlocked(m.keyword, seed)) {
      excluded.legal += 1;
      continue;
    }
    const cost = m.dome_price;
    const shipFee = m.deli_fee ?? 0;
    const shipWho = m.deli_who === "P" || m.deli_who === "C" ? m.deli_who : "C";
    const breakEven = calcMargin({ sellPrice: 0, costPrice: cost, shippingFee: shipFee, shippingBearer: shipWho }).breakEvenPrice;
    const sell = m.market_price ?? 0;
    const cmp = priceComparable(cost, sell, { productMatched: true });
    const mk = sell > 0 && cmp.ok ? calcMargin({ sellPrice: sell, costPrice: cost, shippingFee: shipFee, shippingBearer: shipWho }) : null;
    const minRate = minMarginRateFor(origin);
    const lane: SkuLane = mk === null ? "unpriced" : mk.marginRate >= minRate ? "pass" : "below";
    rows.push({
      id,
      origin,
      no: String(m.dome_no),
      title: m.dome_name?.trim() || m.market_name?.trim() || `상품 ${m.dome_no}`,
      keyword: m.keyword,
      route: "EXACT",
      buyVia: origin === "dome" ? "사입" : "위탁",
      cost,
      shipBorne: shipWho === "P" ? shipFee : 0,
      sellPrice: mk ? sell : null,
      saleLabel: mk ? `같은 상품 · ${m.market_source ?? "시장"} ${m.market_name ?? ""}`.trim() : sell > 0 ? `비교 불가 — ${cmp.reason || "값 없음"}` : "시장가 없음",
      similarity: m.similarity ?? null,
      breakEven,
      marginUnit: mk ? mk.margin : null,
      marginRate: mk ? mk.marginRate : null,
      minMarginRate: minRate,
      vsMin: mk ? mk.marginRate - minRate : null,
      lane,
      verdict: lane === "pass" ? "S급" : lane === "below" ? "탈락" : "관찰",
      competition: competitionLabel(input.competition[m.keyword]?.value),
      starred: input.starred.has(m.keyword),
      draft: input.drafts.get(String(m.dome_no)) ?? null,
      matchedDate: m.matched_date,
    });
  }
  return { rows, excluded };
}

export function laneCounts(rows: readonly SkuListRow[]): Record<SkuLane, number> {
  return {
    pass: rows.filter((r) => r.lane === "pass").length,
    below: rows.filter((r) => r.lane === "below").length,
    unpriced: rows.filter((r) => r.lane === "unpriced").length,
  };
}

/** 정렬 — 개당 순이익(기본) · 마진율. 모르는 값은 뒤 */
export function sortSkus(rows: readonly SkuListRow[], sort: SkuSort): SkuListRow[] {
  const key = (r: SkuListRow) => (sort === "rate" ? r.marginRate : r.marginUnit) ?? -Infinity;
  return [...rows].sort((a, b) => key(b) - key(a) || a.id.localeCompare(b.id));
}
