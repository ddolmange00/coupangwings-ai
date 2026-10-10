/**
 * **상표 판독** 결과 모양 — 서버(lib/trademark.ts 판정 · lib/trademarkStore.ts 재료 모으기)와 화면(등록 게이트·검수 목록)이 같이 쓴다.
 * 순수 타입·판정 헬퍼만 둔다(node:fs 없음 — 화면 번들에 들어간다).
 *
 * 등급(대표님 2026-10-11 "상표권침해 판독"):
 *   BLOCK — 브랜드 + 모조품 표기("정품 공장"·"레플리카"·"미러급"·"~st" …) → 등록 거절. 사람 확인으로 풀 수 없다.
 *   GATE  — 제목·공급사 글·사진 글자·사진 로고에 브랜드(라이선스 캐릭터 포함) → 사람이 **이유를 적고** 확인해야 등록.
 *   IP    — 호환 표기만("아이폰 호환"·"갤럭시 전용"·"for iPhone") → 경고만(지명식 사용).
 * 🔴 판독 실패는 '없음'이 아니다 — 로고 판독을 못 한 사진은 unreadable 로 남기고 화면은 "판독 못 함"이라고 말한다.
 */

export type TrademarkLevel = "BLOCK" | "GATE" | "IP";
export type TrademarkWhere = "title" | "desc" | "photo" | "logo" | "kipris";
export type TrademarkConfidence = "high" | "medium" | "low";

export interface TrademarkEvidence {
  where: TrademarkWhere;
  /** 걸린 사전 표기(정규화 전 원문 그대로가 아니라 사전 별칭) — 사전에 없는 로고 이름이면 그 이름 */
  alias: string;
  /** 걸린 원문 조각(사람이 오탐을 바로 알아보게) */
  snippet: string;
  /** 사진에서 나온 것이면 그 사진 주소 */
  url: string | null;
  confidence: TrademarkConfidence;
  /** 호환 표기 문맥("호환"·"전용"·"for"·"~용 케이스")인가 */
  compat: boolean;
}

export interface TrademarkHit {
  /** 확인 표시(trademarkAck)의 키 — 브랜드마다 하나(tm-<브랜드 id>) */
  id: string;
  brand: string;
  /** 사전 id — 사전에 없는 로고 이름·KIPRIS 결과면 null */
  brandId: string | null;
  category: string | null;
  /** null = 약한 일치(판정에 안 씀 — 투명하게 보이기만) */
  level: TrademarkLevel | null;
  why: string;
  evidence: TrademarkEvidence[];
}

export interface CounterfeitSignal {
  label: string;
  strength: "strong" | "weak";
  where: TrademarkWhere;
  snippet: string;
  url: string | null;
}

export interface TrademarkLogoStatus {
  /** read = 고른 사진을 모두 읽음 · partial = 일부 못 읽음 · failed = 하나도 못 읽음 · not-run = 아직 안 물어봄 */
  status: "read" | "partial" | "failed" | "not-run";
  checkedAt: string | null;
  model: string | null;
  /** 물어본 사진 수 · 못 읽은 사진(판독 못 함 — '없음' 아님) */
  asked: number;
  unreadable: { url: string; error: string }[];
  note: string;
}

export interface TrademarkKiprisStatus {
  /** no-key = 키 없음(부르지 않음) · cached = 저장된 조회 결과를 씀 · not-needed = 사전에 없는 고유명사 후보가 없음 · error = 조회 실패 */
  status: "no-key" | "cached" | "not-needed" | "error";
  note: string;
  terms: { term: string; registered: boolean | null; marks: string[]; error: string | null }[];
}

export interface TrademarkVerdict {
  level: TrademarkLevel | null;
  hits: TrademarkHit[];
  signals: CounterfeitSignal[];
  logo: TrademarkLogoStatus;
  kipris: TrademarkKiprisStatus;
  /** 무엇을 봤나 — 사진 글자를 안 읽은 초안은 제목만 본 것이다 */
  checked: { titles: number; descLines: number; photoImages: number; logoImages: number };
  notes: string[];
  /** 판정 자체를 못 함(사전을 못 읽음 등) — 있으면 등록을 막는다(fail-closed) */
  reason: string | null;
}

/** 확인 이유 최소 글자 — 인증대상 아님 사유(listingRules CERT_EXEMPT_MIN)와 같은 기준 */
export const TRADEMARK_ACK_MIN = 10;

/** 확인 이유 보기 — 모두 TRADEMARK_ACK_MIN 이상(그대로 골라 쓸 수 있게) */
export const TRADEMARK_ACK_PRESETS: readonly string[] = [
  "정품 매입 증빙 있음(거래명세서·수입신고)",
  "권리자에게 판매 허락을 받았음",
  "상표 아님 — 일반 명사로 쓰인 말",
  "호환 표기 — 상표권자 제품이 아님을 밝힘",
];

export interface TrademarkAck {
  id: string;
  reason: string;
}

export const trademarkBlocks = (v: TrademarkVerdict | null | undefined): TrademarkHit[] => (v?.hits ?? []).filter((h) => h.level === "BLOCK");
export const trademarkGates = (v: TrademarkVerdict | null | undefined): TrademarkHit[] => (v?.hits ?? []).filter((h) => h.level === "GATE");

/** 확인이 빠졌거나 이유가 짧은 GATE 항목 — 서버(create)와 화면이 같은 함수로 본다 */
export function trademarkAckMissing(v: TrademarkVerdict | null | undefined, acks: readonly TrademarkAck[] | Record<string, string> | undefined): TrademarkHit[] {
  const map = new Map<string, string>(
    Array.isArray(acks) ? acks.map((a) => [a.id, a.reason] as const) : Object.entries(acks ?? {}),
  );
  return trademarkGates(v).filter((h) => (map.get(h.id) ?? "").trim().length < TRADEMARK_ACK_MIN);
}

const RANK: Record<TrademarkLevel, number> = { BLOCK: 3, GATE: 2, IP: 1 };

/**
 * 등록(create)이 거절하며 돌려준 상표 항목을 화면의 판정에 얹는다 — 제출한 상품명으로 새로 걸린 항목(등록 준비 때 없던 것)도 이유 칸이 뜨게.
 * 같은 id 는 서버 것으로 바꾸고 등급은 다시 센다. 판정이 없으면(옛 응답) 거절 항목만으로 만든다.
 */
export function mergeTrademarkHits(v: TrademarkVerdict | null | undefined, add: readonly TrademarkHit[]): TrademarkVerdict {
  const base: TrademarkVerdict = v ?? {
    level: null,
    hits: [],
    signals: [],
    logo: { status: "not-run", checkedAt: null, model: null, asked: 0, unreadable: [], note: "등록 거절 응답의 상표 항목만 보입니다" },
    kipris: { status: "no-key", note: "", terms: [] },
    checked: { titles: 0, descLines: 0, photoImages: 0, logoImages: 0 },
    notes: [],
    reason: null,
  };
  const hits = [...base.hits.filter((h) => !add.some((a) => a.id === h.id)), ...add];
  const level = hits.reduce<TrademarkLevel | null>((acc, h) => (h.level && (!acc || RANK[h.level] > RANK[acc]) ? h.level : acc), null);
  return { ...base, hits, level };
}

export const WHERE_WORD: Readonly<Record<TrademarkWhere, string>> = {
  title: "상품명",
  desc: "공급사 글",
  photo: "사진 글자",
  logo: "사진 로고",
  kipris: "특허청 상표",
};

/** 한 줄 요약 — "트레이더 조(사진 글자·상품명)" */
export function hitSummary(h: TrademarkHit): string {
  const where = [...new Set(h.evidence.filter((e) => e.confidence !== "low").map((e) => WHERE_WORD[e.where]))];
  return `${h.brand}${where.length ? `(${where.join("·")})` : ""}`;
}

/** 검수 목록 행 배지 — 목록 응답(DraftListRow.trademark) */
export interface TrademarkBadge {
  level: TrademarkLevel;
  brands: string[];
}
