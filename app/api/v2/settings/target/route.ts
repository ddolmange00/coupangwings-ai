import type { NextRequest } from "next/server";
import type { SettingsRes } from "@/ui/src/lib/api/contract/settings";
import { writeSettings } from "@/lib/settings";
import { fail, logWrite, message, workerName } from "../../_lib/http";
import { parseTarget } from "../../_lib/settings";
import { settingsBody } from "../../_lib/settingsBody";

export const dynamic = "force-dynamic";

/** #59b 이번 달 목표 매출 — 🔴 주인 전용. 오타로 0원·1조원이 들어가지 않게 범위를 조인다(app/api/settings 와 같은 한도) */
export async function PUT(req: NextRequest) {
  let raw: { monthlyTarget?: unknown };
  try {
    raw = (await req.json()) as typeof raw;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseTarget(raw.monthlyTarget);
  if (!parsed.ok) return fail(parsed.reason, 400);
  try {
    writeSettings(parsed.value);
  } catch (error) {
    return fail(`저장하지 못했습니다 — ${message(error)}`, 500);
  }
  logWrite(await workerName(), "settings-target", null, `${parsed.value.toLocaleString("ko-KR")}원`);
  return Response.json({ ok: true, asOf: new Date().toISOString(), ...(await settingsBody()) } satisfies SettingsRes);
}
