import { NextRequest } from "next/server";
import { readSettings, writeSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** 목표 매출 한도 — 오타로 0원·1조원이 들어가 화면 산수가 무의미해지는 것을 막는다 */
const MIN = 100_000;
const MAX = 10_000_000_000;

export async function GET() {
  return Response.json({ ok: true, ...readSettings() });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const raw = (body as { monthlyTarget?: unknown })?.monthlyTarget;
  const n = typeof raw === "string" ? Number(raw.replace(/[,\s원]/g, "")) : Number(raw);

  if (!Number.isFinite(n)) {
    return Response.json({ ok: false, reason: "숫자를 입력하십시오" }, { status: 400 });
  }
  if (n < MIN || n > MAX) {
    return Response.json(
      {
        ok: false,
        reason: `${MIN.toLocaleString("ko-KR")}원 ~ ${MAX.toLocaleString("ko-KR")}원 사이여야 합니다`,
      },
      { status: 400 },
    );
  }

  try {
    const saved = writeSettings(n);
    return Response.json({ ok: true, ...saved });
  } catch (e) {
    // 저장 실패를 성공처럼 보여주지 않는다 — 다음에 열면 옛 값이 그대로일 것이다
    return Response.json(
      { ok: false, reason: `저장 실패 — ${e instanceof Error ? e.message : String(e)}` },
      { status: 500 },
    );
  }
}
