import { NextRequest } from "next/server";
import type { TrialRes } from "@/ui/src/lib/api/contract/setup";
import { GET as legacyResolve } from "@/app/api/products/resolve/route";
import { AUTO_CRITERIA, normalizeCriteria } from "@/lib/criteria";
import type { ProductCandidate } from "@/lib/productResolve";
import { readSettings } from "@/lib/settings";
import { fail, message } from "../../../_lib/http";
import { criteriaParam, trialOf } from "../../../_lib/setup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * #22 조건 시험 — 키워드 1개 후보(옛 products/resolve, minMarginRate=0 — 조건을 움직여도 추천가가 흔들리지 않게)에
 * 지금 만지는 조건을 비춘다. 저장하지 않는다. 같은 키워드 후보는 10분 들고 있어 조건만 바꿔 부르면 도매꾹을 다시 부르지 않는다.
 */
const TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; rows: ProductCandidate[] }>();

async function candidates(req: NextRequest, keyword: string): Promise<{ ok: true; rows: ProductCandidate[]; at: number } | { ok: false; reason: string }> {
  const hit = cache.get(keyword);
  if (hit && Date.now() - hit.at < TTL_MS) return { ok: true, rows: hit.rows, at: hit.at };
  const url = new URL(req.nextUrl.toString());
  url.pathname = "/api/products/resolve";
  url.search = new URLSearchParams({ keyword, minMarginRate: "0" }).toString();
  const res = await legacyResolve(new NextRequest(url));
  const j = (await res.json()) as { ok: boolean; reason?: string; rows?: ProductCandidate[] };
  if (!j.ok) return { ok: false, reason: j.reason ?? `후보를 가져오지 못했습니다 — HTTP ${res.status}` };
  const entry = { at: Date.now(), rows: j.rows ?? [] };
  cache.set(keyword, entry);
  if (cache.size > 40) cache.delete(cache.keys().next().value as string);
  return { ok: true, ...entry };
}

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim() ?? "";
  if (!keyword) return fail("시험할 키워드가 필요합니다", 400);
  if ([...keyword].length > 40) return fail("키워드는 40자 이하여야 합니다", 400);
  const raw = criteriaParam(req.nextUrl.searchParams.get("criteria"));
  if (raw === undefined) return fail("criteria 가 JSON 이 아닙니다", 400);
  const criteria = normalizeCriteria(raw ?? readSettings().autoCriteria, AUTO_CRITERIA);
  try {
    const got = await candidates(req, keyword);
    if (!got.ok) return fail(got.reason, 502);
    return Response.json({ ok: true, asOf: new Date().toISOString(), keyword, cachedAt: new Date(got.at).toISOString(), ...trialOf(got.rows, criteria) } satisfies TrialRes);
  } catch (error) {
    return fail(`조건 시험에 실패했습니다 — ${message(error)}`, 500);
  }
}
