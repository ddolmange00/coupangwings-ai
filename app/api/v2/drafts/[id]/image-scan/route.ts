import type { NextRequest } from "next/server";
import { DatabaseSync } from "node:sqlite";
import type { ImageScanRes } from "@/ui/src/lib/api/contract/drafts";
import { DB_PATH } from "@/lib/db";
import { renderDraft } from "@/lib/draftRender";
import { readScan, saveScan, scanImages } from "@/lib/imageClaims";
import { readDraft } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { resolveVisionModel, visionAsk } from "@/lib/vision";
import { draftIdFromPath } from "../../../_lib/drafts";
import { fail, logWrite, message, workerName } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

/** 같은 초안을 두 번 동시에 검사하지 않는다(이 프로세스 안) */
const KEY = Symbol.for("kaibra.imageScanInFlight");
const bag = globalThis as unknown as Record<symbol, Set<string> | undefined>;
const inFlight = (): Set<string> => (bag[KEY] ??= new Set());

/**
 * 이미지 문구 검사(lib/imageClaims.ts) — 초안의 대표이미지·상세 사진(검수본 그대로, renderDraft)을 비전 모델로 읽어
 * 사진 속 문구를 표시광고·쿠팡 규정으로 판정하고 draft_image_scan 에 남긴다. 쓰기는 이 표 한 행뿐(쿠팡 쓰기 없음).
 * 🔴 로컬 비전 모델을 쓴다 — 이 PC 는 Ollama 가 모델을 하나만 올려 코인 봇 모델과 교대한다(lib/vision.ts 머리말). 버튼으로만 돈다.
 * 실측(2026-10-01, 쿨매트 초안 사진 2장): 호출 12회 · 37초.
 */
export async function POST(req: NextRequest) {
  const parsed = draftIdFromPath(req.nextUrl.pathname);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const id = parsed.id;
  if (inFlight().has(id)) return fail("이 초안의 이미지 검사가 이미 도는 중입니다 — 끝날 때까지 기다리십시오", 409);
  inFlight().add(id);
  const worker = await workerName();
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, id);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${id}`, 404);
    const r = renderDraft(draft);
    // 모델은 한 번만 고른다 — 호출마다 고르면 Ollama 가 바쁠 때 목록 조회(2초 제한)가 끊겨 사진이 "판독 실패"가 됐다(실측 2026-10-01)
    const picked = await resolveVisionModel();
    if (!picked.ok) return fail(`비전 모델을 고르지 못했습니다 — ${picked.reason}`, 503);
    const result = await scanImages(r.heroImage, r.detailImages, { ask: (p, b, o) => visionAsk(p, b, { ...o, model: picked.model }) });
    saveScan(db, id, result);
    const scan = readScan(db, id);
    if (!scan) return fail("검사 결과를 저장했는데 다시 읽지 못했습니다", 500);
    const logReason = logWrite(worker, "draft-image-scan", id, `확인할 것 ${scan.findings.length}건${scan.error ? ` · 못 한 부분: ${scan.error.slice(0, 120)}` : ""}`);
    return Response.json({ ok: true, asOf: new Date().toISOString(), id, scan, logReason } satisfies ImageScanRes);
  } catch (error) {
    return fail(`이미지 검사를 하지 못했습니다 — ${message(error)}`, 500);
  } finally {
    inFlight().delete(id);
    db.close();
  }
}
