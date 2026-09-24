import type { NextRequest } from "next/server";
import type { SalesRes } from "@/ui/src/lib/api/contract/results";
import { loadOpsScreen, type OpsGroupBy, type OpsPeriod } from "@/lib/opsLedger";
import { fail, message } from "../../_lib/http";

export const dynamic = "force-dynamic";

const PERIODS: readonly OpsPeriod[] = ["week", "month"];
const GROUPS: readonly OpsGroupBy[] = ["top", "mid", "keyword", "mode", "product"];

/** #49 판매 기록 — 운영 원장 집계(loadOpsScreen, 읽기 전용). 한 번도 적재 안 했으면 runs null */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const period = PERIODS.find((p) => p === (sp.get("period") ?? "week"));
  const groupBy = GROUPS.find((g) => g === (sp.get("group") ?? "top"));
  if (!period || !groupBy) return fail("period 는 week·month, group 은 top·mid·keyword·mode·product 중 하나", 400);
  const at = sp.get("at")?.trim() || null;
  if (at && !/^\d{4}-\d{2}(-\d{2})?$/.test(at)) return fail(`기간 키 형식이 아닙니다 — ${at}`, 400);
  try {
    const screen = loadOpsScreen({ period, groupBy, at });
    return Response.json({ ok: true, asOf: new Date().toISOString(), ...screen } satisfies SalesRes);
  } catch (error) {
    return fail(`판매 기록을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}
