import { NextRequest } from "next/server";
import { supplyDetail, detailImages } from "@/lib/domeggook";
import { extractSpec } from "@/lib/vision";
import { buildDetailHtml, pickDetailImages, type ProductSpec } from "@/lib/detailPage";
import { coupangGet } from "@/lib/coupang";
import { predictCategory } from "@/lib/coupangOps";
import { calcMargin, grade, purchaseCost } from "@/lib/margin";
import { readSettings } from "@/lib/settings";
import { shippingCostForSale } from "@/lib/supplyCompare";
import { BUNDLE_CHOICES } from "@/ui/src/lib/api/contract/listingRules";
import type { SideDetail } from "@/app/api/v2/_lib/marketEvidence";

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
    usableUnits?: string[];
    inputType?: string;
    inputValues?: string[];
  }[];
  noticeCategories?: {
    noticeCategoryName: string;
    noticeCategoryDetailNames?: { noticeCategoryDetailName: string; required?: string }[];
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
  /** 쓸 수 있는 단위(숫자 옵션) · 고르는 값 목록 — 등록 값 규격(lib/coupangAttributes.ts)이 쓴다 */
  usableUnits?: string[];
  inputValues?: string[];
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
    noticeCategories: { name: string; fields: { name: string; required: boolean }[] }[];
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
            ...(a.usableUnits?.length ? { usableUnits: a.usableUnits } : {}),
            ...(a.inputValues?.length ? { inputValues: a.inputValues } : {}),
          })),
        noticeGroups: groups.map((g) => g.noticeCategoryName),
        noticeCategories: groups.map((g) => ({ name: g.noticeCategoryName, fields: (g.noticeCategoryDetailNames ?? []).map((d) => ({ name: d.noticeCategoryDetailName, required: d.required !== "OPTIONAL" })) })),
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

  // 7. 마진 — 원가는 단일 기준(lib/margin.ts purchaseCost: 해당 시장·최소 주문 수량의 상세 공급가).
  //    SKU 목록·SKU 상세·초안과 같은 함수라 "올리려고 누르면 원가가 다르다"가 생기지 않는다(대표님 2026-09-24).
  const bought = purchaseCost(detail.data, market);
  const outboundShippingFee = readSettings().outboundShippingFee;
  const shippingCost = shippingCostForSale(detail.data, market, outboundShippingFee);
  const costPrice = bought.ok ? bought.cost : 0;
  // 판매가는 초안(시세 근거)이 있으면 그 권장가, 없으면 도매꾹 최소재판매가(10% 상품만 있음)다.
  const resaleMinimum = detail.data.resaleMinimum > 0 ? detail.data.resaleMinimum : null;
  const sell = draftInfo ? draftInfo.priceMid : detail.data.resaleMinimum;
  const margin =
    sell && bought.ok && shippingCost.ok
      ? (() => {
          const m = calcMargin({
            sellPrice: sell,
            costPrice,
            shippingFee: shippingCost.fee,
            shippingBearer: shippingCost.bearer,
            returnFee: detail.data.returnShippingFee,
            returnRate: 0,
          });
          return { ...m, grade: grade(m.marginRate) };
        })()
      : null;

  const blockers: string[] = [];
  if (!shippingCost.ok) blockers.push(shippingCost.reason);
  if (!vision.ok) blockers.push(`비전 추출 실패: ${vision.reason}`);
  else if (vision.data.missing.length)
    blockers.push(`이미지에서 못 찾은 필수 항목: ${vision.data.missing.join(", ")}`);
  if (!detail.data.thumbOriginal) blockers.push("대표이미지(thumb.original) 없음");
  if (!detail.data.imageReusable)
    blockers.push("공급사가 상세이미지의 외부 마켓 사용을 허용하지 않았습니다 — 자체 촬영 이미지가 필요합니다");
  if (!sell) blockers.push("최소 재판매가 없음 — 판매가를 직접 정해야 합니다");
  // 🔴 초안 권장가가 공급사 최소 재판매가 아래면 그대로 보내면 등록(create)이 400 으로 거절한다 — 판매가는 이 화면에서 바꿀 수 있어
  //    재료 모으기(여기)는 거절하지 않고 차단 사유로 알린다. 최종 거절은 create 가 보낸 판매가로 한다.
  if (sell && resaleMinimum != null && sell < resaleMinimum) {
    blockers.push(`초안 권장 판매가 ${sell.toLocaleString("ko-KR")}원 < 공급사 최소 재판매가 ${resaleMinimum.toLocaleString("ko-KR")}원 — 판매가를 ${resaleMinimum.toLocaleString("ko-KR")}원 이상으로 정해야 등록됩니다`);
  }
  if (draftInfo && draftInfo.status !== "approved") {
    blockers.push(`초안 상태가 '${draftInfo.status}' — 승인 대기 화면에서 승인해야 등록됩니다`);
  }
  for (const m of draftInfo?.missing ?? []) blockers.push(`초안 부족: ${m}`);
  // 모델명은 여기서 막지 않는다 — 등록 화면이 입력 칸으로 받고 화면 게이트(ui/src/lib/review/register.ts)·create 가 입력값으로 본다.
  //    불러올 때 한 번 판정한 문구를 여기 두면 입력해도 사라지지 않아 다른 거절 사유를 가렸다(2026-09-25). 확보 여부는 source.apiModel·spec.modelNo 로 보인다.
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
        }
      : null,
    /** 이 응답의 메타가 어느 카테고리 기준인지 — 화면이 그대로 등록에 쓴다 */
    categoryCode: categoryCode || null,
    predictedCategory,
    categoryPredictionError,
    source: {
      /** 원가(purchaseCost). 원가 미확인이면 0 + costNote */
      costPrice,
      costNote: bought.ok ? bought.basis : bought.reason,
      priceSupply: detail.data.priceSupply,
      priceDome: detail.data.priceDome,
      /** 공급사 최소 재판매가(도매꾹 상세 그대로, 0 = 미설정). 🔴 판매가(sell)가 아니다 — 예전엔 초안 권장가를 이 이름으로 실어 "최소판매"가 틀리게 보였다 */
      resaleMinimum: detail.data.resaleMinimum,
      shippingFee: shippingCost.ok ? shippingCost.fee : 0,
      shippingBearer: shippingCost.ok ? shippingCost.bearer : "P",
      shippingError: shippingCost.ok ? null : shippingCost.reason,
      shippingNote: shippingCost.ok ? shippingCost.note : shippingCost.reason,
      shippingBasis: { market, supplierFee: detail.data.shippingFee, supplierBearer: detail.data.shippingBearer, rule: detail.data.shippingRule, domeMoq: detail.data.domeMoq, outboundShippingFee },
      shippingByUnits: BUNDLE_CHOICES.map((units) => {
        const result = shippingCostForSale(detail.data, market, outboundShippingFee, units);
        return { units, fee: result.ok ? result.fee : null, reason: result.ok ? null : result.reason };
      }),
      inventory: detail.data.inventory,
      /** 사입(도매꾹) 최소 주문 수량 — 화면이 위탁 원가 옆에 사입 조건으로 보인다 */
      domeMoq: detail.data.domeMoq,
      apiModel: detail.data.model,
      imageReusable: detail.data.imageReusable,
      heroImage: detail.data.thumbOriginal,
      categoryPath: detail.data.categoryPath,
      imageCount: images.length,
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
    /**
     * 매입처 옵션(lib/domeggook.ts parseSupplyOptions) — 조합 1개 이하면 null. 옵션 등록(create body.options)의 재료.
     * 못 읽었으면 optionsError 에 사유 — 등록 차단 사유(blockers)는 아니다(옵션 없이 한 아이템으로는 올릴 수 있다), create 가 옵션 등록만 막는다.
     */
    options: detail.data.options,
    optionsError: detail.data.optionsError,
    /**
     * 조회한 시장(market) 칸의 매입 상세 — v2 등록 준비의 시장 근거 패널(위탁·사입 두 칸 · 묶음 원가표)이 쓴다
     * (app/api/v2/_lib/marketEvidence.ts SideDetail). 다른 시장 칸은 v2 라우트가 한 번 더 조회한다 — 배송 규칙이 시장마다 다르다.
     */
    supplySide: {
      priceSupply: detail.data.priceSupply,
      priceDome: detail.data.priceDome,
      priceSupplyTiers: detail.data.priceSupplyTiers,
      priceDomeTiers: detail.data.priceDomeTiers,
      domeMoq: detail.data.domeMoq,
      supplyUnit: detail.data.supplyUnit,
      domeUnit: detail.data.domeUnit,
      inventory: detail.data.inventory,
      shippingRule: detail.data.shippingRule,
      shippingFee: detail.data.shippingFee,
      shippingBearer: detail.data.shippingBearer,
    } satisfies SideDetail,
    /** 출고 속도·공급사·휴가·추가 배송비 원문(lib/domeggook.ts) — v2 등록 준비가 출고 소요일(lib/shippingLead.ts)과 위탁 고지 수탁자를 낸다 */
    supplierShip: {
      shipSpeed: detail.data.shipSpeed,
      vacation: detail.data.vacation,
      extraFee: detail.data.extraFee,
      supplierCompany: detail.data.supplierCompany,
    },
  });
}
