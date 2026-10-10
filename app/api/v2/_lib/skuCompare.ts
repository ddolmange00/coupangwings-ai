import type { OverseasAlt, OverseasPlatform, OverseasSku } from "@/ui/src/lib/api/contract/skus";
import { calcMargin } from "../../../../lib/margin.ts";
import { SOURCE_LABEL, type MultiSourcePayload, type SourceItem } from "../../../../lib/multiSource.ts";
import { assessOverseasOpportunity, type DomesticSameEvidence, type OverseasAssessOptions } from "../../../../lib/overseasOpportunity.ts";
import { PRODUCT_MARGIN_POLICY } from "../../../../lib/sourcingPolicy.ts";
import { legalJudgement } from "./keywordDetail.ts";

/**
 * S5 #18b·#20 모양 — 순수 함수(시험 대상). I/O(크롤·Exa)는 라우트가 한다.
 * #18c(위탁·사입 비교)는 시장 근거 패널로 옮겼다 — app/api/v2/_lib/marketEvidence.ts supplySection.
 * 🔴 같은 판매가에 비춘다 — 경로마다 판매가를 따로 잡으면 비교가 아니다. 판매가를 모르면 손익분기만 비교한다.
 */

/** 옛 global-sourcing EnrichedItem(쓰는 칸만) */
export interface GlobalAltRaw {
  name: string;
  priceValue: number | null;
  currency: string | null;
  url: string | null;
  site: string | null;
  moq: string | null;
  krw: number | null;
  landedKrw: number | null;
  vatPrepay: number | null;
  dutyLabel: string | null;
  shippingMissing: boolean;
  landedReason: string | null;
}

export function siteLabel(it: { site: string | null; url: string | null }): string {
  const s = `${it.site ?? ""} ${it.url ?? ""}`.toLowerCase();
  if (s.includes("aliexpress")) return "AliExpress";
  if (s.includes("temu")) return "Temu";
  if (s.includes("1688")) return "1688";
  if (s.includes("alibaba")) return "Alibaba";
  return it.site || "해외";
}

/** 해외 대안 한 줄 — 같은 판매가에 수입원가(CIF+관세)를 비춘다. 🔴 국제배송 미표기면 원가는 하한(통과여도 자동 아님) */
export function altRowOf(it: GlobalAltRaw, salePrice: number | null): OverseasAlt {
  const minRate = PRODUCT_MARGIN_POLICY.minimumOverseas;
  const m =
    salePrice && salePrice > 0 && it.landedKrw && it.landedKrw > 0
      ? calcMargin({ sellPrice: salePrice, costPrice: it.landedKrw, shippingFee: 0, shippingBearer: "C" })
      : null;
  return {
    name: it.name,
    site: siteLabel(it),
    url: it.url,
    currency: it.currency,
    priceValue: it.priceValue,
    krw: it.krw,
    landedKrw: it.landedKrw,
    shippingMissing: it.shippingMissing,
    dutyLabel: it.dutyLabel,
    vatPrepay: it.vatPrepay,
    moq: it.moq,
    landedReason: it.landedReason,
    marginUnit: m ? m.margin : null,
    marginRate: m ? m.marginRate : null,
    pass: m ? m.marginRate >= minRate : null,
  };
}

export const OVERSEAS_PLATFORMS: readonly OverseasPlatform[] = ["1688", "temu", "aliexpress"];

/** `/api/v2/sourcing/overseas/{platform}/{id}[/market]` */
export function overseasFromPath(pathname: string): { ok: true; platform: OverseasPlatform; id: string } | { ok: false; reason: string } {
  const parts = pathname.split("/");
  const at = parts.indexOf("overseas");
  const platform = OVERSEAS_PLATFORMS.find((p) => p === parts[at + 1]);
  const raw = parts[at + 2];
  if (!platform) return { ok: false, reason: `해외 플랫폼은 ${OVERSEAS_PLATFORMS.join(" · ")} 중 하나입니다` };
  if (!raw) return { ok: false, reason: "상품 id 가 없습니다" };
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return { ok: false, reason: "상품 id 를 읽지 못했습니다" };
  }
  if (id.length > 200) return { ok: false, reason: "상품 id 가 너무 깁니다" };
  return { ok: true, platform, id };
}

/**
 * 운영자가 붙인 국내 동일상품(CP-28) — 쿼리 sameUrl·samePrice·sameReviews·sameShip·sameTitle. 주소·가격이 없으면 null.
 * 🔴 키워드 시세에서 고르지 않는다 — 사람이 같은 물건이라고 확인한 링크만 판매가 근거가 된다.
 */
export function sameFromQuery(q: URLSearchParams): DomesticSameEvidence | null {
  const url = q.get("sameUrl")?.trim() ?? "";
  const price = Number(q.get("samePrice"));
  if (!/^https?:\/\//i.test(url) || !Number.isFinite(price) || price <= 0) return null;
  const num = (k: string) => {
    const raw = q.get(k);
    if (raw == null || raw.trim() === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  return { url: url.slice(0, 1000), price, reviewCount: num("sameReviews"), shippingFee: num("sameShip"), title: q.get("sameTitle")?.trim().slice(0, 200) || null };
}

export function overseasSkuOf(
  keyword: string,
  snap: { item: SourceItem; firstSeen: string; lastSeen: string },
  market: MultiSourcePayload | null,
  opts: OverseasAssessOptions = {},
): OverseasSku {
  const it = snap.item;
  const platform = OVERSEAS_PLATFORMS.find((p) => p === it.platform) ?? "aliexpress";
  const note = [it.retrievalLabel, it.freshnessNote].filter(Boolean).join(" · ");
  const legal = legalJudgement({ name: it.title, categoryPath: it.category ? [it.category] : [], keyword });
  return {
    platform,
    platformLabel: SOURCE_LABEL[it.platform] ?? it.platform,
    id: it.id,
    keyword,
    title: it.title,
    image: it.image || null,
    url: it.url || null,
    currency: it.currency,
    priceOriginal: it.priceMin,
    priceKrw: it.priceKrw ?? null,
    fxRate: it.fxRate ?? null,
    shippingOriginal: it.shippingPrice,
    moq: it.minOrderQty,
    seller: it.seller,
    rating: it.rating,
    reviewCount: it.reviewCount,
    salesText: it.salesText,
    firstSeen: snap.firstSeen,
    lastSeen: snap.lastSeen,
    sourceNote: note || null,
    market: market
      ? { collectedAt: market.collectedAt, sampleN: market.items.length, attempts: market.attempts.map((a) => ({ platform: a.platform, ok: a.ok, itemCount: a.itemCount, reason: a.reason })) }
      : null,
    // 국내 시세가 없어도 판정한다(CP-28 2단계) — 판매가 근거는 운영자가 붙인 국내 동일상품뿐이고 키워드 시세는 참고 분포다.
    //    시세 분포 칸(marketSampleN 0)은 화면이 "아직 조회 전"으로 보인다.
    opportunity: assessOverseasOpportunity(it, market?.items ?? [], opts),
    legal,
    // 해외 초안은 POST …/overseas/{platform}/{id}/draft(운영자 입력 폼) — 주소 이동이 아니라 화면의 [초안 만들기]. 법무 차단이면 사유만
    registerHref: null,
    registerDisabledReason: legal.blocked ? `법무 차단 — ${legal.summary}` : null,
  };
}
