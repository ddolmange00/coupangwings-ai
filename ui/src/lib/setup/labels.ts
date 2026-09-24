import type { CriteriaField, EvidenceLevel, Grade, MarketInfo, SourcingCriteria, StockRisk } from "../api/contract/setup";

/** S6 구역·라벨·계산 — 순수 함수(시험 대상) */

export type SetupSection = "markets" | "criteria" | "automation" | "history" | "special";

export const SECTIONS: readonly { id: SetupSection; label: string }[] = [
  { id: "markets", label: "수집 시장" },
  { id: "criteria", label: "소싱 조건" },
  { id: "automation", label: "자동 실행" },
  { id: "history", label: "수집 이력" },
  { id: "special", label: "특수상품" },
];

export const FIELD_LABEL: Readonly<Record<CriteriaField, string>> = {
  minMarginRate: "최소 마진율 — 위탁",
  minMarginRateDome: "최소 마진율 — 사입",
  resale: "공급사 최소 재판매가",
  cost: "매입가 범위",
  evidence: "근거 수준",
  minGrade: "최소 등급",
  moq: "최소주문 상한",
  allow: "매입 경로",
  capital: "초기 발주금",
  risk: "품절 위험",
};

export const EVIDENCE: readonly { id: EvidenceLevel; label: string; hint: string }[] = [
  { id: "image", label: "사진 일치", hint: "사진까지 같은 것만 — 가장 확실, 후보가 적다" },
  { id: "confirmed", label: "확정 짝", hint: "브랜드·제목이 맞으면 통과(사진은 못 봤어도)" },
  { id: "any", label: "추천가만", hint: "추천가만 있어도 본다 — 마진은 제안" },
];
export const GRADES: readonly (Grade | null)[] = ["A", "B", "C", "D", null];
export const RISKS: readonly StockRisk[] = ["낮음", "보통", "높음", "미확인"];

/** 두 조건이 같은가(저장분과 화면 값 비교 — 키 순서와 무관) */
export function sameCriteria(a: SourcingCriteria, b: SourcingCriteria): boolean {
  return (
    a.minMarginRate === b.minMarginRate &&
    a.minMarginRateDome === b.minMarginRateDome &&
    a.cost.min === b.cost.min &&
    a.cost.max === b.cost.max &&
    a.maxMoq === b.maxMoq &&
    a.maxInitialCapital === b.maxInitialCapital &&
    a.allow.consign === b.allow.consign &&
    a.allow.purchase === b.allow.purchase &&
    a.allow.overseas === b.allow.overseas &&
    a.evidence === b.evidence &&
    a.minGrade === b.minGrade &&
    a.maxStockRisk === b.maxStockRisk &&
    a.sellPricePercentile === b.sellPricePercentile
  );
}

/** 가장 많이 막는 조건 하나를 한 단계 푼다 — "왜 없나"에서 "이러면 되나"로(CriteriaWorkbench.tsx loosen 계승). 풀 것이 없으면 null */
export function loosenOnce(c: SourcingCriteria, blockedBy: Partial<Record<CriteriaField, number>>): { field: CriteriaField; next: SourcingCriteria } | null {
  const worst = (Object.entries(blockedBy) as [CriteriaField, number][]).filter(([f, n]) => n > 0 && f !== "resale").sort((a, b) => b[1] - a[1])[0];
  if (!worst) return null;
  const [field] = worst;
  const round = (n: number) => Math.round(n * 100) / 100;
  const next: SourcingCriteria | null =
    field === "minMarginRate" ? { ...c, minMarginRate: round(Math.max(0, c.minMarginRate - 0.05)) }
    : field === "minMarginRateDome" ? { ...c, minMarginRateDome: round(Math.max(0, c.minMarginRateDome - 0.05)) }
    : field === "cost" ? { ...c, cost: { min: null, max: null } }
    : field === "evidence" ? { ...c, evidence: c.evidence === "image" ? "confirmed" : "any" }
    : field === "minGrade" ? { ...c, minGrade: c.minGrade === "A" ? "B" : c.minGrade === "B" ? "C" : null }
    : field === "moq" ? { ...c, maxMoq: null }
    : field === "allow" ? { ...c, allow: { consign: true, purchase: true, overseas: true } }
    : field === "capital" ? { ...c, maxInitialCapital: null }
    : field === "risk" ? { ...c, maxStockRisk: "미확인" }
    : null;
  return next ? { field, next } : null;
}

const n = (v: number) => v.toLocaleString("ko-KR");

/** "다음 수집 범위" 한 줄 — 켜기를 저장하면 바로 이 문구가 바뀐다(완료 조건 ②) */
export function scopeLine(focus: readonly string[], labels: readonly string[], markets: readonly MarketInfo[] | null, userSeeds: number): string {
  const on = labels.filter((l) => focus.includes(l));
  if (on.length === 0) return `다음 수집 범위 — 켜진 시장이 없습니다(사용자 시드 ${userSeeds}개만)`;
  const head = `다음 수집 범위 — 시장 ${on.length}/${labels.length}개`;
  if (!markets) return `${head} · 사용자 시드 ${userSeeds}개 (하위·시드 수는 카테고리 트리를 못 읽어 모름)`;
  const picked = markets.filter((m) => on.includes(m.label));
  const mids = picked.reduce((s, m) => s + m.midCount, 0);
  const leaves = picked.reduce((s, m) => s + m.leafCount, 0);
  const seeds = picked.reduce((s, m) => s + m.seedCount, 0);
  return `${head} · 중위 ${n(mids)} · 하위 ${n(leaves)} · 시드 최대 ${n(seeds)}개(시장 간 겹침 포함) + 사용자 시드 ${userSeeds}개`;
}

/** 시드 입력 — 쉼표·줄바꿈으로 나누고 앞뒤 공백·빈칸·중복을 뺀다 */
export function parseSeeds(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))];
}

export const pct = (r: number | null, d = 0) => (r === null ? "—" : `${(r * 100).toFixed(d)}%`);
export const won = (v: number | null) => (v === null ? "—" : `${n(Math.round(v))}원`);

/** 숫자 칸 — 빈칸 = 제한 없음(null). 못 읽으면 undefined(저장 막음) */
export function limitFrom(text: string): number | null | undefined {
  const t = text.replace(/[,\s원개]/g, "");
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
}
