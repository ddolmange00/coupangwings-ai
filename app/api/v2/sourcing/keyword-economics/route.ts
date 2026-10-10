import type { DraftListRow, DraftSaleView, DraftStatus } from "@/ui/src/lib/api/contract/drafts";
import type { KeywordCompetition, KeywordEconomicsRes, SkuListRow } from "@/ui/src/lib/api/contract/skus";
import { searchDrafts } from "@/lib/productDraft";
import { draftSaleOf, listRow } from "../../_lib/drafts";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";
import { summarizeKeywordEconomics } from "../../_lib/keywordEconomics";
import { competitionLabel } from "../../_lib/skuList";
import { loadSkuList } from "../../_lib/skuListLoad";

export const dynamic = "force-dynamic";

/** 후보로 셀 초안 상태 — 접음·휴지통은 사람이 내린 것이라 뺀다 */
const LIVE: readonly DraftStatus[] = ["ai_reviewed", "approved", "listed", "draft"];

/**
 * #17k 키워드별 대표 후보 — S2 키워드 표의 "대표 후보 · 1개당 남는 돈" 칸(contract/skus.ts KeywordEconomics).
 * SKU 행은 #17 과 같은 loadSkuList, 초안은 초안 목록(#28)과 같은 listRow·draftSaleOf. 저장분만(외부 호출 0 · 쓰기 0).
 * 한쪽 원천이 실패해도 다른 쪽은 싣고 사유를 남긴다(숨기지 않는다). 둘 다 실패면 500.
 */
export async function GET() {
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    let skus: SkuListRow[] = [];
    let skuReason: string | null = null;
    let skuFailed = false;
    let compRaw: Readonly<Record<string, { value: number; note: string }>> = {};
    try {
      const loaded = loadSkuList(db);
      if (loaded.ok) {
        skus = loaded.rows;
        compRaw = loaded.competition;
        skuReason = loaded.reason;
      } else {
        skuReason = loaded.reason;
        skuFailed = true;
      }
    } catch (error) {
      skuReason = `후보 SKU 를 읽지 못했습니다 — ${message(error)}`;
      skuFailed = true;
    }
    const drafts: { row: DraftListRow; sale: DraftSaleView }[] = [];
    let draftReason: string | null = null;
    let draftFailed = false;
    try {
      const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_draft'").get() !== undefined;
      if (has) {
        for (const status of LIVE) {
          const { drafts: list, total } = searchDrafts(db, { status, limit: 1000 });
          if (total > list.length) draftReason = `${status} 초안 ${total}건 중 최근 ${list.length}건만 셌습니다`;
          for (const d of list) drafts.push({ row: listRow(d, null), sale: draftSaleOf(d) });
        }
      }
    } catch (error) {
      draftReason = `초안을 읽지 못했습니다 — ${message(error)}`;
      draftFailed = true;
    }
    if (skuFailed && draftFailed) {
      return fail(`${skuReason} · ${draftReason}`, 500);
    }
    const competition: Record<string, KeywordCompetition> = {};
    for (const [kw, c] of Object.entries(compRaw)) {
      const label = competitionLabel(c.value);
      if (label) competition[kw] = { label, value: c.value, note: c.note };
    }
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      rows: summarizeKeywordEconomics(skus, drafts),
      competition,
      skuReason,
      draftReason,
    } satisfies KeywordEconomicsRes);
  } catch (error) {
    return fail(`키워드별 후보를 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
