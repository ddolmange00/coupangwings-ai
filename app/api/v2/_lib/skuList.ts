import type { SkuLane, SkuListRow, SkuSort } from "@/ui/src/lib/api/contract/skus";
import type { DraftStatus } from "@/ui/src/lib/api/contract/keywordDetail";
import type { ProductMatch } from "../../../../lib/db.ts";
import { priceComparable } from "../../../../lib/goal.ts";
import { calcMargin, judgeSale, saleView, type FeeChoice } from "../../../../lib/margin.ts";
import { minMarginRateFor } from "../../../../lib/sourcingPolicy.ts";
import { parseSamples, revalidateStoredProductEvidence, storedSameSignal, type StoredSample } from "../../../../lib/storedProductEvidence.ts";
import { registerHrefOf, skuVerdictOf } from "./skuDetail.ts";

/**
 * S4 #17 모양 — app/sourcing/Pipeline.tsx:41-137 조합을 순수 함수로 옮겼다(시험 대상).
 * SKU 하나 = 행 하나. 키워드는 발견 문맥일 뿐 가격·마진의 주어가 아니다.
 * 🔴 등록 카테고리(켜진 시드) 밖·인증 품목 키워드에서 나온 SKU 는 빼고 제외 요약에 센다(Pipeline 과 같은 게이트).
 * 🔴 상품명 법무는 SKU 상세와 같은 판정(legalOf = keywordDetail legalJudgement)으로 행마다 본다 — 차단·규칙표 못 읽음이면
 *    행은 남기고(숨기지 않는다) [등록 준비] 주소를 비우고 사유를 싣는다(SKU 상세 registerHref·registerDisabledReason 과 같은 규칙).
 */

/** 법무 판정 결과 중 목록이 쓰는 것(app/api/v2/_lib/keywordDetail.ts LegalJudgement) */
export interface SkuLegal {
  blocked: boolean;
  /** 규칙표를 못 읽었으면 그 사유 — 판정 못 함 */
  reason: string | null;
  summary: string;
}

export interface SkuListInput {
  matches: readonly ProductMatch[];
  /** 키워드 → 발견 시드(최신 수집 스냅샷). 모르면 null(직접 추가 = 항상 남긴다) */
  seedOf: (keyword: string) => string | null;
  /** 켜진 시드(비었으면 전부 켜진 것으로) */
  activeSeeds: ReadonlySet<string>;
  /** 키워드가 인증·판매금지 품목이면 true */
  legalBlocked: (keyword: string, seed: string | null) => boolean;
  /** 상품 하나의 법무 판정(상품명·키워드) — SKU 상세와 같은 함수 */
  legalOf: (name: string, keyword: string) => SkuLegal;
  competition: Readonly<Record<string, { value: number }>>;
  starred: ReadonlySet<string>;
  /** 공급 시장:상품번호 → 휴지통을 제외한 최신 초안 */
  drafts: ReadonlyMap<string, { id: string; status: DraftStatus }>;
  /** 키워드 → 판매수수료(lib/fees.ts keywordCategoryFee). 없으면 judgeSale 이 상한 10.9% */
  feeOf?: (keyword: string) => FeeChoice;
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
    // 🔴 원가는 도매꾹 상세로 확정한 값만 판정에 쓴다(product_match.cost_source='detail' — 배치·단건 대조가 purchaseCost 로 저장).
    const costConfirmed = m.cost_source === "detail";
    const costNote = costConfirmed ? null : "원가 미확인 — 도매꾹 목록가뿐입니다(상세 미확인 · 다음 상품 대조 때 확정)";
    const shipFee = m.deli_fee ?? 0;
    const shipWho = m.deli_who ?? "C";
    const breakEven = calcMargin({ sellPrice: 0, costPrice: cost, shippingFee: shipFee, shippingBearer: shipWho }).breakEvenPrice;
    const sell = m.market_price ?? 0;
    const cmp = priceComparable(cost, sell, { productMatched: true });
    // 🔴 표본 JSON 한 행이 깨져도 목록 전체를 죽이지 않는다 — 그 행만 판정 보류로 두고 사유를 보인다(행을 숨기지 않는다)
    let samples: StoredSample[] = [];
    let samplesBroken: string | null = null;
    try {
      samples = parseSamples(m.predicted_samples ?? null);
    } catch (error) {
      samplesBroken = `표본 JSON 손상 — product_match #${m.id} predicted_samples: ${error instanceof Error ? error.message : String(error)}`;
    }
    const evidence = revalidateStoredProductEvidence({
      sourceTitle: m.dome_name ?? "", keyword: m.keyword, cost,
      same: m.verdict === "matched" && sell > 0 && cmp.ok
        ? { title: m.market_name ?? "", price: sell, label: `${m.market_source ?? "시장"} ${m.market_name ?? ""}`.trim(), reviewCount: m.market_review_count, shippingFee: m.market_shipping_fee }
        : null,
      band: !samplesBroken && (m.predicted_price != null || samples.length > 0)
        ? { sampleN: m.predicted_n ?? null, samples } : null,
    });
    const minRate = minMarginRateFor(origin);
    const judged = judgeSale({
      cost: costConfirmed ? cost : null,
      costNote,
      shippingFee: shipFee,
      shippingBearer: shipWho,
      minMarginRate: minRate,
      ...(input.feeOf ? { fee: input.feeOf(m.keyword) } : {}),
      same: evidence.same,
      predicted: evidence.predicted,
    });
    const decision = samplesBroken
      ? { ...judged, judgement: "판단 보류" as const, reason: `${samplesBroken} — 판매가 예측 근거를 읽지 못해 판정 보류(다음 상품 대조 때 다시 저장됩니다)` }
      : evidence.notes.length ? { ...judged, reason: `${judged.reason} · ${evidence.notes.join(" · ")}` } : judged;
    const judge = saleView(decision);
    const mk = decision.margin;
    const lane: SkuLane = decision.judgement === "추천" ? "pass" : decision.judgement === "비추천" ? "below" : "unpriced";
    const title = m.dome_name?.trim() || m.market_name?.trim() || `상품 ${m.dome_no}`;
    // 상품명 법무 — SKU 상세와 같은 판정. 규칙표를 못 읽으면 판정을 못 한 것이라 초안 만들기·등록과 같이 막는다
    const legal = input.legalOf(title, m.keyword);
    const legalStop = legal.blocked
      ? `법무 차단 — ${legal.summary}`
      : legal.reason
        ? `법무 규칙표를 읽지 못함 — ${legal.reason} · 판정 전이라 초안 만들기·등록이 막힙니다`
        : null;
    const verdict = skuVerdictOf({ legalBlocked: legal.blocked, judge, exact: decision.basis === "same" });
    rows.push({
      id,
      origin,
      no: String(m.dome_no),
      title,
      keyword: m.keyword,
      route: decision.basis === "same" ? "EXACT" : decision.basis === "predicted" ? "신규등록" : null,
      buyVia: origin === "dome" ? "사입" : "위탁",
      cost,
      costConfirmed,
      costNote,
      shipBorne: shipWho === "S" ? 0 : shipFee,
      sellPrice: decision.price,
      saleLabel: sell > 0 && !cmp.ok ? `동일상품가 비교 불가 — ${cmp.reason || "값 없음"} · ${decision.basisLabel}` : [decision.basisLabel, ...evidence.notes].join(" · "),
      similarity: m.market_name ? storedSameSignal(m.dome_name ?? "", m.market_name, m.keyword).similarity : null,
      breakEven,
      marginUnit: mk ? mk.margin : null,
      marginRate: mk ? mk.marginRate : null,
      minMarginRate: minRate,
      vsMin: mk ? mk.marginRate - minRate : null,
      lane,
      verdict: verdict.verdict,
      verdictReason: verdict.reason,
      competition: competitionLabel(input.competition[m.keyword]?.value),
      starred: input.starred.has(m.keyword),
      draft: input.drafts.get(id) ?? null,
      matchedDate: m.matched_date,
      judge,
      registerHref: legalStop ? null : registerHrefOf(origin, String(m.dome_no), m.keyword, judge),
      registerDisabledReason: legalStop,
    });
  }
  return { rows, excluded };
}

export { parseSamples, type StoredSample } from "../../../../lib/storedProductEvidence.ts";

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
