import Link from "next/link";
import { notFound } from "next/navigation";
import {
  keywordCategory,
  keywordDetail,
  usableSegments,
  productMatches,
  type DbResult,
  type ProductMatch,
} from "@/lib/db";

import { sparklinePoints } from "@/lib/topicStats";
import AdSimulator from "./AdSimulator";
import { bidLadder, combineDevices } from "@/lib/adCost";
import { performanceEstimate } from "@/lib/naver";
import { readSettings } from "@/lib/settings";
import { averagePositionBid } from "@/lib/naver";
import { cachedCall } from "@/lib/coupangCache";
import SupplyDetailPanel from "../SupplyPanel";
import SupplySummary from "../SupplySummary";
import MultiSourceSourcing from "./MultiSourceSourcing";
import MarketRefresh from "./MarketRefresh";
import SupplyAutoQuick from "./SupplyAutoQuick";
import MatchRunButton from "./MatchRunButton";
import WatchToggle from "../WatchToggle";
import LegalBadges from "../LegalBadges";
import { judge } from "@/lib/legalGate";
import { ensureSourcingDb } from "@/lib/sourcingCollector";
import { marketSourceLabel } from "@/lib/marketSources";
import { todaySnapshotDate } from "@/lib/sourcingPipeline";

export const dynamic = "force-dynamic";

const won = (n: number) => n.toLocaleString("ko-KR");

/**
 * URL 세그먼트 디코드. 잘못된 escape(`50%할인` 처럼 날것의 %)는 URIError 를 던져
 * 페이지 전체를 500 으로 만든다 — 그때는 원문을 그대로 쓴다(적대 검수 B-11).
 */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** supply_daily.market — 위탁과 사입은 매입가·재고부담이 다르다 */
const SUPPLY_MARKET_LABEL: Record<string, string> = {
  supply: "위탁 (도매매)",
  dome: "사입 (도매꾹)",
};

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="text-xs text-neutral-500">{label}</span>
      <span className="text-right text-sm font-medium tabular-nums">
        {value}
        {sub && <span className="ml-1.5 text-xs font-normal text-neutral-400">{sub}</span>}
      </span>
    </div>
  );
}

function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
      <h2 className="text-sm font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-neutral-500">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export default async function KeywordDetail({
  params,
}: {
  params: Promise<{ keyword: string }>;
}) {
  ensureSourcingDb();
  // ⚠️ 실측(2026-08-03): 이 라우트의 params 는 **퍼센트 인코딩된 채로** 들어온다.
  //    디코드를 빼면 한글 키워드가 전부 404 가 된다(검수 B-11 지적대로 제거했다가 회귀 확인).
  //    다만 원 지적의 위험(잘못된 '%' → URIError → 500)은 실재하므로 **안전 디코드**를 쓴다.
  const { keyword: rawKeyword } = await params;
  const keyword = safeDecode(rawKeyword);

  const detail = keywordDetail(keyword);
  // 🔴 조회 실패를 404 로 둔갑시키지 않는다 — 사유를 화면에 띄운다(적대 검수 B-15).
  if (!detail.ok) {
    return (
      <div className="space-y-4">
        <Link href="/sourcing" className="text-xs text-neutral-500 hover:underline">
          ← 소싱 탐색기
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{keyword}</h1>
        <section className="rounded-2xl border border-red-300 bg-red-50 p-5 dark:border-red-800/50 dark:bg-red-950/30">
          <p className="text-sm font-semibold text-red-800 dark:text-red-400">
            키워드 지형을 읽지 못했습니다
          </p>
          <p className="mt-1 break-words font-mono text-xs text-red-700 dark:text-red-400">
            {detail.reason}
          </p>
        </section>
      </div>
    );
  }
  // data === null 은 "이 키워드가 수집된 적 없다" 하나뿐 — 이때만 404 다.
  if (!detail.data) notFound();

  const { latest, history, supply, supplyHistory, market, siblings, watch } = detail.data;

  // ── 상품단위 매칭 ───────────────────────────────────────────────────────
  // 있으면 이것이 이긴다 — 키워드 대표값(도매 중앙가 vs 쇼핑 검색 중앙가)은
  // "같은 물건인가"를 모른 채 낸 대리 판정이었다(SOURCING §2.7.2).
  // 가격 급 — 단일 중앙값이 뭉개는 "제습기 vs 제습제"를 분리해 보여준다
  const { segs, reason: segReason } = usableSegments(keyword);

  const pmRes = productMatches(keyword);
  const pmRows = pmRes.ok ? pmRes.data.rows : [];

  // 대표 시장 가격대 = 키워드의 **유사상품 시장 분포**일 뿐, 어떤 SKU의 판매가는 아니다.
  const marketQuote = market.find((x) =>
    ["brightdata_naver", "serpapi_naver", "danawa_live", "naver_shopping", "danawa", "enuri"].includes(x.source),
  ) ?? market[0];
  const marketDate = marketQuote?.snapshot_date;
  const marketLatest = market.filter((x) => x.snapshot_date === marketDate);
  const marketFresh = market.some((x) => x.snapshot_date === todaySnapshotDate());
  const marketAvg = marketQuote?.median ?? 0;

  // 키워드 단계에는 마진·손익분기·대표 SKU가 없다. 돈 계산은 아래 SKU별 product_match에서만 한다.
  const kc = keywordCategory(keyword);
  const kcPath = kc.ok && kc.data ? [kc.data.cat1, kc.data.cat2 ?? ""].filter(Boolean) : [];
  const legal = judge({ keyword, categoryPath: kcPath });
  // 순위별 평균 입찰가(실측, 설계 Q1) — 광고비 통설의 시세 근거. 실패해도 화면은 살아 있게.
  const bidsCache = await cachedCall(`sourcing:bids:${keyword}`, () =>
    averagePositionBid([keyword], [1, 3]),
  );
  const bidsRes = bidsCache.data;
  const bidRows = bidsRes.ok
    ? bidsRes.data.filter((row) => row.keyword === keyword && row.bid != null)
    : [];
  // 광고 단가 시뮬레이션(design-ad-cost.md) — 1위 평균입찰가 사다리 × Estimate 성과 추정.
  // 성공/실패 모두 캐시 규약대로: ok:false 는 저장되지 않아 다음 진입에 재시도한다.
  const topBid =
    bidRows.find((row) => row.position === 1)?.bid ??
    bidRows.find((row) => row.bid != null)?.bid ??
    null;
  const ladder = bidLadder(topBid);
  // 메리트 판정의 수익성 증거 — 등급 산식(gradeKeyword)과 같은 관례로 3위 입찰가 우선, 없으면 1위.
  const meritBid =
    bidRows.find((row) => row.position === 3)?.bid ??
    bidRows.find((row) => row.position === 1)?.bid ??
    null;
  const adPerfCache = await cachedCall(`sourcing:adperf:${keyword}`, () =>
    performanceEstimate(keyword, ladder),
  );
  const adPerfRes = adPerfCache.data;
  const adRows = adPerfRes.ok ? combineDevices(adPerfRes.data) : [];

  return (
    <div className="space-y-6">
      <div>
        <Link href="/sourcing" className="text-xs text-neutral-500 hover:underline">
          ← 소싱 탐색기
        </Link>
        <div className="mt-1.5 flex flex-wrap items-baseline gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{keyword}</h1>
          {watch && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                watch.status === "confirmed" || watch.status === "starred"
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400"
                  : watch.status === "rejected"
                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400"
                    : watch.status === "excluded"
                      ? "bg-neutral-100 text-neutral-400 dark:bg-neutral-800 dark:text-neutral-500"
                      : "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
              }`}
              title={watch.gate_note ?? undefined}
            >
              {watch.status === "confirmed"
                ? "키워드 통과"
                : watch.status === "starred"
                  ? "★ 키워드 확정"
                  : watch.status === "rejected"
                    ? "키워드 제외"
                    : watch.status === "excluded"
                      ? "키워드 숨김"
                      : "키워드 확인 대기"}
            </span>
          )}
          {/* 사용자 판단 — 다음 수집 타깃에 누적된다(설계 B2). 자동 판정 근거는 게이트 배지가 말한다 */}
          <WatchToggle keyword={keyword} status={watch?.status} />
        </div>
        <p className="mt-1 text-sm text-neutral-500">
          {latest.seed} 계열 · 스냅샷 {history.at(-1)?.snapshot_date}
        </p>
      </div>

      {/* 진입 시 시장가 자동 수집 — 오늘 스냅샷이 없을 때만 1회 */}
      <MarketRefresh keyword={keyword} marketFresh={marketFresh} />
      {/* 도매꾹 공급 스냅샷도 같은 원칙 — 오늘 것이 없으면 자동으로 조회·영속한다(설계 A2) */}
      <SupplyAutoQuick
        keyword={keyword}
        suppliedToday={supply?.snapshot_date === todaySnapshotDate()}
      />

      {/* ── ① 합법성 (판정 순서 1번) ───────────── */}
      {(legal.hits.length > 0 || legal.reason) && (
        <Panel title="① 다뤄도 되나 — 합법성" note="상품·카테고리 규칙표 대조 (SOURCING-REPORT §5)">
          <LegalBadges verdict={legal} />
        </Panel>
      )}

      {/* ── 키워드 신호: 수요·경쟁·시장 가격대만. 마진은 SKU 단계에서만 ── */}
      <section className="rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">키워드 신호</h2>
          <span className="text-xs text-neutral-400">키워드 자체에는 마진이 없습니다</span>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/50">
            <div className="text-[11px] text-neutral-400">월 검색량</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{latest.total_qc.toLocaleString()}회</div>
          </div>
          <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/50">
            <div className="text-[11px] text-neutral-400">광고/경쟁 신호</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">깊이 {latest.pl_avg_depth ?? 0}</div>
            <div className="text-[10px] text-neutral-400">경쟁도 {latest.comp_idx ?? "—"}</div>
          </div>
          <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/50">
            <div className="text-[11px] text-neutral-400">공급 후보</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{supply ? `${supply.supply_count.toLocaleString()}건` : "미수집"}</div>
          </div>
          <div className="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-800/50">
            <div className="text-[11px] text-neutral-400">유사시장 가격 중앙</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{marketAvg > 0 ? `${won(marketAvg)}원` : "미수집"}</div>
            {marketQuote && <div className="text-[10px] text-neutral-400">25~75% {won(marketQuote.p25)}~{won(marketQuote.p75)}원</div>}
          </div>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-neutral-500">
          위 값은 <strong>어떤 상품을 팔지 고르는 시장 문맥</strong>입니다. 매입가·배송비·판매가·손익분기·마진은
          아래 상품 대조에서 SKU별로 따로 계산합니다. 동일상품 확인 SKU는 {pmRows.filter((r) => r.verdict === "matched").length}건입니다.
        </p>
      </section>

      {adRows.length > 0 && (
        <Panel
          title="키워드 메리트 판정"
          note="검색량·광고주 경쟁 등 키워드 시장 신호만 봅니다 — 상품 마진은 사용하지 않습니다"
        >
          <AdSimulator
            rows={adRows}
            initialCvr={readSettings().adCvr ?? 0.02}
            totalQc={latest.total_qc}
            plAvgDepth={latest.pl_avg_depth ?? 0}
            compIdx={latest.comp_idx ?? ""}
            bid={meritBid}
          />
        </Panel>
      )}
      {!adPerfRes.ok && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-400">
          입찰 성과 추정치를 가져오지 못했습니다 — {adPerfRes.reason ?? "알 수 없는 사유"}.
          이 실패는 상품 마진 판정과 무관합니다.
        </p>
      )}

      {/* ── 다중 소스 가격 탐색 ─────────────── */}
      <MultiSourceSourcing keyword={keyword} />

      {/* ── 시장 세그먼트 ─────────────────────
          🔴 "제습기 41만원" 하나로는 6만원 소형기도 4천원 제습제도 전부 뭉개진다.
             급을 나눠 보여야 셀러가 **어느 시장에 들어갈지**를 고를 수 있다. */}
      <Panel
        title="시장 가격 급"
        note={
          segs.length > 0
            ? `${segs[0].source} · ${segs[0].snapshot_date} 기준 · 같은 키워드라도 급이 다르면 다른 시장입니다`
            : "가격대별로 나눈 시장 구조"
        }
      >
        {segs.length === 0 ? (
          <p className="text-sm text-neutral-500">{segReason}</p>
        ) : (
          <div className="space-y-2">
            {segs.map((g) => {
              const span = Math.max(1, segs[segs.length - 1].high - segs[0].low);
              const left = ((g.low - segs[0].low) / span) * 100;
              const width = Math.max(2, ((g.high - g.low) / span) * 100);
              return (
                <div key={g.seg}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium">
                      {g.label ?? `${won(g.low)}~${won(g.high)}원`}
                    </span>
                    <span className="text-neutral-500">
                      {won(g.low)} ~ {won(g.high)}원 · 중앙{" "}
                      <strong className="text-neutral-900 dark:text-white">{won(g.median)}</strong>
                      원 · 표본 {won(g.n)}
                    </span>
                  </div>
                  {/* 전체 축 위에서 이 급이 차지하는 구간 */}
                  <div className="mt-1 h-1.5 rounded-full bg-neutral-100 dark:bg-neutral-800">
                    <div
                      className="h-1.5 rounded-full bg-blue-500/70"
                      style={{ marginLeft: `${left}%`, width: `${width}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ── 수요 ─────────────────────────── */}
        <Panel title="수요" note="네이버 검색광고 · 월간 집계라 하루로는 움직이지 않습니다">
          <Row label="월 검색량" value={`${won(latest.total_qc)}회`} />
          <Row label="PC / 모바일" value={`${won(latest.pc_qc)} / ${won(latest.mobile_qc)}`} />
          <Row label="광고 깊이" value={String(latest.pl_avg_depth)} sub="광고주 수" />
          <Row label="경쟁도" value={latest.comp_idx} />
          <Row
            label="월 평균 클릭"
            value={`${won(Math.round((latest.pc_clk ?? 0) + (latest.mobile_clk ?? 0)))}회`}
            sub="광고 클릭"
          />
          <Row
            label="클릭률"
            value={`PC ${(latest.pc_ctr ?? 0).toFixed(2)}% · 모바일 ${(latest.mobile_ctr ?? 0).toFixed(2)}%`}
          />
          {/* 입찰가 원시값은 표시하지 않는다(대표님 2026-08-26) — 키워드 메리트 판정의
              내부 입력으로만 쓴다. 판정 결과는 아래 "키워드 메리트 판정" 패널이 말한다. */}
          {history.length > 1 && (
            <div className="mt-3 border-t border-neutral-100 pt-3 dark:border-neutral-800">
              <div className="mb-1.5 flex items-baseline justify-between text-xs text-neutral-500">
                <span>검색량 추이</span>
                <span className="tabular-nums text-neutral-400">
                  최근 {won(history.at(-1)!.total_qc)}회
                </span>
              </div>
              {/* 꺾은선(대표님 2026-08-26 — 막대 대신) · sparklinePoints 공용 계산 사용 */}
              {(() => {
                const points = sparklinePoints(history.map((h) => h.total_qc), 240, 48);
                if (!points) return null;
                const last = points.split(" ").at(-1)!.split(",");
                return (
                  <svg
                    viewBox="0 0 240 48"
                    className="h-12 w-full overflow-visible"
                    preserveAspectRatio="none"
                    role="img"
                    aria-label="검색량 추이 꺾은선"
                  >
                    <polyline
                      points={points}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      vectorEffect="non-scaling-stroke"
                      className="text-neutral-700 dark:text-neutral-300"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    <circle
                      cx={last[0]}
                      cy={last[1]}
                      r="2.5"
                      className="fill-blue-500"
                    />
                  </svg>
                );
              })()}
              <div className="mt-1 flex justify-between text-[10px] text-neutral-400">
                <span>{history[0].snapshot_date}</span>
                <span>{history.at(-1)!.snapshot_date}</span>
              </div>
            </div>
          )}
        </Panel>

        {/* ── 공급·가격 ─────────────────────── */}
        <Panel title="공급과 가격" note="도매꾹 · 시장가 공급자 체인">
          <SupplySummary
            keyword={keyword}
            db={
              supply
                ? {
                    supply_count: supply.supply_count,
                    min_cost: supply.min_cost,
                    market: supply.market,
                  }
                : null
            }
          />

          {marketQuote ? (
            <div className="mt-3 border-t border-neutral-100 pt-3 dark:border-neutral-800">
              <div className="mb-2 text-xs text-neutral-500">
                시장 가격대 · 표본 {marketQuote.sample_n}건 ({marketQuote.snapshot_date})
              </div>
              {/* 가격 분포를 막대로 — 중앙값 하나보다 폭이 판단에 쓰인다 */}
              <div className="relative h-2 rounded-full bg-neutral-100 dark:bg-neutral-800">
                <div
                  className="absolute h-2 rounded-full bg-neutral-300 dark:bg-neutral-600"
                  style={{
                    left: `${((marketQuote.p25 - marketQuote.low) / Math.max(1, marketQuote.high - marketQuote.low)) * 100}%`,
                    width: `${((marketQuote.p75 - marketQuote.p25) / Math.max(1, marketQuote.high - marketQuote.low)) * 100}%`,
                  }}
                />
                <div
                  className="absolute top-[-2px] h-3 w-0.5 rounded bg-neutral-900 dark:bg-white"
                  style={{
                    left: `${((marketQuote.median - marketQuote.low) / Math.max(1, marketQuote.high - marketQuote.low)) * 100}%`,
                  }}
                />
              </div>
              <div className="mt-1.5 flex justify-between text-[11px] text-neutral-500">
                <span>{won(marketQuote.low)}</span>
                <span className="font-medium text-neutral-900 dark:text-white">
                  중앙 {won(marketQuote.median)}
                </span>
                <span>{won(marketQuote.high)}</span>
              </div>
              <div className="mt-1 text-[11px] text-neutral-400">
                가운데 절반 {won(marketQuote.p25)} ~ {won(marketQuote.p75)}원
              </div>

              {/* 출처별 대표 시장가 — 한 출처만 믿지 않는다 */}
              <table className="mt-2.5 w-full text-[11px]">
                <thead className="text-left text-neutral-400">
                  <tr>
                    <th className="pb-1 font-medium">출처</th>
                    <th className="pb-1 text-right font-medium">중앙</th>
                    <th className="pb-1 text-right font-medium">p25</th>
                    <th className="pb-1 text-right font-medium">p75</th>
                    <th className="pb-1 text-right font-medium">표본</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {marketLatest.map((x) => (
                    <tr key={x.source}>
                      <td className="py-0.5">{marketSourceLabel(x.source)}</td>
                      <td className="py-0.5 text-right font-medium">{won(x.median)}</td>
                      <td className="py-0.5 text-right text-neutral-500">{won(x.p25)}</td>
                      <td className="py-0.5 text-right text-neutral-500">{won(x.p75)}</td>
                      <td
                        className={`py-0.5 text-right ${
                          x.sample_n < 5 ? "text-amber-600 dark:text-amber-400" : "text-neutral-500"
                        }`}
                        title={x.sample_n < 5 ? "표본이 적어 대표성이 약합니다" : undefined}
                      >
                        {won(x.sample_n)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-3 border-t border-neutral-100 pt-3 text-sm text-neutral-500 dark:border-neutral-800">
              저장된 시장가가 없습니다 — 이 화면에 들어오면 오늘 치를 한 번 자동으로 조회해
              저장합니다. 진행·실패 사유는 페이지 맨 위 줄에 나옵니다.
            </p>
          )}

          {supplyHistory.length > 1 && (
            <div className="mt-3 border-t border-neutral-100 pt-3 text-xs dark:border-neutral-800">
              <div className="mb-1 text-neutral-500">공급 추이</div>
              {supplyHistory.slice(-5).map((s) => (
                <div key={s.snapshot_date} className="flex justify-between tabular-nums">
                  <span className="text-neutral-400">{s.snapshot_date}</span>
                  <span>
                    공급 {won(s.supply_count)}건 · 중앙 매입 {won(s.median_cost ?? 0)}원
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {/* ── 상품단위 대조 ───────────────────── */}
      <Panel
        title="상품단위 비교"
        note={
          pmRes.ok && pmRes.data.matchedDate
            ? `도매꾹 상품 ↔ 가격비교 상품을 1:1로 짝지은 결과 · ${pmRes.data.matchedDate} 회차`
            : "키워드가 아니라 상품끼리 대조한다 — 5배 게이트를 대체하는 근거"
        }
      >
        <div className="space-y-3">
          {/* 배치 LIMIT(상위 40)과 무관하게 이 키워드만 즉시 대조한다(설계 A3) */}
          <MatchRunButton keyword={keyword} />
          <ProductMatchTable res={pmRes} watchStatus={watch?.status} />
        </div>
      </Panel>

      {/* ── 매입처 ─────────────────────────── */}
      <Panel
        title="매입처 후보"
        note="도매꾹 실시간 조회 · 위탁(도매매)과 사입(도매꾹) 마진을 함께 계산합니다"
      >
        <SupplyDetailPanel keyword={keyword} />
      </Panel>

      {/* ── 연관 키워드 ─────────────────────── */}
      {siblings.length > 0 && (
        <Panel
          title="같은 계열 키워드"
          note={`${latest.seed} 시드에서 함께 나온 키워드입니다. 눌러서 바로 비교할 수 있습니다.`}
        >
          <div className="flex flex-wrap gap-1.5">
            {siblings.map((s) => (
              <Link
                key={s.keyword}
                href={`/sourcing/${encodeURIComponent(s.keyword)}`}
                className="rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs transition hover:border-neutral-400 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:border-neutral-500 dark:hover:bg-neutral-800"
              >
                <span className="font-medium">{s.keyword}</span>
                <span className="ml-1.5 tabular-nums text-neutral-400">
                  {won(s.total_qc)}
                </span>
              </Link>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}

const VERDICT_LABEL: Record<string, string> = {
  matched: "동일 상품",
  ambiguous: "판정 보류",
  no_match: "다른 상품",
};

const VERDICT_TONE: Record<string, string> = {
  matched: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
  ambiguous: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400",
  no_match: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
};

/**
 * 도매꾹 상품 ↔ 시장 상품 1:1 대조표.
 *
 * 🔴 matched 만 보여주지 않는다. ambiguous·no_match 도 **사유와 함께** 남긴다 —
 *    무엇이 왜 탈락했는지가 다음 수집의 입력이다(CLAUDE.md §3.4).
 */
function ProductMatchTable({
  res,
  watchStatus,
}: {
  res: DbResult<{ rows: ProductMatch[]; matchedDate: string | null }>;
  watchStatus?: string;
}) {
  if (!res.ok) {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800/50 dark:bg-amber-950/30">
        <p className="text-sm text-amber-900 dark:text-amber-300">{res.reason}</p>
      </div>
    );
  }

  if (res.data.rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-neutral-300 p-6 text-center dark:border-neutral-700">
        <p className="text-sm text-neutral-500">
          상품단위 매칭 대기 — 다음 수집 실행 대상
        </p>
        <p className="mt-1 text-xs text-neutral-400">
          소싱 화면의 &ldquo;최신 수집&rdquo; 버튼으로 지금 돌릴 수 있습니다 · 우선순위:
          confirmed → 수요순
          {watchStatus === "confirmed"
            ? " · 이 키워드는 confirmed 라 우선 대상입니다"
            : watchStatus
              ? ` · 이 키워드는 현재 ${watchStatus} 입니다`
              : ""}
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[860px] text-xs">
        <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
          <tr>
            <th className="pb-2 pr-3 font-medium">도매 상품</th>
            <th className="pb-2 pr-3 text-right font-medium">매입가</th>
            <th className="pb-2 pr-3 text-right font-medium">배송</th>
            <th className="pb-2 pr-3 font-medium">시장 상품</th>
            <th className="pb-2 pr-3 text-right font-medium">시장가</th>
            <th className="pb-2 pr-3 text-center font-medium">판정</th>
            <th className="pb-2 pr-3 text-right font-medium">손익분기</th>
            <th className="pb-2 text-right font-medium">마진</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
          {res.data.rows.map((r) => (
            <tr key={r.id} className={r.verdict === "matched" ? "" : "opacity-70"}>
              <td className="max-w-56 py-2 pr-3">
                <div className="truncate font-medium" title={r.dome_name ?? undefined}>
                  {r.dome_name ?? "—"}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {r.dome_market ?? "도매꾹"}
                  {r.dome_no ? ` · ${r.dome_no}` : ""}
                </div>
              </td>
              <td className="py-2 pr-3 text-right tabular-nums">
                {r.dome_price != null ? `${won(r.dome_price)}원` : "—"}
              </td>
              <td className="py-2 pr-3 text-right tabular-nums text-neutral-500">
                {r.deli_fee != null ? `${won(r.deli_fee)}원` : "—"}
                <div className="text-[11px] text-neutral-400">
                  {r.deli_who === "P"
                    ? "셀러 부담"
                    : r.deli_who === "C"
                      ? "구매자 부담"
                      : (r.deli_who ?? "부담주체 미상")}
                </div>
              </td>
              <td className="max-w-56 py-2 pr-3">
                <div className="truncate" title={r.market_name ?? undefined}>
                  {r.market_name ?? "—"}
                </div>
                <div className="text-[11px] text-neutral-400">{r.market_source ?? "—"}</div>
              </td>
              <td className="py-2 pr-3 text-right tabular-nums">
                {r.market_price != null ? `${won(r.market_price)}원` : "—"}
              </td>
              <td className="py-2 pr-3 text-center">
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    VERDICT_TONE[r.verdict] ?? VERDICT_TONE.no_match
                  }`}
                >
                  {VERDICT_LABEL[r.verdict] ?? r.verdict}
                </span>
                <div className="mt-0.5 text-[11px] text-neutral-500">
                  {r.similarity != null && `유사도 ${(r.similarity * 100).toFixed(0)}%`}
                </div>
                {/* 🔴 판정 사유는 접지 않는다 — 왜 탈락했는지가 다음 수집의 입력이다 */}
                {r.verdict_note && (
                  <div className="mt-0.5 max-w-40 text-[11px] leading-snug text-neutral-400">
                    {r.verdict_note}
                  </div>
                )}
              </td>
              <td className="py-2 pr-3 text-right tabular-nums text-neutral-500">
                {r.breakeven != null ? `${won(r.breakeven)}원` : "—"}
              </td>
              <td className="py-2 text-right tabular-nums">
                {r.margin == null ? (
                  <span className="text-neutral-400">—</span>
                ) : (
                  <span
                    className={
                      r.margin > 0
                        ? "font-semibold text-emerald-600 dark:text-emerald-400"
                        : "font-semibold text-rose-600 dark:text-rose-400"
                    }
                  >
                    {r.margin > 0 ? "+" : ""}
                    {won(Math.round(r.margin))}원
                    {r.margin_rate != null && (
                      <span className="ml-1 font-normal text-neutral-500">
                        ({(r.margin_rate * 100).toFixed(0)}%)
                      </span>
                    )}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
