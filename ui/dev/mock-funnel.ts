import type { FunnelRes, FunnelStage } from "../src/lib/api/contract/funnel.ts";

/**
 * 가짜 GET /api/v2/funnel(dev:mock 전용) — 홈 판매 퍼널 띠·세로 단계표 확인용. 수는 2026-10-11 운영 저장분 모양을 옮겼다.
 * 쿠키 mock_funnel = ok(기본) · fail(퍼널 실패) · partial(등록 준비 기록 없음 · 쿠팡 상태 모름 · 원장 없음 — "모름" 단계들).
 */
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

type Base = Omit<FunnelStage, "reason" | "note" | "conversion" | "parts" | "blockers" | "asOf"> & Partial<FunnelStage>;
const s = (x: Base): FunnelStage => ({ reason: null, note: null, conversion: null, parts: [], blockers: [], asOf: null, ...x });

function stages(partial: boolean): FunnelStage[] {
  const approved = "/review?status=approved";
  return [
    s({
      id: "keywords", label: "추천 키워드", count: 510, countLabel: "통과 키워드", unit: "개", href: "/sourcing?verdict=통과", linkLabel: "오늘 추천 보기", asOf: ago(9), source: "최신 채점 스냅샷",
      parts: [{ label: "통과", count: 510, href: "/sourcing?verdict=통과" }, { label: "확인 대기", count: 323, href: "/sourcing?verdict=확인 대기" }],
      blockers: [{ label: "상품성 분류 대기", count: 6322, tone: "info", href: null }, { label: "범위 밖", count: 664, tone: "info", href: null }, { label: "법무 제외", count: 253, tone: "info", href: null }],
      note: "2026-10-10 스냅샷",
    }),
    s({
      id: "candidates", label: "후보 상품 있는 키워드", count: 256, countLabel: "후보 상품이 붙은 키워드", unit: "개", href: "/sourcing?cand=1", linkLabel: "후보 있는 키워드", asOf: ago(0.1), source: "후보 SKU + 초안",
      conversion: { from: 833, to: 131, pct: 15.73, label: "오늘 추천 풀 833개 중 후보 상품이 붙은 키워드 131개" },
      parts: [{ label: "추천 후보 있음", count: 137, href: "/sourcing?cand=1" }, { label: "남는 돈 모름", count: 116, href: null }],
      blockers: [{ label: "남는 돈 모름(판매가 미확인)", count: 116, tone: "block", href: null }, { label: "비추천만", count: 3, tone: "info", href: null }],
      note: "오늘 풀 밖(지난 수집·직접 조회) 키워드 125개 포함",
    }),
    s({
      id: "drafts", label: "초안", count: 561, countLabel: "검수·승인 중 초안", unit: "건", href: "/review?status=ai_reviewed", linkLabel: "검수 큐", asOf: ago(0), source: "product_draft",
      conversion: { from: 256, to: 233, pct: 91.0, label: "후보 있는 키워드 256개 중 초안까지 간 키워드 233개" },
      parts: [{ label: "검수할 것", count: 550, href: "/review?status=ai_reviewed" }, { label: "승인됨", count: 11, href: approved }],
      blockers: [{ label: "검수 대기(가장 오래 37일)", count: 550, tone: "human", href: "/review?status=ai_reviewed" }],
      note: "접은 초안 11건은 세지 않았습니다",
    }),
    partial
      ? s({
          id: "ready", label: "등록 준비 완료", count: null, countLabel: "바로 등록 가능", unit: "건", href: approved, linkLabel: "승인 초안", source: "자동 채우기 기록",
          reason: "등록 게이트 판정 기록이 없습니다 — 승인 초안 [빈 칸 자동 채우기] 일괄을 한 번 돌리면 채워집니다",
          parts: [{ label: "바로 등록 가능", count: null, href: null }, { label: "사람 확인만 남음", count: null, href: null }, { label: "자료 필요", count: null, href: null }],
          blockers: [{ label: "이미지 문구 확인", count: 9, tone: "human", href: approved }, { label: "색상 비어 있음", count: 4, tone: "block", href: approved }],
          note: "승인 초안 11건 — 아래 칩은 저장값에서 본 막힘입니다(쿠팡 카테고리 규격 확인 전)",
        })
      : s({
          id: "ready", label: "등록 준비 완료", count: 1, countLabel: "바로 등록 가능", unit: "건", href: approved, linkLabel: "승인 초안", asOf: ago(8), source: "자동 채우기 기록",
          conversion: { from: 12, to: 1, pct: 8.33, label: "자동 채우기 때 승인 초안 12건 중 바로 등록 가능 1건" },
          parts: [{ label: "바로 등록 가능", count: 1, href: approved }, { label: "사람 확인만 남음", count: 1, href: approved }, { label: "자료 필요", count: 10, href: approved }],
          blockers: [{ label: "이미지 문구 확인", count: 9, tone: "human", href: approved }, { label: "색상 비어 있음", count: 4, tone: "block", href: approved }, { label: "크기 비어 있음", count: 3, tone: "block", href: approved }],
          note: "판정은 그때 승인 초안 12건 기준 — 지금 11건 · 칩은 지금 저장값에서 본 막힘",
        }),
    partial
      ? s({
          id: "listed", label: "쿠팡 등록", count: 4, countLabel: "올린 상품", unit: "개", href: "/products", linkLabel: "내 상품", source: "listings.json",
          conversion: { from: 14, to: 3, pct: 21.4, label: "승인한 초안 14건 중 쿠팡에 올린 초안 3건" },
          parts: [{ label: "등록 때 승인요청", count: 0, href: null }, { label: "등록 때 임시저장", count: 3, href: null }, { label: "요청 방식 기록 없음", count: 1, href: null }],
          blockers: [{ label: "임시저장(Wing 에서 승인요청 필요)", count: 3, tone: "human", href: "/products" }],
          note: "쿠팡 승인 상태 모름 — 쿠팡 조회 캐시가 비어 있습니다(홈 새로고침이나 내 상품 화면을 열면 채워집니다)",
        })
      : s({
          id: "listed", label: "쿠팡 등록", count: 4, countLabel: "올린 상품", unit: "개", href: "/products", linkLabel: "내 상품", asOf: ago(0.3), source: "listings.json · 쿠팡 조회 캐시",
          conversion: { from: 14, to: 3, pct: 21.4, label: "승인한 초안 14건 중 쿠팡에 올린 초안 3건" },
          parts: [{ label: "승인완료", count: 1, href: "/products" }, { label: "승인대기", count: 0, href: "/products" }, { label: "임시저장", count: 2, href: "/products" }, { label: "반려", count: 1, href: "/products?filter=rejected" }],
          blockers: [{ label: "임시저장(승인요청 전)", count: 2, tone: "human", href: "/products" }, { label: "반려", count: 1, tone: "block", href: "/products?filter=rejected" }],
        }),
    partial
      ? s({ id: "sold", label: "판매", count: null, countLabel: "30일 주문", unit: "건", href: "/results", linkLabel: "성과", source: "ops_order_line", reason: "운영 원장이 없습니다 — 판매 적재가 아직 한 번도 돌지 않았습니다" })
      : s({
          id: "sold", label: "판매", count: 0, countLabel: "30일 주문", unit: "건", href: "/results", linkLabel: "성과", asOf: ago(17), source: "ops_order_line",
          conversion: { from: 4, to: 0, pct: 0, label: "올린 상품 4개 중 30일 안에 팔린 상품 0개" },
          parts: [{ label: "팔린 상품", count: 0, href: null }, { label: "판매 수량", count: 0, href: null }],
          blockers: [{ label: "30일 주문 없는 상품", count: 4, tone: "info", href: "/products" }],
          note: "원장은 2026-09-23부터 쌓였습니다(그 앞 주문은 모름)",
        }),
  ];
}

export function handleFunnel(method: string, url: URL, scenario: string): { status: number; body: unknown } | null {
  if (method !== "GET" || url.pathname !== "/api/v2/funnel") return null;
  if (scenario === "fail") return { status: 500, body: { ok: false, reason: "판매 퍼널을 만들지 못했습니다 — database is locked" } };
  const partial = scenario === "partial";
  const body: FunnelRes = { ok: true, asOf: new Date().toISOString(), stages: stages(partial), bottleneck: partial ? "candidates" : "sold" };
  return { status: 200, body };
}
