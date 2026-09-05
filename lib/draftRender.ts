import { buildDetailHtml, type DetailPageInput, type ProductSpec } from "./detailPage.ts";
import type { ProductDraft } from "./productDraft.ts";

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
  /** 쿠팡 대표이미지. 없으면 등록이 불가능하다 — 호출부가 막아야 한다. */
  heroImage: string | null;
  detailImages: string[];
  spec: ProductSpec;
  summary: string | null;
  /** 렌더에 필요한데 없는 것들. 조용히 넘기지 않는다. */
  missing: string[];
}

/** 조각의 구조 값(data)을 쿠팡 ProductSpec 자리에 놓는다. 이름이 다르면 extra 로 간다. */
/** extra 는 자유 사양 자리라 여기 매핑 대상이 아니다(타입도 문자열이 아니다). */
type SpecTextKey = Exclude<keyof ProductSpec, "extra">;
const SPEC_MAP: Record<string, SpecTextKey> = {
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

function imagesOf(draft: ProductDraft, heading: string): string[] {
  const s = (draft.sections ?? []).find((x) => x.kind === "image" && x.heading === heading);
  return s ? s.body.split("\n").map((u) => u.trim()).filter(Boolean) : [];
}

export function renderDraft(draft: ProductDraft): RenderedDraft {
  const sections = draft.sections ?? [];
  const missing: string[] = [];

  const heroImage = imagesOf(draft, "대표이미지")[0] ?? null;
  if (!heroImage) missing.push("대표이미지 — 쿠팡은 대표이미지 없이 등록되지 않습니다");
  const detailImages = imagesOf(draft, "상품 사진");
  if (detailImages.length === 0) missing.push("상품 사진 — 글만 있는 상세페이지는 팔리지 않습니다");

  const spec: ProductSpec = {};
  const extra: Record<string, string> = {};
  for (const [label, value] of Object.entries(
    sections.find((x) => x.kind === "spec")?.data ?? {},
  )) {
    const key = SPEC_MAP[label];
    if (key) spec[key] = value;
    // 🔴 분류는 쿠팡 카테고리로 따로 가는 값이라 사양표에 넣지 않는다(중복 표시가 된다). 출처는 검수 표기다.
    else if (!META_LABELS.has(label)) extra[label] = value;
  }
  if (Object.keys(extra).length) spec.extra = extra;
  if (Object.keys(spec).length === 0) missing.push("상품 사양 — 사양표가 빈 채로 나갑니다");

  // hero 조각은 LLM 이 쓴 한 줄 소개다. 없으면 소개 없이 낸다(지어내지 않는다).
  const summary = sections.find((x) => x.kind === "hero")?.body ?? null;

  /**
   * 🔴 검색어(seo) 조각은 **상세페이지에 싣지 않는다.** 그건 등록 시 검색태그 필드로 가는 값이지
   *    본문에 나열할 것이 아니다 — 본문에 키워드를 늘어놓는 것은 쿠팡이 어뷰징으로 본다.
   */
  const input: DetailPageInput = {
    title: draft.title,
    heroImage: heroImage ?? "",
    detailImages,
    spec,
    summary: summary ?? undefined,
    // 옵션·배송·주의 조각을 셀링포인트로 올린다 — 사실이라 지어낸 것이 아니다.
    highlights: sections
      .filter((x) => x.kind === "option" || x.kind === "caution")
      .map((x) => x.body.split("\n")[0])
      .filter(Boolean),
  };

  return { html: buildDetailHtml(input), heroImage, detailImages, spec, summary, missing };
}

/** 등록 시 쓸 검색태그. seo 조각에서만 온다 — 없으면 빈 배열이다. */
export function searchTags(draft: ProductDraft): string[] {
  const seo = (draft.sections ?? []).find((x) => x.kind === "seo");
  return seo ? seo.body.split(",").map((t) => t.trim()).filter(Boolean) : [];
}
