import type { DraftSection, PriceBasis, ProductDraft } from "./productDraft.ts";
import { PRODUCT_MARGIN_POLICY, minMarginRateFor } from "./sourcingPolicy.ts";

/**
 * 초안 검수 — **다시 조회해서 그때와 지금을 대조한다.**
 *
 * 🔴 초안 문장만 읽고 다듬는 것은 검수가 아니라 윤문이다. "이 가격이 아직 타당한가"는
 *    문장을 아무리 봐도 안 나온다 — 매입처가 살아 있는지, 매입가가 그대로인지,
 *    시세가 움직였는지를 **지금 다시 조회해야** 답이 나온다.
 *    그래서 초안은 evidence(당시 근거·수집시각)를 함께 저장한다.
 *
 * 🔴 검수가 **가격을 직접 고치지 않는다.** 고칠 값을 계산해 내놓고, 반영은 호출부가 한다 —
 *    사람이 승인한 초안을 자동으로 덮으면 승인이 무의미해진다(productDraft.saveDraft 와 같은 규율).
 */

export type Severity =
  /** 이대로 등록하면 안 된다 — 품절·역마진·허위표시 */
  | "blocker"
  /** 등록은 되지만 사람이 봐야 한다 */
  | "warning"
  /** 참고 */
  | "note";

export interface ReviewFinding {
  severity: Severity;
  /** 무엇에 대한 지적인가 — supply / price / margin / copy / evidence */
  field: string;
  says: string;
  /** 대조한 값이 있으면 남긴다. 없으면 null — 근거 없는 지적을 만들지 않는다. */
  compared: { then: string; now: string } | null;
}

/** 다시 조회한 지금 상태. 못 본 것은 null 이고, null 은 "정상"이 아니라 "모름"이다. */
export interface CurrentState {
  /** 매입처가 아직 살아 있나. null = 조회 실패(품절로 단정하지 않는다) */
  supplyAlive: boolean | null;
  /** 지금 매입가(배송비 포함). null = 못 봄 */
  supplyCost: number | null;
  /** 지금 시세 중앙값. null = 못 봄 */
  marketMedian: number | null;
  marketSampleN: number;
  /** 그 시세가 언제 것인가. null = 지금 조회한 값 */
  marketAsOf: string | null;
  /** 조회하다 실패한 것들 — 조용히 넘기지 않는다 */
  failures: string[];
}

export interface DraftReview {
  draftId: string;
  findings: ReviewFinding[];
  now: CurrentState;
  /**
   * 가격을 이 값으로 바꿔야 한다는 제안. 바꿀 필요 없으면 null.
   * 🔴 제안이지 반영이 아니다.
   */
  revisedPrice: { low: number; mid: number; high: number; basis: PriceBasis; why: string } | null;
  /** ok = 그대로 둬도 된다 · fix = 고칠 것이 있다 · drop = 접어야 한다 */
  verdict: "ok" | "fix" | "drop";
  reviewedAt: string;
}

export interface ReviewDeps {
  /** 매입처 재조회. 없어졌으면 alive:false */
  fetchSupply: (
    no: string,
    source: string,
  ) => Promise<{ alive: boolean; price: number | null; shipFee: number | null; shipBearer: string | null } | null>;
  /**
   * 시세 재조회 — 초안 제목으로 다시 검색해 중앙값을 낸다.
   *
   * 🔴 `asOf` 는 **그 값이 언제 수집된 것인지**다. 저장된 표본으로 폴백하면 지금 조회한 것이
   *    아닌데, 그걸 "지금 시세"로 읽으면 검수가 거짓 안심을 준다 — 아무것도 안 봤는데
   *    "달라진 것이 없습니다"가 나온다. 지금 실제로 조회했으면 생략한다.
   */
  fetchMarket: (
    title: string,
    keyword: string,
  ) => Promise<{ median: number; sampleN: number; asOf?: string } | null>;
  /**
   * 밴드에 형태가 다른 것이 섞였는지 LLM 에게 묻는다(선택). 없으면 그 검사를 건너뛴다.
   *
   * 🔴 이 결과는 **지적으로만** 쓰인다 — 가격을 자동으로 바꾸지 않는다.
   *    건별 판정은 안정적이지만(실측: 흔들림 0/4) 옳은지는 아직 미검증이다.
   *    미검증 판정이 값을 조용히 움직이는 것을 막는 자리다(matchAdjudicator.doubtBand 참조).
   */
  doubtBand?: (
    title: string,
    samples: { title: string; price: number }[],
  ) => Promise<{ suspect: { item: { title: string; price: number }; why: string }[]; failures: string[] }>;
  now?: () => Date;
}

/** 이 이상 움직였으면 가격을 다시 봐야 한다. 잔파동마다 고치면 초안이 안 굳는다. */
export const MATERIAL_SHIFT = 0.1;
/**
 * 이 아래로 마진이 떨어지면 접는다. 팔수록 손해다.
 * 판매 방식별이다 — 위탁(도매매) 10% · 사입(도매꾹) 15%. 값은 lib/sourcingPolicy.ts 가 SSOT 다.
 */
export const MIN_MARGIN_RATE = PRODUCT_MARGIN_POLICY.minimum;
export const minMarginRateOf = (supplySource: string): number =>
  minMarginRateFor(supplySource === "도매꾹" ? "dome" : "supply");
/** 저장된 표본이 이보다 오래되면 경고한다. 그 아래는 참고로만 남긴다. */
export const STALE_DAYS = 7;
/**
 * 이 아래 별점이면 팔지 않는다. 쿠팡 반품은 대부분 판매자 부담이라 **마진을 통째로 먹는다**.
 * 🔴 4.0 은 온라인 쇼핑에서 낮은 축이다 — 대부분의 상품이 4.5 위에 몰려 있어서
 *    4.0 미만은 실제로 문제가 있다는 신호로 읽힌다.
 */
export const POOR_RATING = 4.0;
/** 별점을 믿으려면 필요한 리뷰 수. 3명이 준 2점과 500명이 준 2점은 다른 정보다. */
export const QUALITY_MIN_REVIEWS = 30;

/**
 * 카피가 쓰면 안 되는 말. 🔴 확인되지 않은 표현은 표시광고법 문제이고 쿠팡에서는 제재다.
 * 사실 조각(from:supply)은 대상이 아니다 — 그건 원문 값이라 여기서 판단할 것이 아니다.
 */
export const FORBIDDEN: { pattern: RegExp; why: string }[] = [
  { pattern: /(최고|최상|최강|국내\s*최|세계\s*최|업계\s*1위|판매\s*1위|1위)/, why: "순위·최상급은 근거가 있어야 씁니다" },
  { pattern: /(정품\s*인증|인증받은|특허|KC\s*인증|식약처)/, why: "인증·특허는 서류로 확인된 것만 씁니다" },
  { pattern: /(100%|완벽|절대|영구)/, why: "단정 표현은 분쟁이 됩니다" },
  { pattern: /(무독성|친환경|항균|살균|의료용)/, why: "효능·안전 주장은 시험성적서가 있어야 씁니다" },
];

export function reviewCopy(sections: DraftSection[] | null): ReviewFinding[] {
  if (!sections) return [];
  const findings: ReviewFinding[] = [];
  for (const s of sections) {
    // 원문에서 온 값은 우리가 쓴 말이 아니다 — 카피만 본다.
    if (s.from !== "generated") continue;
    for (const rule of FORBIDDEN) {
      // 🔴 한 규칙에 여러 번 걸리면 **전부** 짚는다. 첫 건만 보고하면 사람이 하나 고치고
      //    다시 걸리는 일이 반복된다(같은 문장에 "최고"와 "1위"가 같이 있는 경우).
      const seen = new Set<string>();
      for (const hit of s.body.matchAll(new RegExp(rule.pattern, "g"))) {
        if (seen.has(hit[0])) continue;
        seen.add(hit[0]);
        findings.push({
          severity: "blocker",
          field: "copy",
          says: `${s.kind} 조각에 "${hit[0]}" — ${rule.why}`,
          compared: null,
        });
      }
    }
  }
  return findings;
}

const pct = (a: number, b: number) => (b === 0 ? 0 : (a - b) / b);
const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

/**
 * 의심 표본을 뺀 중앙값이 초안 가격과 이만큼 어긋나면 **경고**(사람이 볼 것 있음)로 올린다.
 * [가정] 20% — 사람에게 띄우는 민감도이지 가격 규칙이 아니다(값은 어떤 경우에도 자동으로 바뀌지 않는다).
 */
const BAND_SHIFT_WARN = 0.2;

export async function reviewDraft(draft: ProductDraft, deps: ReviewDeps): Promise<DraftReview> {
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const findings: ReviewFinding[] = [...reviewCopy(draft.sections)];
  const failures: string[] = [];

  // ── 매입처를 다시 본다 ─────────────────────────────────────────────
  let supplyAlive: boolean | null = null;
  let supplyCost: number | null = null;
  try {
    const s = await deps.fetchSupply(draft.supplyNo, draft.supplySource);
    if (s) {
      supplyAlive = s.alive;
      if (s.price != null) {
        const borne = s.shipBearer === "C" ? 0 : (s.shipFee ?? 0);
        supplyCost = s.price + borne;
      }
    } else {
      failures.push("매입처 조회 결과가 비었습니다");
    }
  } catch (error) {
    failures.push(`매입처 조회 실패 — ${error instanceof Error ? error.message : String(error)}`);
  }

  if (supplyAlive === false) {
    findings.push({ severity: "blocker", field: "supply", says: "매입처에서 상품이 내려갔습니다", compared: null });
  }
  if (supplyCost != null && draft.supplyCost > 0) {
    const shift = pct(supplyCost, draft.supplyCost);
    if (Math.abs(shift) >= MATERIAL_SHIFT) {
      findings.push({
        severity: shift > 0 ? "blocker" : "note",
        field: "supply",
        says: shift > 0 ? "매입가가 올랐습니다 — 마진을 다시 봐야 합니다" : "매입가가 내렸습니다 — 마진이 늘었습니다",
        compared: { then: won(draft.supplyCost), now: won(supplyCost) },
      });
    }
  }

  // ── 시세를 다시 본다 ───────────────────────────────────────────────
  let marketMedian: number | null = null;
  let marketSampleN = 0;
  let marketAsOf: string | null = null;
  try {
    const m = await deps.fetchMarket(draft.title, draft.keyword);
    if (m) {
      marketMedian = m.median;
      marketSampleN = m.sampleN;
      marketAsOf = m.asOf ?? null;
    } else {
      failures.push("시세를 다시 찾지 못했습니다");
    }
  } catch (error) {
    failures.push(`시세 조회 실패 — ${error instanceof Error ? error.message : String(error)}`);
  }

  const thenMedian = draft.evidence.matched?.price ?? draft.evidence.band?.median ?? null;
  let revisedPrice: DraftReview["revisedPrice"] = null;
  /**
   * 🔴 **지금 조회한 값일 때만 가격을 옮기라고 한다.** 저장된 표본은 이 상품의 시세도 아니고
   *    지금 값도 아니다 — 그걸로 재산정을 제안하면 "지금 시세가 아닙니다"라고 경고해 놓고
   *    그 값으로 값을 옮기라는 앞뒤 안 맞는 말이 된다.
   */
  const fresh = marketAsOf == null;

  if (fresh && marketMedian != null && thenMedian != null) {
    const shift = pct(marketMedian, thenMedian);
    if (Math.abs(shift) >= MATERIAL_SHIFT) {
      findings.push({
        severity: "warning",
        field: "price",
        says: `시세가 ${shift > 0 ? "올랐" : "내렸"}습니다 — 판매가를 옮겨야 합니다`,
        compared: { then: won(thenMedian), now: won(marketMedian) },
      });
      // 대표님 가격 규칙 그대로: 밴드 중앙값 ±5% 에 건다.
      revisedPrice = {
        low: Math.round(marketMedian * 0.95),
        mid: Math.round(marketMedian),
        high: Math.round(marketMedian * 1.05),
        basis: "band",
        why: `시세 중앙값이 ${won(thenMedian)} → ${won(marketMedian)} 로 움직였습니다`,
      };
    }
  } else if (fresh && marketMedian != null && thenMedian == null) {
    // 🔴 그때는 시세를 못 봐서 floor 로 냈는데 지금은 보인다 — 근거를 올릴 기회다.
    findings.push({
      severity: "warning",
      field: "price",
      says: "그때는 못 보던 시세가 지금은 보입니다 — 하한이 아니라 시세로 값을 다시 정할 수 있습니다",
      compared: { then: "시세 못 봄(floor)", now: won(marketMedian) },
    });
    revisedPrice = {
      low: Math.round(marketMedian * 0.95),
      mid: Math.round(marketMedian),
      high: Math.round(marketMedian * 1.05),
      basis: "band",
      why: `시세 ${marketSampleN}건을 새로 확보했습니다`,
    };
  }

  // 🔴 지금 조회한 값이 아니면 그렇게 말한다. 저장된 표본으로 "달라진 것이 없다"고 하면
  //    아무것도 안 보고 안심시키는 것이다.
  if (marketAsOf) {
    const days = Math.floor((Date.parse(at) - Date.parse(marketAsOf)) / 86_400_000);
    findings.push({
      severity: days >= STALE_DAYS ? "warning" : "note",
      field: "price",
      says:
        `이 상품으로는 시세를 새로 못 찾아 ${Number.isFinite(days) ? `${days}일 전 ` : ""}저장된 표본을 봤습니다` +
        " — 지금 시세가 아닙니다",
      compared: null,
    });
  }

  // ── 마진이 아직 남나 ───────────────────────────────────────────────
  const cost = supplyCost ?? draft.supplyCost;
  const sell = revisedPrice?.mid ?? draft.price.mid;
  if (cost > 0 && sell > 0) {
    // 🔴 수수료·배송을 뺀 정밀 마진이 아니다 — 그건 draftFrom 이 한다.
    //    여기서는 **역마진으로 뒤집혔는지**만 본다(그건 재계산 없이도 확실하다).
    const rough = (sell - cost) / sell;
    const floor = minMarginRateOf(draft.supplySource);
    if (rough < floor) {
      findings.push({
        severity: "blocker",
        field: "margin",
        says: `매입 ${won(cost)} · 판매 ${won(sell)} 이면 수수료를 빼기도 전에 마진이 ${(rough * 100).toFixed(0)}% 입니다`,
        compared: draft.marginRate != null ? { then: `${(draft.marginRate * 100).toFixed(0)}%`, now: `${(rough * 100).toFixed(0)}%` } : null,
      });
    }
  }

  // ── 밴드에 형태가 다른 것이 섞였나 ────────────────────────────────
  // 🔴 지적만 한다. 여기서 가격을 고치지 않는다 — 이 판정은 아직 정확성이 검증되지 않았다.
  const samples = draft.evidence.band?.samples ?? [];
  if (deps.doubtBand && samples.length > 0) {
    try {
      const doubt = await deps.doubtBand(draft.title, samples);
      for (const s of doubt.suspect) {
        findings.push({
          severity: "note",
          field: "band",
          says: `시세 표본에 형태가 다른 것이 섞였을 수 있습니다 — "${s.item.title.slice(0, 30)}" (${s.why})`,
          compared: { then: `${samples.length}건으로 낸 시세`, now: won(s.item.price) },
        });
      }
      /**
       * 🔴 의심 표본을 **뺀 중앙값**을 나란히 보여 준다 — 값은 여전히 바꾸지 않는다.
       *    실측(2026-09-05 4회차): 캠핑 의자 초안이 밴드 4건 중 '릴렉스 체어' 2건에 끌려 49,900원이 됐는데
       *    지적 2줄만으로는 사람이 얼마가 맞는지 다시 계산해야 했다. 빼고 낸 값이 초안과 크게 다르면 경고로 올려
       *    "사람이 볼 것 있음"으로 나간다.
       */
      if (doubt.suspect.length > 0) {
        const suspectTitles = new Set(doubt.suspect.map((s) => s.item.title));
        const kept = samples.filter((x) => !suspectTitles.has(x.title)).map((x) => x.price).sort((a, b) => a - b);
        if (kept.length >= 2) {
          const keptMedian = kept.length % 2 ? kept[(kept.length - 1) / 2] : Math.round((kept[kept.length / 2 - 1] + kept[kept.length / 2]) / 2);
          const mid = draft.price.mid;
          const shift = mid > 0 ? (keptMedian - mid) / mid : 0;
          findings.push({
            severity: Math.abs(shift) >= BAND_SHIFT_WARN ? "warning" : "note",
            field: "band",
            says:
              `의심 표본 ${doubt.suspect.length}건을 빼면 중앙값 ${won(keptMedian)} (초안 ${won(mid)}, ${shift >= 0 ? "+" : ""}${(shift * 100).toFixed(0)}%)` +
              " — 값은 바꾸지 않았습니다, 승인하는 사람이 정합니다",
            compared: { then: won(mid), now: won(keptMedian) },
          });
        } else {
          findings.push({
            severity: "warning",
            field: "band",
            says: `의심 표본을 빼면 시세 표본이 ${kept.length}건뿐입니다 — 밴드 근거가 약합니다`,
            compared: null,
          });
        }
      }
      failures.push(...doubt.failures.map((f) => `밴드 검사 — ${f}`));
    } catch (error) {
      failures.push(`밴드 검사 실패 — ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ── 품질 신호가 나쁜가 ────────────────────────────────────────────
  // 🔴 대표님 2026-09-03: "싸다고 샀다가 상품이 개판이면 걍 무조건 반품이잖아."
  //    마진이 남아도 별점이 낮으면 반품으로 다 토해낸다.
  const mq = draft.evidence.marketQuality;
  if (mq?.rating != null) {
    // 리뷰가 적으면 별점 자체를 못 믿는다 — 낮은 별점도 몇 명 의견인지에 따라 무게가 다르다.
    const trusted = (mq.reviewCount ?? 0) >= QUALITY_MIN_REVIEWS;
    if (mq.rating < POOR_RATING) {
      findings.push({
        severity: trusted ? "blocker" : "warning",
        field: "quality",
        says:
          `시장에서 별점 ${mq.rating.toFixed(1)}점입니다(리뷰 ${(mq.reviewCount ?? 0).toLocaleString("ko-KR")}건)` +
          (trusted ? " — 반품으로 마진이 사라집니다" : " — 리뷰가 적어 단정은 못 하지만 확인이 필요합니다"),
        compared: null,
      });
    }
  }

  // ── 확정 짝이 실제로 팔린 값인가 ──────────────────────────────────
  /**
   * 🔴 **"짝을 찾았다"와 "그 값에 팔린다"는 다른 말이다.**
   *    실측(2026-09-03, 네이버 배선 후 3키워드 18건): 확정 짝이 2/18 → 18/18 로 뛰었는데
   *    **리뷰가 붙은 것은 1건뿐**이었다. 도매 상품 제목으로 검색하면 **같은 도매 상품을 올린
   *    다른 위탁셀러**가 잡히고, 그들도 안 팔린다. 배수가 0.4배(역마진)부터
   *    7.8배(아무도 안 사는 값)까지 흩어진 것이 그 증거다.
   *    7.8배는 마진이 커 보여서 **역마진 가드에도 안 걸린다** — 여기서 잡아야 한다.
   */
  const matched = draft.evidence.matched;
  if (draft.priceBasis === "confirmed" && matched?.priceEvidence === "listed") {
    findings.push({
      severity: "warning",
      field: "evidence",
      says:
        "같은 상품을 찾았지만 그 상품은 리뷰가 0건입니다 — 올라와 있을 뿐 아무도 그 값에 사지 않았습니다. " +
        "판매가가 아니라 그 셀러의 추측입니다",
      compared: { then: `확정가 ${won(draft.price.mid)}`, now: "판매 흔적 없음" },
    });
  }

  // 🔴 시세 표본이 전부 "안 팔린 값"이면 그건 시세가 아니다.
  //    실측(2026-09-03): 도매 제목으로 검색한 밴드는 같은 도매 상품을 올린 위탁셀러들이라
  //    리뷰 0건이 17/18 이었다. 그 평균을 시세라 부르면 아무도 안 사는 값에 걸게 된다.
  const bandEvidence = draft.evidence.band;
  if (draft.priceBasis === "band" && bandEvidence && bandEvidence.soldSamples === 0) {
    findings.push({
      severity: "warning",
      field: "evidence",
      says:
        `시세 표본 ${bandEvidence.sampleN}건 중 실제로 팔린 흔적이 있는 것이 0건입니다 — ` +
        "판매 기록이 없는 값들의 평균이라 시세로 보기 어렵습니다",
      compared: null,
    });
  }

  // ── 근거가 약한 채로 남아 있나 ────────────────────────────────────
  if (draft.priceBasis === "floor" && revisedPrice == null) {
    findings.push({
      severity: "warning",
      field: "evidence",
      says: "시세를 못 본 채 하한만으로 정한 값입니다 — 지금 다시 봐도 시세가 안 잡힙니다",
      compared: null,
    });
  }
  // 🔴 키워드 표본 분포에 건 값은 **이 상품의 시세가 아니다.** 대표님이 거부한 어림짐작이라
  //    band 와 같은 무게로 넘기지 않는다.
  if (draft.priceBasis === "pool") {
    findings.push({
      severity: "warning",
      field: "evidence",
      says: "이 상품으로는 시세를 못 찾아 키워드 전체 표본에 걸친 값입니다 — 같은 상품군의 어림값이지 이 상품의 시세가 아닙니다",
      compared: null,
    });
  }

  const verdict: DraftReview["verdict"] = findings.some((f) => f.severity === "blocker")
    ? "drop"
    : revisedPrice || findings.some((f) => f.severity === "warning")
      ? "fix"
      : "ok";

  return {
    draftId: draft.id,
    findings,
    now: { supplyAlive, supplyCost, marketMedian, marketSampleN, marketAsOf, failures },
    revisedPrice,
    verdict,
    reviewedAt: at,
  };
}

/** 검수 결과를 사람이 읽는 한 문단으로. review_notes 에 그대로 들어간다. */
export function reviewNote(review: DraftReview): string {
  const lines: string[] = [];
  const mark = { blocker: "🔴", warning: "⚠️", note: "·" } as const;
  for (const f of review.findings) {
    const cmp = f.compared ? ` (${f.compared.then} → ${f.compared.now})` : "";
    lines.push(`${mark[f.severity]} [${f.field}] ${f.says}${cmp}`);
  }
  if (review.revisedPrice) {
    lines.push(
      `→ 판매가 제안 ${won(review.revisedPrice.low)}~${won(review.revisedPrice.high)} · ${review.revisedPrice.why}`,
    );
  }
  for (const f of review.now.failures) lines.push(`? 확인 못 함 — ${f}`);
  if (lines.length === 0) lines.push("다시 조회해 대조했고 달라진 것이 없습니다.");
  return lines.join("\n");
}
