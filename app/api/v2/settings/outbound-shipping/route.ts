import type { NextRequest } from "next/server";
import type { SettingsRes } from "@/ui/src/lib/api/contract/settings";
import { writeOutboundShippingFee } from "@/lib/settings";
import { fail, logWrite, message, workerName } from "../../_lib/http";
import { parseOutboundShippingFee } from "../../_lib/settings";
import { settingsBody } from "../../_lib/settingsBody";

export const dynamic = "force-dynamic";

/** #59c 사입 출고 택배비 — 🔴 주인 전용. 사입 상품을 고객에게 보내는 택배비(사입·위탁 비교·묶음 원가 lib/supplyCompare.ts). 0 ~ 100,000원 정수 */
export async function PUT(req: NextRequest) {
  let raw: { outboundShippingFee?: unknown };
  try {
    raw = (await req.json()) as typeof raw;
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseOutboundShippingFee(raw.outboundShippingFee);
  if (!parsed.ok) return fail(parsed.reason, 400);
  try {
    writeOutboundShippingFee(parsed.value);
  } catch (error) {
    return fail(`저장하지 못했습니다 — ${message(error)}`, 500);
  }
  logWrite(await workerName(), "settings-outbound-shipping", null, `${parsed.value.toLocaleString("ko-KR")}원`);
  return Response.json({ ok: true, asOf: new Date().toISOString(), ...(await settingsBody()) } satisfies SettingsRes);
}
