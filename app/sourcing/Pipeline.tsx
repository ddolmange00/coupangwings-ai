import { confirmedSupply, gateSummary, collectRuns, bestMatches, latestCompetition, activeSeedTree } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";
import { calcMargin, calcAdvanced, DEFAULT_CATEGORY_FEE, PAYMENT_FEE_RATE, VAT_RATE } from "@/lib/margin";
import { aovGrade, ordersNeeded, priceComparable, manwon } from "@/lib/goal";
import { readSettings } from "@/lib/settings";
import Link from "next/link";
import WatchToggle from "./WatchToggle";

const won = (n: number) => n.toLocaleString("ko-KR");
const FEE_PCT = ((DEFAULT_CATEGORY_FEE + PAYMENT_FEE_RATE) * (1 + VAT_RATE) * 100).toFixed(1);

/**
 * 수집 단계 라벨. 🔴 매핑에 없는 tier 를 '공급'으로 떨어뜨리면 **분류·매칭 실행이
 * 공급으로 둔갑**해 수집 이력이 거짓이 된다(적대 검수 B-14). 모르는 값은 원문 그대로 둔다.
 */
const TIER_LABEL: Record<string, string> = {
  keywords: "수요",
  watchlist: "후보 선별",
  supply: "공급",
  market: "시장가",
  category: "분류",
  match: "상품매칭",
  signals: "변화 신호",
};

/** 숫자를 읽기 쉬운 크기로 — 42만처럼 */
function compact(n: number) {
  if (n >= 10_000) return `${Math.round(n / 1000) / 10}만`;
  return won(n);
}

/**
 * 파이프라인 산출물.
 *
 * 설계 원칙 — **판정을 먼저, 숫자는 근거로 뒤에.**
 * 8열짜리 숫자표를 읽게 하지 않는다. 부업 셀러가 알아야 할 것은
 * "이 키워드는 최소 얼마에 팔아야 하는가" 하나이고, 나머지는 그 판단의 근거다.
 */
export default function Pipeline() {
  // 🔴 공급 조회 실패를 빈 배열로 삼키면 화면이 "공급 데이터 없음"이라는 **거짓 사유**를
  //    띄운다(예: market_price 만 없어도 그렇게 보였다 — 적대 검수 B-2). 사유를 그대로 올린다.
  // 목표는 대표님이 정한 값이다 — 화면 문구·산수 전부 여기서 파생한다
  const target = readSettings().monthlyTarget;
  const supplyRes = cachedSync("sourcing:confirmedSupply:40", () => confirmedSupply(40)).data;
  const rows = supplyRes.ok ? supplyRes.data : [];
  const supplyReason = supplyRes.ok ? null : supplyRes.reason;
  const gateRes = cachedSync("sourcing:gateSummary", () => gateSummary()).data;
  const gate = gateRes.ok ? gateRes.data : null;
  const runs = collectRuns(4);
  // 상품단위 매칭이 있으면 그 값이 이긴다(SOURCING §2.7.2). 못 읽으면 사유를 화면에 남긴다.
  const bmRes = cachedSync("sourcing:bestMatches", () => bestMatches()).data;
  const bm = bmRes.ok ? bmRes.data : {};
  const bmReason = bmRes.ok ? null : bmRes.reason;
  // 경쟁 강도 근거(설계 C7) — "왜 이 상품인가" 한 줄의 재료. 없으면 그 줄은 말하지 않는다.
  const compRes = cachedSync("sourcing:latestCompetition", () => latestCompetition()).data;
  const comp = compRes.ok ? compRes.data : {};
  // 등록 카테고리(집중 수집과 같은 범위) — 추천 후보는 이 안에서만 찾는다(대표님 2026-08-26).
  const seedTreeRes = cachedSync("sourcing:activeSeedTree", () => activeSeedTree()).data;
  const activeSeeds = new Set((seedTreeRes.ok ? seedTreeRes.data : []).map((t) => t.seed));

  if (!gate) {
    // 🔴 "저장소를 열지 못했습니다"라고 뭉뚱그리지 않는다 — 실제 사유를 그대로 보여준다
    return (
      <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30">
        <p className="text-sm font-semibold text-amber-900 dark:text-amber-300">
          선별 현황을 읽지 못했습니다
        </p>
        <p className="mt-1 break-words font-mono text-xs text-amber-800 dark:text-amber-400">
          {gateRes.ok ? "" : gateRes.reason}
        </p>
      </section>
    );
  }

  const confirmed = gate.counts.confirmed ?? 0;
  const candidate = gate.counts.candidate ?? 0;
  const rejected = gate.counts.rejected ?? 0;
  const running = runs.find((r) => !r.finished_at);

  // 등록 카테고리 밖(다른 시드에서 온) 후보는 제외 — 직접 추가(시드 없음)는 항상 남긴다.
  const inFocus = (seed: string | null) =>
    activeSeeds.size === 0 || seed == null || activeSeeds.has(seed);
  const outOfFocusCount = rows.filter((r) => !inFocus(r.seed)).length;

  const cards = rows.filter((r) => inFocus(r.seed)).map((r) => {
    // 상품단위 매칭이 붙었으면 **그 짝의 가격·배송비**를 쓴다 — 키워드 대표값보다 정확하고,
    // 상세 페이지와 규칙이 같아야 두 화면의 마진이 어긋나지 않는다(적대 검수 B-9).
    const match = bm[r.keyword];
    const cost = match ? match.dome_price : r.median_cost || r.min_cost;
    const shipFee = match ? (match.deli_fee ?? 0) : (r.ship_fee ?? 0);
    // 부담주체는 'P'|'C' 만 신뢰한다 — 모르는 값이면 공급 테이블 값으로 떨어뜨린다
    const shipWho =
      match && (match.deli_who === "P" || match.deli_who === "C")
        ? match.deli_who
        : (r.ship_bearer ?? "C");
    const shipBorne = shipWho === "P" ? shipFee : 0;
    const be = calcMargin({
      sellPrice: 0,
      costPrice: cost,
      shippingFee: shipFee,
      shippingBearer: shipWho,
    }).breakEvenPrice;
    // 🔴 마진은 **같은 상품으로 판정된 짝(product_match)** 에서만 계산한다(대표님 2026-08-26
    //    "계산기 A 매입가를 계산기 B 판매가로 마진 내지 마라"). 키워드 검색결과 평균가는
    //    다른 상품이 섞인 값이라 마진의 근거가 아니다 — 아래에서 '참고'로만 보여준다.
    const sell = match?.market_price ?? 0;
    const cmp = priceComparable(cost, sell, { productMatched: Boolean(match?.market_price) });
    const mk =
      sell && cmp.ok
        ? calcMargin({
            sellPrice: sell,
            costPrice: cost,
            shippingFee: shipFee,
            shippingBearer: shipWho,
          })
        : null;
    // 광고비 반영(설계 C4) — 카드에서도 "광고 태울 여력"이 함께 보인다. 산식은 margin.ts SSOT.
    const adv =
      sell && cmp.ok
        ? calcAdvanced({
            sellPrice: sell,
            costPrice: cost,
            shippingFee: shipFee,
            shippingBearer: shipWho,
          })
        : null;
    const compInfo = comp[r.keyword];
    // 점수가 높을수록 출처·리뷰가 붙어 치열한 시장이다. 컷: 70 치열 / 40 여유.
    const competitionLabel = !compInfo
      ? null
      : compInfo.value >= 70
        ? "경쟁 치열"
        : compInfo.value >= 40
          ? "경쟁 보통"
          : "경쟁 여유";
    // 배지와 툴팁이 서로 다른 가격을 근거로 삼으면 안 된다(적대 검수 B-19) — 기준을 하나로.
    const aovBase = mk ? sell : be;
    return {
      r,
      cost,
      shipBorne,
      be,
      mk,
      cmp,
      match,
      sell,
      aovBase,
      aov: aovGrade(aovBase, target),
      adv,
      compInfo,
      competitionLabel,
    };
  });

  // 목표 매출이 개당 이익 × 판매량이므로 **개당 순이익이 큰 쪽이 유리하다**(CLAUDE.md §1).
  // 🔴 추천 = 흑자 매칭뿐이다. 흑자가 없다고 적자·미매칭을 "그나마 상위"로 채워 올리면
  //    적자가 추천으로 둔갑한다(실사고 2026-08-26: 전부 적자인 3장이 추천 그리드에 뜸).
  //    없으면 없다고 말하고, 나머지는 전부 아래 "추가 확인" 으로 보낸다.
  cards.sort((a, b) => (b.mk?.margin ?? -Infinity) - (a.mk?.margin ?? -Infinity));
  const actionableCards = cards.filter((card) => card.mk && card.mk.margin > 0);
  const actionableKeywords = new Set(actionableCards.map((card) => card.r.keyword));
  const reviewCards = cards.filter((card) => !actionableKeywords.has(card.r.keyword));
  const matchedCount = cards.filter((card) => card.match).length;

  // 하단 문구를 실제 수집 상태에서 파생시키기 위한 실측값
  const withMarket = cards.filter((c) => c.sell > 0).length;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">지금 볼 후보</h2>
          <p className="mt-1 text-sm text-neutral-500">
            등록한 카테고리 안에서, <b>같은 상품으로 확인된 매입·판매 짝</b>의 개당 순이익 순입니다.
            {outOfFocusCount > 0 && (
              <span className="ml-1 text-neutral-400">카테고리 밖 {won(outOfFocusCount)}건 제외</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {running && (
            <span
              className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
              title="아래 목록은 직전 수집 기준입니다 — 이번 수집·분류가 끝나면 자동으로 갱신됩니다"
            >
              수집 중 {won(running.seeds_ok)}/{won(running.seeds_total)} · 목록은 직전 수집 기준
            </span>
          )}
          <div className="flex overflow-hidden rounded-lg border border-neutral-200 bg-white text-xs dark:border-neutral-800 dark:bg-neutral-900">
            <span className="px-3 py-2 text-emerald-600 dark:text-emerald-400">
              소싱 가능 <b className="tabular-nums">{won(confirmed)}</b>
            </span>
            <span className="border-l border-neutral-100 px-3 py-2 text-neutral-500 dark:border-neutral-800">
              확인 대기 <b className="tabular-nums">{won(candidate)}</b>
            </span>
            <span className="border-l border-neutral-100 px-3 py-2 text-neutral-400 dark:border-neutral-800">
              제외 <b className="tabular-nums">{won(rejected)}</b>
            </span>
          </div>
        </div>
      </div>

      {supplyReason ? (
        /* 🔴 조회가 실패한 것과 데이터가 없는 것은 다르다 — 실패는 실패로 말한다 */
        <div className="rounded-2xl border border-red-300 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-950/30">
          <p className="text-sm font-semibold text-red-800 dark:text-red-400">
            공급 조회 실패
          </p>
          <p className="mt-1 break-words font-mono text-xs text-red-700 dark:text-red-400">
            {supplyReason}
          </p>
        </div>
      ) : cards.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
          공급 데이터가 아직 없습니다 — 위 <strong>최신 수집</strong> 버튼을 누르면 앱이
          자동으로 모읍니다.
        </div>
      ) : actionableCards.length === 0 ? (
        /* 흑자 상품쌍이 아직 없다 — 적자를 추천으로 둔갑시키지 않고 상태를 그대로 말한다 */
        <div className="rounded-2xl border border-dashed border-neutral-300 p-8 text-center dark:border-neutral-700">
          <p className="text-sm font-medium">아직 이익이 확인된 상품이 없습니다</p>
          <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-neutral-500">
            상품단위 대조가 붙은 키워드 {won(matchedCount)}개는 전부 적자였고, 나머지{" "}
            {won(cards.length - matchedCount)}개는 아직 매칭 전입니다. 수집이 돌 때마다
            검색량 상위 후보부터 자동으로 대조가 쌓입니다
            {running ? " — 지금 수집이 진행 중입니다." : " — [최신 수집]을 실행해 두십시오."}
            {" "}적자·미매칭 후보는 아래 <b>추가 확인</b>에서 볼 수 있습니다.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {actionableCards.map(({ r, cost, shipBorne, be, mk, cmp, match, sell, aovBase, aov, adv, compInfo, competitionLabel }) => (
            <div
              key={r.keyword}
              className="overflow-hidden rounded-2xl border border-neutral-200 bg-white transition hover:border-neutral-400 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-neutral-600"
            >
              <Link
                href={`/sourcing/${encodeURIComponent(r.keyword)}`}
                className="block p-4"
              >
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="truncate text-sm font-semibold">{r.keyword}</span>
                  {/* 상품이 속한 가장 가까운 소주제(시드) — 카테고리 탐색으로 이어진다 */}
                  {r.seed && r.seed !== r.keyword && (
                    <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-px text-[10px] text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                      {r.seed}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-neutral-400">
                  월 {compact(r.base_qc)}회 검색
                </span>
              </div>

              {/* 근거 요약 한 줄(설계 C7/E2) — 숫자 나열보다 판단 이유가 먼저 읽힌다 */}
              <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-500">
                <span>공급 {won(r.supply_count)}건</span>
                {mk && (
                  <>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    <span className={adv && adv.withAd <= 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}>
                      광고 포함 마진{" "}
                      {adv
                        ? `${adv.withAd > 0 ? "+" : ""}${won(adv.withAd)}원`
                        : `${mk.margin > 0 ? "+" : ""}${won(mk.margin)}원`}
                      {adv && adv.minRoas != null ? ` · 최소 ROAS ${Math.round(adv.minRoas * 100).toLocaleString()}%` : ""}
                    </span>
                  </>
                )}
                {competitionLabel && (
                  <>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    <span title={compInfo.note}>{competitionLabel}</span>
                  </>
                )}
                {r.watch_status === "starred" && (
                  <span className="rounded-full bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    ★ 확정
                  </span>
                )}
              </p>

              {/* 시장가를 알면 그것이 주인공 — 손익분기가는 아래 근거로 내린다 */}
              <div className="mt-3 flex items-baseline gap-1.5">
                {mk ? (
                  <>
                    <span
                      className={`text-2xl font-semibold tabular-nums ${
                        mk.margin > 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {mk.margin > 0 ? "+" : ""}
                      {won(mk.margin)}
                    </span>
                    <span className="text-sm text-neutral-500">
                      원/개 <strong className="font-medium">마진</strong> (
                      {(mk.marginRate * 100).toFixed(0)}%)
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-2xl font-semibold tabular-nums">{won(be)}</span>
                    <span className="text-sm text-neutral-500">
                      원 이상 <strong className="font-medium">팔아야 본전</strong>
                    </span>
                  </>
                )}
                {/* 🔴 적자면 "여유" 같은 노동량 배지를 달지 않는다 — 팔수록 손해라
                       건수 계산 자체가 무의미하다(대표님 지적 2026-08-03). */}
                {mk && mk.margin <= 0 ? (
                  <span
                    className="ml-auto rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/40 dark:text-rose-400"
                    title={`시장가 ${won(sell)}원에 팔면 개당 ${won(mk.margin)}원 손실 — 목표 건수 계산에서 제외`}
                  >
                    적자 · 팔수록 손해
                  </span>
                ) : (
                  <span
                    className={`ml-auto rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      aov.tone === "good"
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400"
                        : aov.tone === "warn"
                          ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400"
                          : "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400"
                    }`}
                    title={`${
                      mk ? "시장가" : "손익분기가"
                    } ${won(aovBase)}원 기준 · ${manwon(target)}원 달성에 월 ${Math.ceil(
                      ordersNeeded(aovBase, target).monthly,
                    ).toLocaleString()}건${mk ? "" : " — 마진이 아니라 매출 기준 건수"}`}
                  >
                    {aov.label} · {aov.note}
                  </span>
                )}
              </div>

              {/* 원가 구성을 한 줄 막대로 — 표 대신 */}
              <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
                <div
                  className="bg-neutral-800 dark:bg-neutral-300"
                  style={{ width: `${(cost / be) * 100}%` }}
                  title={`매입 ${won(cost)}원`}
                />
                <div
                  className="bg-amber-400"
                  style={{ width: `${(shipBorne / be) * 100}%` }}
                  title={`배송 ${won(shipBorne)}원`}
                />
                <div className="flex-1 bg-rose-300 dark:bg-rose-500/60" title="수수료" />
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-neutral-500">
                <span>
                  <span className="mr-1 inline-block h-2 w-2 rounded-full bg-neutral-800 align-middle dark:bg-neutral-300" />
                  매입 {won(cost)}
                </span>
                {shipBorne > 0 ? (
                  <span>
                    <span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400 align-middle" />
                    배송 {won(shipBorne)}
                  </span>
                ) : (
                  <span className="text-emerald-600 dark:text-emerald-400">배송 구매자 부담</span>
                )}
                <span>
                  <span className="mr-1 inline-block h-2 w-2 rounded-full bg-rose-300 align-middle dark:bg-rose-500/60" />
                  수수료 {won(be - cost - shipBorne)}
                </span>
              </div>

              <div className="mt-3 space-y-1 border-t border-neutral-100 pt-2.5 text-xs dark:border-neutral-800">
                {mk ? (
                  <>
                    <div className="flex justify-between">
                      <span className="text-neutral-500">
                        시장가 {won(sell)}원
                        <span className="ml-1 text-neutral-400">
                          {match ? "상품단위 대조" : `표본 ${r.market_n}`}
                        </span>
                      </span>
                      <span className="text-neutral-500">손익분기 {won(be)}원</span>
                    </div>
                    {match && (
                      <div className="truncate text-[11px] text-emerald-600 dark:text-emerald-400">
                        ✓ {match.market_name ?? "매칭 상품"}
                        {match.similarity != null &&
                          ` · 유사도 ${(match.similarity * 100).toFixed(0)}%`}
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-neutral-500">공급 {won(r.supply_count)}건</span>
                      {/* 목표 기여 — "팔린다"를 가정하지 않는다. 만약 팔린다면의 산수다.
                          적자 상품은 목표 산정에서 제외한다(팔수록 목표에서 멀어진다). */}
                      {mk.margin > 0 ? (
                        <span className="font-medium">
                          {manwon(target)}원까지 월 {Math.ceil(target / sell).toLocaleString()}개
                        </span>
                      ) : (
                        <span className="font-medium text-rose-600 dark:text-rose-400">
                          목표 산정 제외 — 개당 {won(mk.margin)}원
                        </span>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <span className="text-neutral-500">공급 {won(r.supply_count)}건</span>
                      <span className="text-amber-600 dark:text-amber-400">상품 매칭 필요</span>
                    </div>
                    {/* 🔴 키워드 평균가는 참고일 뿐 — 다른 상품이 섞여 마진 근거로 쓰지 않는다 */}
                    {r.market_median != null && r.market_median > 0 && (
                      <p className="text-[11px] text-neutral-400">
                        시장가 평균 {won(r.market_median)}원 (표본 {r.market_n ?? "?"} · 참고용 —
                        같은 상품 보장 없음). 심사에서 [상품 대조]를 실행하면 정확한 마진이 잡힙니다.
                      </p>
                    )}
                    {sell > 0 && !cmp.ok && (
                      <p className="rounded bg-amber-50 px-2 py-1 text-[11px] leading-snug text-amber-800 dark:bg-amber-950/40 dark:text-amber-400">
                        {cmp.reason}
                        <br />
                        도매 {won(cost)}원 vs 시장 {won(sell)}원
                      </p>
                    )}
                  </>
                )}
              </div>
              </Link>
              {/* 사용자 판단 푸터 — 별표/숨김이 다음 수집 타깃에 누적된다(설계 B2).
                  Link 안에 버튼을 넣지 않는다 — 인터랙티브 요소 중첩은 금지. */}
              <div className="flex items-center justify-between gap-2 border-t border-neutral-100 px-4 py-2 dark:border-neutral-800">
                <WatchToggle keyword={r.keyword} status={r.watch_status} size="sm" />
                <Link
                  href={`/sourcing/${encodeURIComponent(r.keyword)}`}
                  className="text-[11px] text-neutral-400 underline-offset-2 hover:text-neutral-700 hover:underline dark:hover:text-neutral-300"
                >
                  심사 →
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}

      {!supplyReason && reviewCards.length > 0 && (
        <details className="group overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium">
            <span>
              추가 확인이 필요한 후보
              <span className="ml-2 font-normal text-neutral-400">{reviewCards.length}개 · 적자 또는 상품 매칭 미완료</span>
            </span>
            <span className="text-neutral-400 transition group-open:rotate-180">⌄</span>
          </summary>
          <div className="divide-y divide-neutral-100 border-t border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
            {reviewCards.map(({ r, cost, be, mk, cmp, sell }) => (
              <Link
                key={r.keyword}
                href={`/sourcing/${encodeURIComponent(r.keyword)}`}
                className="grid gap-2 px-4 py-3 text-sm transition hover:bg-neutral-50 sm:grid-cols-[minmax(0,1fr)_8rem_1fr] sm:items-center dark:hover:bg-neutral-800/40"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.keyword}</p>
                  <p className="text-[11px] text-neutral-400">월 {compact(r.base_qc)}회 · 공급 {won(r.supply_count)}건</p>
                </div>
                <p className={`font-semibold tabular-nums ${mk && mk.margin < 0 ? "text-rose-600 dark:text-rose-400" : "text-neutral-600 dark:text-neutral-300"}`}>
                  {mk ? `${mk.margin > 0 ? "+" : ""}${won(mk.margin)}원/개` : `본전 ${won(be)}원`}
                </p>
                <p className="text-xs text-neutral-500 sm:text-right">
                  {mk
                    ? "현재 시장가 기준 적자"
                    : sell > 0 && !cmp.ok
                      ? cmp.reason
                      : `시장가 미수집 · 매입 ${won(cost)}원`}
                </p>
              </Link>
            ))}
          </div>
        </details>
      )}

      {/* ── 판정 기준·수집 상태 — 부가 정보는 전부 여기 한 곳에 접는다(화면 정리 2026-08-17) ── */}
      <details className="group overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium">
          <span>
            판정 기준 · 수집 상태
            <span className="ml-2 font-normal text-neutral-400">
              수수료 {FEE_PCT}% · 공급 {gate.supplyDays}일 누적
            </span>
          </span>
          <span className="text-neutral-400 transition group-open:rotate-180">⌄</span>
        </summary>
        <div className="space-y-4 border-t border-neutral-100 p-4 text-xs text-neutral-500 dark:border-neutral-800">
          <p>
            마진 = 시장가 − 매입가 − 배송비 − 수수료 {FEE_PCT}%(보수적 상한). 개당 순이익이 큰
            순서로 정렬합니다.
          </p>

          {/* 🔴 위에서 시장가로 마진을 계산해놓고 "시장가를 못 가져온다"고 말하면 모순이다
                 (적대 검수 B-7). 실제 수집 상태에서 파생시킨다 — 하드코딩 금지. */}
          <p className="leading-relaxed">
            {withMarket > 0 ? (
              <>
                <strong className="text-neutral-600 dark:text-neutral-400">시장가 출처</strong> —{" "}
                {withMarket}/{cards.length}건은 저장된 시장 가격 분포입니다. 키워드 상세를 열었을
                때 그날 스냅샷이 없으면 Bright Data → SerpApi → 다나와 순서로 한 번 조회해
                저장합니다(이미 오늘 것이 있으면 다시 부르지 않습니다). 쿠팡 셀러 API에는 타사
                가격이 없어 별도 시장가 공급자 체인을 씁니다.
              </>
            ) : (
              <>
                <strong className="text-neutral-600 dark:text-neutral-400">시장가 미수집</strong> —
                아직 시장가가 모이지 않아 손익분기가로만 판정했습니다 — 키워드를 열면 그 키워드
                하나를 그 자리에서 조회해 저장하고, 위 <strong>최신 수집</strong>으로 후보 전체를
                한꺼번에 채울 수도 있습니다. 손익분기가는 매입가만으로 정확합니다.
              </>
            )}
          </p>

          {/* 🔴 상품단위 매칭이 없으면 왜 없는지 말한다 — 조용히 키워드 대표값만 쓰지 않는다 */}
          {bmReason && (
            <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
              상품단위 대조 미적용 — {bmReason} · 그때까지는 키워드 대표값 + 5배 게이트로
              판정합니다(SOURCING §2.7.2).
            </p>
          )}

          {gate.rejected.length > 0 && (
            <div>
              <p className="font-medium text-neutral-600 dark:text-neutral-400">선별 제외 사유</p>
              <ul className="mt-1.5 space-y-1">
                {gate.rejected.map((x) => (
                  <li key={x.keyword} className="flex items-baseline gap-2">
                    <span className="w-24 shrink-0 font-medium">{x.keyword}</span>
                    <span className="w-16 shrink-0 text-right tabular-nums">
                      {compact(x.base_qc)}회
                    </span>
                    <span className="text-neutral-400">{x.gate_note}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <p className="font-medium text-neutral-600 dark:text-neutral-400">
              수집 이력 <span className="font-normal text-neutral-400">실패를 숨기지 않습니다</span>
            </p>
            <table className="mt-1.5 w-full">
              <thead className="text-left text-neutral-500">
                <tr className="border-b border-neutral-100 dark:border-neutral-800">
                  <th className="pb-1.5 font-medium">단계</th>
                  <th className="pb-1.5 font-medium">날짜</th>
                  <th className="pb-1.5 text-right font-medium">성공/전체</th>
                  <th className="pb-1.5 text-right font-medium">실패</th>
                  <th className="pb-1.5 text-right font-medium">적재</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-50 dark:divide-neutral-800/60">
                {runs.map((x) => (
                  <tr key={x.run_id}>
                    <td className="py-1.5">
                      {x.finished_at ? "완료" : "진행 중"} {TIER_LABEL[x.tier] ?? x.tier}
                    </td>
                    <td className="py-1.5 text-neutral-500">{x.snapshot_date}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {won(x.seeds_ok)}/{won(x.seeds_total)}
                    </td>
                    <td
                      className={`py-1.5 text-right tabular-nums ${
                        x.seeds_failed > 0 ? "text-rose-600 dark:text-rose-400" : "text-neutral-400"
                      }`}
                    >
                      {x.seeds_failed}
                    </td>
                    <td className="py-1.5 text-right tabular-nums text-neutral-500">
                      {won(x.rows_written)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </section>
  );
}
