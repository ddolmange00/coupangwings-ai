import { NextRequest } from "next/server";
import {
  AUTO_CRITERIA,
  SEARCH_CRITERIA,
  normalizeCriteria,
  type SourcingCriteria,
} from "@/lib/criteria";
import { readSettings, writeCriteria } from "@/lib/settings";

export const dynamic = "force-dynamic";

type Profile = "auto" | "search";

const isProfile = (value: string | null): value is Profile => value === "auto" || value === "search";

/**
 * 소싱 조건 읽기·쓰기.
 *
 * 🔴 두 프로필을 **항상 함께** 돌려준다. 화면이 탭을 바꿀 때마다 다시 부르면
 *    바꾸다 만 값이 날아간다 — 조건은 한 벌씩 저장하되 조회는 통째로 한다.
 */
export async function GET() {
  const saved = readSettings();
  return Response.json({
    ok: true,
    auto: normalizeCriteria(saved.autoCriteria, AUTO_CRITERIA),
    search: normalizeCriteria(saved.searchCriteria, SEARCH_CRITERIA),
    /** 기본값도 함께 — 화면의 "기본값으로" 버튼이 서버 값을 그대로 쓰게. */
    defaults: { auto: AUTO_CRITERIA, search: SEARCH_CRITERIA },
  });
}

export async function PUT(req: NextRequest) {
  const profile = req.nextUrl.searchParams.get("profile");
  if (!isProfile(profile)) {
    return Response.json({ ok: false, reason: "profile 은 auto 또는 search 여야 합니다" }, { status: 400 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "본문이 JSON 이 아닙니다" }, { status: 400 });
  }

  // 🔴 받은 값을 그대로 저장하지 않는다. 화면이 낡았거나 필드가 빠지면 판정이 조용히 어긋난다 —
  //    기본값으로 메우고 범위를 조인 뒤에 저장한다.
  const base = profile === "auto" ? AUTO_CRITERIA : SEARCH_CRITERIA;
  const criteria: SourcingCriteria = normalizeCriteria(body, base);
  try {
    writeCriteria(profile, criteria);
  } catch (error) {
    return Response.json(
      { ok: false, reason: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
  return Response.json({ ok: true, profile, criteria });
}
