import { NextRequest } from "next/server";
import { searchGlobal, type GlobalItem } from "@/lib/exa";
import { fxTable, normalizeCurrency, toKrw } from "@/lib/fx";
import { importRatesReady, landedCost } from "@/lib/importCost";

export const dynamic = "force-dynamic";

/**
 * 해외 소싱 후보(알리·테무·1688) — **참고 채널**.
 *
 * 🔴 캐시는 키워드당 1일이다. Exa deep + livecrawl 은 17초·유료 크레딧이라
 *    화면을 열 때마다 태우면 안 된다. 하루 단위로 보는 값이기도 하다.
 * 🔴 실패를 빈 배열로 삼키지 않는다 — 키가 없으면 발급 안내가 곧 화면 내용이다.
 */

const TTL_MS = 24 * 60 * 60_000;
/** 캐시 스키마 버전 — 올리면 옛 정규식 시절 결과가 자동으로 버려진다 */
const CACHE_VERSION = 2;

export interface EnrichedItem extends GlobalItem {
  /** 환산 원화(상품가). 통화/가격이 없거나 환율표에 없는 통화면 null */
  krw: number | null;
  /** 적용 환율 — 화면이 근거를 그대로 보여줄 수 있게 */
  rate: number | null;
  /** 🔴 사업자 매입원가 = CIF + 관세 (부가세 **제외** — 매입세액 공제) */
  landedKrw: number | null;
  /** 통관 시 선납하는 수입부가세 — 원가가 아니라 운전자본 */
  vatPrepay: number | null;
  dutyRate: number | null;
  dutyLabel: string | null;
  shippingMissing: boolean;
  landedReason: string | null;
}

interface Entry {
  v: number;
  at: number;
  payload: unknown;
}

const KEY = Symbol.for("coupangwings.globalSourcing");
const g = globalThis as unknown as Record<symbol, Map<string, Entry> | undefined>;
const cache: Map<string, Entry> = (g[KEY] ??= new Map());

export async function GET(req: NextRequest) {
  // name 이 오면 **상품명 기준**으로 검색한다(상품 상세용) — 키워드보다 훨씬 좁게 잡힌다
  const name = req.nextUrl.searchParams.get("name")?.trim();
  const keyword = name || req.nextUrl.searchParams.get("keyword")?.trim();
  if (!keyword) {
    return Response.json({ ok: false, reason: "keyword 또는 name 이 필요합니다" }, { status: 400 });
  }

  const now = Date.now();
  for (const [k, v] of cache) {
    if (now - v.at >= TTL_MS || v.v !== CACHE_VERSION) cache.delete(k);
  }

  const hit = cache.get(keyword);
  if (hit) return Response.json({ ...(hit.payload as object), cached: true });

  const r = await searchGlobal(keyword);
  if (!r.ok) {
    // 실패는 캐시하지 않는다 — 키를 넣은 직후 바로 되게
    return Response.json({ ok: false, keyword, reason: r.reason });
  }

  // 환율은 별도 실패 축이다 — 없어도 현지가는 보여준다
  const fx = await fxTable();
  const table = fx.ok ? fx.data : null;

  const items: EnrichedItem[] = r.data.items.map((it) => {
    const cur = normalizeCurrency(it.currency);
    const conv = table && cur && it.priceValue ? toKrw(it.priceValue, cur, table) : null;

    // 관세·부가세 반영 (RESEARCH §3.5). 배송비는 미공표라 null — 화면이 입력받는다.
    const landed =
      conv === null
        ? ({ ok: false, reason: "환산가 없음" } as const)
        : landedCost({ priceKrw: conv.krw, shippingKrw: null, hint: it.name });

    return {
      ...it,
      currency: cur ?? it.currency,
      krw: conv?.krw ?? null,
      rate: conv?.rate ?? null,
      landedKrw: landed.ok ? landed.cost : null,
      vatPrepay: landed.ok ? landed.vatPrepay : null,
      dutyRate: landed.ok ? landed.dutyRate : null,
      dutyLabel: landed.ok ? landed.dutyLabel : null,
      shippingMissing: landed.ok ? landed.shippingMissing : true,
      landedReason: landed.ok ? null : landed.reason,
    };
  });

  const payload = {
    ok: true,
    keyword,
    query: r.data.query,
    translated: r.data.translated,
    translateNote: r.data.translateNote,
    tookMs: r.data.tookMs,
    items,
    fx: table ? { updatedAt: table.updatedAt, krwPerUsd: table.toKrw.USD ?? null } : null,
    fxReason: fx.ok ? null : fx.reason,
    /** 관·부가세 반영 여부 — false 면 화면이 "대기" 라벨을 띄운다 */
    importRatesReady: importRatesReady(),
    cached: false,
  };

  cache.set(keyword, { v: CACHE_VERSION, at: now, payload });
  return Response.json(payload);
}
