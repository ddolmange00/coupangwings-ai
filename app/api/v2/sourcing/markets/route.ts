import type { NextRequest } from "next/server";
import type { MarketsRes } from "@/ui/src/lib/api/contract/setup";
import { judge as legalJudge } from "@/lib/legalGate";
import { readSettings, writeLlmClassifyLimit, writeSourcingFocus, writeSourcingSeeds } from "@/lib/settings";
import { loadCoupangCategoryTree } from "@/lib/sourcingCategoryTree";
import { buildCuratedTree, CURATED_MARKETS } from "@/lib/sourcingSeeds";
import { fail, logWrite, message, workerName } from "../../_lib/http";
import { CLASSIFY_MAX, parseMarketsSave, SEEDS_MAX } from "../../_lib/setup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LABELS = CURATED_MARKETS.map((m) => m.label);

/** 시장 구조는 거의 안 바뀐다 — 쿠팡 전체 카테고리(수 MB)를 매번 받지 않게 30분 들고 있는다. 실패는 들고 있지 않는다 */
const TREE_TTL_MS = 30 * 60_000;
let treeMemo: { at: number; curated: ReturnType<typeof buildCuratedTree>; note: string | null } | null = null;
async function curatedTree() {
  if (treeMemo && Date.now() - treeMemo.at < TREE_TTL_MS) return treeMemo;
  const { tree, note } = await loadCoupangCategoryTree();
  treeMemo = { at: Date.now(), curated: buildCuratedTree(tree, CURATED_MARKETS, legalJudge), note };
  return treeMemo;
}

async function body(): Promise<MarketsRes> {
  const s = readSettings();
  const base = {
    ok: true as const,
    asOf: new Date().toISOString(),
    focus: s.sourcingFocus,
    labels: LABELS,
    seeds: s.sourcingSeeds,
    seedsMax: SEEDS_MAX,
    classifyLimit: s.llmClassifyLimit ?? 300,
    classifyMax: CLASSIFY_MAX,
  };
  // 🔴 트리를 못 풀어도 라벨로 켜고 끄기는 된다(FocusPicker.tsx:145-152 계승) — 사유만 싣는다
  try {
    const { curated, note } = await curatedTree();
    return {
      ...base,
      markets: curated.markets.map((m) => ({ label: m.label, note: m.note, midCount: m.midCount, leafCount: m.leafCount, seedCount: m.seedCount })),
      excluded: curated.excluded,
      corrections: curated.corrections,
      seedsTotal: curated.seeds.length,
      treeReason: null,
      treeNote: note ?? null,
    };
  } catch (error) {
    return { ...base, markets: null, excluded: [], corrections: [], seedsTotal: null, treeReason: message(error), treeNote: null };
  }
}

/** #23 수집 시장 · 사용자 시드 · 한 번에 분류할 키워드 수 */
export async function GET() {
  try {
    return Response.json(await body());
  } catch (error) {
    return fail(`수집 시장 설정을 읽지 못했습니다 — ${message(error)}`, 500);
  }
}

/** #23 저장 — settings.json 의 이 세 칸만 쓴다(연결 키·목표는 S14 주인 전용 경로) */
export async function PUT(req: NextRequest) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseMarketsSave(raw, LABELS);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const { focus, seeds, classifyLimit } = parsed.req;
  const done: string[] = [];
  try {
    if (focus) {
      writeSourcingFocus(focus);
      done.push(`수집 시장 ${focus.length}개`);
    }
    if (seeds) {
      writeSourcingSeeds(seeds);
      done.push(`사용자 시드 ${seeds.length}개`);
    }
    if (classifyLimit !== undefined) {
      writeLlmClassifyLimit(classifyLimit);
      done.push(`분류 한도 ${classifyLimit}`);
    }
  } catch (error) {
    return fail(`저장하지 못했습니다 — ${message(error)}`, 500);
  }
  logWrite(await workerName(), "sourcing-markets", null, done.join(" · "));
  return Response.json(await body());
}
