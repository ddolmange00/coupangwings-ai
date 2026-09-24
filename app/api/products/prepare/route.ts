import { NextRequest } from "next/server";
import { supplyDetail, detailImages, isUsableModel } from "@/lib/domeggook";
import { extractSpec } from "@/lib/vision";
import { buildDetailHtml, pickDetailImages, type ProductSpec } from "@/lib/detailPage";
import { coupangGet } from "@/lib/coupang";
import { predictCategory } from "@/lib/coupangOps";
import { calcMargin, grade } from "@/lib/margin";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * 카테고리 메타 응답 body.
 *
 * 🔴 언랩 주의: `coupangGet` 은 응답 body **전체**를 `data` 에 담는다(lib/coupang.ts:59).
 *    그래서 실제 값이 `res.data.data.*` 에 있는 응답과 `res.data.*` 에 바로 있는 응답이
 *    섞인다. 어느 쪽인지 런타임으로 확정되지 않았으므로 **양쪽을 모두 받아준다.**
 */
interface MetaBody {
  attributes?: {
    attributeTypeName?: string;
    required?: string;
    exposureStandard?: string;
    dataType?: string;
    basicUnit?: string;
    /** 쓸 수 있는 단위(NUMBER) · 선택지(SELECT) · 구매자가 고르는 옵션인가(EXPOSED) — 등록 값 검사에 쓴다 */
    usableUnits?: string[];
    inputType?: string;
    inputValues?: string[];
    exposed?: string;
  }[];
  noticeCategories?: {
    noticeCategoryName: string;
    noticeCategoryDetailNames?: { noticeCategoryDetailName: string }[];
  }[];
  /**
   * 인증 유형 목록. 항목의 정확한 키 구성은 실응답으로 미확인이라
   * **원본 객체를 그대로** 화면에 넘긴다(없는 키를 지어내지 않는다).
   */
  certifications?: unknown[];
}
type MetaEnvelope = MetaBody & { data?: MetaBody };

/** 필수 구매옵션 — 라벨과 함께 쿠팡이 준 입력 힌트를 같이 넘긴다(없으면 넘기지 않는다) */
interface MandatoryAttribute {
  attributeTypeName: string;
  exposureStandard?: string;
  dataType?: string;
  basicUnit?: string;
  usableUnits?: string[];
  inputType?: string;
  inputValues?: string[];
  exposed?: string;
}

/**
 * 도매꾹 상품번호 하나로 쿠팡 등록에 필요한 재료를 전부 모은다.
 * 등록은 하지 않는다 — 미리보기 전용. 실제 등록은 /api/products/create.
 */
export async function GET(req: NextRequest) {
  const no = req.nextUrl.searchParams.get("no")?.trim();
  const requestedCategory = req.nextUrl.searchParams.get("category")?.trim() ?? "";
  // dome(사입)과 supply(위탁)는 조회 결과·가격 필드가 다르다 — 소싱 화면이 알려준 대로 조회한다
  const market = req.nextUrl.searchParams.get("market") === "dome" ? ("dome" as const) : ("supply" as const);
  const draftId = req.nextUrl.searchParams.get("draftId")?.trim() ?? "";
  if (!no) return Response.json({ error: "도매꾹 상품번호(no)가 필요합니다" }, { status: 400 });

  /**
   * 🔴 초안이 있으면 **초안이 재료다.** 검수한 사양·사진·문장을 그대로 화면에 올리고 등록(create)도
   *    같은 초안을 읽는다 — 화면이 비전을 다시 돌리면 검수한 것과 다른 상세페이지를 보게 된다.
   *    (실측 2026-09-05: create 라우트는 draftId 를 받는데 화면이 보낸 적이 없어 초안 경로가 끊겨 있었다.)
   */
  let draftInfo: {
    id: string;
    status: string;
    keyword: string;
    priceMid: number;
    priceLow: number;
    priceHigh: number;
    priceBasis: string;
    marginRate: number | null;
    reviewNotes: string | null;
    /** 초안을 만든 날의 매입가(셀러 부담 배송비 포함) — 오늘 값과 비교해 보여 준다 */
    supplyCost: number;
    createdAt: string;
    spec: ProductSpec;
    summary: string | null;
    images: string[];
    /** 상세페이지에 실린 셀링포인트 — 화면 미리보기가 이 값으로 전송본과 같은 HTML 을 만든다 */
    highlights: string[];
    html: string;
    missing: string[];
  } | null = null;
  if (draftId) {
    const { DatabaseSync } = await import("node:sqlite");
    const { dataPath } = await import("@/lib/paths");
    const { readDraft } = await import("@/lib/productDraft");
    const { renderDraft } = await import("@/lib/draftRender");
    const database = new DatabaseSync(dataPath("sourcing.db"));
    try {
      const draft = readDraft(database, draftId);
      if (!draft) return Response.json({ error: `초안을 찾을 수 없습니다 — ${draftId}` }, { status: 404 });
      if (draft.supplyNo !== no) {
        return Response.json({ error: `초안(${draft.supplyNo})과 상품번호(${no})가 다릅니다` }, { status: 400 });
      }
      const rendered = renderDraft(draft);
      draftInfo = {
        id: draft.id,
        status: draft.status,
        keyword: draft.keyword,
        priceMid: draft.price.mid,
        priceLow: draft.price.low,
        priceHigh: draft.price.high,
        priceBasis: draft.priceBasis,
        marginRate: draft.marginRate,
        reviewNotes: draft.reviewNotes,
        supplyCost: draft.supplyCost,
        createdAt: draft.createdAt,
        spec: rendered.spec,
        summary: rendered.summary,
        images: rendered.detailImages,
        highlights: rendered.highlights,
        html: rendered.html,
        missing: rendered.missing,
      };
    } finally {
      database.close();
    }
  }

  // 1. 도매꾹 상세
  const detail = await supplyDetail(no, market);
  if (!detail.ok) {
    return Response.json({ error: `도매꾹 조회 실패: ${detail.reason}` }, { status: 502 });
  }
  // 2. 상세 이미지
  const imgs = await detailImages(no, market);
  const images = imgs.ok ? imgs.data : [];

  // 3. 비전 추출 — 도매꾹이 안 주는 모델명·브랜드·KC 를 이미지에서 읽는다.
  //    초안이 있으면 초안이 이미 읽어 둔 사양을 쓰고 비전은 돌리지 않는다(같은 값을 두 번 읽지 않는다).
  const vision = draftInfo
    ? ({ ok: true, data: { spec: draftInfo.spec, summary: draftInfo.summary ?? undefined, highlights: draftInfo.highlights, missing: [], engine: "draft", model: draftInfo.id } } as const)
    : await extractSpec(images);
  const spec = vision.ok ? vision.data.spec : {};
  const title = detail.data.title;

  // 4. 카테고리 확정 — 사용자가 지정하지 않았으면 상품명으로 쿠팡에 추천을 받는다.
  //    카테고리가 정해져야 고시그룹·필수속성·인증유형까지 자동으로 따라온다(최대 병목).
  let categoryCode = requestedCategory;
  let predictedCategory: { id: string; name: string } | null = null;
  let categoryPredictionError: string | null = null;
  if (!categoryCode) {
    const p = await predictCategory(title, spec.brand);
    if (p.ok) {
      predictedCategory = { id: p.data.id, name: p.data.name };
      categoryCode = p.data.id;
    } else {
      categoryPredictionError = p.reason;
    }
  }

  // 5. 카테고리 메타 (카테고리가 확정됐을 때만)
  let meta: {
    mandatoryAttributes: MandatoryAttribute[];
    noticeGroups: string[];
    noticeDetails: string[];
    certifications: unknown[];
  } | null = null;
  let metaError: string | null = null;
  if (categoryCode) {
    const m = await coupangGet<MetaEnvelope>(
      "/v2/providers/seller_api/apis/api/v1/marketplace/meta/" +
        `category-related-metas/display-category-codes/${categoryCode}`,
    );
    if (m.ok) {
      const body: MetaBody = m.data?.data ?? m.data ?? {};
      const groups = body.noticeCategories ?? [];
      meta = {
        mandatoryAttributes: (body.attributes ?? [])
          .filter((a) => a.required === "MANDATORY" && a.attributeTypeName)
          .map((a) => ({
            attributeTypeName: String(a.attributeTypeName),
            ...(a.exposureStandard ? { exposureStandard: a.exposureStandard } : {}),
            ...(a.dataType ? { dataType: a.dataType } : {}),
            ...(a.basicUnit ? { basicUnit: a.basicUnit } : {}),
            ...(Array.isArray(a.usableUnits) ? { usableUnits: a.usableUnits.map(String) } : {}),
            ...(a.inputType ? { inputType: a.inputType } : {}),
            ...(Array.isArray(a.inputValues) ? { inputValues: a.inputValues.map((x) => String(typeof x === "object" && x ? ((x as { attributeValueName?: unknown }).attributeValueName ?? JSON.stringify(x)) : x)) } : {}),
            ...(a.exposed ? { exposed: a.exposed } : {}),
          })),
        noticeGroups: groups.map((g) => g.noticeCategoryName),
        noticeDetails: (groups[0]?.noticeCategoryDetailNames ?? []).map(
          (d) => d.noticeCategoryDetailName,
        ),
        certifications: Array.isArray(body.certifications) ? body.certifications : [],
      };
    } else {
      metaError = `카테고리 메타 조회 실패: ${m.reason}`;
    }
  }

  // 6. 상세페이지 HTML — 편집 없이 그대로 등록했을 때의 기준값.
  //    화면은 사용자가 고른 이미지·요약으로 같은 순수함수를 다시 돌려 미리보기를 만든다.
  // 초안이 있으면 초안이 고른 사진과 초안이 만든 HTML 이 기준값이다 — 등록(create)도 같은 것을 쓴다.
  const selectedImages = draftInfo ? draftInfo.images : pickDetailImages(images);
  const html = draftInfo
    ? draftInfo.html
    : buildDetailHtml({
        title,
        heroImage: detail.data.thumbOriginal,
        detailImages: selectedImages,
        spec,
        summary: vision.ok ? vision.data.summary : undefined,
        highlights: vision.ok ? vision.data.highlights : undefined,
      });

  // 7. 마진 — 매입가는 시장 구분에 따라 다르다(위탁=priceSupply, 사입=priceDome)
  const costPrice = market === "dome" ? detail.data.priceDome : detail.data.priceSupply;
  // 판매가는 초안(시세 근거)이 있으면 그 권장가, 없으면 도매꾹 최소재판매가(10% 상품만 있음)다.
  const sell = draftInfo ? draftInfo.priceMid : detail.data.resaleMinimum;
  const margin =
    sell
      ? (() => {
          const m = calcMargin({
            sellPrice: sell,
            costPrice,
            shippingFee: detail.data.shippingFee,
            shippingBearer: detail.data.shippingBearer,
            returnFee: detail.data.returnShippingFee,
            returnRate: 0,
          });
          return { ...m, grade: grade(m.marginRate) };
        })()
      : null;

  const blockers: string[] = [];
  if (!vision.ok) blockers.push(`비전 추출 실패: ${vision.reason}`);
  else if (vision.data.missing.length)
    blockers.push(`이미지에서 못 찾은 필수 항목: ${vision.data.missing.join(", ")}`);
  if (!detail.data.thumbOriginal) blockers.push("대표이미지(thumb.original) 없음");
  if (!detail.data.imageReusable)
    blockers.push("공급사가 상세이미지의 외부 마켓 사용을 허용하지 않았습니다 — 자체 촬영 이미지가 필요합니다");
  if (!sell) blockers.push("최소 재판매가 없음 — 판매가를 직접 정해야 합니다");
  if (draftInfo && draftInfo.status !== "approved") {
    blockers.push(`초안 상태가 '${draftInfo.status}' — 승인 대기 화면에서 승인해야 등록됩니다`);
  }
  for (const m of draftInfo?.missing ?? []) blockers.push(`초안 부족: ${m}`);
  if (!isUsableModel(detail.data.model) && !spec.modelNo)
    blockers.push("모델명 확보 실패 — 쿠팡 필수 항목입니다");
  if (detail.data.inventory <= 0)
    blockers.push(`도매꾹 재고 ${detail.data.inventory} — 품절 상품은 등록할 수 없습니다`);
  if (!categoryCode)
    blockers.push(
      `쿠팡 카테고리 미확정 — ${categoryPredictionError ?? "카테고리 코드를 직접 입력해 주십시오"}`,
    );
  if (metaError) blockers.push(metaError);

  return Response.json({
    no,
    market,
    title,
    /** 초안 경로일 때만. 화면은 이 값으로 "검수한 초안 기준" 배너와 권장가를 채운다. */
    draft: draftInfo
      ? {
          id: draftInfo.id,
          status: draftInfo.status,
          keyword: draftInfo.keyword,
          price: { low: draftInfo.priceLow, mid: draftInfo.priceMid, high: draftInfo.priceHigh },
          priceBasis: draftInfo.priceBasis,
          marginRate: draftInfo.marginRate,
          reviewNotes: draftInfo.reviewNotes,
          supplyCost: draftInfo.supplyCost,
          createdAt: draftInfo.createdAt,
        }
      : null,
    /** 이 응답의 메타가 어느 카테고리 기준인지 — 화면이 그대로 등록에 쓴다 */
    categoryCode: categoryCode || null,
    predictedCategory,
    categoryPredictionError,
    source: {
      priceSupply: detail.data.priceSupply,
      priceDome: detail.data.priceDome,
      resaleMinimum: sell,
      shippingFee: detail.data.shippingFee,
      shippingBearer: detail.data.shippingBearer,
      inventory: detail.data.inventory,
      apiModel: detail.data.model,
      imageReusable: detail.data.imageReusable,
      heroImage: detail.data.thumbOriginal,
      categoryPath: detail.data.categoryPath,
      imageCount: images.length,
      /** 오늘 조회한 계단가 — 매입가(costPrice)는 최소 수량 구간 값 */
      tiers: market === "dome" ? detail.data.priceDomeTiers : detail.data.priceSupplyTiers,
      optionCount: detail.data.optionCount,
      options: detail.data.options,
      optionsRaw: detail.data.optionsRaw,
      fetchedAt: new Date().toISOString(),
    },
    vision: vision.ok
      ? {
          spec: vision.data.spec,
          summary: vision.data.summary,
          highlights: vision.data.highlights,
          missing: vision.data.missing,
          engine: vision.data.engine,
          model: vision.data.model,
        }
      : { error: vision.reason },
    meta,
    margin,
    /** 상세페이지에 넣을 수 있는 이미지 전체 후보 */
    detailImageUrls: images,
    /** 기본 선택(앞 8장) — 화면 체크박스의 초기값 */
    selectedImages,
    detailHtml: html,
    blockers,
  });
}
