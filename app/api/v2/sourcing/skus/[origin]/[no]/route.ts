import { NextRequest } from "next/server";
import type { SkuDetail, SkuDetailRes } from "@/ui/src/lib/api/contract/skus";
import { GET as legacyItem } from "@/app/api/item/route";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH, productByNo } from "@/lib/db";
import { keywordCategoryFee } from "@/lib/fees";
import { MAX_FEE_CHOICE, type FeeChoice } from "@/lib/margin";
import { supplyPageUrl } from "@/lib/sourcingLinks";
import { judgeSale, saleView } from "@/lib/margin";
import { minMarginRateFor } from "@/lib/sourcingPolicy";
import { fail, message } from "../../../../_lib/http";
import { legalJudgement } from "../../../../_lib/keywordDetail";
import { registerHrefOf, skuFromPath, skuVerdictOf } from "../../../../_lib/skuDetail";
import { pickSkuMatches, skuMarketEvidence, skuSaleInputs } from "../../../../_lib/marketEvidence";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface LegacyItem {
  ok: boolean;
  reason?: string;
  name: string;
  cost: number;
  costBasis: string | null;
  costReason: string | null;
  costQty: number | null;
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
 * 🔴 도매꾹 최소 재판매가는 시장 근거가 아니다 — 판매 근거로 쓰지 않고 판매가 하한 규칙으로만 쓴다(lib/margin.ts judgeSale resaleMinimum).
 */
/** 읽기 전용으로 잠깐 열어 수수료만 고른다. DB 를 못 열면 상한(라벨에 사유) */
function feeFor(keyword: string | null, categoryPath: readonly string[] | null | undefined): FeeChoice {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(DB_PATH, { readOnly: true });
    return keywordCategoryFee(db, keyword ?? "", categoryPath ?? null);
  } catch (error) {
    return { ...MAX_FEE_CHOICE, label: `${MAX_FEE_CHOICE.label} (DB 읽기 실패 — ${error instanceof Error ? error.message : String(error)})` };
  } finally {
    db?.close();
  }
}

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
    const rows = stored.ok ? stored.data : [];
    const matches = rows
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
    // 동일상품 = 같은 상품으로 확인된 가장 최근 대조 · 판매가 예측 = 가장 최근 대조의 같은 종류 상품군 중앙값(배치 classifyMarket 밴드).
    // 매입 방식 비교(#18c)와 같은 고르기·같은 판정 입력(app/api/v2/_lib/marketEvidence.ts)
    const picked = pickSkuMatches(rows, origin);
    // 발견 키워드 — productByNo 가 keyword 열도 읽는다(KeywordProduct 타입에는 없는 열)
    const sameKeyword = (picked.same as { keyword?: string } | null)?.keyword || null;
    const minRate = minMarginRateFor(origin);
    // 판매수수료 — 야간 초안·SKU 목록과 같은 근거(키워드 쿠팡 경로 → 이 상품의 도매꾹 분류 → 상한)
    const fee = feeFor(keyword ?? sameKeyword, it.categoryPath);
    // 🔴 원가·판매가·판정은 목록(#17)·초안·등록 준비와 같은 함수(lib/margin.ts purchaseCost → judgeSale)
    const decision = judgeSale({
      fee,
      cost: it.cost > 0 ? it.cost : null,
      costNote: it.costReason,
      shippingFee: it.shippingFee,
      shippingBearer: it.shippingBearer,
      minMarginRate: minRate,
      ...skuSaleInputs(picked),
      // 공급사 최소 재판매가 — 판매가가 그보다 낮으면 비추천(초안·등록 준비와 같은 규칙). 0 = 미설정
      resaleMinimum: it.resaleMinimum > 0 ? it.resaleMinimum : null,
    });
    const judge = saleView(decision);
    const mk = decision.margin;
    const legal = legalJudgement({ name: it.name, categoryPath: it.categoryPath, origin: it.country ?? undefined, keyword: keyword ?? undefined });
    const verdict = skuVerdictOf({ legalBlocked: legal.blocked, judge, exact: decision.basis === "same" });
    // 🔴 규칙표를 못 읽으면(legal.reason) 판정을 못 한 것이다 — 초안 만들기(draftOne)·등록(create)이 막으므로 화면도 같은 판정으로 막는다
    const legalStop = legal.blocked
      ? `법무 차단 — ${legal.summary}`
      : legal.reason
        ? `법무 규칙표를 읽지 못함 — ${legal.reason} · 판정 전이라 초안 만들기·등록이 막힙니다`
        : null;
    const blockReason = legalStop ?? (!it.imageReusable ? "공급사가 상세이미지 외부 사용을 허용하지 않았습니다" : it.inventory <= 0 ? `도매 재고 ${it.inventory} — 품절` : null);
    const saleLabel = decision.basis === "unknown" && !matches.length ? `${decision.basisLabel} · 아직 시장가 대조 전` : decision.basisLabel;
    const sku: SkuDetail = {
      origin,
      no,
      title: it.name,
      image: it.thumbOriginal || null,
      keyword: keyword ?? sameKeyword,
      buyVia: origin === "dome" ? "사입" : "위탁",
      sourceUrl: supplyPageUrl(no, origin),
      cost: it.cost,
      costConfirmed: it.cost > 0,
      costNote: it.cost > 0 ? it.costBasis : it.costReason,
      costQty: it.costQty,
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
      sale: {
        basis: decision.basis === "same" ? "same" : decision.basis === "predicted" ? "band" : "none",
        price: decision.price,
        label: saleLabel,
      },
      marginUnit: mk ? mk.margin : null,
      marginRate: mk ? mk.marginRate : null,
      minMarginRate: minRate,
      vsMin: mk ? mk.marginRate - minRate : null,
      route: decision.basis === "same" ? "EXACT" : matches.length ? "신규등록" : null,
      verdict: verdict.verdict,
      verdictReason: verdict.reason,
      judge,
      matches,
      marketEvidence: skuMarketEvidence({ no, picked, decision, basisLabel: saleLabel }),
      legal,
      difficulty: it.difficulty ? { level: it.difficulty.label, reasons: it.difficulty.factors.map((f) => f.reason) } : null,
      certReason: it.certReason,
      // 등록 준비 = S8 초안 만들기(/review/new, 앱 안 경로). 🔴 비추천·보류·재고·이미지 사용권으로는 막지 않는다(대표님 2026-09-24) — 경고로만.
      //    법무 차단·규칙표 못 읽음만 주소를 비운다. 화면은 우회할 수 있다 — 초안 만들기(POST /api/v2/drafts/from-sku → lib/sourcingRun.ts draftOne)가
      //    같은 판정으로 다시 막고, 쿠팡 등록(app/api/products/create)이 법무·재판매가·재고·이미지 사용권을 마지막으로 막는다.
      registerHref: legalStop ? null : registerHrefOf(origin, no, keyword ?? sameKeyword, judge),
      registerDisabledReason: legalStop,
      blockReason,
    };
    return Response.json({ ok: true, asOf: new Date().toISOString(), sku } satisfies SkuDetailRes);
  } catch (error) {
    return fail(`SKU 상세를 만들지 못했습니다 — ${message(error)}`, 500);
  }
}
