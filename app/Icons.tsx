/**
 * 네비게이션 아이콘.
 *
 * 외부 아이콘 라이브러리를 추가하지 않고 인라인 SVG 로 둔다 — 의존성 0,
 * 다크모드는 currentColor 로 자동 대응, 번들 증가 없음.
 * 획 굵기·크기를 통일해야 나란히 놓았을 때 무게가 맞는다(1.5 / 18px).
 */
type P = { className?: string };

const base = (className?: string) => ({
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className: className ?? "size-[18px] shrink-0",
  "aria-hidden": true,
});

/** 대시보드 — 사분면 */
export const IconHome = ({ className }: P) => (
  <svg {...base(className)}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
);

/** 주문·배송 — 택배 상자 */
export const IconBox = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M21 8v8a2 2 0 0 1-1.1 1.8l-7 3.5a2 2 0 0 1-1.8 0l-7-3.5A2 2 0 0 1 3 16V8" />
    <path d="M3.3 7.1 12 11.5l8.7-4.4" />
    <path d="M12 11.5V21" />
    <path d="M11.1 2.2 4.1 5.7a2 2 0 0 0 0 3.6l7 3.5a2 2 0 0 0 1.8 0l7-3.5a2 2 0 0 0 0-3.6l-7-3.5a2 2 0 0 0-1.8 0Z" />
  </svg>
);

/** 문의·반품 — 말풍선 */
export const IconChat = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M20 15a2 2 0 0 1-2 2H8l-4 3V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2Z" />
    <path d="M8.5 9.5h7M8.5 12.5h4" />
  </svg>
);

/** 내 상품 — 태그 */
export const IconTag = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0l-7.2-7.2A2 2 0 0 1 3 13V5a2 2 0 0 1 2-2h8a2 2 0 0 1 1.4.6l7.2 7.2a2 2 0 0 1 0 2.6Z" />
    <circle cx="7.5" cy="7.5" r="1.3" />
  </svg>
);

/** 상품 등록기 — 더하기 */
export const IconPlus = ({ className }: P) => (
  <svg {...base(className)}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <path d="M12 8v8M8 12h8" />
  </svg>
);

/** 소싱 탐색기 — 돋보기 + 상승 */
export const IconSearch = ({ className }: P) => (
  <svg {...base(className)}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m20 20-4.4-4.4" />
    <path d="M8 12.2l2-2.4 1.8 1.6 2.2-3" />
  </svg>
);

/** 수익·정산 — 상승 그래프 */
export const IconChart = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M3 20h18" />
    <path d="m4.5 15 4.5-5 3.5 3 6.5-7.5" />
    <path d="M15 5.5h4v4" />
  </svg>
);

/** 판매 기록 — 묶음 막대 */
export const IconLedger = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M3 20h18" />
    <path d="M5 20v-6M8 20V9M13 20v-9M16 20V5" />
  </svg>
);

/** 세금 도우미 — 서류 */
export const IconDoc = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M14 3v5h5" />
    <path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7Z" />
    <path d="M8.5 13h7M8.5 16.5h4" />
  </svg>
);

/** AI 파트너 — 별 */
export const IconSpark = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M12 3.5 13.8 9 19 10.8 13.8 12.6 12 18 10.2 12.6 5 10.8 10.2 9Z" />
    <path d="M18.5 16.5 19.2 18.4 21 19l-1.8.7-.7 1.8-.7-1.8L16 19l1.8-.6Z" />
  </svg>
);

/** 성장 로드맵 — 단계별 계단 + 깃발 */
export const IconSteps = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M3 20h4v-5H3Zm7 0h4V10h-4Zm7 0h4V5h-4Z" />
    <path d="M3 20h18" />
  </svg>
);

/** 설정 — 슬라이더 */
export const IconGear = ({ className }: P) => (
  <svg {...base(className)}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </svg>
);

/** 라우트 → 아이콘. nav.ts 의 href 와 1:1로 맞춘다. */
export const ICONS: Record<string, (p: P) => React.ReactElement> = {
  "/": IconHome,
  "/orders": IconBox,
  "/cs": IconChat,
  "/products": IconTag,
  "/products/new": IconPlus,
  "/sourcing": IconSearch,
  "/growth": IconSteps,
  "/profit": IconChart,
  "/ops": IconLedger,
  "/tax": IconDoc,
  "/partner": IconSpark,
  "/settings": IconGear,
};
