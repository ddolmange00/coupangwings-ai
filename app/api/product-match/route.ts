import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
import { supplyDetail } from "@/lib/domeggook";
import { purchaseCost } from "@/lib/margin";
import { shippingCostForSale } from "@/lib/supplyCompare";
import { readSettings } from "@/lib/settings";
import { shopItemsForProduct } from "@/lib/marketSearch";
import type { MarketSource } from "@/lib/marketSources";
import { dataPath } from "@/lib/paths";
import { evaluateProductMatch } from "@/lib/productMatch";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { persistProductMatchRow, todaySnapshotDate } from "@/lib/sourcingPipeline";

export const dynamic = "force-dynamic";

interface MatchOut {
  ok: boolean;
  verdict?: "matched" | "ambiguous" | "no_match";
  market_name?: string | null;
  market_price?: number | null;
  similarity?: number | null;
  margin?: number | null;
  margin_rate?: number | null;
  breakeven?: number | null;
  verdict_note?: string | null;
  market_source?: MarketSource;
  /** 대조 결과를 저장했는가 — 화면이 "다음 방문에도 유지"를 말할 근거 */
  persisted?: boolean;
  /** 저장 실패 사유. 🔴 저장 실패를 침묵으로 넘기지 않는다 */
  persistWarning?: string;
  reason?: string;
}

/** 쓰기 커넥션 — 화면용 커넥션은 readOnly 라 별도로 연다(lib/multiSourceCache.ts 와 같은 패턴) */
function openWritable(): DatabaseSync {
  const dbPath = dataPath("sourcing.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSourcingSchema(db);
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

export async function POST(req: NextRequest) {
  let body: {
    no?: string;
    name?: string;
    keyword?: string;
    market?: string;
    /** 호출자가 들고 있는 매입가 — 도매꾹 상세 조회가 실패했을 때만 목록가(원가 미확인)로 기록한다. 확정 원가로 쓰지 않는다 */
    cost?: number;
    shippingFee?: number;
    shippingBearer?: string;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const no = body.no?.trim();
  if (!no) return Response.json({ ok: false, reason: "no(상품번호)가 필요합니다" }, { status: 400 });
  const domeMarket = body.market === "dome" ? "dome" : "supply";

  // 🔴 원가 출처는 서버가 스스로 정한다 — 도매꾹 상세 → lib/margin.ts purchaseCost 로 확정한 값만 detail.
  //    호출자 본문의 cost 를 확정 원가로 믿으면 임의 값이 확정 원가·마진으로 저장된다.
  //    상세를 못 읽거나 원가를 못 정하면 본문 cost 는 목록가(원가 미확인)로만 남는다 — 마진은 싣지 않는다.
  const detail = await supplyDetail(no, domeMarket);
  let cost: { price: number; shippingFee: number; shippingBearer: string; source: "detail" | "list"; note: string | null };
  const listCost = {
    price: Number(body.cost),
    shippingFee: Number(body.shippingFee) || 0,
    shippingBearer: body.shippingBearer === "P" ? "P" : "C",
    source: "list" as const,
  };
  if (!detail.ok) {
    cost = { ...listCost, note: `원가 미확인 — 도매꾹 상세 조회 실패: ${detail.reason}` };
  } else {
    const bought = purchaseCost(detail.data, domeMarket);
    const ship = shippingCostForSale(detail.data, domeMarket, readSettings().outboundShippingFee);
    cost = bought.ok && ship.ok
      ? { price: bought.cost, shippingFee: ship.fee, shippingBearer: ship.bearer, source: "detail", note: ship.note }
      : { ...listCost, note: !bought.ok ? bought.reason : !ship.ok ? ship.reason : null };
  }
  // 상품명도 상세 원제목이 우선이다(화면이 들고 있는 값보다) — 상세를 못 읽었을 때만 본문 값
  const name = (detail.ok ? detail.data.title.trim() : "") || body.name?.trim() || body.keyword?.trim();
  if (!name) {
    return Response.json(
      { ok: false, reason: detail.ok ? "대조할 상품명이 없습니다" : `대조할 상품명이 없습니다 — 도매꾹 상세 조회 실패: ${detail.reason}` },
      { status: detail.ok ? 400 : 502 },
    );
  }

  // 제목 원문이 아니라 검색어 사다리(정제 전체 → 핵심 토큰)로 찾는다 — 실측상 원문은 0건이 잦다.
  // 유사도 판정(evaluateProductMatch)은 계속 원제목으로 한다.
  const result = await shopItemsForProduct(name, 30);
  if (!result.ok) {
    return Response.json({
      ok: false,
      reason: `시장가 상품 대조 실패${result.status ? ` (${result.status})` : ""} — ${result.reason}`,
    } satisfies MatchOut);
  }
  const match = evaluateProductMatch(name, result.data.items, {
    cost: cost.price,
    shippingFee: cost.shippingFee,
    shippingBearer: cost.shippingBearer,
  }, body.keyword?.trim());
  // 목록가 = 마진 없음(저장 함수와 같은 계약) — 원가 미확인 원가로 낸 마진·손익분기는 응답에도 싣지 않고 사유를 붙인다
  const confirmedCost = cost.source === "detail";
  const verdictNote = `${match.note}${cost.note ? ` · ${cost.note}` : ""}`;

  // 🔴 대조 결과를 남긴다 — 저장이 없으면 새로고침 한 번에 사라지고, 키워드 상세의
  //    상품단위 비교표는 영원히 "매칭 대기"로 남는다(대표님 실사용 지적).
  //    배치 파이프라인과 **같은 함수**로 쓴다(SQL 이원화 금지).
  let persisted = false;
  let persistWarning: string | undefined;
  if (Number.isFinite(cost.price) && cost.price > 0) {
    let db: DatabaseSync | null = null;
    try {
      db = openWritable();
      const saved = persistProductMatchRow(db, {
        matchedDate: todaySnapshotDate(),
        // 키워드 문맥이 없으면 상품명이 곧 대조 기준어다 — 없는 키워드를 지어내지 않는다
        keyword: body.keyword?.trim() || name,
        domeNo: no,
        domeMarket,
        domeName: name,
        domePrice: Math.round(cost.price),
        deliFee: cost.shippingFee,
        deliWho: cost.shippingBearer,
        marketSource: result.data.source,
        marketName: match.marketName,
        marketPrice: match.marketPrice,
        similarity: match.similarity,
        verdict: match.verdict,
        verdictNote,
        breakeven: match.breakeven,
        margin: match.margin,
        marginRate: match.marginRate,
        costSource: cost.source,
        // 단건 대조(evaluateProductMatch)는 같은 종류 상품군 밴드를 만들지 않는다 — 판매가 예측 없음(저장 함수가 기존 예측을 둔다)
        predictedPrice: null,
        predictedN: null,
        predictedSamples: null,
        predictedSoldN: null,
        marketLink: match.marketLink,
        marketMall: match.marketMall,
        marketShippingFee: match.marketShippingFee,
        marketReviewCount: match.marketReviewCount,
      });
      persisted = true;
      if (saved.keptConfirmedCost) {
        persistWarning = `오늘 도매꾹 상세로 확정한 원가의 대조 결과가 이미 있어 그 원가·판정·마진을 유지했습니다 — 이번 대조는 ${cost.note}`;
      }
      // 🔴 /sourcing 요약은 프로세스 수명 캐시라 무효화하지 않으면 방금 쓴 행을 영영 못 본다
      //    (lib/coupangCache.ts — TTL 없음, invalidate 와 프로세스 종료뿐).
      invalidate("sourcing");
    } catch (error) {
      persistWarning = `대조는 했지만 저장하지 못했습니다 — ${String(error)}`;
    } finally {
      db?.close();
    }
  } else {
    persistWarning = `매입가를 모르는 대조라 저장하지 않았습니다 — ${cost.note ?? "원가 없이는 마진·손익분기가 빈 행이 됩니다"}`;
  }

  return Response.json({
    ok: true,
    verdict: match.verdict,
    market_name: match.marketName,
    market_price: match.marketPrice,
    similarity: match.similarity,
    margin: confirmedCost ? match.margin : null,
    margin_rate: confirmedCost ? match.marginRate : null,
    breakeven: confirmedCost ? match.breakeven : null,
    verdict_note: verdictNote,
    market_source: result.data.source,
    persisted,
    persistWarning,
  } satisfies MatchOut);
}
