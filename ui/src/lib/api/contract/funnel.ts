/**
 * 판매 퍼널 — GET /api/v2/funnel(app/api/v2/funnel/route.ts · 순수 조립 lib/funnel.ts).
 * "키워드에서 판매까지 각 단계에 몇 개가 머물러 있고, 어디서 막혔나"를 한 번에.
 *
 * 🔴 저장분만 읽는다 — 외부 호출 0(쿠팡·도매꾹·네이버 모두). 쿠팡 상품 상태는 다른 화면이 채운 **조회 캐시를 들여다보기만** 한다
 *    (lib/coupangCache.ts peekCached). 캐시가 비었으면 그 단계 상태는 "모름" + 사유다. 그래서 홈의 쿠팡 호출 순서(오늘 → 방식별 요약)와 무관하다.
 * 🔴 모르는 값은 null + reason. 0 으로 채우지 않는다(0 은 확인된 0 일 때만).
 *
 * 단계(순서 고정):
 *   keywords    추천 키워드 — 최신 채점 스냅샷의 오늘 추천 풀(lib/sourcingRun.ts recommendKeywords · 화면 판정 screen) 통과 수
 *   candidates  후보 상품 있는 키워드 — #17k keyword-economics 와 같은 행(후보 SKU + 살아 있는 초안)
 *   drafts      초안 — product_draft 의 draft · ai_reviewed · approved(휴지통·접음·등록됨 제외)
 *   ready       등록 준비 완료 — 마지막 자동 채우기 일괄(access_log draft-autofill-batch approved)의 게이트 판정 + 승인 초안 저장값에서 본 막힘
 *   listed      쿠팡 등록 — data/listings.json(등록 상품 장부) · 상태는 쿠팡 조회 캐시
 *   sold        판매 — 운영 원장 ops_order_line 최근 30일 주문
 */
import type { Res } from "./common";

export type FunnelStageId = "keywords" | "candidates" | "drafts" | "ready" | "listed" | "sold";

/** 칩 성격 — block 자료가 없어 막힘 · human 사람 확인만 남음 · info 참고(막힘 아님) */
export type FunnelTone = "block" | "human" | "info";

export interface FunnelChip {
  label: string;
  /** 모르면 null(칩 옆에 "모름") */
  count: number | null;
  tone: FunnelTone;
  /** 누르면 갈 곳(앱 안 경로, base 제외). 없으면 null */
  href: string | null;
}

/** 단계 안 나눔 — 예: 통과 12 · 확인 대기 40 */
export interface FunnelPart {
  label: string;
  count: number | null;
  href: string | null;
}

/**
 * 앞 단계에서 이 단계로 넘어온 비율 — 같은 단위로 셀 수 있을 때만 싣는다(못 세면 null, 화면이 지어내지 않는다).
 * pct = to / from × 100(반올림 전 실수). label = 무엇을 무엇으로 나눴나 한 줄.
 */
export interface FunnelConversion {
  from: number;
  to: number;
  pct: number;
  label: string;
}

export interface FunnelStage {
  id: FunnelStageId;
  /** 단계 이름 — "추천 키워드" */
  label: string;
  /** 큰 숫자. 모르면 null(reason 에 사유) */
  count: number | null;
  /** 큰 숫자의 뜻 — "통과 키워드" · "검수·승인 중 초안" */
  countLabel: string;
  unit: string;
  reason: string | null;
  conversion: FunnelConversion | null;
  parts: FunnelPart[];
  /** 이 단계에서 막힌 것 — 많은 순, 최대 4개 */
  blockers: FunnelChip[];
  /** 이 단계 일하는 곳(앱 안 경로) */
  href: string;
  linkLabel: string;
  /** 이 단계 값의 기준 시각. 모르면 null */
  asOf: string | null;
  /** 근거 한 줄(어디서 셌나) */
  source: string;
  /** 덧붙일 말(표본 상한·기준 차이 등). 없으면 null */
  note: string | null;
}

export type FunnelRes = Res<{
  stages: FunnelStage[];
  /**
   * 가장 많이 막힌 곳 — 넘어온 비율이 있는 단계 중 가장 낮은 곳(앞 단계 0 은 제외). 비율을 하나도 못 셌으면 null.
   */
  bottleneck: FunnelStageId | null;
}>;
