import { DatabaseSync } from "node:sqlite";
import type { ImageScan } from "@/ui/src/lib/api/contract/drafts";
import { DB_PATH } from "@/lib/db";
import { renderDraft } from "@/lib/draftRender";
import { readScan, saveScan, scanImages } from "@/lib/imageClaims";
import { readDraft } from "@/lib/productDraft";
import { ensureSourcingSchema } from "@/lib/sourcingSchema";
import { resolveVisionModel, visionAsk } from "@/lib/vision";
import { env } from "@/lib/env";
import { lookupTerms } from "@/lib/kipris";
import { unknownProperNouns } from "@/lib/trademark";
import { askLogos, saveLogo } from "@/lib/trademarkLogo";
import { judgeDraftTrademark, trademarkBook, trademarkInput, trademarkTitles } from "@/lib/trademarkStore";
import type { TrademarkVerdict } from "@/ui/src/lib/api/contract/trademark";

/** 같은 초안을 두 번 동시에 검사하지 않는다(이 프로세스 안) — 버튼 검사·일괄 자동 채우기가 같은 표를 쓴다 */
const KEY = Symbol.for("kaibra.imageScanInFlight");
const bag = globalThis as unknown as Record<symbol, Set<string> | undefined>;
const inFlight = (): Set<string> => (bag[KEY] ??= new Set());

export type ScanOutcome = { ok: true; scan: ImageScan; trademark: TrademarkVerdict } | { ok: false; reason: string; status: number };

/**
 * 이미지 문구 검사(lib/imageClaims.ts) 한 건 — 초안의 대표이미지·상세 사진(검수본 그대로, renderDraft)을 비전 모델로 읽어
 * 사진 속 문구를 판정하고 draft_image_scan 에 남긴다. 쓰기는 이 표 한 행뿐(쿠팡 쓰기 없음).
 * 🔴 로컬 비전 모델을 쓴다 — 이 PC 는 Ollama 가 모델을 하나만 올려 코인 봇 모델과 교대한다(lib/vision.ts 머리말).
 * 실측(2026-10-01, 쿨매트 초안 사진 2장): 호출 12회 · 37초.
 */
export async function runImageScan(id: string): Promise<ScanOutcome> {
  if (inFlight().has(id)) return { ok: false, reason: "이 초안의 이미지 검사가 이미 도는 중입니다 — 끝날 때까지 기다리십시오", status: 409 };
  inFlight().add(id);
  const db = new DatabaseSync(DB_PATH);
  try {
    ensureSourcingSchema(db);
    const draft = readDraft(db, id);
    if (!draft) return { ok: false, reason: `초안을 찾지 못했습니다 — ${id}`, status: 404 };
    const r = renderDraft(draft);
    // 모델은 한 번만 고른다 — 호출마다 고르면 Ollama 가 바쁠 때 목록 조회(2초 제한)가 끊겨 사진이 "판독 실패"가 됐다(실측 2026-10-01)
    const picked = await resolveVisionModel();
    if (!picked.ok) return { ok: false, reason: `비전 모델을 고르지 못했습니다 — ${picked.reason}`, status: 503 };
    const ask = (p: string, b: string, o: { numPredict?: number; format?: unknown; timeoutMs?: number }) => visionAsk(p, b, { ...o, model: picked.model });
    const result = await scanImages(r.heroImage, r.detailImages, { ask });
    saveScan(db, id, result);
    // 상표 판독 재료(lib/trademark.ts) — 대표 + 상세 앞 4장 로고 질문(같은 모델·같은 자르기). 실패는 사진마다 '판독 못 함'으로 남는다(검사 자체는 막지 않는다)
    try {
      saveLogo(db, id, await askLogos(r.heroImage, r.detailImages, { ask }));
    } catch (error) {
      saveLogo(db, id, { checkedAt: new Date().toISOString(), model: picked.model, images: [r.heroImage ?? "", ...r.detailImages].filter(Boolean).slice(0, 5).map((url) => ({ url, ok: false, names: [], error: `로고 판독 실패 — ${error instanceof Error ? error.message : String(error)}` })) });
    }
    // 사전에 없는 사진 속 고유명사 → 특허청 상표(KIPRIS) — 키가 있을 때만 부르고 결과를 저장한다(판정은 저장분만 읽는다)
    const key = env().KIPRIS_SERVICE_KEY;
    const book = key ? trademarkBook() : null;
    if (key && book) {
      const photos = trademarkInput(db, id, [], book).photos ?? [];
      await lookupTerms(db, unknownProperNouns(book, photos.flatMap((p) => p.lines)), key);
    }
    const scan = readScan(db, id);
    if (!scan) return { ok: false, reason: "검사 결과를 저장했는데 다시 읽지 못했습니다", status: 500 };
    // 로고·KIPRIS 를 방금 새로 읽었으니 상표 판정도 새로 — 등록 화면이 다시 불러오지 않아도 결과가 보이게(상품명 = 초안·저장된 쿠팡 상품명·미리보기 제목)
    return { ok: true, scan, trademark: judgeDraftTrademark(db, id, trademarkTitles(draft.title, draft.registration?.title, r.title), { requireLogo: true }) };
  } finally {
    inFlight().delete(id);
    db.close();
  }
}
