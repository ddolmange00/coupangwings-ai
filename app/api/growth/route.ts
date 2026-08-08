import { NextRequest } from "next/server";
import { readGrowth, writeGrowth } from "@/lib/growth";
import { ALL_ITEM_IDS } from "@/lib/roadmap";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ ok: true, ...readGrowth() });
}

export async function POST(req: NextRequest) {
  let body: { id?: string; value?: boolean };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const id = body.id?.trim();
  if (!id) return Response.json({ ok: false, reason: "id 가 필요합니다" }, { status: 400 });
  // 오타로 아무 키나 저장돼 상담 컨텍스트가 오염되는 것을 막는다
  if (!ALL_ITEM_IDS.includes(id)) {
    return Response.json({ ok: false, reason: `알 수 없는 항목 '${id}'` }, { status: 400 });
  }
  try {
    return Response.json({ ok: true, ...writeGrowth(id, Boolean(body.value)) });
  } catch (e) {
    return Response.json(
      { ok: false, reason: `저장 실패 — ${e instanceof Error ? e.message : String(e)}` },
      { status: 500 },
    );
  }
}
