import type { NextRequest } from "next/server";
import type { CategorySearchRes } from "@/ui/src/lib/api/contract/drafts";
import { loadCoupangCategoryTree } from "@/lib/sourcingCategoryTree";
import { fail, message } from "../../_lib/http";
import { leavesOf, searchLeaves, type CategoryLeaf } from "../../_lib/categorySearch";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 전체 트리(수 MB)는 30분 들고 있는다 — 실패는 들고 있지 않는다 */
let memo: { at: number; leaves: CategoryLeaf[]; note: string | null } | null = null;
async function leaves() {
  if (memo && Date.now() - memo.at < 30 * 60_000) return memo;
  const { tree, note } = await loadCoupangCategoryTree();
  memo = { at: Date.now(), leaves: leavesOf(tree), note };
  return memo;
}

/**
 * #33b 쿠팡 카테고리 찾기 — ?q=계수기(이름) 또는 ?code=12345(경로 보기). 읽기만(쿠팡 카테고리 조회 · 실패 시 저장된 캐시).
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 50) ?? "";
  const code = req.nextUrl.searchParams.get("code")?.trim() ?? "";
  if (!q && !code) return fail("q(이름) 또는 code(카테고리 코드)가 필요합니다", 400);
  if (code && !/^\d{1,12}$/.test(code)) return fail("카테고리 코드는 숫자입니다", 400);
  try {
    const m = await leaves();
    const rows = code ? m.leaves.filter((l) => l.code === code) : searchLeaves(m.leaves, q);
    return Response.json({ ok: true, asOf: new Date().toISOString(), rows, note: m.note } satisfies CategorySearchRes);
  } catch (error) {
    return fail(`쿠팡 카테고리를 읽지 못했습니다 — ${message(error)}`, 502);
  }
}
