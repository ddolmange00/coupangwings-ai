import { NextRequest } from "next/server";
import { dailySourcingState, startDailySourcing } from "@/lib/dailySourcing";

export const dynamic = "force-dynamic";

/**
 * 매일 소싱 실행 — 시작(POST)과 조회(GET)를 나눈다. 한 번에 수십 분이라 요청을 붙들지 않는다.
 * 호출자: /api/refresh 의 수집 완료 체인(자동) · scripts/run-daily-sourcing.mjs(관제 크론 보험) · 승인 대기 화면 버튼.
 */
export async function POST(req: NextRequest) {
  let body: {
    trigger?: string;
    force?: boolean;
    keywordLimit?: number;
    supplyFirstLimit?: number;
    take?: number;
    maxMinutes?: number;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const num = (v: unknown, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : undefined;
  const r = await startDailySourcing({
    trigger: typeof body.trigger === "string" && body.trigger.trim() ? body.trigger.trim().slice(0, 30) : "manual",
    force: Boolean(body.force),
    keywordLimit: num(body.keywordLimit, 1, 60),
    supplyFirstLimit: num(body.supplyFirstLimit, 0, 30),
    take: num(body.take, 1, 5),
    maxMinutes: num(body.maxMinutes, 5, 600),
  });
  return Response.json({ ...r, state: dailySourcingState() });
}

export async function GET() {
  return Response.json({ ok: true, state: dailySourcingState() });
}
