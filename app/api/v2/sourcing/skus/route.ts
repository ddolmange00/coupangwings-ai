import type { NextRequest } from "next/server";
import type { DraftStatus } from "@/ui/src/lib/api/contract/keywordDetail";
import type { SkuLane, SkuListRes, SkuSort } from "@/ui/src/lib/api/contract/skus";
import { activeSeedTree, latestCompetition, latestMatchedProducts } from "@/lib/db";
import { judge as legalJudge } from "@/lib/legalGate";
import { keywordLegalBlock } from "@/lib/sourcingSeeds";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";
import { legalJudgement } from "../../_lib/keywordDetail";
import { buildSkuList, laneCounts, sortSkus, type SkuLegal } from "../../_lib/skuList";

export const dynamic = "force-dynamic";

const LANES: readonly SkuLane[] = ["pass", "below", "unpriced"];
const SORTS: readonly SkuSort[] = ["unit", "rate"];

/**
 * #17 후보 SKU — 상품단위 대조(product_match)의 최신 SKU 를 한 표로 — 같은 상품으로 확인된 것(verdict=matched) +
 *   같은 상품은 없지만 판매가 예측(predicted_price>0)이 있는 것(ambiguous 등, lib/db.ts latestMatchedProducts). 저장분만(외부 호출 0 · 쓰기 0).
 * 레인 = 최소마진 이상 · 미달 · 판매가 미확인. 정렬 = 개당 순이익(기본) · 마진율.
 * 법무 = 키워드 단위(제외 요약) + 상품명 단위(행에 사유 · [등록 준비] 끔 — SKU 상세와 같은 legalJudgement).
 */
export async function GET(req: NextRequest) {
  const lane = LANES.find((l) => l === (req.nextUrl.searchParams.get("lane") ?? "pass"));
  const sort = SORTS.find((s) => s === (req.nextUrl.searchParams.get("sort") ?? "unit"));
  if (!lane || !sort) return fail("lane 은 pass·below·unpriced, sort 는 unit·rate 중 하나여야 합니다", 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  try {
    const matches = latestMatchedProducts(1000);
    if (!matches.ok) return fail(`대조 결과를 읽지 못했습니다 — ${matches.reason}`, 500);
    const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) !== undefined;
    const seeds = new Map<string, string | null>();
    if (has("keyword_daily")) {
      for (const r of db
        .prepare("SELECT keyword, seed FROM keyword_daily WHERE snapshot_date=(SELECT MAX(snapshot_date) FROM keyword_daily)")
        .all() as { keyword: string; seed: string | null }[]) seeds.set(r.keyword, r.seed || null);
    }
    const tree = activeSeedTree();
    const seedTree = tree.ok ? tree.data : [];
    const seedPath = new Map(seedTree.map((t) => [t.seed, t.path]));
    const starred = new Set<string>(
      has("watchlist") ? (db.prepare("SELECT keyword FROM watchlist WHERE status='starred'").all() as { keyword: string }[]).map((r) => r.keyword) : [],
    );
    const drafts = new Map<string, { id: string; status: DraftStatus }>();
    if (has("product_draft")) {
      for (const d of db.prepare("SELECT id, supply_no, status FROM product_draft ORDER BY updated_at ASC").all() as { id: string; supply_no: string; status: DraftStatus }[]) {
        drafts.set(d.supply_no, { id: d.id, status: d.status });
      }
    }
    const comp = latestCompetition();
    const legalCache = new Map<string, boolean>();
    const itemLegalCache = new Map<string, SkuLegal>();
    const { rows, excluded } = buildSkuList({
      matches: matches.data,
      seedOf: (k) => seeds.get(k) ?? null,
      activeSeeds: new Set(seedTree.map((t) => t.seed)),
      legalBlocked: (k, seed) => {
        const key = `${k}\u0000${seed ?? ""}`;
        if (!legalCache.has(key)) legalCache.set(key, keywordLegalBlock(k, seed ? (seedPath.get(seed) ?? null) : null, legalJudge) !== null);
        return legalCache.get(key) ?? false;
      },
      legalOf: (name, k) => {
        const key = `${name}\u0000${k}`;
        let v = itemLegalCache.get(key);
        if (!v) {
          v = legalJudgement({ name, keyword: k });
          itemLegalCache.set(key, v);
        }
        return v;
      },
      competition: comp.ok ? comp.data : {},
      starred,
      drafts,
    });
    const latestDate = rows.reduce<string | null>((a, r) => (a === null || r.matchedDate > a ? r.matchedDate : a), null);
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      lane,
      sort,
      rows: sortSkus(rows.filter((r) => r.lane === lane), sort),
      counts: laneCounts(rows),
      matchedTotal: rows.length,
      latestDate,
      excluded,
      reason: tree.ok ? null : `켜진 시드를 읽지 못해 카테고리 거르기를 하지 않았습니다 — ${tree.reason}`,
    } satisfies SkuListRes);
  } catch (error) {
    return fail(`후보 SKU 를 만들지 못했습니다 — ${message(error)}`, 500);
  } finally {
    db.close();
  }
}
