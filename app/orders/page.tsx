import {
  fetchOrders,
  fetchProducts,
  unwrap,
  ORDER_STATUS,
  type OrderSheet,
  type SellerProduct,
} from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { readCosts } from "@/lib/costs";
import { calcMargin } from "@/lib/margin";
import { PageHead, Stat, Card, Table, LoadState, Note } from "@/app/Panels";
import CacheStamp from "@/app/CacheStamp";
import ApprovalRow, { type ReviewItem } from "./ApprovalRow";
import InvoiceForm, { type InvoiceTarget } from "./InvoiceForm";

export const dynamic = "force-dynamic";

/**
 * 전환 API 경로는 1차 출처로 확인돼 RESEARCH §2.0.3 에 기록됐다(2026-08-03) —
 * PUT .../ordersheets/acknowledgement. 승인 버튼은 활성 상태이며, 실주문 첫 승인의
 * 결과(성공/실패)를 RESEARCH 에 기록해야 실호출 검증이 완결된다.
 */
const APPROVE_BLOCKED: string | null = null;

export default async function Orders() {
  // 캐시 경유(scope='orders') — 화면 재방문 시 실호출하지 않는다.
  // 순차 실행: 같은 엔드포인트를 한꺼번에 5번 때리면 429 가 난다(실측 2026-08-03).
  const results: ((typeof ORDER_STATUS)[number] & { rows: OrderSheet[]; error?: string })[] = [];
  for (const s of ORDER_STATUS) {
    const res = await cachedCall(`orders:ordersheets:${s.code}:d7`, () => fetchOrders(s.code));
    results.push({ ...s, ...unwrap<OrderSheet>(res.data) });
    // ⚠️ 간격은 **실호출일 때만** 준다. 캐시 히트에도 쉬면 재방문이 1초씩 느려진다.
    if (!res.cached) await new Promise((r) => setTimeout(r, 250));
  }

  const accept = results.find((r) => r.code === "ACCEPT")!;
  // 상품준비중 = 승인은 했고 송장이 아직 없는 주문. 여기서 택배사·송장번호를 올려야 배송지시로 넘어간다.
  const instruct = results.find((r) => r.code === "INSTRUCT")!;
  const invoices: InvoiceTarget[] = instruct.rows.map((o) => {
    const it = o.orderItems?.[0];
    return {
      shipmentBoxId: o.shipmentBoxId ?? 0,
      orderId: o.orderId ?? null,
      vendorItemId: it?.vendorItemId ?? null,
      productName: it?.vendorItemName ?? it?.sellerProductName ?? "—",
      qty: it?.shippingCount ?? 1,
      orderedAt: o.orderedAt ?? null,
    };
  });
  const total = results.reduce((n, r) => n + r.rows.length, 0);
  const firstError = results.find((r) => r.error)?.error;

  // 검토 데이터 ①내 상품 상태 ②예상 수익 — 승인 판단에 필요한 것을 한 줄에 모은다
  const products = unwrap<SellerProduct>(
    (await cachedCall("orders:products:50", () => fetchProducts(50))).data,
  );
  const costs = readCosts();

  const reviews: ReviewItem[] = accept.rows.map((o) => {
    const it = o.orderItems?.[0];
    const name = it?.vendorItemName ?? it?.sellerProductName ?? "—";
    const qty = it?.shippingCount ?? 1;
    const salesPrice = it?.salesPrice ?? 0;

    // 상품 목록에서 이름으로 찾는다. vendorItemId 가 발주서에 없으므로 이름이 유일한 연결고리다.
    const matched = products.rows.find(
      (p) =>
        p.sellerProductName &&
        (p.sellerProductName === it?.sellerProductName ||
          (it?.vendorItemName ?? "").includes(p.sellerProductName)),
    );

    // 원가 장부 키 — 상품ID 가 있으면 그것, 없으면 상품명(차선)
    const costKey = matched?.sellerProductId ? String(matched.sellerProductId) : name;
    const entry = costs[costKey];

    // 🔴 원가가 없으면 **계산하지 않는다.** 추정 원가율을 곱한 수익은 거짓이다.
    let margin: number | null = null;
    let marginRate: number | null = null;
    if (entry && salesPrice > 0) {
      const m = calcMargin({
        sellPrice: salesPrice,
        costPrice: entry.cost,
        shippingFee: entry.shipping,
        shippingBearer: entry.shipping > 0 ? "P" : "C",
      });
      margin = m.margin * qty;
      marginRate = m.marginRate;
    }

    return {
      shipmentBoxId: o.shipmentBoxId ?? 0,
      orderId: o.orderId ?? null,
      orderedAt: o.orderedAt ?? null,
      ordererName: o.ordererName ?? null,
      productName: name,
      costKey,
      qty,
      salesPrice,
      productStatus: matched?.statusName ?? null,
      margin,
      marginRate,
      cost: entry?.cost ?? null,
      blockedReason: APPROVE_BLOCKED,
      snapshot: { status: o.status ?? "ACCEPT", orderedAt: o.orderedAt, items: o.orderItems },
    };
  });

  return (
    <div className="space-y-6">
      <PageHead
        title="주문·배송"
        tagline="매일 반복되는 손노동을 0으로"
        right={<CacheStamp scope="orders" />}
      />

      <section className="grid gap-3 sm:grid-cols-5">
        {results.map((r) => (
          <Stat
            key={r.code}
            label={r.label}
            value={r.error ? "—" : r.rows.length}
            tone={r.code === "ACCEPT" && r.rows.length > 0 ? "warn" : "plain"}
          />
        ))}
      </section>

      <LoadState
        error={firstError}
        empty={total === 0}
        emptyHint="최근 7일 내 주문이 없습니다. 판매가 시작되면 여기에 자동으로 모입니다."
      />

      {reviews.length > 0 && (
        <Card
          title="승인 대기 — 결제완료"
          right={
            <span className="text-xs text-neutral-500">
              검토 후 [승인]을 눌러야 상품준비중으로 전환됩니다
            </span>
          }
        >
          <Table head={["주문 · 상품", "수량 / 판매가", "내 상품", "예상 수익", "승인"]}>
            {reviews.map((r) => (
              <ApprovalRow key={r.shipmentBoxId || r.orderId} item={r} />
            ))}
          </Table>
        </Card>
      )}

      {invoices.length > 0 && (
        <Card
          title="송장 등록 — 상품준비중"
          right={<span className="text-xs text-neutral-500">도매처가 준 송장을 넣으면 배송지시로 넘어갑니다</span>}
        >
          <Table head={["주문 · 상품", "택배사 · 송장번호"]}>
            {invoices.map((item) => (
              <InvoiceForm key={item.shipmentBoxId || item.orderId || item.productName} item={item} />
            ))}
          </Table>
        </Card>
      )}

      <section className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
        <h2 className="font-semibold">주문은 자동으로 접수하지 않습니다</h2>
        <p className="mt-2 text-neutral-600 dark:text-neutral-400">
          결제완료 주문이 들어오면 <strong>내 상품 상태</strong>와 <strong>예상 수익</strong>을
          함께 보여주고, 셀러가 확인한 뒤에만 상품준비중으로 전환합니다. 재고가 없거나 적자인
          주문을 모르고 받는 것을 막기 위해서입니다.
        </p>
        <ul className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
          <li>· 전환 직전 상태를 <code className="font-mono text-xs">data/approvals.log</code> 에 기록합니다</li>
          <li>· 원가를 입력하지 않은 상품은 수익을 <strong>추정하지 않고</strong> &ldquo;계산 불가&rdquo;로 둡니다</li>
          <li>· 송장 업로드는 위 카드에서 사람이 넣습니다(공식 송장업로드 API · 실호출 미검증). 도매매 자동 발주는 도매꾹 Private API 권한 승인이 선행돼야 합니다</li>
        </ul>
      </section>

      <Note>
        발주서 조회 날짜 형식은 <code className="font-mono">yyyy-MM-dd+09:00</code> 입니다 — 공식
        문서 예시(<code className="font-mono">T01:23+09:00</code>)대로 보내면 400 이 납니다. 실측으로
        확인해 클라이언트에서 흡수했습니다.
      </Note>
    </div>
  );
}
