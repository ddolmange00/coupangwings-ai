import type { CheckRes, ChecksRes, ListingChip, ListingCheck, MarketRef, PriceAction, PriceSuggestion, ProductRes, ProductRow, ProductsRes, StatusEvent } from "../src/lib/api/contract/products.ts";

/**
 * 흉내 판정 — 진짜 규칙은 lib/listingCheck.ts(시험: tests/listingCheck.test.ts). 그 파일은 lib/margin.ts 를 거쳐 화면 tsconfig(엄격)에 안 맞는
 * 파일들을 끌고 와 여기서 import 하지 않는다. 같은 순서(최소마진 → 판매 흔적 있는 같은 상품 ±10%)를 짧게 옮겼다 — 화면 모양 확인용.
 */
const REJECT_REASON_UNKNOWN = "사유 모름 — 쿠팡 응답에 반려 설명이 없습니다. 쿠팡 Wing 상품 목록의 반려 사유를 확인하십시오";
function listingChip(statusName: string | null, blocked = false): ListingChip {
  const s = statusName ?? "";
  if (!s) return "unknown";
  if (s.includes("반려")) return "rejected";
  if (s.includes("삭제")) return "deleted";
  if (s.includes("임시저장")) return "draft";
  if (s.includes("승인완료")) return blocked ? "limited" : "approved";
  if (s.includes("대기") || s.includes("심사") || s.includes("요청")) return "pending";
  return "unknown";
}
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
function marginAt(p: number, cost: number, ship: number, rate: number) {
  const fee = Math.round(p * rate);
  const m = p - cost - ship - fee - Math.round(fee * 0.1);
  return { margin: m, marginRate: m / p };
}
function minPriceOf(cost: number, ship: number, rate: number, min: number): number {
  let p = Math.ceil((cost + ship) / (1 - rate * 1.1 - min));
  while (marginAt(p, cost, ship, rate).marginRate < min) p += 1;
  return Math.ceil(p / 10) * 10;
}
function mockSuggest(it: { vendorItemId: string | null; itemName: string; salePrice: number | null }, cost: { cost: number; shipping: number } | undefined, rate: number, min: number, minLabel: string, m: MarketRef | null): PriceSuggestion {
  const base = { vendorItemId: it.vendorItemId, itemName: it.itemName, salePrice: it.salePrice, cost: cost?.cost ?? null, costNote: cost ? `원가 장부 ${won(cost.cost)} · 배송 ${won(cost.shipping)}` : "", shipping: cost?.shipping ?? null };
  if (!cost || it.salePrice === null) return { ...base, margin: null, marginRate: null, minPrice: null, action: "unknown", suggested: null, marginAfter: null, marginRateAfter: null, reasons: ["원가 모름 — 원가 장부에 이 상품이 없습니다. 상품 상세의 원가 칸을 채우면 점검합니다"], applyBlock: null };
  const price = it.salePrice;
  const now = marginAt(price, cost.cost, cost.shipping, rate);
  const minPrice = minPriceOf(cost.cost, cost.shipping, rate, min);
  const reasons: string[] = [];
  const done = (action: PriceAction, suggested: number | null): PriceSuggestion => {
    const after = suggested === null ? null : marginAt(suggested, cost.cost, cost.shipping, rate);
    const applyBlock = suggested === null ? null : it.vendorItemId === null ? "승인 전(임시저장)이라 쿠팡이 옵션ID 를 아직 주지 않았습니다 — 승인된 뒤에 바꿀 수 있습니다" : null;
    return { ...base, margin: now.margin, marginRate: now.marginRate, minPrice, action, suggested, marginAfter: after?.margin ?? null, marginRateAfter: after?.marginRate ?? null, reasons, applyBlock };
  };
  const line = m ? `같은 상품 ${won(m.total)} · 리뷰 ${m.reviewCount ?? "모름"}개 · ${m.at?.slice(0, 10)} ${m.source === "draft" ? "초안 근거" : "상품 대조"}` : "";
  if (now.marginRate < min) {
    reasons.push(`지금 마진 ${pct(now.marginRate)}(${won(now.margin)}) — ${minLabel}보다 낮습니다`, `최소마진가 ${won(minPrice)}으로 올리면 마진 ${pct(marginAt(minPrice, cost.cost, cost.shipping, rate).marginRate)}`);
    return done("raise", minPrice);
  }
  reasons.push(`지금 마진 ${pct(now.marginRate)}(${won(now.margin)}) — ${minLabel} 이상`);
  if (!m) { reasons.push("같은 상품 시세 기록이 없습니다 — 마진만 확인했습니다"); return done("keep", null); }
  if (!m.usable) { reasons.push(`참고: ${line} — ${m.why}`); return done("keep", null); }
  const gap = (price - m.total) / price;
  if (gap > 0.1) {
    const target = Math.floor(m.total / 10) * 10;
    if (target < minPrice) { reasons.push(`${line} — 우리보다 ${pct(gap)} 쌉니다`, `따라가면 최소마진가 ${won(minPrice)} 아래라 가격으로는 이기기 어렵습니다 — 유지(또는 상품 재검토)`); return done("keep", null); }
    reasons.push(`${line} — 우리보다 ${pct(gap)} 쌉니다`, `${won(target)}으로 맞춰도 마진 ${pct(marginAt(target, cost.cost, cost.shipping, rate).marginRate)} — 최소마진 이상`);
    return done("match", target);
  }
  if (-gap > 0.1) {
    const target = Math.floor(m.total / 10) * 10 - 10;
    reasons.push(`${line} — 우리가 ${pct(-gap)} 싸게 팔고 있습니다`, `${won(target)}으로 올려도 같은 상품보다 10원 쌉니다 — 마진 ${pct(marginAt(target, cost.cost, cost.shipping, rate).marginRate)}`);
    return done("up", target);
  }
  reasons.push(`${line} — 우리 값과 ±10.0% 안이라 유지`);
  return done("keep", null);
}
function summarizePrice(items: readonly PriceSuggestion[]): { action: PriceAction; needs: boolean; headline: string | null } {
  const order: PriceAction[] = ["raise", "match", "up", "keep", "unknown"];
  const action = order.find((a) => items.some((i) => i.action === a)) ?? "unknown";
  const hit = items.filter((i) => i.action === action);
  const f = hit[0];
  const label: Record<PriceAction, string> = { raise: "최소마진 미달 — 올림", match: "같은 상품이 더 쌈 — 내림", up: "같은 상품보다 너무 쌈 — 올림", keep: "유지", unknown: "모름" };
  const move = f && f.suggested !== null && f.salePrice !== null ? ` · ${won(f.salePrice)} → ${won(f.suggested)}` : "";
  const many = items.length > 1 && action !== "keep" ? ` · 옵션 ${items.length}개 중 ${hit.length}개` : "";
  return { action, needs: action === "raise" || action === "match" || action === "up", headline: action === "unknown" ? `모름 — ${f?.reasons[0] ?? ""}` : `${label[action]}${move}${many}` };
}

/** 가짜 S9·S10 응답(dev:mock 전용) — 상품 5개. 옵션 변경·원가는 메모리에만. */

const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

const baseRows: Omit<ProductRow, "chip" | "check">[] = [
  { sellerProductId: "15000500", name: "스텐 수저통 3구 물빠짐 걸이형", status: "승인완료", brand: "데몬", createdAt: "2026-09-20", violations: [], alerts: 1, alertLabel: "품절 · 도매 재고 0", floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "민수", at: ago(90), draftId: "supply:5000@2026-09-20" } , mode: "domestic" },
  { sellerProductId: "15000501", name: "TPE 요가매트 8mm 양면 논슬립", status: "승인완료", brand: null, createdAt: "2026-09-18", violations: [{ code: "MOTA_V2", label: "필수 구매옵션 미입력", severity: "노출제한" }], alerts: 0, alertLabel: null, floor: { status: "below", floor: 12400, reason: "판매가 11,900원 < 손익분기 12,400원" }, costSet: true, registration: { via: "app", by: "대표", at: ago(150), draftId: null } , mode: "overseas_proxy" },
  { sellerProductId: "15000502", name: "메모리폼 경추베개", status: "승인대기", brand: null, createdAt: "2026-09-23", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: false, registration: { via: "app", by: "민수", at: ago(20), draftId: null } , mode: "overseas_stock" },
  { sellerProductId: "14000011", name: "외부 등록 캠핑 랜턴", status: "승인완료", brand: "캠프", createdAt: "2026-08-02", violations: [{ code: "ATTR", label: "옵션 수정 필요", severity: "노출낮음" }], alerts: 0, alertLabel: null, floor: { status: "ok", floor: 9000, reason: "통과" }, costSet: true, registration: { via: "external", by: null, at: null, draftId: null } , mode: null },
  { sellerProductId: "15000504", name: "1688 실리콘 접이식 바구니 3종 세트", status: "승인완료", brand: null, createdAt: "2026-10-08", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "대표", at: ago(40), draftId: null }, mode: "overseas_proxy" },
  { sellerProductId: "15000505", name: "타오바오 원목 모니터 받침대 2단", status: "승인완료", brand: null, createdAt: "2026-10-05", violations: [], alerts: 0, alertLabel: null, floor: { status: "ok", floor: 15800, reason: "통과" }, costSet: true, registration: { via: "app", by: "민수", at: ago(120), draftId: null }, mode: "overseas_stock" },
  { sellerProductId: "15000506", name: "실리콘 주방 집게 2P 내열 조리도구", status: "승인반려", brand: null, createdAt: "2026-10-09", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "민수", at: ago(30), draftId: "supply:5006@2026-10-08" }, mode: "domestic" },
  { sellerProductId: "15000503", name: "로우 캠핑체어 폴딩", status: "임시저장", brand: null, createdAt: "2026-09-24", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "대표", at: ago(1), draftId: "supply:5003@2026-09-23" } , mode: "domestic" },
];

const items = new Map<string, { vendorItemId: string | null; itemName: string; modelNo: string | null; salePrice: number | null; quantity: number | null }[]>([
  ["15000501", [{ vendorItemId: "8800101", itemName: "블루 8mm", modelNo: null, salePrice: 11900, quantity: 15 }, { vendorItemId: "8800102", itemName: "퍼플 8mm", modelNo: null, salePrice: 11900, quantity: 9 }, { vendorItemId: "8800103", itemName: "그레이 8mm", modelNo: null, salePrice: 11900, quantity: 4 }]],
  ["15000504", [{ vendorItemId: "8800401", itemName: "3종 세트", modelNo: null, salePrice: 14900, quantity: 30 }]],
  ["15000506", [{ vendorItemId: null, itemName: "블랙 2P", modelNo: null, salePrice: 7900, quantity: 50 }]],
  ["15000500", [{ vendorItemId: "8800001", itemName: "화이트", modelNo: "DM-100", salePrice: 11500, quantity: 20 }, { vendorItemId: "8800002", itemName: "블랙", modelNo: "DM-100", salePrice: 11500, quantity: 0 }]],
  ["15000503", [{ vendorItemId: null, itemName: "1개", modelNo: "DM-103", salePrice: 13900, quantity: 42 }]],
]);
const costs = new Map<string, { cost: number; shipping: number; updatedAt: string }>([
  ["15000500", { cost: 5200, shipping: 3000, updatedAt: ago(90) }],
  ["15000501", { cost: 7400, shipping: 3000, updatedAt: ago(150) }],
  ["15000503", { cost: 6100, shipping: 3000, updatedAt: ago(1) }],
  ["15000504", { cost: 5800, shipping: 3000, updatedAt: ago(40) }],
  ["15000505", { cost: 9800, shipping: 3500, updatedAt: ago(120) }],
  ["15000506", { cost: 2600, shipping: 3000, updatedAt: ago(30) }],
]);

/** 흉내 점검 — 판정은 진짜 규칙(lib/listingCheck.ts)으로 계산한다(화면과 규칙이 어긋나지 않게) */
const MARKET: Record<string, { title: string; price: number; shippingFee: number | null; reviewCount: number | null; at: string; source: "draft" | "match" }> = {
  "15000500": { title: "스텐 수저통 3구 물빠짐 걸이형 주방 수저꽂이", price: 13900, shippingFee: 0, reviewCount: 412, at: ago(72), source: "match" },
  "15000504": { title: "실리콘 접이식 바구니 3종 세트 캠핑 수납", price: 11900, shippingFee: 0, reviewCount: 88, at: ago(50), source: "draft" },
  "15000505": { title: "원목 모니터 받침대 2단 선반", price: 21900, shippingFee: 3000, reviewCount: 0, at: ago(200), source: "draft" },
};
const HISTORY: Record<string, StatusEvent[]> = {
  "15000506": [
    { status: "승인반려", comment: "대표 이미지에 타사 로고가 보입니다. 로고가 없는 이미지로 바꾼 뒤 다시 승인요청하십시오.", by: "쿠팡 셀러 시스템", at: ago(26) },
    { status: "승인대기중", comment: "판매자(A0000000) 승인 요청 후 대기중", by: "민수", at: ago(29) },
    { status: "임시저장", comment: "판매자(A0000000) 임시저장", by: "민수", at: ago(30) },
  ],
  "15000502": [
    { status: "승인대기중", comment: "판매자(A0000000) 승인 요청 후 대기중", by: "민수", at: ago(19) },
    { status: "임시저장", comment: "판매자(A0000000) 임시저장", by: "민수", at: ago(20) },
  ],
};
const approvalAsked = new Map<string, { at: string; by: string }>();

function checkOf(r: Omit<ProductRow, "chip" | "check">): ListingCheck | null {
  if (r.registration.via !== "app" || !r.mode) return null;
  const id = r.sellerProductId;
  const chip = listingChip(r.status, r.violations.some((v) => v.severity === "노출제한"));
  const minMarginRate = r.mode === "domestic" ? 0.1 : 0.15;
  const minLabel = r.mode === "domestic" ? "국내 위탁 최소 10%" : "해외 매입 최소 15%";
  const cost = costs.get(id);
  const mk = MARKET[id];
  const market: MarketRef | null = mk
    ? { ...mk, url: "https://smartstore.naver.com/main/products/0", total: mk.price + (mk.shippingFee ?? 0), usable: (mk.reviewCount ?? 0) > 0, why: (mk.reviewCount ?? 0) > 0 ? null : "리뷰 0개 — 팔린 흔적이 없어 가격 근거로 쓰지 않습니다", packCount: 1, perUnit: null }
    : null;
  const its = items.get(id) ?? [{ vendorItemId: chip === "draft" ? null : `77${id.slice(-3)}`, itemName: "1개", modelNo: null, salePrice: 11900, quantity: 10 }];
  const suggestions = its.map((it) =>
    mockSuggest(it, cost, 0.108, minMarginRate, minLabel, market),
  );
  const sum = summarizePrice(suggestions);
  const history = HISTORY[id] ?? (r.status ? [{ status: r.status, comment: r.status, by: "쿠팡 셀러 시스템", at: r.registration.at }] : []);
  const rejectHit = chip === "rejected" ? history.find((e) => e.status.includes("반려")) : undefined;
  const asked = approvalAsked.get(id);
  return {
    sellerProductId: id, name: r.name, draftId: r.registration.draftId, mode: r.mode, statusName: r.status, chip,
    statusAt: history[0]?.at ?? null,
    reject: chip === "rejected" ? { reason: rejectHit?.comment ?? REJECT_REASON_UNKNOWN, at: rejectHit?.at ?? null } : null,
    history,
    approval: { canRequest: chip === "draft", why: chip === "draft" ? null : `지금 상태가 '${r.status}'입니다 — 승인요청은 임시저장 상태에서만 보낼 수 있습니다`, requestedAt: asked?.at ?? null, requestedBy: asked?.by ?? null },
    checkedAt: ago(0.5), checkError: null,
    price: {
      minMarginRate, minLabel, fee: { rate: 0.108, label: "등록 카테고리 · 2019 공개 수수료표 «생활용품» 10.8%(흉내)" }, costAt: cost?.updatedAt ?? null,
      market, band: mk ? { median: mk.price + 1000, n: 6, at: mk.at } : null,
      items: suggestions, action: sum.action, needs: sum.needs, headline: sum.headline, warnings: [],
    },
    // 흉내 — 승인완료는 판매중, 그 밖은 판매 상태 모름 · 같은 상품 페이지는 첫 상품만 다른 판매자 페이지에 붙은 모양
    sale: chip === "approved" || chip === "limited"
      ? { total: suggestions.length, onSale: suggestions.length, stopped: 0, soldOut: 0, unknown: 0, label: "판매중", tone: "ok" }
      : null,
    catalog: chip === "approved" && id.endsWith("1")
      ? { productId: `9${id}`, url: `https://www.coupang.com/vp/products/9${id}`, otherSellers: 3, winnerPrice: 9900, winnerSeller: "다른가게", ourPrice: 11900, losing: true, note: "같은 상품 페이지에 다른 판매자 3명 · 위너 다른가게 9,900원 < 우리 11,900원 — 고객에게 우리 상품이 보이지 않습니다", at: ago(0.5) }
      : null,
  };
}

function rowsNow(): ProductRow[] {
  return baseRows.map((r) => {
    const c = checkOf(r);
    return {
      ...r,
      chip: listingChip(r.status, r.violations.some((v) => v.severity === "노출제한")),
      check: c ? { needsPrice: c.price.needs, priceAction: c.price.action, priceHeadline: c.price.headline, rejectReason: c.reject?.reason ?? null, checkedAt: c.checkedAt, sale: c.sale ? { label: c.sale.label, tone: c.sale.tone } : null, catalogWarning: c.catalog?.losing ? c.catalog.note : null } : null,
    };
  });
}
const writes: { at: string; action: string; by: string | null; target: string | null; result: "ok" | "fail" | "attempt"; reason: string | null; detail: string | null }[] = [
  { at: ago(90), action: "상품 등록", by: "민수", target: "5000", result: "ok", reason: null, detail: "판매가 11,500원" },
];

export function handleProducts(method: string, url: URL, body: string): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (p === "/api/v2/products/checks" && (method === "GET" || method === "POST")) {
    const checks = baseRows.map(checkOf).filter((c): c is ListingCheck => c !== null);
    const res: ChecksRes = { ok: true, asOf: now(), rows: checks, refreshed: method === "POST", errors: [], truncated: null, oldestCheckedAt: ago(0.5), issues: [] };
    return { status: 200, body: res };
  }
  const chk = /^\/api\/v2\/products\/(\d+)\/check$/.exec(p);
  if (method === "GET" && chk) {
    const r = baseRows.find((x) => x.sellerProductId === chk[1]);
    const c = r ? checkOf(r) : null;
    const res: CheckRes = { ok: true, asOf: now(), check: c, reason: c ? null : "이 앱으로 등록한 상품이 아니라 등록 상태·가격 점검을 하지 않습니다(원가·등록 근거가 없습니다)", live: Boolean(c) };
    return { status: 200, body: res };
  }
  const appr = /^\/api\/v2\/products\/(\d+)\/approval$/.exec(p);
  if (method === "POST" && appr) {
    const r = baseRows.find((x) => x.sellerProductId === appr[1]);
    if (!r || r.status !== "임시저장") return { status: 409, body: { ok: false, reason: `지금 상태가 '${r?.status ?? "모름"}'입니다 — 승인요청은 임시저장 상태에서만 보낼 수 있어 보내지 않았습니다` } };
    r.status = "승인대기중";
    approvalAsked.set(r.sellerProductId, { at: now(), by: "대표" });
    HISTORY[r.sellerProductId] = [{ status: "승인대기중", comment: "판매자(A0000000) 승인 요청 후 대기중", by: "대표", at: now() }, ...(HISTORY[r.sellerProductId] ?? [])];
    writes.unshift({ at: now(), action: "승인요청", by: "대표", target: r.sellerProductId, result: "ok", reason: null, detail: null });
    return { status: 200, body: { ok: true, asOf: now(), done: "승인요청을 보냈습니다 — 쿠팡 심사 뒤 승인되면 판매에 노출됩니다(흉내)" } };
  }
  if (method === "GET" && p === "/api/v2/products") {
    const rows = rowsNow();
    const filter = url.searchParams.get("filter") ?? "all";
    const q = url.searchParams.get("q") ?? "";
    const mode = url.searchParams.get("mode") ?? "all";
    const inMode = (r: ProductRow) => mode === "all" || (mode === "unknown" ? r.mode === null : r.mode === mode);
    const match = (r: ProductRow) => filter === "blocked" ? r.violations.some((v) => v.severity === "노출제한") : filter === "alert" ? r.alerts > 0 : filter === "belowFloor" ? r.floor.status === "below" : filter === "priceCheck" ? r.check?.needsPrice === true : filter === "rejected" ? r.chip === "rejected" : true;
    const res: ProductsRes = {
      ok: true, asOf: now(), rows: rows.filter((r) => inMode(r) && match(r) && (!q || r.name.includes(q) || r.sellerProductId.includes(q))),
      counts: {
        all: rows.filter(inMode).length,
        blocked: rows.filter((r) => inMode(r) && r.violations.some((v) => v.severity === "노출제한")).length,
        alert: rows.filter((r) => inMode(r) && r.alerts > 0).length,
        belowFloor: rows.filter((r) => inMode(r) && r.floor.status === "below").length,
        priceCheck: rows.filter((r) => inMode(r) && r.check?.needsPrice === true).length,
        rejected: rows.filter((r) => inMode(r) && r.chip === "rejected").length,
      },
      modeCounts: {
        all: rows.length,
        domestic: rows.filter((r) => r.mode === "domestic").length,
        overseas_proxy: rows.filter((r) => r.mode === "overseas_proxy").length,
        overseas_stock: rows.filter((r) => r.mode === "overseas_stock").length,
        unknown: rows.filter((r) => r.mode === null).length,
      }, truncated: false, vendorMissing: null, violationErrors: [], alertsReason: null, fileIssues: [], coupangFetchedAt: ago(0.2), checksDue: false, lastCheckAt: ago(0.5),
    };
    return { status: 200, body: res };
  }
  if (method === "POST" && p === "/api/v2/products/watch-check") return { status: 200, body: { ok: true, asOf: now(), started: true, checked: 4, alerts: 0, resolved: 1, note: "4개 상품 확인 · 새 경보 0건 · 해소 1건" } };
  const cost = /^\/api\/v2\/costs\/(.+)$/.exec(p);
  if (method === "PUT" && cost) {
    const b = JSON.parse(body || "{}") as { cost?: number; shipping?: number };
    const key = decodeURIComponent(cost[1] ?? "");
    const e = { cost: Number(b.cost), shipping: Number(b.shipping ?? 0), updatedAt: now() };
    costs.set(key, e);
    return { status: 200, body: { ok: true, asOf: now(), key, ...e } };
  }
  const item = /^\/api\/v2\/products\/(\d+)\/items\/(\d+)$/.exec(p);
  if (method === "PATCH" && item) {
    const b = JSON.parse(body || "{}") as { action?: string; price?: number; quantity?: number; force?: boolean };
    const it = items.get(item[1] ?? "")?.find((x) => x.vendorItemId === item[2]);
    if (!it) return { status: 404, body: { ok: false, reason: "옵션을 찾지 못했습니다" } };
    if (b.action === "price") {
      if ((b.price ?? 0) < 1000) return { status: 502, body: { ok: false, reason: "실행 실패 — 쿠팡 400: 판매가가 최저가 기준 미만입니다(흉내)" } };
      writes.unshift({ at: now(), action: "판매가 변경", by: "대표", target: it.vendorItemId, result: "ok", reason: null, detail: `${b.price?.toLocaleString("ko-KR")}원${b.force ? " (50% 넘는 변경 강제)" : ""}` });
      it.salePrice = b.price ?? it.salePrice;
      return { status: 200, body: { ok: true, asOf: now(), done: `판매가를 ${b.price?.toLocaleString("ko-KR")}원으로 바꿨습니다` } };
    }
    if (b.action === "quantity") {
      it.quantity = b.quantity ?? it.quantity;
      writes.unshift({ at: now(), action: "재고 변경", by: "대표", target: it.vendorItemId, result: "ok", reason: null, detail: `${b.quantity}개` });
      return { status: 200, body: { ok: true, asOf: now(), done: `재고를 ${b.quantity}개로 바꿨습니다` } };
    }
    writes.unshift({ at: now(), action: b.action === "stop" ? "판매중지" : "판매재개", by: "대표", target: it.vendorItemId, result: "ok", reason: null, detail: null });
    return { status: 200, body: { ok: true, asOf: now(), done: b.action === "stop" ? "판매를 중지했습니다" : "판매를 재개했습니다" } };
  }
  const one = /^\/api\/v2\/products\/(\d+)$/.exec(p);
  // #42 삭제 흉내 — 확인 상품ID 대조 · 승인대기중이면 409 · 옵션 판매중지 → 삭제 단계(쿠팡 호출 없음)
  if (method === "DELETE" && one) {
    const id = one[1] ?? "";
    const b = JSON.parse(body || "{}") as { confirm?: string };
    if (String(b.confirm ?? "") !== id) return { status: 400, body: { ok: false, reason: `확인용 상품ID 가 다릅니다 — 삭제할 상품ID(${id})를 그대로 적어야 합니다` } };
    const r = baseRows.find((x) => x.sellerProductId === id);
    if (r?.status === "승인대기중") return { status: 409, body: { ok: false, reason: "쿠팡이 승인 심사 중인 상품은 삭제할 수 없습니다(쿠팡 규칙) — 승인완료·승인반려가 된 뒤 다시 시도하십시오" } };
    const its = items.get(id) ?? [{ vendorItemId: r?.status === "임시저장" ? null : `77${id.slice(-3)}`, itemName: "1개" }];
    const stops = its.filter((it) => it.vendorItemId).map((it) => ({ kind: "stop" as const, target: String(it.vendorItemId), ok: true, text: "판매중지" }));
    const draftId = r?.registration.draftId ?? null;
    return {
      status: 200,
      body: {
        ok: true, asOf: now(), sellerProductId: id, deleted: true, stopped: stops.length,
        steps: [...stops, { kind: "delete", target: id, ok: true, text: "쿠팡에서 삭제됨" }, { kind: "ledger", target: id, ok: true, text: "등록 장부에 삭제 표시(주문 발주 연결은 남김)" }],
        reason: null, draftReopened: draftId, warnings: [],
      },
    };
  }
  if (method === "GET" && one) {
    const id = one[1] ?? "";
    const r = baseRows.find((x) => x.sellerProductId === id);
    const app = r?.registration.via === "app";
    const res: ProductRes = {
      ok: true, asOf: now(), sellerProductId: id, name: r?.name ?? null, status: r?.status ?? null, itemsReason: null,
      items: items.get(id) ?? [{ vendorItemId: r?.status === "임시저장" ? null : `77${id.slice(-3)}`, itemName: "1개", modelNo: null, salePrice: 11900, quantity: 10 }],
      cost: costs.get(id) ?? null,
      registration: app ? { at: r?.registration.at ?? "", by: r?.registration.by ?? null, market: "supply", domeNo: "5000", sourceUrl: "https://domeggook.com/5000", title: r?.name ?? null, sellPrice: 11500, costPrice: 5200, shippingFee: 3000, categoryCode: 78797, draftId: r?.registration.draftId ?? null, requestApproval: true, deletedAt: null } : null,
      registrationReason: app ? null : "이 앱의 등록 기록 없음(외부 등록 또는 장부 이전)",
      alerts: r && r.alerts > 0 ? [{ at: ago(5), kind: "soldout", label: "품절", detail: "도매 재고 0", resolved: false }] : [],
      writes: app ? writes : [], fileIssues: [], openOrders: 0,
    };
    return { status: 200, body: res };
  }
  return null;
}
