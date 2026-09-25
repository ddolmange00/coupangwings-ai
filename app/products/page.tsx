import Link from "next/link";
import {
  fetchProducts,
  fetchViolations,
  unwrap,
  VIOLATION_TYPES,
  type SellerProduct,
} from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { PageHead, Stat, Card, Table, LoadState, Note } from "@/app/Panels";
import CacheStamp from "@/app/CacheStamp";
import { watchAlerts, WATCH_PENDING_NOTE } from "@/lib/db";
import { checkFloor, FLOOR_ALERT_BASIS } from "@/lib/priceFloor";
import WatchButton from "./WatchButton";
import ItemActions from "./ItemActions";

export const dynamic = "force-dynamic";

// lib/watch.ts 가 실제로 생산하는 종류만 둔다 — 감시하지 않는 라벨을 두면 "감시 중"으로 오해된다
// (gone 은 현재 생산하지 않지만 과거 적재분 표시용으로 유지)
const ALERT_KIND: Record<string, string> = {
  soldout: "품절",
  price_up: "가격 인상",
  gone: "상품 사라짐",
  option_soldout: "옵션 품절",
  option_changed: "옵션 변경",
  option_price_up: "옵션 추가금 인상",
};

const STATUS_TONE: Record<string, string> = {
  승인완료: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400",
  판매중: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400",
  승인대기: "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400",
  임시저장: "bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
  승인반려: "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-400",
};

export default async function Products() {
  // 캐시 경유(scope='products') — 재방문 시 실호출 없음
  const [listRes, ...vioRes] = await Promise.all([
    cachedCall("products:list:50", () => fetchProducts()).then((r) => r.data),
    ...VIOLATION_TYPES.map((v) =>
      cachedCall(`products:violations:${v.code}`, () => fetchViolations(v.code)).then(
        (r) => r.data,
      ),
    ),
  ]);

  const list = unwrap<SellerProduct>(listRes);
  // fetchProducts 의 절단 고지 — 50건 상한에 닿았으면 아래 집계 전부가 부분 표본이다.
  // ⚠️ truncated 는 envelope 이 아니라 성공 payload(listRes.data) 안에 있다.
  const listTruncated = Boolean(listRes?.ok && listRes.data.truncated);
  const violations = VIOLATION_TYPES.map((v, i) => ({
    ...v,
    ...unwrap<SellerProduct>(vioRes[i]),
  }));
  const blockedCount = violations
    .filter((v) => v.severity === "노출제한")
    .reduce((n, v) => n + v.rows.length, 0);

  // 공급사 감시 경보(품절·가격변동) — 적재는 워처가, 소비는 여기서
  const alertsRes = watchAlerts(20);
  const alerts = alertsRes.ok ? alertsRes.data : [];
  const openAlerts = alerts.filter((a) => !a.resolved);

  // 🔴 가격 하한 경보 — 자동 하향은 실존 위협(민변 1차 신고, 레포트 §4-5)
  const floors = list.rows.map((p) => ({
    p,
    f: checkFloor(
      p.sellerProductId ? String(p.sellerProductId) : (p.sellerProductName ?? null),
      // 목록 응답에 판매가가 없으면 판정 불가로 떨어진다(추정하지 않는다)
      (p as { salePrice?: number }).salePrice ?? null,
    ),
  }));
  const belowFloor = floors.filter((x) => x.f.status === "below");
  const unknownFloor = floors.filter((x) => x.f.status === "unknown");

  return (
    <div className="space-y-6">
      <PageHead
        title="내 상품"
        tagline="지금 돈이 새고 있는 걸 찾아낸다"
        right={
          <div className="flex flex-wrap items-center gap-3">
            <CacheStamp scope="products" />
            <Link
              href="/products/new"
              className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
            >
              + 상품 등록
            </Link>
          </div>
        }
      />

      {listTruncated && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-300">
          ⚠️ 상품 조회가 상한(50건)에 닿았습니다 — 이 화면의 집계·경보는 처음 50건
          기준입니다. 그 이후 상품은 Wing에서 직접 확인하십시오.
        </p>
      )}

      {/* ── 🔴 가격 하한 경보 ─────────────────────────── */}
      {belowFloor.length > 0 && (
        <section className="rounded-xl border border-red-300 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-950/30">
          <h2 className="text-sm font-semibold text-red-800 dark:text-red-300" title={FLOOR_ALERT_BASIS}>
            ⚠️ 손익분기 미달 상품 {belowFloor.length}건 — 팔수록 손해입니다
          </h2>
          <ul className="mt-2 space-y-1">
            {belowFloor.map((x) => (
              <li key={x.p.sellerProductId} className="text-xs text-red-800 dark:text-red-300">
                · {x.p.sellerProductName} — {x.f.reason}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-red-700 dark:text-red-400">{FLOOR_ALERT_BASIS}</p>
        </section>
      )}

      {/* ── 공급사 감시 경보 ─────────────────────────── */}
      <section className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">
            공급사 감시{" "}
            {openAlerts.length > 0 ? (
              <span className="font-normal text-red-600 dark:text-red-400">
                미해소 {openAlerts.length}건
              </span>
            ) : (
              <span className="font-normal text-neutral-500">품절은 위탁 1번 사망원인입니다</span>
            )}
          </h2>
          <WatchButton />
        </div>
        {!alertsRes.ok ? (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">{alertsRes.reason}</p>
        ) : alerts.length === 0 ? (
          <p className="mt-2 text-xs text-neutral-500">{WATCH_PENDING_NOTE}</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {alerts.map((a) => (
              <li key={`${a.dome_no}-${a.created_at}-${a.kind}`} className="flex flex-wrap items-baseline gap-2 text-xs">
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    a.kind === "soldout" || a.kind === "gone"
                      ? "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300"
                      : "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                  }`}
                >
                  {ALERT_KIND[a.kind] ?? a.kind}
                </span>
                <span className="font-medium">{a.dome_no}</span>
                <span className="text-neutral-500">{a.detail}</span>
                <a
                  href={`https://domeggook.com/${encodeURIComponent(a.dome_no)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-neutral-400 underline"
                >
                  원상품 ↗
                </a>
                {a.resolved ? <span className="text-neutral-400">해결됨</span> : null}
              </li>
            ))}
          </ul>
        )}
        {unknownFloor.length > 0 && (
          <p className="mt-2 text-[11px] text-neutral-400">
            하한 판정 불가 {unknownFloor.length}건 — 쿠팡 상품 목록 응답에 판매가가 없어
            판정할 수 없습니다(원가 입력과 무관). 판매가는 Wing에서 확인하십시오.
          </p>
        )}
      </section>

      <section className="grid gap-3 sm:grid-cols-4">
        <Stat label="전체 상품" value={list.error ? "—" : list.rows.length} />
        {violations.map((v) => (
          <Stat
            key={v.code}
            label={v.label}
            value={v.error ? "—" : v.rows.length}
            sub={v.severity}
            tone={v.rows.length > 0 ? (v.severity === "노출제한" ? "danger" : "warn") : "good"}
          />
        ))}
      </section>

      {blockedCount > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-950/30">
          <p className="text-sm font-semibold text-red-800 dark:text-red-400">
            🔴 {blockedCount}개 상품이 노출 제한 상태입니다
          </p>
          <p className="mt-1 text-sm text-red-700 dark:text-red-400">
            검색에 안 뜨고 있는데 셀러는 모르는 상태입니다. 2026-06-01 브랜드·GTIN 의무화와 2026-02-02
            필수 구매옵션 의무화가 원인일 가능성이 큽니다.
          </p>
        </div>
      )}

      {violations
        .filter((v) => v.rows.length > 0)
        .map((v) => (
          <Card
            key={v.code}
            title={`${v.label} (${v.rows.length})`}
            right={
              <span className="font-mono text-xs text-neutral-400">
                violationTypes={v.code}
              </span>
            }
          >
            <Table head={["상품ID", "상품명", "브랜드", "상태"]}>
              {v.rows.map((p) => (
                <tr key={p.sellerProductId}>
                  <td className="px-4 py-2.5 font-mono text-xs">{p.sellerProductId}</td>
                  <td className="max-w-80 truncate px-4 py-2.5">{p.sellerProductName}</td>
                  <td className="px-4 py-2.5 text-xs text-neutral-500">{p.brand ?? "—"}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-xs ${STATUS_TONE[p.statusName ?? ""] ?? ""}`}
                    >
                      {p.statusName}
                    </span>
                  </td>
                </tr>
              ))}
            </Table>
          </Card>
        ))}

      <Card title="전체 상품">
        <LoadState
          error={list.error}
          empty={list.rows.length === 0}
          emptyHint="등록된 상품이 없습니다. 소싱 탐색기에서 후보를 고르거나 상품 등록기로 바로 올릴 수 있습니다."
        />
        {list.rows.length > 0 && (
          <Table head={["상품ID", "상품명", "브랜드", "상태", "등록일", "옵션(가격·재고·판매)"]}>
            {list.rows.map((p) => (
              <tr key={p.sellerProductId}>
                <td className="px-4 py-2.5 font-mono text-xs">{p.sellerProductId}</td>
                <td className="max-w-80 truncate px-4 py-2.5">{p.sellerProductName}</td>
                <td className="px-4 py-2.5 text-xs text-neutral-500">{p.brand ?? "—"}</td>
                <td className="px-4 py-2.5">
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs ${STATUS_TONE[p.statusName ?? ""] ?? ""}`}
                  >
                    {p.statusName}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-xs text-neutral-500">
                  {p.createdAt?.slice(0, 10) ?? "—"}
                </td>
                <td className="px-4 py-2.5">
                  {p.sellerProductId ? <ItemActions sellerProductId={String(p.sellerProductId)} /> : <span className="text-xs text-neutral-400">—</span>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Note>
        노출 제한 진단은 <code className="font-mono">violationTypes</code>(NO_VA_V2 / MOTA_V2 / ATTR)로
        조회합니다. 다만 <b>임시저장·승인반려 상태는 심사 대상이 아니라 0건으로 나옵니다</b> — 승인요청을
        거친 상품에만 판정이 붙습니다(실측 확인).
      </Note>
    </div>
  );
}
