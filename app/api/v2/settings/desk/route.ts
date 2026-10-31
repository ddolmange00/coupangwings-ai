import type { NextRequest } from "next/server";
import { parseDeskPolicy, readSettings, writeDeskPolicy } from "@/lib/settings";
import { fail, funnelBlocked, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

function bodyOf() {
  const s = readSettings();
  return {
    shortlistLimit: s.shortlistLimit,
    minProfitWon: s.minProfitWon,
    undercutWon: s.undercutWon,
    priceFreshHours: s.priceFreshHours,
    minMarginRate: s.minMarginRate,
    llmProvider: s.llmProvider,
  };
}

/** 승인 대기 칸 수·최소이익·가격 창. 주인 전용(게이트웨이). */
export async function GET() {
  try {
    return Response.json({ ok: true, asOf: new Date().toISOString(), ...bodyOf() });
  } catch (error) {
    return fail(`설정을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}

export async function PUT(req: NextRequest) {
  const blocked = funnelBlocked(req);
  if (blocked) return blocked;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseDeskPolicy(raw);
  if (!parsed.ok) return fail(parsed.reason, 400);
  try {
    writeDeskPolicy(parsed.value);
  } catch (error) {
    return fail(`저장하지 못했습니다 — ${message(error)}`, 500);
  }
  logWrite(await workerName(), "settings-desk", null, JSON.stringify(parsed.value));
  return Response.json({ ok: true, asOf: new Date().toISOString(), ...bodyOf() });
}
