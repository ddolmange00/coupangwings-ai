/**
 * S1 오늘 — Node 어댑터(app/api/v2/today · app/api/v2/cache/invalidate).
 *   #6 POST /api/v2/cache/invalidate?scope=home   쿠팡 조회 캐시 비우기(메모리) — [새로고침]
 *   #7 GET  /api/v2/today                         처리 대기 8행 + 이번 달 목표 1줄 + 소싱 1줄 — 첫 진입 요청 1회
 *
 * 🔴 쿠팡 호출은 캐시 경유(scope home)이고 **순차**다(동시 호출은 429 — app/TodayCards.tsx 실측). 캐시가 비었을 때만 실호출.
 * 🔴 행마다 건수 또는 사유 — 빈칸 0(S1 완료 조건 ②). 실패를 0 으로 채우지 않는다(count null + reason).
 */
import type { Res } from "./common";

/**
 * rejected·priceCheck(2026-10-11) = 등록 상품 상태·가격 점검(#41b)이 저장한 마지막 결과로 센다 — 오늘 화면은 이 두 줄 때문에 쿠팡을 부르지 않는다.
 * 점검 전 상품은 빠지고, 그 수를 note 에 적는다.
 */
export type TodayRowId = "review" | "paid" | "invoice" | "inquiry" | "return" | "blocked" | "supplier" | "floor" | "rejected" | "priceCheck";

export interface TodayRow {
  id: TodayRowId;
  label: string;
  /** 모르면 null(reason 에 사유) */
  count: number | null;
  /** 가장 오래된 건의 시각(ISO). 없거나 모르면 null */
  oldestAt: string | null;
  /** 누르면 갈 곳 — spa=true 면 새 화면(/v2 안) 경로, false 면 옛 화면 경로 */
  href: string;
  spa: boolean;
  /** 조회 실패 사유(429 면 "쿠팡 요청 한도 — 잠시 뒤 새로고침" 을 붙인다) */
  reason: string | null;
  /** 분모·기준 한 줄(예: "최근 7일 · 결제완료") */
  note: string;
}

export interface TodayGoal {
  /** 이번 달 목표(원) — settings.json monthlyTarget */
  target: number;
  /** 목표를 직접 정했나(false = 기본값) */
  isSet: boolean;
  /** 최근 30일 매출(원). 조회 실패면 null + reason */
  sales: number | null;
  gap: number | null;
  daysLeft: number;
  source: string;
  reason: string | null;
}

export interface TodaySourcing {
  /** 마지막 채점(수집 끝) 시각 */
  lastScoredAt: string | null;
  /** 그 채점의 통과 키워드 수(법무·범위 제외 뺀 풀) */
  passed: number | null;
  /** 상품단위 대조에서 같은 상품·마진+ 인 SKU 수 */
  profitableSkus: number | null;
  reason: string | null;
}

export type TodayRes = Res<{
  rows: TodayRow[];
  /** 쿠팡 업체코드가 비어 쿠팡 행을 못 부른 사유. 있으면 화면은 쿠팡 행 대신 "업체코드 미설정 → 설정" 1줄 */
  vendorMissing: string | null;
  goal: TodayGoal;
  sourcing: TodaySourcing;
  /** 쿠팡 값의 기준 시각(캐시의 가장 오래된 조회). 쿠팡을 안 불렀으면 null */
  coupangFetchedAt: string | null;
}>;

export type InvalidateRes = Res<{ scope: string; cleared: number }>;
