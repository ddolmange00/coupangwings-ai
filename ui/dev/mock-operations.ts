import type { ProxyStage, ProxyTaskRow, ProxyTasksRes, StockLot, StockRes, StockRow } from "../src/lib/api/contract/operations.ts";
import { stockKeyOf } from "../src/lib/api/contract/operations.ts";

/**
 * 가짜 운영 응답(dev:mock 전용) — 해외 구매대행 할 일 · 사입 재고. 쓰기는 메모리에서만 바뀐다.
 * 홈 요약(/api/v2/operations/summary)은 dev/mock-operations-summary.ts 가 맡는다.
 * 시나리오 쿠키 mock_stock = rows(기본) · empty(사입 상품 0개 — 첫 사용 화면) · fail
 *                mock_proxy = rows(기본) · empty · fail
 * 🔴 이름·전화·통관부호는 전부 흉내 값이다.
 */
const now = () => new Date().toISOString();
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

const customs = (name: string, pcc: string | null, phone: string | null) => ({
  pcc,
  oneTimePccc: null,
  recipientName: name,
  phone,
  postCode: "04524",
  address: "서울특별시 중구 세종대로 110 (흉내 주소) 3층",
});
const PCC_NOTE = "통관부호 등록 정보(성명·전화·우편번호)와 수하인 정보가 모두 같아야 반출됩니다(2026-02-02~) — 이 앱은 등록 정보를 볼 수 없어 우편번호를 대조하지 못합니다";

const base = (over: Partial<ProxyTaskRow> & Pick<ProxyTaskRow, "key" | "productName">): ProxyTaskRow => ({
  shipmentBoxId: Number(over.key.split(":")[0]),
  vendorItemId: Number(over.key.split(":")[1]),
  orderId: "9100001",
  orderedAt: daysAgo(1),
  platform: "1688",
  itemId: "678123456",
  url: "https://detail.1688.com/offer/678123456.html",
  urlNote: null,
  optionLabel: null,
  qty: 1,
  qtyNote: "쿠팡 주문 1개",
  customs: customs("김민지(흉내)", "P123456789012", "+82-10-1111-2222"),
  stage: "todo",
  overseasOrderNo: null,
  forwarderTracking: null,
  paidKrw: null,
  ageDays: 1,
  deadlineDays: 10,
  due: "ok",
  warnings: [PCC_NOTE],
  updatedAt: null,
  updatedBy: null,
  ...over,
});

const proxy: ProxyTaskRow[] = [
  base({
    key: "3001:88001",
    productName: "접이식 실리콘 수납 바구니 3종",
    orderId: "9100011",
    orderedAt: daysAgo(11),
    ageDays: 11,
    due: "over",
    optionLabel: "그레이 · L",
    qty: 2,
    qtyNote: "쿠팡 주문 1건 × 2개 묶음",
    warnings: ["주문 11일째 — 출고 기한(10일, 기본 출고 소요일 가정)을 넘겼습니다. 늦으면 판매자 점수가 깎입니다", PCC_NOTE],
  }),
  base({
    key: "3002:88002",
    productName: "차량용 무선 충전 거치대 15W",
    orderId: "9100012",
    orderedAt: daysAgo(8),
    ageDays: 8,
    due: "soon",
    stage: "bought",
    platform: "taobao",
    itemId: "712345678901",
    url: "https://item.taobao.com/item.htm?id=712345678901",
    overseasOrderNo: "TB-20261002-55813",
    paidKrw: 18_400,
    updatedAt: daysAgo(6),
    updatedBy: "민수",
    customs: customs("박서준(흉내)", null, "+82-10-2222-3333"),
    warnings: [
      "주문 8일째 — 출고 기한(10일, 기본 출고 소요일 가정)까지 2일 남았습니다",
      "개인통관고유부호가 발주서에 없습니다 — 통관할 수 없습니다. 고객에게 요청하십시오",
      "주문자(박지민)와 수취인(박서준(흉내))이 다릅니다 — 고객이 넣은 통관부호가 수취인 명의가 아니면 통관이 보류됩니다",
      PCC_NOTE,
    ],
  }),
  base({ key: "3003:88003", productName: "미니 핸디 선풍기 USB 충전식", orderId: "9100013", orderedAt: daysAgo(2), ageDays: 2 }),
  base({
    key: "3004:88004",
    productName: "고양이 터널 장난감 3구",
    orderId: "9100014",
    orderedAt: daysAgo(5),
    ageDays: 5,
    stage: "warehouse",
    platform: "temu",
    itemId: "601099512",
    url: null,
    urlNote: "temu 상품 주소를 ID 만으로 만들 수 없습니다 — 등록 장부에 매입처 주소가 없습니다. 판매처에서 상품 601099512 를 직접 찾으십시오",
    overseasOrderNo: "PO-211-0938",
    forwarderTracking: "MALLTAIL 7712 3390 1",
    paidKrw: 9_870,
    updatedAt: daysAgo(1),
    updatedBy: "대표",
  }),
];

const proxyCounts = () => {
  const c: Record<ProxyStage, number> = { todo: 0, bought: 0, warehouse: 0, shipped: 0, canceled: 0 };
  for (const r of proxy) c[r.stage] += 1;
  return c;
};

// ── 사입 재고 ──
const seedLots: StockLot[] = [
  { id: 1, vendorSku: "OVS-S-1688-610001", kind: "ordered", qty: 100, unitCost: 2_900, note: "1688 주문 · 배대지 묶음", at: daysAgo(40), by: "대표", fromLotId: null, closedAt: daysAgo(28), ref: null },
  { id: 2, vendorSku: "OVS-S-1688-610001", kind: "received", qty: 98, unitCost: 2_900, note: "발주 100개 중 98개 입고", at: daysAgo(28), by: "민수", fromLotId: 1, closedAt: null, ref: null },
  { id: 3, vendorSku: "OVS-S-1688-610001", kind: "shipped", qty: 2, unitCost: null, note: "실리콘 주걱 세트", at: daysAgo(20), by: "민수", fromLotId: null, closedAt: null, ref: "4101:99001" },
  { id: 4, vendorSku: "OVS-S-1688-610001", kind: "shipped", qty: 4, unitCost: null, note: "실리콘 주걱 세트", at: daysAgo(3), by: "대표", fromLotId: null, closedAt: null, ref: "4102:99001" },
  { id: 5, vendorSku: "OVS-S-1688-610001", kind: "adjust", qty: -2, unitCost: null, note: "포장 중 파손", at: daysAgo(2), by: "민수", fromLotId: null, closedAt: null, ref: null },
  { id: 6, vendorSku: "OVS-S-taobao-702002", kind: "received", qty: 30, unitCost: 6_400, note: null, at: daysAgo(25), by: "대표", fromLotId: null, closedAt: null, ref: null },
  { id: 7, vendorSku: "OVS-S-taobao-702002", kind: "shipped", qty: 26, unitCost: null, note: "LED 무드등", at: daysAgo(4), by: "민수", fromLotId: null, closedAt: null, ref: "4103:99002" },
  { id: 8, vendorSku: "OVS-S-taobao-702002", kind: "ordered", qty: 60, unitCost: 6_100, note: "재주문 · 항공", at: daysAgo(2), by: "대표", fromLotId: null, closedAt: null, ref: null },
  { id: 9, vendorSku: "OVS-S-1688-803003", kind: "received", qty: 20, unitCost: 1_850, note: null, at: daysAgo(30), by: "대표", fromLotId: null, closedAt: null, ref: null },
  { id: 10, vendorSku: "OVS-S-1688-803003", kind: "shipped", qty: 20, unitCost: null, note: "방수 파우치", at: daysAgo(1), by: "민수", fromLotId: null, closedAt: null, ref: "4104:99003" },
];
const lots: StockLot[] = seedLots.reverse();
let nextLot = 11;
const settings = new Map<string, number>([["OVS-S-taobao-702002", 10], ["OVS-S-1688-610001", 20]]);
const META: Record<string, { name: string; platform: string; product: string | null; daily: number | null }> = {
  "OVS-S-1688-610001": { name: "실리콘 주걱 5종 세트", platform: "1688", product: "15010001", daily: 0.6 },
  "OVS-S-taobao-702002": { name: "LED 무드등 원목 받침", platform: "taobao", product: "15010002", daily: 1.4 },
  "OVS-S-1688-803003": { name: "방수 스마트폰 파우치", platform: "1688", product: "15010003", daily: 0.9 },
  "OVS-S-1688-904004": { name: "규조토 발매트 대형", platform: "1688", product: "15010004", daily: null },
};

function stockRows(): StockRow[] {
  const keys = new Set([...Object.keys(META), ...lots.map((l) => l.vendorSku)]);
  const rows: StockRow[] = [];
  for (const sku of keys) {
    const mine = lots.filter((l) => l.vendorSku === sku);
    const moving = mine.filter((l) => l.kind !== "ordered");
    const onHand = moving.length ? moving.reduce((n, l) => n + (l.kind === "shipped" ? -l.qty : l.qty), 0) : null;
    const rec = mine.filter((l) => l.kind === "received" && l.unitCost !== null);
    const q = rec.reduce((n, l) => n + l.qty, 0);
    const unitCost = q ? Math.round(rec.reduce((n, l) => n + l.qty * l.unitCost!, 0) / q) : null;
    const m = META[sku];
    const dailySales = m ? m.daily : null;
    const set = settings.get(sku);
    const status: StockRow["status"] = onHand === null ? "unknown" : onHand <= 0 ? "out" : set !== undefined && onHand <= set ? "low" : "ok";
    rows.push({
      vendorSku: sku,
      name: m?.name ?? sku,
      platform: m?.platform ?? "1688",
      coupangProductId: m?.product ?? null,
      onHand,
      inbound: mine.filter((l) => l.kind === "ordered" && !l.closedAt).reduce((n, l) => n + l.qty, 0),
      dailySales,
      daysLeft: onHand !== null && dailySales ? Math.floor(Math.max(0, onHand) / dailySales) : null,
      reorderAt: set ?? 0,
      reorderAtSet: set !== undefined,
      unitCost,
      capital: onHand === null ? null : onHand <= 0 ? 0 : unitCost === null ? null : Math.round(onHand * unitCost),
      status,
      reason:
        onHand === null
          ? "재고 기록이 없습니다 — 받은 물건을 '입고'로 적으면 재고가 잡힙니다"
          : sku === "OVS-S-1688-803003"
            ? "쿠팡 기록상 출고된 주문 1건(2개)이 이 앱 출고 기록에 없습니다 — 쿠팡 Wing 에서 송장을 올렸으면 '조정'으로 빼십시오"
            : null,
    });
  }
  const order = { out: 0, low: 1, unknown: 2, ok: 3 } as const;
  return rows.sort((a, b) => order[a.status] - order[b.status]);
}

const fail = (reason: string) => ({ status: 500, body: { ok: false, reason } });
const bad = (reason: string) => ({ status: 400, body: { ok: false, reason } });

export function handleOperations(method: string, url: URL, body: string, jar: Map<string, string>): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (p === "/api/v2/operations/proxy-tasks") {
    const sc = jar.get("mock_proxy") ?? "rows";
    if (method === "GET") {
      if (sc === "fail") return fail("구매대행 할 일을 만들지 못했습니다 — SQLITE_BUSY(흉내)");
      const rows = sc === "empty" ? [] : proxy;
      const res: ProxyTasksRes = {
        ok: true,
        asOf: now(),
        rows,
        counts: sc === "empty" ? { todo: 0, bought: 0, warehouse: 0, shipped: 0, canceled: 0 } : proxyCounts(),
        skipped: sc === "empty" ? [] : ["주문 9100019 · 대나무 칫솔 10개입 — 발주서에 옵션ID(vendorItemId)가 없어 진행을 기록할 수 없습니다. 쿠팡 Wing 에서 확인하십시오"],
        reason: null,
      };
      return { status: 200, body: res };
    }
    if (method === "POST") {
      const b = JSON.parse(body || "{}") as { key?: string; stage?: ProxyStage; overseasOrderNo?: string | null; forwarderTracking?: string | null; paidKrw?: number | null };
      const r = proxy.find((x) => x.key === b.key);
      if (!r || !b.stage) return bad("key·stage 가 필요합니다");
      Object.assign(r, {
        stage: b.stage,
        ...(b.overseasOrderNo !== undefined ? { overseasOrderNo: b.overseasOrderNo } : {}),
        ...(b.forwarderTracking !== undefined ? { forwarderTracking: b.forwarderTracking } : {}),
        ...(b.paidKrw !== undefined ? { paidKrw: b.paidKrw } : {}),
        updatedAt: now(),
        updatedBy: "대표",
      });
      if (b.stage === "shipped" || b.stage === "canceled") r.due = "ok";
      return { status: 200, body: { ok: true, asOf: now(), key: r.key, stage: r.stage, updatedAt: r.updatedAt, updatedBy: r.updatedBy, done: "적었습니다" } };
    }
  }
  if (p === "/api/v2/operations/stock" && method === "GET") {
    const sc = jar.get("mock_stock") ?? "rows";
    if (sc === "fail") return fail("사입 재고를 읽지 못했습니다 — SQLITE_BUSY(흉내)");
    const res: StockRes =
      sc === "empty"
        ? { ok: true, asOf: now(), rows: [], lots: [], reason: null }
        : { ok: true, asOf: now(), rows: stockRows(), lots, reason: null };
    return { status: 200, body: res };
  }
  if (p === "/api/v2/operations/stock/lots" && method === "POST") {
    const b = JSON.parse(body || "{}") as { vendorSku?: string; kind?: StockLot["kind"]; qty?: number; unitCost?: number | null; note?: string | null; fromLotId?: number };
    const sku = stockKeyOf(b.vendorSku);
    if (!sku || !b.kind || typeof b.qty !== "number") return bad("vendorSku·kind·qty 가 필요합니다");
    if (b.kind === "adjust" && !b.note) return bad("조정은 사유를 메모에 적어야 합니다(분실·불량·실사 등)");
    const at = now();
    const lot: StockLot = { id: nextLot++, vendorSku: sku, kind: b.kind, qty: b.qty, unitCost: b.unitCost ?? null, note: b.note ?? null, at, by: "대표", fromLotId: b.fromLotId ?? null, closedAt: null, ref: null };
    if (b.fromLotId) {
      const from = lots.find((l) => l.id === b.fromLotId);
      if (from) {
        from.closedAt = at;
        if (lot.unitCost === null) lot.unitCost = from.unitCost;
      }
    }
    lots.unshift(lot);
    return { status: 200, body: { ok: true, asOf: at, lot, done: `${b.kind === "ordered" ? "해외 발주" : b.kind === "received" ? "입고" : "조정"} ${b.qty}개를 적었습니다` } };
  }
  if (p === "/api/v2/operations/stock/settings" && method === "POST") {
    const b = JSON.parse(body || "{}") as { vendorSku?: string; reorderAt?: number };
    const sku = stockKeyOf(b.vendorSku);
    if (!sku || typeof b.reorderAt !== "number") return bad("vendorSku·reorderAt 이 필요합니다");
    settings.set(sku, b.reorderAt);
    return { status: 200, body: { ok: true, asOf: now(), vendorSku: sku, reorderAt: b.reorderAt, done: `${b.reorderAt}개 이하면 부족으로 알립니다` } };
  }
  return null;
}
