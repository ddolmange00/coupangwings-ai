import type { CriteriaRes, MarketsRes, RunsRes, SourcingCriteria, TrialRes, TrialRow } from "../src/lib/api/contract/setup.ts";

/** 가짜 S6 응답(dev:mock 전용) — 저장은 메모리 */
const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const AUTO: SourcingCriteria = { minMarginRate: 0.1, minMarginRateDome: 0.15, cost: { min: 1000, max: 300000 }, maxMoq: 10, maxInitialCapital: 300000, allow: { consign: true, purchase: true, overseas: false }, evidence: "image", minGrade: "A", maxStockRisk: "보통", sellPricePercentile: 0.25 };
const SEARCH: SourcingCriteria = { ...AUTO, cost: { min: null, max: null }, maxMoq: null, maxInitialCapital: null, allow: { consign: true, purchase: true, overseas: true }, evidence: "any", minGrade: null, maxStockRisk: "미확인" };
const state = {
  auto: structuredClone(AUTO),
  search: structuredClone(SEARCH),
  focus: ["주방용품", "생활용품", "욕실용품", "수납/정리"],
  seeds: ["수저통", "규조토 발매트"],
  classifyLimit: 300,
  running: false,
};
const LABELS = ["주방용품", "생활용품", "욕실용품", "수납/정리", "문구/사무", "반려동물", "캠핑", "홈트레이닝", "자동차용품", "공구/DIY", "원예", "패브릭", "조명", "유아동", "파티/이벤트", "청소용품"];
const MARKETS = LABELS.map((label, i) => ({ label, note: i === 12 ? "전기용품 KC 필요 하위는 규칙표가 뺀다" : "", midCount: 2 + (i % 4), leafCount: 8 + ((i * 7) % 23), seedCount: 12 + ((i * 11) % 37) }));

const ITEMS = [
  { title: "스텐 수저통 3구 물빠짐 건조대", mode: "위탁", cost: 5200, moq: 1, marginRate: 0.31, grade: "A" as const },
  { title: "수저통 세라믹 원형 화이트", mode: "위탁", cost: 3800, moq: 1, marginRate: 0.08, grade: "B" as const },
  { title: "대용량 수저통 업소용 10개입", mode: "사입", cost: 42000, moq: 20, marginRate: 0.22, grade: "A" as const },
  { title: "원목 수저통 뚜껑형", mode: "위탁", cost: 8900, moq: 1, marginRate: 0.19, grade: "C" as const },
  { title: "수저통 자석 부착형 2구", mode: "사입", cost: 2100, moq: 50, marginRate: 0.12, grade: "B" as const },
  { title: "수저통 스테인리스 원통 (해외)", mode: "해외", cost: 1900, moq: 100, marginRate: 0.4, grade: "A" as const },
];
const GRADE = { A: 4, B: 3, C: 2, D: 1 } as const;
function trial(keyword: string, c: SourcingCriteria): TrialRes {
  const judge = (it: (typeof ITEMS)[number], k: SourcingCriteria) => {
    const f: TrialRow["failures"] = [];
    const floor = it.mode === "사입" ? k.minMarginRateDome : k.minMarginRate;
    if (it.marginRate < floor) f.push({ field: it.mode === "사입" ? "minMarginRateDome" : "minMarginRate", why: `마진 ${(it.marginRate * 100).toFixed(1)}% — ${it.mode} 최소 ${(floor * 100).toFixed(0)}% 미만입니다` });
    if ((k.cost.min !== null && it.cost < k.cost.min) || (k.cost.max !== null && it.cost > k.cost.max)) f.push({ field: "cost", why: `매입가 ${it.cost.toLocaleString("ko-KR")}원이 범위 밖입니다` });
    if (k.maxMoq !== null && it.moq > k.maxMoq) f.push({ field: "moq", why: `최소주문 ${it.moq}개 — 상한 ${k.maxMoq}개 초과` });
    if (k.minGrade && GRADE[it.grade] < GRADE[k.minGrade]) f.push({ field: "minGrade", why: `등급 ${it.grade} — 최소 ${k.minGrade} 미만` });
    if (it.mode === "해외" && !k.allow.overseas) f.push({ field: "allow", why: "해외 매입을 허용하지 않는 조건입니다" });
    return f;
  };
  const rows: TrialRow[] = ITEMS.map((it, i) => {
    const failures = judge(it, c);
    return { id: `m:${i}`, ...it, pass: failures.length === 0, failures, unknown: c.evidence === "image" ? [{ field: "evidence", why: "사진 대조 전 — 상세에서 확인" }] : [] };
  });
  const passed = rows.filter((r) => r.pass).length;
  const blockedBy: Record<string, number> = {};
  for (const r of rows) for (const f of r.failures) blockedBy[f.field] = (blockedBy[f.field] ?? 0) + 1;
  const relax: Record<string, (k: SourcingCriteria) => SourcingCriteria> = {
    minMarginRate: (k) => ({ ...k, minMarginRate: 0 }), minMarginRateDome: (k) => ({ ...k, minMarginRateDome: 0 }), cost: (k) => ({ ...k, cost: { min: null, max: null } }),
    moq: (k) => ({ ...k, maxMoq: null }), minGrade: (k) => ({ ...k, minGrade: null }), allow: (k) => ({ ...k, allow: { consign: true, purchase: true, overseas: true } }),
  };
  const gains: Record<string, number> = {};
  for (const f of Object.keys(blockedBy)) { const r = relax[f]; if (r) gains[f] = ITEMS.filter((it) => judge(it, r(c)).length === 0).length - passed; }
  rows.sort((a, b) => Number(b.pass) - Number(a.pass) || (b.marginRate ?? 0) - (a.marginRate ?? 0));
  const rates = rows.filter((r) => r.pass).map((r) => r.marginRate ?? 0);
  return { ok: true, asOf: now(), keyword, total: rows.length, passed, blockedBy, gains, avgMarginRate: rates.length ? rates.reduce((s, v) => s + v, 0) / rates.length : null, rows, cachedAt: ago(0.05) };
}
function markets(): MarketsRes {
  return { ok: true, asOf: now(), focus: state.focus, labels: LABELS, seeds: state.seeds, seedsMax: 20, classifyLimit: state.classifyLimit, classifyMax: 1000, markets: MARKETS,
    excluded: [{ market: "조명", path: "가전디지털 > 조명 > 전기스탠드", reason: "cert-electric — KC 안전인증 대상", kind: "policy" }, { market: "원예", path: "홈인테리어 > 원예 > 생화", reason: "시드를 못 만듦(생물)", kind: "structural" }],
    corrections: [{ market: "주방용품", path: "주방용품 > 조리도구 > 칼/가위", kind: "keep", rules: "blade(도검)", reason: "주방용 칼은 판매 가능(총포도검법 §8 예외)" }],
    seedsTotal: 318, treeReason: null, treeNote: null };
}

export function handleSetup(method: string, url: URL, body: string): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (p === "/api/v2/sourcing/criteria" && method === "GET") {
    const res: CriteriaRes = { ok: true, asOf: now(), auto: state.auto, search: state.search, defaults: { auto: AUTO, search: SEARCH }, samples: ["수저통", "규조토 발매트", "요가매트", "캠핑 랜턴", "욕실 선반"] };
    return { status: 200, body: res };
  }
  if (p === "/api/v2/sourcing/criteria" && method === "PUT") {
    const profile = url.searchParams.get("profile") === "search" ? "search" : "auto";
    state[profile] = JSON.parse(body) as SourcingCriteria;
    return { status: 200, body: { ok: true, asOf: now(), profile, criteria: state[profile] } };
  }
  if (p === "/api/v2/sourcing/criteria/trial") {
    const c = JSON.parse(url.searchParams.get("criteria") ?? "null") as SourcingCriteria | null;
    return { status: 200, body: trial(url.searchParams.get("keyword") ?? "", c ?? state.auto) };
  }
  if (p === "/api/v2/sourcing/markets" && method === "GET") return { status: 200, body: markets() };
  if (p === "/api/v2/sourcing/markets" && method === "PUT") {
    const b = JSON.parse(body) as { focus?: string[]; seeds?: string[]; classifyLimit?: number };
    if (b.focus) state.focus = b.focus;
    if (b.seeds) state.seeds = b.seeds;
    if (b.classifyLimit) state.classifyLimit = b.classifyLimit;
    return { status: 200, body: markets() };
  }
  if (p === "/api/v2/sourcing/runs") {
    const res: RunsRes = {
      ok: true, asOf: now(),
      daily: { running: state.running, trigger: state.running ? "manual" : null, startedAt: state.running ? ago(0.02) : null, finishedAt: null, current: state.running ? "[수저통] 상품 3/12 열람 중" : null, error: null,
        details: ["[수저통 ← 주방용품] 스캔 30 · 열람 6 · 초안 1 · 등록준비 1 · 접음 4 · 312초", "  사유 ✓ 좋은 점 — 최근 14일 같은 상품 3개 리뷰 +1,240건 (9/24 기준)", "  사유 ! 주의 — 광고 경쟁 깊이 15 — 풀 상위 10% (9/23 기준)", "  사유 ? 미확인 1건 — 내 판매 기록 없음", "  · 스텐 수저통 3구 — 초안 (마진 31%)", "  · 세라믹 수저통 — 접음: 이익 하한 미달(마진 8%)", "  ! 원목 수저통 — 대표 이미지 판독 실패(비전 LLM 시간 초과)", "[건너뜀] 전기 수저 살균기 — 법무 게이트 cert-electric"] },
      lastRun: { snapshotDate: "2026-09-24", startedAt: ago(6), finishedAt: ago(5), note: "키워드-퍼스트 12개 · 공급-퍼스트 6개 · 건너뜀 2개 · 초안 3건 · 등록준비 2건 · 접음 9건 · 승인대기 출력 3건 · 58분 · 고른 이유 — 수저통: ✓ 최근 14일 같은 상품 3개 리뷰 +1,240건 · 주의 1건 | 도마: 사유 기록 없음" },
      history: [
        { runId: 41, tier: "sourcing", tierLabel: "매일 소싱", snapshotDate: "2026-09-24", seedsTotal: 18, seedsOk: 16, seedsFailed: 2, rowsWritten: 3, finishedAt: ago(5) },
        { runId: 40, tier: "match", tierLabel: "상품매칭", snapshotDate: "2026-09-24", seedsTotal: 120, seedsOk: 120, seedsFailed: 0, rowsWritten: 411, finishedAt: ago(7) },
        { runId: 39, tier: "supply", tierLabel: "공급", snapshotDate: "2026-09-24", seedsTotal: 300, seedsOk: 291, seedsFailed: 9, rowsWritten: 2872, finishedAt: ago(8) },
        { runId: 38, tier: "keywords", tierLabel: "수요", snapshotDate: "2026-09-24", seedsTotal: 318, seedsOk: 318, seedsFailed: 0, rowsWritten: 18422, finishedAt: ago(9) },
      ],
      gate: { counts: { candidate: 412, confirmed: 88, starred: 14, rejected: 57 }, rejected: [{ keyword: "전기 수저 살균기", baseQc: 8800, note: "cert-electric — KC 안전인증" }, { keyword: "캠핑 가스버너", baseQc: 7200, note: "가스용품 — 제조허가·KC" }], supplyDays: 21 },
      gateReason: null,
      scale: { days: 34, firstDay: "2026-08-21", lastDay: "2026-09-24", distinctKeywords: 24118, seeds: 318, computedAt: ago(9) },
      scaleReason: null,
      drafts: { ai_reviewed: 7, approved: 3, listed: 12, dropped: 21 },
    };
    return { status: 200, body: res };
  }
  if (p === "/api/v2/sourcing/daily-run" && method === "POST") {
    state.running = true;
    setTimeout(() => (state.running = false), 12_000);
    return { status: 200, body: { ok: true, asOf: now(), started: true, message: "오늘(2026-09-24) 소싱을 시작했습니다 (manual)" } };
  }
  if (p === "/api/v2/drafts/sync" && method === "POST") return { status: 200, body: { ok: true, asOf: now(), approved: 1, rejected: 0, written: 2, skipped: 0, errors: [] } };
  return null;
}
