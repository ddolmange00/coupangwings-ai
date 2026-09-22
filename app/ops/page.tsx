import Link from "next/link";
import { won } from "@/lib/coupangOps";
import {
  loadOpsScreen,
  sortGroups,
  type OpsGroupBy,
  type OpsGroupRow,
  type OpsPeriod,
  type OpsReport,
  type OpsScreen,
  type OpsSort,
} from "@/lib/opsLedger";
import { Card, LoadState, Note, PageHead, Stat, Table } from "@/app/Panels";
import SnapshotButton from "./SnapshotButton";
import TrendChart from "./TrendChart";

export const dynamic = "force-dynamic";

/**
 * 판매 기록 — 운영 원장(lib/opsLedger.ts)에 쌓인 주문·반품·취소·매출을 카테고리·상품군·판매 방식별로 본다.
 * 쿠팡을 직접 부르지 않는다. 원장은 [지금 적재](POST /api/ops/snapshot)와 키워드 수집 뒤 적재가 채운다.
 */

const PERIODS = [
  { id: "week", label: "주" },
  { id: "month", label: "월" },
] as const satisfies readonly { id: OpsPeriod; label: string }[];
const GROUPS = [
  { id: "top", label: "상위 카테고리" },
  { id: "mid", label: "중위 카테고리" },
  { id: "keyword", label: "상품군(키워드)" },
  { id: "mode", label: "판매 방식" },
  { id: "product", label: "상품" },
] as const satisfies readonly { id: OpsGroupBy; label: string }[];
const SORTS = [
  { id: "sales", label: "순매출 큰 순" },
  { id: "margin", label: "마진율 높은 순" },
  { id: "returnRate", label: "반품률 낮은 순" },
] as const satisfies readonly { id: OpsSort; label: string }[];
/** 차트에 그리는 최근 기간 수 */
const CHART_POINTS = 12;

type Params = Record<string, string | string[] | undefined>;
type Href = (next: { period?: OpsPeriod; group?: OpsGroupBy; sort?: OpsSort; at?: string | null }) => string;

function pick<T extends string>(value: Params[string], allowed: readonly { id: T }[], fallback: T): T {
  const v = Array.isArray(value) ? value[0] : value;
  return allowed.find((a) => a.id === v)?.id ?? fallback;
}

const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const stamp = (iso: string) => new Date(iso).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });
/** 실행 계기 — 알려진 값만 우리말을 붙이고 원래 값은 그대로 보인다 */
const TRIGGER: Record<string, string> = { manual: "화면 버튼", collection: "키워드 수집 뒤" };
const triggerLabel = (t: string) => (TRIGGER[t] ? `${TRIGGER[t]}(${t})` : t);
const WARN_BOX =
  "rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300";

export default async function Ops({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const period = pick(params.period, PERIODS, "week");
  const groupBy = pick(params.group, GROUPS, "top");
  const sort = pick(params.sort, SORTS, "sales");
  const atRaw = Array.isArray(params.at) ? params.at[0] : params.at;
  const at = atRaw && (period === "week" ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}$/).test(atRaw) ? atRaw : null;

  const href: Href = (next) => {
    const merged = { period, group: groupBy, sort, at, ...next };
    const q = new URLSearchParams({ period: merged.period, group: merged.group, sort: merged.sort });
    if (merged.at) q.set("at", merged.at);
    return `/ops?${q.toString()}`;
  };

  let screen: OpsScreen | null = null;
  let loadError: string | undefined;
  try {
    screen = loadOpsScreen({ period, groupBy, at });
  } catch (error) {
    loadError = `운영 원장을 읽지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`;
  }

  return (
    <div className="space-y-6">
      <PageHead
        title="판매 기록"
        tagline="무엇이 잘 팔리고, 남고, 덜 돌아왔는지 날마다 쌓는다"
        right={<SnapshotButton />}
      />
      {loadError || !screen ? (
        <LoadState error={loadError ?? "운영 원장을 읽지 못했습니다"} empty={false} emptyHint="" />
      ) : (
        <Body screen={screen} period={period} groupBy={groupBy} sort={sort} at={at} href={href} />
      )}
    </div>
  );
}

function Chips<T extends string>({
  label,
  items,
  current,
  link,
}: {
  label: string;
  items: readonly { id: T; label: string }[];
  current: T;
  link: (id: T) => string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-neutral-500">{label}</span>
      {items.map((item) => (
        <Link
          key={item.id}
          href={link(item.id)}
          aria-current={item.id === current ? "true" : undefined}
          className={`rounded-lg border px-2 py-1 ${
            item.id === current
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-hover)]"
              : "border-neutral-200 text-neutral-600 hover:border-neutral-400 dark:border-neutral-800 dark:text-neutral-400"
          }`}
        >
          {item.label}
        </Link>
      ))}
    </div>
  );
}

function WarnList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className={WARN_BOX}>
      <p>{title}</p>
      <ul className="mt-1 space-y-1">
        {items.map((item) => (
          <li key={item} className="break-words">
            · {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 적재 상태 — 마지막 적재·종류별 마지막 성공·못 메운 구간·실패 사유·연결 재료 문제 */
function RunStatus({ screen }: { screen: OpsScreen }) {
  const { runs, ledgerRows, issues } = screen;
  const last = runs?.lastFinished ?? null;
  const okAt = (iso: string | null) => (iso ? stamp(iso) : "성공 기록 없음");
  return (
    <section className="space-y-2 text-sm">
      <p className="text-neutral-600 dark:text-neutral-400">
        {last?.finishedAt
          ? `마지막 적재 ${stamp(last.finishedAt)} · 실행 계기 ${triggerLabel(last.trigger)} — 이번 적재 주문 ${last.ordersUpserted} · 반품·취소 ${last.returnsUpserted} · 매출 ${last.revenueUpserted}행. 원장 누적: 주문 ${ledgerRows.orders} · 반품·취소 ${ledgerRows.returns} · 매출 ${ledgerRows.revenue}행`
          : "아직 끝난 적재가 없습니다 — [지금 적재]를 누르면 최근 30일(조회 상한)을 가져와 쌓습니다."}
      </p>
      {runs && (
        <p className="text-xs text-neutral-500">
          빠짐없이 받은 마지막 적재 — 주문 {okAt(runs.lastOk.orders)} · 반품·취소 {okAt(runs.lastOk.returns)} · 매출{" "}
          {okAt(runs.lastOk.revenue)}. 다음 적재는 종류별로 이 시각 이후(최대 30일)를 조회합니다.
        </p>
      )}
      {runs?.unfinished && (
        <p className={WARN_BOX}>
          {stamp(runs.unfinished.startedAt)}에 시작한 적재({triggerLabel(runs.unfinished.trigger)})가 끝난 기록이 없습니다 — 진행 중이거나 앱 종료로 중단됐습니다.
        </p>
      )}
      <WarnList title="못 메운 구간 — 조회 상한(30일)을 넘어 원장에 비어 있는 기간입니다." items={runs?.gaps ?? []} />
      <WarnList
        title={`마지막 적재에서 실패·잘림·제외 ${last?.failures.length ?? 0}건 — 나머지는 적재됐습니다.`}
        items={last?.failures ?? []}
      />
      <WarnList title={`상품 연결 재료를 읽다가 생긴 문제 — 이 때문에 "연결 안 됨"·"원가 미등록"이 늘 수 있습니다.`} items={issues} />
    </section>
  );
}

function Body({
  screen,
  period,
  groupBy,
  sort,
  at,
  href,
}: {
  screen: OpsScreen;
  period: OpsPeriod;
  groupBy: OpsGroupBy;
  sort: OpsSort;
  at: string | null;
  href: Href;
}) {
  const { runs, ledgerRows, report } = screen;
  const unit = period === "week" ? "주" : "월";
  const windowLabel = at ? `${at} ${unit}` : "전체 적재 기간";
  const empty = ledgerRows.orders + ledgerRows.returns + ledgerRows.revenue === 0;
  const everOk = runs ? Object.values(runs.lastOk).some(Boolean) : false;
  const rows = sortGroups(report.groups, sort);
  const points = report.series.slice(-CHART_POINTS);
  const t = report.totals;
  const groupLabel = GROUPS.find((g) => g.id === groupBy)?.label ?? groupBy;
  const gaps = [
    t.incomplete.orders > 0 ? `주문 ${t.incomplete.orders}줄` : null,
    t.incomplete.receipts > 0 ? `반품·취소 ${t.incomplete.receipts}줄` : null,
    t.incomplete.revenue > 0 ? `매출 ${t.incomplete.revenue}행` : null,
  ].filter(Boolean);

  return (
    <>
      <RunStatus screen={screen} />

      {empty ? (
        <section className="rounded-xl border border-neutral-200 bg-white p-8 text-center dark:border-neutral-800 dark:bg-neutral-900">
          <p className="text-sm text-neutral-700 dark:text-neutral-300">
            {!runs
              ? "아직 적재한 적이 없습니다 — [지금 적재]를 누르면 쿠팡에서 주문·반품·매출을 가져와 쌓습니다."
              : !everOk
                ? "적재는 돌았지만 조회가 한 번도 끝까지 성공하지 못해 기록이 비어 있습니다 — 위 실패 사유를 확인하십시오."
                : "아직 판매 기록이 없습니다 — 첫 주문이 들어오면 여기에 쌓입니다."}
          </p>
          <p className="mt-2 text-xs text-neutral-500">
            적재할 때마다 주문·반품·매출을 기본키로 덮어써 중복 없이 누적합니다. 쿠팡 조회 기간을 지난 기록도 여기에는 남습니다.
          </p>
        </section>
      ) : (
        <>
          <section className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="주문 수" value={t.orders} sub={windowLabel} />
            <Stat label="순판매 수량" value={t.quantity} sub={`주문 ${t.orderedQuantity} − 취소 ${t.cancelQuantity}`} />
            <Stat label="순매출" value={`${won(t.sales)}원`} sub="판매가 × 순판매" />
            <Stat
              label="실마진(원가 등록분)"
              value={t.margin == null ? "—" : `${won(t.margin)}원`}
              sub={
                t.costMissing.rows > 0
                  ? `원가 미등록 ${t.costMissing.rows}행 · 정산 ${won(t.costMissing.settlement)}원 별도`
                  : t.margin == null
                    ? "매출 인식 전이거나 원가 미등록"
                    : `마진율 ${pct(t.marginRate)}`
              }
              tone={t.margin != null && t.margin < 0 ? "danger" : "plain"}
            />
            <Stat label="반품률" value={pct(t.returnRate)} sub={`반품 ${t.returnQuantity} ÷ 순판매 ${t.quantity}`} />
            <Stat label="취소율" value={pct(t.cancelRate)} sub={`취소 ${t.cancelQuantity} ÷ 주문 ${t.orderedQuantity}`} />
          </section>
          {gaps.length > 0 && (
            <p className="text-xs text-neutral-500">값(수량·판매가·정산액)이 비어 합계에서 뺀 것 — {gaps.join(" · ")}</p>
          )}

          <section className="space-y-2">
            <Chips label="기간" items={PERIODS} current={period} link={(id) => href({ period: id, at: null })} />
            <Chips label="묶음" items={GROUPS} current={groupBy} link={(id) => href({ group: id })} />
            <Chips label="정렬" items={SORTS} current={sort} link={(id) => href({ sort: id })} />
          </section>

          <Card
            title={`최근 ${points.length}${unit} 추이`}
            right={
              at ? (
                <Link href={href({ at: null })} className="text-xs text-[var(--accent)] hover:underline">
                  {at} {unit} 선택 해제
                </Link>
              ) : (
                <span className="text-xs text-neutral-500">막대를 누르면 아래 표가 그 기간으로 좁혀집니다</span>
              )
            }
          >
            {points.length === 0 ? (
              <p className="px-4 py-6 text-sm text-neutral-500">날짜가 적힌 행이 없어 추이를 그릴 수 없습니다.</p>
            ) : (
              <>
                <TrendChart points={points} period={period} selected={at} hrefFor={(p) => href({ at: p })} />
                <details className="border-t border-neutral-200 px-4 py-2 text-xs dark:border-neutral-800">
                  <summary className="cursor-pointer text-neutral-500">기간별 수치 표</summary>
                  <div className="overflow-x-auto">
                    <table className="mt-2 w-full min-w-[480px] tabular-nums">
                      <thead className="text-left text-neutral-500">
                        <tr>
                          {["기간", "주문", "순판매", "취소", "순매출", "반품", "실마진"].map((h) => (
                            <th key={h} className="py-1 pr-4 font-medium">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {points.map((p) => (
                          <tr key={p.period}>
                            <td className="py-1 pr-4">{p.period}</td>
                            <td className="py-1 pr-4">{p.orders}</td>
                            <td className="py-1 pr-4">{p.quantity}</td>
                            <td className="py-1 pr-4">{p.cancelQuantity}</td>
                            <td className="py-1 pr-4">{won(p.sales)}원</td>
                            <td className="py-1 pr-4">{p.returnQuantity}</td>
                            <td className="py-1 pr-4">{p.margin == null ? "원가 등록분 없음" : `${won(p.margin)}원`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            )}
          </Card>

          <Highlights report={report} />

          <Card
            title={`${groupLabel}별 — ${windowLabel}`}
            right={<span className="text-xs text-neutral-500">{SORTS.find((s) => s.id === sort)?.label}</span>}
          >
            {rows.length === 0 ? (
              <p className="px-4 py-6 text-sm text-neutral-500">이 기간에는 기록이 없습니다.</p>
            ) : (
              <Table
                head={[groupLabel, "상품", "주문", "순판매", "순매출", "반품", "반품률", "취소", "취소율", "정산 예정", "실마진", "마진율", "원가 미등록"]}
              >
                {rows.map((g) => (
                  <GroupRow key={g.key} g={g} />
                ))}
              </Table>
            )}
          </Card>

          <Coverage report={report} />
        </>
      )}

      <Note>
        기준일이 지표마다 다릅니다 — 주문·순매출은 주문일(취소는 그 주문의 주문일로 돌려 뺌), 반품은 접수일, 정산 예정·실마진은 쿠팡 매출
        인식일입니다. 반품률 = 반품 수량 ÷ 순판매 수량, 취소율 = 취소 수량 ÷ 주문 수량이며 주문 기록과 못 이은 접수는 비율에 넣지 않고 따로
        셉니다. 실마진 = 정산 예정액 − (매입가 + 셀러부담 배송비) × 수량(수익·정산 화면과 같은 산식)이고, 환불은 같은 주문·옵션의 판매와
        상계합니다(반품 상품 원가는 회수된다고 가정). 원가 장부에 없는 상품은 추정하지 않고 &ldquo;원가 미등록&rdquo;으로 따로 셉니다.
      </Note>
    </>
  );
}

/** 표 위 본문 — 지금 표에서 읽히는 사실만 적는다(표본 수를 함께). */
function Highlights({ report }: { report: OpsReport }) {
  const linked = report.groups.filter((g) => !g.unlinked);
  const orphan = report.orphanReceipts.returns;
  const orphanText =
    orphan.lines > 0 ? `주문 기록과 못 이은 반품 ${orphan.lines}줄(${orphan.quantity}개)은 어느 묶음인지 몰라 빠져 있습니다` : null;
  const orphanNote = orphanText ? ` — 단, ${orphanText}` : "";
  if (linked.length === 0) {
    return (
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        카테고리로 이은 상품이 아직 없어 묶음끼리 비교할 수 없습니다 — 아래 표의 &ldquo;연결 안 됨&rdquo; 사유를 확인하십시오.
        {orphanText && ` 또한 ${orphanText}.`}
      </p>
    );
  }
  const topSales = sortGroups(linked, "sales")[0];
  const topMargin = sortGroups(linked, "margin").find((g) => g.marginRate != null);
  const lowReturn = sortGroups(linked, "returnRate").find((g) => g.returnRate != null);
  return (
    <ul className="space-y-1 text-sm text-neutral-700 dark:text-neutral-300">
      <li>
        · 순매출 1위는 <b className="font-semibold">{topSales.label}</b> — {won(topSales.sales)}원(순판매 {topSales.quantity}개)
      </li>
      <li>
        {topMargin
          ? `· 마진율 1위는 ${topMargin.label} — ${pct(topMargin.marginRate)}(원가 등록 매출 ${won(topMargin.marginSales)}원 기준)`
          : "· 실마진을 낼 수 있는 묶음이 아직 없습니다 — 매출 인식 전이거나 원가가 등록되지 않았습니다"}
      </li>
      <li>
        {lowReturn
          ? `· 반품률이 가장 낮은 곳은 ${lowReturn.label} — ${pct(lowReturn.returnRate)}(순판매 ${lowReturn.quantity}개 중 반품 ${lowReturn.returnQuantity}개)${orphanNote}`
          : `· 순판매가 있는 묶음이 없어 반품률을 비교할 수 없습니다${orphanNote}`}
      </li>
    </ul>
  );
}

/** 연결·원가·접수 연결의 빈칸을 숫자로 — 0 으로 섞지 않은 것들을 여기서 센다 */
function Coverage({ report }: { report: OpsReport }) {
  const { products, costIssues, categorySources, orphanReceipts, receiptsCountedByPurchase } = report;
  return (
    <section className="space-y-1 text-xs text-neutral-600 dark:text-neutral-400">
      <p>
        상품 {products.total}개 중 카테고리까지 이은 것 {products.linked}개 · 연결 안 됨 {products.unlinked}개
        {products.reasons.length > 0 && ` (${products.reasons.map((r) => `${r.reason} ${r.products}개`).join(" · ")})`}
      </p>
      <p>
        카테고리 근거 — 등록 카테고리 코드 {categorySources.coupang}개 · 키워드 쿠팡 추천 {categorySources.predict}개 · 발굴 시드 계보{" "}
        {categorySources.seed}개
      </p>
      {costIssues.length > 0 && <p>원가를 못 찾은 상품 — {costIssues.map((c) => `${c.reason} ${c.products}개`).join(" · ")}</p>}
      {(orphanReceipts.returns.lines > 0 || orphanReceipts.cancels.lines > 0) && (
        <p>
          주문 기록과 못 이은 접수 — 반품 {orphanReceipts.returns.lines}줄({orphanReceipts.returns.quantity}개) · 취소{" "}
          {orphanReceipts.cancels.lines}줄({orphanReceipts.cancels.quantity}개). 판매 분모가 없어 묶음·합계 비율에 넣지 않았습니다.
        </p>
      )}
      {receiptsCountedByPurchase > 0 && (
        <p>접수 수량(cancelCount)이 없어 주문 수량(purchaseCount)으로 센 반품·취소 {receiptsCountedByPurchase}줄 — 부분 반품이면 크게 잡힙니다.</p>
      )}
    </section>
  );
}

function GroupRow({ g }: { g: OpsGroupRow }) {
  const cell = "px-4 py-2.5 text-right tabular-nums";
  return (
    <tr className={g.unlinked ? "bg-neutral-50 dark:bg-neutral-800/40" : undefined}>
      <td className="max-w-64 px-4 py-2.5">
        <div className="truncate" title={g.label}>
          {g.label}
        </div>
        {g.unlinked && g.reasons.length > 0 && (
          <ul className="mt-1 space-y-1 text-[11px] text-neutral-500">
            {g.reasons.map((r) => (
              <li key={r.reason} className="whitespace-normal">
                {r.reason} — {r.products}개
              </li>
            ))}
          </ul>
        )}
      </td>
      <td className={cell}>{g.products}</td>
      <td className={cell}>{g.orders}</td>
      <td className={cell}>{g.quantity}</td>
      <td className={cell}>{won(g.sales)}</td>
      <td className={cell}>{g.returnQuantity}</td>
      <td className={cell}>{pct(g.returnRate)}</td>
      <td className={cell}>{g.cancelQuantity}</td>
      <td className={cell}>{pct(g.cancelRate)}</td>
      <td className={cell}>{won(g.settlement)}</td>
      <td className={`${cell} ${g.margin != null && g.margin < 0 ? "text-red-600 dark:text-red-400" : ""}`}>
        {g.margin == null ? <span className="text-xs text-neutral-400">계산 불가</span> : won(g.margin)}
      </td>
      <td className={cell}>{pct(g.marginRate)}</td>
      <td className={`${cell} text-xs text-neutral-500`}>
        {g.costMissing.rows > 0 ? `${g.costMissing.rows}행 · ${won(g.costMissing.settlement)}원` : "—"}
      </td>
    </tr>
  );
}
