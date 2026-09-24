import type { SkuDetailRes, SkuLane, SkuListRes, SkuListRow } from "../src/lib/api/contract/skus.ts";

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
  const m = /^\/api\/v2\/sourcing\/skus\/([^/]+)\/([^/]+)(\/match)?$/.exec(p);
  if (!m) return null;
  const [, origin = "", no = "", match] = m;
  if (origin !== "supply" && origin !== "dome") return { status: 501, body: { ok: false, reason: `해외 SKU(${origin}) 상세는 아직 이전 화면입니다` } };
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
      registerHref: `/products/new?no=${no}&market=${r.origin}`, blockReason: null,
    },
  };
  return { status: 200, body: res };
}
