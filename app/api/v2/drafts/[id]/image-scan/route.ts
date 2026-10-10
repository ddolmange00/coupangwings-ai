import type { NextRequest } from "next/server";
import type { ImageScanRes } from "@/ui/src/lib/api/contract/drafts";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, logWrite, message, workerName } from "../../../_lib/http";
import { runImageScan } from "../../../_lib/imageScan";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

/**
 * 이미지 문구 검사 — 버튼 한 번에 한 초안(app/api/v2/_lib/imageScan.ts runImageScan · 일괄 자동 채우기와 같은 함수).
 * 쓰기는 draft_image_scan 한 행뿐(쿠팡 쓰기 없음).
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const id = parsed.id;
  const worker = await workerName();
  try {
    const r = await runImageScan(id);
    if (!r.ok) return fail(r.reason, r.status);
    const logReason = logWrite(worker, "draft-image-scan", id, `확인할 것 ${r.scan.findings.length}건${r.scan.error ? ` · 못 한 부분: ${r.scan.error.slice(0, 120)}` : ""}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), id, scan: r.scan, trademark: r.trademark, logReason } satisfies ImageScanRes);
  } catch (error) {
    return fail(`이미지 검사를 하지 못했습니다 — ${message(error)}`, 500);
  }
}
