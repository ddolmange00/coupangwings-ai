import type { CompareRow, OverseasAltRes, OverseasSku, OverseasSkuRes, SkuCompareRes, SkuDetailRes, SkuLane, SkuListRes, SkuListRow } from "../src/lib/api/contract/skus.ts";

/** 가짜 S4·S5 응답(dev:mock 전용) */

const now = () => new Date().toISOString();
const row = (no: string, title: string, kw: string, cost: number, sell: number | null, origin: "supply" | "dome" = "supply", draft: SkuListRow["draft"] = null): SkuListRow => {
  const min = origin === "dome" ? 0.15 : 0.1;
  const unit = sell === null ? null : Math.round(sell * 0.88 - cost - 300);
  const rate = sell === null || unit === null ? null : unit / sell;
  const lane: SkuLane = rate === null ? "unpriced" : rate >= min ? "pass" : "below";
  return { id: `${origin}:${no}`, origin, no, title, keyword: kw, route: "EXACT", buyVia: origin === "dome" ? "사입" : "위탁", cost, shipBorne: 0, sellPrice: sell, saleLabel: sell ? "같은 상품 · naver 동일" : "시장가 없음", similarity: sell ? 0.91 : null, breakEven: Math.round(cost * 1.25), marginUnit: unit, marginRate: rate, minMarginRate: min, vsMin: rate === null ? null : rate - min, lane, verdict: lane === "pass" ? "S급" : lane === "below" ? "탈락" : "관찰", competition: "경쟁 보통", starred: kw === "경추베개", draft, matchedDate: "2026-09-23" };
};
const rows: SkuListRow[] = [
  row("5000", "스텐 수저통 3구 물빠짐 걸이형", "수저통", 5200, 11500, "supply", { id: "supply:5000@2026-09-20", status: "ai_reviewed" }),
  row("5001", "TPE 요가매트 8mm 양면 논슬립", "요가매트", 5900, 12300),
  row("5004", "메모리폼 경추베개 커버 분리형", "경추베개", 7800, 13100),
  row("6001", "라텍스 요가매트 6mm", "요가매트", 9100, 10900, "dome"),
  row("6002", "원목 수납선반 3단", "선반", 14000, null),
];

export function handleSkus(method: string, url: URL): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (method === "GET" && p === "/api/v2/sourcing/skus") {
    const lane = (url.searchParams.get("lane") ?? "pass") as SkuLane;
    const sort = url.searchParams.get("sort") === "rate" ? "rate" : "unit";
    const key = (r: SkuListRow) => (sort === "rate" ? r.marginRate : r.marginUnit) ?? -Infinity;
    const res: SkuListRes = {
      ok: true, asOf: now(), lane, sort, rows: rows.filter((r) => r.lane === lane).sort((a, b) => key(b) - key(a)),
      counts: { pass: rows.filter((r) => r.lane === "pass").length, below: rows.filter((r) => r.lane === "below").length, unpriced: rows.filter((r) => r.lane === "unpriced").length },
      matchedTotal: rows.length, latestDate: "2026-09-23", excluded: { outOfFocus: 3, legal: 1 }, reason: null,
    };
    return { status: 200, body: res };
  }
  const ov = /^\/api\/v2\/sourcing\/overseas\/([^/]+)\/([^/]+)(\/market)?$/.exec(p);
  if (ov) return overseas(method, url, ov[1] ?? "", decodeURIComponent(ov[2] ?? ""), Boolean(ov[3]));
  const cm = /^\/api\/v2\/sourcing\/skus\/([^/]+)\/([^/]+)\/(compare|overseas)$/.exec(p);
  if (cm) return cm[3] === "compare" ? compare(cm[1] ?? "", cm[2] ?? "") : alts(method);
  const m = /^\/api\/v2\/sourcing\/skus\/([^/]+)\/([^/]+)(\/match)?$/.exec(p);
  if (!m) return null;
  const [, origin = "", no = "", match] = m;
  if (origin !== "supply" && origin !== "dome") return { status: 400, body: { ok: false, reason: `해외 SKU(${origin})는 overseas 경로로 읽습니다` } };
  if (method === "POST" && match) return { status: 200, body: { ok: true, asOf: now(), verdict: "matched", marketTitle: "스텐 수저통 동일", marketPrice: 11900, similarity: 0.92, note: "사진 일치", persisted: true, persistWarning: null } };
  const r = rows.find((x) => x.no === no) ?? row(no, `도매 상품 ${no}`, "수저통", 6000, null, origin as "supply" | "dome");
  const res: SkuDetailRes = {
    ok: true, asOf: now(),
    sku: {
      origin: r.origin, no, title: r.title, image: `https://cdn.example.com/sku-${no}.jpg`, keyword: url.searchParams.get("keyword") ?? r.keyword, buyVia: r.buyVia,
      sourceUrl: `https://domeggook.com/${no}`, cost: r.cost, tiers: r.origin === "dome" ? [{ qty: 1, price: r.cost }, { qty: 30, price: Math.round(r.cost * 0.93) }] : [{ qty: 1, price: r.cost }],
      moq: r.origin === "dome" ? 30 : null, initialCapital: r.origin === "dome" ? r.cost * 30 : null, shippingFee: 3000, shippingBearer: "C", inventory: 120, optionCount: 3,
      model: "DM-100", modelUsable: true, imageReusable: true, country: "중국", categoryPath: ["생활용품", "수납"], breakEven: r.breakEven,
      sale: r.sellPrice ? { basis: "same", price: r.sellPrice, label: "같은 상품 · naver 스텐 수저통 동일 · 유사도 0.91" } : { basis: "none", price: null, label: "아직 시장가 대조 전" },
      marginUnit: r.marginUnit, marginRate: r.marginRate, minMarginRate: r.minMarginRate, vsMin: r.vsMin, route: r.sellPrice ? "EXACT" : null, verdict: r.verdict,
      verdictReason: r.lane === "pass" ? "최소마진 이상 + 같은 상품 확인(EXACT)" : r.lane === "below" ? "최소마진 미달" : "판매가 근거가 없어 마진을 모릅니다 — [시장가 대조]",
      matches: r.sellPrice ? [{ source: "naver", title: "스텐 수저통 동일", price: r.sellPrice, similarity: 0.91, verdict: "matched", note: "사진 일치", date: "2026-09-23", keyword: r.keyword }] : [],
      legal: { hits: [], worst: null, reason: null, blocked: false, needsAck: false, summary: "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)" },
      difficulty: { level: "보통", reasons: ["옵션 3가지 — 품절 감시 부담"] }, certReason: "자동 확인 불가 — 도매꾹 API 에 인증 데이터가 없습니다(실측). 공급사에 KC·전파인증 번호를 확인한 뒤 등록하십시오.",
      registerHref: `/review/new?origin=${r.origin}&no=${no}&keyword=${encodeURIComponent(r.keyword)}`, blockReason: null,
    },
  };
  return { status: 200, body: res };
}

// ── #18c 비교표 · #20 해외 교차 확인 · #18b 해외 SKU
function compare(origin: string, no: string): { status: number; body: SkuCompareRes } {
  const cost = rows.find((x) => x.no === no)?.cost ?? 6000;
  const row = (o: "supply" | "dome"): CompareRow =>
    o === "dome" && no.endsWith("1")
      ? { via: "사입", origin: "dome", available: false, reason: "도매꾹에 없는 상품번호입니다", cost: null, moq: null, initialCapital: null, tiers: [], shippingFee: null, shippingBearer: null, inventory: null, breakEven: null, marginUnit: null, marginRate: null, minMarginRate: 0.15, pass: null, current: origin === "dome" }
      : {
          via: o === "dome" ? "사입" : "위탁", origin: o, available: true, reason: null, cost: o === "dome" ? Math.round(cost * 0.82) : cost, moq: o === "dome" ? 30 : null, initialCapital: o === "dome" ? Math.round(cost * 0.82) * 30 : null,
          tiers: o === "dome" ? [{ qty: 1, price: Math.round(cost * 0.82) }, { qty: 100, price: Math.round(cost * 0.76) }] : [], shippingFee: 3000, shippingBearer: "C", inventory: 120,
          breakEven: Math.round(cost * (o === "dome" ? 1.05 : 1.28)), marginUnit: o === "dome" ? 3100 : 1900, marginRate: o === "dome" ? 0.26 : 0.16, minMarginRate: o === "dome" ? 0.15 : 0.1, pass: true, current: origin === o,
        };
  return { status: 200, body: { ok: true, asOf: now(), salePrice: 11900, saleLabel: "같은 상품 대조가 · naver 스텐 수저통 동일", rows: [row("supply"), row("dome")] } };
}
function alts(method: string): { status: number; body: OverseasAltRes } | null {
  if (method !== "POST") return null;
  return { status: 200, body: { ok: true, asOf: now(), query: "stainless spoon holder 3 slot", translated: true, translateNote: null, minMarginRate: 0.15, salePrice: 11900, fxReason: null, importRatesReady: true, cached: false, items: [
    { name: "Stainless Steel Utensil Holder 3 Compartment", site: "AliExpress", url: "https://www.aliexpress.com/item/1.html", currency: "USD", priceValue: 3.2, krw: 4320, landedKrw: 4670, shippingMissing: true, dutyLabel: "관세 8%(주방용품)", vatPrepay: 470, moq: "1", landedReason: null, marginUnit: 5100, marginRate: 0.43, pass: true },
    { name: "304 spoon holder drain rack", site: "1688", url: "https://detail.1688.com/offer/2.html", currency: "CNY", priceValue: 58, krw: 10900, landedKrw: 11770, shippingMissing: true, dutyLabel: "관세 8%(주방용품)", vatPrepay: 1180, moq: "2", landedReason: null, marginUnit: -2300, marginRate: -0.19, pass: false },
    { name: "Temu utensil caddy", site: "Temu", url: null, currency: null, priceValue: null, krw: null, landedKrw: null, shippingMissing: true, dutyLabel: null, vatPrepay: null, moq: null, landedReason: "가격을 읽지 못했습니다", marginUnit: null, marginRate: null, pass: null },
  ] } };
}
let marketLoaded = false;
function overseas(method: string, url: URL, platform: string, id: string, market: boolean): { status: number; body: OverseasSkuRes | { ok: false; reason: string } } {
  if (market && method === "POST") marketLoaded = true;
  const keyword = url.searchParams.get("keyword") ?? "";
  const sku: OverseasSku = {
    platform: platform as OverseasSku["platform"], platformLabel: platform === "1688" ? "1688" : platform === "temu" ? "Temu" : "AliExpress", id, keyword, title: "코르크 요가매트 5mm 친환경 TPE 양면",
    image: null, url: "https://detail.1688.com/offer/5.html", currency: "CNY", priceOriginal: 42, priceKrw: 7900, fxRate: 188, shippingOriginal: null, moq: 2, seller: "义乌某工厂", rating: 4.7, reviewCount: 311, salesText: "월 3천+",
    firstSeen: "2026-09-18T02:00:00Z", lastSeen: "2026-09-23T02:00:00Z", sourceNote: "검색 인덱스 경유 — 원문 시점 보증 못 함",
    market: marketLoaded ? { collectedAt: now(), sampleN: 38, attempts: [{ platform: "naver", ok: true, itemCount: 30, reason: "" }, { platform: "coupang", ok: false, itemCount: 0, reason: "크롤러 시간 초과" }] } : null,
    opportunity: marketLoaded ? { priceKrw: 7900, shippingKrw: null, landedCostKrw: 8530, shippingMissing: true, dutyKrw: 630, vatPrepayKrw: 916, marketSampleN: 30, soldSampleN: 12, marketLow: 12900, marketP25: 17900, marketMedian: 22900, marketP75: 29800, marketHigh: 45000, floorPrice: 12600, suggestedPrice: 22900, marginRate: 0.47, marginKrw: 10700, minMarginRate: 0.15, viability: "viable", priceGapRatio: 2.7, priceGapWarning: false, autoReady: false, note: "국제배송비 미확정 — 현재 수입원가는 하한입니다. 후보 추천은 가능하지만 자동 등록은 보류합니다." } : null,
    legal: { hits: [], worst: null, reason: null, blocked: false, needsAck: false, summary: "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)" },
  };
  return { status: 200, body: { ok: true, asOf: now(), sku } };
}
