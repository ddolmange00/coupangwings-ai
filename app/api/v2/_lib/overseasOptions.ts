import { keywordCategoryFee } from "../../../../lib/fees.ts";
import { cachedFxTable, fxTable } from "../../../../lib/fx.ts";
import { MAX_FEE_CHOICE, type FeeChoice } from "../../../../lib/margin.ts";
import type { OverseasAssessOptions } from "../../../../lib/overseasOpportunity.ts";
import { openReadOnly } from "./http.ts";
import { sameFromQuery } from "./skuCompare.ts";

/**
 * 해외 SKU 판정 재료(CP-28) — 라우트가 모은다(I/O). 판정 자체는 lib/overseasOpportunity.ts(순수).
 *   fee     키워드의 쿠팡 카테고리 추천 → 수수료표(lib/fees.ts keywordCategoryFee). DB 가 없으면 상한
 *   usdKrw  소액면세(USD) 판정용 — GET 은 이미 받아 둔 환율표만(외부 호출 0), POST 는 없으면 조회(lib/fx.ts 일 1회 캐시)
 *   same    운영자가 붙인 국내 동일상품(쿼리 sameUrl·samePrice·sameReviews·sameShip·sameTitle)
 *   운영자 입력 원가 재료(쿼리, 원): platformShipping(현지 통화 — 판매처 배송비 확인값) · forwarderKrw · unitsPerOrder · taxBearer=seller · vatBasis=agency_fee ·
 *                                  orderQty · freightKrw · customsFeeKrw · inboundKrw · outboundShipKrw
 */
export async function overseasAssessOptions(keyword: string, q: URLSearchParams, network: boolean): Promise<OverseasAssessOptions> {
  let fee: FeeChoice = MAX_FEE_CHOICE;
  const db = openReadOnly();
  if (db) {
    try {
      fee = keywordCategoryFee(db, keyword);
    } finally {
      db.close();
    }
  }
  let table = cachedFxTable();
  if (!table && network) {
    const r = await fxTable();
    table = r.ok ? r.data : null;
  }
  const num = (k: string): number | null => {
    const raw = q.get(k);
    if (raw == null || raw.trim() === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  return {
    fee,
    same: sameFromQuery(q),
    usdKrw: table?.toKrw.USD ?? null,
    fxAsOf: table?.updatedAt ?? null,
    platformShipping: num("platformShipping"),
    proxy: {
      forwarderKrw: num("forwarderKrw"),
      unitsPerOrder: num("unitsPerOrder") ?? undefined,
      taxBearer: q.get("taxBearer") === "seller" ? "seller" : "customer",
      vatBasis: q.get("vatBasis") === "agency_fee" ? "agency_fee" : "full_sale",
    },
    stock: {
      orderQty: num("orderQty"),
      freightKrw: num("freightKrw"),
      customsFeeKrw: num("customsFeeKrw"),
      inboundKrw: num("inboundKrw"),
      outboundShipKrw: num("outboundShipKrw"),
    },
  };
}
