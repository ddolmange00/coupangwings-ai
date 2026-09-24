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
import { minMarginRateFor } from "../../../../lib/sourcingPolicy.ts";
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

export function skuVerdict(row: Omit<SkuRow, "verdict" | "verdictReason">): { verdict: SkuVerdict; reason: string } {
  if (row.legal.blocked) return { verdict: "탈락", reason: `법무 차단 — ${row.legal.summary}` };
  const rate = row.margin.rate;
  if (rate != null && rate < row.minMarginRate) {
    return { verdict: "탈락", reason: `마진율 ${pct(rate)} < 최소마진 ${pct(row.minMarginRate)}(${row.buyVia})` };
  }
  if (row.sale.viability === "uncompetitive") {
    return {
      verdict: "탈락",
      reason: `최소마진을 지키는 하한이 시장 75% 가격보다 높습니다${row.sale.market?.p75 != null ? `(75% ${won(row.sale.market.p75)})` : ""}`,
    };
  }
  if (rate == null) return { verdict: "관찰", reason: `판매가 미확인 — ${row.sale.label}` };
  if (row.route === "EXACT") {
    return { verdict: "S급", reason: `같은 상품 확인 · 마진율 ${pct(rate)} ≥ 최소마진 ${pct(row.minMarginRate)}` };
  }
  if (row.route === "신규등록" && (row.sale.viability === "strong" || row.sale.viability === "viable")) {
    return { verdict: "검토", reason: `신규등록 · 마진율 ${pct(rate)} ≥ 최소마진 ${pct(row.minMarginRate)} · 시장 표본 충분(${row.sale.viability})` };
  }
  if (row.route === null) {
    return { verdict: "관찰", reason: `경로 미정 — 같은 상품·비슷한 상품 대조 전(참고 마진율 ${pct(rate)})` };
  }
  return { verdict: "관찰", reason: `표본 부족(${row.sale.viability ?? "판매 흔적 미확인"}) — 참고 마진율 ${pct(rate)}` };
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
}

/** 이 키워드의 최신 대조 회차 전량 — productMatches(lib/db.ts:1215)와 같은 회차 규칙(읽기 핸들 하나로 읽으려고 같은 SQL) */
function readMatches(db: DatabaseSync, keyword: string): MatchRow[] {
  if (!tableExists(db, "product_match")) return [];
  return db
    .prepare(
      `SELECT dome_no, dome_market, dome_name, dome_price, deli_fee, deli_who, market_source, market_name, market_price,
              similarity, verdict, verdict_note, margin, margin_rate, matched_date
         FROM product_match
        WHERE keyword = ? AND matched_date = (SELECT MAX(matched_date) FROM product_match WHERE keyword = ?)`,
    )
    .all(keyword, keyword) as unknown as MatchRow[];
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
function readDrafts(db: DatabaseSync, nos: string[]): Map<string, { id: string; status: DraftStatus; updatedAt: string }> {
  const out = new Map<string, { id: string; status: DraftStatus; updatedAt: string }>();
  if (!nos.length || !tableExists(db, "product_draft")) return out;
  const rows = db
    .prepare(
      `SELECT id, supply_source, supply_no, status, updated_at FROM product_draft
        WHERE supply_no IN (${nos.map(() => "?").join(",")}) ORDER BY updated_at DESC`,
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

function fromCandidate(c: ProductCandidate, image: string | null, checkedAt: string, from: SkuRow["from"]): Draftless {
  const origin = c.origin as SkuOrigin;
  const s = c.suggested;
  const saleMissing = c.missing.find((m) => m.field === "sale")?.reason ?? "판매 근거 없음";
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
      costNote: null,
    },
    sale: s
      ? {
          basis: s.marketEvidence?.source === "band" ? "band" : s.marketEvidence?.source === "keyword" ? "pool" : "none",
          price: s.price,
          label: s.basis,
          matchTitle: null,
          matchUrl: null,
          similarity: null,
          market: s.marketEvidence ?? null,
          viability: s.viability ?? null,
        }
      : { basis: "none", price: null, label: saleMissing, matchTitle: null, matchUrl: null, similarity: null, market: null, viability: null },
    margin: s ? { unit: s.margin, rate: s.marginRate, basis: "suggested" } : { unit: null, rate: null, basis: null },
    minMarginRate: minFor(origin),
    vsMin: null,
    from,
    checkedAt,
    missing: [...c.missing],
  };
}

/** 상품단위 대조 결과를 겹친다 — matched 면 같은 상품(EXACT)·확정 마진 */
function applyMatch(row: Draftless, m: MatchRow): Draftless {
  const note = m.verdict_note ?? "";
  if (m.verdict === "matched" && m.market_price != null) {
    return {
      ...row,
      quadrant: "confirmed",
      route: "EXACT",
      sale: {
        basis: "same",
        price: m.market_price,
        label: `같은 상품 · ${m.market_source ?? "시장"} ${won(m.market_price)}${m.similarity != null ? ` · 유사도 ${m.similarity.toFixed(2)}` : ""}${note ? ` — ${note}` : ""}`,
        matchTitle: m.market_name,
        matchUrl: null,
        similarity: m.similarity,
        market: null,
        viability: null,
      },
      margin: { unit: m.margin, rate: m.margin_rate, basis: "confirmed" },
      from: [...new Set([...row.from, "match" as const])],
      checkedAt: m.matched_date,
      missing: row.missing.filter((x) => x.field !== "sale"),
    };
  }
  return {
    ...row,
    // ambiguous = 같은 상품은 없고 비슷한 것들이 팔린다(시세 밴드) · no_match = 비슷한 것조차 못 찾음
    quadrant: m.verdict === "ambiguous" ? "band" : "unknown",
    route: m.verdict === "ambiguous" ? "신규등록" : null,
    sale: { ...row.sale, label: note ? `${note} · ${row.sale.label}` : row.sale.label },
    from: [...new Set([...row.from, "match" as const])],
    checkedAt: m.matched_date,
  };
}

/** 상세 확인(products/extract) 결과를 겹친다 — 시장 짝·밴드를 실제로 조회한 값이라 목록 추정보다 앞선다 */
function applyDetail(row: Draftless, item: ExtractionItem, finishedAt: string): Draftless {
  const exact = item.pricingMode === "exact";
  return {
    ...row,
    image: item.image ?? row.image,
    quadrant: exact ? "confirmed" : "band",
    route: exact ? "EXACT" : "신규등록",
    sale: {
      basis: exact ? "same" : "band",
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
      ...row.missing.filter((x) => x.field !== "sale"),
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
    sources.push({
      source: "match",
      label: "상품단위 대조",
      ok: true,
      count: matches.length,
      reason: `같은 상품 ${count("matched")} · 비슷한 상품 ${count("ambiguous")} · 못 찾음 ${count("no_match")}`,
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
  for (const m of matches) {
    const id = `${m.dome_market === "dome" ? "dome" : "supply"}:${m.dome_no}`;
    const row = rows.get(id);
    if (row) rows.set(id, applyMatch(row, m));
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
  const drafts = readDrafts(db, [...new Set([...rows.values()].map((r) => r.no))]);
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
