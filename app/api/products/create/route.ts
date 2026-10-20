import { supplyDetail, detailImages } from "@/lib/domeggook";
import { buildDetailHtml, pickDetailImages, type DetailPageInput, type ProductSpec } from "@/lib/detailPage";
import { coupangGet, coupangWrite } from "@/lib/coupang";
import { addListing, activeListings } from "@/lib/listings";
import { appendApprovalLog } from "@/lib/approvalsLog";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";
import { cookies } from "next/headers";
import { writeCost } from "@/lib/costs";
import { attributeEntry, buildOptionItems, commonAttributeValues, unitsPerSale, type AttributeMeta } from "@/lib/coupangAttributes";
import { env } from "@/lib/env";
import { readSettings } from "@/lib/settings";
import { isBlocked, judge as legalJudge } from "@/lib/legalGate";
import { domesticSnapshot, overseasSnapshot, type SupplySnapshot } from "@/lib/supplySnapshot";
import { draftModeOf, type ProductDraft } from "@/lib/productDraft";
import { overseasLegalPath } from "@/lib/overseasLegal";
import { overseasLegalBook } from "@/lib/overseasLegalBook";
import { overseasLegalName } from "@/lib/overseasDraft";
import { SOURCING_MODE_LABEL, coupangModeFields, overseasVendorSku, proxyBuyLimit, type SourcingMode } from "@/ui/src/lib/api/contract/overseas";
import { CERT_EXEMPT_MIN, suggestTitle, titleProblems } from "@/ui/src/lib/api/contract/listingRules";
import { checkDetailImages, inspectHero } from "@/lib/heroImage";
import { readScan, scanGate } from "@/lib/imageClaims";
import { judgeDraftTrademark, trademarkTitles } from "@/lib/trademarkStore";
import { TRADEMARK_ACK_MIN, hitSummary, trademarkAckMissing, trademarkBlocks, trademarkGates, type TrademarkVerdict } from "@/ui/src/lib/api/contract/trademark";
import { certificationOptions, certificationProblem, noticeProblems, noticeSuggestion, type NoticeInput } from "@/ui/src/lib/api/contract/productNotices";
import { sellerModelCode } from "@/ui/src/lib/api/contract/registration";
import { parseSaleComposition } from "@/ui/src/lib/api/contract/saleComposition";
import { isRealMaker, isRealModel, isRealSpecValue } from "@/ui/src/lib/api/contract/specValues";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Body {
  no: string;
  /** 도매꾹 시장 구분 — dome(사입)/supply(위탁). 조회 결과·가격 필드가 다르다 */
  market?: string;
  categoryCode: number;
  sellPrice: number;
  spec: ProductSpec;
  summary?: string;
  highlights?: string[];
  /**
   * 🔴 미리보기 = 실전송 보장. 화면이 미리보기를 만들 때 쓴 이미지 목록을 그대로 받는다.
   *    서버가 다시 조회하면 사용자가 본 것과 다른 상세페이지가 올라간다.
   */
  images?: string[];
  /** 카테고리 필수 구매옵션 입력값 (attributeTypeName ↔ 사용자 입력) */
  attributes?: { attributeTypeName: string; attributeValueName: string }[];
  /** 인증 유형 — 카테고리 메타 certifications 에서 고른 값. 없으면 인증대상 아님 */
  certificationType?: string;
  /** 상품정보고시 그룹명 (카테고리 메타의 noticeCategories 중 하나) */
  noticeGroup: string;
  notices?: NoticeInput[];
  /** 🔴 true 면 승인요청까지 간다 = 실제 판매 노출. 기본 false(임시저장) */
  requestApproval?: boolean;
  /**
   * 옵션 등록 — 없으면 아이템 1개(옛 방식). 있으면 고른 옵션마다 쿠팡 아이템 1개(lib/coupangAttributes.ts buildOptionItems).
   * 🔴 키·재고·판매 가능·숨김은 여기서 다시 읽은 도매꾹 상세로 본다 — 화면 값은 고른 키와 가격만 믿는다.
   *    setAttributes = 옵션 단계(sets) 순서대로 쿠팡 구매옵션 이름. 그 이름은 공통 attributes 에서 빼고 아이템마다 옵션 값으로 싣는다.
   */
  options?: { items: { key: string; label: string; sellPrice: number; units?: number }[]; setAttributes: string[] };
  /**
   * 묶음 판매(옵션 없는 상품) — 개수별 판매가. 옵션 상품의 묶음은 options.items[].units 로 온다.
   * 하나라도 오면 묶음 모드: 구매옵션 수량이 아이템마다 다르다(공통 수량 값은 쓰지 않는다 — lib/coupangAttributes.ts buildOptionItems).
   */
  bundles?: { units: number; sellPrice: number }[];
  /**
   * 검수를 거친 **초안 id**. 주면 상세페이지·사양·사진을 그 초안에서 가져온다.
   *
   * 🔴 이게 없으면 파이프라인이 끊긴다. 지금까지 이 라우트는 초안을 안 거치고 스스로
   *    상세를 만들었다 — 사람과 AI 가 검수한 내용과 실제로 올라가는 내용이 **다른 것**이었다.
   *    검수의 의미는 "검수한 것이 나간다"에 있다.
   */
  draftId?: string;
  /** 새 검수 화면이 확인한 상세 HTML의 SHA-256. 달라지면 재확인을 요구한다. */
  previewDigest?: string;
  /** 쿠팡 상품명 — 사람이 확인·수정한 것. 없으면 도매 원문을 쿠팡 규칙으로 다듬은 제안(listingRules suggestTitle). 어느 쪽이든 titleProblems 로 다시 본다 */
  title?: string;
  /** 사람이 확인했다고 표시한 법무 확인 항목 id(GATE·CERT·AGE) — 빠진 것이 있으면 거절 */
  legalAck?: string[];
  /** 인증(CERT) 대상으로 걸렸는데 인증번호 없이 올릴 때 인증대상이 아닌 이유 */
  certExemptReason?: string;
  /** 이미지 문구 검사에서 찾은 것(또는 수동 등록이라 검사를 못 한 것)을 사람이 확인했다 */
  claimAck?: boolean;
  /** 쿠팡 상품군 이름(generalProductName) — 옵션 말 없는 이름. 없으면 보내지 않는다 */
  generalProductName?: string;
  /** 쿠팡 추가 이미지(DETAIL, 최대 9장) — 초안 사진 안에서만. 쿠팡 규격(정사각·500~5000px·3MB·JPG/PNG)에 안 맞는 것은 빼고 note */
  extraImages?: string[];
  /** 미리보기가 쓴 배송·반품·AS 숫자 — 지금 값과 다르면 상세페이지가 달라져 해시 대조에서 멈춘다(사유를 정확히 알린다) */
  policy?: import("@/ui/src/lib/api/contract/detailContent").DetailPolicy;
  /**
   * 해외 초안(CP-28) — 사진 사용권을 사람이 확인했다. 해외 판매처는 도매꾹처럼 외부 마켓 사용 허가(license.usable)를 주지 않아
   * 판정 근거가 없다 — 직접 촬영했거나 판매처 허락을 받았다는 사람 확인이 있어야 등록한다.
   */
  imageRightsAck?: boolean;
  /** 상표 확인(등록 준비 trademark 의 GATE 항목) — 항목 id 와 사람이 적은 이유. 이유가 짧거나 빠지면 거절 */
  trademarkAck?: { id: string; reason: string }[];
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

interface PlaceBody {
  content?: Place[];
}

interface MetaBody {
  attributes?: (Partial<AttributeMeta> & { required?: string })[];
  noticeCategories?: {
    noticeCategoryName: string;
    noticeCategoryDetailNames?: { noticeCategoryDetailName: string; required?: string }[];
  }[];
  certifications?: unknown[];
}

/**
 * 🔴 쿠팡 응답 언랩.
 *
 * `coupangGet` 은 응답 body **전체**를 `data` 에 담는다(lib/coupang.ts:59). 그래서 값이
 * `res.data.data.*` 에 있는 응답과 `res.data.*` 에 바로 있는 응답이 섞인다. 어느 쪽이
 * 실응답인지 런타임으로 확정되지 않았으므로 **양쪽을 모두 받아준다.**
 */
function unwrapBody<T extends object>(raw: (T & { data?: T }) | undefined): T | undefined {
  if (!raw) return undefined;
  return (raw.data ?? raw) as T;
}

/** 원인 진단용 — 무엇을 받았는지 최상위 키를 그대로 보여준다(추측 메시지 금지) */
function topKeys(v: unknown): string[] {
  return v && typeof v === "object" ? Object.keys(v as object) : [];
}

const HTTP_URL = /^https?:\/\//i;

export async function POST(req: Request) {
  const b = (await req.json()) as Body;
  const e = env();

  /** 조용히 넘어가면 안 되는 사실들 — 응답 note 로 승격한다 */
  const notes: string[] = [];

  /**
   * 초안에서 온 것 — draftId 가 있으면 채워진다.
   * 🔴 초안이 있으면 **초안이 진실**이다. 라우트가 다시 만들면 검수한 것과 달라진다.
   *    예외는 하나 — 등록 화면에서 사람이 직접 채운 사양이다(renderDraft specOverride).
   *    그것도 사람 손을 거친 값이고, 무엇을 덮었는지는 note 로 드러낸다.
   */
  let fromDraft: {
    input: DetailPageInput;
    heroImage: string | null;
    detailImages: string[];
    spec: ProductSpec;
    summary: string | null;
    overriddenSpec: string[];
    /** 초안의 발견 키워드 — 법무 판정 입력(draftOne 과 같은 입력) */
    keyword: string;
    /** 쿠팡 상품명(renderDraft title — 사람이 고친 제목, 없으면 규칙 제안). 상세페이지 머리와 같은 값 */
    title: string;
    /** 초안 판매가 근거 · 초안 가격 — 근거 없는 초안(추천가 없음 · 옛 floor·pool)의 임시값이 그대로 오면 거절한다 */
    priceBasis: import("@/lib/productDraft").PriceBasis;
    evidence: import("@/lib/productDraft").DraftEvidence;
    priceMid: number;
    /** 쿠팡 검색어(seo 조각) — items[].searchTags */
    searchTags: string[];
    /** 초안 사진 전체(사용권 확인된 공급사 원본) — 추가 이미지는 이 안에서만 */
    imagePool: string[];
  } | null = null;
  const vendorId = e.COUPANG_VENDOR_ID;
  const vendorUserId = e.COUPANG_VENDOR_USER_ID;
  if (!vendorId || !vendorUserId) {
    return Response.json(
      { error: "COUPANG_VENDOR_ID / COUPANG_VENDOR_USER_ID 가 .env 에 필요합니다" },
      { status: 400 },
    );
  }
  /**
   * 🔴 **초안이 있으면 초안이 진실이다.** 검수를 통과한 내용이 그대로 나가야 한다.
   *    상태가 dropped 면 검수가 "팔지 말라"고 한 것이므로 등록을 거부한다 —
   *    그걸 올리면 검수를 한 이유가 없어진다.
   */
  // 초안 등록은 /api/v2/register 만 — 그 경로가 등록 잠금·미리보기 해시·등록 후 listed 기록을 함께 쥔다.
  //    옛 화면(/products/new)처럼 해시 없이 초안 id 만 보내면 같은 초안이 두 번 올라갈 수 있다. 공급처 조회 전에 거른다.
  if (b.draftId) {
    const { draftRegistrationPending } = await import("@/lib/productDraft");
    if (!b.previewDigest || !draftRegistrationPending(b.draftId)) {
      return Response.json(
        { error: "초안 등록은 검수·등록 화면에서 상세페이지 미리보기를 확인한 뒤에만 합니다", field: "preview" },
        { status: 409 },
      );
    }
    // 🔴 같은 초안이 이미 장부에 있으면 다시 올리지 않는다 — 등록 직후 초안 상태를 '등록됨'으로 못 바꾼 경우(DB 잠김 등)에
    //    승인 상태로 남은 초안을 다시 누르면 쿠팡 상품이 하나 더 생긴다(검수 2026-10-10 S2).
    const already = activeListings().find((l) => l.draftId === b.draftId);
    if (already) {
      return Response.json(
        { error: `이 초안은 이미 쿠팡에 등록됐습니다 — 상품ID ${already.coupang_product_id}(${already.registered_at})`, field: "draftStatus" },
        { status: 409 },
      );
    }
  }
  // --- 재료 수집 -------------------------------------------------------------
  // ⚠️ 자기 상품번호로 다시 검색(searchSupply)하지 않는다 — 제목·배송비는 상세가 이미 준다
  //    (lib/domeggook.ts:264-265). 불필요한 단일 실패점이었다.
  // 🔴 매입 방식(CP-28)은 초안의 열(sourcing_mode)로 정한다 — 도매꾹 조회보다 먼저. 해외 초안은 도매꾹 상품이 아니라 조회하면 502 가 난다.
  //    방식마다 공급원 스냅샷(lib/supplySnapshot.ts)만 다르고 아래 관문은 한 벌이다(라우트를 방식마다 복제하지 않는다).
  let draftRow: ProductDraft | null = null;
  if (b.draftId) {
    const { DatabaseSync } = await import("node:sqlite");
    const { dataPath } = await import("@/lib/paths");
    const { readDraft } = await import("@/lib/productDraft");
    const database = new DatabaseSync(dataPath("sourcing.db"), { readOnly: true });
    try {
      draftRow = readDraft(database, b.draftId);
    } finally {
      database.close();
    }
    if (!draftRow) return Response.json({ error: `초안을 찾을 수 없습니다 — ${b.draftId}` }, { status: 404 });
  }
  const mode: SourcingMode = draftRow ? draftModeOf(draftRow) : "domestic";
  const outboundShippingFee = readSettings().outboundShippingFee;
  // 초안 렌더(위탁 고지의 공급사 이름)가 상세를 쓰므로 초안 렌더보다 먼저 읽는다.
  const market = b.market === "dome" ? ("dome" as const) : ("supply" as const);
  let src: SupplySnapshot;
  if (mode === "domestic") {
    const detail = await supplyDetail(b.no, market);
    if (!detail.ok) return Response.json({ error: detail.reason }, { status: 502 });
    src = domesticSnapshot(detail.data, market, outboundShippingFee);
  } else {
    const snap = overseasSnapshot(draftRow!, outboundShippingFee);
    if (!snap.ok) return Response.json({ error: snap.reason, field: "overseas" }, { status: 409 });
    src = snap.snap;
    notes.push(`${SOURCING_MODE_LABEL[mode]} 등록 — 해외 매입 원문은 초안(${draftRow!.overseas!.collectedAt.slice(0, 10)})에 굳힌 값입니다(해외 판매처 재조회 없음)`);
  }
  const overseas = mode === "domestic" ? null : draftRow!.overseas!;
  const supplierName = src.supplier;
  if (mode === "domestic" && !supplierName) notes.push("공급사 사업자명을 받지 못해 위탁 고지에 '공급사'로만 적었습니다(개인 정회원 공급사)");
  if (overseas?.mode === "overseas_proxy" && !overseas.inputs.forwarderName) notes.push("배송대행업체 이름이 없어 개인정보 처리 위탁 고지에 '배송대행업체'로만 적었습니다");
  // 🔴 공급사 휴가 중 — 그 기간 주문은 출고되지 않는다(출고 지연 → 판매자 점수·직권 환불). 예정이면 경고만.
  const vacation = src.vacation;
  if (vacation?.block) return Response.json({ error: vacation.reason, field: "vacation" }, { status: 409 });
  if (vacation) notes.push(vacation.reason);
  // 🔴 출고 소요일 — 국내: 공급사 실제 발송 속도(준비기간·평균 발송일) + 위탁 발주 하루(lib/shippingLead.ts) · 해외: 초안 입력(기본값 가정).
  const outboundPlan = src.outbound;
  notes.push(`출고 소요일 ${outboundPlan.days}일 — ${outboundPlan.basis}`);
  if (outboundPlan.warning) notes.push(outboundPlan.warning);

  if (b.draftId) {
    const { DatabaseSync } = await import("node:sqlite");
    const { dataPath } = await import("@/lib/paths");
    const { readDraft } = await import("@/lib/productDraft");
    const { renderDraft, searchTags } = await import("@/lib/draftRender");
    const database = new DatabaseSync(dataPath("sourcing.db"));
    try {
      const draft = readDraft(database, b.draftId);
      if (!draft) return Response.json({ error: `초안을 찾을 수 없습니다 — ${b.draftId}` }, { status: 404 });
      if (draft.status === "dropped") {
        return Response.json(
          { error: `검수에서 접은 초안입니다 — ${draft.reviewNotes?.split("\n")[0] ?? "사유 없음"}` },
          { status: 409 },
        );
      }
      /**
       * 🔴 화면이 보낸 것을 같이 넘긴다 — **사람이 미리보기에서 본 그것이 나가야 한다.**
       *    예전에는 사양·사진·문구를 전부 버리고 초안 값만 써서, 화면에서 모델명을 채워도
       *    아래 modelNo 게이트가 400 을 냈고(실측 2026-09-15), 사진을 골라도 반영되지 않았다.
       */
      const override = { spec: b.spec, detailImages: b.images, summary: b.summary, highlights: b.highlights, title: b.title, supplier: supplierName };
      let r = renderDraft(draft, override);
      if (r.missing.length) {
        return Response.json({ error: `초안에 없는 것이 있습니다 — ${r.missing.join(" / ")}` }, { status: 409 });
      }
      /**
       * 🔴 상세 사진은 쿠팡이 가져가지 않고 **공급사 주소를 그대로** 띄운다(lib/heroImage.ts 머리말). 열리지 않는 사진은 빼고,
       *    http 주소는 https 로 열리면 바꾼다 — 깨진 사진이 실린 상세페이지를 올리지 않는다. 바뀌면 HTML 도 그 목록으로 다시 만든다.
       */
      const imgCheck = await checkDetailImages(r.detailImages);
      if (imgCheck.kept.length === 0) {
        return Response.json(
          { error: `상세 사진이 한 장도 열리지 않습니다 — ${imgCheck.dropped.map((d) => d.why).slice(0, 2).join(" / ")}`, field: "images" },
          { status: 409 },
        );
      }
      if (imgCheck.upgraded || imgCheck.dropped.length) {
        r = renderDraft(draft, { ...override, detailImages: imgCheck.kept });
        if (imgCheck.upgraded) notes.push(`상세 사진 ${imgCheck.upgraded}장을 https 주소로 바꿈`);
        if (imgCheck.dropped.length) notes.push(`상세 사진 ${imgCheck.dropped.length}장 뺌 — ${imgCheck.dropped[0]!.why}`);
      }
      /**
       * 🔴 이미지 문구 검사(lib/imageClaims.ts) — 사진 속 "특허·99.9%·1위·타 쇼핑몰 연락처"는 우리 광고다.
       *    검사가 없거나 검사 뒤 사진이 바뀌었으면 막고, 찾은 것이 있으면 사람이 확인했다(claimAck)는 표시가 있어야 한다.
       */
      const scanned = scanGate(readScan(database, draft.id), [r.heroImage ?? "", ...r.detailImages].filter(Boolean), Boolean(b.claimAck));
      if (!scanned.ok) return Response.json({ error: scanned.reason, field: "imageScan" }, { status: 409 });
      if (scanned.note) notes.push(scanned.note);
      /**
       * 🔴 **승인 안 한 초안은 나가지 않는다(fail-closed).** 예전에는 경고 문구만 남기고 통과시켰다 —
       *    그 상태로 자동화를 더 붙이면 AI 가 만든 상세페이지가 사람 손을 거치지 않고 쿠팡에 올라간다
       *    (HANDOFF-sourcing-automation §3-①, 대표님 승인 설계 "3층 사람 승인 = 등록 직전 1회").
       *    초안 없이 오는 수동 등록 경로는 그대로 열어 둔다 — 실등록 0건인 지금 그 경로가 유일한 검증 수단이다.
       */
      if (draft.status !== "approved") {
        return Response.json(
          {
            error: `초안 상태가 '${draft.status}' 입니다 — 사람이 승인한 초안만 등록합니다. 승인 대기 화면(/sourcing/drafts)에서 승인한 뒤 다시 시도하십시오.`,
            field: "draftStatus",
            draftStatus: draft.status,
          },
          { status: 409 },
        );
      }
      fromDraft = {
        input: r.input,
        heroImage: r.heroImage,
        detailImages: r.detailImages,
        spec: r.spec,
        summary: r.summary,
        overriddenSpec: r.overriddenSpec,
        keyword: draft.keyword,
        title: r.title,
        priceBasis: draft.priceBasis,
        evidence: draft.evidence,
        priceMid: draft.price.mid,
        searchTags: searchTags(draft),
        // 쿠팡 추가 이미지로 보낼 수 있는 사진 = 상세페이지에 실린 사진(이미지 문구 검사가 본 것)뿐 — 상품 사진 전체 칸이 아니다
        imagePool: [r.heroImage ?? "", ...r.detailImages].filter(Boolean),
      };
    } finally {
      database.close();
    }
  }

  // 초안 경로의 spec 은 이미 **초안 + 화면 입력**을 병합한 것이다(renderDraft). 상세페이지
  // HTML 도 같은 병합본으로 만들어졌으므로 사양표와 등록값이 갈라지지 않는다.
  const specIn: ProductSpec = fromDraft?.spec ?? b.spec;
  if (fromDraft?.overriddenSpec.length) {
    notes.push(`초안 사양을 등록 화면 입력으로 덮음: ${fromDraft.overriddenSpec.join(", ")}`);
  }
  if (!specIn?.modelNo?.trim()) {
    return Response.json(
      { error: "모델명이 없습니다. 쿠팡 필수 항목이라 등록할 수 없습니다.", field: "modelNo" },
      { status: 400 },
    );
  }
  // 🔴 비어 있지 않다고 모델명이 아니다 — 공급사 자리표시자("," · "상세정보 별도표기" · "1")가 modelNo 로 나가던 구멍(2026-10-10)
  if (!isRealModel(specIn.modelNo)) {
    return Response.json(
      { error: `모델명 "${specIn.modelNo.trim()}" 은(는) 모델명이 아니라 공급사 안내 문구입니다 — 실제 모델명(품번)을 넣으십시오`, field: "modelNo" },
      { status: 400 },
    );
  }

  const supplierTitle = src.title;
  /**
   * 🔴 쿠팡 상품명 — 도매 원문("[도매라인]최저가*…")을 그대로 보내지 않는다. 사람이 확인·수정한 제목, 없으면 규칙 제안.
   *    어느 쪽이든 쿠팡 규칙(listingRules titleProblems)에 남은 문제가 있으면 거절한다 — 노출 중지 ~ 영구 이용 제한 사유다.
   */
  const title = fromDraft?.title ?? (b.title?.trim() || suggestTitle(supplierTitle).title);
  const titleIssues = titleProblems(title);
  if (titleIssues.length) {
    return Response.json({ error: `상품명이 쿠팡 규칙에 맞지 않습니다 — ${titleIssues.join(" / ")}`, field: "title" }, { status: 400 });
  }
  const shippingBase = src.shipping(src.baseUnits);
  if (!shippingBase.ok) return Response.json({ error: shippingBase.reason, field: "shipping" }, { status: 400 });
  // 원가 = 국내 lib/margin.ts purchaseCost(해당 시장·최소 주문 수량의 상세 공급가 — 초안·SKU 화면·등록 준비와 같은 함수) · 해외 초안의 방식별 개당 원가.
  //    원가 장부·감시 기준가에만 쓴다(쿠팡으로 보내는 본문에는 안 들어간다). 못 정하면 null — 장부에 틀린 원가를 쓰지 않고 사유를 남긴다.
  const bought = src.cost;
  const costPrice = bought.ok ? bought.cost : null;
  // 🔴 해외: 원가 미입력(0 으로 계산한 하한)으로는 등록하지 않는다 — 국내가 배송비 미확인이면 막는 것과 같은 규칙
  if (mode !== "domestic" && !bought.ok) return Response.json({ error: bought.reason, field: "overseas" }, { status: 400 });

  // 🔴 품절 상품은 등록하지 않는다. 재고 0 을 1 로 올려 구매 가능 상태로 만들면
  //    주문을 받고도 보낼 물건이 없다(위탁 1번 사망원인, 레포트 §4-1). 사입은 국내 창고에 입고되기 전에는 등록하지 않는다.
  if (!(src.inventory > 0)) {
    return Response.json(
      {
        error: mode === "overseas_stock"
          ? "사입 재고가 국내 창고에 없습니다(입고 수량 0) — 입고된 뒤 입고 수량을 넣고 초안을 다시 만드십시오. 미입고 상태로는 등록하지 않습니다."
          : `품절 상품입니다 — 도매꾹 재고 ${src.inventory}개. 구매 가능 상태로 등록할 수 없습니다.`,
        field: "inventory",
      },
      { status: 400 },
    );
  }
  // 해외 사진은 사용권 판정 근거가 없다 — 사람이 확인했다는 표시가 있어야 한다(직접 촬영 · 판매처 허락)
  if (src.imageAckRequired) {
    if (b.imageRightsAck !== true) {
      return Response.json(
        { error: "해외 판매처 사진은 사용권을 확인할 근거가 없습니다 — 직접 촬영했거나 판매처 허락을 받았다는 확인이 있어야 등록합니다", field: "imageRights" },
        { status: 400 },
      );
    }
    notes.push("해외 상품 사진 사용권 — 사람이 확인하고 등록");
  } else if (!src.imageReusable) {
    // 도매꾹 공식 getItemView의 desc.license.usable=false는 다른 마켓에서 상세이미지를
    // 사용할 수 없다는 뜻이다. 등록 화면을 우회해도 공급사 이미지를 전송하지 못하게 막는다.
    return Response.json(
      {
        error: "공급사가 상세이미지의 외부 마켓 사용을 허용하지 않았습니다. 자체 촬영·제작 이미지를 준비한 뒤 등록하십시오.",
        field: "images",
      },
      { status: 400 },
    );
  }

  // 🔴 공급사 최소 재판매가 — 그 아래 판매가는 공급사 규정 위반이다. 판정(lib/margin.ts judgeSale)은 비추천으로 경고만 하고
  //    등록 준비 기본 판매가(초안 가격)가 그 아래일 수 있다 — 화면을 우회해도 여기서 막는다(최종 방어선). 0 = 미설정.
  const resaleMinimum = src.resaleMinimum;
  if (resaleMinimum != null && b.sellPrice < resaleMinimum) {
    return Response.json(
      {
        error: `판매가 ${b.sellPrice.toLocaleString("ko-KR")}원이 공급사 최소 재판매가 ${resaleMinimum.toLocaleString("ko-KR")}원보다 낮습니다 — 그 값으로는 공급사 규정 위반이라 등록하지 않습니다. 판매가를 ${resaleMinimum.toLocaleString("ko-KR")}원 이상으로 정하십시오.`,
        field: "sellPrice",
      },
      { status: 400 },
    );
  }

  // 🔴 법무 최종 관문 — 초안 만들기(lib/sourcingRun.ts draftOne)·SKU 상세와 같은 함수·같은 입력(상품명·분류 경로·원산지·키워드).
  //    초안 없이 오는 수동 등록·차단 전에 만든 옛 초안도 여기서 막힌다. 규칙표를 못 읽으면 판정을 못 한 것이라 막는다(fail-closed).
  const legal = legalJudge(
    mode === "domestic"
      ? {
          // 법무 판정은 도매 원문으로 — 다듬은 제목에서 빠진 말에 걸리는 규칙을 놓치지 않게
          name: supplierTitle,
          categoryPath: src.categoryPath,
          origin: src.countryName,
          keyword: fromDraft?.keyword ?? null,
        }
      : {
          // 해외 — 원문(중국어·영어)에 쿠팡 상품명·운영자 국내 동일상품명(한국어)을 더해 판정한다(초안 만들기와 같은 입력 — lib/overseasDraft.ts)
          name: overseasLegalName(supplierTitle, overseas!.same.title, title),
          categoryPath: [],
          origin: specIn.madeIn ?? null,
          keyword: fromDraft?.keyword ?? null,
        },
  );
  if (legal.reason) {
    return Response.json({ error: `법무 판정 불가 — ${legal.reason} · 판정 전에는 등록하지 않습니다`, field: "legal" }, { status: 400 });
  }
  if (isBlocked(legal)) {
    const why = legal.hits.filter((h) => h.level === "BLOCK").map((h) => `${h.label}(${h.matchedOn}) — ${h.action}`).join(" / ");
    return Response.json({ error: `법무 차단 — ${why}`, field: "legal" }, { status: 400 });
  }
  /**
   * 🔴 확인 대상(인허가 GATE · 인증 CERT · 연령 AGE) — 예전에는 BLOCK 만 막고 나머지는 조용히 통과했다(2026-10-01 조사:
   *    인증 대상 초안 115건 중 104건이 인증번호 없이 "인증대상 아님"으로 나갈 수 있었다). 항목마다 사람이 확인했다는 표시가 있어야 한다.
   * 해외(CP-28): 방식별 법무 경로(lib/overseasLegal.ts — 구매대행 별표13·어린이제품 §30 · 사입 수입자 인증번호). 막힘이면 거절하고,
   *    확인(gate)·고지(notice) 단계는 같은 legalAck(단계의 hitId — 등록 준비 legal.hits 와 같은 id)로 사람이 확인해야 한다. 규칙표를 못 읽으면 막는다.
   */
  let ackable: { id: string; label: string; matchedOn: string; action: string }[];
  if (mode === "domestic") {
    ackable = legal.hits.filter((h) => h.level === "GATE" || h.level === "CERT" || h.level === "AGE");
  } else {
    const book = overseasLegalBook();
    if (!book) return Response.json({ error: "해외 법무 규칙표(legal_gates.json overseas)를 읽지 못했습니다 — 판정 전에는 등록하지 않습니다", field: "legal" }, { status: 400 });
    const path = overseasLegalPath(mode, legal.hits, {
      name: overseasLegalName(supplierTitle, overseas!.same.title, title),
      book,
      certNumbers: specIn.kcCert ? [specIn.kcCert] : [],
      kcMarked: overseas!.inputs.kcMarked,
      kcClassConfirmed: overseas!.inputs.kcClass,
    });
    const blocked = path.steps.filter((st) => st.status === "blocked");
    if (blocked.length) {
      return Response.json({ error: `법무 차단(${SOURCING_MODE_LABEL[mode]}) — ${blocked.map((st) => st.text).join(" / ")}`, field: "legal" }, { status: 400 });
    }
    ackable = path.steps
      .filter((st) => st.status === "gate" || st.status === "notice")
      .map((st) => ({ id: st.hitId, label: st.text, matchedOn: SOURCING_MODE_LABEL[mode], action: "" }));
    if (mode === "overseas_proxy") {
      // 🔴 제품에 KC 표시가 있으면 도안+번호를 고지해야 한다(시행규칙 §57①) — 번호 없이 "(번호 확인 필요)" 자리표시를 내보내지 않는다
      if (overseas!.inputs.kcMarked && !specIn.kcCert?.trim()) {
        return Response.json({ error: "제품에 KC 표시가 있는 구매대행 상품입니다 — KC 인증·신고번호를 사양(KC 칸)에 넣어야 상세페이지 고지(도안·번호)를 채워 등록합니다", field: "kcCert" }, { status: 400 });
      }
      // 구매대행 §36 고지 문구는 상세페이지가 초안에 굳힌 문구로 그린다(번호는 사양 KC 칸으로 채움 — lib/draftRender.ts overseasNoticeOf).
      //    ① 규칙표 문구가 바뀌었으면 다시 만들게 한다 ② 지금 판정(쿠팡 상품명·사양 포함)은 안전관리대상인데 초안에 고지가 없으면 막는다
      const stored = overseas!.legal.notice;
      const always = book.proxyNotice.always;
      if (stored && JSON.stringify(stored.slice(0, always.length)) !== JSON.stringify(always)) {
        return Response.json({ error: "구매대행 KC 고지 문구(규칙표)가 초안을 만들 때와 달라졌습니다 — SKU 화면에서 초안을 다시 만드십시오", field: "legal" }, { status: 409 });
      }
      if (path.notice && !stored) {
        return Response.json({ error: "쿠팡 상품명·사양 기준으로 안전관리대상(KC) 품목에 걸리는데 초안에 구매대행 §36 고지가 없습니다 — 국내 동일상품명을 확인해 SKU 화면에서 초안을 다시 만드십시오", field: "legal" }, { status: 409 });
      }
    }
  }
  const acked = new Set((Array.isArray(b.legalAck) ? b.legalAck : []).filter((x): x is string => typeof x === "string"));
  const unacked = ackable.filter((h) => !acked.has(h.id));
  if (unacked.length) {
    return Response.json(
      {
        error: `법무 확인이 필요합니다 — ${unacked.map((h) => (h.action ? `${h.label}(${h.matchedOn}) — ${h.action}` : h.label)).join(" / ")} · 항목마다 확인했다고 표시해야 등록합니다`,
        field: "legalAck",
        hits: unacked.map((h) => h.id),
      },
      { status: 400 },
    );
  }
  if (ackable.length) notes.push(`법무 확인 ${ackable.length}건을 사람이 확인하고 등록: ${ackable.map((h) => h.label).join(", ")}`);

  /**
   * 🔴 상표 판독 최종 관문 — 등록 준비와 같은 함수·같은 재료(lib/trademarkStore.ts: 상품명들 + 저장된 공급사 글·사진 글자·로고·KIPRIS).
   *    브랜드 + 모조품 표기 = 거절(사람 확인으로 못 푼다) · 브랜드 = 항목마다 이유를 적은 확인이 있어야 · 사전을 못 읽으면 막는다(fail-closed).
   *    초안 없는 수동 등록은 상품명만 본다.
   */
  let trademark: TrademarkVerdict;
  {
    const { DatabaseSync } = await import("node:sqlite");
    const { dataPath } = await import("@/lib/paths");
    let tdb: InstanceType<typeof DatabaseSync> | null = null;
    try {
      tdb = b.draftId ? new DatabaseSync(dataPath("sourcing.db"), { readOnly: true }) : null;
      trademark = judgeDraftTrademark(
        tdb,
        b.draftId ?? null,
        trademarkTitles(supplierTitle, title, draftRow?.title, draftRow?.registration?.title, overseas ? overseasLegalName(supplierTitle, overseas.same.title, title) : null),
        // 로고를 안 물었거나 전부 못 읽었으면 '로고 없음'이 아니다 — 사람 확인(tm-logo-unread)을 요구한다
        { requireLogo: true },
      );
    } finally {
      tdb?.close();
    }
  }
  if (trademark.reason) {
    return Response.json({ error: `상표 판정 불가 — ${trademark.reason}`, field: "trademark" }, { status: 400 });
  }
  const tmBlocked = trademarkBlocks(trademark);
  if (tmBlocked.length) {
    return Response.json({ error: `상표 차단 — ${tmBlocked.map((h) => `${hitSummary(h)}: ${h.why}`).join(" / ")}`, field: "trademark", trademarkHits: tmBlocked }, { status: 400 });
  }
  const tmAcks = (Array.isArray(b.trademarkAck) ? b.trademarkAck : []).filter(
    (a): a is { id: string; reason: string } => Boolean(a) && typeof a.id === "string" && typeof a.reason === "string",
  );
  const tmMissing = trademarkAckMissing(trademark, tmAcks);
  if (tmMissing.length) {
    return Response.json(
      {
        error: `상표 확인이 필요합니다 — ${tmMissing.map((h) => hitSummary(h)).join(", ")} · 항목마다 이유를 ${TRADEMARK_ACK_MIN}자 이상 적어야 등록합니다(정품 매입 증빙·권리자 허락·상표 아님)`,
        field: "trademarkAck",
        hits: tmMissing.map((h) => h.id),
        // 화면이 다시 불러오지 않고 이유 칸을 띄우게 — 제출한 상품명으로 새로 걸린 것(등록 준비 때 없던 항목)도 그대로 보낸다
        trademarkHits: tmMissing,
      },
      { status: 400 },
    );
  }
  const tmAcked = trademarkGates(trademark).map((h) => ({ id: h.id, brand: h.brand, reason: tmAcks.find((a) => a.id === h.id)!.reason.trim() }));
  if (tmAcked.length) notes.push(`상표 확인 ${tmAcked.length}건을 사람이 이유를 적고 등록: ${tmAcked.map((a) => `${a.brand} — ${a.reason}`).join(" / ")}`);
  const tmCompat = trademark.hits.filter((h) => h.level === "IP");
  if (tmCompat.length) notes.push(`상표 호환 표기 ${tmCompat.length}건(경고) — ${tmCompat.map((h) => h.brand).join(", ")}`);
  const certHit = legal.hits.some((h) => h.level === "CERT");
  const adultHit = legal.hits.some((h) => h.level === "AGE");

  // 출고지 / 반품지
  const [ob, rc] = await Promise.all([
    coupangGet<PlaceBody & { data?: PlaceBody }>(
      "/v2/providers/marketplace_openapi/apis/api/v1/vendor/shipping-place/outbound",
      "pageNum=1&pageSize=10",
    ),
    coupangGet<PlaceBody & { data?: PlaceBody }>(
      `/v2/providers/openapi/apis/api/v4/vendors/${vendorId}/returnShippingCenters`,
      "pageNum=1&pageSize=10",
    ),
  ]);
  if (!ob.ok || !rc.ok) {
    return Response.json(
      {
        error:
          `출고지·반품지 조회 실패 — 출고지: ${ob.ok ? "정상" : ob.reason} · ` +
          `반품지: ${rc.ok ? "정상" : rc.reason}`,
      },
      { status: 502 },
    );
  }
  const outbound = unwrapBody(ob.data)?.content?.[0];
  const ret = unwrapBody(rc.data)?.content?.[0];
  if (!outbound?.outboundShippingPlaceCode || !ret?.returnCenterCode) {
    return Response.json(
      {
        error:
          "출고지 또는 반품지를 응답에서 찾지 못했습니다. Wing 에 등록돼 있는지 확인해 주십시오.",
        // 조회는 성공했는데 값이 없는 것인지, 응답 모양이 다른 것인지 구분되게 한다
        responseKeys: { outbound: topKeys(ob.data), returnCenter: topKeys(rc.data) },
      },
      { status: 400 },
    );
  }
  const addr = ret.placeAddresses?.[0] ?? {};

  /**
   * 🔴 등록 관문(2026-10-18 API 연결 확대) — 쿠팡에 보내기 전에 쿠팡이 거절할 것을 먼저 거른다.
   *   ① 등록 현황(inflow-status) restricted = 지금 상품을 더 만들 수 없다 → 거절(한도 숫자째)
   *   ② 카테고리 유효성(/status) false = 개편으로 못 쓰는 카테고리 → 거절
   *   조회 자체가 실패하면 막지 않고 사유를 남긴다(쿠팡 생성이 같은 이유로 다시 거절한다).
   */
  {
    const { fetchCategoryValid, fetchInflowStatus } = await import("@/lib/coupangOps");
    const inflow = await fetchInflowStatus();
    if (inflow.ok && inflow.data.restricted === true) {
      return Response.json(
        { error: `쿠팡이 지금 상품 등록을 막고 있습니다 — 등록 ${inflow.data.registeredCount ?? "?"}개 / 한도 ${inflow.data.permittedCount ?? "제한 없음"}. 쓰지 않는 상품을 삭제하거나 쿠팡에 한도를 문의하십시오`, field: "inflow" },
        { status: 400 },
      );
    }
    if (!inflow.ok) notes.push(`등록 현황(한도)을 확인하지 못했습니다 — ${inflow.reason}`);
    const valid = await fetchCategoryValid(b.categoryCode);
    if (valid.ok && valid.data === false) {
      return Response.json({ error: `카테고리 ${b.categoryCode} 는 지금 쿠팡에서 쓸 수 없습니다(카테고리 개편) — 카테고리를 다시 고르십시오`, field: "categoryCode" }, { status: 400 });
    }
    if (!valid.ok) notes.push(`카테고리 유효성을 확인하지 못했습니다 — ${valid.reason}`);
  }

  // 상품정보고시 — 🔴 메타 API 문자열을 그대로 써야 한다 (RESEARCH §2.0.4)
  const meta = await coupangGet<MetaBody & { data?: MetaBody }>(
    "/v2/providers/seller_api/apis/api/v1/marketplace/meta/" +
      `category-related-metas/display-category-codes/${b.categoryCode}`,
  );
  if (!meta.ok) {
    return Response.json({ error: `카테고리 메타 조회 실패: ${meta.reason}` }, { status: 502 });
  }
  const metaBody = unwrapBody(meta.data);
  const noticeCategories = metaBody?.noticeCategories ?? [];
  if (noticeCategories.length === 0) {
    return Response.json(
      {
        error: `카테고리 ${b.categoryCode} 메타에 상품정보고시(noticeCategories)가 없습니다`,
        responseKeys: topKeys(meta.data),
      },
      { status: 502 },
    );
  }
  const group = noticeCategories.find((g) => g.noticeCategoryName === b.noticeGroup);
  if (!group) {
    return Response.json(
      {
        error: `상품정보고시 그룹 '${b.noticeGroup}' 없음`,
        available: noticeCategories.map((g) => g.noticeCategoryName),
      },
      { status: 400 },
    );
  }

  // 🔴 필수 구매옵션 서버 게이트 — 화면 게이트는 우회 가능하므로 여기서 최종 차단한다.
  //    비운 채 등록되면 MOTA_V2(노출제한) 상태가 되는데 셀러는 그 사실을 모른다.
  // 옵션 등록 본문 모양 — v2 는 parseRegister 가 보지만 이 라우트를 직접 부르는 경로도 있다. 값의 옳고 그름은 아래 buildOptionItems
  if (
    b.options !== undefined &&
    (!b.options ||
      !Array.isArray(b.options.items) ||
      !b.options.items.every((it) => it && typeof it.key === "string" && typeof it.label === "string" && typeof it.sellPrice === "number" && (it.units === undefined || typeof it.units === "number")) ||
      !Array.isArray(b.options.setAttributes) ||
      !b.options.setAttributes.every((n) => typeof n === "string"))
  ) {
    return Response.json(
      { error: "options 는 { items: { key 글자, sellPrice 숫자 }[], setAttributes: 글자[] } 여야 합니다", field: "options" },
      { status: 400 },
    );
  }
  if (b.bundles !== undefined && (!Array.isArray(b.bundles) || !b.bundles.every((x) => x && typeof x.units === "number" && typeof x.sellPrice === "number"))) {
    return Response.json({ error: "bundles 는 { units 숫자, sellPrice 숫자 }[] 여야 합니다", field: "bundles" }, { status: 400 });
  }
  // 묶음 모드 — 2개·3개 세트를 아이템으로 올린다. 구매옵션 수량은 아이템마다(공통 값에서 뺀다)
  const bundleMode = Boolean(b.bundles?.length) || Boolean(b.options?.items.some((it) => it.units !== undefined));
  // 옵션 단계에 매긴 쿠팡 구매옵션 이름 — 공통 값에서 빼고 아이템마다 옵션 값으로 싣는다
  const optionSetNames = new Set([...(b.options?.setAttributes ?? []).map((n) => n.trim()).filter(Boolean), ...(bundleMode ? ["수량"] : [])]);
  const mandatoryNames = (metaBody?.attributes ?? [])
    .filter((a) => a.required === "MANDATORY" && a.attributeTypeName)
    .map((a) => String(a.attributeTypeName));
  const givenAttrs = new Map(
    (b.attributes ?? [])
      .filter((a) => a?.attributeTypeName)
      .map((a) => [a.attributeTypeName, String(a.attributeValueName ?? "").trim()]),
  );
  // 공통 값 또는 옵션 매핑(아이템마다 옵션 값) 중 하나로 채워졌으면 통과
  const missingMandatory = mandatoryNames.filter(
    (name) =>
      !(name === "모델명/품번" ? specIn.modelNo?.trim() : givenAttrs.get(name) || optionSetNames.has(name)),
  );
  if (missingMandatory.length > 0) {
    return Response.json(
      {
        error: `필수 구매옵션 미입력: ${missingMandatory.join(", ")} — 비운 채 등록하면 MOTA_V2(노출제한)가 됩니다.`,
        field: "attributes",
        missing: missingMandatory,
      },
      { status: 400 },
    );
  }

  // 🔴 구매옵션 값 규격(lib/coupangAttributes.ts) — 숫자 옵션은 단위와 함께("5" → "5개"), 한 칸에 값 하나.
  //    못 맞추면 쿠팡에 보내기 전에 칸 이름·값·이유를 그대로 돌려준다(쿠팡은 "유효하지 않은 구매 옵션 값 혹은 단위"만 말한다).
  const metaByName = new Map(
    (metaBody?.attributes ?? []).filter((a) => a.attributeTypeName).map((a) => [String(a.attributeTypeName), a]),
  );
  const { values: optionValues, problems: optionProblems } = commonAttributeValues(givenAttrs, metaByName, optionSetNames);
  if (optionProblems.length > 0) {
    return Response.json({ error: `구매옵션 값 오류 — ${optionProblems.join(" / ")}`, field: "attributes" }, { status: 400 });
  }
  // 판매 한 건에 보내는 개수(구매옵션 "수량") — 원가 장부·단위가격(unitCount)이 이 개수를 따른다
  const perSale = unitsPerSale(optionValues);
  if (perSale === null) {
    return Response.json(
      { error: `구매옵션 수량 "${optionValues.find((a) => a.attributeTypeName === "수량")?.attributeValueName}" — 개수(개)로 넣어야 원가(단가 × 개수)를 셀 수 있습니다. 박스·세트는 몇 개인지 "N개"로 넣으십시오`, field: "attributes" },
      { status: 400 },
    );
  }
  if (src.inventory < perSale) {
    return Response.json(
      { error: `${mode === "domestic" ? "도매 재고" : "판매 가능 수량"} ${src.inventory}개 < 한 건에 보내는 수량 ${perSale}개 — 한 건도 보낼 수 없습니다`, field: "attributes" },
      { status: 400 },
    );
  }
  // 해외(CP-28): 옵션 수집이 없어 옵션 등록을 받지 않는다 · 구매대행은 주문 1건 개수가 초안의 원가·소액면세 계산 단위와 같아야 한다
  if (mode !== "domestic" && b.options) {
    return Response.json({ error: "해외 상품은 옵션 등록을 아직 받지 않습니다 — 해외 판매처 옵션(SKU) 수집이 없습니다. 옵션 없이 한 아이템으로 올리십시오", field: "options" }, { status: 400 });
  }
  if (mode === "overseas_proxy") {
    const per = overseas!.inputs.unitsPerOrder;
    if (b.bundles?.length || perSale !== per) {
      return Response.json(
        { error: `구매대행 초안은 주문 1건 ${per}개로 원가·소액면세를 계산했습니다 — 구매옵션 수량을 ${per}개로 두고 묶음 없이 올리거나, 다른 개수는 초안을 그 개수로 다시 만드십시오`, field: "attributes" },
        { status: 400 },
      );
    }
  }

  // 🔴 옵션 등록 — 지금 읽은 도매꾹 옵션으로 고른 키·재고·판매 가능·숨김·재판매가·아이템 이름·값 규격을 본다(lib/coupangAttributes.ts buildOptionItems)
  let optionPlan: Extract<ReturnType<typeof buildOptionItems>, { ok: true }> | null = null;
  if (b.options || b.bundles?.length) {
    const built = buildOptionItems({
      options: src.options,
      optionsError: src.optionsError,
      picks: b.options ? b.options.items : b.bundles!.map((x) => ({ key: "", label: "", sellPrice: x.sellPrice, units: x.units })),
      setAttributes: b.options?.setAttributes ?? [],
      metaByName,
      perSale,
      resaleMinimum,
      baseCost: costPrice,
      inventory: src.inventory,
    });
    if (!built.ok) return Response.json({ error: built.reason, field: "options" }, { status: 400 });
    optionPlan = built;
  } else if (src.options) {
    // 옛 화면·수동 경로 호환 — 막지 않고 한 아이템으로 올리되, 구매자가 옵션을 못 고른다는 사실을 숨기지 않는다
    notes.push(`매입처 옵션 ${src.options.items.length}개 중 하나만 올림 — 구매자가 옵션(${src.options.sets.map((s) => s.name).join(" · ")})을 고를 수 없습니다. 옵션 등록은 새 등록 화면에서 옵션을 고르십시오`);
  } else if (src.optionsError) {
    notes.push(`${src.optionsError} — 옵션 상품인지 확인하지 못한 채 한 아이템으로 올림`);
  }

  // 🔴 판매가 근거가 없는 초안(floor·pool)의 임시값을 그대로 쿠팡 판매가로 보내지 않는다 — 사람이 직접 정한 값만(2026-10-10)
  if (fromDraft) {
    const { untypedPlaceholderPrice } = await import("@/app/api/v2/_lib/register");
    const untyped = untypedPlaceholderPrice({ priceBasis: fromDraft.priceBasis, evidence: fromDraft.evidence }, fromDraft.priceMid, { sellPrice: b.sellPrice, items: optionPlan?.items ?? null });
    if (untyped) return Response.json({ error: untyped, field: "sellPrice" }, { status: 400 });
  }

  // 판매하는 각 구성 수량으로 배송비를 확인한다. 사입 입고비 배분·고객 출고비도 같은 공통 계산이다.
  const shippingPlans: { units: number; fee: number; note: string }[] = [];
  for (const units of new Set(optionPlan?.items.map((item) => item.units) ?? [perSale])) {
    const plan = src.shipping(units);
    if (!plan.ok) return Response.json({ error: `${units}개 구성: ${plan.reason}`, field: "shipping" }, { status: 400 });
    shippingPlans.push({ units, fee: plan.fee, note: plan.note });
  }
  const shippingFee = Math.max(...shippingPlans.map((plan) => plan.fee));
  notes.push(...shippingPlans.map((plan) => plan.note));

  /**
   * 🔴 가격 관문(대표님 2026-10-18) — 화면을 우회해도 여기서 막는다.
   *   ① 초안은 지금 가격 규칙(lib/pricing.ts PRICING_RULE: 동일상품 최저가 아래 · 없으면 최소마진가)으로 만든 추천가가 있어야 한다 —
   *      시세 중앙값으로 매긴 옛 초안·추천가 없는 초안(최소마진 미달·근거 없음)은 다시 만들어야 등록된다.
   *   ② 동일상품 최저 합계가 있으면 그보다 비싸게 올리지 않는다.
   *   ③ 판매가마다(옵션·묶음 포함) 판매 방식별 최소마진(위탁 10% · 사입 15%) 이상 — 못 남기면 등록하지 않는다.
   */
  {
    const { PRICING_RULE } = await import("@/lib/pricing");
    const { calcMargin, MAX_FEE_CHOICE } = await import("@/lib/margin");
    const { minMarginRateFor } = await import("@/lib/sourcingPolicy");
    // 판매 방식별 최소마진(위탁 10% · 사입·해외 15% — lib/criteria.ts 근거)
    const floorRate = minMarginRateFor(mode !== "domestic" ? "overseas" : market);
    const pricing = fromDraft?.evidence.pricing ?? null;
    if (fromDraft) {
      // 쿠팡 사이트 실시간 검색 관문은 뺐다(대표님 2026-10-20 — 쿠팡이 자동 조종을 막는다). 같은 상품 최저가는 네이버 쇼핑·다나와로 본 것이다(②)
      if (pricing?.rule !== PRICING_RULE || pricing.salePrice == null) {
        return Response.json(
          {
            error: pricing?.rule !== PRICING_RULE
              ? "옛 가격 규칙(시세 중앙값)으로 만든 초안입니다 — 동일상품 최저가·최소마진가 규칙으로 초안을 다시 만든 뒤 등록하십시오"
              : `추천가가 없는 초안입니다 — ${pricing.reasons.at(-1) ?? "최소마진을 남길 판매가가 없습니다"}. 등록하지 않습니다`,
            field: "sellPrice",
          },
          { status: 400 },
        );
      }
    }
    const sameCap = pricing?.position.anchor != null && fromDraft?.evidence.judgement?.basis === "same" ? pricing.position.anchor : null;
    const feeRate = pricing?.fee?.rate ?? MAX_FEE_CHOICE.rate;
    const planFee = (units: number) => shippingPlans.find((p) => p.units === units)?.fee ?? shippingFee;
    const checks = optionPlan
      ? optionPlan.items.map((o) => ({ label: o.label || `${o.units}개`, price: o.salePrice, units: o.units, add: o.addPrice }))
      : [{ label: "기본", price: b.sellPrice, units: perSale, add: 0 }];
    for (const c of checks) {
      if (sameCap != null && c.units === perSale && c.price > sameCap) {
        return Response.json(
          { error: `${c.label} 판매가 ${c.price.toLocaleString("ko-KR")}원이 동일상품 최저가(고객 부담 합계) ${sameCap.toLocaleString("ko-KR")}원보다 비쌉니다 — 그 값 이하로만 등록합니다`, field: "sellPrice" },
          { status: 400 },
        );
      }
      if (costPrice != null) {
        const m = calcMargin({ sellPrice: c.price, costPrice: (costPrice + c.add) * c.units, shippingFee: planFee(c.units), shippingBearer: src.shippingBearer, categoryFeeRate: feeRate });
        if (m.marginRate < floorRate) {
          return Response.json(
            { error: `${c.label} 판매가 ${c.price.toLocaleString("ko-KR")}원은 마진 ${(m.marginRate * 100).toFixed(1)}%(개당 ${m.margin.toLocaleString("ko-KR")}원) — 최소마진 ${Math.round(floorRate * 100)}% 미달이라 등록하지 않습니다`, field: "sellPrice" },
            { status: 400 },
          );
        }
      }
    }
  }
  if (src.shippingBearer === "C") notes.push("고객 무료배송 — 공급처 발주 시 선불 선택 또는 판매자 배송비 정산이 필요합니다");

  // ── 🔴 등록 법무 검증 (SOURCING-REPORT §7 P2-6) ──────────────────────────
  //    화면에서 막아도 서버가 다시 막는다 — 여기가 최종 게이트다.
  const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;

  // ① 인증/허가에 "상세페이지 참조"류 금지 — 상품정보제공고시 Ⅳ.2 위반
  if (specIn.kcCert && (PLACEHOLDER.test(specIn.kcCert) || !isRealSpecValue(specIn.kcCert))) {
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
  const madeIn = (specIn.madeIn ?? "").trim();
  if (!madeIn || PLACEHOLDER.test(madeIn) || !isRealSpecValue(madeIn)) {
    return Response.json(
      {
        error:
          "원산지를 반드시 입력해야 합니다 — 원산지 표기 책임은 도매처가 아니라 판매자에게 있습니다(대외무역법: 5년 이하 징역 또는 1억원 이하 벌금·과징금 3억).",
        field: "madeIn",
      },
      { status: 400 },
    );
  }

  // ③ 🔴 KC 인증 유형 — 인증번호를 입력했는데 유형이 없으면 "인증대상 아님"으로 나간다.
  //    그건 사용자의 입력을 버리는 동시에 허위 신고가 된다. 유형을 고르게 막는다.
  const certType = (b.certificationType ?? "").trim() || "NOT_REQUIRED";
  const certCode = (specIn.kcCert ?? "").trim();
  if (certCode && (!certType || certType === "NOT_REQUIRED")) {
    return Response.json(
      {
        error:
          "인증번호를 입력했으면 인증 유형을 선택해야 합니다 — 유형 없이 보내면 '인증대상 아님(NOT_REQUIRED)'으로 허위 신고됩니다.",
        field: "certificationType",
      },
      { status: 400 },
    );
  }
  const certChoices = certificationOptions(metaBody?.certifications ?? []);
  const certProblem = certificationProblem(certType, certCode, certChoices);
  if (certProblem) return Response.json({ error: certProblem, field: "certificationType" }, { status: 400 });
  const selectedCert = certChoices.find((option) => option.value === certType);
  const certifications =
    certType && certType !== "NOT_REQUIRED"
      ? [{ certificationType: certType, certificationCode: selectedCert?.dataType === "CODE" ? certCode : "" }]
      : [{ certificationType: "NOT_REQUIRED", certificationCode: "" }];
  // ④ 🔴 인증 대상(CERT)으로 걸렸는데 인증번호 없이 "인증대상 아님"으로 보내려면 이유가 있어야 한다 — 이유 없이 보내면 허위 신고가 될 수 있다
  const certExemptReason = (b.certExemptReason ?? "").trim();
  // 해외는 방식별 법무 경로가 인증을 본다(사입 = 번호 없으면 위에서 막힘 · 구매대행 = 별표13 특례·사람 확인) — '인증대상 아님 사유'는 국내만
  if (mode === "domestic" && certHit && certifications[0]!.certificationType === "NOT_REQUIRED") {
    if (certExemptReason.length < CERT_EXEMPT_MIN) {
      return Response.json(
        {
          error: `인증 확인 대상(${legal.hits.filter((h) => h.level === "CERT").map((h) => `${h.label} ${h.matchedOn}`).join(", ")})인데 인증번호가 없습니다 — KC 인증번호와 유형을 넣거나, 인증대상이 아닌 이유를 ${CERT_EXEMPT_MIN}자 이상 적으십시오(예: "USB 5V 전원 — 전기용품 안전관리 대상 아님, 공급사 확인")`,
          field: "certExemptReason",
        },
        { status: 400 },
      );
    }
    notes.push(`인증대상 아님으로 등록 — 사유: ${certExemptReason}`);
  }

  const noticeCategory = { name: group.noticeCategoryName, fields: (group.noticeCategoryDetailNames ?? []).map((field) => ({ name: field.noticeCategoryDetailName, required: field.required !== "OPTIONAL" })) };
  if (b.notices !== undefined && (!Array.isArray(b.notices) || b.notices.length > 100 || b.notices.some((value) => !value || typeof value.name !== "string" || typeof value.content !== "string" || value.content.length > 1000 || (value.referenceImage !== undefined && typeof value.referenceImage !== "string")))) {
    return Response.json({ error: "고시 항목 형식이 맞지 않습니다", field: "notices" }, { status: 400 });
  }
  // 명시한 빈 값도 보존한다. 알 수 없는 필수값을 자동 참조 문구로 채우지 않는다.
  const noticeInputs: NoticeInput[] = b.notices ?? noticeCategory.fields.map((field) => ({
    name: field.name,
    content: noticeSuggestion(field.name, { title, spec: specIn, certification: certType === "NOT_REQUIRED" ? "인증대상 아님" : (certCode || selectedCert?.label || ""), contact: addr.companyContactNumber, modelLabel: (specIn.modelNo ?? "").trim() === sellerModelCode(String(b.no ?? "")) ? "판매자 품번" : "모델명" }),
  }));
  const notices = noticeInputs.filter((value) => value.content.trim()).map((value) => ({ noticeCategoryName: b.noticeGroup, noticeCategoryDetailName: value.name, content: value.content.trim() }));

  // 🔴 미리보기 = 실전송. 화면이 쓴 이미지 목록을 그대로 쓴다(같은 입력 → 같은 순수함수).
  let gallery: string[];
  if (fromDraft) {
    // 초안이 고른 사진에 화면 선택을 얹은 목록이다(renderDraft). 상세페이지 HTML 도 같은 목록으로
    // 만들어졌으므로 미리보기와 전송본이 같다 — 여기서 다시 고르면 그 보장이 깨진다.
    gallery = fromDraft.detailImages;
  } else if (Array.isArray(b.images)) {
    // ⚠️ 문자열을 다듬지 않는다 — 다듬으면 화면이 만든 HTML 과 한 글자라도 달라질 수 있다.
    //    http(s) 로 시작하지 않는 것은 통과시키지 않고 제외 건수를 note 로 올린다.
    gallery = b.images.filter((u): u is string => typeof u === "string" && HTTP_URL.test(u));
    const dropped = b.images.length - gallery.length;
    if (dropped > 0) notes.push(`상세 이미지 ${dropped}건이 http(s) URL 이 아니라 제외됨`);
  } else {
    // 화면이 목록을 보내지 않은 경우에만 서버가 다시 조회한다 — 그 사실을 숨기지 않는다
    const imgs = await detailImages(b.no, market);
    gallery = pickDetailImages(imgs.ok ? imgs.data : []);
    notes.push(
      "이미지 목록을 받지 못해 서버가 다시 조회했습니다 — 미리보기와 다를 수 있습니다" +
        (imgs.ok ? "" : ` (재조회도 실패: ${imgs.reason})`),
    );
  }

  if (!fromDraft) {
    // 수동 등록(초안 없음) — 사진 주소 점검은 같게, 이미지 문구 검사는 초안 id 가 없어 못 하므로 사람이 직접 봤다는 표시가 있어야 한다
    const imgCheck = await checkDetailImages(gallery);
    gallery = imgCheck.kept;
    if (imgCheck.upgraded) notes.push(`상세 사진 ${imgCheck.upgraded}장을 https 주소로 바꿈`);
    if (imgCheck.dropped.length) notes.push(`상세 사진 ${imgCheck.dropped.length}장 뺌 — ${imgCheck.dropped[0]!.why}`);
    if (!b.claimAck) {
      return Response.json(
        { error: "초안 없이 올리는 수동 등록은 이미지 문구 검사를 할 수 없습니다 — 사진 속 문구(특허·인증·1위·타 쇼핑몰 연락처)를 직접 확인했다는 표시가 필요합니다", field: "imageScan" },
        { status: 400 },
      );
    }
  }

  /**
   * 🔴 대표이미지 — 쿠팡 문서 규격(정사각형 · 3MB 이하 · JPG·PNG · 500~5000px)에 안 맞으면 쿠팡이 받지 않는다 → 막는다.
   *    흰 배경 아님 등 가이드 위반 소지는 note 로만(lib/heroImage.ts). 초안 경로는 검수에서 고른 대표이미지를 보낸다
   *    (예전에는 초안의 대표이미지와 무관하게 도매꾹 썸네일을 보냈다).
   */
  const heroUrl = fromDraft?.heroImage ?? src.heroImage;
  const noticeIssues = noticeProblems(noticeCategory, noticeInputs, [heroUrl, ...gallery].filter((url): url is string => Boolean(url)));
  if (noticeIssues.length) return Response.json({ error: `상품정보고시 확인 필요 — ${noticeIssues.join(" / ")}`, field: "notices" }, { status: 400 });
  const heroCheck = await inspectHero(heroUrl);
  if (heroCheck.problems.length) {
    return Response.json({ error: `대표이미지를 쿠팡이 받지 않습니다 — ${heroCheck.problems.join(" / ")}`, field: "heroImage" }, { status: 400 });
  }
  for (const w of heroCheck.warnings) notes.push(`대표이미지: ${w}`);

  // 구성 안내는 공급처 최신 옵션을 통과한 아이템에서만 만든다. 미리보기 본문의 옵션명은 신뢰하지 않는다.
  const composition = parseSaleComposition(optionPlan?.items ?? [{
    label: optionValues.find((a) => a.attributeTypeName === "색상")?.attributeValueName ?? "",
    units: perSale,
  }]);
  if (!composition.ok) return Response.json({ error: composition.reason, field: "options" }, { status: 400 });
  // 초안에서 병합·이미지 확인한 입력은 보존하고, 검증한 판매 구성만 더해 미리보기와 같은 렌더러를 쓴다.
  /**
   * 🔴 배송·교환·반품·AS 안내의 숫자 — **지금 보내는 값**(무료배송 · 반품 때 첫 배송비 deliveryChargeOnReturn · 반품 배송비 returnCharge ·
   *    출고 소요일 · 반품지 연락처)으로 상세페이지에 적는다. 미리보기는 등록 준비 때 값으로 그렸으니, 그 사이 바뀌었으면 해시가 달라 멈춘다.
   */
  const returnCharge = src.returnFee > 0 ? src.returnFee : shippingBase.outbound;
  const livePolicy = { initialFee: shippingBase.outbound, returnFee: returnCharge, outboundDays: outboundPlan.days, phone: addr.companyContactNumber?.trim() || null };
  const html = buildDetailHtml({
    ...(fromDraft?.input ?? {
      title,
      heroImage: heroUrl,
      detailImages: gallery,
      spec: specIn,
      summary: b.summary,
      highlights: b.highlights,
      supplier: supplierName,
    }),
    saleComposition: composition.value,
    // 초안 경로만 — 옛 수동 등록 화면(/products/new)은 이 숫자 없이 미리보기를 그려 같은 HTML 을 보내야 한다
    ...(fromDraft ? { policy: livePolicy } : {}),
  });

  if (fromDraft || b.previewDigest) {
    const { detailHtmlDigest } = await import("@/lib/draftRender");
    if (detailHtmlDigest(html) !== b.previewDigest) {
      const drift = b.policy && JSON.stringify(b.policy) !== JSON.stringify(livePolicy)
        ? ` (배송·반품 안내 숫자가 바뀜: 미리보기 ${JSON.stringify(b.policy)} → 지금 ${JSON.stringify(livePolicy)})`
        : "";
      return Response.json({ error: `최종 상세페이지가 확인한 미리보기와 달라졌습니다${drift} — 등록 정보를 다시 불러온 뒤 상세페이지를 확인하십시오`, field: "preview" }, { status: 409 });
    }
  }

  /**
   * 쿠팡 추가 이미지(DETAIL, 문서상 최대 9장) — 초안 사진 안에서만, 대표이미지와 같은 쿠팡 규격 검사(lib/heroImage.ts inspectHero)를 통과한 것만.
   * 🔴 공급사 상세 사진은 대개 세로로 긴 그림이라 규격(정사각형)에 안 맞는다 — 하나라도 어긋난 사진을 보내면 등록 전체가 거절될 수 있어 빼고 알린다.
   */
  const extraImages: string[] = [];
  if (fromDraft && Array.isArray(b.extraImages) && b.extraImages.length) {
    const { MAX_EXTRA_IMAGES } = await import("@/ui/src/lib/api/contract/registration");
    const pool = new Set(fromDraft.imagePool);
    const asked = [...new Set(b.extraImages.filter((u): u is string => typeof u === "string" && HTTP_URL.test(u) && u !== heroUrl))];
    const outside = asked.filter((u) => !pool.has(u));
    if (outside.length) {
      return Response.json({ error: `상세페이지에 실리지 않은 사진은 쿠팡 추가 이미지로 보낼 수 없습니다(이미지 문구 검사·사용권 미확인) — ${outside.length}장`, field: "extraImages" }, { status: 400 });
    }
    const checked = await Promise.all(asked.slice(0, MAX_EXTRA_IMAGES).map(async (u) => ({ u, r: await inspectHero(u) })));
    for (const { u, r } of checked) {
      if (r.problems.length === 0) extraImages.push(r.url || u);
      else notes.push(`추가 이미지 1장 뺌 — ${r.problems[0]}`);
    }
    if (asked.length > MAX_EXTRA_IMAGES) notes.push(`추가 이미지 ${asked.length - MAX_EXTRA_IMAGES}장은 쿠팡 한도(${MAX_EXTRA_IMAGES}장)를 넘어 뺌`);
  }

  // 쿠팡 검색어(items[].searchTags) — seo 조각을 쿠팡 규칙(20자 · 20개 · 허용 특수문자)으로 맞춘다. 예전에는 화면에 "등록용"이라 써 놓고 보내지 않았다
  const { searchTagsForCoupang } = await import("@/ui/src/lib/api/contract/registration");
  const tagPlan = searchTagsForCoupang(fromDraft?.searchTags ?? []);
  if (tagPlan.dropped.length) notes.push(`검색어 ${tagPlan.dropped.length}개 뺌 — ${tagPlan.dropped.slice(0, 3).join(", ")}`);
  // 제조사(쿠팡 manufacture) — 실제 회사 이름일 때만. 문서: 모르면 브랜드와 같은 값을 넣을 수 있다
  const manufacture = isRealMaker(specIn.maker) ? specIn.maker!.trim() : isRealSpecValue(specIn.brand) ? specIn.brand!.trim() : null;
  const generalProductName = (b.generalProductName ?? "").replace(/\s+/g, " ").trim().slice(0, 100);

  // 필수 구매옵션 — 화면에서 받은 값을 규격대로 맞춘 것(optionValues)을 전부 싣는다. 비면 MOTA_V2(노출제한)가 된다.
  //    옵션 등록이면 아이템마다 옵션 값(optionPlan.items[].attributes)을 뒤에 더 붙인다.
  // 🔴 모델명은 items[].modelNo 로 늘 간다. 구매옵션 '모델명/품번'은 **카테고리 메타에 그 칸이 있을 때만** 싣는다 —
  //    메타에 없는 이름을 구매옵션으로 보내는 것은 쿠팡 문서(옵션명은 카테고리 메타와 일치)에 어긋난다(2026-10-10 실패 카테고리 3곳 모두 그 칸이 없었다).
  const modelMeta = metaByName.get("모델명/품번");
  const attributes = [...(modelMeta ? [attributeEntry("모델명/품번", specIn.modelNo, modelMeta)] : []), ...optionValues];

  /**
   * 방식별 쿠팡 칸(ui/src/lib/api/contract/overseas.ts coupangModeFields — 상품 생성 문서 2026-10-10):
   *   구매대행 = AGENT_BUY · OVERSEAS_PURCHASED · pccNeeded "true" · 사입·국내 = SEQUENCIAL · NOT_OVERSEAS_PURCHASED · false.
   * 판매자 상품코드 — 국내 DOMEGGOOK-… · 해외 OVS-{P|S}-{플랫폼}-{상품ID}[@N](주문 발주 안내가 이 코드로 매입처를 안다).
   * 🔴 구매대행 1인 구매 한도(maximumBuyForPerson · 기간 1일) = 소액면세 한도 안 개수 ÷ 한 건 개수 — 같은 날 같은 구매자의 합산 과세(수입통관고시 §68)를
   *    한 상품 안에서는 넘지 않게. 쿠팡 판매 가능 수량(maximumBuyCount)과 다른 칸이다. 관부가세 포함 판매(taxBearer seller)면 한도를 두지 않는다.
   */
  const modeFields = coupangModeFields(mode);
  let maximumBuyForPerson = 0;
  if (overseas) {
    const lim = proxyBuyLimit(overseas, perSale);
    if (!lim.ok) return Response.json({ error: lim.reason, field: "overseas" }, { status: 400 });
    maximumBuyForPerson = lim.limit;
    if (lim.note) notes.push(lim.note);
  }
  const vendorSkuOf = (key: string | null, units: number | null): string | null => {
    if (mode === "domestic") return `DOMEGGOOK-${b.no}${key ? `-${key}` : ""}${units != null ? `@${units}` : ""}`;
    const r = overseasVendorSku(mode, overseas!.platform, overseas!.itemId, units);
    return r.ok ? r.sku : null;
  };
  const basePlan = mode === "domestic" ? ({ ok: true, sku: `DOMEGGOOK-${b.no}` } as const) : overseasVendorSku(mode, overseas!.platform, overseas!.itemId);
  if (!basePlan.ok) return Response.json({ error: basePlan.reason, field: "overseas" }, { status: 400 });
  const baseSku = basePlan.sku;

  // 🔴 같은 도매 상품이 이미 쿠팡에 있나 — 판매자 상품코드로 쿠팡에서 찾는다(이 앱 장부 밖에서 올린 것·장부가 놓친 것까지).
  //    삭제된 것은 빼고, 있으면 다시 올리지 않는다(같은 상품 두 번 = 쿠팡 중복 등록 위반). 조회 실패는 막지 않고 사유만(장부 중복 검사는 위에서 한다).
  {
    const { fetchProductsBySku } = await import("@/lib/coupangOps");
    const probe = optionPlan?.items[0] ? (vendorSkuOf(optionPlan.items[0].key || null, optionPlan.bundle ? optionPlan.items[0].units : null) ?? baseSku) : baseSku;
    const found = await fetchProductsBySku(probe);
    if (found.ok) {
      const live = found.data.filter((x) => !x.statusName || !/삭제|DELETED/i.test(x.statusName));
      if (live.length) {
        return Response.json(
          { error: `같은 도매 상품이 이미 쿠팡에 있습니다(판매자 상품코드 ${probe}) — ${live.map((x) => `${x.sellerProductId} ${x.statusName ?? "상태 모름"}`).join(", ")}. 다시 올리지 않습니다 — 그 상품의 가격·판매 상태를 고치십시오`, field: "duplicate" },
          { status: 409 },
        );
      }
    } else {
      notes.push(`쿠팡 중복 등록 확인(판매자 상품코드 ${probe})을 하지 못했습니다 — ${found.reason}`);
    }
  }

  // 아이템 공통 필드 — 옵션 등록이어도 아이템마다 같다(대표이미지는 쿠팡 문서상 아이템마다 필수)
  const sharedItem = {
    maximumBuyForPerson,
    maximumBuyForPersonPeriod: 1,
    outboundShippingTimeDay: outboundPlan.days,
    // 단위가격(개당 가격) 표시용 구성 개수 — 구매옵션 수량과 같다(쿠팡 문서: 단일 단위면 1)
    unitCount: perSale,
    // 연령 확인 대상(AGE — 성인용품·레이저 등)은 19세 이상 판매로 올린다(쿠팡 문서 adultOnly: ADULT_ONLY · EVERYONE)
    adultOnly: adultHit ? "ADULT_ONLY" : "EVERYONE",
    taxType: "TAX",
    parallelImported: "NOT_PARALLEL_IMPORTED",
    overseasPurchased: modeFields.overseasPurchased,
    pccNeeded: modeFields.pccNeeded,
    externalVendorSku: baseSku,
    emptyBarcode: true,
    emptyBarcodeReason: "바코드 없음",
    modelNo: specIn.modelNo,
    certifications,
    // 🔴 반드시 thumb.original — 리스트 썸네일(150px)은 최소요건 미달로 반려된다
    images: [
      { imageOrder: 0, imageType: "REPRESENTATION", vendorPath: heroUrl },
      // 쿠팡 '추가 이미지' — 규격을 통과한 초안 사진(위 extraImages)
      ...extraImages.map((u, i) => ({ imageOrder: i + 1, imageType: "DETAIL", vendorPath: u })),
    ],
    ...(tagPlan.tags.length ? { searchTags: tagPlan.tags } : {}),
    contents: [
      { contentsType: "HTML", contentDetails: [{ content: html, detailType: "TEXT" }] },
    ],
    notices,
  };
  const items = optionPlan
    ? optionPlan.items.map((o) => ({
        // 아이템 이름 = 도매꾹 조합 이름(아이템마다 겹치지 않는다 — buildOptionItems 가 확인)
        itemName: o.itemName,
        originalPrice: o.salePrice,
        salePrice: o.salePrice,
        // 옵션 재고를 한 건 개수로 나눈 만큼만 팔 수 있다
        maximumBuyCount: o.maximumBuyCount,
        ...sharedItem,
        // 묶음이면 단위가격(개당 가격) 구성 개수도 그 묶음 수
        unitCount: o.units,
        // 아이템마다 다른 판매자 상품코드 — 도매꾹 조합 키(옵션 없는 묶음은 생략)와 묶음 개수(@N)를 붙인다.
        //    주문 화면 발주 안내(app/api/v2/_lib/orders.ts purchaseOf)가 이 코드로 도매 상품·옵션·발주 개수를 안다.
        externalVendorSku: vendorSkuOf(o.key || null, optionPlan.bundle ? o.units : null) ?? baseSku,
        attributes: [...attributes, ...o.attributes],
      }))
    : [
        {
          // 아이템 이름 = 보내는 구성 — 구매옵션 색상(값 하나로 맞춘 것), 없으면 개수. 사양의 색상 목록("블루, 화이트, …")은 한 아이템 이름이 아니다
          itemName: optionValues.find((a) => a.attributeTypeName === "색상")?.attributeValueName ?? `${perSale}개`,
          originalPrice: b.sellPrice,
          salePrice: b.sellPrice,
          // 한 건에 perSale 개를 보낸다 — 도매 재고를 그 개수로 나눈 만큼만 팔 수 있다
          maximumBuyCount: Math.min(Math.floor(src.inventory / perSale), 999),
          ...sharedItem,
          attributes,
        },
      ];

  // --- 페이로드 --------------------------------------------------------------
  const payload = {
    displayCategoryCode: b.categoryCode,
    sellerProductName: title.slice(0, 100),
    vendorId,
    saleStartedAt: new Date().toISOString().slice(0, 19),
    saleEndedAt: "2099-12-31T23:59:59",
    displayProductName: title.slice(0, 100),
    // 브랜드가 없으면 싣지 않는다(쿠팡 문서상 선택 항목). 예전 기본값 "노브랜드"는 실제 등록 상표(이마트 PB)와 같은 이름이었다.
    ...(specIn.brand?.trim() && isRealSpecValue(specIn.brand) ? { brand: specIn.brand.trim() } : {}),
    // 제조사·상품군 이름 — 쿠팡 상품 생성 문서의 manufacture · generalProductName(둘 다 선택 항목). 모르면 싣지 않는다
    ...(manufacture ? { manufacture } : {}),
    ...(generalProductName ? { generalProductName } : {}),
    deliveryMethod: modeFields.deliveryMethod,
    deliveryCompanyCode: "CJGLS",
    // 🔴 무료배송(대표님 2026-10-01 "(라)") — 판매가에 공급사 배송비가 이미 들어 있다(lib/margin.ts 가 셀러 부담으로 뺀다).
    //    예전에는 고객에게 배송비를 또 받았다(NOT_FREE) — 같은 배송비를 두 번 받아 가격이 3,000원 비싸 보였다.
    // 공급사 착불 표기도 고객에게 전가하지 않는다. 발주 시 선불 선택 비용을 판매원가에 포함한다(CP-30).
    deliveryChargeType: "FREE",
    deliveryCharge: 0,
    freeShipOverAmount: 0,
    // 무료배송 상품 반품 때 고객이 내는 첫 배송비 — 실제로 낸 공급사 배송비
    deliveryChargeOnReturn: shippingBase.outbound,
    remoteAreaDeliverable: "N",
    unionDeliveryType: "NOT_UNION_DELIVERY",
    returnCenterCode: ret.returnCenterCode,
    returnChargeName: ret.shippingPlaceName ?? "반품지",
    companyContactNumber: addr.companyContactNumber ?? "",
    returnZipCode: addr.returnZipCode ?? "",
    returnAddress: addr.returnAddress ?? "",
    returnAddressDetail: addr.returnAddressDetail ?? "",
    // 반품 배송비(편도) — 공급사가 정한 반품비가 있으면 그것(예전에는 출고 배송비를 그대로 넣었다)
    returnCharge,
    outboundShippingPlaceCode: outbound.outboundShippingPlaceCode,
    vendorUserId,
    requested: Boolean(b.requestApproval),
    items,
  };

  // 🔴 되돌리기 어려운 쿠팡 쓰기다 — 누가·무엇을·어떤 근거로 올렸는지 다른 쓰기 호출과 같은 장부에 남긴다.
  //    "등록된 상품이 어떻게 등록됐는지"(대표님 2026-09-22)를 되찾는 유일한 기록이다.
  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);
  const logBase = {
    action: "product-create",
    worker,
    target: mode === "domestic" ? String(b.no) : baseSku,
    before: {
      sourcingMode: mode,
      ...(overseas ? { overseas: { platform: overseas.platform, itemId: overseas.itemId, url: overseas.url, deliveryMethod: modeFields.deliveryMethod, pccNeeded: modeFields.pccNeeded, maximumBuyForPerson, imageRightsAck: b.imageRightsAck === true } } : {}),
      market, title, supplierTitle, legalAck: [...acked], trademarkAck: tmAcked, trademarkLevel: trademark.level, certExemptReason: certExemptReason || null, claimAck: Boolean(b.claimAck), sellPrice: b.sellPrice, costPrice, unitsPerSale: perSale, shippingFee, categoryCode: b.categoryCode, draftId: b.draftId ?? null, requestApproval: Boolean(b.requestApproval),
      itemCount: items.length,
      // 옵션 등록이면 고른 도매꾹 조합 키(아이템 순서) — 옵션 없이 올리면 null
      // 옵션마다 실제로 보낸 값(키·이름·판매가) — before.sellPrice(기본 판매가)는 옵션 등록에서 쿠팡에 가지 않는다
      optionItems: optionPlan ? optionPlan.items.map((o) => ({ key: o.key, label: o.label, salePrice: o.salePrice, units: o.units })) : null,
      bundle: optionPlan?.bundle ?? false,
      shippingPlans,
      deliveryChargeType: payload.deliveryChargeType,
      // 2026-10-10 이후 — 새로 싣는 칸이 실제로 무엇이었는지(쿠팡 거절 사유 대조용)
      searchTags: tagPlan.tags,
      extraImages: extraImages.length,
      manufacture,
      generalProductName: generalProductName || null,
      attributes: items.map((it) => it.attributes),
    },
  } as const;
  appendApprovalLog({ ...logBase, at: new Date().toISOString(), result: "attempt" });

  let res = await coupangWrite<{ data?: number | string }>(
    "POST",
    "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products",
    payload,
  );
  // 🔴 쿠팡 브랜드 목록에 없는 브랜드명(공급사 자체 브랜드 등)이면 쿠팡이 "브랜드 ID가 필요합니다"로 거절한다(실측 2026-10-20 RIYE).
  //    브랜드는 선택 항목이라 빼고 한 번만 다시 보낸다 — 제조자(manufacture)는 그대로 남는다. 상품은 첫 요청에서 생기지 않았다(거절 응답).
  if (!res.ok && "brand" in payload && /브랜드\s*ID/.test(res.reason)) {
    const dropped = (payload as { brand?: string }).brand;
    delete (payload as { brand?: string }).brand;
    appendApprovalLog({ ...logBase, at: new Date().toISOString(), result: "fail", reason: `${res.reason} → 브랜드 '${dropped}' 빼고 다시 보냄` });
    res = await coupangWrite<{ data?: number | string }>("POST", "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products", payload);
    if (res.ok) notes.push(`브랜드 '${dropped}'는 쿠팡 브랜드 목록에 없어 브랜드 칸을 비우고 등록했습니다(제조자는 그대로)`);
  }
  if (!res.ok) {
    appendApprovalLog({ ...logBase, at: new Date().toISOString(), result: "fail", reason: res.reason });
    return Response.json({ error: res.reason, status: res.status, payload }, { status: 502 });
  }
  const sellerProductId = res.data?.data != null ? String(res.data.data) : null;
  appendApprovalLog({
    ...logBase,
    at: new Date().toISOString(),
    result: "ok",
    extra: { sellerProductId },
  });

  // 🔴 품절 감시 워처가 읽을 장부에 기록한다 — 내 상품 ↔ 도매꾹 원상품 연결.
  //    이게 없으면 원상품이 품절돼도 앱이 알 수 없다(위탁 1번 사망원인, 레포트 §4-1).
  let listingSaved: string | null = null;
  // 🔴 원가 장부(costs.json) — 가격 하한 경보·주문 실마진이 이 값으로 판정된다.
  //    등록만 하고 원가를 안 쓰면 그 체인이 통째로 "판정 불가"가 된다.
  let costSaved: string | null = null;
  if (!sellerProductId) {
    const reason = `등록 응답에서 상품ID를 찾지 못해 장부에 기록하지 못했습니다(응답 키: ${topKeys(res.data).join(", ") || "없음"})`;
    listingSaved = reason;
    costSaved = reason;
  } else {
    try {
      addListing({
        coupang_product_id: sellerProductId,
        // 해외는 도매꾹 번호가 없다 — 감시(lib/watch.ts)는 dome_no 없는 줄을 건너뛴다. 발주 안내는 source* 와 상품코드로 매입처를 찾는다
        dome_no: mode === "domestic" ? String(b.no) : "",
        market: mode === "domestic" ? market : mode,
        name: title,
        ...(b.draftId ? { draftId: b.draftId } : {}),
        ...(overseas ? { sourcingMode: mode, sourcePlatform: overseas.platform, sourceItemId: overseas.itemId, ...(overseas.url ? { sourceUrl: overseas.url } : {}) } : {}),
        // 감시(lib/watch.ts)의 price_up 판정 기준가 — 등록 시점 원가를 함께 남긴다(원가 미확인이면 싣지 않는다 — 아래 costWarning)
        //    기준가를 잰 원가 기준도 함께 — 감시가 같은 기준(purchaseCost)으로 현재 원가를 잰다
        ...(costPrice != null && mode === "domestic" ? { supplyPrice: costPrice, supplyPriceBasis: "purchaseCost" as const } : {}),
        shipFee: shippingFee,
        // 발주 수량 = 쿠팡 주문 수량 × 한 건에 보내는 개수(주문 화면 발주 안내 — app/api/v2/_lib/orders.ts purchaseOf)
        unitsPerSale: perSale,
        // 옵션 등록이면 도매꾹 조합 키 ↔ 쿠팡 아이템 이름 연결(생성 응답에 vendorItemId 가 없어 itemName 으로 잇는다)
        ...(optionPlan ? { options: optionPlan.items.map((o) => ({ key: o.key, label: o.label, itemName: o.itemName, addPrice: o.addPrice })) } : {}),
      });
    } catch (e) {
      // 등록은 성공했는데 장부만 실패한 경우 — 조용히 넘기지 않는다
      listingSaved = `감시 장부 기록 실패 — ${e instanceof Error ? e.message : String(e)}`;
    }
    if (!bought.ok) {
      // 틀린 원가(다른 시장 가격·0원)를 장부에 쓰면 가격 하한 경보·주문 실마진이 거짓이 된다 — 쓰지 않고 사유를 돌려준다
      costSaved = `원가 장부 기록 안 함 — ${bought.reason} · 감시의 매입가 인상 경보도 기준가가 없어 돌지 않습니다`;
    } else {
      try {
        // 고객 무료배송: 사입 입고비 배분 + 고객 출고비, 위탁 공급처 배송비도 판매자 원가다.
        // 🔴 장부는 상품 단위 한 값 — 옵션 등록이면 buildOptionItems 가 낸 값(옵션 원가가 다르면 가장 비싼 옵션 기준)
        const ledgerCost = optionPlan?.ledgerCost ?? bought.cost * perSale;
        if (optionPlan?.costVaries) {
          costSaved = `옵션별 원가가 달라 가장 비싼 옵션 기준(한 건 ${ledgerCost.toLocaleString("ko-KR")}원)으로 원가 장부에 썼습니다 — 싼 옵션 주문의 실마진은 장부보다 큽니다`;
        }
        if (new Set(shippingPlans.map((plan) => plan.fee)).size > 1) {
          costSaved = [costSaved, `구성별 배송비가 달라 최대 ${shippingFee.toLocaleString("ko-KR")}원으로 원가 장부에 썼습니다`].filter(Boolean).join(" · ");
        }
        writeCost(sellerProductId, {
          cost: ledgerCost,
          shipping: shippingFee,
          name: title,
        });
      } catch (e) {
        costSaved = `원가 장부 기록 실패 — ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  const baseNote = b.requestApproval
    ? "승인요청까지 전송됐습니다. 승인되면 실제 판매에 노출됩니다."
    : "임시저장됐습니다. 승인요청은 가지 않았습니다.";

  return Response.json({
    ok: true,
    sellerProductId,
    // 쿠팡에 보낸 아이템(옵션) 수 — 옵션 없이 올리면 1
    itemCount: items.length,
    listingWarning: listingSaved,
    costWarning: costSaved,
    requested: Boolean(b.requestApproval),
    notes,
    note: [baseNote, ...notes].join(" · "),
  });
}
