import Link from "next/link";
import {
  fetchProducts,
  fetchViolations,
  fetchOrders,
  fetchInquiries,
  fetchReturns,
  unwrap,
  ORDER_STATUS,
  VIOLATION_TYPES,
  type SellerProduct,
  type OrderSheet,
  type ReturnRequest,
  type Inquiry,
} from "@/lib/coupangOps";
import { notableKeywords, matchSummary, watchAlerts, WATCH_PENDING_NOTE } from "@/lib/db";
import { cachedCall, cachedSync } from "@/lib/coupangCache";
import CacheStamp from "./CacheStamp";
import { readGrowth } from "@/lib/growth";
import { currentStage } from "@/lib/roadmap";

const won = (n: number) => n.toLocaleString("ko-KR");

/** 노출제한 = 지금 돈이 새는 상태. 다른 등급과 섞지 않는다. */
const BLOCKING = VIOLATION_TYPES.filter((v) => v.severity === "노출제한");

/**
 * 오늘 카드 줄 — 대시보드의 "지금 무슨 일이 있나".
 *
 * 🔴 카드마다 **행동 링크가 있어야 한다**(CLAUDE.md §5 — 행동으로 이어지지 않는
 *    진단 차트는 만들지 않는다). 숫자만 보여주고 끝나는 카드는 여기 못 들어온다.
 * 🔴 실패는 "—" 로 삼키지 않고 **사유를 카드 안에 그대로 띄운다**(§3.4).
 * 🔴 쿠팡 호출 날짜 형식은 coupangOps.ts 가 흡수한다 — 여기서 임의 형식을 만들지 않는다.
 */
/**
 * ⚠️ 쿠팡은 동시 호출이 몰리면 429 를 준다(실측 2026-08-03: 주문 5종을 병렬로 쏘니
 *    주문·문의·반품 카드가 전부 429). 한 묶음 안에서는 **순차로** 돈다.
 */
async function series<T, R>(
  items: readonly T[],
  fn: (x: T) => Promise<R>,
  gapMs = 250,
): Promise<R[]> {
  const out: R[] = [];
  for (const it of items) {
    if (out.length) await new Promise((r) => setTimeout(r, gapMs));
    out.push(await fn(it));
  }
  return out;
}

export default async function TodayCards() {
  // 🔴 전부 캐시 경유(scope='home') — 탭을 오갈 때마다 쿠팡을 다시 부르지 않는다.
  //    실제 재조회는 "최신 정보 불러오기" 버튼이 캐시를 비운 뒤에만 일어난다.
  const [productsRes, vioRes, orderRes, inqRaw, returnsRes] = await Promise.all([
    cachedCall("home:products:50", () => fetchProducts(50)).then((r) => r.data),
    series(BLOCKING, (v) =>
      cachedCall(`home:violations:${v.code}`, () => fetchViolations(v.code)).then((r) => r.data),
    ),
    // 오늘 하루치 — coupangOps 가 yyyy-MM-dd+09:00 로 변환한다
    series(ORDER_STATUS, async (s) => ({
      ...s,
      ...unwrap<OrderSheet>(
        (await cachedCall(`home:orders:${s.code}:d0`, () => fetchOrders(s.code, 0))).data,
      ),
    })),
    cachedCall("home:inquiries:NOANSWER", () => fetchInquiries("NOANSWER")).then((r) => r.data),
    cachedCall("home:returns:7", () => fetchReturns(7)).then((r) => r.data),
  ]);

  const products = unwrap<SellerProduct>(productsRes);
  const violations = BLOCKING.map((v, i) => ({ ...v, ...unwrap<SellerProduct>(vioRes[i]) }));
  const vioError = violations.find((v) => v.error)?.error;
  const blocked = violations.reduce((n, v) => n + v.rows.length, 0);

  const orderError = orderRes.find((r) => r.error)?.error;
  const orderTotal = orderRes.reduce((n, r) => n + r.rows.length, 0);
  const toShip = orderRes
    .filter((r) => r.code === "ACCEPT" || r.code === "INSTRUCT")
    .reduce((n, r) => n + r.rows.length, 0);

  // 문의는 {data:{content:[...]}} 구조라 unwrap 을 쓰지 않는다(/cs 와 같은 처리)
  const inquiries: Inquiry[] = inqRaw.ok ? (inqRaw.data.data?.content ?? []) : [];
  const inqError = inqRaw.ok ? undefined : `${inqRaw.status ?? "-"} ${inqRaw.reason}`;

  const returns = unwrap<ReturnRequest>(returnsRes);
  const pendingReturns = returns.rows.filter((r) => r.receiptStatus !== "RETURNS_COMPLETED");

  const notable = cachedSync("sourcing:notable:6", () => notableKeywords(6)).data;
  const matches = cachedSync("sourcing:matchSummary", () => matchSummary()).data;
  // 공급사 감시 — 품절은 위탁 1번 사망원인(레포트 §4-1)
  // 성장 단계 — 지금 어디고 다음 한 개가 뭔지
  const growth = readGrowth();
  const stage = currentStage(growth.checked);

  const alertsRes = watchAlerts(20);
  const alerts = alertsRes.ok ? alertsRes.data : [];
  const openAlerts = alerts.filter((a) => !a.resolved);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-neutral-700 dark:text-neutral-300">오늘</h2>
        {/* 캐시를 비운 뒤 재렌더해야 실제로 갱신된다 — 재렌더만으로는 옛 값 그대로다 */}
        <CacheStamp scope="home" />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <ActionCard
          title="등록 상품"
          value={products.error ? "—" : won(products.rows.length)}
          sub={
            vioError
              ? undefined
              : blocked > 0
                ? `노출제한 ${won(blocked)}건 — 지금 돈이 새고 있습니다`
                : "노출제한 0건"
          }
          tone={blocked > 0 ? "danger" : "plain"}
          href="/products"
          cta="내 상품 열기"
          error={products.error ?? vioError}
        />

        <ActionCard
          title="오늘 주문"
          value={orderError ? "—" : won(orderTotal)}
          sub={orderError ? undefined : `처리 대기 ${won(toShip)}건 (결제완료 + 상품준비중)`}
          tone={toShip > 0 ? "warn" : "plain"}
          href="/orders"
          cta="주문 처리하기"
          error={orderError}
        />

        <ActionCard
          title="미답변 문의"
          value={inqError ? "—" : won(inquiries.length)}
          sub={inqError ? undefined : "24시간 내 답변 = 판매자 점수 항목"}
          tone={inquiries.length > 0 ? "danger" : "good"}
          href="/cs"
          cta="답변하러 가기"
          error={inqError}
        />

        <ActionCard
          title="성장 단계"
          value={stage.stage.title.replace(/단계.*$/, "단계")}
          sub={stage.next ? `다음: ${stage.next.label}` : "이 단계 완료"}
          tone={stage.next ? "plain" : "good"}
          href="/growth"
          cta="로드맵 열기"
        />

        <ActionCard
          title="공급사 감시"
          value={!alertsRes.ok ? "—" : String(openAlerts.length)}
          sub={
            !alertsRes.ok
              ? undefined
              : openAlerts.length > 0
                ? `${openAlerts[0].kind === "soldout" ? "품절" : openAlerts[0].kind === "gone" ? "상품 사라짐" : "가격변동"} · ${openAlerts[0].dome_no}`
                : alerts.length === 0
                  ? WATCH_PENDING_NOTE
                  : "미해결 경보 없음"
          }
          tone={openAlerts.length > 0 ? "danger" : "plain"}
          href="/products"
          cta="경보 확인하기"
          error={alertsRes.ok ? undefined : alertsRes.reason}
        />

        <ActionCard
          title="반품 요청"
          value={returns.error ? "—" : won(returns.rows.length)}
          sub={returns.error ? undefined : `처리 대기 ${won(pendingReturns.length)}건 · 최근 7일`}
          tone={pendingReturns.length > 0 ? "warn" : "plain"}
          href="/cs"
          cta="반품 처리하기"
          error={returns.error}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* 상품매칭 현황 — 소싱이 어디까지 왔나 */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
          <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">
            상품매칭 현황
          </div>
          {matches.ok ? (
            <>
              <div className="mt-1.5 text-2xl font-semibold tabular-nums">
                {won(Object.values(matches.data.byVerdict).reduce((n, v) => n + v, 0))}
                <span className="ml-1 text-sm font-normal text-neutral-500">건 중</span>{" "}
                <span className="text-emerald-600 dark:text-emerald-400">
                  {won(matches.data.profitable)}
                </span>
                <span className="ml-1 text-sm font-normal text-neutral-500">건 마진+</span>
              </div>
              <div className="mt-1 text-xs text-neutral-500">
                키워드 {won(matches.data.keywords)}개
                {matches.data.latestDate ? ` · ${matches.data.latestDate} 회차` : ""}
                {Object.entries(matches.data.byVerdict).length > 0 && (
                  <>
                    {" · "}
                    {Object.entries(matches.data.byVerdict)
                      .map(([v, n]) => `${v} ${won(n)}`)
                      .join(" · ")}
                  </>
                )}
              </div>
            </>
          ) : (
            <p className="mt-1.5 break-words text-xs leading-relaxed text-amber-700 dark:text-amber-400">
              {matches.reason}
            </p>
          )}
          <Link
            href="/sourcing"
            className="mt-3 inline-block text-xs font-medium text-neutral-900 underline dark:text-white"
          >
            소싱 리포트 →
          </Link>
        </div>

        {/* 오늘 주목 키워드 — 사유 없이는 올리지 않는다 */}
        <div className="rounded-xl border border-neutral-200 bg-white p-4 lg:col-span-2 dark:border-neutral-800 dark:bg-neutral-900">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">
              오늘 주목 키워드
            </div>
            {notable.ok && (
              <span className="text-[11px] text-neutral-400">{notable.data.label}</span>
            )}
          </div>

          {!notable.ok ? (
            <p className="mt-2 break-words text-xs leading-relaxed text-amber-700 dark:text-amber-400">
              {notable.reason}
            </p>
          ) : notable.data.items.length === 0 ? (
            <p className="mt-2 text-xs text-neutral-500">
              올릴 만한 신호가 없습니다 — 신호·매칭·gap 어느 쪽에서도 후보가 나오지 않았습니다.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {notable.data.items.map((k) => (
                <li key={`${k.kind}-${k.keyword}`}>
                  <Link
                    href={`/sourcing/${encodeURIComponent(k.keyword)}`}
                    className="flex flex-wrap items-baseline gap-x-2 rounded px-1 py-0.5 text-sm transition hover:bg-neutral-50 dark:hover:bg-neutral-800/60"
                  >
                    <span className="font-medium">{k.keyword}</span>
                    <span className="text-xs text-neutral-500">{k.reason}</span>
                    <span className="text-[10px] text-neutral-400">[{k.basis}]</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

function ActionCard({
  title,
  value,
  sub,
  tone = "plain",
  href,
  cta,
  error,
}: {
  title: string;
  value: string;
  sub?: string;
  tone?: "plain" | "good" | "warn" | "danger";
  href: string;
  cta: string;
  error?: string;
}) {
  const toneStyle = {
    plain: "",
    good: "text-emerald-600 dark:text-emerald-400",
    warn: "text-amber-600 dark:text-amber-400",
    danger: "text-red-600 dark:text-red-400",
  }[tone];

  return (
    <div className="flex flex-col rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">{title}</div>
      <div className={`mt-1.5 text-2xl font-semibold tabular-nums ${error ? "" : toneStyle}`}>
        {value}
      </div>
      {/* 🔴 실패를 "—" 로만 두지 않는다 — 왜 못 가져왔는지 그대로 띄운다.
          429 는 설정 문제가 아니라 요청 한도이므로 대응(재시도)을 함께 알려준다. */}
      {error ? (
        <p className="mt-1 break-words rounded bg-red-50 px-2 py-1 font-mono text-[11px] leading-snug text-red-700 dark:bg-red-950/40 dark:text-red-400">
          {error.trim()}
          {error.includes("429") && " — 쿠팡 요청 한도. 잠시 후 새로고침하면 됩니다"}
        </p>
      ) : (
        sub && <div className="mt-1 text-xs text-neutral-500">{sub}</div>
      )}
      <Link
        href={href}
        className="mt-auto pt-3 text-xs font-medium text-neutral-900 underline dark:text-white"
      >
        {cta} →
      </Link>
    </div>
  );
}
