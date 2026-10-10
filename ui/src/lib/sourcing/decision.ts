import type { KeywordReason, KeywordRow } from "../api/contract/keywords";
import type { KeywordCandidate, KeywordEconomics } from "../api/contract/skus";
import { EXCLUDED_KIND_LABEL, won } from "./format.ts";

/**
 * S2 키워드 표의 "한 줄 결론" — 순수 함수(시험 대상). 대표님 2026-10-10: "뭘 알아볼 수가 없어" →
 * 행마다 ① 팔 만한가(결론) ② 왜(사유 한 줄, 전문은 펼침) ③ 대표 후보 상품의 매입가 → 판매가 → 1개당 남는 돈을 보인다.
 * 🔴 돈 숫자는 **구체 상품 하나**(SKU·초안 — contract/skus.ts KeywordEconomics)의 것만. 키워드 평균으로 만들지 않는다.
 *    후보가 없으면 "후보 상품 없음"(0 이 아니라 아직 안 찾음), 못 읽었으면 "못 읽음 — 사유".
 */

/** 키워드별 대표 후보 읽기 상태 — loading 받는 중 · failed 못 읽음 · ok(row null = 후보 상품 없음) */
export type EconState =
  | { kind: "loading" }
  | { kind: "failed"; reason: string }
  | { kind: "ok"; row: KeywordEconomics | null; competition: { label: string; note: string } | null };

/** 결론 톤 — go 팔 만함 · check 확인할 것 있음 · wait 아직 판단 재료 부족 · stop 팔지 않음. 색만으로 뜻을 싣지 않는다(글리프·글자 함께) */
export type Tone = "go" | "check" | "wait" | "stop";

export interface Decision {
  tone: Tone;
  /** 한 줄 결론 */
  head: string;
  /** 다음에 할 일(펼침·화면 읽기) */
  next: string;
}

/**
 * 판매가가 매입가의 이 배수 이상이면 "같은 상품인지 확인" — 실측(2026-10-10 운영 초안 515건): 판매가/매입가 중앙 1.89배 · 90% 5.83배 ·
 * 99% 46.6배 · 최대 963배. 5배 이상 73건(14%)은 대개 다른 상품과 짝지어진 판매가(예: 6,300원 2.5L 보관통 ↔ 121,000원 진공 사료통).
 * 판정을 바꾸지 않고(서버 judgeSale 그대로) 화면이 "확인 필요"로 올려 첫 줄에 세우지 않는다.
 */
export const PRICE_RATIO_ALERT = 5;

export function priceRatioAlert(c: Pick<KeywordCandidate, "cost" | "sellPrice">): string | null {
  if (c.cost === null || c.sellPrice === null || c.cost <= 0) return null;
  const ratio = c.sellPrice / c.cost;
  if (ratio < PRICE_RATIO_ALERT) return null;
  return `판매가가 매입가의 ${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}배 — 같은 상품과 비교한 값인지 확인하십시오`;
}

/** 키워드 판정어 → 결론 머리(후보 정보가 없을 때) */
function laneHead(row: KeywordRow): { tone: Tone; head: string } {
  if (row.lane === "통과") return { tone: "wait", head: "수요 신호 좋음" };
  if (row.lane === "확인 대기") return { tone: "wait", head: "판단 재료 부족" };
  if (row.lane === "제외") return { tone: "stop", head: `팔지 않음 — ${row.excludedKind ? EXCLUDED_KIND_LABEL[row.excludedKind] : "제외"}` };
  return { tone: "wait", head: "분류 대기 — 상품성 판정 전" };
}

export function keywordDecision(row: KeywordRow, econ: EconState): Decision {
  const base = laneHead(row);
  if (row.lane === "제외") return { ...base, next: "제외 사유를 보고, 판정이 틀렸으면 상세에서 직접 조회" };
  if (row.lane === null) return { ...base, next: "다음 수집 때 상품성 분류가 끝나면 추천 풀에 들어옵니다" };
  if (econ.kind === "loading") return { ...base, head: `${base.head} · 후보 상품 확인 중`, next: "후보 상품 정보를 받는 중" };
  if (econ.kind === "failed") return { ...base, head: `${base.head} · 후보 정보 못 읽음`, next: `후보 상품 정보를 못 읽었습니다 — ${econ.reason}` };
  const e = econ.row;
  if (e === null) {
    return row.lane === "통과"
      ? { tone: "wait", head: "수요 신호 좋음 · 아직 상품을 안 찾음", next: "상세에서 [빠른 조회]로 후보 상품을 찾으십시오" }
      : { tone: "wait", head: "판단 재료 부족 · 후보 상품 없음", next: "미확인 재료를 보고 더 볼지 정하십시오" };
  }
  const b = e.best;
  if (b.judgement === "추천") {
    const alert = priceRatioAlert(b);
    if (alert) return { tone: "check", head: "남는 후보 있음 · 판매가 확인 필요", next: alert };
    const unit = b.marginUnit === null ? "" : ` 대표 후보는 1개당 ${won(b.marginUnit)} 남습니다.`;
    return { tone: "go", head: `팔 만함 · 남는 후보 ${e.recommended}개`, next: `최소마진을 넘는 후보 ${e.recommended}개.${unit} 대표 후보를 열어 등록을 준비하십시오` };
  }
  if (b.judgement === "비추천") {
    const rest = e.unpriced > 0 ? ` · ${e.unpriced}개는 값 확인 전` : "";
    return { tone: "check", head: `후보 ${e.below}개 최소마진 미달${rest}`, next: "더 싼 매입처를 찾거나 다른 키워드로 넘어가십시오" };
  }
  return { tone: "check", head: `후보 ${e.candidates}개 · 원가·판매가 확인 전`, next: "후보 상품을 열어 시장가 대조를 하십시오" };
}

/**
 * 사유 한 줄 — 좋은 점 첫 문장 그대로(자르지 않는다 — 화면이 두 줄로 접고 펼침에 전문). 없으면 주의 첫 문장, 둘 다 없으면 미확인 수.
 * cautions·unknowns = 함께 보일 수(칩). 빈 배열이면 null(사유 기록 없음).
 */
export function reasonLine(reasons: readonly KeywordReason[]): { text: string; tone: KeywordReason["tone"]; cautions: number; unknowns: number } | null {
  if (reasons.length === 0) return null;
  const good = reasons.find((r) => r.tone === "good");
  const caution = reasons.find((r) => r.tone === "caution");
  const cautions = reasons.filter((r) => r.tone === "caution").length;
  const unknowns = reasons.filter((r) => r.tone === "unknown").length;
  if (good) return { text: good.text, tone: "good", cautions, unknowns };
  if (caution) return { text: caution.text, tone: "caution", cautions: cautions - 1, unknowns };
  return { text: `판단 재료가 없습니다 — 미확인 ${unknowns}건`, tone: "unknown", cautions: 0, unknowns: 0 };
}

/**
 * 목록 안 순위 — 점수 큰 순(같은 점수는 같은 순위, 다음 순위는 건너뛴다 "1·2·2·4"). 점수 없는 행은 순위 없음.
 * 등급(A~D)은 추천 풀 전체 기준이라 오늘 목록 안에서는 거의 전부 A 다(2026-10-10 운영 24행 전부 A 86~93) — 목록 안 구별은 이 순위로 한다.
 * tier = 사분위 말(4행 이상일 때만 — 3행 이하는 순위만): 상위 25% · 중상 · 중하 · 하위 25%.
 */
export interface Rank {
  rank: number;
  of: number;
  tier: string | null;
}

export function rankWithin<T>(rows: readonly T[], key: (r: T) => string, score: (r: T) => number | null): Map<string, Rank> {
  const scored = rows.filter((r) => score(r) !== null).sort((a, b) => (score(b) as number) - (score(a) as number));
  const out = new Map<string, Rank>();
  const n = scored.length;
  let prev: number | null = null;
  let rank = 0;
  scored.forEach((r, i) => {
    const s = score(r) as number;
    if (prev === null || s !== prev) rank = i + 1;
    prev = s;
    out.set(key(r), { rank, of: n, tier: n >= 4 ? tierOf(rank, n) : null });
  });
  return out;
}

function tierOf(rank: number, n: number): string {
  const p = (rank - 1) / n;
  if (p < 0.25) return "상위 25%";
  if (p < 0.5) return "중상";
  if (p < 0.75) return "중하";
  return "하위 25%";
}

/** 대표 후보 칸 아래 줄 — "후보 3개 · 초안 승인함" 처럼 몇 개 중 무엇인지 */
export function candidateNote(e: KeywordEconomics, draftLabel: (s: NonNullable<KeywordCandidate["draftStatus"]>) => string): string {
  const where = e.best.source === "draft" && e.best.draftStatus ? `초안 ${draftLabel(e.best.draftStatus)}` : "상품 대조";
  return `후보 ${e.candidates}개 · ${where}`;
}
