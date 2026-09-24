import type { NextRequest } from "next/server";
import type { CriteriaRes, CriteriaSaveRes } from "@/ui/src/lib/api/contract/setup";
import { AUTO_CRITERIA, SEARCH_CRITERIA, normalizeCriteria } from "@/lib/criteria";
import { readSettings, writeCriteria } from "@/lib/settings";
import { fail, logWrite, message, openReadOnly, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";

/** 조건을 시험해 볼 키워드 — 도매 매물이 실제로 있는 것만(criteria/page.tsx:14-34 계승) */
function samples(): string[] {
  const db = openReadOnly();
  if (!db) return [];
  try {
    return (
      db
        .prepare(
          `SELECT keyword FROM supply_daily
           WHERE supply_count > 0 AND min_cost > 0
             AND snapshot_date = (SELECT MAX(snapshot_date) FROM supply_daily WHERE supply_count > 0)
           GROUP BY keyword ORDER BY supply_count DESC LIMIT 12`,
        )
        .all() as { keyword: string }[]
    ).map((r) => r.keyword);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/** #21 조건 두 벌 — 항상 함께 돌려준다(탭을 바꿀 때마다 다시 부르면 만지다 만 값이 날아간다) */
export async function GET() {
  try {
    const saved = readSettings();
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      auto: normalizeCriteria(saved.autoCriteria, AUTO_CRITERIA),
      search: normalizeCriteria(saved.searchCriteria, SEARCH_CRITERIA),
      defaults: { auto: AUTO_CRITERIA, search: SEARCH_CRITERIA },
      samples: samples(),
    } satisfies CriteriaRes);
  } catch (error) {
    return fail(`조건을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}

/** #21 한 벌 저장 — 받은 값을 그대로 쓰지 않고 기본값으로 메우고 범위를 조인 뒤 저장한다(서버 정규화 값을 되돌려준다) */
export async function PUT(req: NextRequest) {
  const profile = req.nextUrl.searchParams.get("profile");
  if (profile !== "auto" && profile !== "search") return fail("profile 은 auto 또는 search 여야 합니다", 400);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("본문이 JSON 이 아닙니다", 400);
  }
  const criteria = normalizeCriteria(body, profile === "auto" ? AUTO_CRITERIA : SEARCH_CRITERIA);
  try {
    writeCriteria(profile, criteria);
  } catch (error) {
    return fail(`조건을 저장하지 못했습니다 — ${message(error)}`, 500);
  }
  logWrite(await workerName(), "criteria-save", profile, profile === "auto" ? "자동 추출 조건" : "검색 조건");
  return Response.json({ ok: true, asOf: new Date().toISOString(), profile, criteria } satisfies CriteriaSaveRes);
}
