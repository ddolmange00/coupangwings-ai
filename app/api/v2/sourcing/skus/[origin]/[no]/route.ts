import { NextRequest } from "next/server";
import type { SkuDetail, SkuDetailRes } from "@/ui/src/lib/api/contract/skus";
import { GET as legacyItem } from "@/app/api/item/route";
import { productByNo } from "@/lib/db";
import { calcMargin } from "@/lib/margin";
import { minMarginRateFor } from "@/lib/sourcingPolicy";
import { fail, message } from "../../../../_lib/http";
import { legalJudgement } from "../../../../_lib/keywordDetail";
import { skuFromPath, skuVerdictOf } from "../../../../_lib/skuDetail";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface LegacyItem {
  ok: boolean;
  reason?: string;
  name: string;
  cost: number;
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

/**
 * #18 국내 도매 SKU 한 건 — 옛 app/api/item 라우트(도매꾹 상세 · 손익분기 · 난이도)를 그대로 부르고 광고비 항목은 버린다(C-8).
 * 판매 근거 = 저장된 상품단위 대조(같은 상품) → 없으면 근거 없음(손익분기만 + [시장가 대조]).
 * 🔴 도매꾹 최소 재판매가는 시장 근거가 아니다 — 판매 근거로 쓰지 않는다(참고로만).
 */
export async function GET(req: NextRequest) {
  const parsed = skuFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, parsed.status);
  const { origin, no } = parsed;
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim().slice(0, 100) || null;
  try {
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/item";
    url.search = new URLSearchParams({ no, market: origin, ...(keyword ? { keyword } : {}) }).toString();
    const res = await legacyItem(new NextRequest(url));
    const it = (await res.json()) as LegacyItem;
    if (!it.ok) return fail(it.reason ?? "도매꾹 조회 실패", 502);
    const stored = productByNo(no);
    const matches = (stored.ok ? stored.data : [])
      .filter((m) => (m.market === "dome" ? "dome" : "supply") === origin)
      .map((m) => ({
        source: m.market_source ?? null,
        title: m.market_name ?? null,
        price: m.market_price ?? null,
        similarity: m.similarity ?? null,
        verdict: m.verdict ?? "(미상)",
        note: m.verdict_note ?? null,
        date: m.matched_date ?? "",
        keyword: (m as { keyword?: string }).keyword ?? "",
      }));
    const same = matches.find((m) => m.verdict === "matched" && m.price !== null && m.price > 0) ?? null;
    const minRate = minMarginRateFor(origin);
    const mk = same && it.cost
      ? calcMargin({ sellPrice: same.price ?? 0, costPrice: it.cost, shippingFee: it.shippingFee, shippingBearer: it.shippingBearer === "P" ? "P" : "C", returnFee: it.returnShippingFee, returnRate: 0 })
      : null;
    const legal = legalJudgement({ name: it.name, categoryPath: it.categoryPath, origin: it.country ?? undefined, keyword: keyword ?? undefined });
    const verdict = skuVerdictOf({ legalBlocked: legal.blocked, marginRate: mk?.marginRate ?? null, minRate, exact: same !== null });
    const blockReason = legal.blocked ? `법무 차단 — ${legal.summary}` : !it.imageReusable ? "공급사가 상세이미지 외부 사용을 허용하지 않았습니다" : it.inventory <= 0 ? `도매 재고 ${it.inventory} — 품절` : null;
    const sku: SkuDetail = {
      origin,
      no,
      title: it.name,
      image: it.thumbOriginal || null,
      keyword: keyword ?? same?.keyword ?? null,
      buyVia: origin === "dome" ? "사입" : "위탁",
      sourceUrl: origin === "dome" ? `https://domeggook.com/${encodeURIComponent(no)}` : `https://domemedb.domeggook.com/index/item/supplyView.php?no=${encodeURIComponent(no)}`,
      cost: it.cost,
      tiers: it.tiers ?? [],
      moq: origin === "dome" ? it.domeMoq : null,
      initialCapital: origin === "dome" ? it.initialCapital : null,
      shippingFee: it.shippingFee,
      shippingBearer: it.shippingBearer,
      inventory: it.inventory,
      optionCount: it.optionCount,
      model: it.model || null,
      modelUsable: it.modelUsable,
      imageReusable: it.imageReusable,
      country: it.country ?? null,
      categoryPath: it.categoryPath ?? [],
      breakEven: it.breakEven,
      sale: same
        ? { basis: "same", price: same.price, label: `같은 상품 · ${same.source ?? "시장"} ${same.title ?? ""}${same.similarity !== null ? ` · 유사도 ${same.similarity.toFixed(2)}` : ""}`.trim() }
        : { basis: "none", price: null, label: matches.length ? "시장가 검색에 동일 상품 없음 — 신규등록이면 시세 밴드로 판단" : "아직 시장가 대조 전" },
      marginUnit: mk ? mk.margin : null,
      marginRate: mk ? mk.marginRate : null,
      minMarginRate: minRate,
      vsMin: mk ? mk.marginRate - minRate : null,
      route: same ? "EXACT" : matches.length ? "신규등록" : null,
      verdict: verdict.verdict,
      verdictReason: verdict.reason,
      matches,
      legal,
      difficulty: it.difficulty ? { level: it.difficulty.label, reasons: it.difficulty.factors.map((f) => f.reason) } : null,
      certReason: it.certReason,
      // 등록 준비 = S8 초안 만들기(/review/new, 앱 안 경로) — 옛 /products/new 직행 대신(검수한 것만 나간다)
      registerHref: blockReason
        ? null
        : `/review/new?${new URLSearchParams({ origin, no, ...((keyword ?? same?.keyword) ? { keyword: (keyword ?? same?.keyword) as string } : {}) }).toString()}`,
      blockReason,
    };
    return Response.json({ ok: true, asOf: new Date().toISOString(), sku } satisfies SkuDetailRes);
  } catch (error) {
    return fail(`SKU 상세를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
