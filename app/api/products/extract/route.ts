import { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import { dataPath } from "@/lib/paths";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { extractTopProducts } from "@/lib/criteria";
import { loadCriteria } from "@/lib/criteriaStore";
import {
  finishRun,
  isRunning,
  readRun,
  startRun,
  updateRun,
  type ExtractionOutcome,
} from "@/lib/extractionRun";
import {
  resolveProductDetail,
  resolveProducts,
  type ProductDetail,
  type ProductDetailDeps,
} from "@/lib/productResolve";
import { searchSupply, supplyDetail } from "@/lib/domeggook";
import { productOffers, shopItems, shopItemsForProduct } from "@/lib/marketSearch";
import { searchGlobal } from "@/lib/exa";
import { compareProductImages } from "@/lib/imageMatch";
import { fxTable, toKrw } from "@/lib/fx";
import { landedCost } from "@/lib/importCost";
import { TTL, withCache } from "@/lib/cache";

export const dynamic = "force-dynamic";

/**
 * 자동 S급 추출 — 저장된 조건으로 돌린다.
 *
 * 🔴 시작(POST)과 조회(GET)를 나눈다. 목록 2초 + 상세 50초/건이라 한 요청으로 붙들면
 *    브라우저가 먼저 끊는다. 기존 수집(/api/refresh)과 같은 방식이다.
 */

/** 화면과 자동화가 **같은 조회 경로**를 쓴다 — 여기서 갈라지면 결과가 서로 다르다. */
function deps(): ProductDetailDeps {
  return {
    searchSupply: async (keyword, market, size) => {
      const r = await searchSupply(keyword, market, size);
      if (!r.ok) return r;
      return {
        ok: true,
        data: {
          totalCount: r.data.totalCount,
          items: r.data.items.map((i) => ({
            no: String(i.no),
            title: i.title,
            price: i.price,
            moq: i.unitQty ?? null,
            shipFee: i.shippingFee ?? null,
            shipBearer: i.shippingBearer ?? null,
            url: i.url ?? null,
          })),
        },
      };
    },
    /**
     * 🔴 시세용 **키워드 검색**. 제목 검색과 다른 질문이라 따로 부른다.
     *    결과가 키워드 단위라 상품마다 다시 안 부른다 — TTL 안에서 한 번이면 된다.
     */
    searchMarketByKeyword: async (keyword) => {
      const { value: r } = await withCache("market-keyword", keyword, TTL.marketSearch, () =>
        shopItems(keyword, 40),
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      return {
        ok: true,
        data: {
          source: r.data.source,
          items: r.data.items.map((i) => ({
            title: i.title,
            price: i.lowestPrice,
            link: i.link ?? null,
            productId: i.productId ?? null,
            rating: i.rating ?? null,
            reviewCount: i.reviewCount ?? null,
          })),
        },
      };
    },
    searchMarket: async (title, anchor) => {
      const { value: r } = await withCache("market-search", `${anchor}\n${title}`, TTL.marketSearch, () =>
        shopItemsForProduct(title, 20, undefined, anchor),
      );
      if (!r.ok) return { ok: false, reason: r.reason };
      return {
        ok: true,
        data: {
          source: r.data.source,
          items: r.data.items.map((i) => ({
            title: i.title,
            price: i.lowestPrice,
            link: i.link ?? null,
            productId: i.productId ?? null,
            // 별점·리뷰는 네이버 공급자만 준다. 없으면 null(모름)로 그대로 넘긴다.
            rating: i.rating ?? null,
            reviewCount: i.reviewCount ?? null,
          })),
        },
      };
    },
    fetchOffers: async (productId) => {
      const { value: r } = await withCache("offers", productId, TTL.offers, () => productOffers(productId));
      return r.ok ? { ok: true, data: r.data } : { ok: false, reason: r.reason };
    },
    compareImages: (supplyImage, marketImage) => compareProductImages(supplyImage, marketImage),
    searchOverseas: async (keyword) => {
      const { value: found } = await withCache("overseas", keyword, TTL.overseas, () => searchGlobal(keyword));
      if (!found.ok) return { ok: false, reason: found.reason };
      const table = await fxTable();
      const rate = table.ok ? table.data : null;
      return {
        ok: true,
        data: {
          query: found.data.chinaQuery ? `${found.data.query} · ${found.data.chinaQuery}` : found.data.query,
          translated: found.data.translated,
          translateNote: [found.data.translateNote, ...found.data.trackNotes].filter(Boolean).join(" · ") || null,
          items: found.data.items.slice(0, 6).map((item) => {
            const converted =
              rate && item.priceValue != null && item.currency ? toKrw(item.priceValue, item.currency, rate) : null;
            const landed =
              converted == null ? null : landedCost({ priceKrw: converted.krw, shippingKrw: null, hint: keyword });
            return {
              title: item.name,
              site: item.site ?? "해외",
              url: item.url ?? "",
              priceKrw: converted?.krw ?? null,
              landedKrw: landed?.ok ? landed.cost : null,
              shippingMissing: landed?.ok ? landed.shippingMissing : true,
            };
          }),
        },
      };
    },
    supplyDetail: async (no, market) => {
      const { value: r } = await withCache("supply-detail", `${market}:${no}`, TTL.supplyDetail, () =>
        supplyDetail(no, market),
      );
      return r.ok ? { ok: true, data: r.data } : { ok: false, reason: r.reason };
    },
    now: () => new Date(),
  };
}

async function run(keyword: string, maxOpen: number): Promise<void> {
  const criteria = loadCriteria("auto");
  const db = new DatabaseSync(dataPath("sourcing.db"));
  try {
    ensureSourcingSchema(db);
    const d = deps();
    const list = await resolveProducts(
      db,
      {
        keyword,
        limit: 30,
        minMarginRate: criteria.minMarginRate,
        sellPricePercentile: criteria.sellPricePercentile,
      },
      d,
    );
    if (!list.ok) {
      finishRun(keyword, { phase: "실패", reason: list.reason });
      return;
    }
    updateRun(keyword, { scanned: list.data.length, phase: "정밀 조회" });

    const outcome = await extractTopProducts<(typeof list.data)[number], ProductDetail>(
      list.data,
      criteria,
      async (candidate) => {
        updateRun(keyword, { current: candidate.title });
        const [origin, no] = candidate.id.split(":");
        const detail = await resolveProductDetail(
          db,
          {
            keyword,
            origin: origin as "supply" | "dome",
            no,
            minMarginRate: criteria.minMarginRate,
            sellPricePercentile: criteria.sellPricePercentile,
          },
          d,
        );
        const progress = readRun(keyword);
        updateRun(keyword, { opened: (progress?.opened ?? 0) + 1 });
        return detail.ok ? detail.data : null;
      },
      { maxOpen },
    );

    const result: ExtractionOutcome = {
      picked: outcome.picked.map((p) => ({
        id: p.id,
        title: p.title,
        grade: p.grade,
        score: p.score,
        cost: p.supply?.price ?? null,
        sellPrice: p.sale?.price ?? p.suggested?.price ?? null,
        marginRate: p.margin?.rate ?? p.suggested?.marginRate ?? null,
        basis: p.sale?.basis ?? null,
        image: p.listing?.image ?? null,
        marketImage: p.competition?.image ?? null,
        sellerCount: p.competition?.sellerCount ?? null,
        url: p.supply?.url ?? "",
      })),
      blockedBy: outcome.blockedBy,
      rejected: outcome.rejected,
      tookMs: outcome.tookMs,
      criteria,
    };
    finishRun(keyword, { phase: "완료", picked: outcome.picked.length, result });
  } catch (error) {
    finishRun(keyword, { phase: "실패", reason: error instanceof Error ? error.message : String(error) });
  } finally {
    db.close();
  }
}

export async function POST(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim() ?? "";
  if (!keyword) return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  // 🔴 같은 키워드를 겹쳐 돌리지 않는다 — 다나와 요청 간격이 있어 둘 다 느려질 뿐이다.
  if (isRunning(keyword)) {
    return Response.json({ ok: true, started: false, reason: "이미 돌고 있습니다", progress: readRun(keyword) });
  }
  const maxOpenRaw = Number(req.nextUrl.searchParams.get("maxOpen") ?? "");
  const maxOpen = Number.isFinite(maxOpenRaw) ? Math.min(20, Math.max(1, Math.round(maxOpenRaw))) : 5;

  const progress = startRun(keyword);
  // 응답을 붙들지 않는다 — 진행은 GET 으로 본다.
  void run(keyword, maxOpen);
  return Response.json({ ok: true, started: true, progress });
}

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim() ?? "";
  if (!keyword) return Response.json({ ok: false, reason: "keyword 가 필요합니다" }, { status: 400 });
  const progress = readRun(keyword);
  if (!progress) return Response.json({ ok: true, progress: null });
  return Response.json({ ok: true, progress });
}
