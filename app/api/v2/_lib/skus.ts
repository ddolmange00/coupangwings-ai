import type { DatabaseSync } from "node:sqlite";
import type {
  DraftStatus,
  Missing,
  OtherProduct,
  Quadrant,
  SkuOrigin,
  SkuRow,
  SkuSourceStatus,
  SkuVerdict,
  SkusRes,
} from "../../../../ui/src/lib/api/contract/keywordDetail.ts";
import type { ExtractionItem, ExtractionProgress } from "../../../../lib/extractionRun.ts";
import { SOURCE_LABEL, isSourcePlatform, type MultiSourcePayload, type SourceItem } from "../../../../lib/multiSource.ts";
import {
  resolveProducts,
  type ProductCandidate,
  type ResolveProductsDeps,
  type SupplyRaw,
} from "../../../../lib/productResolve.ts";
import { judgeSale, minMarginPrice, type FeeChoice } from "../../../../lib/margin.ts";
import { keywordCategoryFee } from "../../../../lib/fees.ts";
import { minMarginRateFor } from "../../../../lib/sourcingPolicy.ts";
import { parseSamples, revalidateStoredProductEvidence, storedSameSignal } from "../../../../lib/storedProductEvidence.ts";
import { legalJudgement, NO_EXTERNAL_REASON } from "./keywordDetail.ts";

/**
 * #14 GET /api/v2/sourcing/keywords/{kw}/skus — SKU 후보 표의 모양 변환.
 *
 * 🔴 저장분만 읽는다(외부 호출 0 · DB 쓰기 0). resolveProducts(lib/productResolve.ts:740)는 목록 단계에서
 *    도매 목록(searchSupply)만 외부로 부르므로, 그 자리에 **저장된 도매 목록**을 넣은 의존성(storedSupplyDeps)을 준다:
 *      위탁(도매매) = 상품단위 대조가 저장한 매물(product_match, dome_market 'supply')
 *      사입(도매꾹) = 다중 소스 조회가 저장한 도매꾹 매물(source_crawl_cache) + product_match(dome_market 'dome')
 *    나머지(시장·판매처·해외)는 목록 단계에서 부르지 않는다 — 불리면 NO_EXTERNAL 사유가 missing 에 남는다.
 * 그 위에 겹친다: 상품단위 대조 결과(같은 상품 → EXACT·확정 마진) · 상세 확인 결과(프로세스 메모리, lib/extractionRun.ts) ·
 *   해외 후보(다중 소스 full 의 1688·Temu·AliExpress) · 초안 상태(product_draft).
 * 판정(S급/검토/관찰/탈락)은 ui/README.md:223 가정 문단 그대로다 — skuVerdict 한 곳.
 */

type Body<R> = Omit<Extract<R, { ok: true }>, "ok" | "asOf">;
export type SkusBody = Body<SkusRes>;

const tableExists = (db: DatabaseSync, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const pct = (rate: number) => `${(rate * 100).toFixed(1)}%`;
const platformLabel = (platform: string) => (isSourcePlatform(platform) ? SOURCE_LABEL[platform] : platform);

// ─────────────────────────────────────────────────────────────────────────
// 판정 — 명세 S4 아래 가정 문단(ui/README.md:223, C-2 확정)
// ─────────────────────────────────────────────────────────────────────────

/**
 * 판정 — 판매가 판정 단일 규칙(lib/margin.ts judgeSale, 대표님 2026-09-24)을 SkuRow 등급으로 옮긴다.
 *   법무 차단 → 탈락 · 원가 미확인·판매가 미상 → 관찰(판단 보류) · 판매가 < 최소마진가 → 탈락(비추천) ·
 *   추천 + 동일상품(EXACT) → S급 · 추천 + 판매가 예측 → 검토.
 * 🔴 판정은 등록을 막지 않는다 — [등록 준비]는 모든 매입처 상품에 있다(SkuPanel 이 SKU 상세·/review/new 로 보낸다).
 * 🔴 판정 식은 judgeSale 과 같은 하나 — 판매가 ≥ 최소마진가(minMarginPrice). 마진율(margin.rate)로 따로 비교하지 않는다 —
 *    둘을 섞으면 반올림 차이로 "추천" 문구와 "탈락" 등급이 같은 행에 나온다(원가 1,000·착불·10%: 1,337원).
 */
export function skuVerdict(row: Omit<SkuRow, "verdict" | "verdictReason">): { verdict: SkuVerdict; reason: string } {
  if (row.legal.blocked) return { verdict: "탈락", reason: `법무 차단 — ${row.legal.summary}` };
  // 규칙표를 못 읽으면 판정을 못 한 것 — SKU 목록(skuList.ts)·초안 만들기(draftOne)·등록(create)과 같이 막는다
  if (row.legal.reason) return { verdict: "탈락", reason: `법무 규칙표를 읽지 못함 — ${row.legal.reason} · 판정 전이라 초안 만들기·등록이 막힙니다` };
  const costMissing = row.missing.find((m) => m.field === "cost");
  if (costMissing) return { verdict: "관찰", reason: `판단 보류 — ${costMissing.reason}` };
  const price = row.sale.price;
  if (price == null) return { verdict: "관찰", reason: `판단 보류 — ${row.sale.label}` };
  if (row.cost.amount == null) return { verdict: "관찰", reason: `판단 보류 — 원가 미확인(${row.cost.costNote ?? "원가 없음"})` };
  const floor = minMarginPrice(row.cost.amount, row.cost.shipFee ?? 0, row.cost.shipBearer ?? "C", row.minMarginRate);
  if (floor == null) {
    return { verdict: "탈락", reason: `비추천 — 수수료와 최소마진 ${pct(row.minMarginRate)}를 합치면 100%를 넘어 어떤 판매가로도 맞출 수 없습니다` };
  }
  const word = row.sale.basis === "same" ? "동일상품가" : "예측가";
  const vs = `${word} ${won(price)} ${price >= floor ? "≥" : "<"} 최소마진가 ${won(floor)}(${row.buyVia} ${pct(row.minMarginRate)})`;
  if (price < floor) return { verdict: "탈락", reason: `비추천 — ${vs}` };
  return row.route === "EXACT" ? { verdict: "S급", reason: `추천(동일상품) — ${vs}` } : { verdict: "검토", reason: `추천(판매가 예측) — ${vs}` };
}

const routeOf = (quadrant: Quadrant): SkuRow["route"] =>
  quadrant === "confirmed" ? "EXACT" : quadrant === "band" || quadrant === "overseas" ? "신규등록" : null;
const buyViaOf = (origin: SkuOrigin): SkuRow["buyVia"] => (origin === "supply" ? "위탁" : origin === "dome" ? "사입" : "해외");
const minFor = (origin: SkuOrigin) => minMarginRateFor(origin === "supply" ? "supply" : origin === "dome" ? "dome" : "overseas");

// ─────────────────────────────────────────────────────────────────────────
// 저장분 읽기 — SELECT 만
// ─────────────────────────────────────────────────────────────────────────

interface MatchRow {
  dome_no: string;
  dome_market: string | null;
  dome_name: string;
  dome_price: number;
  deli_fee: number | null;
  deli_who: string | null;
  market_source: string | null;
  market_name: string | null;
  market_price: number | null;
  similarity: number | null;
  verdict: string;
  verdict_note: string | null;
  margin: number | null;
  margin_rate: number | null;
  matched_date: string;
  /** 'detail' = 도매꾹 상세로 확정한 원가(lib/margin.ts purchaseCost). NULL·'list' = 원가 미확인 */
  cost_source: string | null;
  predicted_price: number | null;
  predicted_n: number | null;
  predicted_samples: string | null;
  /** 2026-09-26 가산 — 동일상품 리뷰 수·예측 표본 중 판매 흔적 수(판정 입력). NULL = 모름 */
  market_review_count: number | null;
  market_shipping_fee: number | null;
  predicted_sold_n: number | null;
}

/** 이 키워드의 최신 대조 회차 전량 — productMatches(lib/db.ts:1215)와 같은 회차 규칙(읽기 핸들 하나로 읽으려고 같은 SQL) */
function readMatches(db: DatabaseSync, keyword: string): MatchRow[] {
  if (!tableExists(db, "product_match")) return [];
  // 2026-09-24 가산 열 — 아직 없는 옛 DB(읽기 전용)는 NULL = 원가 미확인·예측 없음으로 읽는다
  const cols = new Set((db.prepare("PRAGMA table_info(product_match)").all() as { name: string }[]).map((c) => c.name));
  const extra = ["cost_source", "predicted_price", "predicted_n", "predicted_samples", "market_review_count", "market_shipping_fee", "predicted_sold_n"].map((c) => (cols.has(c) ? c : `NULL AS ${c}`)).join(", ");
  const rows = db
    .prepare(
      `SELECT dome_no, dome_market, dome_name, dome_price, deli_fee, deli_who, market_source, market_name, market_price,
              similarity, verdict, verdict_note, margin, margin_rate, matched_date, ${extra}
         FROM product_match
        WHERE keyword = ? AND matched_date = (SELECT MAX(matched_date) FROM product_match WHERE keyword = ?) ORDER BY rowid DESC`,
    )
    .all(keyword, keyword) as unknown as MatchRow[];
  const seen = new Set<string>();
  return rows.filter((m) => {
    const key = `${m.dome_market === "dome" ? "dome" : "supply"}:${m.dome_no}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

interface CachedPayload {
  payload: MultiSourcePayload;
  expiresAt: string;
}

/**
 * 다중 소스 저장분 — 모드별 최신 1건. readSourceCache(lib/multiSourceCache.ts:29)는 만료 행을 DELETE 하므로 GET 에서 못 쓴다.
 * 만료된 것도 읽되 stale 로 표시한다(지우지 않는다). 손상된 JSON 은 missing 사유로 남긴다.
 */
function readSourcePayloads(db: DatabaseSync, keyword: string, missing: Missing[]): CachedPayload[] {
  if (!tableExists(db, "source_crawl_cache")) return [];
  const rows = db
    .prepare(
      `SELECT mode, payload_json, expires_at FROM source_crawl_cache
        WHERE keyword = ? ORDER BY collected_at DESC`,
    )
    .all(keyword) as { mode: string; payload_json: string; expires_at: string }[];
  const seen = new Set<string>();
  const out: CachedPayload[] = [];
  for (const row of rows) {
    if (seen.has(row.mode)) continue;
    seen.add(row.mode);
    try {
      out.push({ payload: JSON.parse(row.payload_json) as MultiSourcePayload, expiresAt: row.expires_at });
    } catch (error) {
      missing.push({ field: `source:${row.mode}`, reason: `다중 소스 저장분(${row.mode})이 손상돼 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return out;
}

/** 시장가 표본(market_item 최신 스냅샷) — 신규등록 추천가의 근거 분포(readMarketItems lib/productResolve.ts:440 과 같은 회차) */
function readMarketSample(db: DatabaseSync, keyword: string): { date: string; n: number } | null {
  if (!tableExists(db, "market_item")) return null;
  const row = db
    .prepare(
      `SELECT snapshot_date AS date, COUNT(*) AS n FROM market_item
        WHERE keyword = ? AND snapshot_date = (SELECT MAX(snapshot_date) FROM market_item WHERE keyword = ?) AND price > 0
        GROUP BY snapshot_date`,
    )
    .get(keyword, keyword) as { date: string; n: number } | undefined;
  return row ?? null;
}

const DRAFT_ORIGIN: Record<string, SkuOrigin> = { 도매매: "supply", 도매꾹: "dome" };

/** SKU → 최신 초안. product_draft.supply_source(도매매·도매꾹) + supply_no 로 잇는다(초안 id 규칙 lib/productDraft.ts:204) */
export function readSkuDrafts(db: DatabaseSync, nos: string[]): Map<string, { id: string; status: DraftStatus; updatedAt: string }> {
  const out = new Map<string, { id: string; status: DraftStatus; updatedAt: string }>();
  if (!nos.length || !tableExists(db, "product_draft")) return out;
  const rows = db
    .prepare(
      `SELECT id, supply_source, supply_no, status, updated_at FROM product_draft
         WHERE supply_no IN (${nos.map(() => "?").join(",")}) AND status <> 'trashed' ORDER BY updated_at DESC`,
    )
    .all(...nos) as { id: string; supply_source: string; supply_no: string; status: string; updated_at: string }[];
  for (const row of rows) {
    const origin = DRAFT_ORIGIN[row.supply_source];
    if (!origin) continue;
    const key = `${origin}:${row.supply_no}`;
    if (!out.has(key)) out.set(key, { id: row.id, status: row.status as DraftStatus, updatedAt: row.updated_at });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// resolveProducts 에 저장된 도매 목록을 넣는다
// ─────────────────────────────────────────────────────────────────────────

export function storedSupplyDeps(lists: { supply: SupplyRaw[]; dome: SupplyRaw[] }, now: Date): ResolveProductsDeps {
  const fail = async () => ({ ok: false as const, reason: NO_EXTERNAL_REASON });
  return {
    searchSupply: async (_keyword, market) => {
      const items = lists[market];
      return items.length
        ? { ok: true as const, data: { totalCount: items.length, items } }
        : { ok: false as const, reason: `저장된 ${market === "supply" ? "위탁(도매매)" : "사입(도매꾹)"} 매물이 없습니다` };
    },
    searchMarket: fail,
    fetchOffers: fail,
    searchOverseas: fail,
    now: () => now,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 행 만들기
// ─────────────────────────────────────────────────────────────────────────

type Draftless = Omit<SkuRow, "verdict" | "verdictReason" | "draft" | "legal">;

const LIST_COST_NOTE = "원가 미확인 — 도매꾹 목록가뿐입니다(상세 미확인 · 상품단위 대조·상세 확인 때 확정)";

/**
 * 저장된 도매 목록 → 행. 🔴 목록가는 원가가 아니다 — 원가 미확인(missing cost)으로 두고 마진·판정을 만들지 않는다.
 * 판매가 근거는 후보의 판정 단일 규칙 결과(c.saleDecision) — 목록 단계에는 같은 종류 밴드가 없어 대개 판매가 미상이다.
 */
function fromCandidate(c: ProductCandidate, image: string | null, checkedAt: string, from: SkuRow["from"]): Draftless {
  const origin = c.origin as SkuOrigin;
  const d = c.saleDecision;
  return {
    id: c.id,
    origin,
    no: c.supply?.no ?? c.id.slice(c.id.indexOf(":") + 1),
    title: c.title,
    image,
    quadrant: c.quadrant,
    route: routeOf(c.quadrant),
    buyVia: buyViaOf(origin),
    cost: {
      amount: c.supply?.price ?? null,
      original: c.supply?.price ?? 0,
      currency: "KRW",
      moq: c.supply?.moq ?? null,
      shipFee: c.supply?.shipFee ?? null,
      shipBearer: c.supply?.shipBearer ?? null,
      url: c.supply?.url ?? null,
      costNote: LIST_COST_NOTE,
    },
    sale: {
      basis: d.basis === "same" ? "same" : d.basis === "predicted" ? "band" : "none",
      price: d.price,
      label: d.basisLabel,
      matchTitle: null,
      matchUrl: null,
      similarity: null,
      market: c.suggested?.marketEvidence ?? null,
      viability: c.suggested?.viability ?? null,
    },
    margin: { unit: null, rate: null, basis: null },
    minMarginRate: minFor(origin),
    vsMin: null,
    from,
    checkedAt,
    missing: [...c.missing.filter((m) => m.field !== "sale"), { field: "cost", reason: LIST_COST_NOTE }],
  };
}

/** 배치 대조 verdict_note 의 머리 — matched · ambiguous · no_match 세 모양(lib/sourcingPipeline.ts summarizeAutoMatch) */

/**
 * 상품단위 대조 결과를 겹친다 — 원가(cost_source)·동일상품가·판매가 예측을 판정 단일 규칙(judgeSale)에 넣는다.
 * 목록(#17)·SKU 상세(#18)와 같은 입력·같은 함수다.
 */
function applyMatch(row: Draftless, m: MatchRow, keyword: string, fee: FeeChoice): Draftless {
  const costConfirmed = m.cost_source === "detail";
  let samples: ReturnType<typeof parseSamples> = [];
  let broken: string | null = null;
  try { samples = parseSamples(m.predicted_samples); }
  catch (error) { broken = `저장 예측 표본 JSON 손상 — ${error instanceof Error ? error.message : String(error)}`; }
  const evidence = revalidateStoredProductEvidence({
    sourceTitle: m.dome_name, keyword, cost: m.dome_price,
    same: m.verdict === "matched" && m.market_price != null && m.market_price > 0
      ? { title: m.market_name ?? "", price: m.market_price, label: `${m.market_source ?? "시장"} ${m.market_name ?? ""}`.trim(), reviewCount: m.market_review_count, shippingFee: m.market_shipping_fee } : null,
    band: !broken && (m.predicted_price != null || samples.length > 0) ? { sampleN: m.predicted_n, samples } : null,
  });
  if (broken) evidence.notes.push(broken);
  const decision = judgeSale({
    cost: costConfirmed ? m.dome_price : null,
    costNote: LIST_COST_NOTE,
    shippingFee: m.deli_fee ?? 0,
    shippingBearer: m.deli_who ?? "C",
    minMarginRate: row.minMarginRate,
    // 야간 초안과 같은 카테고리 수수료(lib/fees.ts keywordCategoryFee) — 같은 상품이 초안 "추천"·SKU "탈락"으로 갈리지 않게
    fee,
    same: evidence.same,
    predicted: evidence.predicted,
  });
  const exact = decision.basis === "same";
  // 판매가가 같은 종류 예측이면 짝(matched)이 있어도 신규등록 경로다 — 판매 흔적 없는 짝 + 예측 판정이 "unknown"으로 떨어지지 않게
  const quadrant: Quadrant = exact ? "confirmed" : decision.basis === "predicted" ? "band" : "unknown";
  return {
    ...row,
    quadrant,
    route: routeOf(quadrant),
    cost: {
      ...row.cost,
      amount: m.dome_price,
      original: m.dome_price,
      shipFee: m.deli_fee,
      shipBearer: m.deli_who,
      costNote: costConfirmed ? "도매꾹 상세 공급가(최소 주문 수량) — 상품단위 대조 때 확정" : LIST_COST_NOTE,
    },
    sale: {
      basis: exact ? "same" : decision.basis === "predicted" ? "band" : "none",
      price: decision.price,
      label: [decision.basisLabel, ...evidence.notes].join(" · "),
      matchTitle: exact ? m.market_name : null,
      matchUrl: null,
      similarity: exact ? storedSameSignal(m.dome_name, m.market_name ?? "", keyword).similarity : null,
      market: null,
      viability: null,
    },
    margin: decision.margin
      ? { unit: decision.margin.margin, rate: decision.margin.marginRate, basis: exact ? "confirmed" : "suggested" }
      : { unit: null, rate: null, basis: null },
    from: [...new Set([...row.from, "match" as const])],
    checkedAt: m.matched_date,
    missing: [
      ...row.missing.filter((x) => x.field !== "sale" && x.field !== "cost"),
      ...(costConfirmed ? [] : [{ field: "cost", reason: LIST_COST_NOTE }]),
      ...evidence.notes.map((reason) => ({ field: "sale", reason })),
    ],
  };
}

/** 상세 확인(products/extract) 결과를 겹친다 — 시장 짝·밴드를 실제로 조회한 값이라 목록 추정보다 앞선다 */
function applyDetail(row: Draftless, item: ExtractionItem, finishedAt: string): Draftless {
  const exact = item.pricingMode === "exact";
  // 판매가 미상(pricingMode null) — 상세 확인도 같은 종류 상품군을 못 찾았다. 판매가를 싣지 않는다(판단 보류)
  const unknown = item.pricingMode == null;
  return {
    ...row,
    image: item.image ?? row.image,
    quadrant: exact ? "confirmed" : unknown ? "unknown" : "band",
    route: exact ? "EXACT" : unknown ? null : "신규등록",
    // 상세 확인은 도매꾹 상세로 원가를 확정한다(lib/productResolve.ts resolveProductDetail → purchaseCost)
    cost: item.cost != null ? { ...row.cost, amount: item.cost, original: item.cost, costNote: "도매꾹 상세 공급가(최소 주문 수량) — 상세 확인 때 확정" } : row.cost,
    sale: {
      basis: exact ? "same" : unknown ? "none" : "band",
      price: item.sellPrice,
      label: item.basis ?? (exact ? "상세 확인 — 같은 상품" : "상세 확인 — 비슷한 상품 시세"),
      matchTitle: null,
      matchUrl: null,
      similarity: null,
      market: exact
        ? null
        : {
            source: "band",
            sampleN: item.marketSampleN ?? 0,
            soldSamples: item.soldSampleN ?? 0,
            low: null,
            p25: null,
            median: item.marketMedian ?? null,
            p75: item.marketP75 ?? null,
            high: null,
          },
      viability: item.pricingViability ?? null,
    },
    margin: { unit: null, rate: item.marginRate, basis: "detail" },
    from: [...new Set([...row.from, "detail" as const])],
    checkedAt: finishedAt,
    missing: [
      ...row.missing.filter((x) => x.field !== "sale" && (item.cost == null || x.field !== "cost")),
      { field: "margin.unit", reason: "상세 확인 결과는 마진율만 남깁니다(lib/extractionRun.ts ExtractionItem) — 개당 마진은 SKU 상세에서" },
    ],
  };
}

/** 상세 확인에만 있는 SKU(그때 실시간 도매 목록에서 나온 것) */
function rowFromDetail(item: ExtractionItem, finishedAt: string): Draftless | null {
  const at = item.id.indexOf(":");
  const origin = item.id.slice(0, at);
  if (origin !== "supply" && origin !== "dome") return null;
  const base: Draftless = {
    id: item.id,
    origin,
    no: item.id.slice(at + 1),
    title: item.title,
    image: item.image,
    quadrant: "unknown",
    route: null,
    buyVia: buyViaOf(origin),
    cost: {
      amount: item.cost,
      original: item.cost ?? 0,
      currency: "KRW",
      moq: null,
      shipFee: null,
      shipBearer: null,
      url: item.url || null,
      costNote: null,
    },
    sale: { basis: "none", price: null, label: "", matchTitle: null, matchUrl: null, similarity: null, market: null, viability: null },
    margin: { unit: null, rate: null, basis: null },
    minMarginRate: minFor(origin),
    vsMin: null,
    from: [],
    checkedAt: finishedAt,
    missing: [],
  };
  return applyDetail(base, item, finishedAt);
}

const OVERSEAS = new Set(["1688", "temu", "aliexpress"]);

function rowFromOverseas(item: SourceItem): Draftless {
  const origin = item.platform as SkuOrigin;
  return {
    id: `${origin}:${item.id}`,
    origin,
    no: item.id,
    title: item.title,
    image: item.image || null,
    quadrant: "overseas",
    route: "신규등록",
    buyVia: "해외",
    cost: {
      amount: item.priceKrw ?? null,
      original: item.priceMin,
      currency: item.currency,
      moq: item.minOrderQty,
      // 배송비는 원 통화 값이라 원화 칸에 섞지 않는다
      shipFee: item.currency === "KRW" ? item.shippingPrice : null,
      shipBearer: null,
      url: item.url || null,
      costNote:
        item.priceKrw == null
          ? "환율표가 없어 원화로 환산하지 못했습니다"
          : "환율표 환산가 — 관세·부가세·국제배송 미반영(SKU 상세에서 반영 원가를 계산)",
    },
    sale: {
      basis: "none",
      price: null,
      label: "국내 판매가 미대조 — SKU 상세에서 국내 시세와 대조합니다",
      matchTitle: null,
      matchUrl: null,
      similarity: null,
      market: null,
      viability: null,
    },
    margin: { unit: null, rate: null, basis: null },
    minMarginRate: minFor(origin),
    vsMin: null,
    from: ["source"],
    checkedAt: item.collectedAt,
    missing: [],
  };
}

const VERDICT_ORDER: Record<SkuVerdict, number> = { S급: 0, 검토: 1, 관찰: 2, 탈락: 3 };

export async function buildSkus(
  db: DatabaseSync,
  keyword: string,
  extraction: ExtractionProgress | null,
  now: Date,
): Promise<{ asOf: string; body: SkusBody }> {
  const missing: Missing[] = [];
  const sources: SkuSourceStatus[] = [];
  const otherProducts: OtherProduct[] = [];

  // ① 상품단위 대조
  const matches = readMatches(db, keyword);
  if (matches.length) {
    const count = (v: string) => matches.filter((m) => m.verdict === v).length;
    const currentSame = matches.filter((m) => m.verdict === "matched" && storedSameSignal(m.dome_name, m.market_name ?? "", keyword).confidence === "same").length;
    sources.push({
      source: "match",
      label: "상품단위 대조",
      ok: true,
      count: matches.length,
      reason: `현재 기준 같은 상품 ${currentSame} · 저장 연결 재확인 필요 ${count("matched") - currentSame} · 저장 유사후보 ${count("ambiguous")} · 못 찾음 ${count("no_match")}`,
      checkedAt: matches[0].matched_date,
      stale: false,
    });
  } else {
    missing.push({ field: "match", reason: "상품단위 대조 전입니다 — [상품단위 대조]를 누르면 도매매 상위 매물을 시장과 대조합니다" });
  }

  // ② 다중 소스 저장분
  const payloads = readSourcePayloads(db, keyword, missing);
  const statusByPlatform = new Map<string, SkuSourceStatus>();
  const items = new Map<string, SourceItem>();
  for (const { payload, expiresAt } of payloads) {
    const stale = expiresAt <= now.toISOString();
    for (const attempt of payload.attempts ?? []) {
      const prev = statusByPlatform.get(attempt.platform);
      if (prev && (prev.checkedAt ?? "") >= payload.collectedAt) continue;
      statusByPlatform.set(attempt.platform, {
        source: attempt.platform,
        label: platformLabel(attempt.platform),
        ok: attempt.ok,
        count: attempt.itemCount,
        reason: attempt.ok ? null : attempt.reason || "사유 미기록",
        checkedAt: payload.collectedAt,
        stale,
      });
    }
    for (const item of payload.items ?? []) {
      const key = `${item.platform}:${item.id}`;
      const prev = items.get(key);
      if (!prev || prev.collectedAt < item.collectedAt) items.set(key, item);
    }
  }
  sources.push(...statusByPlatform.values());

  const market = readMarketSample(db, keyword);
  sources.push(
    market
      ? { source: "market", label: "시장가 표본", ok: market.n > 0, count: market.n, reason: null, checkedAt: market.date, stale: false }
      : { source: "market", label: "시장가 표본", ok: false, count: 0, reason: "시장가 표본 없음 — 신규등록 추천가를 낼 수 없습니다([빠른 조회]가 시장가를 받습니다)", checkedAt: null, stale: false },
  );

  // ③ 상세 확인(프로세스 메모리)
  const detailResult = extraction?.result ?? null;
  if (extraction) {
    sources.push({
      source: "detail",
      label: "상세 확인",
      ok: extraction.phase === "완료",
      count: extraction.picked,
      reason: extraction.running ? `진행 중 — ${extraction.phase}` : extraction.reason,
      checkedAt: extraction.finishedAt ?? extraction.startedAt,
      stale: false,
    });
    if (detailResult) {
      missing.push({ field: "detail", reason: "상세 확인 결과는 저장되지 않습니다(lib/extractionRun.ts:8-9) — 앱을 다시 켜면 사라집니다" });
    }
  }

  // ④ 저장된 도매 목록으로 resolveProducts
  const supplyList: SupplyRaw[] = [];
  const domeList: SupplyRaw[] = [];
  for (const m of matches) {
    const raw: SupplyRaw = { no: String(m.dome_no), title: m.dome_name, price: m.dome_price, shipFee: m.deli_fee, shipBearer: m.deli_who, url: null };
    (m.dome_market === "dome" ? domeList : supplyList).push(raw);
  }
  const images = new Map<string, string>();
  for (const item of items.values()) {
    if (item.matchStatus === "excluded") {
      otherProducts.push({ platform: platformLabel(item.platform), title: item.title, reason: item.matchReason ?? "다른 상품으로 판정", url: item.url || null });
      continue;
    }
    if (item.platform === "domeggook") {
      if (item.image) images.set(`dome:${item.id}`, item.image);
      if (!domeList.some((d) => d.no === item.id)) {
        domeList.push({ no: item.id, title: item.title, price: item.priceMin, moq: item.minOrderQty, shipFee: item.shippingPrice, url: item.url || null });
      }
    }
  }

  const rows = new Map<string, Draftless>();
  if (supplyList.length || domeList.length) {
    const resolved = await resolveProducts(db, { keyword, limit: 60 }, storedSupplyDeps({ supply: supplyList, dome: domeList }, now));
    if (!resolved.ok) {
      missing.push({ field: "resolve", reason: resolved.reason });
    } else {
      for (const c of resolved.data) {
        const fromSource = c.origin === "dome" && items.has(`domeggook:${c.supply?.no}`);
        const checked = fromSource ? (items.get(`domeggook:${c.supply?.no}`)?.collectedAt ?? now.toISOString()) : now.toISOString();
        rows.set(c.id, fromCandidate(c, images.get(c.id) ?? null, checked, fromSource ? ["source"] : []));
      }
    }
  }
  const fee = keywordCategoryFee(db, keyword);
  for (const m of matches) {
    const id = `${m.dome_market === "dome" ? "dome" : "supply"}:${m.dome_no}`;
    const row = rows.get(id);
    if (row) rows.set(id, applyMatch(row, m, keyword, fee));
  }
  if (detailResult && extraction) {
    const finishedAt = extraction.finishedAt ?? extraction.startedAt;
    for (const item of [...detailResult.picked, ...detailResult.newListings]) {
      const row = rows.get(item.id);
      const next = row ? applyDetail(row, item, finishedAt) : rowFromDetail(item, finishedAt);
      if (next) rows.set(item.id, next);
    }
  }
  for (const item of items.values()) {
    if (item.matchStatus === "excluded" || !OVERSEAS.has(item.platform)) continue;
    const row = rowFromOverseas(item);
    rows.set(row.id, row);
  }

  // ⑤ 초안·법무·판정
  const drafts = readSkuDrafts(db, [...new Set([...rows.values()].map((r) => r.no))]);
  const out: SkuRow[] = [...rows.values()].map((row) => {
    const withLegal = {
      ...row,
      vsMin: row.margin.rate != null ? row.margin.rate - row.minMarginRate : null,
      legal: legalJudgement({ name: row.title, keyword }),
      draft: drafts.get(row.id) ?? null,
    };
    const verdict = skuVerdict(withLegal);
    return { ...withLegal, verdict: verdict.verdict, verdictReason: verdict.reason };
  });
  out.sort(
    (a, b) =>
      VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] ||
      (b.margin.rate ?? Number.NEGATIVE_INFINITY) - (a.margin.rate ?? Number.NEGATIVE_INFINITY),
  );

  const lookedUp = matches.length > 0 || payloads.length > 0 || Boolean(extraction && !extraction.running);
  if (!lookedUp) missing.push({ field: "skus", reason: "아직 상품을 조회하지 않았습니다 — [빠른 조회]" });
  const stamps = sources.map((s) => s.checkedAt).filter((s): s is string => Boolean(s)).sort();
  return {
    asOf: stamps.at(-1) ?? now.toISOString(),
    body: { keyword, state: lookedUp ? "looked-up" : "not-looked-up", rows: out, sources, otherProducts, missing },
  };
}
