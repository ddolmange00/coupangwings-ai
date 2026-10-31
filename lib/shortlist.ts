/**
 * 승인 대기 컷 — 기대이익·근거 품질·수요/경쟁으로 상위 N건만 남긴다.
 * 규정 차단과 최소이익 미달은 순위 전에 탈락한다. 기대이익을 모르면 탈락시키지 않고 뒤로 민다.
 * 이 함수는 저장하지 않는다. 지우는 일도 없다.
 */

export interface RankCandidate {
  id: string;
  title: string;
  profitWon: number | null;
  marginRate: number | null;
  /** 클수록 가격 근거가 강하다. exact > confirmed > median > band > minmargin/floor > pool */
  evidenceRank: number;
  /** 팔린 흔적·리뷰. 없으면 null */
  demand: number | null;
  /** 판매처 수. 적을수록 앞. 없으면 null */
  competition: number | null;
  complianceBlock: boolean;
  complianceReason: string | null;
  /** 계산된 기대이익이 최소이익보다 작거나 최소마진율 미달. 이익을 모르면 false */
  belowMinProfit: boolean;
  /** 있으면 탈락 사유로 이 문장을 쓴다 */
  dropReason?: string | null;
}

export type RankKind = "shortlist" | "held" | "auto_drop";

export interface RankDecision {
  id: string;
  title: string;
  kind: RankKind;
  /** 탈락은 null. 숏리스트·보류는 1부터, 이익이 큰 쪽이 1 */
  rank: number | null;
  reason: string;
  profitWon: number | null;
}

const won = (n: number | null) => (n == null ? "모름" : `${Math.round(n).toLocaleString("ko-KR")}원`);

function compare(a: RankCandidate, b: RankCandidate): number {
  const pa = a.profitWon;
  const pb = b.profitWon;
  if (pa == null && pb != null) return 1;
  if (pa != null && pb == null) return -1;
  if (pa != null && pb != null && pa !== pb) return pb - pa;
  if (a.evidenceRank !== b.evidenceRank) return b.evidenceRank - a.evidenceRank;
  const da = a.demand ?? -1;
  const db = b.demand ?? -1;
  if (da !== db) return db - da;
  const ca = a.competition ?? Number.POSITIVE_INFINITY;
  const cb = b.competition ?? Number.POSITIVE_INFINITY;
  if (ca !== cb) return ca - cb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 상위 limit 건은 shortlist, 최소이익 미달·규정 차단은 auto_drop, 나머지는 held.
 * limit 는 1 이상으로 자른다.
 */
export function rankShortlist(items: readonly RankCandidate[], limit: number): RankDecision[] {
  const n = Math.max(1, Math.floor(limit));
  const dropped: RankDecision[] = [];
  const pool: RankCandidate[] = [];
  for (const item of items) {
    if (item.complianceBlock) {
      dropped.push({
        id: item.id,
        title: item.title,
        kind: "auto_drop",
        rank: null,
        profitWon: item.profitWon,
        reason: item.complianceReason?.trim() || "규정 차단",
      });
      continue;
    }
    if (item.belowMinProfit) {
      dropped.push({
        id: item.id,
        title: item.title,
        kind: "auto_drop",
        rank: null,
        profitWon: item.profitWon,
        reason: item.dropReason?.trim() || `기대이익 ${won(item.profitWon)}이 최소이익보다 낮습니다. 낮춰 팔지 않고 탈락합니다.`,
      });
      continue;
    }
    pool.push(item);
  }
  pool.sort(compare);
  const out: RankDecision[] = [...dropped];
  pool.forEach((item, index) => {
    const rank = index + 1;
    const profit = `기대이익 ${won(item.profitWon)}`;
    if (index < n) {
      out.push({
        id: item.id,
        title: item.title,
        kind: "shortlist",
        rank,
        profitWon: item.profitWon,
        reason: `상위 ${n}건 · ${rank}위 · ${profit}`,
      });
    } else {
      out.push({
        id: item.id,
        title: item.title,
        kind: "held",
        rank,
        profitWon: item.profitWon,
        reason: `상위 ${n}건 밖 · ${rank}위 · ${profit}`,
      });
    }
  });
  return out;
}

/** 가격 근거를 순위 점수로. 에이전트가 저장한 exact/median/minmargin 이 옛 priceBasis 보다 우선 */
export function evidenceRankOf(saleBasis: "exact" | "median" | "minmargin" | null, priceBasis: string | null): number {
  if (saleBasis === "exact") return 5;
  if (saleBasis === "median") return 3;
  if (saleBasis === "minmargin") return 1;
  switch (priceBasis) {
    case "confirmed":
      return 4;
    case "band":
      return 2;
    case "floor":
      return 1;
    default:
      return 0;
  }
}
