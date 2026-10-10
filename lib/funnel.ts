import type { DraftRegistration } from "../ui/src/lib/api/contract/registration.ts";
import type { FunnelChip, FunnelConversion, FunnelPart, FunnelRes, FunnelStage, FunnelStageId } from "../ui/src/lib/api/contract/funnel.ts";
import { autoFieldValue } from "../ui/src/lib/api/contract/registration.ts";

/**
 * 판매 퍼널 조립 — 순수 함수(시험 대상: tests/funnel.test.ts). 읽기는 라우트(app/api/v2/funnel/route.ts)가 한다.
 * 계약·단계 정의는 ui/src/lib/api/contract/funnel.ts. 모르는 값은 null + 사유 — 0 으로 채우지 않는다.
 */

/** 읽기 결과 — 성공 값 또는 사유 */
export type Got<T> = ({ ok: true } & T) | { ok: false; reason: string };

export interface RecommendFacts {
  passed: number;
  pending: number;
  legalExcluded: number;
  scopeExcluded: number;
  unclassified: number;
  scoredAt: string;
  snapshotDate: string;
  /** 오늘 추천 풀(통과 + 확인 대기) 키워드 — 후보 단계와 겹침을 센다 */
  poolKeywords: ReadonlySet<string>;
}

export interface EconomicsFacts {
  /** 키워드별 판정 수(#17k KeywordEconomics 의 recommended · below · unpriced) */
  rows: readonly { keyword: string; recommended: number; below: number; unpriced: number }[];
  computedAt: string;
  /** 한쪽 원천만 읽혔을 때 그 사유(#17k skuReason · draftReason) */
  reason: string | null;
}

export interface DraftFacts {
  counts: { draft: number; ai_reviewed: number; approved: number; listed: number; dropped: number };
  /** 검수할 것(draft · ai_reviewed) 중 가장 오래 기다린 것의 updated_at */
  oldestReviewAt: string | null;
  /** 초안이 있는 키워드(draft · ai_reviewed · approved · listed) */
  keywords: ReadonlySet<string>;
}

/** 승인 초안 한 건의 저장값 — 등록 입력(registration_json)과 이미지 문구 검사(draft_image_scan) */
export interface ApprovedDraft {
  id: string;
  registration: DraftRegistration | null;
  /** null = 검사 기록 없음 */
  scan: { findings: number; error: boolean } | null;
}

/** 마지막 자동 채우기 일괄(approved) 기록 — access_log draft-autofill-batch 한 줄 */
export interface BatchLog {
  at: string;
  detail: string;
}

export interface ListingFacts {
  /** 등록 상품 장부(data/listings.json)의 쿠팡 상품ID */
  ids: readonly string[];
  /** 등록 때 승인요청까지 했나(approvals.log product-create ok 의 before.requestApproval) — 모르면 null */
  requested: ReadonlyMap<string, boolean>;
}

/** 쿠팡 조회 캐시에 남은 상품 목록(상품ID → statusName) */
export interface CoupangStatusFacts {
  fetchedAt: string;
  status: ReadonlyMap<string, string | null>;
  /** 목록 조회가 상한(50)에 닿았다 */
  truncated: boolean;
}

export interface OrderFacts {
  /** 최근 30일 주문 품목(주문번호 · 쿠팡 상품ID — 원문에 없으면 null) */
  lines: readonly { orderId: string; sellerProductId: string | null; qty: number }[];
  /** 마지막 주문 적재 성공 시각 — null 이면 적재 성공이 한 번도 없다 */
  lastOkAt: string | null;
  /** 원장 첫 적재 시각 — 30일 창이 이보다 앞이면 그 앞 주문은 모른다 */
  firstRunAt: string | null;
}

export interface FunnelInput {
  now: Date;
  recommend: Got<RecommendFacts>;
  economics: Got<EconomicsFacts>;
  drafts: Got<DraftFacts>;
  approved: Got<{ rows: readonly ApprovedDraft[] }>;
  /** 마지막 자동 채우기 일괄 기록(없으면 log null) */
  batch: Got<{ log: BatchLog | null }>;
  listings: Got<ListingFacts>;
  coupang: CoupangStatusFacts | null;
  orders: Got<OrderFacts>;
}

const n = (v: number) => v.toLocaleString("ko-KR");

export function conversion(from: number, to: number, label: string): FunnelConversion | null {
  if (!(from > 0) || to < 0) return null;
  return { from, to, pct: (to / from) * 100, label };
}

/** 칩 — 0건은 빼고 많은 순, 최대 max 개 */
export function topChips(chips: readonly FunnelChip[], max = 4): FunnelChip[] {
  return chips
    .filter((c) => c.count === null || c.count > 0)
    .sort((a, b) => (b.count ?? -1) - (a.count ?? -1))
    .slice(0, max);
}

/** "12건 · 바뀜 5 · 등록 가능 1 · 사람 확인만 1 · 문구 검사 포함" → 수. 형식이 다르면 null */
export function parseBatchDetail(detail: string): { total: number; changed: number; registerable: number; humanOnly: number } | null {
  const m = /^(\d+)건 · 바뀜 (\d+) · 등록 가능 (\d+) · 사람 확인만 (\d+)/.exec(detail.trim());
  if (!m) return null;
  const [total, changed, registerable, humanOnly] = m.slice(1).map(Number) as [number, number, number, number];
  if (registerable + humanOnly > total) return null;
  return { total, changed, registerable, humanOnly };
}

/**
 * 승인 초안 한 건의 저장값에서 보이는 막힘 — 쿠팡 메타가 필요한 항목(필수 구매옵션 규격·고시 항목 등)은 여기서 모른다.
 *   자료: 등록 입력 없음 · 자동 채우기가 못 채운 칸 중 아직 빈 칸(autoLeft — 칸 이름별) · 이미지 문구 검사 없음
 *   사람: 이미지 문구 확인(찾은 것이 있거나 못 읽은 부분 — 확인 표시는 저장하지 않아 등록 때마다 사람이 본다)
 */
export function storedBlockers(d: ApprovedDraft): { data: string[]; human: string[] } {
  const data: string[] = [];
  const human: string[] = [];
  const reg = d.registration;
  if (!reg) data.push("등록 입력 없음");
  else {
    for (const l of reg.autoLeft ?? []) {
      const v = autoFieldValue(reg, l.field);
      if (v === null || !v.trim()) data.push(`${l.label} 비어 있음`);
    }
    // 판매가 null 은 "미정"이 아니라 등록 재료의 권장가를 쓴다는 뜻이다(register.ts formFromPrepare) — 근거 없는 임시값 여부는 등록 재료가 있어야 안다
  }
  if (!d.scan) data.push("이미지 문구 검사 안 함");
  else if (d.scan.findings > 0 || d.scan.error) human.push("이미지 문구 확인");
  return { data: [...new Set(data)], human: [...new Set(human)] };
}

/** 쿠팡 상태어 → 단계 안 나눔(내 상품 화면 statusTone 과 같은 낱말 규칙) */
export function statusBucket(status: string | null): "ok" | "pending" | "temp" | "rejected" | "other" {
  if (!status) return "other";
  if (status.includes("반려")) return "rejected";
  if (status.includes("대기")) return "pending";
  if (status.includes("임시")) return "temp";
  if (status.includes("승인완료") || status.includes("판매중")) return "ok";
  return "other";
}

function stage(base: Omit<FunnelStage, "reason" | "conversion" | "parts" | "blockers" | "note" | "asOf"> & Partial<FunnelStage>): FunnelStage {
  return { reason: null, conversion: null, parts: [], blockers: [], note: null, asOf: null, ...base };
}

function keywordsStage(r: Got<RecommendFacts>): FunnelStage {
  const base = {
    id: "keywords" as const,
    label: "추천 키워드",
    countLabel: "통과 키워드",
    unit: "개",
    href: "/sourcing?verdict=통과",
    linkLabel: "오늘 추천 보기",
    source: "최신 채점 스냅샷 · 오늘 추천(법무·범위 제외 뺀 풀)",
  };
  if (!r.ok) return stage({ ...base, count: null, reason: r.reason });
  return stage({
    ...base,
    count: r.passed,
    asOf: r.scoredAt,
    parts: [
      { label: "통과", count: r.passed, href: "/sourcing?verdict=통과" },
      { label: "확인 대기", count: r.pending, href: "/sourcing?verdict=확인 대기" },
    ],
    blockers: topChips([
      { label: "상품성 분류 대기", count: r.unclassified, tone: "info", href: null },
      { label: "법무 제외", count: r.legalExcluded, tone: "info", href: null },
      { label: "범위 밖", count: r.scopeExcluded, tone: "info", href: null },
    ]),
    note: `${r.snapshotDate} 스냅샷`,
  });
}

function candidatesStage(e: Got<EconomicsFacts>, r: Got<RecommendFacts>): FunnelStage {
  const base = {
    id: "candidates" as const,
    label: "후보 상품 있는 키워드",
    countLabel: "후보 상품이 붙은 키워드",
    unit: "개",
    href: "/sourcing?cand=1",
    linkLabel: "후보 있는 키워드",
    source: "후보 SKU(상품단위 대조) + 살아 있는 초안 — 키워드 표의 대표 후보와 같은 행",
  };
  if (!e.ok) return stage({ ...base, count: null, reason: e.reason });
  const rows = e.rows;
  const withRecommended = rows.filter((x) => x.recommended > 0).length;
  const belowOnly = rows.filter((x) => x.recommended === 0 && x.below > 0 && x.unpriced === 0).length;
  const unpricedOnly = rows.filter((x) => x.recommended === 0 && x.unpriced > 0).length;
  let conv: FunnelConversion | null = null;
  let note: string | null = e.reason;
  if (r.ok) {
    const pool = r.poolKeywords.size;
    const inPool = rows.filter((x) => r.poolKeywords.has(x.keyword)).length;
    conv = conversion(pool, inPool, `오늘 추천 풀 ${n(pool)}개 중 후보 상품이 붙은 키워드 ${n(inPool)}개`);
    const outside = rows.length - inPool;
    if (outside > 0) note = [note, `오늘 풀 밖(지난 수집·직접 조회) 키워드 ${n(outside)}개 포함`].filter(Boolean).join(" · ");
  }
  return stage({
    ...base,
    count: rows.length,
    asOf: e.computedAt,
    conversion: conv,
    parts: [
      { label: "추천 후보 있음", count: withRecommended, href: "/sourcing?cand=1" },
      { label: "남는 돈 모름", count: unpricedOnly, href: null },
    ],
    blockers: topChips([
      { label: "남는 돈 모름(판매가 미확인)", count: unpricedOnly, tone: "block", href: null },
      { label: "비추천만", count: belowOnly, tone: "info", href: null },
    ]),
    note,
  });
}

function draftsStage(d: Got<DraftFacts>, e: Got<EconomicsFacts>, now: Date): FunnelStage {
  const base = {
    id: "drafts" as const,
    label: "초안",
    countLabel: "검수·승인 중 초안",
    unit: "건",
    href: "/review?status=ai_reviewed",
    linkLabel: "검수 큐",
    source: "상품 초안(product_draft) — 휴지통·접음·등록됨 제외",
  };
  if (!d.ok) return stage({ ...base, count: null, reason: d.reason });
  const c = d.counts;
  const review = c.draft + c.ai_reviewed;
  let conv: FunnelConversion | null = null;
  if (e.ok) {
    const keys = new Set(e.rows.map((x) => x.keyword));
    const withDraft = [...d.keywords].filter((k) => keys.has(k)).length;
    conv = conversion(keys.size, withDraft, `후보 있는 키워드 ${n(keys.size)}개 중 초안까지 간 키워드 ${n(withDraft)}개`);
  }
  const days = d.oldestReviewAt ? Math.floor((now.getTime() - Date.parse(d.oldestReviewAt)) / 86_400_000) : null;
  return stage({
    ...base,
    count: review + c.approved,
    asOf: now.toISOString(),
    conversion: conv,
    parts: [
      { label: "검수할 것", count: review, href: "/review?status=ai_reviewed" },
      { label: "승인됨", count: c.approved, href: "/review?status=approved" },
    ],
    blockers: topChips([
      { label: days !== null && days >= 1 ? `검수 대기(가장 오래 ${days}일)` : "검수 대기", count: review, tone: "human", href: "/review?status=ai_reviewed" },
    ]),
    note: c.dropped > 0 ? `접은 초안 ${n(c.dropped)}건은 세지 않았습니다` : null,
  });
}

function readyStage(a: Got<{ rows: readonly ApprovedDraft[] }>, b: Got<{ log: BatchLog | null }>): FunnelStage {
  const base = {
    id: "ready" as const,
    label: "등록 준비 완료",
    countLabel: "바로 등록 가능",
    unit: "건",
    href: "/review?status=approved",
    linkLabel: "승인 초안",
    source: "마지막 자동 채우기 일괄의 등록 게이트 판정 + 승인 초안 저장값(등록 입력·이미지 문구 검사)",
  };
  if (!a.ok) return stage({ ...base, count: null, reason: a.reason });
  const rows = a.rows;
  // 저장값에서 보이는 막힘 — 칸 이름별로 센다(한 초안이 여러 칸에 걸릴 수 있다)
  const data = new Map<string, number>();
  const human = new Map<string, number>();
  for (const d of rows) {
    const b = storedBlockers(d);
    for (const l of b.data) data.set(l, (data.get(l) ?? 0) + 1);
    for (const l of b.human) human.set(l, (human.get(l) ?? 0) + 1);
  }
  const blockers = topChips([
    ...[...data].map(([label, count]): FunnelChip => ({ label, count, tone: "block", href: "/review?status=approved" })),
    ...[...human].map(([label, count]): FunnelChip => ({ label, count, tone: "human", href: "/review?status=approved" })),
  ]);
  const batch = b.ok ? b.log : null;
  const parsed = batch ? parseBatchDetail(batch.detail) : null;
  if (!batch || !parsed) {
    return stage({
      ...base,
      count: null,
      reason: !b.ok
        ? b.reason
        : batch
          ? `자동 채우기 기록을 읽지 못했습니다 — "${batch.detail.slice(0, 60)}"`
          : "등록 게이트 판정 기록이 없습니다 — 승인 초안 [빈 칸 자동 채우기] 일괄을 한 번 돌리면 채워집니다",
      parts: [
        { label: "바로 등록 가능", count: null, href: null },
        { label: "사람 확인만 남음", count: null, href: null },
        { label: "자료 필요", count: null, href: null },
      ],
      blockers,
      note: rows.length ? `승인 초안 ${n(rows.length)}건 — 아래 칩은 저장값에서 본 막힘입니다(쿠팡 카테고리 규격 확인 전)` : "승인 초안이 없습니다",
    });
  }
  const rest = parsed.total - parsed.registerable - parsed.humanOnly;
  const edited = rows.filter((d) => d.registration && d.registration.updatedAt > batch.at).length;
  const notes = [
    parsed.total !== rows.length ? `판정은 그때 승인 초안 ${n(parsed.total)}건 기준 — 지금 ${n(rows.length)}건` : null,
    edited > 0 ? `그 뒤 등록 입력이 바뀐 초안 ${n(edited)}건 — 다시 자동 채우기를 돌려야 판정이 맞습니다` : null,
    "칩은 지금 저장값에서 본 막힘",
  ].filter(Boolean);
  return stage({
    ...base,
    count: parsed.registerable,
    asOf: batch.at,
    conversion: conversion(parsed.total, parsed.registerable, `자동 채우기 때 승인 초안 ${n(parsed.total)}건 중 바로 등록 가능 ${n(parsed.registerable)}건`),
    parts: [
      { label: "바로 등록 가능", count: parsed.registerable, href: "/review?status=approved" },
      { label: "사람 확인만 남음", count: parsed.humanOnly, href: "/review?status=approved" },
      { label: "자료 필요", count: rest, href: "/review?status=approved" },
    ],
    blockers,
    note: notes.join(" · "),
  });
}

function listedStage(l: Got<ListingFacts>, coupang: CoupangStatusFacts | null, d: Got<DraftFacts>, now: Date): FunnelStage {
  const base = {
    id: "listed" as const,
    label: "쿠팡 등록",
    countLabel: "올린 상품",
    unit: "개",
    href: "/products",
    linkLabel: "내 상품",
    source: "등록 상품 장부(listings.json) · 상태는 쿠팡 조회 캐시",
  };
  if (!l.ok) return stage({ ...base, count: null, reason: l.reason });
  const ids = l.ids;
  const conv = d.ok
    ? conversion(d.counts.approved + d.counts.listed, d.counts.listed, `승인한 초안 ${n(d.counts.approved + d.counts.listed)}건 중 쿠팡에 올린 초안 ${n(d.counts.listed)}건`)
    : null;
  if (!coupang) {
    const req = ids.filter((id) => l.requested.get(id) === true).length;
    const temp = ids.filter((id) => l.requested.get(id) === false).length;
    const unknown = ids.length - req - temp;
    return stage({
      ...base,
      count: ids.length,
      // 장부는 지금 읽었다 — 쿠팡 승인 상태만 모른다(덧말)
      asOf: now.toISOString(),
      conversion: conv,
      parts: [
        { label: "등록 때 승인요청", count: req, href: null },
        { label: "등록 때 임시저장", count: temp, href: null },
        ...(unknown > 0 ? [{ label: "요청 방식 기록 없음", count: unknown, href: null }] : []),
      ],
      blockers: topChips([{ label: "임시저장(Wing 에서 승인요청 필요)", count: temp, tone: "human", href: "/products" }]),
      note: "쿠팡 승인 상태 모름 — 쿠팡 조회 캐시가 비어 있습니다(홈 새로고침이나 내 상품 화면을 열면 채워집니다)",
    });
  }
  const counts = { ok: 0, pending: 0, temp: 0, rejected: 0, other: 0, missing: 0 };
  for (const id of ids) {
    if (!coupang.status.has(id)) counts.missing++;
    else counts[statusBucket(coupang.status.get(id) ?? null)]++;
  }
  const parts: FunnelPart[] = [
    { label: "승인완료", count: counts.ok, href: "/products" },
    { label: "승인대기", count: counts.pending, href: "/products" },
    { label: "임시저장", count: counts.temp, href: "/products" },
    { label: "반려", count: counts.rejected, href: "/products?filter=rejected" },
  ];
  if (counts.other) parts.push({ label: "그 밖 상태", count: counts.other, href: "/products" });
  if (counts.missing) parts.push({ label: "목록에 없음", count: counts.missing, href: null });
  return stage({
    ...base,
    count: ids.length,
    asOf: coupang.fetchedAt,
    conversion: conv,
    parts,
    blockers: topChips([
      { label: "반려", count: counts.rejected, tone: "block", href: "/products?filter=rejected" },
      { label: "임시저장(승인요청 전)", count: counts.temp, tone: "human", href: "/products" },
      { label: "승인대기", count: counts.pending, tone: "info", href: "/products" },
    ]),
    note: counts.missing
      ? `${n(counts.missing)}개는 캐시된 쿠팡 목록에 없습니다${coupang.truncated ? "(목록 조회 상한 50개)" : "(삭제됐거나 다른 계정)"}`
      : null,
  });
}

function soldStage(o: Got<OrderFacts>, l: Got<ListingFacts>, now: Date): FunnelStage {
  const base = {
    id: "sold" as const,
    label: "판매",
    countLabel: "30일 주문",
    unit: "건",
    href: "/results",
    linkLabel: "성과",
    source: "운영 원장(ops_order_line) 최근 30일 — 쿠팡 주문을 날마다 적재한 것",
  };
  if (!o.ok) return stage({ ...base, count: null, reason: o.reason });
  if (!o.lastOkAt) {
    return stage({ ...base, count: null, reason: "주문 적재가 아직 한 번도 성공하지 않았습니다 — 판매 적재가 돌면 채워집니다" });
  }
  const orders = new Set(o.lines.map((x) => x.orderId)).size;
  const units = o.lines.reduce((s, x) => s + x.qty, 0);
  const mapped = o.lines.filter((x) => x.sellerProductId !== null);
  const sold = new Set(mapped.map((x) => x.sellerProductId as string));
  const listed = l.ok ? l.ids : null;
  const soldListed = listed ? listed.filter((id) => sold.has(id)).length : null;
  const unmapped = o.lines.length - mapped.length;
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const partial = o.firstRunAt !== null && o.firstRunAt > since;
  const notes = [
    partial ? `원장은 ${o.firstRunAt!.slice(0, 10)}부터 쌓였습니다(그 앞 주문은 모름)` : null,
    unmapped > 0 ? `상품을 알 수 없는 주문 품목 ${n(unmapped)}줄` : null,
  ].filter(Boolean);
  return stage({
    ...base,
    count: orders,
    asOf: o.lastOkAt,
    conversion:
      listed && soldListed !== null && (unmapped === 0 || mapped.length > 0)
        ? conversion(listed.length, soldListed, `올린 상품 ${n(listed.length)}개 중 30일 안에 팔린 상품 ${n(soldListed)}개`)
        : null,
    parts: [
      { label: "팔린 상품", count: soldListed, href: null },
      { label: "판매 수량", count: units, href: null },
    ],
    blockers: topChips(
      listed && soldListed !== null ? [{ label: "30일 주문 없는 상품", count: listed.length - soldListed, tone: "info", href: "/products" }] : [],
    ),
    note: notes.length ? notes.join(" · ") : null,
  });
}

/** 가장 낮은 넘어온 비율의 단계(앞 단계 0 은 비율이 없어 빠진다) */
export function bottleneckOf(stages: readonly FunnelStage[]): FunnelStageId | null {
  let best: FunnelStage | null = null;
  for (const s of stages) {
    if (!s.conversion) continue;
    if (!best || s.conversion.pct < best.conversion!.pct) best = s;
  }
  return best?.id ?? null;
}

export function buildFunnel(input: FunnelInput): Extract<FunnelRes, { ok: true }> {
  const stages = [
    keywordsStage(input.recommend),
    candidatesStage(input.economics, input.recommend),
    draftsStage(input.drafts, input.economics, input.now),
    readyStage(input.approved, input.batch),
    listedStage(input.listings, input.coupang, input.drafts, input.now),
    soldStage(input.orders, input.listings, input.now),
  ];
  return { ok: true, asOf: input.now.toISOString(), stages, bottleneck: bottleneckOf(stages) };
}
