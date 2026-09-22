import { confirmedSupply, gateSummary, collectRuns, latestMatchedProducts, latestCompetition, activeSeedTree } from "@/lib/db";
import { cachedSync } from "@/lib/coupangCache";
import { calcMargin, calcAdvanced, DEFAULT_CATEGORY_FEE, PAYMENT_FEE_RATE, VAT_RATE } from "@/lib/margin";
import { aovGrade, ordersNeeded, priceComparable, manwon } from "@/lib/goal";
import { readSettings } from "@/lib/settings";
import { minMarginRateFor } from "@/lib/sourcingPolicy";
import { judge as legalJudge } from "@/lib/legalGate";
import { keywordLegalBlock } from "@/lib/sourcingSeeds";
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
 * 설계 원칙 — **키워드와 상품 economics를 분리한다.**
 * 키워드는 수요·경쟁·공급 탐색의 문맥이고, 매입가·판매가·마진은 SKU가 정해진 뒤 상품 카드에서만 계산한다.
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
  // 상품 손익은 키워드 대표값이 아니라 최신 SKU별 상품 대조에서만 읽는다.
  const productsRes = cachedSync("sourcing:latestMatchedProducts:160", () => latestMatchedProducts(160)).data;
  const matchedProducts = productsRes.ok ? productsRes.data : [];
  const productMatchReason = productsRes.ok ? null : productsRes.reason;
  // 경쟁 강도 근거(설계 C7) — "왜 이 상품인가" 한 줄의 재료. 없으면 그 줄은 말하지 않는다.
  const compRes = cachedSync("sourcing:latestCompetition", () => latestCompetition()).data;
  const comp = compRes.ok ? compRes.data : {};
  // 등록 카테고리(집중 수집과 같은 범위) — 추천 후보는 이 안에서만 찾는다(대표님 2026-08-26).
  const seedTreeRes = cachedSync("sourcing:activeSeedTree", () => activeSeedTree()).data;
  const seedTree = seedTreeRes.ok ? seedTreeRes.data : [];
  const activeSeeds = new Set(seedTree.map((t) => t.seed));
  const seedPath = new Map(seedTree.map((t) => [t.seed, t.path]));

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

  // 🔴 카테고리를 걸러도 키워드 자체가 인증 품목일 수 있다(에어컨·제습기 = 전기 KC) — 추천 키워드와 같은 게이트로 뺀다.
  const legalBlocked = new Map(
    rows
      .filter((r) => inFocus(r.seed))
      .flatMap((r) => {
        const hit = keywordLegalBlock(r.keyword, r.seed ? (seedPath.get(r.seed) ?? null) : null, legalJudge);
        return hit ? [[r.keyword, hit] as const] : [];
      }),
  );
  const keywordRows = rows.filter((r) => inFocus(r.seed) && !legalBlocked.has(r.keyword));
  const rowByKeyword = new Map(keywordRows.map((r) => [r.keyword, r]));

  // 🔴 손익 카드는 **SKU 하나 = 카드 하나**다. 키워드는 발견 문맥일 뿐 가격·마진의 주어가 아니다.
  const cards = matchedProducts.flatMap((match) => {
    const r = rowByKeyword.get(match.keyword);
    if (!r || match.dome_no == null || match.dome_price == null || match.dome_price <= 0) return [];
    const cost = match.dome_price;
    const shipFee = match.deli_fee ?? 0;
    const shipWho = match.deli_who === "P" || match.deli_who === "C" ? match.deli_who : "C";
    const shipBorne = shipWho === "P" ? shipFee : 0;
    const be = calcMargin({ sellPrice: 0, costPrice: cost, shippingFee: shipFee, shippingBearer: shipWho }).breakEvenPrice;
    const sell = match.market_price ?? 0;
    const cmp = priceComparable(cost, sell, { productMatched: true });
    const mk = sell && cmp.ok
      ? calcMargin({ sellPrice: sell, costPrice: cost, shippingFee: shipFee, shippingBearer: shipWho })
      : null;
    const adv = sell && cmp.ok
      ? calcAdvanced({ sellPrice: sell, costPrice: cost, shippingFee: shipFee, shippingBearer: shipWho })
      : null;
    const compInfo = comp[r.keyword];
    const competitionLabel = !compInfo
      ? null
      : compInfo.value >= 70 ? "경쟁 치열" : compInfo.value >= 40 ? "경쟁 보통" : "경쟁 여유";
    const aovBase = mk ? sell : be;
    const productTitle = match.dome_name?.trim() || match.market_name?.trim() || `상품 ${match.dome_no}`;
    // 최소마진은 판매 방식별 — 위탁(도매매) 10% · 사입(도매꾹) 15%. 링크와 같은 규칙으로 판매 방식을 읽는다.
    const origin = match.dome_market === "dome" ? "dome" : "supply";
    const minRate = minMarginRateFor(origin);
    return [{
      r, cost, shipBorne, be, mk, cmp, match, sell, aovBase,
      aov: aovGrade(aovBase, target), adv, compInfo, competitionLabel, productTitle, origin, minRate,
    }];
  });

  // 최소마진은 **상품별**·판매 방식별 생존선이다. 같은 키워드에서도 A/B/C가 각각 다른 결과를 갖는다.
  // 정렬은 개당 순이익 순 — 목표 매출이 개당 이익 × 판매량이므로 개당 순이익이 큰 쪽이 유리하다.
  cards.sort((a, b) => (b.mk?.margin ?? -Infinity) - (a.mk?.margin ?? -Infinity));
  const actionableCards = cards.filter((card) => card.mk && card.mk.marginRate >= card.minRate);
  const actionableIds = new Set(actionableCards.map((card) => `${card.match.dome_market}:${card.match.dome_no}`));
  const reviewProductCards = cards.filter((card) => !actionableIds.has(`${card.match.dome_market}:${card.match.dome_no}`));
  const matchedKeywords = new Set(cards.map((card) => card.r.keyword));
  const unmatchedKeywordRows = keywordRows.filter((r) => !matchedKeywords.has(r.keyword));

  // 하단 문구를 실제 상품 매칭 상태에서 파생시킨다.
  const withMarket = cards.filter((c) => c.sell > 0).length;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">지금 볼 후보</h2>
          <p className="mt-1 text-sm text-neutral-500">
            <b>SKU별 동일상품 대조</b>가 끝난 상품만 손익을 계산합니다. 키워드 자체에는 마진을 붙이지 않습니다.
            {outOfFocusCount > 0 && (
              <span className="ml-1 text-neutral-400">카테고리 밖 키워드 {won(outOfFocusCount)}개 제외</span>
            )}
            {legalBlocked.size > 0 && (
              <span
                className="ml-1 text-neutral-400"
                title={[...legalBlocked].slice(0, 20).map(([keyword, hit]) => `${keyword} — ${hit.label} (${hit.matchedOn})`).join("\n")}
              >
                인증·인허가 필요 키워드 {won(legalBlocked.size)}개 제외
              </span>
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
              키워드 통과 <b className="tabular-nums">{won(confirmed)}</b>
            </span>
            <span className="border-l border-neutral-100 px-3 py-2 text-neutral-500 dark:border-neutral-800">
              키워드 확인 대기 <b className="tabular-nums">{won(candidate)}</b>
            </span>
            <span className="border-l border-neutral-100 px-3 py-2 text-neutral-400 dark:border-neutral-800">
              키워드 제외 <b className="tabular-nums">{won(rejected)}</b>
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
          아직 <strong>동일상품으로 확인된 SKU</strong>가 없습니다. 키워드 후보는 아래에서 보고,
          각 상품을 대조한 뒤에만 매입가·판매가·마진이 생깁니다.
        </div>
      ) : actionableCards.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-8 text-center dark:border-neutral-700">
          <p className="text-sm font-medium">최소마진(위탁 10% · 사입 15%) 이상이 확인된 SKU가 아직 없습니다</p>
          <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-neutral-500">
            동일상품으로 대조된 SKU {won(cards.length)}개를 각각 계산했지만 모두 판매 방식별 최소마진(위탁 10% · 사입 15%) 아래입니다.
            키워드 자체에는 마진을 붙이지 않습니다. 상품별 결과는 아래 <b>추가 확인</b>에서 볼 수 있습니다.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {actionableCards.map(({ r, cost, shipBorne, be, mk, cmp, match, sell, aovBase, aov, adv, compInfo, competitionLabel, productTitle }) => (
            <div
              key={`${match.dome_market}:${match.dome_no}`}
              className="overflow-hidden rounded-2xl border border-neutral-200 bg-white transition hover:border-neutral-400 hover:shadow-sm dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-neutral-600"
            >
              <Link
                href={`/sourcing/item/${encodeURIComponent(match.dome_market || "supply")}/${encodeURIComponent(match.dome_no || "")}`}
                className="block p-4"
              >
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{productTitle}</span>
                  <span className="mt-0.5 block truncate text-[10px] text-neutral-400">
                    발견 키워드 {r.keyword} · SKU {match.dome_no}
                  </span>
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

      {!supplyReason && unmatchedKeywordRows.length > 0 && (
        <details className="group overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium">
            <span>
              상품 대조가 필요한 키워드
              <span className="ml-2 font-normal text-neutral-400">{unmatchedKeywordRows.length}개 · 마진 없음</span>
            </span>
            <span className="text-neutral-400 transition group-open:rotate-180">⌄</span>
          </summary>
          <div className="divide-y divide-neutral-100 border-t border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
            {unmatchedKeywordRows.map((r) => (
              <Link
                key={r.keyword}
                href={`/sourcing/${encodeURIComponent(r.keyword)}`}
                className="grid gap-2 px-4 py-3 text-sm transition hover:bg-neutral-50 sm:grid-cols-[minmax(0,1fr)_8rem_1fr] sm:items-center dark:hover:bg-neutral-800/40"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.keyword}</p>
                  <p className="text-[11px] text-neutral-400">월 {compact(r.base_qc)}회 · 공급 후보 {won(r.supply_count)}건</p>
                </div>
                <p className="text-xs tabular-nums text-neutral-500">
                  {r.market_median != null ? `유사시장 중앙 ${won(r.market_median)}원` : "시장 가격대 미수집"}
                </p>
                <p className="text-xs text-neutral-500 sm:text-right">SKU를 정한 뒤 상품별 손익 계산</p>
              </Link>
            ))}
          </div>
        </details>
      )}

      {!supplyReason && reviewProductCards.length > 0 && (
        <details className="group overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium">
            <span>
              최소마진 미달 · 추가 확인 SKU
              <span className="ml-2 font-normal text-neutral-400">{reviewProductCards.length}개 · 상품별 손익</span>
            </span>
            <span className="text-neutral-400 transition group-open:rotate-180">⌄</span>
          </summary>
          <div className="divide-y divide-neutral-100 border-t border-neutral-100 dark:divide-neutral-800 dark:border-neutral-800">
            {reviewProductCards.map(({ r, cost, be, mk, cmp, match, sell, productTitle, origin, minRate }) => (
              <Link
                key={`${match.dome_market}:${match.dome_no}`}
                href={`/sourcing/item/${encodeURIComponent(match.dome_market || "supply")}/${encodeURIComponent(match.dome_no || "")}`}
                className="grid gap-2 px-4 py-3 text-sm transition hover:bg-neutral-50 sm:grid-cols-[minmax(0,1fr)_8rem_1fr] sm:items-center dark:hover:bg-neutral-800/40"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{productTitle}</p>
                  <p className="text-[11px] text-neutral-400">키워드 {r.keyword} · SKU {match.dome_no}</p>
                </div>
                <p className={`font-semibold tabular-nums ${mk && mk.margin < 0 ? "text-rose-600 dark:text-rose-400" : "text-neutral-600 dark:text-neutral-300"}`}>
                  {mk ? `${mk.margin > 0 ? "+" : ""}${won(mk.margin)}원/개 · ${(mk.marginRate * 100).toFixed(1)}%` : `본전 ${won(be)}원`}
                </p>
                <p className="text-xs text-neutral-500 sm:text-right">
                  {mk
                    ? `${origin === "dome" ? "사입" : "위탁"} 최소마진 ${Math.round(minRate * 100)}% ${mk.marginRate >= minRate ? "이상" : "미달"}`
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
            상품 마진 = 동일 SKU 판매가 − 해당 SKU 매입가 − 배송비 − 수수료 {FEE_PCT}%(보수적 상한).
            최소마진(위탁 10% · 사입 15%) 이상 상품을 개당 순이익 순으로 표시합니다. 키워드 가격대는 이 계산에 넣지 않습니다.
          </p>

          {/* 🔴 위에서 시장가로 마진을 계산해놓고 "시장가를 못 가져온다"고 말하면 모순이다
                 (적대 검수 B-7). 실제 수집 상태에서 파생시킨다 — 하드코딩 금지. */}
          <p className="leading-relaxed">
            {withMarket > 0 ? (
              <>
                <strong className="text-neutral-600 dark:text-neutral-400">상품 판매가 근거</strong> —{" "}
                {withMarket}/{cards.length}개 SKU는 동일상품 대조로 판매가가 붙었습니다. 키워드의
                시장 중앙값을 상품 판매가로 대신 쓰지 않습니다. 매칭이 없는 키워드는 위의
                ‘상품 대조가 필요한 키워드’에 남깁니다.
              </>
            ) : (
              <>
                <strong className="text-neutral-600 dark:text-neutral-400">상품 판매가 미확인</strong> —
                동일상품 판매가가 붙은 SKU가 없어 마진을 판정하지 않습니다. 키워드 시장가를
                대신 끼워 넣지 않고, 상품 대조가 끝날 때까지 손익은 비워 둡니다.
              </>
            )}
          </p>

          {/* 🔴 상품단위 매칭이 없으면 왜 없는지 말한다 — 조용히 키워드 대표값만 쓰지 않는다 */}
          {productMatchReason && (
            <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-neutral-600 dark:border-neutral-800 dark:bg-neutral-800/40 dark:text-neutral-400">
              상품단위 대조를 읽지 못했습니다 — {productMatchReason}. 키워드에는 마진을 대신 붙이지 않습니다.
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
