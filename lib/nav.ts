/**
 * 화면 명세 SSOT — docs/IA.md 와 1:1로 대응한다.
 * 페이지를 추가할 때는 IA.md 를 먼저 고치고 여기에 반영한다.
 */

export type PageStatus = "live" | "ready" | "blocked" | "impossible";

export const STATUS_LABEL: Record<PageStatus, string> = {
  live: "가동",
  ready: "재료 확보 · 미구현",
  blocked: "선행 조건 미충족",
  impossible: "API 부재",
};

export const STATUS_STYLE: Record<PageStatus, string> = {
  live: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400",
  ready: "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400",
  blocked: "bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
  impossible: "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-400",
};

export interface PageSpec {
  href: string;
  label: string;
  /** 이 화면이 무엇인지 한 줄 */
  tagline: string;
  status: PageStatus;
  /** 담당 기능 묶음 (PROCESS.md §6) */
  group: string;
  /** 들어갈 기능 목록 */
  features: string[];
  /** 지금 막고 있는 것 (선행 조건이 이미 충족되면 화면에서 자동으로 사라진다) */
  blocker?: string;
  /**
   * 이 화면이 필요로 하는 .env 키.
   * ⚠️ blocker 를 문자열로만 두면 조건이 충족돼도 계속 뜬다(실측 버그).
   *    실제 env 를 확인해 동적으로 판정한다.
   */
  requires?: string[];
  /** 근거 API */
  apis?: string;
}

export interface NavSection {
  title: string;
  /** 이 구역을 쓰는 주기 */
  cadence: string;
  pages: PageSpec[];
}

/**
 * 🔴 status 를 하드코딩해 읽지 않는다 — 선행 조건이 채워져도 "막힘"이 계속 뜨는
 *    버그가 두 번 났다(app/page.tsx:158 과 같은 규약). 실제 .env 상태에서 파생시킨다.
 *
 * env 접근을 인자로 받는 이유: 이 모듈은 node:fs 를 import 하지 않는다.
 * 그래야 클라이언트 컴포넌트가 nav 를 import 해도 번들이 깨지지 않는다.
 * 호출부는 `resolveStatus(p, has)` 로 쓴다.
 */
export function missingKeys(p: PageSpec, hasKey: (k: string) => boolean): string[] {
  return (p.requires ?? []).filter((k) => !hasKey(k));
}

export function resolveStatus(p: PageSpec, hasKey: (k: string) => boolean): PageStatus {
  return missingKeys(p, hasKey).length > 0 ? "blocked" : p.status;
}

export const HOME: PageSpec = {
  href: "/",
  label: "대시보드",
  tagline: "Wing에 안 들어가도 되게 만드는 진입점",
  status: "live",
  group: "전체 진입점",
  features: [
    "오늘 할 일 — 미처리 주문 / 미답변 문의 / 반품 / 기한 임박",
    "판매자 점수 현황 (정시출고 · 정시배송 · 24시간 답변)",
    "어제 매출 · 실마진 요약",
    "연결 진단 (실호출 기반)",
  ],
};

/**
 * ⚠️ 순서가 곧 우선순위다. **소싱("성장")이 맨 위** — 아직 파는 물건이 없는 단계에서
 *    매일 아침 먼저 여는 화면이 소싱이기 때문이다(대표님 2026-08-03).
 */
export const SECTIONS: NavSection[] = [
  {
    title: "성장",
    cadence: "주 1회",
    pages: [
      {
        href: "/sourcing",
        label: "소싱",
        tagline: "수요에서 실상품까지 관련 분기만 좁혀 간다",
        status: "live",
        group: "💰 소싱·마진",
        features: [
          "키워드 시계열 (수요) + 광고 깊이 (경쟁)",
          "도매꾹 실시간 매입가 조회",
          "위탁 vs 사입 마진 동시 비교 + 초기자본",
          "손익분기 판매가 · 배송비 부담주체 분기",
        ],
        apis: "네이버 검색광고 · 도매꾹 OpenAPI",
      },
      {
        href: "/growth",
        label: "성장 로드맵",
        tagline: "매출 단계별로 지금 할 일과 근거",
        status: "live",
        group: "📈 성장 로드맵",
        features: [
          "단계별 체크리스트 (근거 · 앱 내 바로가기)",
          "조사 참고사항 카드 (판정 기준 · 위탁 함정 · 합법성)",
          "내 메모",
          "이 데이터로 AI 상담",
        ],
      },
    ],
  },
  {
    title: "운영",
    cadence: "매일",
    pages: [
      {
        href: "/orders",
        label: "주문·배송",
        tagline: "매일 반복되는 손노동을 0으로",
        status: "live",
        group: "📦 무인 운영실",
        features: [
          "발주서 분단위 자동 수집",
          "상품준비중 자동 전환",
          "송장 원터치 — 택배사 엑셀 드래그 → 자동 매칭 → 업로드",
          "출고기한 D-1 경보 · 배송 지연 감지",
        ],
        requires: ["COUPANG_VENDOR_ID"],
        apis: "배송/주문 12종 · 물류 8종",
      },
      {
        href: "/cs",
        label: "문의·반품",
        tagline: "24시간 답변 점수를 대신 지킨다",
        status: "live",
        group: "💬 AI CS 데스크",
        features: [
          "상품문의 · 고객센터 문의 통합 인박스",
          "AI 답변 초안 즉시 생성 → 원클릭 전송",
          "반복 유형 자동화 승격",
          "반품·교환 자동 분류 + 규칙 기반 원터치 처리",
        ],
        requires: ["COUPANG_VENDOR_ID"],
        apis: "고객문의 6종 · 반품 7종 · 교환 4종",
      },
    ],
  },
  {
    title: "상품",
    cadence: "주 1회",
    pages: [
      {
        href: "/products",
        label: "내 상품",
        tagline: "지금 돈이 새고 있는 걸 찾아낸다",
        status: "live",
        group: "✍️ + 노출제한 진단",
        features: [
          "노출 제한 진단 — violationTypes(NO_VA_V2 / MOTA_V2 / ATTR)",
          "내 상품 목록 (승인상태 · 재고 · 가격)",
          "재고 0 자동 판매중지 / 입고 자동 재개",
          "가격 자동 조정 (마진 하한 가드)",
        ],
        requires: ["COUPANG_VENDOR_ID"],
        apis: "상품 22종",
      },
      {
        href: "/products/new",
        label: "상품 등록기",
        tagline: "건당 30~60분을 3~5분으로",
        status: "live",
        group: "✍️ AI 상품 등록기",
        features: [
          "도매꾹 상품번호로 자동 채움",
          "🔴 상세페이지 이미지를 비전 모델로 읽어 모델명·브랜드·KC인증 추출",
          "카테고리 메타 API에서 필수 구매옵션·상품정보고시 항목명 그대로 수집",
          "대표이미지는 thumb.original(600px+) 사용 — 썸네일(150px)은 반려됨",
          "AI가 상품명 · 상세설명 · 검색어 50개 생성",
        ],
        // 화면은 가동 중이다(app/products/new/page.tsx). 남은 것은 아래 한 가지뿐.
        blocker: "상세페이지 이미지에서 모델명 추출만 미완 (docs/IA.md §1)",
        apis: "카테고리 메타 · 브랜드 3종 · 상품 생성 · 도매꾹 상세",
      },
    ],
  },
  {
    title: "정산",
    cadence: "월 · 분기",
    pages: [
      {
        href: "/profit",
        label: "수익·정산",
        tagline: "얼마 벌었는지 처음으로 정확히 안다",
        status: "live",
        group: "💰 진짜 수익 계산기",
        features: [
          "원가 1회 입력 → 상품별 실마진 상시 표시",
          "적자 상품 자동 감지",
          "입금 예정 캘린더 (월/주/빠른 정산)",
          "수수료 · 배송비 · 반품비 분해",
        ],
        requires: ["COUPANG_VENDOR_ID"],
        apis: "정산 2종 (매출내역 · 지급내역)",
      },
      {
        href: "/ops",
        label: "판매 기록",
        tagline: "무엇이 잘 팔리고, 남고, 덜 돌아왔는지 날마다 쌓는다",
        status: "live",
        group: "운영 원장",
        features: [
          "주문 · 반품·취소 · 매출 인식을 원장에 적재 (재적재해도 중복 없음)",
          "카테고리 · 상품군 · 판매 방식별 판매 · 매출 · 실마진 · 반품률",
          "주 · 월 추이 차트",
          "못 이은 상품은 '연결 안 됨'으로 따로 센다",
        ],
        requires: ["COUPANG_VENDOR_ID"],
        apis: "발주서 · 반품 · 매출내역",
      },
      {
        href: "/tax",
        label: "세금 도우미",
        tagline: "분기마다 막막하지 않게",
        status: "live",
        group: "🧾 세금 도우미",
        features: [
          "부가세 신고용 집계표",
          "매입세액 자료 (수수료 · 광고비 세금계산서)",
          "세무사 전달용 파일",
        ],
        // 정산 API 를 직접 읽어 가동 중이다(app/tax/page.tsx) — 선행 조건은 vendorId 하나.
        requires: ["COUPANG_VENDOR_ID"],
      },
    ],
  },
];

export const TAIL: PageSpec[] = [
  {
    href: "/partner",
    label: "AI 파트너",
    tagline: "비서가 아니라 동업자",
    status: "live",
    group: "조언 · 방향성",
    features: [
      "실제 계정 데이터를 컨텍스트로 조언",
      "없는 데이터는 없다고 말함",
      "방향성 · 우선순위 상담",
    ],
  },
  {
    href: "/settings",
    label: "설정",
    tagline: "계산의 기준값을 여기서 정한다",
    status: "live",
    group: "연결 · 기준값",
    features: [
      "API 연결 상태 · 키 만료 D-30 알림",
      "카테고리별 수수료율표 (현재 10.9% 상한 가정)",
      "시드 키워드 관리",
      "마진 하한 · 목표 마진율",
      "자동화 on/off (되돌리기 어려운 작업은 기본 off)",
    ],
  },
];

export const ALL_PAGES: PageSpec[] = [
  HOME,
  ...SECTIONS.flatMap((s) => s.pages),
  ...TAIL,
];

export function findPage(href: string): PageSpec | undefined {
  return ALL_PAGES.find((p) => p.href === href);
}
