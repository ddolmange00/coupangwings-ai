import type { NextRequest } from "next/server";
import type { DraftStatus, DraftsAutofillRes } from "@/ui/src/lib/api/contract/drafts";
import { autofillBatch, prepareDraftsForReview } from "../../_lib/autofill";
import { DRAFT_STATUSES } from "../../_lib/drafts";
import { fail, logWrite, message, workerName } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 3600;

/**
 * 빈 칸 자동 채우기 일괄 — 상태(기본 approved)의 초안을 **한 번에 하나씩** 채운다(app/api/v2/_lib/autofill.ts).
 * ?scan=1 이면 이미지 문구 검사가 없는 초안을 먼저 검사한다(하나씩 · 검사 직전 상태 띠에 도는 작업이 있으면 건너뜀 ·
 * Ollama 실패는 사유로 남기고 다음 초안으로). 초안마다 결과를 돌려준다. 쿠팡 쓰기 없음.
 * 본문 { status?, scan? } 또는 쿼리 ?status=&scan= 둘 다 받는다.
 * 본문 { prepare: [초안 id…] } = 새 초안 검수 준비(사진 문구 검사 → 연락처 사진 빼기 → 공급사 상세 사진 읽기 → 빈 칸 채우기) —
 *   매일 소싱이 끝날 때 서버가 스스로 부른다(lib/dailySourcing.ts prepareTodaysDrafts). 검수 전(draft·ai_reviewed) 초안만 다룬다.
 */
export async function POST(req: NextRequest) {
  let body: { status?: unknown; scan?: unknown; prepare?: unknown } = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text) as typeof body;
  } catch {
    return fail("JSON 본문이 아닙니다 — { status?, scan? }", 400);
  }
  if (body.prepare !== undefined) {
    if (!Array.isArray(body.prepare) || body.prepare.some((id) => typeof id !== "string") || body.prepare.length > 200) return fail("prepare 는 초안 id 글자 배열(200개 이하)이어야 합니다", 400);
    const worker = (await workerName()) ?? "자동(매일 소싱)";
    try {
      const results = await prepareDraftsForReview(body.prepare as string[], req.nextUrl.origin, worker);
      const filled = results.reduce((n, r) => n + r.filled.length, 0);
      const left = results.reduce((n, r) => n + r.left.length, 0);
      logWrite(worker, "draft-autofill-batch", "새 초안 검수 준비", `${results.length}건 · 채움 ${filled}칸 · 못 채움 ${left}칸`);
      return Response.json({ ok: true, asOf: new Date().toISOString(), prepared: results.length, filled, left, results });
    } catch (error) {
      return fail(`새 초안 검수 준비를 하지 못했습니다 — ${message(error)}`, 500);
    }
  }
  const sp = req.nextUrl.searchParams;
  const rawStatus = String(body.status ?? sp.get("status") ?? "approved");
  const status = DRAFT_STATUSES.find((s) => s === rawStatus);
  if (!status || status === "trashed" || status === "listed" || status === "dropped") return fail(`status 는 approved · ai_reviewed · draft 중 하나여야 합니다 — ${rawStatus}`, 400);
  const rawScan = body.scan ?? sp.get("scan");
  const scan = rawScan === true || rawScan === 1 || rawScan === "1" || rawScan === "true";
  const worker = await workerName();
  try {
    const r = await autofillBatch(status as DraftStatus, scan, req.nextUrl.origin, worker, req.signal);
    if (!r.ok) return fail(r.reason, 409);
    logWrite(worker, "draft-autofill-batch", status, `${r.summary.total}건 · 바뀜 ${r.summary.changed} · 등록 가능 ${r.summary.registerable} · 사람 확인만 ${r.summary.humanOnly}${scan ? " · 문구 검사 포함" : ""}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), status, results: r.results, summary: r.summary, truncated: r.truncated, stopped: r.stopped } satisfies DraftsAutofillRes);
  } catch (error) {
    return fail(`자동 채우기 일괄을 하지 못했습니다 — ${message(error)}`, 500);
  }
}
