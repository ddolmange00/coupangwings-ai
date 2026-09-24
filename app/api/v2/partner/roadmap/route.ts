import type { NextRequest } from "next/server";
import type { RoadmapRes } from "@/ui/src/lib/api/contract/partner";
import { readGrowth, writeGrowth } from "@/lib/growth";
import { ALL_ITEM_IDS } from "@/lib/roadmap";
import { fail, logWrite, message, workerName } from "../../_lib/http";
import { roadmapOf } from "../../_lib/partner";

export const dynamic = "force-dynamic";

const body = (g: { checked: Record<string, boolean>; updatedAt: string | null }): RoadmapRes => ({ ok: true, asOf: new Date().toISOString(), updatedAt: g.updatedAt, ...roadmapOf(g.checked) });

/** #55 성장 로드맵 */
export async function GET() {
  try {
    return Response.json(body(readGrowth()));
  } catch (error) {
    return fail(`로드맵을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}

/** #55 체크 — 모르는 항목은 거절(상담 맥락 오염 방지) */
export async function PUT(req: NextRequest) {
  let b: { id?: unknown; value?: unknown };
  try {
    b = (await req.json()) as typeof b;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const id = typeof b.id === "string" ? b.id.trim() : "";
  if (!ALL_ITEM_IDS.includes(id)) return fail(`알 수 없는 항목입니다 — ${id || "(없음)"}`, 400);
  if (typeof b.value !== "boolean") return fail("value 는 true·false 여야 합니다", 400);
  try {
    const g = writeGrowth(id, b.value);
    logWrite(await workerName(), "roadmap-check", id, b.value ? "완료" : "해제");
    return Response.json(body(g));
  } catch (error) {
    return fail(`저장하지 못했습니다 — ${message(error)}`, 500);
  }
}
