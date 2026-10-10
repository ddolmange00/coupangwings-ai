import type { Fail } from "../src/lib/api/contract/common.ts";
import type {
  CollectRes,
  KeywordCandidate,
  KeywordDetailRes,
  LookupRes,
  MatchRes,
  SearchCategory,
  SearchRes,
  SkuRow,
  SkusRes,
} from "../src/lib/api/contract/keywordDetail.ts";
import type { KeywordReason, KeywordRow, KeywordScope, KeywordsRes, TreeRes, WatchRes } from "../src/lib/api/contract/keywords.ts";
import type { KeywordCandidate as EconCandidate, KeywordEconomicsRes } from "../src/lib/api/contract/skus.ts";

/**
 * 가짜 S2·S3 응답(dev:mock 전용) — 목업(S2/S3)의 8개 키워드 + 제외·분류 대기 몇 개.
 * 시나리오 쿠키: mock_sourcing = ok(기본) · nosnapshot(#10 409) · treefail(#9 500) · econfail(#17k 500).
 * ★·숨김·검색·조회는 메모리에만 남는다(서버를 다시 켜면 처음으로).
 */

const now = () => new Date().toISOString();
const ok = <T extends object>(body: T) => ({ ok: true as const, asOf: now(), ...body });

type Seed = [kw: string, top: string, mid: string, qc: number, bid: number, sup: number, cov: number, score: number, grade: KeywordRow["grade"], lane: KeywordRow["lane"], reason: string];

const SEEDS: Seed[] = [
  ["요가매트", "스포츠/레저", "요가/필라테스", 48200, 610, 42, 0.86, 78, "A", "통과", "수요·공급이 모두 충분하고 클릭단가가 중간 구간입니다"],
  ["경추베개", "생활용품", "침구", 22900, 540, 18, 0.8, 74, "A", "통과", "꾸준한 수요에 같은 상품 짝이 확정되어 있습니다"],
  ["캠핑의자", "스포츠/레저", "캠핑", 35100, 720, 27, 0.71, 69, "B", "통과", "계절 상승 구간입니다. 시세 밴드 표본이 적어 가격 확인이 필요합니다"],
  ["선반", "가구/인테리어", "수납가구", 40800, 480, 31, 0.77, 64, "B", "통과", "수요는 넓고 공급 후보가 많습니다"],
  ["행거", "생활용품", "수납/정리", 61400, 430, 55, 0.9, 66, "B", "확인 대기", "최근 3회 열람분이 모두 이익 하한에서 차단되었습니다"],
  ["홈캠", "가전/디지털", "영상가전", 29700, 890, 12, 0.58, 61, "B", "확인 대기", "KC 인증 여부를 확인해야 합니다"],
  ["식탁의자", "가구/인테리어", "의자", 18300, 520, 22, 0.74, 58, "C", "통과", "수요는 작지만 안정적입니다"],
  ["수납박스", "생활용품", "수납/정리", 27600, 350, 64, 0.88, 55, "C", "통과", "공급은 많지만 클릭단가가 낮아 수익성 근거가 약합니다"],
];

/**
 * 사유 카드(keywords.ts KeywordReason) — 좋은 점만·좋은 점+주의+미확인·주의만·미확인만을 섞는다. 나머지는 빈 배열(옛 채점 = "사유 기록 없음").
 */
const REASONS: Record<string, KeywordReason[]> = {
  요가매트: [
    { signal: "salesVelocity", tone: "good", text: "최근 14일 같은 상품 3개 리뷰 +1,240건(주 +620) · 풀 상위 5%", asOf: "2026-09-24" },
    { signal: "searchMomentum", tone: "good", text: "월 검색 4주 새 +18%(스냅샷 4개)", asOf: "2026-09-24" },
    { signal: "overheat", tone: "caution", text: "광고 경쟁 깊이 15 — 풀 상위 10%", asOf: "2026-09-23" },
    { signal: "myResults", tone: "unknown", text: "내 판매 기록 없음 — 이 키워드로 판 적이 없습니다", asOf: null },
  ],
  경추베개: [
    { signal: "myResults", tone: "good", text: "지난 30일 내 판매 12건 · 반품 0건", asOf: "2026-09-24" },
    { signal: "supplyStability", tone: "good", text: "도매 매물 18개가 4주째 유지", asOf: "2026-09-24" },
  ],
  캠핑의자: [
    { signal: "seasonality", tone: "good", text: "작년 같은 달 대비 검색 +42% — 가을 캠핑 상승 구간 진입", asOf: "2026-09-20" },
    { signal: "supplyStability", tone: "caution", text: "도매 매물 2주 새 27 → 19개(-30%)", asOf: "2026-09-24" },
    { signal: "overheat", tone: "caution", text: "파워링크 3위 단가 4주 새 +35%", asOf: "2026-09-24" },
  ],
  행거: [
    { signal: "supplyStability", tone: "caution", text: "도매 원가 중앙 4주 새 +12%", asOf: "2026-09-22" },
    { signal: "salesVelocity", tone: "unknown", text: "판매 흔적 재료 없음 — 같은 상품 리뷰를 아직 받지 않았습니다", asOf: null },
  ],
  홈캠: [
    { signal: "salesVelocity", tone: "unknown", text: "판매 흔적 재료 없음 — 같은 상품 짝이 없습니다", asOf: null },
    { signal: "seasonality", tone: "unknown", text: "12개월 추이 없음 — 직접 검색 조회 전", asOf: null },
  ],
};

const watch = new Map<string, "starred" | "excluded">([["경추베개", "starred"]]);
const searched = new Map<string, KeywordRow>();

function row(s: Seed): KeywordRow {
  const [keyword, top, mid, monthlyQc, bid3, supplyCount, coverage, score, grade, lane, reason] = s;
  return { keyword, top, mid, categorySource: "쿠팡 판정", monthlyQc, bid3, supplyCount, coverage, score, grade, lane, excludedKind: null, reason, watch: watch.get(keyword) ?? null, reasons: REASONS[keyword] ?? [] };
}

const EXCLUDED: KeywordRow[] = [
  { keyword: "홍삼 선물세트", top: "생활용품", mid: "수납/정리", categorySource: "수집 계보", monthlyQc: 15400, bid3: 980, supplyCount: 30, coverage: null, score: null, grade: null, lane: "제외", excludedKind: "legal", reason: "건강기능식품 — 판매 허가 필요", watch: null, reasons: [] },
  { keyword: "이사 업체", top: "생활용품", mid: "수납/정리", categorySource: "수집 계보", monthlyQc: 22000, bid3: 2400, supplyCount: 0, coverage: null, score: null, grade: null, lane: "제외", excludedKind: "nonProduct", reason: "비상품 판정 — 서비스 검색어", watch: null, reasons: [] },
];
const UNCLASSIFIED: KeywordRow = { keyword: "리빙박스 대형", top: "생활용품", mid: "수납/정리", categorySource: "수집 계보", monthlyQc: 9100, bid3: 300, supplyCount: 40, coverage: null, score: null, grade: null, lane: null, excludedKind: null, reason: "분류 대기 — 상품성 분류(비상품·소싱 적합) 전이라 추천 풀에 아직 들어가지 않았습니다", watch: null, reasons: [] };

function allRows(): KeywordRow[] {
  return [...SEEDS.map(row), UNCLASSIFIED, ...EXCLUDED];
}

/**
 * 가짜 큐레이션 시장 — 실제 규칙(rust/server/src/sourcing.rs build_tree)과 같은 모양: 소속 경로 = "상위 > 중위"(가짜 행은 두 단계뿐).
 * 앵커가 하나면 칸 = 그 아래 분류, 여럿이면 앵커마다(0 개 칸도 그대로 — 홈 인테리어의 조명).
 */
const MARKETS: { label: string; note: string; enabled: boolean; anchors: string[]; exclude: string[] }[] = [
  { label: "생활·수납", note: "생활용품 전체", enabled: true, anchors: ["생활용품"], exclude: [] },
  { label: "레저", note: "스포츠/레저", enabled: true, anchors: ["스포츠/레저"], exclude: [] },
  { label: "홈 인테리어", note: "가구/인테리어 중 수납가구·의자·조명만", enabled: true, anchors: ["가구/인테리어 > 수납가구", "가구/인테리어 > 의자", "가구/인테리어 > 조명"], exclude: [] },
  { label: "가전", note: "가전/디지털", enabled: true, anchors: ["가전/디지털"], exclude: ["가전/디지털 > 대형가전"] },
  { label: "식품", note: "꺼짐", enabled: false, anchors: ["식품"], exclude: [] },
];

const pathOf = (r: KeywordRow) => (r.top === null ? null : r.mid ? `${r.top} > ${r.mid}` : r.top);
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix} > `);
const inMarket = (m: (typeof MARKETS)[number], r: KeywordRow) => {
  const path = pathOf(r);
  return path !== null && m.anchors.some((a) => under(path, a)) && !m.exclude.some((e) => under(path, e));
};
/** 통과 = 채점 행이 있는 통과(계약 TreeMarket.passed) */
const passedOf = (rows: KeywordRow[]) => rows.filter((r) => r.lane === "통과" && r.score !== null).length;

function tree(): TreeRes {
  const rows = allRows();
  return ok({
    snapshotDate: "2026-09-24",
    scoredSnapshotDate: "2026-09-24",
    scopeLabel: "월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드",
    countsReason: null,
    markets: MARKETS.map((m) => {
      const mine = rows.filter((r) => inMarket(m, r));
      const [single] = m.anchors;
      const nodes =
        m.anchors.length === 1 && single !== undefined
          ? [...new Set(mine.map((r) => pathOf(r)!).filter((p) => p.startsWith(`${single} > `)).map((p) => p.slice(single.length + 3).split(" > ")[0]!))]
              .map((label) => {
                const path = `${single} > ${label}`;
                const rs = mine.filter((r) => under(pathOf(r)!, path));
                return { label, path, keywords: rs.length, passed: passedOf(rs) };
              })
              .sort((x, y) => y.keywords - x.keywords || x.label.localeCompare(y.label))
          : m.anchors.map((a) => {
              const rs = mine.filter((r) => under(pathOf(r)!, a));
              return { label: a.split(" > ").at(-1)!, path: a, keywords: rs.length, passed: passedOf(rs) };
            });
      return { label: m.label, note: m.note, enabled: m.enabled, anchors: m.anchors, keywords: mine.length, passed: passedOf(mine), nodes };
    }),
    unknownFocus: [],
    settingsReason: null,
  });
}

function keywords(sp: URLSearchParams): KeywordsRes | Fail {
  const scope = (sp.get("scope") ?? "recommend") as KeywordScope;
  const top = sp.get("top");
  const mid = sp.get("mid");
  const q = sp.get("q");
  const m = sp.get("m");
  const sub = sp.get("sub");
  let rows = allRows();
  if (scope === "market") {
    const market = MARKETS.find((x) => x.label === m);
    if (!m) return { ok: false, reason: "scope=market 에는 m(시장 이름)이 필요합니다" };
    if (!market) return { ok: false, reason: `모르는 시장 '${m}' — 큐레이션 시장 목록에 없습니다` };
    if (sub && !market.anchors.some((a) => under(sub, a))) return { ok: false, reason: `sub '${sub}' 는 ${m} 시장의 기준 분류 안이 아닙니다` };
    rows = rows.filter((r) => inMarket(market, r) && (!sub || under(pathOf(r)!, sub)));
  }
  if (scope === "recommend") rows = rows.filter((r) => r.lane === "통과" || r.lane === "확인 대기");
  if (scope === "starred") rows = rows.filter((r) => watch.get(r.keyword) === "starred");
  if (scope === "search") {
    if (!q) return { ok: false, reason: "검색 범위에는 q 가 필요합니다" };
    const found = new Map(rows.filter((r) => r.keyword.includes(q)).map((r) => [r.keyword, r]));
    for (const [k, r] of searched) if (k.includes(q)) found.set(k, r);
    rows = [...found.values()];
  }
  if (top) rows = rows.filter((r) => r.top === top);
  if (mid) rows = rows.filter((r) => r.mid === mid);
  if (q && scope !== "search") rows = rows.filter((r) => r.keyword.includes(q));
  const v = sp.get("verdict");
  if (v) rows = rows.filter((r) => r.lane === v);
  const minQc = Number(sp.get("minQc") ?? NaN);
  if (!Number.isNaN(minQc)) rows = rows.filter((r) => r.monthlyQc !== null && r.monthlyQc >= minQc);
  const minSupply = Number(sp.get("minSupply") ?? NaN);
  if (!Number.isNaN(minSupply)) rows = rows.filter((r) => r.supplyCount !== null && r.supplyCount >= minSupply);
  const minCov = Number(sp.get("minCoverage") ?? NaN);
  if (!Number.isNaN(minCov)) rows = rows.filter((r) => r.coverage !== null && r.coverage >= minCov);
  const starred = allRows().filter((r) => watch.get(r.keyword) === "starred");
  return ok({
    scope,
    snapshotDate: "2026-09-24",
    scoredSnapshotDate: "2026-09-24",
    scoredAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
    populationLabel: scope === "market" ? `${m}${sub ? ` › ${sub.split(" > ").at(-1)}` : ""} · 월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드` : scope === "cat" ? `${top}${mid ? ` › ${mid}` : ""} · 월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드` : scope === "starred" ? "★ 확정한 키워드 전부" : scope === "search" ? `저장분에서 ‘${q}’ 을(를) 포함하는 키워드` : "채점 스냅샷의 추천 풀(법무·범위 제외 뺀 저장분)",
    filters: { top, mid, market: scope === "market" ? m : null, sub: scope === "market" ? sub : null, q, verdict: (v as KeywordRow["lane"]) ?? null, minQc: null, minSupply: null, minCoverage: null },
    rows,
    total: rows.length,
    truncated: false,
    excluded: scope === "recommend"
      ? { total: 5, legal: 3, scope: 2, nonProduct: 0, hardGate: null, noSupply: null, outOfRange: null, rejected: null, unclassified: 1 }
      : { total: rows.filter((r) => r.lane === "제외").length, legal: 1, scope: 0, nonProduct: 1, hardGate: 0, noSupply: 0, outOfRange: 0, rejected: 0, unclassified: 1 },
    gradeBasis: "percentile",
    recommend: scope === "recommend" ? { poolSize: 212, totals: { passed: 6, pending: 2, legalExcluded: 3, scopeExcluded: 2, unclassified: 1 }, limit: 12, perMid: 3, unresolved: [] } : null,
    portfolio: scope === "starred" ? { topics: [{ topic: "침구", n: starred.length }], total: starred.length, warning: null } : null,
  });
}

function candidate(r: KeywordRow): KeywordCandidate {
  const trend = [52, 55, 60, 58, 63, 70, 74, 72, 69, 66, 71, 76];
  const qc = r.monthlyQc ?? 0;
  return {
    keyword: r.keyword,
    origin: "snapshot",
    category: { cid: "50000001", path: `${r.top}>${r.mid}`, rank: null, source: "coupang-predict" },
    exclusion: null,
    score: r.score ?? 0,
    grade: r.grade,
    action: null,
    scored: {
      score: r.score ?? 0,
      components: [
        { key: "demand", label: "수요", value: Math.min(1, qc / 60000), weight: 30, raw: `${qc.toLocaleString("ko-KR")}회 / 월`, source: "네이버 검색광고 · 수집 스냅샷", formula: "log(월 검색) 정규화" },
        { key: "bid", label: "클릭단가 3위", value: r.bid3 === null ? null : Math.min(1, r.bid3 / 1000), weight: 25, raw: r.bid3 === null ? "미확인" : `${r.bid3.toLocaleString("ko-KR")}원 · 수익성 증거`, source: "네이버 입찰가 추정", formula: "bid3 ÷ 1,000" },
        { key: "depth", label: "광고 깊이", value: 0.6, weight: 10, raw: "6 / 10", source: "파워링크 노출 수", formula: "깊이 ÷ 10" },
        { key: "comp", label: "경쟁", value: 0.5, weight: 10, raw: "중간", source: "검색광고 경쟁도", formula: "높음 0.2 · 중간 0.5 · 낮음 0.8" },
        { key: "supply", label: "공급", value: r.supplyCount === null ? null : Math.min(1, r.supplyCount / 60), weight: 15, raw: r.supplyCount === null ? "미확인" : `${r.supplyCount}곳`, source: "도매매 매물 수", formula: "매물 ÷ 60" },
        { key: "trend", label: "추이", value: null, weight: 10, raw: "미확인", source: "데이터랩 12개월", formula: "최근 3개월 ÷ 이전 9개월" },
      ],
      evidence: { observed: 5, total: 6, coverage: r.coverage ?? 0.5, label: "높음" },
      blocked: null,
    },
    evidence: {
      monthlyQc: r.monthlyQc, pcQc: Math.round(qc * 0.2), mobileQc: Math.round(qc * 0.8), adDepth: 6, monthlyClicks: 1200, compIdx: "중간",
      bid1: r.bid3 === null ? null : r.bid3 * 2, bid3: r.bid3, supplyCount: r.supplyCount, productCount: null, trendRatio: 1.04,
      trendSeries: trend.map((v, i) => ({ period: `2025-${String(((i + 9) % 12) + 1).padStart(2, "0")}-01`, ratio: v, estimatedQc: Math.round((qc * v) / 70) })),
      newsShare: null, adult: false, sourcingFit: true, reviewMedian: 320, marketMedianPrice: 18900,
    },
    collectedAt: now(),
    missing: [{ field: "trendRatio", reason: "데이터랩 추이는 직접 검색 조회에서만 받습니다" }],
  };
}

function detail(kw: string): KeywordDetailRes {
  const r = allRows().find((x) => x.keyword === kw) ?? searched.get(kw) ?? null;
  const legal = kw === "홈캠"
    ? { hits: [{ id: "kc-cam", level: "CERT" as const, label: "KC 전파 인증", detail: "무선 카메라는 전파법 적합성 평가 대상입니다", action: "공급처 인증번호를 확인하고 상세에 표기", matchedOn: "홈캠" }], worst: "CERT" as const, reason: null, blocked: false, needsAck: true, summary: "인증 필요 1건" }
    : { hits: [], worst: null, reason: null, blocked: false, needsAck: false, summary: "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)" };
  if (r === null) {
    return ok({
      keyword: kw, collected: false,
      head: { keyword: kw, top: null, mid: null, path: null, lineageSource: null, lineageLabel: null, verdict: null, excludedKind: null, verdictReason: "수집된 적 없는 키워드입니다", recommendScore: null, coverage: null, snapshotDate: null, scoredAt: null, watchStatus: null, reasons: [] },
      candidate: null, trend: { series: null, estimated: true, history: [] }, legal, missing: [{ field: "verdict", reason: "수집·조회 이력이 없습니다" }],
    });
  }
  const c = candidate(r);
  const w = watch.get(kw) ?? null;
  return ok({
    keyword: kw, collected: true,
    head: { keyword: kw, top: r.top, mid: r.mid, path: `${r.top}>${r.mid}`, lineageSource: "coupang-predict", lineageLabel: "쿠팡 판정", verdict: r.lane, excludedKind: r.excludedKind, verdictReason: r.reason, recommendScore: r.score, coverage: r.coverage, snapshotDate: "2026-09-24", scoredAt: new Date(Date.now() - 6 * 3600_000).toISOString(), watchStatus: w, reasons: r.reasons },
    candidate: c,
    trend: { series: kw === "선반" ? null : (c.evidence.trendSeries ?? null), estimated: true, history: [{ snapshotDate: "2026-09-10", monthlyQc: (r.monthlyQc ?? 0) - 2400 }, { snapshotDate: "2026-09-17", monthlyQc: (r.monthlyQc ?? 0) - 900 }, { snapshotDate: "2026-09-24", monthlyQc: r.monthlyQc ?? 0 }] },
    legal,
    missing: kw === "선반" ? [{ field: "trendSeries", reason: "12개월 추이는 직접 검색 조회 뒤 생깁니다 — 조회 이력 없음" }] : [],
  });
}

const looked = new Set<string>(["요가매트", "캠핑의자"]);

function sku(kw: string, i: number, patch: Partial<SkuRow>): SkuRow {
  const base: SkuRow = {
    id: `supply:${1000 + i}`, origin: "supply", no: String(1000 + i), title: `${kw} 상품 ${i + 1}`, image: null, quadrant: "confirmed", route: "EXACT", buyVia: "위탁",
    cost: { amount: 9800, original: 9800, currency: "KRW", moq: null, shipFee: 3000, shipBearer: "구매자", url: null, costNote: null },
    sale: { basis: "same", price: 19900, label: "같은 상품 · 네이버 19,900원 · 유사도 0.86", matchTitle: null, matchUrl: null, similarity: 0.86, market: null, viability: null },
    margin: { unit: 4000, rate: 0.201, basis: "confirmed" }, minMarginRate: 0.1, vsMin: 0.101,
    verdict: "S급", verdictReason: "최소마진 이상 + 같은 상품 확인(EXACT)",
    legal: { hits: [], worst: null, reason: null, blocked: false, needsAck: false, summary: "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)" },
    draft: null, from: ["match"], checkedAt: now(), missing: [],
  };
  return { ...base, ...patch };
}

function skus(kw: string): SkusRes {
  if (!looked.has(kw)) return ok({ keyword: kw, state: "not-looked-up", rows: [], sources: [], otherProducts: [], missing: [] });
  const rows = kw === "캠핑의자" ? [] : [
    sku(kw, 0, { title: "TPE 요가매트 8mm 양면", draft: { id: "d-11", status: "ai_reviewed", updatedAt: now() } }),
    sku(kw, 1, { origin: "dome", id: "dome:77", no: "77", title: "NBR 요가매트 10mm 스트랩", buyVia: "사입", quadrant: "band", route: "신규등록", cost: { amount: 6400, original: 6400, currency: "KRW", moq: 30, shipFee: null, shipBearer: null, url: null, costNote: null }, sale: { basis: "band", price: 15900, label: "시세 밴드 · 표본 9개 중앙값", matchTitle: null, matchUrl: null, similarity: null, market: null, viability: "viable" }, margin: { unit: 2850, rate: 0.179, basis: "suggested" }, minMarginRate: 0.15, vsMin: 0.029, verdict: "검토", verdictReason: "최소마진 이상 + 신규등록(표본 충분)" }),
    sku(kw, 2, { origin: "1688", id: "1688:5", no: "5", title: "코르크 요가매트 5mm", buyVia: "해외", quadrant: "overseas", route: "신규등록", cost: { amount: null, original: 42, currency: "CNY", moq: 2, shipFee: null, shipBearer: null, url: null, costNote: "환율표 없음 — 환산 실패" }, sale: { basis: "pool", price: 24900, label: "키워드 표본 3개", matchTitle: null, matchUrl: null, similarity: null, market: null, viability: "watch" }, margin: { unit: null, rate: null, basis: null }, minMarginRate: 0.15, vsMin: null, verdict: "관찰", verdictReason: "매입가 모름 · 표본 부족" }),
    sku(kw, 3, { title: "라텍스 요가매트", buyVia: "사입", origin: "dome", id: "dome:78", no: "78", quadrant: "band", route: "신규등록", sale: { basis: "band", price: 13500, label: "시세 밴드", matchTitle: null, matchUrl: null, similarity: null, market: null, viability: "uncompetitive" }, margin: { unit: 820, rate: 0.061, basis: "suggested" }, minMarginRate: 0.15, vsMin: -0.089, verdict: "탈락", verdictReason: "최소마진 미달" }),
  ];
  return ok({
    keyword: kw, state: "looked-up", rows,
    sources: [
      { source: "naver", label: "네이버 쇼핑", ok: true, count: rows.length ? 24 : 0, reason: rows.length ? null : "같은 모양 상품 없음", checkedAt: now(), stale: false },
      { source: "domeggook", label: "도매꾹", ok: true, count: rows.length ? 12 : 0, reason: null, checkedAt: now(), stale: false },
      { source: "1688", label: "1688", ok: false, count: 0, reason: "시간 초과 80초 — 전체 소스로 다시 시도", checkedAt: now(), stale: true },
    ],
    otherProducts: rows.length ? [{ platform: "쿠팡", title: "요가매트 가방 세트", reason: "구성품이 다름 — 가방 포함", url: null }] : [],
    missing: [],
  });
}

let jobSeq = 0;
/** 가짜 긴 작업 — 상태 띠(#5)에 싣지는 않고 몇 초 뒤 저장분만 바꾼다 */
function fakeJob(kw: string): string {
  jobSeq += 1;
  setTimeout(() => looked.add(kw), 3000);
  return `mock-${jobSeq}`;
}

/** #17k 키워드별 대표 후보 — 팔 만함(초안) · 같은 상품(SKU) · 미달 · 판매가 의심(매입가의 19배) · 값 확인 전 · 나머지는 후보 없음 */
function economics(): KeywordEconomicsRes {
  const c = (kw: string, x: Partial<EconCandidate> & Pick<EconCandidate, "judgement">): EconCandidate => ({
    source: "draft", id: `supply:${kw.length}1234@2026-10-09`, title: `${kw} 대표 상품`, cost: 9000, sellPrice: 19900, marginUnit: 6120, marginRate: 0.308,
    basisLabel: "판매가 예측 · 같은 종류 상품 9건 중앙값 19,900원", reason: "판매가 19,900원 ≥ 최소마진가 11,200원(최소마진 10%)",
    path: `/review/${encodeURIComponent(`supply:${kw.length}1234@2026-10-09`)}`, draftStatus: "ai_reviewed", ...x,
  });
  const rows = [
    { keyword: "요가매트", candidates: 3, recommended: 2, below: 1, unpriced: 0, best: c("요가매트", { judgement: "추천", cost: 8400, sellPrice: 21900, marginUnit: 8350, marginRate: 0.381 }) },
    { keyword: "경추베개", candidates: 1, recommended: 1, below: 0, unpriced: 0, best: c("경추베개", { source: "sku", judgement: "추천", cost: 12500, sellPrice: 25900, marginUnit: 7740, marginRate: 0.299, basisLabel: "동일상품 · 네이버 메모리폼 경추베개 25,900원", path: "/sourcing/sku/supply/552101?keyword=%EA%B2%BD%EC%B6%94%EB%B2%A0%EA%B0%9C", draftStatus: null }) },
    { keyword: "캠핑의자", candidates: 2, recommended: 0, below: 2, unpriced: 0, best: c("캠핑의자", { judgement: "비추천", cost: 21000, sellPrice: 23900, marginUnit: 410, marginRate: 0.017, reason: "판매가 23,900원 < 최소마진가 26,800원(최소마진 10%)" }) },
    { keyword: "선반", candidates: 1, recommended: 1, below: 0, unpriced: 0, best: c("선반", { judgement: "추천", cost: 6300, sellPrice: 121000, marginUnit: 96330, marginRate: 0.796, basisLabel: "동일상품 · 진공 사료통 121,000원" }) },
    { keyword: "행거", candidates: 4, recommended: 0, below: 0, unpriced: 4, best: c("행거", { judgement: "판단 보류", cost: null, sellPrice: 15900, marginUnit: null, marginRate: null, basisLabel: "판매가 예측 · 표본 3건", reason: "원가 미확인 — 도매꾹 목록가뿐입니다" }) },
  ];
  // 펼침 상품 목록 — 요가매트는 여러 상품(남음 2 · 미달 1), 나머지는 대표 하나
  const extra: Record<string, EconCandidate[]> = {
    요가매트: [
      c("요가매트", { id: "supply:2@2026-10-09", title: "NBR 요가매트 10mm 스트랩", judgement: "추천", cost: 6400, sellPrice: 15900, marginUnit: 2850, marginRate: 0.179 }),
      c("요가매트", { id: "supply:3@2026-10-09", source: "sku", title: "라텍스 요가매트", judgement: "비추천", cost: 11200, sellPrice: 13500, marginUnit: 820, marginRate: 0.061, draftStatus: null }),
    ],
  };
  const withItems = rows.map((r) => ({ ...r, items: [r.best, ...(extra[r.keyword] ?? [])] }));
  return ok({
    rows: withItems,
    competition: { 요가매트: { label: "경쟁 치열", value: 74, note: "출처 12곳 · 가격격차 80% · 리뷰 중앙 3,120" }, 경추베개: { label: "경쟁 보통", value: 52, note: "출처 8곳 · 가격격차 60% · 리뷰 중앙 842" }, 캠핑의자: { label: "경쟁 여유", value: 31, note: "출처 4곳 · 가격격차 35% · 리뷰 중앙 120" } },
    skuReason: null,
    draftReason: null,
  });
}

export function handleSourcing(method: string, url: URL, body: string, jar: Map<string, string>): { status: number; body: unknown } | null {
  const p = url.pathname;
  const mode = jar.get("mock_sourcing") ?? "ok";
  if (method === "GET" && p === "/api/v2/sourcing/tree") {
    if (mode === "treefail") return { status: 500, body: { ok: false, reason: "저장소 조회 실패 — sourcing.db 가 잠겨 있습니다(SQLITE_BUSY)" } };
    return { status: 200, body: tree() };
  }
  if (method === "GET" && p === "/api/v2/sourcing/keyword-economics") {
    if (mode === "econfail") return { status: 500, body: { ok: false, reason: "대조 결과를 읽지 못했습니다 — product_match 표가 없습니다" } };
    return { status: 200, body: economics() };
  }
  if (method === "GET" && p === "/api/v2/sourcing/keywords") {
    if (mode === "nosnapshot") return { status: 409, body: { ok: false, reason: "키워드 스냅샷이 없습니다 — 최신 수집을 먼저 실행하십시오" } };
    const res = keywords(url.searchParams);
    return { status: res.ok ? 200 : 400, body: res };
  }
  if (method === "POST" && p === "/api/v2/collect") {
    const res: CollectRes = ok({ started: true, reason: "수집을 시작했습니다 — 진행은 상단 띠에 보입니다", previousError: null, logReason: null });
    return { status: 200, body: res };
  }
  if (method === "POST" && p === "/api/v2/sourcing/search") {
    const q = String((JSON.parse(body || "{}") as { q?: unknown }).q ?? "").trim();
    if (!q) return { status: 400, body: { ok: false, reason: "검색어가 비었습니다" } };
    if (q.includes("실패")) return { status: 502, body: { ok: false, reason: "네이버 검색광고 429 — 요청 한도를 넘었습니다" } };
    const r: KeywordRow = { keyword: q, top: "생활용품", mid: "수납/정리", categorySource: "쿠팡 판정", monthlyQc: 12400, bid3: 410, supplyCount: 16, coverage: 0.66, score: 57, grade: "C", lane: "확인 대기", excludedKind: null, reason: "직접 검색 — 채점 스냅샷 밖이라 확인이 필요합니다", watch: null, reasons: [] };
    searched.set(q, r);
    const category: SearchCategory = q.includes("미분류")
      ? { status: "failed", categoryId: null, path: null, top: null, mid: null, reason: "쿠팡 응답 FAILURE — 추천 결과 없음", predictedAt: now(), retryAfter: null, cached: false }
      : { status: "ok", categoryId: "63927", path: "생활용품 > 수납/정리 > 정리함", top: "생활용품", mid: "수납/정리", reason: null, predictedAt: now(), retryAfter: null, cached: false };
    const res: SearchRes = ok({ query: q, candidate: candidate(r), category, row: r, stored: true, storedReason: null, logReason: null });
    return { status: 200, body: res };
  }
  const m = /^\/api\/v2\/sourcing\/keywords\/([^/]+)(\/(watch|skus|lookup|match))?$/.exec(p);
  if (!m) return null;
  const kw = decodeURIComponent(m[1] ?? "");
  const sub = m[3] ?? "";
  if (method === "GET" && sub === "") return { status: 200, body: detail(kw) };
  if (method === "GET" && sub === "skus") return { status: 200, body: skus(kw) };
  if (method === "POST" && sub === "watch") {
    const status = (JSON.parse(body || "{}") as { status?: string }).status;
    if (status !== "starred" && status !== "excluded" && status !== "candidate") return { status: 400, body: { ok: false, reason: "status 는 starred · excluded · candidate" } };
    const previous = watch.get(kw) ?? null;
    if (status === "candidate") watch.delete(kw);
    else watch.set(kw, status);
    const res: WatchRes = ok({ keyword: kw, status, previous, logReason: null });
    return { status: 200, body: res };
  }
  if (method === "POST" && sub === "lookup") {
    const depth = (JSON.parse(body || "{}") as { depth?: string }).depth ?? "quick";
    if (depth === "quick") {
      looked.add(kw);
      const res: LookupRes = ok({ keyword: kw, depth: "quick", jobId: null, started: true, steps: [
        { step: "source", label: "다중 소스", ok: true, count: 36, reason: null },
        { step: "market", label: "시장가", ok: true, count: 24, reason: null },
        { step: "supply", label: "공급 수", ok: false, count: null, reason: "도매매 응답 없음 — 30초 제한" },
      ], logReason: null });
      return { status: 200, body: res };
    }
    const res: LookupRes = ok({ keyword: kw, depth: depth as "full" | "detail", jobId: fakeJob(kw), started: true, steps: [{ step: "source", label: "다중 소스", ok: null, count: null, reason: null }], logReason: null });
    return { status: 200, body: res };
  }
  if (method === "POST" && sub === "match") {
    const res: MatchRes = ok({ keyword: kw, jobId: fakeJob(kw), started: true, logReason: null });
    return { status: 200, body: res };
  }
  return null;
}
