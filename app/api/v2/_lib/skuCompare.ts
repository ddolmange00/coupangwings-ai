import type { CompareRow, OverseasAlt, OverseasPlatform, OverseasSku } from "@/ui/src/lib/api/contract/skus";
import { calcMargin } from "../../../../lib/margin.ts";
import { SOURCE_LABEL, type MultiSourcePayload, type SourceItem } from "../../../../lib/multiSource.ts";
import { assessOverseasOpportunity } from "../../../../lib/overseasOpportunity.ts";
import { minMarginRateFor, PRODUCT_MARGIN_POLICY } from "../../../../lib/sourcingPolicy.ts";
import { legalJudgement } from "./keywordDetail.ts";

/**
 * S5 #18b·#18c·#20 모양 — 순수 함수(시험 대상). I/O(도매꾹·크롤·Exa)는 라우트가 한다.
 * 🔴 같은 판매가에 비춘다 — 경로마다 판매가를 따로 잡으면 비교가 아니다. 판매가를 모르면 손익분기만 비교한다.
 */

/** 옛 app/api/item 응답(쓰는 칸만) */
export interface LegacyItem {
  ok: boolean;
  reason?: string;
  name: string;
  /** lib/margin.ts purchaseCost 원가. 0 이면 costReason(원가 미확인) */
  cost: number;
  costReason?: string | null;
  tiers: { qty: number; price: number }[];
  shippingFee: number;
  shippingBearer: string;
  inventory: number;
  domeMoq: number;
  initialCapital: number;
  resaleMinimum: number;
  returnShippingFee: number;
  country: string | null;
  optionCount: number;
  imageReusable: boolean;
  model: string;
  modelUsable: boolean;
  certReason: string;
  categoryPath: string[];
  thumbOriginal: string;
  breakEven: number | null;
  difficulty: { label: string; factors: { reason: string }[] } | null;
}

export function compareRowOf(origin: "supply" | "dome", current: boolean, got: LegacyItem | { error: string }, salePrice: number | null): CompareRow {
  const via = origin === "dome" ? "사입" : "위탁";
  const minMarginRate = minMarginRateFor(origin);
  if ("error" in got || !got.ok || !(got.cost > 0)) {
    const reason = "error" in got ? got.error : (got.reason ?? got.costReason ?? "이 시장에 없는 상품입니다");
    return { via, origin, available: false, reason, cost: null, moq: null, initialCapital: null, tiers: [], shippingFee: null, shippingBearer: null, inventory: null, breakEven: null, marginUnit: null, marginRate: null, minMarginRate, pass: null, current };
  }
  const m =
    salePrice && salePrice > 0
      ? calcMargin({ sellPrice: salePrice, costPrice: got.cost, shippingFee: got.shippingFee, shippingBearer: got.shippingBearer === "P" ? "P" : "C", returnFee: got.returnShippingFee, returnRate: 0 })
      : null;
  return {
    via,
    origin,
    available: true,
    reason: got.inventory <= 0 ? `재고 ${got.inventory} — 품절` : null,
    cost: got.cost,
    moq: origin === "dome" ? got.domeMoq : null,
    initialCapital: origin === "dome" ? got.initialCapital : null,
    tiers: got.tiers ?? [],
    shippingFee: got.shippingFee,
    shippingBearer: got.shippingBearer,
    inventory: got.inventory,
    breakEven: got.breakEven,
    marginUnit: m ? m.margin : null,
    marginRate: m ? m.marginRate : null,
    minMarginRate,
    pass: m ? m.marginRate >= minMarginRate : null,
    current,
  };
}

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

export function overseasSkuOf(
  keyword: string,
  snap: { item: SourceItem; firstSeen: string; lastSeen: string },
  market: MultiSourcePayload | null,
): OverseasSku {
  const it = snap.item;
  const platform = OVERSEAS_PLATFORMS.find((p) => p === it.platform) ?? "aliexpress";
  const note = [it.retrievalLabel, it.freshnessNote].filter(Boolean).join(" · ");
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
    opportunity: market ? assessOverseasOpportunity(it, market.items) : null,
    legal: legalJudgement({ name: it.title, categoryPath: it.category ? [it.category] : [], keyword }),
    // 해외 SKU 초안·등록은 2단계 — 버튼 자리만 두고 사유를 보인다(도매 초안 경로 /api/v2/drafts/from-sku 는 supply·dome 만 받는다)
    registerHref: null,
    registerDisabledReason: "해외 상품 등록은 2단계 작업입니다 — 지금은 국내 도매(위탁·사입) 상품만 초안을 만들 수 있습니다",
  };
}
