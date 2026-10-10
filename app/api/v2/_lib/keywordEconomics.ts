import type { DraftListRow, DraftSaleView } from "../../../../ui/src/lib/api/contract/drafts.ts";
import type { KeywordCandidate, KeywordEconomics, SaleJudgement, SkuListRow } from "../../../../ui/src/lib/api/contract/skus.ts";

/**
 * #17k 키워드별 대표 후보 — 순수 함수(시험 대상). 숫자는 **구체 상품 하나**의 것만 쓴다(키워드 평균으로 만들지 않는다).
 * SKU 행은 #17 과 같은 buildSkuList, 초안은 초안 화면과 같은 listRow·draftSaleOf 결과를 받아 옮겨 담기만 한다(다시 계산하지 않는다).
 */

/** SKU 행 → 후보. 매입가 = 원가 + 셀러 부담 배송비(초안 supplyCost 와 같은 정의). 원가 미확인이면 null */
export function candidateFromSku(r: SkuListRow): KeywordCandidate {
  return {
    source: "sku",
    id: r.id,
    title: r.title,
    cost: r.costConfirmed ? r.cost + r.shipBorne : null,
    sellPrice: r.sellPrice,
    marginUnit: r.marginUnit,
    marginRate: r.marginRate,
    judgement: r.judge.judgement,
    basisLabel: r.judge.basisLabel,
    reason: r.judge.reason,
    path: `/sourcing/sku/${r.origin}/${encodeURIComponent(r.no)}?keyword=${encodeURIComponent(r.keyword)}`,
    draftStatus: r.draft?.status ?? null,
  };
}

/**
 * 초안 → 후보. 1개당 남는 돈 = 판매가(초안 권장가 price.mid) × 마진율 — 초안 판정(judgeDraftSale)이 판매가를 price.mid 로 두고
 * calcMargin 을 돌린 결과의 margin/sellPrice 가 marginRate 라 곱하면 그 margin 이다. 마진율이 없으면(판매가 미상) null.
 */
export function candidateFromDraft(row: DraftListRow, sale: DraftSaleView): KeywordCandidate {
  const unit = row.marginRate === null ? null : Math.round(sale.price * row.marginRate);
  return {
    source: "draft",
    id: row.id,
    title: row.title,
    cost: sale.realCost,
    sellPrice: sale.basis === "unknown" ? null : sale.price,
    marginUnit: unit,
    marginRate: row.marginRate,
    judgement: sale.judgement,
    basisLabel: sale.basisLabel,
    reason: sale.reason,
    path: `/review/${encodeURIComponent(row.id)}`,
    draftStatus: row.status,
  };
}

/** 초안 id("supply:7105537@2026-10-09")·SKU id("supply:7105537") → 공급 상품 열쇠. 초안은 공급처 이름으로 시장을 정한다 */
export function supplyKeyOfDraft(row: Pick<DraftListRow, "supplySource" | "supplyNo">): string {
  const origin = row.supplySource === "도매꾹" ? "dome" : row.supplySource === "도매매" ? "supply" : row.supplySource;
  return `${origin}:${row.supplyNo}`;
}

const RANK: Readonly<Record<SaleJudgement, number>> = { 추천: 0, 비추천: 1, "판단 보류": 2 };

/** 후보 순서 — 추천 → 비추천 → 판단 보류, 같은 판정 안에서는 1개당 남는 돈 큰 순(모르면 뒤), 같으면 초안 먼저. 음수 = a 가 앞 */
export function compareCandidates(a: KeywordCandidate, b: KeywordCandidate): number {
  const byJudge = RANK[a.judgement] - RANK[b.judgement];
  if (byJudge !== 0) return byJudge;
  const ua = a.marginUnit ?? -Infinity;
  const ub = b.marginUnit ?? -Infinity;
  if (ua !== ub) return ua > ub ? -1 : 1;
  if (a.source !== b.source) return a.source === "draft" ? -1 : 1;
  return 0;
}

/** 대표 후보 고르기 — compareCandidates 첫째(같으면 먼저 온 것) */
export function pickBest(list: readonly KeywordCandidate[]): KeywordCandidate | null {
  let best: KeywordCandidate | null = null;
  for (const c of list) if (best === null || compareCandidates(c, best) < 0) best = c;
  return best;
}

/** 키워드 펼침에 싣는 상품 수 상한 — 나머지는 후보 SKU 화면에서 본다 */
export const KEYWORD_ITEMS_MAX = 10;

/**
 * 키워드별 요약. 같은 공급 상품이 SKU·초안 둘 다면 초안을 쓴다. drafts 는 (행, 판정) 짝 — 열쇠는 supplyKeyOfDraft.
 * 결과 순서 = 키워드 가나다(화면이 키워드로 찾아 붙인다).
 */
export function summarizeKeywordEconomics(
  skus: readonly SkuListRow[],
  drafts: readonly { row: DraftListRow; sale: DraftSaleView }[],
): KeywordEconomics[] {
  const byKeyword = new Map<string, Map<string, KeywordCandidate>>();
  const bucket = (kw: string) => {
    let m = byKeyword.get(kw);
    if (!m) byKeyword.set(kw, (m = new Map()));
    return m;
  };
  for (const d of drafts) {
    const key = supplyKeyOfDraft(d.row);
    const m = bucket(d.row.keyword);
    const prev = m.get(key);
    // 같은 상품의 초안이 여럿이면(날짜별) 더 나은 판정·더 큰 남는 돈 쪽
    const next = candidateFromDraft(d.row, d.sale);
    if (!prev || pickBest([prev, next]) === next) m.set(key, next);
  }
  for (const s of skus) {
    const m = bucket(s.keyword);
    if (m.get(s.id)?.source === "draft") continue;
    m.set(s.id, candidateFromSku(s));
  }
  const out: KeywordEconomics[] = [];
  for (const [keyword, m] of byKeyword) {
    const list = [...m.values()].sort(compareCandidates);
    const best = list[0];
    if (best === undefined) continue;
    out.push({
      keyword,
      candidates: list.length,
      recommended: list.filter((c) => c.judgement === "추천").length,
      below: list.filter((c) => c.judgement === "비추천").length,
      unpriced: list.filter((c) => c.judgement === "판단 보류").length,
      best,
      items: list.slice(0, KEYWORD_ITEMS_MAX),
    });
  }
  return out.sort((a, b) => a.keyword.localeCompare(b.keyword, "ko"));
}
