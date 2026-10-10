import type { ProductRes, ProductRow, ProductsRes } from "../src/lib/api/contract/products.ts";

/** 가짜 S9·S10 응답(dev:mock 전용) — 상품 5개. 옵션 변경·원가는 메모리에만. */

const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

const rows: ProductRow[] = [
  { sellerProductId: "15000500", name: "스텐 수저통 3구 물빠짐 걸이형", status: "승인완료", brand: "데몬", createdAt: "2026-09-20", violations: [], alerts: 1, alertLabel: "품절 · 도매 재고 0", floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "민수", at: ago(90), draftId: "supply:5000@2026-09-20" } , mode: "domestic" },
  { sellerProductId: "15000501", name: "TPE 요가매트 8mm 양면 논슬립", status: "승인완료", brand: null, createdAt: "2026-09-18", violations: [{ code: "MOTA_V2", label: "필수 구매옵션 미입력", severity: "노출제한" }], alerts: 0, alertLabel: null, floor: { status: "below", floor: 12400, reason: "판매가 11,900원 < 손익분기 12,400원" }, costSet: true, registration: { via: "app", by: "대표", at: ago(150), draftId: null } , mode: "overseas_proxy" },
  { sellerProductId: "15000502", name: "메모리폼 경추베개", status: "승인대기", brand: null, createdAt: "2026-09-23", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: false, registration: { via: "app", by: "민수", at: ago(20), draftId: null } , mode: "overseas_stock" },
  { sellerProductId: "14000011", name: "외부 등록 캠핑 랜턴", status: "승인완료", brand: "캠프", createdAt: "2026-08-02", violations: [{ code: "ATTR", label: "옵션 수정 필요", severity: "노출낮음" }], alerts: 0, alertLabel: null, floor: { status: "ok", floor: 9000, reason: "통과" }, costSet: true, registration: { via: "external", by: null, at: null, draftId: null } , mode: null },
  { sellerProductId: "15000504", name: "1688 실리콘 접이식 바구니 3종 세트", status: "승인완료", brand: null, createdAt: "2026-10-08", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "대표", at: ago(40), draftId: null }, mode: "overseas_proxy" },
  { sellerProductId: "15000505", name: "타오바오 원목 모니터 받침대 2단", status: "승인완료", brand: null, createdAt: "2026-10-05", violations: [], alerts: 0, alertLabel: null, floor: { status: "ok", floor: 15800, reason: "통과" }, costSet: true, registration: { via: "app", by: "민수", at: ago(120), draftId: null }, mode: "overseas_stock" },
  { sellerProductId: "15000503", name: "로우 캠핑체어 폴딩", status: "임시저장", brand: null, createdAt: "2026-09-24", violations: [], alerts: 0, alertLabel: null, floor: { status: "unknown", floor: null, reason: "판정 불가 — 목록 응답에 판매가 없음" }, costSet: true, registration: { via: "app", by: "대표", at: ago(1), draftId: "supply:5003@2026-09-23" } , mode: "domestic" },
];

const items = new Map<string, { vendorItemId: string | null; itemName: string; modelNo: string | null; salePrice: number | null; quantity: number | null }[]>([
  ["15000500", [{ vendorItemId: "8800001", itemName: "화이트", modelNo: "DM-100", salePrice: 11500, quantity: 20 }, { vendorItemId: "8800002", itemName: "블랙", modelNo: "DM-100", salePrice: 11500, quantity: 0 }]],
  ["15000503", [{ vendorItemId: null, itemName: "1개", modelNo: "DM-103", salePrice: 13900, quantity: 42 }]],
]);
const costs = new Map<string, { cost: number; shipping: number; updatedAt: string }>([["15000500", { cost: 5200, shipping: 3000, updatedAt: ago(90) }]]);
const writes: { at: string; action: string; by: string | null; target: string | null; result: "ok" | "fail" | "attempt"; reason: string | null; detail: string | null }[] = [
  { at: ago(90), action: "상품 등록", by: "민수", target: "5000", result: "ok", reason: null, detail: "판매가 11,500원" },
];

export function handleProducts(method: string, url: URL, body: string): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (method === "GET" && p === "/api/v2/products") {
    const filter = url.searchParams.get("filter") ?? "all";
    const q = url.searchParams.get("q") ?? "";
    const mode = url.searchParams.get("mode") ?? "all";
    const inMode = (r: ProductRow) => mode === "all" || (mode === "unknown" ? r.mode === null : r.mode === mode);
    const match = (r: ProductRow) => filter === "blocked" ? r.violations.some((v) => v.severity === "노출제한") : filter === "alert" ? r.alerts > 0 : filter === "belowFloor" ? r.floor.status === "below" : true;
    const res: ProductsRes = {
      ok: true, asOf: now(), rows: rows.filter((r) => inMode(r) && match(r) && (!q || r.name.includes(q) || r.sellerProductId.includes(q))),
      counts: {
        all: rows.filter(inMode).length,
        blocked: rows.filter((r) => inMode(r) && r.violations.some((v) => v.severity === "노출제한")).length,
        alert: rows.filter((r) => inMode(r) && r.alerts > 0).length,
        belowFloor: rows.filter((r) => inMode(r) && r.floor.status === "below").length,
      },
      modeCounts: {
        all: rows.length,
        domestic: rows.filter((r) => r.mode === "domestic").length,
        overseas_proxy: rows.filter((r) => r.mode === "overseas_proxy").length,
        overseas_stock: rows.filter((r) => r.mode === "overseas_stock").length,
        unknown: rows.filter((r) => r.mode === null).length,
      }, truncated: false, vendorMissing: null, violationErrors: [], alertsReason: null, fileIssues: [], coupangFetchedAt: ago(0.2),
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
  if (method === "GET" && one) {
    const id = one[1] ?? "";
    const r = rows.find((x) => x.sellerProductId === id);
    const app = r?.registration.via === "app";
    const res: ProductRes = {
      ok: true, asOf: now(), sellerProductId: id, name: r?.name ?? null, status: r?.status ?? null, itemsReason: null,
      items: items.get(id) ?? [{ vendorItemId: `77${id.slice(-3)}`, itemName: "1개", modelNo: null, salePrice: 11900, quantity: 10 }],
      cost: costs.get(id) ?? null,
      registration: app ? { at: r?.registration.at ?? "", by: r?.registration.by ?? null, market: "supply", domeNo: "5000", sourceUrl: "https://domeggook.com/5000", title: r?.name ?? null, sellPrice: 11500, costPrice: 5200, shippingFee: 3000, categoryCode: 78797, draftId: r?.registration.draftId ?? null, requestApproval: true } : null,
      registrationReason: app ? null : "이 앱의 등록 기록 없음(외부 등록 또는 장부 이전)",
      alerts: r && r.alerts > 0 ? [{ at: ago(5), kind: "soldout", label: "품절", detail: "도매 재고 0", resolved: false }] : [],
      writes: app ? writes : [], fileIssues: [],
    };
    return { status: 200, body: res };
  }
  return null;
}
