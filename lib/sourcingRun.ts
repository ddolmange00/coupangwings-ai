import { shippingCostForSale } from "./supplyCompare.ts";
import type { DatabaseSync } from "node:sqlite";
import { buildSections, type CopyDeps, type CopyFacts } from "./draftCopy.ts";
import { classifyDetailImages, sharedImages, type ProductSpec } from "./detailPage.ts";
import { renderDraft } from "./draftRender.ts";
import { draftFrom, readDraft, recordReview, saveDraft, saveSections, type ProductDraft } from "./productDraft.ts";
import { reviewDraft, reviewNote, type DraftReview, type ReviewDeps } from "./draftReview.ts";
import { env } from "./env.ts";
import { gradeKeyword, keywordShape, type GradeSignals, type KeywordGradeInput } from "./grade.ts";
import { parseKeywordReasons, readKeywordReasons } from "./db.ts";
import { buildReasons, gradeSignalsOf, readKeywordSignals, supplyCountEvidence, type KeywordSignal } from "./keywordSignals.ts";
import type { KeywordReason } from "../ui/src/lib/api/contract/keywords.ts";
import { isBlocked, judge as legalJudge, type GateInput, type GateVerdict } from "./legalGate.ts";
import { judgeTrademark } from "./trademark.ts";
import { trademarkBook } from "./trademarkStore.ts";
import { calcMargin, purchaseCost } from "./margin.ts";
import { applyPriceRecommendation } from "./pricing.ts";
import { readSettings } from "./settings.ts";
import { KEYWORD_POLICY, PRODUCT_MARGIN_POLICY, minMarginRateFor } from "./sourcingPolicy.ts";
import { readMarketStats, type MarketStats } from "./marketStats.ts";
import { keywordLegalBlock, type CuratedJudge } from "./sourcingSeeds.ts";
import type { ProductDetail, ProductDetailDeps } from "./productResolve.ts";
import { classifyMarket, resolveProductDetail, resolveProducts } from "./productResolve.ts";

/**
 * **키워드 하나 → 등록 직전 초안까지** 한 번에 흐르는 실행부.
 *
 * 🔴 지금까지 조각은 다 있었는데 **이어져 있지 않았다.** 목록·상세·초안·조각·검수가 각자
 *    다른 스크립트로만 돌아서, 사람이 손으로 이어 붙여야 "상세페이지 하나"가 나왔다.
 *    대표님 목표(2026-09-03)는 그 손을 없애는 것이다 —
 *    "키워드 발굴 + 상품 발굴 → 상세페이지 등록까지 매끄럽게".
 *
 * 🔴 **등록은 하지 않는다.** 여기까지가 자동이고, 실제 전송은 사람이 승인한 뒤다
 *    (되돌릴 수 없는 바깥 행위라 자동화의 경계가 여기다).
 */

export interface RunStep {
  /** 어느 상품에서 무슨 일이 있었나 */
  title: string;
  no: string;
  ok: boolean;
  /** 사람이 읽는 한 줄. 실패면 왜 멈췄는지가 들어간다. */
  note: string;
  draft: ProductDraft | null;
  /** 등록에 필요한데 없는 것 */
  missing: string[];
  /**
   * 검수 결과. 🔴 **재료가 갖춰진 것과 팔 만한 것은 다르다.**
   *    실측(2026-09-03): 러너가 "등록 준비 완료" 2건을 냈는데 마진이 각각
   *    **-13.3%(역마진)** 과 **+72%(리뷰 0건 짝이라 아무도 안 사는 값)** 이었다.
   *    재료만 보고 준비됐다고 하면 사람이 그대로 올린다.
   */
  review: DraftReview | null;
}

export interface RunResult {
  keyword: string;
  /** 목록에서 본 상품 수 */
  scanned: number;
  /** 상세까지 연 수 */
  opened: number;
  /** 초안이 만들어진 수 */
  drafted: number;
  /** 등록에 필요한 것이 다 갖춰지고 **검수도 통과한** 수 */
  ready: number;
  /** 검수가 접으라고 한 수 */
  dropped: number;
  steps: RunStep[];
  /** 도중에 못 한 것들 — 조용히 넘기지 않는다 */
  failures: string[];
  /**
   * 판정이 "추천"이 아니라 자동 초안을 만들지 않은 것(비추천·판단 보류·법무 차단·공급사 최소 재판매가 위반) — **실패가 아니다.**
   * 사람이 SKU 화면 [등록 준비]로 만들 수 있다. failures 에 섞으면 매일 소싱 보고의 실패 수가 부풀려진다.
   */
  held: string[];
}

/**
 * 개당 **절대 이익 하한**(원). 마진율만 보면 120원짜리를 160원에 팔아 "10%" 가 나온다 — 한 건에 16원 남기는 장사다.
 * 🔴 [가정] 기본 1,000원 = 주문 1건에 드는 손품(송장·CS·검수 약 6분) × 2026 최저시급 10,320원 ≈ 1,032원.
 *    표본으로 잰 값이 아니다 — `.env` `SOURCING_MIN_PROFIT_KRW` 로 바꾼다(실주문 원가가 쌓이면 실측으로 대체).
 */
export function minAbsProfitKrw(): number {
  const v = Number(env().SOURCING_MIN_PROFIT_KRW);
  return Number.isFinite(v) && v >= 0 ? v : PRODUCT_MARGIN_POLICY.minimumUnitProfitKrw;
}

/**
 * 개당 이익 — **판정(judgeSale)이 고른 판매가**로 낸 마진(saleDecision.margin)을 쓰고, 없으면 초안 가격(mid)으로 같은 산식(lib/margin.ts)을 쓴다.
 * 🔴 detail.margin 은 쓰지 않는다 — 짝의 가격(판매 흔적 없는 등록가일 수 있다)으로 낸 값이다. 실측 모양(도매매 24218943):
 *    리뷰 0 등록가 10,200원 짝 · 판정 판매가 = 판매 흔적 있는 같은 종류 중앙값 → 등록가 마진으로 이익 하한을 넘기면 없는 이익이다.
 */
export function unitProfit(detail: ProductDetail, draft: ProductDraft): number {
  // 초안 판매가가 추천가(lib/pricing.ts)로 바뀌었으면 그 값의 기대 이익이 개당 이익이다 — 판정 판매가(비교 합계)보다 낮을 수 있다
  const rec = detail.pricing;
  if (rec?.salePrice != null && rec.expected && rec.salePrice === draft.price.mid) return rec.expected.margin;
  const decided = detail.saleDecision.margin;
  if (decided && Number.isFinite(decided.margin)) return decided.margin;
  // supplyCost 는 셀러 부담 배송비를 이미 더한 값이다(lib/productDraft.ts draftFrom) — 여기서 다시 더하지 않는다.
  return calcMargin({ sellPrice: draft.price.mid, costPrice: draft.supplyCost, shippingFee: 0, shippingBearer: "C" }).margin;
}

/**
 * 초안 하나를 얻기 위해 열어 볼 후보 수의 배수 — `take × OPEN_MULTIPLIER` 건까지 상세를 연다.
 * 🔴 실측(2026-09-05 4회차, 실 DB): 열람 12건 중 10건이 이익 하한에 막혔다. 후보를 take 건만 열고 끝내면
 *    키워드 대부분이 초안 0으로 끝난다 — 막힌 후보는 건너뛰고 **초안이 take 건 될 때까지** 다음 후보를 연다.
 *    상한을 두는 이유: 후보 한 건 여는 데 상세 조회 + 시세 검색(Bright Data 1건) ≈ 15~30초다.
 */
export const OPEN_MULTIPLIER = 3;

export interface RunDeps extends ProductDetailDeps, CopyDeps {
  /** 공급사 상세설명의 이미지. 없으면 사진 없는 초안이 된다. */
  detailImages: (no: string, market: "supply" | "dome") => Promise<string[]>;
  /**
   * 상세 이미지에서 사양(모델명·브랜드·KC·규격)을 읽는다(lib/vision.ts). 선택 — 없으면 API 원문 사양만 싣는다.
   * 🔴 있어야 초안이 등록 게이트(모델명 필수)를 넘는다. 실패는 failures 로 올리고 초안은 산다.
   */
  extractSpec?: (imageUrls: string[]) => Promise<{ ok: true; spec: ProductSpec } | { ok: false; reason: string }>;
  /**
   * 밴드에 형태가 다른 것이 섞였는지 LLM 에게 묻는다(선택).
   * 없으면 그 검사만 건너뛴다 — 검수 전체가 죽지 않는다.
   */
  doubtBand?: ReviewDeps["doubtBand"];
}

export interface RunInput {
  keyword: string;
  /** 상세까지 열 개수. 상세 한 건이 비싸므로 기본을 작게 둔다. */
  take?: number;
  /** 위탁(도매매) 최소마진. 생략 시 정책값 10%. */
  minMarginRate?: number;
  /** 사입(도매꾹) 최소마진. 생략 시 정책값 15% — MOQ×단가만큼 자본·재고가 묶인다. */
  minMarginRateDome?: number;
  /** 개당 절대 이익 하한(원). 기본은 minAbsProfitKrw()(.env SOURCING_MIN_PROFIT_KRW, 없으면 1,000). 수동 실행·검증에서 바꾼다. */
  minProfitKrw?: number;
  /** 이미 본 상품의 이미지들 — 공급사 공통 배너를 가리는 데 쓴다(호출부가 누적해 넘긴다). */
  seenImages?: { no: string; urls: string[] }[];
}

function factsFrom(
  detail: ProductDetail,
  images: { main: string | null; detail: string[] },
  visionSpec: ProductSpec | null = null,
): CopyFacts {
  return {
    visionSpec,
    optionCount: detail.listing?.optionCount ?? 1,
    country: detail.listing?.country ?? "",
    manufacturer: detail.listing?.manufacturer ?? "",
    model: detail.listing?.model ?? null,
    categoryPath: detail.listing?.categoryPath ?? [],
    shipFee: detail.supply?.shipFee ?? null,
    shipBearer: detail.supply?.shipBearer ?? null,
    returnShippingFee: detail.operations?.returnShippingFee ?? null,
    marketTitles: (detail.band?.samples ?? []).map((s) => s.title),
    mainImage: images.main,
    detailImages: images.detail,
  };
}

/**
 * 🔴 **LLM 이 한 번 죽으면 그 실행에서는 다시 부르지 않는다.**
 *    실측(2026-09-03): Ollama 가 `/api/chat` 에 무응답이라 카피 180초 + 밴드검사 180초씩
 *    타임아웃을 기다렸다 — 상품 한 건에 6분이 그냥 날아간다. 죽은 줄 아는데 계속 부르는 것은
 *    "매끄럽게"의 반대다. 한 번 실패하면 그 사실을 한 줄로 남기고 건너뛴다.
 *    러너(runSourcing)와 재생성(rebuildDraft)이 같은 회로 차단기를 쓴다.
 */
function llmGuards(deps: RunDeps): { write: CopyDeps["write"]; doubtBand: RunDeps["doubtBand"] } {
  let llmDead: string | null = null;
  const write: CopyDeps["write"] = async (system, user) => {
    if (llmDead) throw new Error(`LLM 을 건너뜁니다 — ${llmDead}`);
    try {
      return await deps.write(system, user);
    } catch (error) {
      llmDead = error instanceof Error ? error.message : String(error);
      throw error;
    }
  };
  const doubtBand: RunDeps["doubtBand"] = deps.doubtBand
    ? async (title, samples) => {
        if (llmDead) return { suspect: [], failures: [`LLM 을 건너뜁니다 — ${llmDead}`] };
        const r = await deps.doubtBand!(title, samples);
        // doubtBand 는 던지지 않고 failures 로 알린다 — 전부 실패면 LLM 이 죽은 것이다.
        if (r.suspect.length === 0 && r.failures.length > 0) llmDead = r.failures[0];
        return r;
      }
    : undefined;
  return { write, doubtBand };
}

interface CompleteContext {
  db: DatabaseSync;
  /** 저장된 초안(id 가 있다) — 가격·근거는 이것을 쓴다 */
  draft: ProductDraft;
  /** 방금 조회한 상세 — 사실(분류·원산지·제조·배송·이미지 사용권)은 이것을 쓴다 */
  detail: ProductDetail;
  market: "supply" | "dome";
  no: string;
  title: string;
  deps: RunDeps;
  write: CopyDeps["write"];
  doubtBand: RunDeps["doubtBand"];
  /** 같은 실행에서 이미 본 상품의 이미지들 — 공급사 공통 배너를 가리는 데 쓴다 */
  seen: { no: string; urls: string[] }[];
  failures: string[];
  step: RunStep;
}

/**
 * 초안의 꼬리 — **사진 → 사양 판독 → 조각 → 렌더 → 검수 → 기록.**
 * 러너(runSourcing)와 재생성(rebuildDraft)이 이 하나를 쓴다 — 두 경로가 다른 초안을 만들면 검수의 의미가 없다.
 */
async function completeDraft(ctx: CompleteContext): Promise<void> {
  const { db, draft, detail, market, no, title, deps, seen, failures, step } = ctx;
  const short = title.slice(0, 20);

  /**
   * 🔴 사용권이 없으면 사진을 아예 안 싣는다. 공급사가 허락하지 않은 이미지를 쓰면
   *    저작권 문제이고, listing.blockers 가 이미 그 사유로 등록을 막는다.
   */
  let main: string | null = null;
  let pictures: string[] = [];
  let allUrls: string[] = [];
  let imageNote = "이미지 사용권 없음";
  if (detail.listing?.imageReusable) {
    main = detail.listing.image ?? null;
    try {
      const urls = await deps.detailImages(no, market);
      allUrls = urls;
      seen.push({ no, urls });
      const picked = classifyDetailImages(urls, sharedImages(seen));
      pictures = picked.product;
      imageNote = `사진 ${picked.product.length}장(원본 ${urls.length}장)`;
    } catch (error) {
      imageNote = `사진 조회 실패 — ${error instanceof Error ? error.message : String(error)}`;
      failures.push(`${short} — ${imageNote}`);
    }
  }

  /**
   * 🔴 사양 판독 — 사진이 있을 때만(사용권 없는 이미지는 읽지도 않는다). 모델명이 여기서 나와야 등록이 된다.
   *    원본 목록(allUrls) 전부를 넘긴다: 사양표는 대개 파일이 큰 하단 이미지에 있고, 어느 장인지는 비전 모듈이 고른다.
   */
  let visionSpec: ProductSpec | null = null;
  let visionNote = "";
  if (deps.extractSpec && allUrls.length) {
    try {
      const v = await deps.extractSpec(allUrls);
      if (v.ok) {
        visionSpec = v.spec;
        const got = Object.entries(v.spec).filter(([k, val]) => k !== "extra" && typeof val === "string" && val.trim()).map(([k]) => k);
        visionNote = got.length ? ` · 판독 ${got.join("/")}` : " · 판독 0항목";
      } else {
        visionNote = " · 판독 실패";
        failures.push(`${short} — 사양 판독: ${v.reason}`);
      }
    } catch (error) {
      visionNote = " · 판독 실패";
      failures.push(`${short} — 사양 판독: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // 🔴 카피가 실패해도 초안은 산다. 사실 조각만으로도 사람이 검토하고 손으로 쓸 수 있다.
  const built = await buildSections(draft, factsFrom(detail, { main, detail: pictures }, visionSpec), {
    write: ctx.write,
  });
  if (built.sections.length) saveSections(db, draft.id, built.sections);
  if (built.reason) failures.push(`${short} — ${built.reason}`);

  const withSections: ProductDraft = { ...draft, sections: built.sections };
  const rendered = renderDraft(withSections);
  step.draft = withSections;
  step.missing = rendered.missing;

  /**
   * 🔴 **재료가 갖춰진 것과 팔 만한 것은 다르다.** 여기서 검수까지 돌려야 한 줄이 완성된다.
   *    방금 조회한 값이 캐시에 있으므로 재조회 비용은 크지 않다.
   *    검수를 뺐을 때 실측(2026-09-03): "등록 준비 완료" 2건의 마진이 -13.3%(역마진)와
   *    +72%(리뷰 0건 짝이라 아무도 안 사는 값)였다 — 그대로 올렸으면 둘 다 손해다.
   */
  try {
    const review = await reviewDraft(withSections, {
      fetchSupply: async (supplyNo, source) => {
        const m = source === "도매매" ? "supply" : "dome";
        const r = await deps.supplyDetail(supplyNo, m);
        if (!r.ok) throw new Error(r.reason);
        // 🔴 원가 단일 기준(lib/margin.ts purchaseCost) — 초안 원가(supply.price)와 같은 함수라야 "원가가 변했다"를 제대로 잰다.
        //    못 정하면 비교를 못 한 것이다 — 조용히 넘기지 않고 실행 요약에 올린다.
        const bought = purchaseCost(r.data, m);
        if (!bought.ok) failures.push(`${short} — 검수: 원가 비교 불가 — ${bought.reason}`);
        const ship = shippingCostForSale(r.data, m, deps.outboundShippingFee ?? 3_000);
        if (!ship.ok) failures.push(`${short} — 검수: ${ship.reason}`);
        return {
          alive: r.data.inventory > 0,
          price: bought.ok ? bought.cost : null,
          shipFee: ship.ok ? ship.fee : null,
          shipBearer: ship.ok ? ship.bearer : null,
        };
      },
      fetchMarket: async (t, anchor) => {
        const r = await deps.searchMarket(t, anchor);
        if (!r.ok) return null;
        const rows = r.data.items
          .filter((i) => i.price > 0)
          .map((i) => ({
            name: i.title, price: i.price, source: r.data.source, link: i.link,
            rating: i.rating ?? null, reviewCount: i.reviewCount ?? null,
          }));
        const { confirmed, band } = classifyMarket(t, rows, 0, anchor);
        if (confirmed) return { median: confirmed.row.price, sampleN: 1 };
        return band ? { median: band.median, sampleN: band.samples.length } : null;
      },
      doubtBand: ctx.doubtBand,
      now: deps.now,
    });
    step.review = review;
    // 🔴 검수가 "확인 못 함"으로 남긴 것을 러너 요약으로 올린다. 검수는 조회 실패를
    //    삼키도록 설계돼 있어서(죽지 않게) 여기서 안 올리면 조용히 사라진다.
    for (const f of review.now.failures) failures.push(`${short} — 검수: ${f}`);
    // 🔴 검수 결과를 초안에 기록한다. 다음에 열었을 때 왜 그런지 알 수 있어야 한다.
    recordReview(db, draft.id, review.verdict === "drop" ? "dropped" : "ai_reviewed", reviewNote(review));
  } catch (error) {
    failures.push(`${short} — 검수 실패: ${error instanceof Error ? error.message : String(error)}`);
  }

  const blocked = step.review?.verdict === "drop";
  step.ok = rendered.missing.length === 0 && !blocked;
  const verdictWord = blocked ? "검수가 접었습니다" : step.review?.verdict === "fix" ? "사람이 볼 것 있음" : "검수 통과";
  step.note = `${imageNote}${visionNote} · 조각 ${built.sections.length}개 · 근거 ${draft.priceBasis} · ${verdictWord}${rendered.missing.length ? ` · 부족 ${rendered.missing.length}건` : ""}`;
}

/**
 * 법무 판정 — SKU 상세(app/api/v2/sourcing/skus/[origin]/[no])·쿠팡 등록(app/api/products/create)과 같은 함수·같은 입력
 * (lib/legalGate.ts judge: 상품명·분류 경로·원산지·키워드). 막아야 하면 사유, 아니면 null.
 * 🔴 규칙표를 못 읽으면 판정을 못 한 것이라 막는다(법무는 모르면 통과가 아니다).
 */
function legalStop(
  detail: ProductDetail,
  keyword: string,
  judgeFn: (input: GateInput) => GateVerdict,
): { unreadable: boolean; note: string } | null {
  const legal = judgeFn({
    name: detail.title,
    categoryPath: detail.listing?.categoryPath ?? [],
    origin: detail.listing?.country ?? null,
    keyword,
  });
  if (legal.reason) return { unreadable: true, note: `초안 안 만듦 — 법무 판정 불가: ${legal.reason}` };
  if (!isBlocked(legal)) return null;
  const why = legal.hits.filter((h) => h.level === "BLOCK").map((h) => `${h.label}(${h.matchedOn}) — ${h.action}`).join(" / ");
  return { unreadable: false, note: `초안 안 만듦 — 법무 차단: ${why}` };
}

/**
 * 상표 판독(lib/trademark.ts) — 상품명만(이 시점엔 사진 글자가 없다). 등록(create)·등록 준비·검수 목록과 같은 사전·같은 판정.
 * block = 브랜드 + 모조품 표기 → 초안을 만들지 않는 사유 · flag = 브랜드(확인 대상) → 초안은 만들고 알림.
 * 사전을 못 읽으면 막지 않고 failures 에 알린다 — 등록 단계가 판정 불가로 막는다(소싱 전체를 멈출 일은 아니다).
 */
function trademarkStop(detail: ProductDetail, failures: string[]): { block: string | null; flag: string | null } {
  const book = trademarkBook();
  if (!book) {
    failures.push(`${detail.title.slice(0, 20)} — 상표 사전(brands.json)을 읽지 못해 상표 판독 없이 진행 · 등록 단계에서 막힙니다`);
    return { block: null, flag: null };
  }
  const v = judgeTrademark(book, { titles: [detail.title] });
  const blocked = v.hits.filter((h) => h.level === "BLOCK");
  if (blocked.length) return { block: `초안 안 만듦 — 상표 차단: ${blocked.map((h) => `${h.brand}(${h.why.split(" — ")[0]})`).join(" / ")}`, flag: null };
  const gates = v.hits.filter((h) => h.level === "GATE");
  return { block: null, flag: gates.length ? `상표 의심 ${gates.map((h) => h.brand).join(", ")} — 등록 전 확인` : null };
}

/**
 * 초안 근거(evidence.keywordReasons)에 복사할 그 키워드의 사유 카드 — 5단계 적중률 추적용(옵션 필드).
 * 읽기는 lib/db.ts readKeywordReasons 한 곳(키워드 표·상세·보고와 같은 규칙). 기록이 손상됐으면 초안은 살리고 사유를 failures 에 올린다 —
 * 빈 배열을 실으면 "그때 사유가 없었다"로 읽힌다.
 */
function draftReasons(db: DatabaseSync, keyword: string, failures: string[]): KeywordReason[] | undefined {
  const stored = readKeywordReasons(db, [keyword]).get(keyword);
  if (stored?.ok) return stored.reasons;
  failures.push(`${keyword} — 초안에 추천 사유를 싣지 못함: ${stored ? stored.reason : "조회 결과 없음"}`);
  return undefined;
}

/**
 * 공급사 최소 재판매가 위반 — 판매가 근거(동일상품가, 없으면 예측 중앙가 = saleDecision.price)가 그보다 낮으면 사유.
 * 판정(lib/margin.ts judgeSale)도 같은 규칙으로 비추천을 내지만 사람이 고른 초안(draftOne)은 비추천을 막지 않는다 —
 * 재판매가는 규정이라 풀 수 없어 여기서 따로 막는다. 판매가 미상이면 초안가가 최소마진가·재판매가 하한(suggestedPrice floor)이라 위반이 없다.
 */
function resaleViolation(detail: ProductDetail): string | null {
  const resale = detail.operations?.resaleMinimum ?? null;
  const price = detail.saleDecision.price;
  if (resale == null || price == null || price >= resale) return null;
  const word = detail.saleDecision.basis === "same" ? "동일상품가" : "같은 종류 시세 평균";
  return `초안 안 만듦 — 공급사 최소 재판매가 ${resale.toLocaleString("ko-KR")}원 > ${word} ${price.toLocaleString("ko-KR")}원`;
}

/**
 * 쿠팡 실시간 검색을 봐도 판정이 바뀌지 않는 후보인가 — 그러면 쿠팡을 열지 않는다(쿠팡 차단 2026-10-20).
 * 쿠팡 결과가 하는 일은 둘뿐이다(lib/productResolve.ts resolveProductDetail · lib/margin.ts lowestSame):
 *   동일상품 최저가 후보를 하나 더 얹는다(최저가는 내려가기만 한다) · 짝이 없던 상품에 짝을 만든다.
 * 그래서 바뀌지 않는 경우 =
 *   - 최소마진가가 없음(원가 미확인 판단 보류 · 수수료+마진이 100% 초과 비추천) — 쿠팡 가격과 무관
 *   - 이미 동일상품 기준 비추천 — 쿠팡이 최저가를 더 낮춰도 비추천
 * 같은 종류 시세(predicted)·판매가 미상(unknown)은 쿠팡 짝이 생기면 판정이 바뀔 수 있어 쿠팡을 본다.
 */
export function coupangCannotChange(detail: ProductDetail): boolean {
  const s = detail.saleDecision;
  if (s.minMarginPrice == null && (s.judgement === "판단 보류" || s.judgement === "비추천")) return true;
  return s.basis === "same" && s.judgement === "비추천";
}

/**
 * @param judgeFn 법무 판정 — 시험에서 규칙표 파일(사용자 데이터 경로) 없이 주입한다(draftOne 과 같다)
 */
export async function runSourcing(
  db: DatabaseSync,
  input: RunInput,
  deps: RunDeps,
  judgeFn: (input: GateInput) => GateVerdict = legalJudge,
): Promise<RunResult> {
  const keyword = input.keyword;
  const take = input.take ?? 3;
  const seen = [...(input.seenImages ?? [])];
  const steps: RunStep[] = [];
  const failures: string[] = [];
  const held: string[] = [];

  const { write: guardedWrite, doubtBand: guardedDoubt } = llmGuards(deps);
  // 광고 전환율 가정(settings.adCvr) — 추천가의 '광고 집행 시' 시나리오에만 쓴다(마진 미차감, lib/pricing.ts)
  const adCvr = readSettings().adCvr ?? null;

  const list = await resolveProducts(
    db,
    { keyword, limit: 60, minMarginRate: input.minMarginRate ?? 0 },
    deps,
  );
  if (!list.ok) {
    return { keyword, scanned: 0, opened: 0, drafted: 0, ready: 0, dropped: 0, steps, failures: [list.reason], held };
  }

  let opened = 0;
  let draftedHere = 0;
  let tried = 0;
  const maxTries = Math.max(take, take * OPEN_MULTIPLIER);
  /**
   * 🔴 같은 제목의 초안은 한 번만 만든다. 실측(2026-09-06 자동 실행): 같은 공급사 상품이 번호만 다르게 두 번 올라와
   *    "캠핑한상 접이식 테이블"·"월드온 A4 화일"이 각각 두 초안이 됐다 — 사람이 같은 것을 두 번 검토한다.
   *    이미 살아 있는 초안(draft·ai_reviewed·approved)의 제목도 같은 잣대로 본다(다른 키워드로 또 잡히는 경우).
   */
  const normTitle = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  const liveTitles = new Set(
    (db.prepare("SELECT title FROM product_draft WHERE status IN ('draft','ai_reviewed','approved')").all() as { title: string }[]).map((r) => normTitle(r.title)),
  );
  for (const row of list.data) {
    if (draftedHere >= take || tried >= maxTries) break;
    if (liveTitles.has(normTitle(row.title))) {
      steps.push({ title: row.title, no: row.id.split(":")[1] ?? "", ok: false, note: "같은 제목의 초안이 이미 있습니다 — 건너뜀", draft: null, missing: [], review: null });
      continue;
    }
    tried += 1;
    const [origin, no] = row.id.split(":");
    const market = origin === "supply" ? "supply" : "dome";
    const step: RunStep = { title: row.title, no, ok: false, note: "", draft: null, missing: [], review: null };
    steps.push(step);

    const detailInput = {
      keyword,
      origin: origin as "supply" | "dome",
      no,
      minMarginRate: input.minMarginRate ?? PRODUCT_MARGIN_POLICY.minimum,
      minMarginRateDome: input.minMarginRateDome ?? PRODUCT_MARGIN_POLICY.minimumDome,
      adCvr,
    };
    // 🔴 쿠팡은 끝까지 남은 후보만 본다(대표님 2026-10-20) — 먼저 쿠팡 없이 판정하고(법무·상표·판정), 쿠팡 결과로 판정이 바뀔 수 있을 때만
    //    아래에서 쿠팡을 붙여 다시 판정한다. 상품마다 쿠팡을 열던 때(하루 ~96건 + 재시도) 쿠팡이 이 Chrome 을 막아 10-18 부터 초안이 0~1건이 됐다.
    //    나머지 조회(도매 상세·시세·판매처)는 캐시라 두 번째 판정에 다시 나가지 않는다.
    let detail = await resolveProductDetail(db, detailInput, { ...deps, searchCoupangLive: undefined });
    if (!detail.ok) {
      step.note = `상세 조회 실패 — ${detail.reason}`;
      continue;
    }
    opened += 1;

    // 🔴 법무 — 키워드 단위(recommendKeywords)만 보면 상품명·분류 경로·원산지로 걸리는 상품이 초안까지 간다.
    //    draftOne·SKU 상세와 같은 판정으로 저장 전에 막는다. 차단은 판정이라 held, 규칙표를 못 읽은 것은 실패라 failures 에 싣고
    //    이 실행을 멈춘다 — 남은 후보도 판정할 수 없는데 상세·시세 비용만 쓴다.
    const legal = legalStop(detail.data, keyword, judgeFn);
    if (legal) {
      step.note = legal.note;
      if (legal.unreadable) {
        failures.push(`${row.title.slice(0, 20)} — ${step.note} · 남은 후보를 멈춤`);
        break;
      }
      held.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    // 🔴 상표 — 브랜드 + 모조품 표기(정품 공장·미러급·~st …)는 초안을 만들지 않는다(held). 브랜드만 있으면 초안은 만들고 '상표 의심'으로 표시 —
    //    등록 단계에서 사람이 이유를 적어야 한다(app/api/products/create). 사진 글자·로고는 이 시점에 없다 — 검수 목록·등록이 다시 본다.
    const tm = trademarkStop(detail.data, failures);
    if (tm.block) {
      step.note = tm.block;
      held.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    // 쿠팡을 봐야 판정이 바뀔 수 있는 후보만 쿠팡을 붙여 다시 판정한다(위 첫 판정 주석)
    if (deps.searchCoupangLive && !coupangCannotChange(detail.data)) {
      const withCoupang = await resolveProductDetail(db, detailInput, deps);
      if (!withCoupang.ok) {
        step.note = `상세 조회 실패 — ${withCoupang.reason}`;
        continue;
      }
      detail = withCoupang;
    }

    // 🔴 공급사 최소 재판매가 — 판매가 근거(동일상품가·예측가)가 그보다 낮으면 그 값으로는 공급사 규정 위반이다.
    //    판정이지 실패가 아니다 — held 로 센다.
    const resale = resaleViolation(detail.data);
    if (resale) {
      step.note = resale;
      held.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    // 🔴 초안의 시각도 실행의 시계(deps.now)를 따른다 — 검수·시도 기록·승인 대기함 출력이 같은 "오늘"을 봐야 한다.
    // 추천 판매가(lib/pricing.ts)를 초안 가격·마진율·근거에 싣는다 — 아래 마진·이익 게이트도 추천가 기준으로 본다
    const draft = applyPriceRecommendation(draftFrom(detail.data, keyword, deps.now ?? (() => new Date()), draftReasons(db, keyword, failures)), detail.data.pricing);
    if (!draft) {
      // 판매가 미상(짝 유무 무관)은 최소마진가 임시 초안이 나오므로 여기 오지 않는다 — 남는 것은 매입처·원가가 없는 경우뿐이다
      step.note = "초안 불가 — 살 곳이나 팔 값이 없습니다";
      failures.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    // 🔴 자동은 "추천"만 초안으로 올린다(대표님 2026-09-24). 비추천(판매가 < 최소마진가)·판단 보류(판매가 미상·원가 미확인)는
    //    사람이 SKU 화면의 [등록 준비]로 직접 만든다 — 판정은 lib/margin.ts judgeSale 한 곳(productResolve saleDecision).
    //    실패가 아니라 판정이다 — failures 가 아니라 held 로 센다(매일 소싱 보고의 실패 수를 부풀리지 않는다).
    // 🔴 쿠팡 실시간 검색을 못 했으면 쿠팡 같은 상품 가격을 모르는 것이다 — 초안을 만들지 않는다(대표님 2026-10-18)
    if (detail.data.coupangCheck && !detail.data.coupangCheck.ok) {
      step.note = `초안 안 만듦 — 쿠팡 실시간 검색 실패: ${detail.data.coupangCheck.reason}`;
      held.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }
    if (detail.data.saleDecision.judgement !== "추천") {
      step.note = `초안 안 만듦 — ${detail.data.saleDecision.judgement}: ${detail.data.saleDecision.reason}`;
      held.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    // 🔴 판매 방식별 최소마진 — 위탁 10% · 사입 15%(대표님 2026-09-21). 확정 짝이 있으면 그 마진율,
    //    없으면 추천가 마진율로 본다. 비율 게이트가 없으면 절대 이익 하한만 넘은 얇은 후보가 초안까지 간다.
    //    호출자가 기준을 넘겼으면 그 값을 쓴다(검증·탐색에서 0 이나 음수로 풀 수 있게), 아니면 정책값.
    const originFloor =
      origin === "dome"
        ? (input.minMarginRateDome ?? minMarginRateFor("dome"))
        : (input.minMarginRate ?? minMarginRateFor("supply"));
    const draftMarginRate = draft.marginRate;
    if (draftMarginRate != null && draftMarginRate < originFloor) {
      step.note = `초안 안 만듦 — 마진 ${(draftMarginRate * 100).toFixed(1)}% < ${origin === "dome" ? "사입" : "위탁"} 최소 ${Math.round(originFloor * 100)}% (판매 ${draft.price.mid.toLocaleString("ko-KR")}원 · 매입 ${draft.supplyCost.toLocaleString("ko-KR")}원)`;
      failures.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    // 🔴 절대 이익 하한 — 비율이 아니라 원이다. 여기서 막아야 사진·판독·문장에 시간을 안 쓴다.
    const profit = unitProfit(detail.data, draft);
    const floorKrw = input.minProfitKrw ?? minAbsProfitKrw();
    if (profit < floorKrw) {
      step.note = `초안 안 만듦 — 개당 이익 ${Math.round(profit).toLocaleString("ko-KR")}원 < 하한 ${floorKrw.toLocaleString("ko-KR")}원 (판매 ${draft.price.mid.toLocaleString("ko-KR")}원 · 매입 ${draft.supplyCost.toLocaleString("ko-KR")}원 배송비 포함)`;
      failures.push(`${row.title.slice(0, 20)} — ${step.note}`);
      continue;
    }

    const saved = saveDraft(db, draft);
    if (!saved.saved) {
      step.note = `저장 안 됨 — ${saved.reason}`;
      continue;
    }
    draftedHere += 1;
    liveTitles.add(normTitle(draft.title));

    await completeDraft({
      db, draft, detail: detail.data, market, no, title: row.title, deps,
      write: guardedWrite, doubtBand: guardedDoubt, seen, failures, step,
    });
    if (tm.flag) step.note = `${step.note} · ${tm.flag}`;
  }

  return {
    keyword,
    scanned: list.data.length,
    opened,
    drafted: steps.filter((s) => s.draft).length,
    ready: steps.filter((s) => s.ok).length,
    dropped: steps.filter((s) => s.review?.verdict === "drop").length,
    steps,
    failures,
    held,
  };
}


/**
 * **키워드 점수화 → 상위권** — 대표님 2026-09-21: "데이터 수집된거에서 점수화해서 상위권 뽑는 느낌".
 *
 * 풀 = 최신 스냅샷 중 **큐레이션 범위**(발굴 시드가 seed_universe active=1)의 키워드만.
 *   옛 부분일치 시드로 쌓인 행(출산/유아동 등)이나 꺼진 시장의 행은 여기서 빠진다.
 * 점수 = lib/grade.ts gradeKeyword 그대로(화면 lib/keywordResolve.ts 와 같은 산식 — 상품 마진·매입가는 없다).
 * 신뢰도 = 그 채점의 evidence.coverage(확인된 성분 가중치 비율). 기준 미만은 버리지 않고 "확인 대기"로 따로 낸다.
 * 쿼터 = 같은 "상위 › 중위"(쿠팡 depth1·2)에서 최대 KEYWORD_POLICY.maxPerMidCategory — 한 분야 몰림 방지.
 *
 * 🔴 저장된 분류(keyword_category)를 **1순위**로 쓴다. 접미사 규칙만으로는 턱없이 모자랐다 —
 *    실측(2026-09-03, 최신 스냅샷 상위 60건): 규칙 게이트가 막은 것은 **3건뿐**이었고
 *    "고양이의날 · 장염증상 · 포메라니안 · 식자재마트 · 닭도리탕"이 그대로 남았다.
 *    is_product·sourcing_fit 을 함께 쓰면 상위 25건 중 비상품이 "속눈썹연장" 정도로 줄었다
 *    (**약 92%**). 규칙은 그 위에 얹어 분류가 놓친 **접미사가 결정적인** 서비스·장소를 더 거른다.
 *
 * 🔴 **규칙이 다 잡지는 못한다.** "속눈썹연장"은 SERVICE_SUFFIX 가 일부러 놓친 것이다 —
 *    "연장"을 넣으면 물호스연장·수도꼭지연장 같은 진짜 부품이 함께 죽는다(grade.ts 주석 참조).
 *    남는 오분류는 사전에 잡으려 하지 않는다. 도매에 그 상품이 없으면 목록이 0건이라
 *    상세를 안 열고 넘어간다 — 비용은 도매 검색 1회다.
 *
 * 🔴 **키워드 분류 경로(keyword_category.cat_path)는 믿지 않는다.** 같은 실측에서 세탁세제→"김치통",
 *    리모와캐리어→"반려동물 이동용품", 루메나무선선풍기→"바인더" 로 나왔다.
 *    상위·중위는 LLM 분류가 아니라 lib/db.ts keywordLineageSql 한 식으로 읽는다 —
 *    쿠팡 판정(카테고리 추천 경로 depth1·2) → 키워드 자신인 시드의 계보 → 없으면 분류 대기(NULL).
 *    쿠팡 판정 경로가 켜진 큐레이션 밖·제외 하위면 scope_blocked 로 추천에서 뺀다(법무 차단과 같은 방식).
 *    쿼터: 분류 대기(top NULL)는 키워드마다 따로 센다 — 한 묶음 3개 상한으로 숨기지 않는다(Rust keywords.rs recommend 와 같은 식).
 */
export type RecommendLane = "auto" | "screen";
export type RecommendVerdict = "통과" | "확인 대기";

export interface RecommendFilters {
  /** 월검색량 하한·상한 — 저장된 풀(정책 창) 안에서 더 좁힐 때만 쓴다 */
  minMonthlyQc?: number;
  maxMonthlyQc?: number;
  /** 도매 매물 수 하한. 미확인(null)은 이 조건이 오면 빠진다 */
  minSupplyCount?: number;
  /** 근거 비율 하한 — 레인 기준 위에 더 얹는다 */
  minCoverage?: number;
  topCategory?: string;
  midCategory?: string;
  verdict?: RecommendVerdict;
  /** 키워드 부분일치 */
  keywordLike?: string;
}

export interface RecommendInput {
  /** 판정별 최대 행 수(통과 limit + 확인 대기 limit) */
  limit?: number;
  /** auto = 자동 초안(신뢰도 ≥ autoDraftConfidence) · screen = 화면 추천(신뢰도 ≥ minConfidence) */
  lane: RecommendLane;
  /** 이미 돌린 키워드는 건너뛴다 */
  exclude?: string[];
  /** 읽을 스냅샷. 없으면 keyword_daily 의 최신 날짜 — 화면이 머리에 띄우는 그 날짜와 같다. */
  snapshotDate?: string;
  /** 조건검색. 전부 SQL 에서 건다(전량 읽고 자바스크립트로 거르지 않는다). */
  filters?: RecommendFilters;
}

/** 채점 성분 요약 — 점수가 어디서 나왔는지. gradeKeyword 의 Component 에서 화면이 읽는 만큼만 남긴다. */
export interface ScoreComponent {
  key: string;
  label: string;
  /** 0~1 정규화 점수. null = 미확인 → 분모에서 빠진다(근거 비율이 그만큼 내려간다) */
  value: number | null;
  weight: number;
  /** 원본 수치 그대로 */
  raw: string;
  /** 이전 저장분에는 없을 수 있다. 새로운 채점은 당시 출처·산식을 함께 저장한다. */
  source?: string;
  formula?: string;
}

export interface KeywordRecommendation {
  keyword: string;
  score: number;
  /** gradeKeyword evidence.coverage — 확인된 성분 가중치 ÷ 전체 가중치 */
  coverage: number;
  /** 상위 — 쿠팡 카테고리 추천 경로의 depth1, 예측이 없으면 발굴 시드의 쿠팡 depth1. 사용자 추가 시드면 null */
  top: string | null;
  /** 중위 — 같은 출처의 depth2(쿼터 단위). 사용자 추가 시드면 null */
  mid: string | null;
  verdict: RecommendVerdict;
  /** 판정 사유 한 줄 — 근거 비율과 비어 있는 성분 */
  reason: string;
  /** 채점 당시 월검색량 — 조건검색의 정렬·필터 축 */
  monthlyQc: number;
  /** 채점 당시 도매 매물 수. null = 미확인 */
  supplyCount: number | null;
  /** 이 점수를 만든 성분 전량(저장 시점 값) */
  components: ScoreComponent[];
  /** 사유 카드(keyword_score.reasons). 옛 채점 행(NULL)은 빈 배열 */
  reasons: KeywordReason[];
}

export interface RecommendResult {
  /** 통과(점수순·쿼터·limit) 뒤에 확인 대기(같은 규칙) */
  rows: KeywordRecommendation[];
  /** 읽은 스냅샷. 저장분도 수집분도 없으면 null */
  snapshotDate: string | null;
  /** 그 스냅샷을 채점한 시각. 아직 채점 전이면 null */
  scoredAt: string | null;
  /**
   * 행이 비어 있는 **이유**. 정상적으로 읽었는데 조건에 맞는 것이 없으면 null 이다 —
   * "아직 채점 전"과 "조건에 맞는 키워드 없음"을 화면이 구별해야 한다.
   */
  reason: string | null;
  /** 저장된 채점 중 조건검색 전 후보 수(법무 차단·범위 제외·exclude 제외) */
  poolSize: number;
  /**
   * 쿼터·limit 적용 전 판정별 수(조건검색 적용 후).
   * legalExcluded = 키워드 자체가 법무(BLOCK·GATE·CERT)에 걸려 뺀 수.
   * scopeExcluded = 쿠팡 예측 실제 카테고리가 켜진 큐레이션 밖이거나 제외 하위라 뺀 수(법무 차단분은 legalExcluded 에만 센다).
   * unclassified = 상품성 분류(LLM)를 아직 못 받아 풀에 못 들어온 수 — 0건일 때 "후보가 없다"와 구별해야 한다.
   */
  totals: { passed: number; pending: number; legalExcluded: number; scopeExcluded: number; unclassified: number };
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

/** 레인별 근거 비율 기준 — 판정 규칙은 여기 한 줄뿐이다. */
function laneThreshold(lane: RecommendLane): number {
  return lane === "auto" ? KEYWORD_POLICY.autoDraftConfidence : KEYWORD_POLICY.minConfidence;
}

export function judgeCoverage(
  lane: RecommendLane,
  coverage: number,
  unknown: string[],
): { verdict: RecommendVerdict; reason: string } {
  const threshold = laneThreshold(lane);
  const passed = coverage >= threshold;
  return {
    verdict: passed ? "통과" : "확인 대기",
    reason:
      `근거 ${pct(coverage)} ${passed ? "≥" : "<"} 기준 ${pct(threshold)}(${lane})` +
      (unknown.length ? ` — 미확인: ${unknown.join("·")}` : " — 전 성분 확인"),
  };
}

/**
 * 추천 풀 밖으로 빼는 이유 — 채점(scoreKeywordSnapshot)과 검색 행(lib/keywordLookup.ts)과 Rust #10 이 **같은 규칙**을 쓴다.
 *   scope      = 발굴 시드가 꺼진 수집 시장의 것(seed_universe.active=0) — 수집 범위 밖. 시드가 없는 키워드(직접 검색·직접 추가)는 해당 없음
 *   outOfRange = 월 검색이 풀 창(KEYWORD_POLICY.intakeMinMonthlyQc~maxMonthlyQc) 밖이거나 광고 클릭 0
 *   nonProduct = 상품성 분류가 비상품(is_product=0)·소싱 부적합(sourcing_fit=0), 또는 검색어 형태 규칙(서비스·장소·정보탐색)
 *   legal      = 키워드 자체가 법무 차단(keywordLegalBlock — BLOCK·GATE·CERT, 시장 보정 반영)
 *   noSupply   = 도매 매물 0건으로 **확인됨**(null 은 미확인이라 풀에 남는다)
 *   hardGate   = 등급 하드 게이트(gradeKeyword blocked — 성인 등)
 */
export type PoolExclusionKind = "scope" | "legal" | "nonProduct" | "hardGate" | "noSupply" | "outOfRange";

export interface PoolExclusionInput {
  keyword: string;
  /** 발굴 시드(keyword_daily.seed)의 seed_universe.active — true 켜짐 · false 꺼짐 · null 시드 없음(직접 검색·직접 추가·계보 밖) */
  seedActive: boolean | null;
  /** 월 검색량(keyword_daily.total_qc). null 이면 창 밖으로 본다 */
  monthlyQc: number | null;
  /** 광고 클릭 합(모바일+PC). null 은 0 으로 본다(풀 SQL 의 COALESCE 와 같다) */
  clicks: number | null;
  /** keyword_category.is_product · sourcing_fit(1/0). null = 분류 없음 — **제외가 아니다**(호출부가 "분류 대기"로 말한다) */
  isProduct: number | null;
  sourcingFit: number | null;
  /** keyword_category.product_note — 비상품 사유 꼬리. 없으면 null */
  productNote: string | null;
  /** 발굴 시드 경로(seed_universe.path) — 법무 시장 보정(ignoreRules)을 찾는 열쇠 */
  seedPath: string | null;
  /** 도매 매물 수(supply_daily market='supply' 최신). null = 미확인 */
  supplyCount: number | null;
  /** gradeKeyword(…, sourcingFit: true).blocked — 채점과 같은 입력으로 잰 하드 게이트. 없으면 null */
  hardGate: string | null;
}

const SHAPE_LABEL: Record<"service" | "place" | "research", string> = {
  service: "서비스·용역",
  place: "장소",
  research: "정보 탐색",
};

/**
 * 추천 풀 진입 판정 — 걸리면 `{ kind, reason }`, 풀 안이면 null. 순서가 규칙이다(처음 걸린 것 하나).
 * 🔴 분류 없음(isProduct·sourcingFit null)은 여기서 빼지 않는다 — 채점 SQL 은 풀에 안 넣고 unclassified 로 세며,
 *    검색 행은 "분류 대기"로 말한다. 나머지 조건(형태·법무·매물·게이트)은 분류와 무관하게 본다.
 */
export function poolExclusion(
  input: PoolExclusionInput,
  judgeFn: CuratedJudge = legalJudge,
): { kind: PoolExclusionKind; reason: string } | null {
  // 수집 범위 밖이면 나머지 판정이 의미 없다 — 가장 먼저 본다(채점 SQL 의 seed_universe.active = 1 조인과 같은 조건)
  if (input.seedActive === false) return { kind: "scope", reason: "꺼진 수집 시장의 시드 — 수집 범위 밖" };
  const qc = input.monthlyQc;
  if (qc == null || qc < KEYWORD_POLICY.intakeMinMonthlyQc || qc > KEYWORD_POLICY.maxMonthlyQc) {
    return {
      kind: "outOfRange",
      reason:
        qc == null
          ? "월 검색량 미확인"
          : `월 검색 ${qc.toLocaleString("ko-KR")}회 — 추천 풀 창(${KEYWORD_POLICY.intakeMinMonthlyQc.toLocaleString("ko-KR")}~${KEYWORD_POLICY.maxMonthlyQc.toLocaleString("ko-KR")}회) 밖`,
    };
  }
  if ((input.clicks ?? 0) <= 0) return { kind: "outOfRange", reason: "광고 클릭 0 — 탐색 키워드 범위 밖(정보성 의심)" };
  const note = input.productNote ? ` — ${input.productNote}` : "";
  if (input.isProduct === 0) return { kind: "nonProduct", reason: `비상품 판정${note}` };
  if (input.sourcingFit === 0) return { kind: "nonProduct", reason: `소싱 부적합 판정${note}` };
  // 분류가 놓친 서비스·장소·정보탐색을 규칙이 한 번 더 거른다.
  const shape = keywordShape(input.keyword);
  if (shape) return { kind: "nonProduct", reason: `${SHAPE_LABEL[shape]} 검색어 — 상품을 등록할 말이 아닙니다` };
  // 카테고리를 걸러도 그 아래 키워드 자체가 인증 품목일 수 있다(보조배터리·EMS마사지기) — 트리와 같은 수준으로 뺀다.
  const block = keywordLegalBlock(input.keyword, input.seedPath, judgeFn);
  if (block) return { kind: "legal", reason: `${block.label}: ${block.action}` };
  // 도매 매물이 0건으로 **확인된** 키워드는 뺀다 — 아무리 좋아도 팔 물건이 없다. (null 은 미확인이라 남긴다)
  if (input.supplyCount === 0) return { kind: "noSupply", reason: "도매 매물 0건 — 팔 물건이 없습니다" };
  if (input.hardGate) return { kind: "hardGate", reason: input.hardGate };
  return null;
}

/** 저장 표에 들어가는 키워드 한 줄 — 레인 둘의 판정을 함께 굳힌다(읽을 때 다시 재지 않는다). */
export interface KeywordScoreRow {
  keyword: string;
  score: number;
  coverage: number;
  top: string | null;
  mid: string | null;
  monthlyQc: number;
  supplyCount: number | null;
  verdictAuto: RecommendVerdict;
  verdictScreen: RecommendVerdict;
  reasonAuto: string;
  reasonScreen: string;
  components: ScoreComponent[];
  /** "왜 지금 추천하나" 사유 카드(lib/keywordSignals.ts buildReasons — 계약 순서) → keyword_score.reasons */
  reasons: KeywordReason[];
}

export interface KeywordScoreSnapshot {
  snapshotDate: string;
  /** 채점을 마친 키워드 */
  rows: KeywordScoreRow[];
  /** 키워드 자체가 법무에 걸려 뺀 것 — 수를 숨기지 않으려고 사유와 함께 남긴다 */
  legal: { keyword: string; reason: string }[];
  /** 상품성 분류를 아직 못 받아 풀에 못 들어온 수 */
  unclassified: number;
}

/** 채점 풀 SQL 한 줄 — scoreKeywordSnapshot·poolKeywords 가 같은 행을 읽는다 */
interface PoolRow {
  keyword: string;
  snapshot_date: string;
  total_qc: number;
  depth: number | null;
  clicks: number;
  bid1: number | null;
  bid3: number | null;
  news_share: number | null;
  adult: number | null;
  is_product: number | null;
  sourcing_fit: number | null;
  seed_active: number;
  top: string | null;
  mid: string | null;
  seed_path: string | null;
  supply_count: number | null;
  supply_date: string | null;
}

// 🔴 JOIN 의 seed_universe.active = 1 과 WHERE 의 검색량 창·상품성 분류·광고 클릭은 poolExclusion 의 scope(꺼진 시드)·outOfRange·
//    nonProduct(분류) 조건을 **SQL 로 먼저 좁힌 것**이다
//    (스냅샷 전량을 JS 로 올리지 않으려고). 조건을 바꾸면 poolExclusion 과 같이 바꾼다 — 호출부 루프가 같은 함수로 다시 확인한다.
function readPoolRows(db: DatabaseSync, snapshotDate: string): PoolRow[] {
  return db
    .prepare(
      `SELECT d.keyword AS keyword, d.snapshot_date, d.total_qc AS total_qc, d.pl_avg_depth AS depth,
              (COALESCE(d.mobile_clk, 0) + COALESCE(d.pc_clk, 0)) AS clicks,
              d.bid1 AS bid1, d.bid3 AS bid3, c.news_share AS news_share, c.adult AS adult,
              c.is_product AS is_product, c.sourcing_fit AS sourcing_fit, su.active AS seed_active,
              su.cat1 AS top, su.cat2 AS mid, su.path AS seed_path,
              (SELECT s.supply_count FROM supply_daily s
                WHERE s.keyword = d.keyword AND s.market = 'supply' AND s.snapshot_date <= d.snapshot_date
                ORDER BY s.snapshot_date DESC LIMIT 1) AS supply_count,
              (SELECT MAX(s.snapshot_date) FROM supply_daily s
                WHERE s.keyword = d.keyword AND s.market = 'supply' AND s.snapshot_date <= d.snapshot_date) AS supply_date
         FROM keyword_daily d
         JOIN seed_universe su ON su.seed = d.seed AND su.active = 1
         JOIN keyword_category c ON c.keyword = d.keyword
        WHERE d.snapshot_date = ?
          AND d.total_qc BETWEEN ? AND ?
          AND c.is_product = 1
          AND c.sourcing_fit = 1
          AND (COALESCE(d.mobile_clk, 0) + COALESCE(d.pc_clk, 0)) > 0
        ORDER BY d.total_qc DESC`,
    )
    .all(snapshotDate, KEYWORD_POLICY.intakeMinMonthlyQc, KEYWORD_POLICY.maxMonthlyQc) as unknown as PoolRow[];
}

/** 풀 행의 gradeKeyword 입력 — 채점과 풀 판정(하드 게이트)이 같은 입력을 쓴다 */
function gradeInputOf(row: PoolRow, stat: MarketStats | undefined, signals: GradeSignals | null): KeywordGradeInput {
  const supply = supplyCountEvidence(row.supply_count, row.supply_date, row.snapshot_date);
  return {
    keyword: row.keyword,
    monthlyQc: row.total_qc,
    adDepth: row.depth,
    bid: row.bid3 ?? row.bid1,
    supplyCount: supply.count,
    supplyNote: supply.note,
    monthlyClicks: row.clicks,
    newsShare: row.news_share,
    adult: row.adult == null ? null : row.adult === 1,
    sourcingFit: true,
    reviewMedian: stat?.reviewMedian ?? null,
    marketMedianPrice: stat?.medianPrice ?? null,
    marketPriceNote: stat?.priceNote,
    marketReviewNote: stat?.reviewNote,
    signals,
  };
}

/** 풀 진입 판정 — poolExclusion 한 곳(하드 게이트는 gradeKeyword blocked — 신호·시세와 무관하다) */
function poolExclusionOf(row: PoolRow, blocked: string | null): { kind: PoolExclusionKind; reason: string } | null {
  return poolExclusion(
    {
      keyword: row.keyword,
      monthlyQc: row.total_qc,
      clicks: row.clicks,
      isProduct: row.is_product,
      sourcingFit: row.sourcing_fit,
      seedActive: row.seed_active === 1,
      // SQL 이 is_product=1·sourcing_fit=1 행만 올리므로 비상품 사유 꼬리가 쓰일 일이 없다
      productNote: null,
      seedPath: row.seed_path,
      // 오래된 0의 재심사 정책은 별도다. 기존 공급 0 제외 게이트는 보존한다.
      supplyCount: row.supply_count,
      hardGate: blocked,
    },
    legalJudge,
  );
}

/**
 * 스냅샷의 **추천 풀 키워드**(풀 판정을 통과한 것 — 법무·형태·매물 0·하드 게이트 제외) — 채점과 같은 SQL·같은 판정.
 * 신호 계산(lib/keywordSignals.ts)과 데이터랩 추이 수집이 이 목록만 돈다(풀 밖에 비용을 쓰지 않는다).
 * 범위 제외(scope_blocked)는 채점 뒤 계보 교체가 정하므로 여기서는 모른다 — 신호는 그 몫까지 잰다(수십 건).
 */
export function poolKeywords(db: DatabaseSync, snapshotDate: string): string[] {
  return readPoolRows(db, snapshotDate)
    .filter((row) => !poolExclusionOf(row, gradeKeyword(gradeInputOf(row, undefined, null)).blocked))
    .map((row) => row.keyword);
}

/**
 * **스냅샷 하나를 통째로 채점한다** — 수집이 끝난 자리에서 한 번 돌고, 화면은 그 결과를 읽기만 한다.
 *
 * 🔴 판정 규칙(풀 조건·접미사·법무·매입 가능성·gradeKeyword·근거 비율·사유 카드)은 **이 함수에만** 있다.
 *    화면 경로(recommendKeywords)는 저장된 표를 읽어 정렬·쿼터·limit·조건검색만 건다.
 *    두 벌로 나뉘면 "화면이 A 라 한 것"과 "자동화가 고른 것"이 갈라진다.
 * 신호는 저장분(keyword_signal — 채점 직전 storeKeywordScores 가 굳힌 것)을 읽는다. 저장이 실패한 날은 storeKeywordScores 가
 * 그날 쓴 신호(계산 실패면 lib/keywordSignals.ts failedSignals)를 signals 로 넘긴다 — 저장분에 남은 다른 실행의 신호를 섞지 않게.
 * 신호 행이 없는 풀 키워드는 계산 대상이 아니었던 것으로 본다(gradeKeyword signals null — 신호 성분이 분모에서 빠진다).
 */
export function scoreKeywordSnapshot(
  db: DatabaseSync,
  snapshotDate: string,
  signalsOverride?: ReadonlyMap<string, KeywordSignal[]>,
): KeywordScoreSnapshot {
  const rows = readPoolRows(db, snapshotDate);

  // 🔴 분류를 못 받은 키워드는 풀 조인(INNER)에서 조용히 사라진다 — 몇 개가 그래서 빠졌는지 세어 화면이 말하게 한다.
  const unclassified = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n
             FROM keyword_daily d
             JOIN seed_universe su ON su.seed = d.seed AND su.active = 1
             LEFT JOIN keyword_category c ON c.keyword = d.keyword
            WHERE d.snapshot_date = ?
              AND d.total_qc BETWEEN ? AND ?
              AND (COALESCE(d.mobile_clk, 0) + COALESCE(d.pc_clk, 0)) > 0
              AND (c.keyword IS NULL OR c.is_product IS NULL OR c.sourcing_fit IS NULL)`,
        )
        .get(snapshotDate, KEYWORD_POLICY.intakeMinMonthlyQc, KEYWORD_POLICY.maxMonthlyQc) as { n: number }
    ).n ?? 0,
  );

  const legal: { keyword: string; reason: string }[] = [];
  const stats = readMarketStats(db, rows.map((r) => r.keyword), snapshotDate);
  const signals = signalsOverride ?? readKeywordSignals(db, snapshotDate);
  const scored: KeywordScoreRow[] = [];
  for (const row of rows) {
    const own = signals.get(row.keyword) ?? [];
    const graded = gradeKeyword(gradeInputOf(row, stats.get(row.keyword), gradeSignalsOf(own)));
    // 풀 진입 조건은 poolExclusion 한 곳 — 법무만 사유와 함께 남기고(수를 숨기지 않는다) 나머지는 풀 밖이다.
    const excluded = poolExclusionOf(row, graded.blocked);
    if (excluded) {
      if (excluded.kind === "legal") legal.push({ keyword: row.keyword, reason: excluded.reason });
      continue;
    }
    const coverage = graded.evidence.coverage;
    const unknown = graded.components.filter((c) => c.value === null).map((c) => c.label);
    const auto = judgeCoverage("auto", coverage, unknown);
    const screen = judgeCoverage("screen", coverage, unknown);
    scored.push({
      keyword: row.keyword,
      score: graded.score,
      coverage,
      top: row.top,
      mid: row.mid,
      monthlyQc: row.total_qc,
      supplyCount: supplyCountEvidence(row.supply_count, row.supply_date, row.snapshot_date).count,
      verdictAuto: auto.verdict,
      verdictScreen: screen.verdict,
      reasonAuto: auto.reason,
      reasonScreen: screen.reason,
      components: graded.components.map((c) => ({
        key: c.key,
        label: c.label,
        value: c.value,
        weight: c.weight,
        raw: c.raw,
        source: c.source,
        formula: c.formula,
      })),
      // 신호를 못 잰 키워드(신호 표 없음·채점 직전 계산 전)는 빈 배열 — 화면은 "사유 기록 없음"
      reasons: buildReasons(own),
    });
  }
  return { snapshotDate, rows: scored, legal, unclassified };
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/** LIKE 부분일치 — 사용자가 친 %·_ 는 글자 그대로 찾는다. */
const likeArg = (value: string) => `%${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

interface PoolFilter {
  sql: string;
  params: (string | number)[];
}

/** 조건검색을 SQL 조건으로 — 값이 없는 항목은 저장 시점의 풀 조건을 그대로 둔다. */
function poolFilter(exclude: string[], filters: RecommendFilters): PoolFilter {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (exclude.length) {
    clauses.push(`keyword NOT IN (${exclude.map(() => "?").join(",")})`);
    params.push(...exclude);
  }
  if (typeof filters.minMonthlyQc === "number") {
    clauses.push("monthly_qc >= ?");
    params.push(filters.minMonthlyQc);
  }
  if (typeof filters.maxMonthlyQc === "number") {
    clauses.push("monthly_qc <= ?");
    params.push(filters.maxMonthlyQc);
  }
  if (typeof filters.minSupplyCount === "number") {
    clauses.push("supply_count IS NOT NULL AND supply_count >= ?");
    params.push(filters.minSupplyCount);
  }
  if (typeof filters.minCoverage === "number") {
    clauses.push("coverage >= ?");
    params.push(filters.minCoverage);
  }
  if (filters.topCategory) {
    clauses.push("top_category = ?");
    params.push(filters.topCategory);
  }
  if (filters.midCategory) {
    clauses.push("mid_category = ?");
    params.push(filters.midCategory);
  }
  if (filters.keywordLike) {
    clauses.push("keyword LIKE ? ESCAPE '\\'");
    params.push(likeArg(filters.keywordLike));
  }
  return { sql: clauses.length ? ` AND ${clauses.join(" AND ")}` : "", params };
}

interface StoredScoreRow {
  keyword: string;
  score: number;
  coverage: number;
  top_category: string | null;
  mid_category: string | null;
  monthly_qc: number;
  supply_count: number | null;
  verdict: string;
  reason: string;
  components: string;
  reasons: string | null;
}

/**
 * **저장된 채점을 읽는다** — 계산도 외부 호출도 하지 않는다.
 *
 * 점수·근거 비율·판정은 수집 끝에 scoreKeywordSnapshot 이 한 번 굳혀 둔 값이고, 여기서는
 * 조건검색(SQL)·중위 쿼터(SQL 윈도 함수)·판정별 limit 만 건다.
 * 🔴 저장분이 없으면 즉석 채점으로 대체하지 않는다 — `reason` 에 "아직 채점 전"을 담아 그대로 돌려준다.
 */
export function recommendKeywords(db: DatabaseSync, input: RecommendInput): RecommendResult {
  const limit = input.limit ?? 10;
  const filters = input.filters ?? {};
  const empty = (snapshotDate: string | null, reason: string | null): RecommendResult => ({
    rows: [],
    snapshotDate,
    scoredAt: null,
    reason,
    poolSize: 0,
    totals: { passed: 0, pending: 0, legalExcluded: 0, scopeExcluded: 0, unclassified: 0 },
  });

  if (!hasTable(db, "keyword_score") || !hasTable(db, "keyword_score_run")) {
    return empty(null, "아직 채점 전입니다 — 수집이 한 번도 끝나지 않았습니다(점수 저장 표 없음)");
  }
  const snapshotDate =
    input.snapshotDate ??
    ((db.prepare("SELECT MAX(snapshot_date) AS d FROM keyword_daily").get() as { d: string | null } | undefined)?.d ??
      null);
  if (!snapshotDate) return empty(null, "아직 수집된 스냅샷이 없습니다");
  const run = db
    .prepare("SELECT scored_at, unclassified FROM keyword_score_run WHERE snapshot_date = ?")
    .get(snapshotDate) as { scored_at: string; unclassified: number } | undefined;
  if (!run) {
    return empty(
      snapshotDate,
      `아직 채점 전입니다 — ${snapshotDate} 스냅샷의 저장된 점수가 없습니다(수집이 끝나면 저장됩니다)`,
    );
  }
  // 범위 제외 열(scope_blocked)은 카테고리 판정(2026-09-23)이 더한 열이다. 옛 표를 그대로 읽으면
  // "no such column" 으로 죽거나, 열을 빼고 읽으면 범위 밖 키워드가 추천에 섞인다 — 둘 다 하지 않고 사유를 낸다.
  // 표를 늘리는 것은 수집기 초기화(lib/sourcingCollector.ts ensureSourcingDb)다. 라우트·자동 소싱·수동 러너가 먼저 부른다.
  const scoreColumns = new Set(
    (db.prepare("PRAGMA table_info(keyword_score)").all() as { name: string }[]).map((column) => column.name),
  );
  if (!scoreColumns.has("scope_blocked") || !scoreColumns.has("reasons")) {
    return empty(
      snapshotDate,
      `채점 표가 옛 형식입니다 — ${scoreColumns.has("scope_blocked") ? "사유 카드 열(reasons)" : "범위 제외 열(scope_blocked)"}이 없습니다. 수집기 초기화(ensureSourcingDb)를 거친 뒤 다시 읽으십시오`,
    );
  }

  const exclude = [...new Set(input.exclude ?? [])];
  const verdictColumn = input.lane === "auto" ? "verdict_auto" : "verdict_screen";
  const reasonColumn = input.lane === "auto" ? "reason_auto" : "reason_screen";
  const base = poolFilter(exclude, filters);
  // 법무 차단과 실제 카테고리 범위 제외(scope_blocked — 쿠팡 예측 경로가 큐레이션 밖·제외 하위)는 같은 방식으로 뺀다.
  const poolWhere = `snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 0${base.sql}`;
  const poolParams = [snapshotDate, ...base.params];

  const count = (where: string, params: (string | number)[]) =>
    Number((db.prepare(`SELECT COUNT(*) AS n FROM keyword_score WHERE ${where}`).get(...params) as { n: number }).n ?? 0);

  // 조건검색 전 후보 수 — 화면이 "저장분 N건 중 조건에 맞는 것 M건"을 말할 수 있게 한다.
  const beforeFilters = poolFilter(exclude, {});
  const beforeParams = [snapshotDate, ...beforeFilters.params];
  const poolSize = count(`snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 0${beforeFilters.sql}`, beforeParams);
  const legalExcluded = count(`snapshot_date = ? AND legal_blocked = 1${beforeFilters.sql}`, beforeParams);
  const scopeExcluded = count(`snapshot_date = ? AND legal_blocked = 0 AND scope_blocked = 1${beforeFilters.sql}`, beforeParams);
  const passed = count(`${poolWhere} AND ${verdictColumn} = '통과'`, poolParams);
  const pending = count(`${poolWhere} AND ${verdictColumn} = '확인 대기'`, poolParams);

  /**
   * 점수 내림차순 + 같은 "상위 › 중위"에서 최대 KEYWORD_POLICY.maxPerMidCategory —
   * 한 분야 몰림 방지. 같은 점수는 검색량 내림차순으로 갈라 순서를 고정한다.
   * 쿼터 키가 중위 이름만이면 안 된다 — 쿠팡 판정 중위는 전체 트리에서 오므로 다른 상위 아래 같은 이름이 있다.
   */
  const select = db.prepare(
    `WITH pool AS (
       SELECT keyword, score, coverage, top_category, mid_category, monthly_qc, supply_count,
              ${verdictColumn} AS verdict, ${reasonColumn} AS reason, components, reasons
         FROM keyword_score
        WHERE ${poolWhere} AND ${verdictColumn} = ?
     ),
     ranked AS (
       SELECT *, ROW_NUMBER() OVER (
                   PARTITION BY CASE WHEN top_category IS NULL THEN keyword END, top_category, mid_category
                   ORDER BY score DESC, monthly_qc DESC, keyword ASC) AS rn
         FROM pool
     )
     SELECT keyword, score, coverage, top_category, mid_category, monthly_qc, supply_count, verdict, reason, components, reasons
       FROM ranked
      WHERE rn <= ?
      ORDER BY score DESC, monthly_qc DESC, keyword ASC
      LIMIT ?`,
  );
  const readGroup = (verdict: RecommendVerdict): KeywordRecommendation[] =>
    (select.all(...poolParams, verdict, KEYWORD_POLICY.maxPerMidCategory, limit) as unknown as StoredScoreRow[]).map(
      (row) => ({
        keyword: row.keyword,
        score: row.score,
        coverage: row.coverage,
        top: row.top_category,
        mid: row.mid_category,
        verdict: row.verdict as RecommendVerdict,
        reason: row.reason,
        monthlyQc: row.monthly_qc,
        supplyCount: row.supply_count,
        components: JSON.parse(row.components) as ScoreComponent[],
        // 옛 채점 행(reasons 열 추가 전 저장분)은 NULL = 빈 배열(화면은 "사유 기록 없음"). 해석은 lib/db.ts 엄격 파서 한 곳 —
        // 손상·계약 밖 모양은 던진다(Rust #10 parse_reasons 의 500 과 같은 규칙, 빈 카드로 숨기지 않는다)
        reasons: parseKeywordReasons(row.keyword, row.reasons),
      }),
    );
  const wanted: RecommendVerdict[] = filters.verdict ? [filters.verdict] : ["통과", "확인 대기"];

  return {
    rows: wanted.flatMap(readGroup),
    snapshotDate,
    scoredAt: run.scored_at,
    reason: null,
    poolSize,
    totals: { passed, pending, legalExcluded, scopeExcluded, unclassified: Number(run.unclassified ?? 0) },
  };
}

export interface PickKeywordsInput {
  limit?: number;
  /** 이미 돌린 키워드는 건너뛴다 */
  exclude?: string[];
}

/**
 * **자동으로 키워드를 고른다** — 자동 초안(lib/dailySourcing.ts)·수동 러너(scripts/run-sourcing.mjs)의 입구.
 * recommendKeywords 의 auto 판정 "통과"만 쓴다 — 근거가 얇은 키워드로 상세·시세 비용을 쓰지 않는다.
 *
 * 🔴 빈 결과에는 **이유가 따라붙는다.** 저장된 채점이 아직 없어서 0건인 것과 조건에 맞는 키워드가
 *    없어서 0건인 것은 다른 사건이다 — 호출부가 그 사유를 그대로 올린다.
 */
export function pickKeywords(
  db: DatabaseSync,
  input: PickKeywordsInput = {},
): { keywords: string[]; reason: string | null } {
  const picked = recommendKeywords(db, {
    limit: input.limit ?? 10,
    lane: "auto",
    exclude: input.exclude,
    filters: { verdict: "통과" },
  });
  return { keywords: picked.rows.map((row) => row.keyword), reason: picked.reason };
}

export interface RebuildResult {
  ok: boolean;
  note: string;
  missing: string[];
  failures: string[];
  status: string | null;
}

/**
 * 있는 초안의 **사진·사양·조각·검수를 다시 만든다** — 가격·근거는 그대로 둔다(그건 사람이 보고 있는 값이다).
 * 🔴 실측(2026-09-05): 이미지 추출 결함으로 사진 0장·판독 0항목인 초안이 승인 대기에 남았다. 다음 날 자동 실행은
 *    같은 id(날짜)로 다시 만들지 못하고, 7일 제외 때문에 그 키워드를 다시 열지도 않는다 — 고칠 길이 이것뿐이다.
 *    사람이 손댄 초안(approved·listed·dropped)은 덮지 않는다.
 */
export async function rebuildDraft(db: DatabaseSync, id: string, deps: RunDeps): Promise<RebuildResult> {
  const draft = readDraft(db, id);
  if (!draft) return { ok: false, note: `초안을 찾을 수 없습니다 — ${id}`, missing: [], failures: [], status: null };
  if (draft.status !== "draft" && draft.status !== "ai_reviewed") {
    return { ok: false, note: `${draft.status} 상태의 초안은 다시 만들지 않습니다 — 사람이 손댄 것을 덮지 않습니다`, missing: [], failures: [], status: draft.status };
  }
  const origin: "supply" | "dome" = draft.supplySource === "도매꾹" ? "dome" : "supply";
  const detail = await resolveProductDetail(db, { keyword: draft.keyword, origin, no: draft.supplyNo, minMarginRate: 0, adCvr: readSettings().adCvr ?? null }, deps);
  if (!detail.ok) return { ok: false, note: `상세 조회 실패 — ${detail.reason}`, missing: [], failures: [], status: draft.status };

  const failures: string[] = [];
  const guards = llmGuards(deps);
  const step: RunStep = { title: draft.title, no: draft.supplyNo, ok: false, note: "", draft: null, missing: [], review: null };
  await completeDraft({
    db, draft, detail: detail.data, market: origin, no: draft.supplyNo, title: draft.title, deps,
    write: guards.write, doubtBand: guards.doubtBand, seen: [], failures, step,
  });
  return { ok: step.ok, note: step.note, missing: step.missing, failures, status: readDraft(db, id)?.status ?? null };
}

export interface DraftOneResult {
  ok: boolean;
  /** 만든(또는 이미 있던) 초안 id. 못 만들었으면 null */
  draftId: string | null;
  /** 이미 살아 있는 초안이 있어 새로 만들지 않았다 */
  existing: boolean;
  note: string;
  missing: string[];
  failures: string[];
}

/**
 * **SKU 하나 → 초안 하나** — 사람이 S5 에서 [등록 준비]를 눌렀을 때(옛 /products/new 직행 대신).
 * 러너(runSourcing)와 같은 머리(resolveProductDetail → draftFrom)와 같은 꼬리(completeDraft)를 쓴다 — 두 경로가 다른 초안을 만들면 검수의 의미가 없다.
 *
 * 🔴 같은 상품의 살아 있는 초안(draft·ai_reviewed·approved)이 있으면 새로 만들지 않고 그것을 돌려준다(같은 것을 두 번 검토하지 않게).
 *    단 법무 판정이 먼저다 — 차단 상품은 살아 있는 초안이 있어도 열어 주지 않는다(그 초안이 승인·등록으로 이어지지 않게).
 * 🔴 사람이 고른 것이라 마진·이익 하한으로 막지 않는다(검수 화면이 근거와 함께 보여 준다). 공급사 최소 재판매가 위반만 막는다 — 규정이라 풀 수 없다
 *    (판매가 근거 = 동일상품가, 없으면 예측 중앙가).
 * 🔴 법무 차단(BLOCK)도 막는다 — SKU 상세(app/api/v2/sourcing/skus/[origin]/[no])가 보인 판정과 같은 함수·같은 입력(legalStop).
 *    규칙표를 못 읽으면 판정을 못 한 것이라 막는다(법무는 모르면 통과가 아니다). 최종 관문은 쿠팡 등록(app/api/products/create)이 같은 판정으로 다시 막는다.
 * @param judgeFn 법무 판정 — 시험에서 규칙표 파일(사용자 데이터 경로) 없이 주입한다
 */
export async function draftOne(
  db: DatabaseSync,
  input: { keyword: string; origin: "supply" | "dome"; no: string },
  deps: RunDeps,
  judgeFn: (input: GateInput) => GateVerdict = legalJudge,
): Promise<DraftOneResult> {
  const source = input.origin === "dome" ? "도매꾹" : "도매매";
  // 최소마진은 정책값(위탁 10%·사입 15%) — 판정·추천가의 최소 수익가가 검수 화면(judgeDraftSale)과 같은 문턱을 쓴다.
  // 사람이 고른 것이라 판정으로 막지는 않는다(아래 흐름 그대로).
  const detail = await resolveProductDetail(
    db,
    { keyword: input.keyword, origin: input.origin, no: input.no, minMarginRate: minMarginRateFor("supply"), minMarginRateDome: minMarginRateFor("dome"), adCvr: readSettings().adCvr ?? null },
    deps,
  );
  if (!detail.ok) return { ok: false, draftId: null, existing: false, note: `상세 조회 실패 — ${detail.reason}`, missing: [], failures: [] };

  const legal = legalStop(detail.data, input.keyword, judgeFn);
  if (legal) return { ok: false, draftId: null, existing: false, missing: [], failures: [], note: legal.note };
  // 상표 — 브랜드 + 모조품 표기는 사람이 골라도 초안을 열지 않는다(위조품 — 사람 확인으로 못 푼다). 브랜드만이면 열고 '상표 의심'을 알린다
  const tmFailures: string[] = [];
  const tm = trademarkStop(detail.data, tmFailures);
  if (tm.block) return { ok: false, draftId: null, existing: false, missing: [], failures: tmFailures, note: tm.block };

  const live = db
    .prepare("SELECT id FROM product_draft WHERE supply_no=? AND supply_source=? AND status IN ('draft','ai_reviewed','approved') ORDER BY created_at DESC LIMIT 1")
    .get(input.no, source) as { id: string } | undefined;
  if (live) return { ok: true, draftId: live.id, existing: true, note: "이미 검수 중인 초안이 있습니다 — 그 초안을 엽니다", missing: [], failures: [] };

  const resale = resaleViolation(detail.data);
  if (resale) return { ok: false, draftId: null, existing: false, missing: [], failures: [], note: resale };
  const failures: string[] = [...tmFailures];
  const draft = applyPriceRecommendation(draftFrom(detail.data, input.keyword, deps.now ?? (() => new Date()), draftReasons(db, input.keyword, failures)), detail.data.pricing);
  if (!draft) return { ok: false, draftId: null, existing: false, note: "초안 불가 — 살 곳이나 팔 값이 없습니다", missing: [], failures };
  const saved = saveDraft(db, draft);
  if (!saved.saved) return { ok: false, draftId: draft.id, existing: true, note: `저장 안 됨 — ${saved.reason}`, missing: [], failures };

  const guards = llmGuards(deps);
  const step: RunStep = { title: draft.title, no: input.no, ok: false, note: "", draft: null, missing: [], review: null };
  await completeDraft({
    db, draft, detail: detail.data, market: input.origin, no: input.no, title: draft.title, deps,
    write: guards.write, doubtBand: guards.doubtBand, seen: [], failures, step,
  });
  return { ok: true, draftId: draft.id, existing: false, note: tm.flag ? `${step.note} · ${tm.flag}` : step.note, missing: step.missing, failures };
}
