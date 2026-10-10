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
import { resolveProductDetail, resolveProducts, type ProductDetail } from "@/lib/productResolve";
import { realProductDeps } from "@/lib/sourcingDeps";
import { readSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/**
 * 자동 S급 추출 — 저장된 조건으로 돌린다.
 *
 * 🔴 시작(POST)과 조회(GET)를 나눈다. 목록 2초 + 상세 50초/건이라 한 요청으로 붙들면
 *    브라우저가 먼저 끊는다. 기존 수집(/api/refresh)과 같은 방식이다.
 */

/** 화면과 자동화가 **같은 조회 경로**를 쓴다 — 실제 묶음은 lib/sourcingDeps.ts 한 벌뿐이다. */
const deps = realProductDeps;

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
        // 판매 방식별 최소마진 — 위탁·사입 후보가 각자의 기준으로 추천가·등급을 받는다.
        minMarginRate: criteria.minMarginRate,
        minMarginRateDome: criteria.minMarginRateDome,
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
            minMarginRateDome: criteria.minMarginRateDome,
            sellPricePercentile: criteria.sellPricePercentile,
            adCvr: readSettings().adCvr ?? null,
          },
          d,
        );
        const progress = readRun(keyword);
        updateRun(keyword, { opened: (progress?.opened ?? 0) + 1 });
        return detail.ok ? detail.data : null;
      },
      { maxOpen },
    );

    const present = (p: ProductDetail) => ({
      id: p.id,
      title: p.title,
      grade: p.grade,
      score: p.score,
      cost: p.supply?.price ?? null,
      // 판매가·마진은 판정 단일 규칙(lib/margin.ts judgeSale → saleDecision)의 값 — 판매가 미상이면 최소마진가 임시값을 판매가로 싣지 않는다
      sellPrice: p.saleDecision.price,
      marginRate: p.saleDecision.margin?.marginRate ?? null,
      basis: p.sale?.basis ?? p.saleDecision.basisLabel,
      pricingMode: p.saleDecision.basis === "same" ? "exact" as const : p.saleDecision.basis === "predicted" ? "new_listing" as const : null,
      pricingViability: p.suggested?.viability ?? null,
      marketMedian: p.suggested?.marketEvidence?.median ?? null,
      marketP75: p.suggested?.marketEvidence?.p75 ?? null,
      marketSampleN: p.suggested?.marketEvidence?.sampleN ?? null,
      soldSampleN: p.suggested?.marketEvidence?.soldSamples ?? null,
      image: p.listing?.image ?? null,
      marketImage: p.competition?.image ?? null,
      sellerCount: p.competition?.sellerCount ?? null,
      url: p.supply?.url ?? "",
    });
    const result: ExtractionOutcome = {
      picked: outcome.picked.map(present),
      newListings: outcome.newListings.map(present),
      watch: outcome.watch,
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
