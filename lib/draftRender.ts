import { buildDetailHtml, type DetailPageInput, type OverseasDetailNotice, type ProductSpec } from "./detailPage.ts";
import { sellerModelCode } from "../ui/src/lib/api/contract/registration.ts";
import type { ProductDraft } from "./productDraft.ts";
import { createHash } from "node:crypto";
import { suggestTitle } from "../ui/src/lib/api/contract/listingRules.ts";
import type { SaleComposition } from "../ui/src/lib/api/contract/saleComposition.ts";
import { cleanSpecValue } from "../ui/src/lib/api/contract/specValues.ts";
import { isDetailBlock, type DetailContent, type DetailPolicy } from "../ui/src/lib/api/contract/detailContent.ts";

/**
 * 초안(조각) → **쿠팡 상세페이지**. 검수를 통과한 그 내용이 그대로 등록되게 하는 이음매다.
 *
 * 🔴 이게 없으면 파이프라인이 끊긴다. /api/products/create 는 초안을 안 거치고 **자체적으로**
 *    상세를 만들어 왔다 — 즉 사람과 AI 가 검수한 내용과 실제로 등록되는 내용이 **다른 것**이었다.
 *    검수의 의미는 "검수한 것이 나간다"에 있지, 검수 로그를 남기는 데 있지 않다.
 *
 * 🔴 **없는 것을 지어내지 않는다.** 조각에 없으면 비운다. buildDetailHtml 은 빈 값을 알아서 뺀다.
 */

export interface RenderedDraft {
  html: string;
  htmlDigest: string;
  /** 최종 등록은 이 입력에 서버가 검증한 판매 구성만 더해 같은 렌더러를 쓴다. */
  input: DetailPageInput;
  /** 쿠팡 대표이미지. 없으면 등록이 불가능하다 — 호출부가 막아야 한다. */
  heroImage: string | null;
  detailImages: string[];
  spec: ProductSpec;
  summary: string | null;
  /**
   * 상세페이지에 실린 셀링포인트. 🔴 **화면에 내려줘야 한다** — 등록 화면은 이 값으로 미리보기를
   * 만든다. 안 내려주면 미리보기는 셀링포인트가 빈 채로 보이는데 전송본에는 실려서, "미리보기 =
   * 실전송" 보장이 초안 경로에서만 깨진다(실측 2026-09-15).
   */
  highlights: string[];
  /** 렌더에 필요한데 없는 것들. 조용히 넘기지 않는다. */
  missing: string[];
  /** 등록 화면이 채워 초안 값을 덮은 사양 라벨. 조용히 바꾸지 않는다 — 호출부가 기록한다. */
  overriddenSpec: string[];
  /** 초안 조각에 있었지만 값이 아니라 안내 문구("," · "상세정보 별도표기")라 뺀 사양 — `라벨 "원래 값"` */
  placeholderDropped: string[];
  /** 상세페이지 머리·쿠팡 상품명에 쓰는 제목 — 사람이 고친 제목, 없으면 도매 원문을 쿠팡 규칙으로 다듬은 제안(listingRules suggestTitle) */
  title: string;
}

/**
 * 등록 화면에서 **사람이 직접 손댄** 값. 초안이 기본이고 이것이 그 위에 덮인다.
 *
 * 🔴 사람 손을 거친 값이므로 "검수한 것이 나간다"에 어긋나지 않는다. 대신 화면이 **미리보기로
 *    보여 준 그것**이어야 한다 — 그래서 상세페이지 HTML 도 이 병합본으로 다시 만든다.
 * 🔴 빈 값은 덮지 않는다. 화면이 안 보낸 칸까지 반영하면 검수본이 깎인다.
 */
export interface DraftOverride {
  spec?: ProductSpec | null;
  /** 화면에서 고른 상세 사진. 빈 배열이면 초안 것을 쓴다(사진 없는 상세페이지를 만들지 않는다). */
  detailImages?: string[] | null;
  summary?: string | null;
  highlights?: string[] | null;
  /** 등록 화면에서 사람이 확인·수정한 상품명. 없으면 도매 원문 제목을 쿠팡 규칙으로 다듬은 제안을 쓴다 */
  title?: string | null;
  /** 공급사 사업자명(도매꾹 상세 seller.company.name) — 위탁판매·개인정보 처리 위탁 고지의 수탁자. 모르면 "공급사"로만 적힌다 */
  supplier?: string | null;
  saleComposition?: SaleComposition;
  /** 배송·반품·AS 숫자 — 등록 준비(미리보기)와 등록(create)이 각자 지금 값으로 넘긴다. 다르면 해시가 달라 등록이 멈춘다 */
  policy?: DetailPolicy;
}

/** 조각의 구조 값(data)을 쿠팡 ProductSpec 자리에 놓는다. 이름이 다르면 extra 로 간다. */
/** extra 는 자유 사양 자리라 여기 매핑 대상이 아니다(타입도 문자열이 아니다). */
export type SpecTextKey = Exclude<keyof ProductSpec, "extra">;
export const SPEC_MAP: Record<string, SpecTextKey> = {
  원산지: "madeIn",
  제조: "maker",
  모델: "modelNo",
  브랜드: "brand",
  재질: "material",
  색상: "color",
  크기: "size",
  무게: "weight",
  // 이미지 판독(lib/draftCopy.ts factSections)이 채우는 두 칸 — 등록 시 인증번호·정격전압 고시로 간다.
  KC: "kcCert",
  전원: "power",
};

/** 사양표에 싣지 않는 메타 라벨 — 분류는 쿠팡 카테고리로 따로 가고, 출처는 검수용 표기다. */
const META_LABELS = new Set(["분류", "출처"]);

/** 덮어쓴 칸을 사람이 읽는 이름으로 기록하기 위한 역매핑 */
export const SPEC_LABEL = Object.fromEntries(
  Object.entries(SPEC_MAP).map(([label, key]) => [key, label]),
) as Record<SpecTextKey, string>;

function imagesOf(draft: ProductDraft, heading: string): string[] {
  const s = (draft.sections ?? []).find((x) => x.kind === "image" && x.heading === heading);
  return s ? s.body.split("\n").map((u) => u.trim()).filter(Boolean) : [];
}

/**
 * @param override 등록 화면에서 **사람이 직접 손댄** 값(DraftOverride). 초안에 없던 칸(모델명·
 *   원산지)을 사람이 메우고 등록하는 경로가 실재한다 — 그 입력을 버리면 화면은 "수정 가능"이라고
 *   해 놓고 등록은 초안 값으로 하게 된다(실측 2026-09-15: 모델 없는 초안에 모델명을 넣어도
 *   create 가 400 "모델명이 없습니다"를 냈다). 무엇을 덮었는지는 overriddenSpec 으로 드러낸다.
 */
export function renderDraft(draft: ProductDraft, override?: DraftOverride | null): RenderedDraft {
  const sections = draft.sections ?? [];
  const missing: string[] = [];
  const overriddenSpec: string[] = [];
  /** 값이 아니라 안내 문구라 뺀 사양 — 등록을 막지는 않는다(빈 칸은 각 게이트가 본다). 사람이 알게 화면에 보인다 */
  const placeholderDropped: string[] = [];

  const heroImage = imagesOf(draft, "대표이미지")[0] ?? null;
  if (!heroImage) missing.push("대표이미지 — 쿠팡은 대표이미지 없이 등록되지 않습니다");
  // 🔴 화면에서 고른 사진이 있으면 그것이 나간다 — 사람이 미리보기로 확인한 그 목록이다.
  //    비어 있으면 초안 것을 쓴다(고르지 않았다고 사진 없는 상세페이지를 만들지 않는다).
  const draftImages = imagesOf(draft, "상품 사진");
  // http(s) 가 아닌 것은 쿠팡이 받지 않는다 — 여기서 거르면 HTML 과 전송 목록이 같은 것으로 남는다
  const chosen = (override?.detailImages ?? [])
    .map((u) => (typeof u === "string" ? u.trim() : ""))
    .filter((u) => /^https?:\/\//i.test(u));
  const detailImages = chosen.length ? chosen : draftImages;
  if (detailImages.length === 0) missing.push("상품 사진 — 글만 있는 상세페이지는 팔리지 않습니다");

  const spec: ProductSpec = {};
  const extra: Record<string, string> = {};
  for (const [label, value] of Object.entries(
    sections.find((x) => x.kind === "spec")?.data ?? {},
  )) {
    const key = SPEC_MAP[label];
    // 🔴 자리표시자("," · "상세정보 별도표기")는 값이 아니다 — 옛 초안 조각에 남아 있어도 사양표·모델명·고시로 내보내지 않는다(2026-10-10)
    if (key) {
      const v = cleanSpecValue(key, value);
      if (v !== null) spec[key] = v;
      else placeholderDropped.push(`${label} "${value}"`);
    }
    // 🔴 분류는 쿠팡 카테고리로 따로 가는 값이라 사양표에 넣지 않는다(중복 표시가 된다). 출처는 검수 표기다.
    else if (!META_LABELS.has(label)) extra[label] = value;
  }
  if (Object.keys(extra).length) spec.extra = extra;

  // 🔴 사람이 등록 화면에서 채운 값이 초안 값을 덮는다. 이 병합 뒤의 spec 이 사양표 HTML·
  //    고시정보·쿠팡 속성에 **한 벌로** 쓰인다 — 여기서 갈라지면 상세페이지와 등록값이 어긋난다.
  //    저장된 등록 입력(registration.spec)이 먼저 덮고, 이번 요청의 화면 값(override.spec)이 그 위에 덮는다 —
  //    새로고침한 검수 화면 미리보기도 사람이 저장한 사양을 그대로 보인다(2026-10-10).
  const saved = draft.registration ?? null;
  for (const [key, label] of Object.entries(SPEC_LABEL) as [SpecTextKey, string][]) {
    const given = cleanSpecValue(key, override?.spec?.[key]) ?? cleanSpecValue(key, saved?.spec?.[key]);
    if (!given || given === spec[key]) continue;
    spec[key] = given;
    overriddenSpec.push(label);
  }

  if (Object.keys(spec).length === 0) missing.push("상품 사양 — 사양표가 빈 채로 나갑니다");

  // hero 조각은 LLM 이 쓴 한 줄 소개다. 없으면 소개 없이 낸다(지어내지 않는다).
  const draftSummary = sections.find((x) => x.kind === "hero")?.body ?? null;
  const summary = override?.summary?.trim() || draftSummary;

  // 공급처 전체 옵션 수는 실제 판매 선택과 다르므로 자동 생성한 개수 문구를 구매자용 강조로 올리지 않는다.
  const edited = sections.find((x) => x.kind === "highlight");
  const draftHighlights = edited
    ? edited.body.split("\n").map((l) => l.trim()).filter(Boolean)
    : sections
        .filter((x) => x.kind === "option" || x.kind === "caution")
        .filter((x) => !(x.kind === "option" && x.from !== "human" && x.from !== "agent" && /^\d+가지 옵션 중에서 고르실 수 있습니다\.$/.test(x.body.trim())))
        .map((x) => x.body.split("\n")[0])
        .filter(Boolean);
  const givenHighlights = (override?.highlights ?? []).map((h) => h.trim()).filter(Boolean);
  const highlights = givenHighlights.length ? givenHighlights : draftHighlights;

  /**
   * 🔴 검색어(seo) 조각은 **상세페이지에 싣지 않는다.** 그건 등록 시 검색태그 필드로 가는 값이지
   *    본문에 나열할 것이 아니다 — 본문에 키워드를 늘어놓는 것은 쿠팡이 어뷰징으로 본다.
   */
  // 🔴 도매 원문 제목("[도매라인]최저가*…")을 상세페이지 머리에 그대로 싣지 않는다 — 쿠팡 상품명 규칙과 같은 잣대(listingRules)
  const title = override?.title?.trim() || saved?.title?.trim() || suggestTitle(draft.title).title || draft.title;

  // 내용 블록(구성품·사이즈·옵션 안내·사용법·관리·주의) — 원문 근거가 확인된 줄만 조각에 있다(lib/draftDetailContent.ts)
  const content: DetailContent = {};
  for (const s of sections) {
    const block = s.data?.block;
    if (s.kind !== "detail" || !isDetailBlock(block)) continue;
    const lines = s.body.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length) content[block] = lines;
  }
  // 해외 초안이면 위탁판매 고지 대신 방식별 고지(구매대행 안내·관부가세·§36·배송대행업체 위탁) — 초안 값에서만
  const overseasNotice = overseasNoticeOf(draft, spec.kcCert);
  const input: DetailPageInput = {
    title,
    heroImage: heroImage ?? "",
    detailImages,
    spec,
    summary: summary ?? undefined,
    highlights,
    // 등록(create)은 그 순간 도매꾹 상세의 공급사 이름을 넘긴다 — 없으면 초안을 만들 때 남긴 이름(미리보기도 같은 고지를 그린다)
    supplier: override?.supplier ?? draft.evidence?.supplier ?? null,
    saleComposition: override?.saleComposition,
    ...(Object.keys(content).length ? { content } : {}),
    ...(override?.policy ? { policy: override.policy } : {}),
    ...(overseasNotice ? { overseas: overseasNotice } : {}),
    // 모델명 칸이 판매자 품번(DG-공급처 번호)이면 사양표에 '모델명'이라 적지 않는다(빈 칸 자동 채우기 — 대표님 2026-10-11)
    ...(spec.modelNo?.trim() && spec.modelNo.trim() === sellerModelCode(draft.supplyNo ?? "") ? { modelLabel: "판매자 품번" as const } : {}),
  };

  const html = buildDetailHtml(input);
  return {
    html,
    htmlDigest: detailHtmlDigest(html),
    input,
    heroImage,
    detailImages,
    spec,
    summary,
    highlights,
    missing,
    overriddenSpec,
    placeholderDropped,
    title,
  };
}

/** lib/overseasLegal.ts 가 KC 표시 고지에 번호 대신 넣는 자리표시 */
export const KC_NUMBER_PLACEHOLDER = "(번호 확인 필요)";

/**
 * 해외 초안(CP-28)의 상세페이지 고지 재료 — 초안에 굳힌 해외 매입 원문(overseas_json)에서만 만든다(미리보기·등록이 같은 값).
 * 국내 초안이면 null(위탁판매 고지 그대로).
 */
export function overseasNoticeOf(draft: Pick<ProductDraft, "sourcingMode" | "overseas">, certNumber?: string | null): OverseasDetailNotice | null {
  const mode = draft.sourcingMode ?? "domestic";
  if (mode === "domestic") return null;
  const o = draft.overseas;
  // 제품에 KC 표시가 있으면 도안+번호 고지(시행규칙 §57①) — 초안은 번호 없이 만들어져 자리표시가 있다. 사양 KC 칸(사람이 넣은 번호)으로 채운다
  const cert = certNumber?.trim() || null;
  const kc = mode === "overseas_proxy" ? (o?.legal.notice ?? null) : null;
  return {
    mode,
    platformLabel: o?.platformLabel ?? "해외 판매처",
    kcNotice: kc && cert ? kc.map((line) => line.replace(KC_NUMBER_PLACEHOLDER, cert)) : kc,
    forwarder: o?.inputs.forwarderName ?? null,
    deMinimisUsd: o?.cost.deMinimis?.limitUsd ?? null,
    taxBearer: o?.inputs.taxBearer ?? "customer",
  };
}

/** 화면에서 확인한 상세와 최종 전송본이 같은지 비교한다. */
export function detailHtmlDigest(html: string): string {
  return createHash("sha256").update(html, "utf8").digest("hex");
}

/** 등록 시 쓸 검색태그. seo 조각에서만 온다 — 없으면 빈 배열이다. */
export function searchTags(draft: ProductDraft): string[] {
  const seo = (draft.sections ?? []).find((x) => x.kind === "seo");
  return seo ? seo.body.split(",").map((t) => t.trim()).filter(Boolean) : [];
}
