import { createHash } from "node:crypto";
import { buildDetailHtml } from "../../lib/detailPage.ts";
import { parseSaleComposition, type SaleComposition } from "../src/lib/api/contract/saleComposition.ts";
import type {
  DecisionRes,
  DraftEditRes,
  DraftListRow,
  DraftRes,
  DraftStatus,
  DraftsRes,
  ImageScanRes,
  PreviewRes,
  PreviewReq,
  RebuildRes,
  RegisterMarginReq,
  RegisterMarginRes,
  RegisterPrepareRes,
  RegisterReq,
  RegisterRes,
} from "../src/lib/api/contract/drafts.ts";
import type { DraftEditReq, DraftEvidence, DraftSaleView, DraftSectionView, PriceBasis, RegisterPrepare, SpecKey } from "../src/lib/api/contract/drafts.ts";
import type { MarketEvidence } from "../src/lib/api/contract/market.ts";
import { suggestTitle, titleProblems } from "../src/lib/api/contract/listingRules.ts";
import { judgeOf, mockMarket, mockSupply } from "./mock-skus.ts";

/**
 * 가짜 S7·S8 응답(dev:mock 전용) — 초안 6건. 판정·편집은 메모리에만 남는다. 사진은 /api/img 가짜(색 네모 SVG).
 * 미리보기 입력은 메모리 fixture이고 HTML은 운영의 순수 buildDetailHtml을 공유한다. 이 파일은 mock 개발 서버에서만 실행된다.
 * 판정(sale) 세 경우: 추천 = 0(동일상품) · 1(판매가 예측) / 판단 보류 = 2·3(판매가 미상) / 비추천 = 4.
 * 등록 준비(#33): 근거가 floor 인 초안(3, 승인됨)은 도매꾹 원가를 못 읽은 경우(원가 0 + costNote)를 흉내 낸다.
 */

interface ProductDraft {
  id: string;
  keyword: string;
  title: string;
  supplySource: string;
  supplyNo: string;
  supplyUrl: string;
  supplyCost: number;
  priceBasis: PriceBasis;
  price: { low: number; mid: number; high: number; floor: number };
  marginRate: number | null;
  evidence: DraftEvidence;
  sections: (DraftSectionView & { data?: Record<string, string> })[] | null;
  status: DraftStatus;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}
type DraftSection = NonNullable<ProductDraft["sections"]>[number];

const SPEC_LABEL: Record<SpecKey, string> = { madeIn: "원산지", maker: "제조", modelNo: "모델", brand: "브랜드", material: "재질", color: "색상", size: "크기", weight: "무게", kcCert: "KC", power: "전원" };
const LABEL_KEY = Object.fromEntries(Object.entries(SPEC_LABEL).map(([k, v]) => [v, k])) as Record<string, SpecKey>;
const linesOf = (b: string | undefined) => (b ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
const imgSec = (d: ProductDraft, h: string) => (d.sections ?? []).find((s) => s.kind === "image" && s.heading === h);

function draftImagePool(d: ProductDraft) {
  const hero = linesOf(imgSec(d, "대표이미지")?.body)[0] ?? null;
  const detail = linesOf(imgSec(d, "상품 사진")?.body);
  const kept = linesOf(imgSec(d, "상품 사진 (전체)")?.body);
  return { hero, detail, all: [...new Set([...(kept.length ? kept : detail), ...(hero ? [hero] : [])])] };
}
function draftSpecValues(d: ProductDraft): Partial<Record<SpecKey, string>> {
  const out: Partial<Record<SpecKey, string>> = {};
  for (const [k, v] of Object.entries((d.sections ?? []).find((s) => s.kind === "spec")?.data ?? {})) if (LABEL_KEY[k]) out[LABEL_KEY[k]] = v;
  return out;
}
const searchTags = (d: ProductDraft) => ((d.sections ?? []).find((s) => s.kind === "seo")?.body ?? "").split(",").map((t) => t.trim()).filter(Boolean);

function renderDraft(d: ProductDraft, registration?: { saleComposition?: SaleComposition; supplier?: string | null }) {
  const sec = d.sections ?? [];
  const pool = draftImagePool(d);
  const spec = draftSpecValues(d);
  const summary = sec.find((s) => s.kind === "hero")?.body ?? null;
  const hl = sec.find((s) => s.kind === "highlight");
  const highlights = hl ? linesOf(hl.body) : sec.filter((s) => s.kind === "option" || s.kind === "caution").filter((s) => !(s.kind === "option" && s.from !== "human" && /^\d+가지 옵션 중에서 고르실 수 있습니다\.$/.test(s.body.trim()))).map((s) => linesOf(s.body)[0] ?? "").filter(Boolean);
  const missing: string[] = [];
  if (!pool.hero) missing.push("대표이미지 — 쿠팡은 대표이미지 없이 등록되지 않습니다");
  if (!spec.modelNo) missing.push("모델명 — 쿠팡 필수 항목(흉내 검사)");
  const localImage = (url: string) => `/api/img?u=${encodeURIComponent(url)}`;
  const html = buildDetailHtml({ title: d.title, heroImage: pool.hero ? localImage(pool.hero) : "",
    detailImages: pool.detail.map(localImage), spec, summary: summary ?? undefined, highlights,
    supplier: registration?.supplier ?? "개발용 예시 공급사", saleComposition: registration?.saleComposition });
  return { html, heroImage: pool.hero, detailImages: pool.detail, spec, summary, highlights, missing, overriddenSpec: [] as string[] };
}

function applyDraftEdit(d: ProductDraft, e: DraftEditReq): { ok: true; sections: DraftSection[]; changed: string[] } | { ok: false; reason: string } {
  let sec: DraftSection[] = (d.sections ?? []).map((s) => ({ ...s, data: s.data ? { ...s.data } : undefined }));
  const changed: string[] = [];
  if (e.summary !== undefined) {
    if (e.summary.length > 300) return { ok: false, reason: "요약은 300자 이하여야 합니다" };
    sec = sec.filter((s) => s.kind !== "hero");
    if (e.summary.trim()) sec.push({ kind: "hero", heading: d.title, body: e.summary.trim(), from: "human" });
    changed.push("요약");
  }
  if (e.highlights !== undefined) {
    sec = sec.filter((s) => s.kind !== "highlight");
    sec.push({ kind: "highlight", heading: "강조 문구", body: e.highlights.join("\n"), from: "human" });
    changed.push("강조 문구");
  }
  if (e.spec) {
    const at = sec.findIndex((s) => s.kind === "spec");
    const data = { ...(sec[at]?.data ?? {}) };
    for (const [k, v] of Object.entries(e.spec)) {
      if (v) data[SPEC_LABEL[k as SpecKey]] = v;
      else delete data[SPEC_LABEL[k as SpecKey]];
    }
    const body = Object.entries(data).map(([k, v]) => `${k} · ${v}`).join("\n");
    if (at >= 0) sec[at] = { ...sec[at]!, data, body, from: "human" };
    changed.push("사양");
  }
  const pool = draftImagePool(d);
  if (e.images) {
    if (!e.images.length) return { ok: false, reason: "상세 사진을 한 장 이상 고르십시오" };
    if (!imgSec(d, "상품 사진 (전체)")) sec.push({ kind: "image", heading: "상품 사진 (전체)", body: pool.detail.join("\n"), from: "supply" });
    const at = sec.findIndex((s) => s.kind === "image" && s.heading === "상품 사진");
    if (at >= 0) sec[at] = { ...sec[at]!, body: e.images.join("\n") };
    changed.push(`상세 사진 ${e.images.length}장`);
  }
  if (e.hero) {
    const at = sec.findIndex((s) => s.kind === "image" && s.heading === "대표이미지");
    if (at >= 0) sec[at] = { ...sec[at]!, body: e.hero };
    changed.push("대표이미지");
  }
  return { ok: true, sections: sec, changed };
}

const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const img = (n: string) => `https://cdn.example.com/${n}.jpg`;

function sections(title: string, n: number, opts: { model?: boolean } = {}): DraftSection[] {
  const data: Record<string, string> = { 원산지: "중국", 제조: "데몬하우스", 재질: "스테인리스 304" };
  if (opts.model !== false) data["모델"] = `DM-${100 + n}`;
  return [
    { kind: "hero", heading: title, body: `${title} — 물이 고이지 않는 구조라 위생적으로 씁니다.`, from: "generated" },
    { kind: "seo", heading: "검색어", body: "수저통, 스텐수저통, 물빠짐수저통", from: "generated" },
    { kind: "spec", heading: "상품 정보", body: Object.entries(data).map(([k, v]) => `${k} · ${v}`).join("\n"), from: "supply", data },
    { kind: "option", heading: "선택 옵션", body: "3가지 색상 중에서 고르실 수 있습니다.", from: "supply" },
    { kind: "shipping", heading: "배송·반품", body: "배송비 3,000원\n반품 배송비 6,000원", from: "supply" },
    { kind: "image", heading: "대표이미지", body: img(`main-${n}`), from: "supply" },
    { kind: "image", heading: "상품 사진", body: [1, 2, 3, 4].map((i) => img(`d${n}-${i}`)).join("\n"), from: "supply" },
  ];
}

function make(n: number, title: string, status: DraftStatus, patch: Partial<ProductDraft> = {}): ProductDraft {
  return {
    id: `supply:${5000 + n}@2026-09-2${n % 4}`,
    keyword: ["수저통", "요가매트", "경추베개", "캠핑의자"][n % 4]!,
    title,
    supplySource: n % 3 === 0 ? "도매꾹" : "도매매",
    supplyNo: String(5000 + n),
    supplyUrl: `https://domeggook.com/${5000 + n}`,
    supplyCost: 5200 + n * 700,
    priceBasis: (["confirmed", "band", "pool", "floor"] as const)[n % 4] ?? "band",
    price: { low: 10900 + n * 800, mid: 11500 + n * 800, high: 12100 + n * 800, floor: 8200 + n * 500 },
    marginRate: n === 4 ? 0.061 : 0.18 + n * 0.02,
    evidence: {
      matched: n % 4 === 0 ? { title: `${title} 동일`, price: 11500 + n * 800, url: "https://search.shopping.naver.com/x", basis: "image", priceEvidence: "sold", reviewCount: 312 } : null,
      band: n % 4 === 1 ? { low: 10900, median: 12300, high: 13900, sampleN: 9, soldSamples: 6, samples: [{ title: "스텐 수저통 3구 물빠짐", price: 12300 }, { title: "욕실 수저꽂이", price: 10900 }] } : null,
      competition: { sellerCount: 14 + n, coupangLowest: 11200 + n * 700 },
      alternatives: n === 1 ? [{ source: "1688", landedCost: 4100, url: "https://detail.1688.com/x" }] : [],
      quality: null,
      marketQuality: n % 4 === 0 ? { rating: 4.6, reviewCount: 312 } : null,
      collectedAt: ago(20 + n),
      ...(n <= 1 ? { cost: { unit: 5200 + n * 700, shipBorne: 0, shipFee: 3000, shipBearer: "C" } } : {}),
    },
    sections: sections(title, n, { model: n !== 2 }),
    status,
    reviewNotes: null,
    createdAt: ago(30 + n),
    updatedAt: ago(n),
    reviewedAt: null,
    ...patch,
  };
}

const drafts: ProductDraft[] = [
  make(0, "스텐 수저통 3구 물빠짐 걸이형", "ai_reviewed", { reviewNotes: "· [가격] 다시 조회해 대조했고 시세가 그대로입니다" }),
  make(1, "TPE 요가매트 8mm 양면 논슬립", "ai_reviewed", { reviewNotes: "⚠️ [사진] 공급사 배너가 섞였을 수 있습니다 (3장 → 2장)\n→ 판매가 제안 11,900원~12,900원 · 시세 중앙이 올랐습니다" }),
  make(2, "메모리폼 경추베개 커버 분리형", "ai_reviewed", { reviewNotes: "🔴 [모델] 모델명이 없습니다 — 쿠팡 필수 항목\n⚠️ [가격] 표본 3건이라 가격 근거가 약합니다\n? 확인 못 함 — 쿠팡 최저가 조회 시간 초과" }),
  make(3, "로우 캠핑체어 폴딩 경량", "approved", { reviewNotes: "✅ 화면 승인 (2026-09-24 09:10 · 대표)" }),
  make(4, "라텍스 요가매트 6mm", "dropped", { supplyCost: 12900, reviewNotes: "🔴 [마진] 최소마진 미달 6.1%\n⛔ 화면 반려 (2026-09-23 18:02 · 민수) — 마진 미달" }),
  make(5, "대나무 수저통 원형", "draft"),
];

const history = new Map<string, { at: string; name: string; action: string; detail: string | null }[]>([
  [drafts[3]!.id, [{ at: ago(3), name: "대표", action: "승인", detail: null }]],
  [drafts[4]!.id, [{ at: ago(14), name: "민수", action: "반려", detail: "마진 미달" }]],
  [drafts[1]!.id, [{ at: ago(1), name: "민수", action: "편집", detail: "요약" }]],
]);

function lines(notes: string | null) {
  const out: { level: "block" | "warn" | "note" | "price" | "unknown" | "decision" | "text"; text: string }[] = [];
  for (const l of (notes ?? "").split("\n").map((x) => x.trim()).filter(Boolean)) {
    const [mark, level] = ([["🔴", "block"], ["⚠️", "warn"], ["·", "note"], ["→", "price"], ["?", "unknown"], ["✅", "decision"], ["⛔", "decision"], ["↩", "decision"]] as const).find(([m]) => l.startsWith(m)) ?? ["", "text" as const];
    out.push({ level, text: l.slice(mark.length).trim().replace(/^확인 못 함\s*—\s*/, "") });
  }
  return out;
}

/**
 * 초안 판정 흉내(서버 app/api/v2/_lib/drafts.ts draftSaleOf → lib/productDraft.ts judgeDraftSale).
 * 근거 confirmed = 동일상품 · band = 판매가 예측 · pool·floor = 판매가 미상. 최소마진 도매꾹(사입) 15% · 도매매(위탁) 10%.
 */
function judgeDraft(d: ProductDraft, cost: number | null, costNote: string | null) {
  const known = d.priceBasis === "confirmed" || d.priceBasis === "band";
  return judgeOf(cost, known ? d.price.mid : null, d.supplySource === "도매꾹" ? 0.15 : 0.1, d.priceBasis === "band", costNote);
}

function draftSale(d: ProductDraft): DraftSaleView {
  const j = judgeDraft(d, d.supplyCost, null);
  const unknownWhy =
    d.priceBasis === "pool"
      ? "판매가 미상 — 이 초안 가격은 옛 규칙의 키워드 전체 표본가입니다(같은 종류 판매가 예측 아님)"
      : "판매가 미상 — 이 초안 가격은 최소마진가를 임시로 적은 값입니다(판매가 근거 아님)";
  return {
    costUnit: d.evidence.cost?.unit ?? null,
    shipBorne: d.evidence.cost?.shipBorne ?? null,
    realCost: d.supplyCost,
    basis: j.basis,
    basisLabel: j.basis === "unknown" ? unknownWhy : j.basisLabel,
    price: d.price.mid,
    minMarginPrice: j.minMarginPrice,
    judgement: j.judgement,
    reason: j.reason,
  };
}

/**
 * 시장 근거 흉내(서버 app/api/v2/_lib/marketEvidence.ts draftMarketEvidence 모양) — 판정은 draftSale 과 같은 것.
 * 초안 2 = 옛 초안(판매처·배송비 기록 없음 · 리뷰 수 모름 → "SKU 상세에서 다시 대조" 안내). withSupply = 등록 준비(#33 — 두 시장 상세를 읽은 뒤)
 */
function draftMarket(d: ProductDraft, withSupply: boolean): MarketEvidence {
  const sale = draftSale(d);
  const m = mockMarket(
    d.supplyNo,
    { basis: sale.basis, basisLabel: sale.basisLabel, price: sale.basis === "unknown" ? null : d.price.mid, sampleN: null, samples: [], minMarginPrice: sale.minMarginPrice, judgement: sale.judgement, reason: sale.reason },
    { myPrice: d.price.mid, old: d.supplyNo === "5002", where: "draft" },
  );
  if (!withSupply) return m;
  const market = d.supplySource === "도매꾹" ? "dome" : "supply";
  return { ...m, supply: mockSupply(d.supplyNo, market, d.evidence.cost?.unit ?? d.supplyCost, 10_900, { salePrice: null }), supplyNote: null };
}

/** 공급사 최소 재판매가 흉내 — 판매가 예측(band) 초안만 권장가의 90%(100원 단위)로 설정돼 있다고 본다. 나머지는 미설정(null) */
const resaleOf = (d: ProductDraft): number | null => (d.priceBasis === "band" ? Math.round((d.price.mid * 0.9) / 100) * 100 : null);

/**
 * 매입처 옵션 흉내(lib/domeggook.ts parseSupplyOptions 모양) — 초안 0 = 티셔츠 실측 44642098 모양(컬러 4 × 사이즈 4 · 일부 품절·숨김·이 시장 불가) ·
 * 초안 1 = 클립보드 실측 49959915 모양(색상 6 · 추가금 0 · 재고 9천대) · 초안 2 = 옵션 원본을 못 읽음(optionsError) · 나머지 = 옵션 없음(null)
 */
function prepareOptions(d: ProductDraft): Pick<RegisterPrepare, "options" | "optionsError"> {
  const n = Number(d.supplyNo) - 5000;
  if (n === 1) {
    const colors = ["블루", "화이트", "핑크", "그린", "네이비", "블랙"];
    return {
      options: {
        sets: [{ name: "색상", values: colors }],
        items: colors.map((c, i) => ({ key: `0${i}`, values: [c], label: c, addPrice: 0, stock: 9120 + i * 37, sellable: true, hidden: false })),
      },
      optionsError: null,
    };
  }
  if (n === 0) {
    const colors = ["블랙", "화이트", "네이비", "그레이"];
    const sizes = ["90(M)", "95(L)", "100(XL)", "105(2XL)"];
    const items = colors.flatMap((c, ci) =>
      sizes.map((s, si) => ({
        key: `0${ci}_0${si}`,
        values: [c, s],
        label: `${c}/${s}`,
        addPrice: si === 3 ? 1000 : 0,
        // 그레이 2XL 품절 · 화이트 90 숨김 · 네이비 105 사입 불가
        stock: c === "그레이" && si === 3 ? 0 : 40 + ci * 10 + si,
        sellable: !(c === "네이비" && si === 3),
        hidden: c === "화이트" && si === 0,
      })),
    );
    return { options: { sets: [{ name: "컬러", values: colors }, { name: "사이즈", values: sizes }], items }, optionsError: null };
  }
  if (n === 2) return { options: null, optionsError: "도매꾹 상세 selectOpt 를 JSON 으로 읽지 못했습니다(흉내)" };
  return { options: null, optionsError: null };
}

/** 등록 준비의 원가·판정 — floor 근거 초안은 도매꾹 원가를 못 읽은 경우(원가 0 + 사유)를 흉내 낸다 */
function prepareCost(d: ProductDraft): { source: Pick<RegisterPrepare["source"], "costPrice" | "costNote">; sale: RegisterPrepare["sale"]; confirmed: boolean } {
  const confirmed = d.priceBasis !== "floor";
  const costNote = confirmed ? `${d.supplySource === "도매꾹" ? "사입(도매꾹)" : "위탁(도매매)"} 상세 공급가 · 최소 주문 1개 기준` : "원가 미확인 — 도매꾹 상세에 공급가가 없습니다(옵션가만 있음)";
  const j = judgeDraft(d, confirmed ? d.supplyCost : null, confirmed ? null : costNote);
  return {
    source: { costPrice: confirmed ? d.supplyCost : 0, costNote },
    sale: {
      basis: j.basis,
      basisLabel:
        j.basis === "unknown"
          ? "판매가 미상 — 초안 가격은 판매가 근거가 아닙니다(최소마진가 임시값 또는 옛 키워드 표본가) · 판매가를 직접 정하십시오"
          : j.basisLabel,
      minMarginPrice: j.minMarginPrice,
      minMarginRate: d.supplySource === "도매꾹" ? 0.15 : 0.1,
      resaleMinimum: resaleOf(d),
      judgement: j.judgement,
      reason: j.reason,
    },
    confirmed,
  };
}

function row(d: ProductDraft): DraftListRow {
  const l = lines(d.reviewNotes);
  const h = history.get(d.id)?.[0] ?? null;
  return {
    id: d.id, keyword: d.keyword, title: d.title, supplySource: d.supplySource, supplyNo: d.supplyNo, supplyCost: d.supplyCost,
    price: d.price, marginRate: d.marginRate, priceBasis: d.priceBasis, status: d.status, heroImage: draftImagePool(d).hero,
    blockers: l.filter((x) => x.level === "block").length, warnings: l.filter((x) => x.level === "warn").length,
    handled: h ? { name: h.name, at: h.at, action: h.action } : null, createdAt: d.createdAt, updatedAt: d.updatedAt,
  };
}

const ordered = (status: DraftStatus) => drafts.filter((d) => d.status === status).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

function preview(d: ProductDraft, registration?: { saleComposition?: SaleComposition; supplier?: string | null }) {
  const r = renderDraft(d, registration);
  return { html: r.html, htmlDigest: createHash("sha256").update(r.html).digest("hex"), heroImage: r.heroImage, detailImages: r.detailImages, spec: r.spec, summary: r.summary, highlights: r.highlights, missing: r.missing, overriddenSpec: r.overriddenSpec };
}

function detail(d: ProductDraft): DraftRes {
  const list = ordered(d.status).map((x) => x.id);
  const at = list.indexOf(d.id);
  const pool = draftImagePool(d);
  const r = renderDraft(d);
  const hl = (d.sections ?? []).find((s) => s.kind === "highlight");
  return {
    ok: true,
    asOf: now(),
    draft: {
      id: d.id, keyword: d.keyword, title: d.title, supplySource: d.supplySource, supplyNo: d.supplyNo, supplyUrl: d.supplyUrl, supplyCost: d.supplyCost,
      priceBasis: d.priceBasis, price: d.price, marginRate: d.marginRate, status: d.status, createdAt: d.createdAt, updatedAt: d.updatedAt, reviewedAt: d.reviewedAt,
      evidence: d.evidence, review: lines(d.reviewNotes),
      sections: (d.sections ?? []).map((s) => ({ kind: s.kind, heading: s.heading, body: s.body, from: s.from })),
      searchTags: searchTags(d),
      sale: draftSale(d),
      marketEvidence: draftMarket(d, false),
    },
    preview: preview(d),
    edit: {
      summary: (d.sections ?? []).find((s) => s.kind === "hero")?.body ?? null,
      highlights: hl ? hl.body.split("\n") : r.highlights,
      spec: draftSpecValues(d), hero: pool.hero, images: pool.detail, pool: pool.all,
    },
    handled: history.get(d.id)?.[0] ?? null,
    history: history.get(d.id) ?? [],
    neighbors: { prev: list[at - 1] ?? null, next: list[at + 1] ?? null, index: at, total: list.length },
    registerHref: `/products/new?no=${d.supplyNo}&market=supply&draftId=${encodeURIComponent(d.id)}`,
  };
}

const log = (id: string, action: string, detail: string | null) => history.set(id, [{ at: now(), name: "대표", action, detail }, ...(history.get(id) ?? [])]);

/** 가짜 사진 — 주소마다 다른 색 네모 */
export function mockImage(u: string): string {
  let h = 0;
  for (const c of u) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="hsl(${h} 45% 78%)"/><text x="300" y="320" font-size="40" text-anchor="middle" fill="#333">${u.split("/").pop()}</text></svg>`;
}

export function handleDrafts(method: string, url: URL, body: string): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (method === "POST" && p === "/api/v2/drafts/from-sku") {
    const b = JSON.parse(body) as { no?: string };
    if (b.no === "999") return { status: 422, body: { ok: false, reason: "초안 안 만듦 — 공급사 최소 재판매가 15,000원 > 시장 실판매가 11,900원" } };
    const first = drafts[0];
    if (!first) return { status: 422, body: { ok: false, reason: "초안 불가" } };
    return { status: 200, body: { ok: true, asOf: new Date().toISOString(), draftId: first.id, existing: false, note: "사진 4장(원본 9장) · 조각 6개 · 근거 confirmed · 검수 통과", missing: [], failures: [] } };
  }
  if (method === "GET" && p === "/api/v2/drafts") {
    const status = (url.searchParams.get("status") ?? "ai_reviewed") as DraftStatus;
    const q = url.searchParams.get("q");
    const rows = ordered(status).filter((d) => !q || d.title.includes(q) || d.keyword.includes(q) || d.id.includes(q)).map(row);
    const counts = { draft: 0, ai_reviewed: 0, approved: 0, listed: 0, dropped: 0, trashed: 0 };
    for (const d of drafts) counts[d.status] += 1;
    const res: DraftsRes = { ok: true, asOf: now(), status, q, counts, rows, total: rows.length, truncated: false, lastRun: { snapshotDate: "2026-09-24", startedAt: ago(5), finishedAt: ago(4.5), note: null } };
    return { status: 200, body: res };
  }
  if (method === "POST" && p === "/api/v2/register/preview") {
    const b = JSON.parse(body || "{}") as PreviewReq;
    const d = drafts.find((x) => x.id === b.draftId);
    if (!d) return { status: 404, body: { ok: false, reason: "초안을 찾지 못했습니다" } };
    if (b.registration) {
      const composition = parseSaleComposition(b.registration.saleComposition);
      if (!composition.ok) return { status: 400, body: { ok: false, reason: composition.reason } };
    }
    const input = b.registration ? { ...d, title: b.registration.title || d.title } : d;
    const edits = b.registration ? { spec: Object.fromEntries(Object.entries(b.registration.spec).filter(([, value]) => value?.trim())), images: b.registration.images } : b;
    const r = applyDraftEdit(input, edits);
    if (!r.ok) return { status: 400, body: { ok: false, reason: r.reason } };
    const res: PreviewRes = { ok: true, asOf: now(), preview: preview({ ...input, sections: r.sections }, b.registration) };
    return { status: 200, body: res };
  }
  if (method === "GET" && p === "/api/v2/register/prepare") {
    const d = drafts.find((x) => x.id === url.searchParams.get("draftId"));
    if (!d) return { status: 404, body: { ok: false, reason: "초안을 찾지 못했습니다" } };
    const category = url.searchParams.get("category") || "78797";
    const pool = draftImagePool(d);
    const cost = prepareCost(d);
    const res: RegisterPrepareRes = {
      ok: true,
      asOf: now(),
      prepare: {
        draftId: d.id, no: d.supplyNo, market: d.supplySource === "도매꾹" ? "dome" : "supply", title: d.title,
        categoryCode: category, predictedCategory: { id: "78797", name: "캠핑의자" }, categoryPredictionError: null,
        // 원가 내역 흉내 — 도매매 위탁가 = 원가, 도매꾹 사입가는 그보다 싸고 최소 5개(실측 49959915: 위탁 1,500원 · 사입 1,200원 · 최소 5개)
        source: { ...cost.source, shippingFee: 3000, shippingBearer: "P", inventory: 42, priceSupply: cost.source.costPrice, priceDome: Math.round(cost.source.costPrice * 0.8), domeMoq: 5, apiModel: "", imageReusable: true, heroImage: pool.hero ?? "", categoryPath: ["스포츠/레저", "캠핑"] },
        spec: draftSpecValues(d),
        meta: {
          // 실측 카테고리 79995 메타 모양(색상 STRING · 수량 NUMBER 개/박스/세트)
          mandatoryAttributes: [
            { name: "모델명/품번", hint: null, dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] },
            { name: "색상", hint: "EXPOSED · STRING", dataType: "STRING", basicUnit: null, usableUnits: [], inputValues: [] },
            { name: "수량", hint: "EXPOSED · NUMBER · 단위 개", dataType: "NUMBER", basicUnit: "개", usableUnits: ["개", "박스", "세트"], inputValues: [] },
          ],
          noticeGroups: ["스포츠용품", "기타 재화"],
          noticeCategories: ["스포츠용품", "기타 재화"].map((name) => ({ name, fields: [{ name: "품명 및 모델명", required: true }, { name: "제조국(원산지)", required: true }, { name: "재질", required: false }] })),
          certifications: [{ value: "KC_SAFE", label: "안전확인 · OPTIONAL", dataType: "CODE", required: "OPTIONAL" }],
        },
        margin: cost.confirmed ? { margin: 2100, marginRate: d.marginRate ?? 0, grade: "B", breakEvenPrice: d.price.floor } : null,
        sellPrice: d.price.mid,
        sale: cost.sale,
        blockers: [],
        ...prepareOptions(d),
        marketEvidence: draftMarket(d, true),
        // 등록 게이트 재료 흉내 — 운영은 listingRules·legalGate·heroImage·imageClaims
        titleCheck: { supplier: `[도매라인]최저가* ${d.title}`, suggested: suggestTitle(d.title).title, removed: ["[도매라인]", "*", "최저가"], problems: titleProblems(suggestTitle(d.title).title) },
        legal: {
          hits: [{ id: "cert-living", level: "CERT", label: "생활용품 — KC 안전확인·안전기준준수 대상 여부 확인", action: "KC 안전확인 신고번호 확인", matchedOn: "\"텐트\"" }],
          certNeeded: true,
        },
        hero: { url: pool.hero ?? "", width: 760, height: 760, problems: [], warnings: ["배경이 흰색이 아닙니다(테두리 흰색 12%) — 쿠팡 대표이미지 가이드는 흰 배경입니다"] },
        imageScan: null,
        shipping: { outboundDays: 2, basis: "공급사 준비기간 즉시 · 평균 발송 0.3일 → 발송 1일 + 위탁 발주 1일 = 2일", warning: null, vacation: null, supplier: "주식회사 디에이치트레이딩(흉내)", extraFee: { jeju: 3000, islands: 7000 } },
      },
    };
    return { status: 200, body: res };
  }
  if (method === "POST" && /^\/api\/v2\/drafts\/[^/]+\/image-scan$/.test(p)) {
    const res: ImageScanRes = {
      ok: true,
      asOf: now(),
      id: decodeURIComponent(p.split("/")[4] ?? ""),
      scan: {
        scannedAt: now(), model: "qwen3.5:9b(흉내)", urls: [], hero: { text: false, logo: false, watermark: false, words: "" },
        findings: [{ kind: "claim", label: "시험·안전 주장은 시험성적서 등 증빙이 있어야 씁니다", text: "항균 99.9% 원단", url: "" }],
        error: null,
      },
      logReason: null,
    };
    return { status: 200, body: res };
  }
  if (method === "POST" && p === "/api/v2/register/margin") {
    // 흉내 수수료(mock-skus.ts judgeOf 와 같은 12% + 300원) — 운영은 lib/margin.ts
    const b = JSON.parse(body || "{}") as RegisterMarginReq;
    if (!Array.isArray(b.lines) || b.lines.length === 0 || b.lines.length > 200) return { status: 400, body: { ok: false, reason: "lines 는 1~200줄이어야 합니다(흉내)" } };
    const shippingBorne = b.shippingBearer === "P" ? b.shippingFee : 0;
    const res: RegisterMarginRes = {
      ok: true,
      asOf: now(),
      lines: b.lines.map((l) => {
        const goodsCost = l.unitCost * b.qty;
        const margin = Math.round(l.sellPrice * 0.88 - goodsCost - shippingBorne - 300);
        return {
          goodsCost,
          shippingBorne,
          minMarginPrice: Math.ceil((goodsCost + shippingBorne + 300) / (0.88 - b.minMarginRate)),
          margin,
          marginRate: margin / l.sellPrice,
          breakEvenPrice: Math.ceil((goodsCost + shippingBorne + 300) / 0.88),
        };
      }),
    };
    return { status: 200, body: res };
  }
  if (method === "POST" && p === "/api/v2/register") {
    const b = JSON.parse(body || "{}") as Partial<RegisterReq>;
    const d = drafts.find((x) => x.id === b.draftId);
    if (!d) return { status: 404, body: { ok: false, reason: "초안을 찾지 못했습니다" } };
    if (d.status !== "approved") return { status: 409, body: { ok: false, reason: `승인된 초안만 등록합니다 — 지금 '${d.status}'` } };
    const resale = resaleOf(d);
    const supply = prepareOptions(d);
    if (b.options) {
      // 서버 create 흉내 — 옵션 원본을 못 읽었으면 옵션 등록을 막고, 고른 키를 매입처 옵션에서 다시 확인한다
      const fail = (reason: string, field: string): { status: number; body: RegisterRes } => ({ status: 200, body: { ok: true, asOf: now(), created: false, reason, field, missing: [], payload: null, httpStatus: 400 } });
      if (supply.optionsError !== null || !supply.options) return fail(`옵션 원본을 읽지 못해 옵션 등록을 막았습니다 — ${supply.optionsError ?? "이 상품은 옵션이 없습니다"}(흉내)`, "options");
      const known = supply.options.items;
      const bad = b.options.items.filter((x) => {
        const it = known.find((k) => k.key === x.key);
        return !it || !it.sellable || it.hidden || it.stock <= 0;
      });
      if (bad.length) return fail(`팔 수 없는 옵션 키: ${bad.map((x) => x.key).join(", ")}(흉내)`, "options");
      const low = b.options.items.filter((x) => resale !== null && x.sellPrice < resale);
      if (low.length) return fail(`옵션 판매가가 공급사 최소 재판매가 ${resale?.toLocaleString("ko-KR")}원보다 낮습니다: ${low.map((x) => x.key).join(", ")}(흉내)`, "sellPrice");
    }
    if (resale !== null && (b.sellPrice ?? 0) < resale) {
      const res: RegisterRes = { ok: true, asOf: now(), created: false, reason: `판매가 ${(b.sellPrice ?? 0).toLocaleString("ko-KR")}원이 공급사 최소 재판매가 ${resale.toLocaleString("ko-KR")}원보다 낮습니다(흉내)`, field: "sellPrice", missing: [], payload: null, httpStatus: 400 };
      return { status: 200, body: res };
    }
    if ((b.sellPrice ?? 0) < 1000) {
      const res: RegisterRes = { ok: true, asOf: now(), created: false, reason: "쿠팡 400 — 판매가가 너무 낮습니다(흉내)", field: "sellPrice", missing: [], payload: { sellPrice: b.sellPrice }, httpStatus: 502 };
      return { status: 200, body: res };
    }
    d.status = "listed";
    d.updatedAt = now();
    log(d.id, "쿠팡 등록", `상품ID 15000${d.supplyNo} · ${b.requestApproval ? "승인요청" : "임시저장"}`);
    const res: RegisterRes = { ok: true, asOf: now(), created: true, sellerProductId: `15000${d.supplyNo}`, itemCount: b.options ? b.options.items.length : 1, requested: Boolean(b.requestApproval), note: "임시저장됐습니다(흉내)", notes: ["고시 3개 항목이 '상세페이지 참조'로 전송됨 — Wing에서 보완 권장"], listingWarning: null, costWarning: null, draftStatus: "listed", logReason: null };
    return { status: 200, body: res };
  }
  const m = /^\/api\/v2\/drafts\/([^/]+)(\/(decision|rebuild|restore))?$/.exec(p);
  if (!m) return null;
  const id = decodeURIComponent(m[1] ?? "");
  const d = drafts.find((x) => x.id === id);
  if (!d) return { status: 404, body: { ok: false, reason: `초안을 찾지 못했습니다 — ${id}` } };
  const sub = m[3] ?? "";
  if (method === "GET" && sub === "") return { status: 200, body: detail(d) };
  if ((method === "DELETE" && sub === "") || (method === "POST" && sub === "restore")) {
    if (d.status === "listed") return { status: 409, body: { ok: false, reason: "쿠팡 등록 이력은 휴지통으로 옮기지 않습니다" } };
    if (sub === "restore" && d.status !== "trashed") return { status: 409, body: { ok: false, reason: "휴지통의 초안만 복원합니다" } };
    d.status = sub === "restore" ? (d.reviewedAt ? "ai_reviewed" : "draft") : "trashed";
    d.updatedAt = now();
    log(d.id, sub === "restore" ? "휴지통 복원" : "휴지통 이동", null);
    return { status: 200, body: { ok: true, asOf: now(), id: d.id, status: d.status, logReason: null } };
  }
  if (d.status === "trashed") return { status: 409, body: { ok: false, reason: "휴지통의 초안입니다 — 먼저 복원하십시오" } };
  if (method === "PATCH" && sub === "") {
    if (d.status === "listed" || d.status === "dropped") return { status: 409, body: { ok: false, reason: "등록·접은 초안은 고치지 않습니다" } };
    const r = applyDraftEdit(d, JSON.parse(body || "{}") as DraftEditReq);
    if (!r.ok) return { status: 400, body: { ok: false, reason: r.reason } };
    const reopened = d.status === "approved" && r.changed.length > 0;
    if (r.changed.length) {
      d.sections = r.sections;
      d.updatedAt = now();
      if (reopened) d.status = "ai_reviewed";
      log(d.id, "편집", r.changed.join(", "));
    }
    const res: DraftEditRes = { ok: true, asOf: now(), id: d.id, status: d.status, changed: r.changed, reopened, logReason: null };
    return { status: 200, body: res };
  }
  if (method === "POST" && sub === "decision") {
    const b = JSON.parse(body || "{}") as { decision?: string; note?: string };
    if (d.status === "listed") return { status: 409, body: { ok: false, reason: "이미 등록된 초안입니다" } };
    d.status = b.decision === "approve" ? "approved" : b.decision === "reject" ? "dropped" : "draft";
    d.updatedAt = now();
    log(d.id, b.decision === "approve" ? "승인" : b.decision === "reject" ? "반려" : "다시 열기", b.note || null);
    const res: DecisionRes = { ok: true, asOf: now(), id: d.id, status: d.status, fileReason: null, logReason: null };
    return { status: 200, body: res };
  }
  if (method === "POST" && sub === "rebuild") {
    const res: RebuildRes = { ok: true, asOf: now(), id: d.id, status: d.status, note: "사진 4장 · 판독 3항목 · 재검증 경고 1", missing: [], failures: [], logReason: null };
    return { status: 200, body: res };
  }
  return null;
}
