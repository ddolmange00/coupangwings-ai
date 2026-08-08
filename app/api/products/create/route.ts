import { supplyDetail, searchSupply, detailImages } from "@/lib/domeggook";
import { buildDetailHtml, pickDetailImages, type ProductSpec } from "@/lib/detailPage";
import { coupangGet, coupangWrite } from "@/lib/coupang";
import { addListing } from "@/lib/listings";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Body {
  no: string;
  categoryCode: number;
  sellPrice: number;
  spec: ProductSpec;
  summary?: string;
  highlights?: string[];
  /** 상품정보고시 그룹명 (카테고리 메타의 noticeCategories 중 하나) */
  noticeGroup: string;
  /** 🔴 true 면 승인요청까지 간다 = 실제 판매 노출. 기본 false(임시저장) */
  requestApproval?: boolean;
}

interface Place {
  outboundShippingPlaceCode?: number;
  returnCenterCode?: string;
  shippingPlaceName?: string;
  placeAddresses?: {
    companyContactNumber?: string;
    returnZipCode?: string;
    returnAddress?: string;
    returnAddressDetail?: string;
  }[];
}

export async function POST(req: Request) {
  const b = (await req.json()) as Body;
  const e = env();
  const vendorId = e.COUPANG_VENDOR_ID;
  const vendorUserId = e.COUPANG_VENDOR_USER_ID;
  if (!vendorId || !vendorUserId) {
    return Response.json(
      { error: "COUPANG_VENDOR_ID / COUPANG_VENDOR_USER_ID 가 .env 에 필요합니다" },
      { status: 400 },
    );
  }
  if (!b.spec?.modelNo) {
    return Response.json(
      { error: "모델명이 없습니다. 쿠팡 필수 항목이라 등록할 수 없습니다." },
      { status: 400 },
    );
  }

  // --- 재료 수집 -------------------------------------------------------------
  const [detail, list, imgs] = await Promise.all([
    supplyDetail(b.no, "supply"),
    searchSupply(b.no, "supply", 5),
    detailImages(b.no, "supply"),
  ]);
  if (!detail.ok) return Response.json({ error: detail.reason }, { status: 502 });
  const item = list.ok ? list.data.items.find((i) => i.no === b.no) : undefined;
  if (!item) return Response.json({ error: "도매꾹 상품 정보를 찾지 못했습니다" }, { status: 502 });

  // 출고지 / 반품지
  const [ob, rc] = await Promise.all([
    coupangGet<{ content: Place[] }>(
      "/v2/providers/marketplace_openapi/apis/api/v1/vendor/shipping-place/outbound",
      "pageNum=1&pageSize=10",
    ),
    coupangGet<{ content: Place[] }>(
      `/v2/providers/openapi/apis/api/v4/vendors/${vendorId}/returnShippingCenters`,
      "pageNum=1&pageSize=10",
    ),
  ]);
  const outbound = ob.ok ? ob.data.content?.[0] : undefined;
  const ret = rc.ok ? rc.data.content?.[0] : undefined;
  if (!outbound?.outboundShippingPlaceCode || !ret?.returnCenterCode) {
    return Response.json(
      { error: "출고지 또는 반품지가 없습니다. Wing에서 먼저 등록해 주십시오." },
      { status: 400 },
    );
  }
  const addr = ret.placeAddresses?.[0] ?? {};

  // 상품정보고시 — 🔴 메타 API 문자열을 그대로 써야 한다 (RESEARCH §2.0.4)
  const meta = await coupangGet<{
    noticeCategories?: {
      noticeCategoryName: string;
      noticeCategoryDetailNames?: { noticeCategoryDetailName: string }[];
    }[];
  }>(
    "/v2/providers/seller_api/apis/api/v1/marketplace/meta/" +
      `category-related-metas/display-category-codes/${b.categoryCode}`,
  );
  if (!meta.ok) return Response.json({ error: `카테고리 메타 조회 실패: ${meta.reason}` }, { status: 502 });
  const group = (meta.data.noticeCategories ?? []).find(
    (g) => g.noticeCategoryName === b.noticeGroup,
  );
  if (!group) {
    return Response.json(
      {
        error: `상품정보고시 그룹 '${b.noticeGroup}' 없음`,
        available: (meta.data.noticeCategories ?? []).map((g) => g.noticeCategoryName),
      },
      { status: 400 },
    );
  }

  // ── 🔴 등록 법무 검증 (SOURCING-REPORT §7 P2-6) ──────────────────────────
  //    화면에서 막아도 서버가 다시 막는다 — 여기가 최종 게이트다.
  const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;

  // ① 인증/허가에 "상세페이지 참조"류 금지 — 상품정보제공고시 Ⅳ.2 위반
  if (b.spec.kcCert && PLACEHOLDER.test(b.spec.kcCert)) {
    return Response.json(
      {
        error:
          "인증/허가 사항에 '상세페이지 참조'류를 넣을 수 없습니다 — 상품정보제공고시 Ⅳ.2 위반입니다. 공급사에서 실제 KC·전파 인증번호를 받아 입력하십시오.",
        field: "kcCert",
      },
      { status: 400 },
    );
  }

  // ② 원산지 필수 — 도매처 표기를 복붙해도 책임은 판매자에게 있다
  //    (대외무역법 — 5년 이하 징역 또는 1억원 이하 벌금 + 과징금 3억, RESEARCH·레포트 §4-7)
  const madeIn = (b.spec.madeIn ?? "").trim();
  if (!madeIn || PLACEHOLDER.test(madeIn)) {
    return Response.json(
      {
        error:
          "원산지를 반드시 입력해야 합니다 — 원산지 표기 책임은 도매처가 아니라 판매자에게 있습니다(대외무역법: 5년 이하 징역 또는 1억원 이하 벌금·과징금 3억).",
        field: "madeIn",
      },
      { status: 400 },
    );
  }

  const noticeValue: Record<string, string> = {
    "품명 및 모델명": `${item.title.slice(0, 40)} (모델명 ${b.spec.modelNo})`,
    "인증/허가 사항": b.spec.kcCert ?? "인증대상 아님",
    "KC 인증정보": b.spec.kcCert ?? "인증대상 아님",
    "제조국(원산지)": madeIn,
    제조국: madeIn,
    "제조자(수입자)": b.spec.maker ?? "상세페이지 참조",
    "소비자상담 관련 전화번호": addr.companyContactNumber ?? "",
    "A/S 책임자와 전화번호": addr.companyContactNumber ?? "",
    "정격전압, 소비전력": b.spec.power ?? "상세페이지 참조",
    "크기,용량,형태": b.spec.size ?? "상세페이지 참조",
    크기: b.spec.size ?? "상세페이지 참조",
    무게: b.spec.weight ?? "상세페이지 참조",
  };
  const notices = (group.noticeCategoryDetailNames ?? []).map((d) => ({
    noticeCategoryName: b.noticeGroup,
    noticeCategoryDetailName: d.noticeCategoryDetailName,
    content: noticeValue[d.noticeCategoryDetailName] ?? "상세페이지 참조",
  }));

  const html = buildDetailHtml({
    title: item.title,
    heroImage: detail.data.thumbOriginal,
    detailImages: pickDetailImages(imgs.ok ? imgs.data : []),
    spec: b.spec,
    summary: b.summary,
    highlights: b.highlights,
  });

  // --- 페이로드 --------------------------------------------------------------
  const payload = {
    displayCategoryCode: b.categoryCode,
    sellerProductName: item.title.slice(0, 100),
    vendorId,
    saleStartedAt: new Date().toISOString().slice(0, 19),
    saleEndedAt: "2099-12-31T23:59:59",
    displayProductName: item.title.slice(0, 100),
    brand: b.spec.brand ?? "노브랜드",
    deliveryMethod: "SEQUENCIAL",
    deliveryCompanyCode: "CJGLS",
    deliveryChargeType: "NOT_FREE",
    deliveryCharge: item.shippingFee,
    freeShipOverAmount: 0,
    deliveryChargeOnReturn: item.shippingFee,
    remoteAreaDeliverable: "N",
    unionDeliveryType: "NOT_UNION_DELIVERY",
    returnCenterCode: ret.returnCenterCode,
    returnChargeName: ret.shippingPlaceName ?? "반품지",
    companyContactNumber: addr.companyContactNumber ?? "",
    returnZipCode: addr.returnZipCode ?? "",
    returnAddress: addr.returnAddress ?? "",
    returnAddressDetail: addr.returnAddressDetail ?? "",
    returnCharge: item.shippingFee,
    outboundShippingPlaceCode: outbound.outboundShippingPlaceCode,
    vendorUserId,
    requested: Boolean(b.requestApproval),
    items: [
      {
        itemName: b.spec.color ?? "1개",
        originalPrice: b.sellPrice,
        salePrice: b.sellPrice,
        maximumBuyCount: Math.max(1, Math.min(detail.data.inventory, 999)),
        maximumBuyForPerson: 0,
        maximumBuyForPersonPeriod: 1,
        outboundShippingTimeDay: 2,
        unitCount: 1,
        adultOnly: "EVERYONE",
        taxType: "TAX",
        parallelImported: "NOT_PARALLEL_IMPORTED",
        overseasPurchased: "NOT_OVERSEAS_PURCHASED",
        pccNeeded: false,
        externalVendorSku: `DOMEGGOOK-${b.no}`,
        emptyBarcode: true,
        emptyBarcodeReason: "바코드 없음",
        modelNo: b.spec.modelNo,
        certifications: [{ certificationType: "NOT_REQUIRED", certificationCode: "" }],
        // 🔴 반드시 thumb.original — 리스트 썸네일(150px)은 최소요건 미달로 반려된다
        images: [
          { imageOrder: 0, imageType: "REPRESENTATION", vendorPath: detail.data.thumbOriginal },
        ],
        contents: [
          { contentsType: "HTML", contentDetails: [{ content: html, detailType: "TEXT" }] },
        ],
        attributes: [
          { attributeTypeName: "모델명/품번", attributeValueName: b.spec.modelNo },
        ],
        notices,
      },
    ],
  };

  const res = await coupangWrite<{ data: number }>(
    "POST",
    "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products",
    payload,
  );
  if (!res.ok) {
    return Response.json({ error: res.reason, status: res.status, payload }, { status: 502 });
  }
  // 🔴 품절 감시 워처가 읽을 장부에 기록한다 — 내 상품 ↔ 도매꾹 원상품 연결.
  //    이게 없으면 원상품이 품절돼도 앱이 알 수 없다(위탁 1번 사망원인, 레포트 §4-1).
  let listingSaved: string | null = null;
  try {
    addListing({
      coupang_product_id: String(res.data.data),
      dome_no: String(b.no),
      market: "supply",
      name: item.title,
    });
  } catch (e) {
    // 등록은 성공했는데 장부만 실패한 경우 — 조용히 넘기지 않는다
    listingSaved = `감시 장부 기록 실패 — ${e instanceof Error ? e.message : String(e)}`;
  }

  return Response.json({
    ok: true,
    sellerProductId: res.data.data,
    listingWarning: listingSaved,
    requested: Boolean(b.requestApproval),
    note: b.requestApproval
      ? "승인요청까지 전송됐습니다. 승인되면 실제 판매에 노출됩니다."
      : "임시저장됐습니다. 승인요청은 가지 않았습니다.",
  });
}
