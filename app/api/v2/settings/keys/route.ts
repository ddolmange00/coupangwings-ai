import type { NextRequest } from "next/server";
import type { SettingsRes } from "@/ui/src/lib/api/contract/settings";
import { writeEnvValues } from "@/lib/env";
import { fail, logWrite, message, workerName } from "../../_lib/http";
import { KEY_LABEL, parseKeys } from "../../_lib/settings";
import { settingsBody } from "../../_lib/settingsBody";

export const dynamic = "force-dynamic";

/**
 * #59 키 저장 — 🔴 주인 전용. 허용 키만 · 빈칸은 그대로 · 지우기는 clear 로만.
 * 🔴 값은 응답·작업 기록 어디에도 남기지 않는다 — 기록은 "어떤 키를 바꿨나"만.
 */
export async function PUT(req: NextRequest) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseKeys(raw);
  if (!parsed.ok) return fail(parsed.reason, 400);
  try {
    writeEnvValues({ ...parsed.values, ...Object.fromEntries(parsed.clear.map((k) => [k, ""])) });
  } catch (error) {
    return fail(`저장하지 못했습니다 — ${message(error)}`, 500);
  }
  const names = [...Object.keys(parsed.values).map((k) => `${KEY_LABEL.get(k) ?? k} 바꿈`), ...parsed.clear.map((k) => `${KEY_LABEL.get(k) ?? k} 지움`)];
  logWrite(await workerName(), "settings-keys", null, names.join(" · "));
  return Response.json({ ok: true, asOf: new Date().toISOString(), ...(await settingsBody()) } satisfies SettingsRes);
}
