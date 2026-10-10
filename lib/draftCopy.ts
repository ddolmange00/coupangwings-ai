import type { ProductSpec } from "./detailPage.ts";
import type { DraftSection, ProductDraft } from "./productDraft.ts";
import { cleanSpecValue, isRealSpecValue } from "../ui/src/lib/api/contract/specValues.ts";

/**
 * 상세페이지 조각 생성 — **사실은 원문에서, 문장만 LLM 이 쓴다.**
 *
 * 🔴 규격·원산지·옵션은 LLM 에게 맡기지 않는다. 그건 지어내면 허위표시가 되고,
 *    쿠팡에서는 그게 곧 제재다. LLM 이 만지는 것은 **카피(hero)와 검색어(seo)** 뿐이고
 *    나머지는 도매 원문 값을 그대로 옮긴다(from: "supply").
 *
 * 🔴 조각 단위인 이유: 통짜 HTML 이면 한 줄 고치려고 전부 다시 만들어야 한다.
 *    나중에 도는 검수 AI 가 "이 조각만 다시 써" 를 할 수 있어야 한다.
 */

export interface CopyFacts {
  /** 도매 원문에서 그대로 온 값들. 여기 있는 것만 사실로 쓴다. */
  optionCount: number;
  country: string;
  manufacturer: string;
  model: string | null;
  categoryPath: string[];
  shipFee: number | null;
  shipBearer: string | null;
  returnShippingFee: number | null;
  /** 시장에서 잘 팔리는 상품들의 제목 — 검색어 뽑는 재료다(베끼는 게 아니다). */
  marketTitles: string[];
  /**
   * 쿠팡 등록용 **대표이미지**(공급사 원본). 목록 썸네일(150px)은 최소요건 미달이라 쓰면 안 된다.
   */
  mainImage: string | null;
  /**
   * 상세페이지에 실을 **상품 사진**. 공급사 상세설명에서 배너·공지를 걸러낸 것이다
   * (lib/detailPage.ts classifyDetailImages). 🔴 사용권이 없으면 호출부가 빈 배열을 넘긴다 — 여기서 판단하지 않는다.
   */
  detailImages: string[];
  /**
   * 공급사 상세 이미지에서 **비전 모델이 읽은** 사양(lib/vision.ts). 도매꾹 API 는 모델명을 '상세페이지 참조'로만 주고
   * 브랜드·KC·규격을 아예 안 준다 — 그 값들은 이미지 안에만 있다. 🔴 이게 없으면 초안에 모델명이 없어
   * 등록 게이트(모델명 필수)를 영원히 못 넘는다(실측 2026-09-05: 초안 3건 전부 모델명 부재).
   * null = 판독 안 함/실패. 값은 원문 이미지에서 온 사실이라 from:"supply" 로 싣되 출처를 조각에 남긴다.
   */
  visionSpec?: ProductSpec | null;
}

export interface CopyDeps {
  /** LLM 1회. 실패하면 카피 없이 사실 조각만 낸다 — 문장이 없다고 초안이 죽지는 않는다. */
  write: (system: string, user: string) => Promise<string>;
}

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");

/**
 * 도매꾹은 빈 칸 대신 **자리표시자**를 넣는다 — "별도표기"·"상세페이지 참조"·"수입산" 같은 것들이다.
 * 🔴 이걸 그대로 상세페이지에 실으면 "원산지 · 수입산"처럼 아무 정보도 없는 줄이 남고,
 *    쿠팡 원산지 표기 요건도 못 채운다. 값이 아니라 자리표시자면 없는 것으로 본다.
 *    (실측 2026-09-03: 초안에 "원산지 · 수입산 / 제조 · 별도표기"가 그대로 실렸다.)
 */
const PLACEHOLDER = /^(수입산|국내산\/수입산)$/;
/**
 * 🔴 2026-10-10 — 예전에는 위 목록과 **정확히 같은** 글자만 걸러 "," · "상세정보 별도표기" · "상세참조" 가 사양에 실렸다(모델 16건·제조 42건).
 *    자리표시자 판정은 서버·화면 공통 규칙(ui/src/lib/api/contract/specValues.ts)을 쓴다. "수입산" 은 원산지 칸에서만 값이 아니라 여기 남긴다.
 */
function real(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  return isRealSpecValue(v) && !PLACEHOLDER.test(v);
}
/** 사양 칸(쿠팡 이름)별로 다듬은 값 — 모델·제조는 더 엄격하다. 값이 아니면 null */
function specValue(key: string, value: string | null | undefined): string | null {
  const v = cleanSpecValue(key, value);
  return v !== null && !PLACEHOLDER.test(v) ? v : null;
}

/**
 * 🔴 **대륙은 원산지가 아니다.** 쿠팡 원산지 표기는 국가(또는 "국산")를 요구한다.
 *    도매꾹 원문 '수입산_아시아'(하위 국가 칸이 빔)는 parseCountry 가 '아시아'로 돌려주고,
 *    그 값이 real() 을 통과해 초안에 실렸다(실측 2026-09-15, 초안 supply:60121660 원산지 '아시아').
 *    같은 상품의 상세 이미지에는 "제조국 : 중국"이 찍혀 있었다 — 대륙을 국가로 대접하면
 *    그 정확한 판독값이 들어갈 자리를 막는다.
 */
const CONTINENT = /^(아시아|유럽|아프리카|오세아니아|남미|북미|중남미|아메리카|기타국가)$/;
function isCountry(value: string | null | undefined): boolean {
  const v = (value ?? "").trim();
  return real(v) && !CONTINENT.test(v);
}

const SYSTEM =
  "쿠팡 상품 상세페이지 카피라이터입니다. 주어진 사실만 사용합니다. " +
  "확인되지 않은 성능·효능·인증·수상·1위 표현을 쓰지 않습니다. " +
  "과장 없이 짧고 구체적으로 씁니다. 요청한 형식 외의 말은 하지 않습니다.";

/**
 * 사실 조각 — LLM 없이 만든다. 여기 있는 값은 전부 도매 원문에서 온 것이다.
 *
 * 🔴 없는 값을 채우지 않는다. 모델번호가 '상세페이지 참조' 같은 자리표시자면 그 줄을 아예 뺀다 —
 *    빈 항목을 남기면 상세페이지가 "정보가 없는 상품"처럼 보인다.
 */
/**
 * 도매 원문의 분류가 이 상품과 **말이 되나**.
 *
 * 🔴 공급사가 분류를 잘못 넣는다. 실측(2026-09-03): "[cm00191] 수저통 수저정리함 주방 포크
 *    수저통"의 분류가 "디지털/가전 > 음향가전 > 이어폰"이었다. 그대로 상세페이지에 실으면
 *    쿠팡에 잘못된 카테고리로 등록된다.
 *
 * 판정은 **글자 겹침**으로 한다 — 분류의 어느 마디도 어휘와 두 글자 이상 겹치지 않으면
 * 남의 카테고리로 본다. 한국어 상품 분류는 상품명의 말을 그대로 쓴다("수저" ⊂ "수저통").
 *
 * 🔴 어휘에 **시장 상품 제목까지 넣는다.** 상품명·키워드만 쓰면 맞는 분류도 떨어진다 —
 *    "주방 > 정리"는 "로에드 스테인레스 칼블럭"과 글자가 안 겹치지만 맞는 분류다.
 *    같은 자리에서 팔리는 상품들의 제목에는 "싱크대 칼 꽂이 **주방** 부착식"처럼
 *    그 상품군이 실제로 쓰는 말이 들어 있어서, 그걸 어휘로 삼으면 이 오판이 사라진다.
 */
export function categoryFits(
  categoryPath: string[],
  title: string,
  keyword: string,
  marketTitles: string[] = [],
): boolean {
  if (categoryPath.length === 0) return true; // 분류가 없으면 판정할 것도 없다
  const words = [title, keyword, ...marketTitles].join(" ").replace(/[^가-힣a-zA-Z0-9]+/g, "");
  const grams = new Set<string>();
  for (let i = 0; i + 2 <= words.length; i++) grams.add(words.slice(i, i + 2));
  return categoryPath.some((seg) => {
    const s = seg.replace(/[^가-힣a-zA-Z0-9]+/g, "");
    for (let i = 0; i + 2 <= s.length; i++) if (grams.has(s.slice(i, i + 2))) return true;
    return false;
  });
}

export function factSections(draft: ProductDraft, facts: CopyFacts): DraftSection[] {
  const sections: DraftSection[] = [];

  // 🔴 남의 분류는 싣지 않는다. 빼는 것으로 끝내지 않고 buildSections 가 사유를 올린다.
  const fits = categoryFits(facts.categoryPath, draft.title, draft.keyword, facts.marketTitles);
  /**
   * 🔴 표시용 문자열과 **구조를 함께** 담는다. 등록(쿠팡 ProductSpec)이 구조를 필요로 하는데
   *    body 만 남기면 "원산지 · 중국 / 제조 · 데몬하우스" 를 다시 쪼개야 하고 그건 취약하다.
   *    조각이 곧 소스여야 초안에서 등록까지 한 줄로 흐른다(lib/draftRender.ts 가 이걸 읽는다).
   */
  const specData: Record<string, string> = {};
  if (facts.categoryPath.length && fits) specData["분류"] = facts.categoryPath.join(" > ");
  // 🔴 국가일 때만 싣는다. 대륙('아시아')이면 비워 두어 이미지 판독값(아래 fill)이 들어오게 한다.
  if (isCountry(facts.country)) specData["원산지"] = facts.country;
  const maker = specValue("maker", facts.manufacturer);
  if (maker) specData["제조"] = maker;
  const model = specValue("modelNo", facts.model);
  if (model) specData["모델"] = model;
  /**
   * 🔴 이미지 판독값은 **API 가 못 준 칸만** 채운다(API 원문이 우선 — 판독은 읽기 오류가 있을 수 있다).
   *    라벨은 lib/draftRender.ts SPEC_MAP 과 짝이다 — 여기서 이름을 바꾸면 등록 사양(ProductSpec)에 안 실린다.
   */
  const vision = facts.visionSpec ?? null;
  const fromImage: string[] = [];
  const fill = (label: string, key: string, value: string | undefined, valid: (v?: string | null) => boolean = real) => {
    const v = specValue(key, value);
    if (!v || !valid(v) || specData[label]) return;
    specData[label] = v;
    fromImage.push(label);
  };
  if (vision) {
    fill("모델", "modelNo", vision.modelNo);
    fill("브랜드", "brand", vision.brand);
    fill("KC", "kcCert", vision.kcCert);
    fill("재질", "material", vision.material);
    fill("색상", "color", vision.color);
    fill("전원", "power", vision.power);
    fill("크기", "size", vision.size);
    fill("무게", "weight", vision.weight);
    // 판독값도 국가여야 한다 — 이미지에 '아시아'라고만 적혀 있으면 채우지 않고 사람에게 넘긴다
    fill("원산지", "madeIn", vision.madeIn, isCountry);
    fill("제조", "maker", vision.maker);
    if (fromImage.length) specData["출처"] = `이미지 판독: ${fromImage.join("·")}`;
  }
  const specLines = Object.entries(specData).map(([k, v]) => `${k} · ${v}`);
  if (specLines.length) {
    sections.push({
      kind: "spec",
      heading: "상품 정보",
      body: specLines.join("\n"),
      from: "supply",
      data: specData,
    });
  }

  if (facts.optionCount > 1) {
    sections.push({
      kind: "option",
      heading: "선택 옵션",
      body: `${facts.optionCount}가지 옵션 중에서 고르실 수 있습니다.`,
      from: "supply",
    });
  }

  const shipLines: string[] = [];
  if (facts.shipFee != null) {
    shipLines.push(
      facts.shipFee === 0
        ? "배송비 무료"
        : `배송비 ${won(facts.shipFee)}원${facts.shipBearer === "C" ? " (착불)" : ""}`,
    );
  }
  if (facts.returnShippingFee != null && facts.returnShippingFee > 0) {
    shipLines.push(`반품 배송비 ${won(facts.returnShippingFee)}원`);
  }
  if (shipLines.length) {
    sections.push({ kind: "shipping", heading: "배송·반품", body: shipLines.join("\n"), from: "supply" });
  }

  /**
   * 🔴 **사진이 없으면 상세페이지가 아니다.** 쿠팡은 대표이미지가 없으면 등록 자체가 안 되고,
   *    상세 사진이 없는 페이지는 글만 있어서 팔리지 않는다.
   *    출처는 공급사 원본이라 사용권이 확인된 것만 들어온다(imageReusable).
   */
  if (facts.mainImage) {
    sections.push({ kind: "image", heading: "대표이미지", body: facts.mainImage, from: "supply" });
  }
  if (facts.detailImages.length) {
    sections.push({
      kind: "image",
      heading: "상품 사진",
      body: facts.detailImages.join("\n"),
      from: "supply",
    });
  }

  // 🔴 해외 매입이면 리드타임과 통관을 반드시 적는다 — 안 적으면 배송 지연 클레임이 된다.
  const overseas = !["도매매", "도매꾹"].includes(draft.supplySource);
  if (overseas) {
    sections.push({
      kind: "caution",
      heading: "배송 안내",
      body: "해외에서 들여오는 상품이라 국내 배송보다 오래 걸립니다. 통관 절차가 포함됩니다.",
      from: "supply",
    });
  }

  return sections;
}

/**
 * 카피 조각 — LLM 이 쓴다. 사실 조각과 **명확히 구분**해 저장한다(from: "generated").
 *
 * 실패하면 빈 배열을 낸다. 문장이 없다고 초안이 죽지는 않는다 —
 * 사실 조각만으로도 사람이 검토하고 손으로 쓸 수 있다.
 */
export async function copySections(
  draft: ProductDraft,
  facts: CopyFacts,
  deps: CopyDeps,
): Promise<{ sections: DraftSection[]; reason: string | null }> {
  const user = [
    `상품명: ${draft.title}`,
    facts.categoryPath.length && categoryFits(facts.categoryPath, draft.title, draft.keyword, facts.marketTitles)
      ? `분류: ${facts.categoryPath.join(" > ")}`
      : null,
    // 🔴 자리표시자를 프롬프트에도 넣지 않는다. 사실 조각에서만 거르면
    //    LLM 이 "수입산 스테인레스 칼꽂이" 처럼 카피에 그대로 써 버린다(실측 2026-09-03).
    real(facts.country) ? `원산지: ${facts.country}` : null,
    facts.optionCount > 1 ? `옵션 ${facts.optionCount}가지` : null,
    `판매가: ${won(draft.price.mid)}원`,
    facts.marketTitles.length
      ? `같은 자리에서 팔리는 상품들의 제목:\n${facts.marketTitles.slice(0, 8).map((t) => `- ${t}`).join("\n")}`
      : null,
    "",
    "아래 두 가지만 써 주십시오. 위에 없는 사실은 쓰지 마십시오.",
    "HERO: 상품을 한 줄로 설명하는 문장 하나. 40자 이내. 과장·최상급 금지.",
    "SEO: 이 상품을 찾을 때 쓸 검색어 6개를 쉼표로. 위 제목들에서 실제로 쓰이는 말만.",
  ]
    .filter(Boolean)
    .join("\n");

  let raw: string;
  try {
    raw = await deps.write(SYSTEM, user);
  } catch (error) {
    return { sections: [], reason: `카피 생성 실패 — ${error instanceof Error ? error.message : String(error)}` };
  }

  const hero = /HERO\s*:\s*(.+)/i.exec(raw)?.[1]?.trim();
  const seo = /SEO\s*:\s*(.+)/i.exec(raw)?.[1]?.trim();
  const sections: DraftSection[] = [];
  // 🔴 형식이 안 맞으면 통째로 버린다. 반쪽짜리 응답을 상세페이지에 넣지 않는다.
  if (hero && hero.length <= 80) {
    sections.push({ kind: "hero", heading: draft.title, body: hero, from: "generated" });
  }
  if (seo) {
    const terms = seo
      .split(/[,·]/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && t.length <= 20);
    if (terms.length >= 3) {
      sections.push({ kind: "seo", heading: "검색어", body: terms.slice(0, 8).join(", "), from: "generated" });
    }
  }
  return {
    sections,
    reason: sections.length === 0 ? `카피 형식이 맞지 않아 버렸습니다 — ${raw.slice(0, 80)}` : null,
  };
}

/** 사실 조각이 앞, 카피가 뒤. 사실이 없으면 카피만으로 상세페이지를 만들지 않는다. */
export async function buildSections(
  draft: ProductDraft,
  facts: CopyFacts,
  deps: CopyDeps,
): Promise<{ sections: DraftSection[]; reason: string | null }> {
  const fact = factSections(draft, facts);
  if (fact.length === 0) {
    return { sections: [], reason: "도매 원문에서 가져올 사실이 없습니다 — 카피만으로는 상세페이지를 만들지 않습니다" };
  }
  const copy = await copySections(draft, facts, deps);
  // 🔴 뺐다고 조용히 넘기지 않는다. 분류가 어긋난 것은 등록 카테고리 문제라 사람이 알아야 한다.
  const mismatch =
    facts.categoryPath.length && !categoryFits(facts.categoryPath, draft.title, draft.keyword, facts.marketTitles)
      ? `도매 원문 분류가 상품과 맞지 않아 뺐습니다 — "${facts.categoryPath.join(" > ")}"`
      : null;
  return {
    sections: [...copy.sections, ...fact],
    reason: [copy.reason, mismatch].filter(Boolean).join(" · ") || null,
  };
}
