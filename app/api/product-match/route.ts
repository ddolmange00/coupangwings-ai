import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { invalidate } from "@/lib/coupangCache";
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
  const name = body.name?.trim() || body.keyword?.trim();
  if (!no) return Response.json({ ok: false, reason: "no(상품번호)가 필요합니다" }, { status: 400 });
  if (!name) return Response.json({ ok: false, reason: "대조할 상품명이 없습니다" }, { status: 400 });

  // 제목 원문이 아니라 검색어 사다리(정제 전체 → 핵심 토큰)로 찾는다 — 실측상 원문은 0건이 잦다.
  // 유사도 판정(evaluateProductMatch)은 계속 원제목으로 한다.
  const result = await shopItemsForProduct(name, 30);
  if (!result.ok) {
    return Response.json({
      ok: false,
      reason: `시장가 상품 대조 실패${result.status ? ` (${result.status})` : ""} — ${result.reason}`,
    } satisfies MatchOut);
  }
  const cost = Number(body.cost);
  const shippingFee = Number(body.shippingFee) || 0;
  const shippingBearer = body.shippingBearer === "P" ? "P" : "C";
  const match = evaluateProductMatch(name, result.data.items, {
    cost,
    shippingFee,
    shippingBearer,
  });

  // 🔴 대조 결과를 남긴다 — 저장이 없으면 새로고침 한 번에 사라지고, 키워드 상세의
  //    상품단위 비교표는 영원히 "매칭 대기"로 남는다(대표님 실사용 지적).
  //    배치 파이프라인과 **같은 함수**로 쓴다(SQL 이원화 금지).
  let persisted = false;
  let persistWarning: string | undefined;
  if (Number.isFinite(cost) && cost > 0) {
    let db: DatabaseSync | null = null;
    try {
      db = openWritable();
      persistProductMatchRow(db, {
        matchedDate: todaySnapshotDate(),
        // 키워드 문맥이 없으면 상품명이 곧 대조 기준어다 — 없는 키워드를 지어내지 않는다
        keyword: body.keyword?.trim() || name,
        domeNo: no,
        domeMarket: body.market === "dome" ? "dome" : "supply",
        domeName: name,
        domePrice: Math.round(cost),
        deliFee: shippingFee,
        deliWho: shippingBearer,
        marketSource: result.data.source,
        marketName: match.marketName,
        marketPrice: match.marketPrice,
        similarity: match.similarity,
        verdict: match.verdict,
        verdictNote: match.note,
        breakeven: match.breakeven,
        margin: match.margin,
        marginRate: match.marginRate,
      });
      persisted = true;
      // 🔴 /sourcing 요약은 프로세스 수명 캐시라 무효화하지 않으면 방금 쓴 행을 영영 못 본다
      //    (lib/coupangCache.ts — TTL 없음, invalidate 와 프로세스 종료뿐).
      invalidate("sourcing");
    } catch (error) {
      persistWarning = `대조는 했지만 저장하지 못했습니다 — ${String(error)}`;
    } finally {
      db?.close();
    }
  } else {
    persistWarning = "매입가를 모르는 대조라 저장하지 않았습니다 — 원가 없이는 마진·손익분기가 빈 행이 됩니다";
  }

  return Response.json({
    ok: true,
    verdict: match.verdict,
    market_name: match.marketName,
    market_price: match.marketPrice,
    similarity: match.similarity,
    margin: match.margin,
    margin_rate: match.marginRate,
    breakeven: match.breakeven,
    verdict_note: match.note,
    market_source: result.data.source,
    persisted,
    persistWarning,
  } satisfies MatchOut);
}
