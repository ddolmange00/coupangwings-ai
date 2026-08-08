/**
 * 성장 로드맵 — 매출 단계별 체크리스트.
 *
 * 근거: docs/SOURCING-REPORT.md (4갈래 조사 종합) + docs/RESEARCH.md 미확인 목록.
 * 🔴 각 항목에 **왜**(근거 한 줄)와 **앱 내 관련 화면**을 붙인다. 근거 없는 체크리스트는
 *    할 일 목록일 뿐이고, 대표님이 "왜 이걸 지금 해야 하나"를 판단할 수 없다.
 *
 * 구조 자체가 AI 상담 컨텍스트로 쓰인다(대표님 요구) — 체크 상태 + 근거가 그대로
 * 프롬프트에 실린다. DIFY·로컬 LLM 으로 옮겨도 이 JSON 이 그대로 입력이 된다.
 */

export interface RoadmapItem {
  id: string;
  label: string;
  /** 왜 해야 하는가 — 조사 출처를 함께 */
  why: string;
  /** 앱 내 관련 화면 */
  href?: string;
  /** 선택 항목(카테고리에 따라 해당 없음) */
  optional?: boolean;
}

export interface RoadmapStage {
  id: string;
  title: string;
  /** 이 단계의 매출 구간 */
  range: string;
  items: RoadmapItem[];
}

export const ROADMAP: RoadmapStage[] = [
  {
    id: "s0",
    title: "0단계 · 준비",
    range: "등록 전",
    items: [
      {
        id: "biz-reg",
        label: "사업자등록 (업종코드 525101 전자상거래 소매업)",
        why: "통신판매 사업자 자격 요건. 연매출 1.2억이면 간이과세 불가 — 일반과세자다(CLAUDE.md §1.3).",
      },
      {
        id: "telecom-reg",
        label: "통신판매업 신고",
        why: "연매출 1.2억 규모는 신고 면제 대상이 아니다(SOURCING-REPORT §2 S0).",
      },
      {
        id: "consign-notice",
        label: "위탁판매 고지 문구 확인",
        why: "구매자 배송정보를 공급사에 넘기는 것이 위탁의 동작이다. 고지 없이 하면 개인정보보호법 위반 — 합의금 50만원/건 실사례(§4-3). 등록기가 자동 삽입한다.",
        href: "/products/new",
      },
      {
        id: "margin-floor",
        label: "마진 하한 설정",
        why: "쿠팡 가격조정 자동 하향이 실존 위협이다(민변 1차 신고, §4-5). 하한이 있어야 감시가 된다.",
        href: "/settings",
      },
      {
        id: "license-check",
        label: "카테고리별 인허가 확인 (식품·건기식·화장품·의료기기)",
        why: "건기식 5년/5천만, 화장품 3년/3천만 — 무신고 판매는 형사처벌이다(§5).",
        href: "/sourcing",
        optional: true,
      },
    ],
  },
  {
    id: "s1",
    title: "1단계 · 첫 등록",
    range: "매출 0 → 1",
    items: [
      {
        id: "pick5",
        label: "소싱 리포트에서 후보 5개 선별 (합법성 통과 · 마진 30%↑ · 난이도 쉬움)",
        why: "퍼널 실측: 10개 조사 → 1~2개 통과가 정상이다(§2). 마진 30%는 광고를 태울 수 있는 하한(§2 S5).",
        href: "/sourcing",
      },
      {
        id: "differentiate",
        label: "차별화 설계 (1+1·세트 구성·직접 촬영)",
        why: "동일 등록 금지 【합의 6】 — 도매처 상세 복붙은 저작권 + 아이템위너 묶임 + 계정정지 3중 리스크(§2 S8·§4-4).",
      },
      {
        id: "first-listing",
        label: "첫 상품 등록",
        why: "등록 자체가 테스트다. 위탁은 무재고로 '팔리는지'를 검증하는 도구다(§1.1 최강 합의).",
        href: "/products/new",
      },
      {
        id: "cost-input",
        label: "원가 입력",
        why: "원가가 없으면 마진·손익분기·가격 하한 경보가 전부 판정 불가로 남는다.",
        href: "/orders",
      },
    ],
  },
  {
    id: "s2",
    title: "2단계 · 첫 판매",
    range: "→ 월 100만원",
    items: [
      {
        id: "approve-flow",
        label: "첫 주문 승인 플로우 확인",
        why: "자동 접수하지 않는다. 내 상품 상태와 예상 수익을 보고 승인하는 흐름을 한 번 겪어봐야 한다.",
        href: "/orders",
      },
      {
        id: "settle-measure",
        label: "🔴 첫 정산 실측 — 수수료율·정산주기 확정",
        why: "RESEARCH 미확인 2건이 여기서 풀린다: ①결제 2.9% 근거(공식 페이지는 '이중 부과 없음' 명시) ②정산 스케줄 실값. 지금은 보수적 15.2%·통설 30일로 계산 중이다(§3.6).",
        href: "/profit",
      },
      {
        id: "return-rate",
        label: "반품률 실측 시작",
        why: "업계 7.8% 사례가 있지만 기본값으로 쓰지 않는다 — 내 계정 실측이 아니면 거짓 원가다(§3).",
        href: "/cs",
      },
      {
        id: "find-winner",
        label: "반응 상품 식별",
        why: "28일 조회·판매로 반응을 본다. 무반응은 교체, 반응은 사입 승격 후보다(§2 S9).",
        href: "/products",
      },
    ],
  },
  {
    id: "s3",
    title: "3단계 · 확장",
    range: "→ 월 300만원",
    items: [
      {
        id: "promote-purchase",
        label: "반응 상품 사입 승격 검토 (해외 원가 비교)",
        why: "위탁 실효 마진 10~20% vs 사입 40~50%. 반응 온 상품만 사입으로 올려 마진을 넓힌다(§1.1).",
        href: "/sourcing",
      },
      {
        id: "roas",
        label: "광고 ROAS 실측 (최소 ROAS = 1 ÷ 마진율)",
        why: "마진율 24.8%면 ROAS 403%가 손익분기다. 저마진 상품은 광고를 못 태운다(§1.2).",
      },
      {
        id: "watch-scale",
        label: "품절 감시 강화 검토 (일 주문이 늘면 백그라운드 감시)",
        why: "품절은 위탁 1번 사망원인이다 — 품절 → 판매자점수 하락 → 아이템위너 박탈 → 판매중지(§4-1).",
        href: "/products",
      },
    ],
  },
  {
    id: "s4",
    title: "4단계 · 목표",
    range: "→ 월 1,000만원",
    items: [
      {
        id: "aov-shift",
        label: "객단가 5만원 축 비중 확대",
        why: "1만원 객단가면 하루 33건, 5만원이면 하루 6.7건이다. 본업 병행은 객단가가 결정한다(CLAUDE.md §1.1 · §1.2 외부 검증).",
        href: "/sourcing",
      },
      {
        id: "working-capital",
        label: "운전자본 점검 (정산 지연 × 매입 선결제)",
        why: "'팔릴수록 망한다' — 월 1,000만 매출이면 운전자본 약 1,200만원이 묶인다(§4-2).",
        href: "/profit",
      },
      {
        id: "tax",
        label: "세금 도우미 (부가세 연 2회)",
        why: "일반과세자는 부가세 신고 연 2회. 매입세액 공제를 위해 세금계산서를 챙겨야 한다(CLAUDE.md §1.3).",
        href: "/tax",
      },
    ],
  },
];

export const ALL_ITEM_IDS = ROADMAP.flatMap((s) => s.items.map((i) => i.id));

/** 현재 단계 = 아직 다 못 끝낸 첫 단계 */
export function currentStage(checked: Record<string, boolean>): {
  stage: RoadmapStage;
  done: number;
  total: number;
  next: RoadmapItem | null;
} {
  for (const s of ROADMAP) {
    const required = s.items.filter((i) => !i.optional);
    const done = required.filter((i) => checked[i.id]).length;
    if (done < required.length) {
      const next = required.find((i) => !checked[i.id]) ?? null;
      return { stage: s, done, total: required.length, next };
    }
  }
  const last = ROADMAP[ROADMAP.length - 1];
  return { stage: last, done: last.items.length, total: last.items.length, next: null };
}
