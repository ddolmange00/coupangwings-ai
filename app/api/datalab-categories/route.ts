import { NextRequest } from "next/server";
import { categoryContext } from "@/lib/datalabCrawl";

export const dynamic = "force-dynamic";

/** 네이버 쇼핑의 실제 분야 계보. 말단에서는 같은 부모의 관련 분야를 함께 돌려준다. */
export async function GET(req: NextRequest) {
  const cid = req.nextUrl.searchParams.get("cid")?.trim() || "0";
  const result = await categoryContext(cid);
  if (!result.ok) {
    return Response.json({ ok: false, reason: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true, ...result.data });
}
