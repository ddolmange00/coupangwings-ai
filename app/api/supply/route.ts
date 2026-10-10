import { NextRequest } from "next/server";
import { searchSupply, supplyDetail, isUsableModel, type SupplyItem } from "@/lib/domeggook";
import { calcMargin, grade, DEFAULT_CATEGORY_FEE } from "@/lib/margin";
import { productSimilarity } from "@/lib/productMatch";
import {
  marketBand,
  matchesByDomeNo,
  usableSegments,
  type MarketBand,
  type MarketSegment,
} from "@/lib/db";
import { hasPlausibleSupplyCandidate, supplySearchQueries } from "@/lib/supplyQuery";

export const dynamic = "force-dynamic";

/** 상세를 조회할 상위 후보 수. 도매꾹 한도(분당 180)를 고려해 보수적으로 잡는다. */
const DETAIL_LIMIT = 6;
/** 정확 제목→발굴 키워드→축약어 중 무관 결과만 나올 때 확인할 최대 검색어 수. */
const QUERY_ATTEMPT_LIMIT = 4;

export type BandFit =
  | { fit: "in" | "low" | "below"; label: string; detail: string }
  | { fit: "unknown"; label: null; detail: string };

/** 세그먼트 배정 폭 — 경계에 딱 걸린 후보를 놓치지 않게 양쪽으로 벌린다 */
const SEG_LOW = 0.7;
const SEG_HIGH = 1.3;

/**
 * 급별 수익 요약에 쓸 수 있는 후보인가.
 * 세그먼트 안에 있어도 **중앙값과 배수가 크게 벌어지면** 같은 급이라 볼 수 없다
 * (구간이 넓으면 배정만으로는 급이 보장되지 않는다).
 */
function nearMedian(breakEven: number, median: number): boolean {
  return breakEven >= median * 0.5 && breakEven <= median * 2;
}

export interface SegFit {
  seg: number;
  label: string;
  median: number;
  low: number;
  high: number;
  /** 급에는 들었으나 중앙값과 배수가 벌어진 후보 */
  far: boolean;
  /** "이 후보는 '미니 제습기' 급 (중앙 98,000원 대비 손익분기 62,486원)" */
  detail: string;
}

/**
 * 후보를 가격 급에 배정한다. [low*0.7, high*1.3] 안에 들면 그 급이다.
 * 여러 급에 걸치면 **중앙값이 가장 가까운** 급을 고른다.
 */
function assignSegment(breakEven: number, segs: MarketSegment[]): SegFit | null {
  const won = (n: number) => n.toLocaleString("ko-KR");
  const hits = segs.filter(
    (s) => breakEven >= s.low * SEG_LOW && breakEven <= s.high * SEG_HIGH,
  );
  if (hits.length === 0) return null;
  const best = hits.reduce((a, b) =>
    Math.abs(a.median - breakEven) <= Math.abs(b.median - breakEven) ? a : b,
  );
  const label = best.label ?? `${won(best.low)}~${won(best.high)}원`;
  // 급 안에 들어도 중앙값과 배수가 벌어지면 그 사실을 카드에도 적는다 —
  // 급별 수익 요약이 이런 후보를 빼는데 카드만 "같은 급"이라 하면 화면이 서로 어긋난다.
  const far = !nearMedian(breakEven, best.median);
  return {
    seg: best.seg,
    label,
    median: best.median,
    low: best.low,
    high: best.high,
    far,
    detail:
      `이 후보는 '${label}' 급 (중앙 ${won(best.median)}원 대비 손익분기 ${won(breakEven)}원)` +
      (far ? " — 이 급 중앙값과 차이가 커서 급별 수익 계산에서는 제외했습니다" : ""),
  };
}

/**
 * 후보의 손익분기가를 그 키워드의 시장 분포와 대조해 **급이 맞는지** 라벨링한다.
 *
 * 🔴 걸러내지 않고 **라벨만 붙인다.** 제습제도 팔 수는 있는 물건이다 —
 *    다만 위에 뜬 41만원 시장가와 다른 급임을 화면이 말해야 한다(대표님 2026-08-03).
 */
function classifyBand(breakEven: number, band: MarketBand | null): BandFit {
  const won = (n: number) => n.toLocaleString("ko-KR");
  if (!band) {
    return {
      fit: "unknown",
      label: null,
      detail: "시장가 미수집 — 이 후보가 같은 급인지 판정할 수 없습니다",
    };
  }
  // 🔴 기준은 `low` 가 아니라 `p25` 다. low 는 분포의 꼬리라 그 자체가 다른 급 상품에
  //    오염돼 있을 수 있다(실측: "제습기" low 8,970원 — 진짜 제습기 가격이 아니다).
  //    p25 를 넘어야 "같은 급"이라 부를 수 있다.
  if (breakEven < band.low) {
    return {
      fit: "below",
      label: "시장 하위 대역보다도 훨씬 낮음",
      detail: `⚠️ 다른 급 상품일 가능성 — 손익분기 ${won(breakEven)}원 vs 시장 최저 ${won(band.low)}원`,
    };
  }
  if (breakEven < band.p25) {
    return {
      fit: "low",
      label: "시장 하위 대역",
      detail: `손익분기 ${won(breakEven)}원 — 흔한 가격대(p25 ${won(band.p25)}원)보다 낮습니다. 소형·보급형이거나 다른 급일 수 있습니다`,
    };
  }
  return {
    fit: "in",
    label: "시장 대역 내",
    detail: `p25 ${won(band.p25)}원 · 중앙 ${won(band.median)}원 대비 손익분기 ${won(breakEven)}원`,
  };
}

export async function GET(req: NextRequest) {
  const keyword = req.nextUrl.searchParams.get("keyword")?.trim();
  if (!keyword) {
    return Response.json({ error: "keyword 가 필요합니다" }, { status: 400 });
  }
  const requestedSellPriceRaw = Number(req.nextUrl.searchParams.get("sellPrice"));
  const requestedSellPrice =
    Number.isFinite(requestedSellPriceRaw) && requestedSellPriceRaw > 0
      ? Math.round(requestedSellPriceRaw)
      : null;
  const contextKeyword = req.nextUrl.searchParams.get("contextKeyword")?.trim().slice(0, 100) ?? "";

  // 위탁(도매매) 기준으로 후보를 찾되, 상세에는 사입가(dome)도 함께 오므로
  // 한 번의 조회로 두 시장의 마진을 동시에 계산한다.
  const queryLadder = requestedSellPrice
    // 사용자가 실제 상품을 발견한 검색 문맥을 제목의 1단어 폴백보다 먼저 쓴다.
    // 제목 첫 단어(예: "밀착형")는 결과가 많아도 전혀 다른 상품으로 오염되기 쉽다.
    ? supplySearchQueries(keyword, contextKeyword)
    : [keyword];
  const queryAttempts: string[] = [];
  const queryFailures: { query: string; reason: string }[] = [];
  const found = new Map<string, SupplyItem>();
  let supplyCount = 0;
  let hadSuccessfulSearch = false;
  let lastFailure: Extract<Awaited<ReturnType<typeof searchSupply>>, { ok: false }> | null = null;
  for (const query of queryLadder.slice(0, QUERY_ATTEMPT_LIMIT)) {
    const result = await searchSupply(query, "supply", 20);
    if (!result.ok) {
      lastFailure = result;
      queryFailures.push({ query, reason: result.reason });
      continue;
    }
    hadSuccessfulSearch = true;
    queryAttempts.push(query);
    supplyCount = Math.max(supplyCount, result.data.totalCount);
    for (const item of result.data.items) if (!found.has(item.no)) found.set(item.no, item);
    // 예전에는 결과가 1건이라도 있으면 멈췄다. 전혀 다른 상품 20건이어도 다음 검색어를
    // 보지 않아 도매매에 있는 후보를 놓쳤다. 제목상 유사 후보가 있을 때만 조기 종료한다.
    if (hasPlausibleSupplyCandidate(keyword, result.data.items.map((item) => item.title))) break;
  }
  if (!queryLadder.length) {
    return Response.json({ error: "도매꾹 검색어를 만들지 못했습니다" }, { status: 400 });
  }
  if (!hadSuccessfulSearch && lastFailure) {
    return Response.json(
      { error: `도매꾹 조회 실패: ${lastFailure.reason}`, status: lastFailure.status },
      { status: 502 },
    );
  }
  const queryUsed = queryAttempts.join(" → ") || queryLadder[0];
  const listItems = [...found.values()];

  // ── 후보 정렬 ────────────────────────────────────────────────────────────
  //
  // 🔴 예전 정렬은 `price ASC`(매입가 낮은 순)였다. 이 정렬은 **구조적으로 소모품·부속을
  //    1위로 올린다** — "제습기"를 치면 4,363원 제습제가, "침대"를 치면 침대부속이 맨 위로 온다
  //    (실측 2026-08-03). 싼 것이 좋은 것이 아니라, **같은 급인 것** 중 싼 것이 좋은 것이다.
  //
  // 도매꾹 getItemList 정렬 파라미터 실사(2026-08-03, 실호출):
  //   · `so` 는 인식되는 파라미터명이다 — 잘못된 값을 주면 PARAMETER_ERROR 로 거절한다.
  //     그러나 `rank`·`popular`·`sellCnt` 는 전부 거절됐고, 에러 메시지가 허용값을
  //     알려주지 않는다. 값을 **추측해 넣지 않는다**(§3-A).
  //   · `sort=popular` 는 조용히 무시됐다(기본과 결과 동일).
  //   · 반면 **파라미터 없는 기본 순서가 이미 정합 순서에 가깝다** — "제습기" 기본 1위는
  //     106,000원짜리 진짜 제습기였다. 즉 우리가 price ASC 로 덮어써서 망친 것이다.
  //
  // → 기본 순서를 살리고(도매꾹의 관련도 랭킹), 그 위에 **시장 대역 정합**을 얹는다.
  //   대역 안 후보를 먼저, 그 안에서는 도매꾹 순서를 유지(stable)한다.
  const band = marketBand(keyword);
  const bandData = band.ok ? band.data : null;
  // 가격 급 — 있으면 이것이 주 판정자, 없으면(적재 전) 단일 대역 4상태로 폴백한다
  // 퇴화 구간(분포 전체가 한 덩어리)은 급 분리로 치지 않는다 — 가짜 마진의 원천.
  // 판정은 db.ts 가 SSOT 다(화면과 API 가 어긋나지 않게).
  const { segs, reason: segmentsReason } = usableSegments(keyword);

  const ranked = listItems.map((item, i) => ({
    item,
    rank: i,
    similarity: productSimilarity(keyword, item.title),
  }));
  const inBand = (price: number) => {
    if (!bandData) return true; // 시장가가 없으면 정합을 판정할 수 없다 → 순서 유지
    // 손익분기가 기준으로 비교해야 공정하다(매입가는 수수료 전 값이라 항상 낮게 보인다)
    const be = calcMargin({
      sellPrice: 0,
      costPrice: price,
      shippingFee: 0,
      shippingBearer: "C",
    }).breakEvenPrice;
    return be >= bandData.low;
  };
  ranked.sort((a, b) => {
    // 검색어를 여러 단계로 넓혔으므로 제목상 유사 후보가 상위 6개 상세 조회 안에 먼저 든다.
    const ap = a.similarity >= 0.5 ? 0 : 1;
    const bp = b.similarity >= 0.5 ? 0 : 1;
    if (ap !== bp) return ap - bp;
    const ai = inBand(a.item.price) ? 0 : 1;
    const bi = inBand(b.item.price) ? 0 : 1;
    return ai !== bi ? ai - bi : a.rank - b.rank;
  });
  const candidates = ranked.map((r) => r.item).slice(0, DETAIL_LIMIT);

  // 후보별 상품단위 매칭 결과(있으면 "이 상품의 시장 매칭"으로 표시)
  const matchRes = matchesByDomeNo(keyword);
  const matches = matchRes.ok ? matchRes.data : {};

  const results = await Promise.all(
    candidates.map(async (item) => {
      const match = matches[String(item.no)] ?? null;
      const d = await supplyDetail(item.no, "supply");
      if (!d.ok)
        return {
          item,
          detail: null,
          consign: null,
          purchase: null,
          band: null,
          segment: null,
          match,
          error: d.reason,
        };

      // 상품 분석 화면에서는 사용자가 누른 실제 등록 판매가가 기준이다.
      // 키워드 상세의 기존 호출은 공급사가 공표한 최소 재판매가로 폴백한다.
      const sellPrice = requestedSellPrice ?? d.data.resaleMinimum;
      const common = {
        sellPrice,
        shippingFee: item.shippingFee,
        shippingBearer: item.shippingBearer,
        categoryFeeRate: DEFAULT_CATEGORY_FEE,
        returnFee: d.data.returnShippingFee,
        returnRate: 0, // 반품률은 추정하지 않는다 — 실측 전까지 0
      };

      const detail = {
        ...d.data,
        modelUsable: isUsableModel(d.data.model),
        /** 사입 시 최소 발주 금액 = 사입가 × 최소주문수량 */
        initialCapital: d.data.priceDome * d.data.domeMoq,
        /** 사입이 위탁보다 싼 금액 */
        costSaving: d.data.priceSupply - d.data.priceDome,
        /**
         * 🔴 손익분기 판매가 — **판매가를 몰라도 항상 계산된다.**
         * 최소재판매가가 없는 상품(실측 90%)에서 화면이 "계산 불가"로 비는 것을 막는다.
         * 셀러가 실제로 알아야 하는 것은 "얼마 아래로는 손해인가"이고, 이건 원가만으로 나온다.
         */
        breakEvenSupply: calcMargin({ ...common, sellPrice: 0, costPrice: d.data.priceSupply })
          .breakEvenPrice,
        breakEvenDome: d.data.priceDome
          ? calcMargin({ ...common, sellPrice: 0, costPrice: d.data.priceDome }).breakEvenPrice
          : null,
      };

      // 🔴 이 후보가 위에 뜬 시장가와 **같은 급인지**를 라벨로 말한다(숨기지 않는다).
      //    세그먼트가 있으면 급 배정이 주 판정, 없으면 단일 대역 4상태 폴백.
      const bandFit = classifyBand(detail.breakEvenSupply, bandData);
      const segFit = assignSegment(detail.breakEvenSupply, segs);

      if (!sellPrice || !d.data.priceSupply) {
        return {
          item,
          detail,
          consign: null,
          purchase: null,
          band: bandFit,
          segment: segFit,
          match,
          error: null,
        };
      }

      const consignM = calcMargin({ ...common, costPrice: d.data.priceSupply });
      const consign = { ...consignM, grade: grade(consignM.marginRate) };

      // 사입가가 없는 상품(위탁 전용)은 사입 계산을 하지 않는다
      const purchase = d.data.priceDome
        ? (() => {
            const m = calcMargin({ ...common, costPrice: d.data.priceDome });
            return { ...m, grade: grade(m.marginRate) };
          })()
        : null;

      return { item, detail, consign, purchase, band: bandFit, segment: segFit, match, error: null };
    }),
  );

  // ── 급별 수익 요약 ───────────────────────────────────────────────────────
  // "이 급에서 팔면" = 세그먼트 중앙 시장가 − 그 급에 속한 후보 중 **최저 원가 구성**.
  // 🔴 [계산]이다. 그 가격에 팔린다는 보장이 아니라, 팔린다면의 산수다.
  const segSummary = segs
    .map((s) => {
      // 배정만으로는 부족하다 — 중앙값과 배수가 벌어진 후보는 같은 급이 아니다
      const inSeg = results.filter(
        (r) =>
          r.segment?.seg === s.seg &&
          r.detail &&
          nearMedian(r.detail.breakEvenSupply, s.median),
      );
      if (inSeg.length === 0) return null;
      // 원가 구성이 가장 싼 후보 = 손익분기가가 가장 낮은 후보
      const best = inSeg.reduce((a, b) =>
        (a.detail?.breakEvenSupply ?? Infinity) <= (b.detail?.breakEvenSupply ?? Infinity) ? a : b,
      );
      const be = best.detail!.breakEvenSupply;
      return {
        seg: s.seg,
        label: s.label ?? `${s.low.toLocaleString("ko-KR")}~${s.high.toLocaleString("ko-KR")}원`,
        median: s.median,
        candidates: inSeg.length,
        bestTitle: best.item.title,
        breakEven: be,
        /** 세그먼트 중앙가에 팔았을 때의 개당 순이익 [계산] */
        margin: s.median - be,
      };
    })
    .filter(Boolean);

  return Response.json({
    keyword,
    queryUsed,
    /** 공급 지표 — 네이버 검색 API total 의 대체 */
    supplyCount,
    queryAttempts,
    queryFailures,
    /** 정렬 근거를 화면이 정직하게 라벨링할 수 있게 함께 내려준다 */
    sort: bandData ? "시장 대역 정합 우선 · 도매꾹 관련도순" : "도매꾹 관련도순",
    marketBand: bandData,
    /** 가격 급. 빈 배열 = 아직 적재 전 → 화면은 단일 대역 폴백 */
    segments: segs,
    segmentsReason,
    segmentSummary: segSummary,
    results,
    notes: {
      sellPriceSource: requestedSellPrice
        ? `판매가 = 선택한 등록 상품의 수집 판매가 ${requestedSellPrice.toLocaleString("ko-KR")}원`
        : "판매가 = 도매꾹 최소 재판매가(공급사 하한). 쿠팡 실판매가 아님",
      feeModel: "판매수수료 10.9%(계약 요율 미확인 시 상한 가정) + 수수료 부가세 10% = 실효 11.99% · 별도 결제수수료 가산 없음",
      returnRate: "반품률 0으로 계산 — 실측 전까지 추정하지 않음",
      purchaseRisk: "사입은 재고 부담이 생긴다. 초기 발주금액을 함께 확인할 것",
    },
  });
}
