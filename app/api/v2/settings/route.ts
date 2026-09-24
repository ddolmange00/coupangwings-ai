import type { SettingsRes } from "@/ui/src/lib/api/contract/settings";
import { fail, message } from "../_lib/http";
import { settingsBody } from "../_lib/settingsBody";

export const dynamic = "force-dynamic";

/** #58 연결·키 — 🔴 주인 전용(게이트웨이 403). 키는 "설정됨 · N자"만, 외부 호출 0 */
export async function GET() {
  try {
    return Response.json({ ok: true, asOf: new Date().toISOString(), ...(await settingsBody()) } satisfies SettingsRes);
  } catch (error) {
    return fail(`설정을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
