import { supplyDetail, detailImages } from "@/lib/domeggook";
import { buildDetailHtml, pickDetailImages, type DetailPageInput, type ProductSpec } from "@/lib/detailPage";
import { coupangGet, coupangWrite } from "@/lib/coupang";
import { addListing } from "@/lib/listings";
import { appendApprovalLog } from "@/lib/approvalsLog";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";
import { cookies } from "next/headers";
import { writeCost } from "@/lib/costs";
import { buildOptionItems, commonAttributeValues, unitsPerSale, type AttributeMeta } from "@/lib/coupangAttributes";
import { env } from "@/lib/env";
import { purchaseCost } from "@/lib/margin";
import { readSettings } from "@/lib/settings";
import { shippingCostForSale } from "@/lib/supplyCompare";
import { isBlocked, judge as legalJudge } from "@/lib/legalGate";
import { CERT_EXEMPT_MIN, suggestTitle, titleProblems } from "@/ui/src/lib/api/contract/listingRules";
import { checkDetailImages, inspectHero } from "@/lib/heroImage";
import { readScan, scanGate } from "@/lib/imageClaims";
import { outboundDays, vacationStop } from "@/lib/shippingLead";
import { certificationOptions, certificationProblem, noticeProblems, noticeSuggestion, type NoticeInput } from "@/ui/src/lib/api/contract/productNotices";
import { parseSaleComposition } from "@/ui/src/lib/api/contract/saleComposition";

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
  }
  // --- 재료 수집 -------------------------------------------------------------
  // ⚠️ 자기 상품번호로 다시 검색(searchSupply)하지 않는다 — 제목·배송비는 상세가 이미 준다
  //    (lib/domeggook.ts:264-265). 불필요한 단일 실패점이었다.
  // 초안 렌더(위탁 고지의 공급사 이름)가 상세를 쓰므로 초안보다 먼저 읽는다.
  const market = b.market === "dome" ? ("dome" as const) : ("supply" as const);
  const detail = await supplyDetail(b.no, market);
  if (!detail.ok) return Response.json({ error: detail.reason }, { status: 502 });
  const supplierName = detail.data.supplierCompany?.name ?? null;
  if (!supplierName) notes.push("공급사 사업자명을 받지 못해 위탁 고지에 '공급사'로만 적었습니다(개인 정회원 공급사)");
  // 🔴 공급사 휴가 중 — 그 기간 주문은 출고되지 않는다(출고 지연 → 판매자 점수·직권 환불). 예정이면 경고만.
  const vacation = vacationStop(detail.data.vacation);
  if (vacation?.block) return Response.json({ error: vacation.reason, field: "vacation" }, { status: 409 });
  if (vacation) notes.push(vacation.reason);
  // 🔴 출고 소요일 — 공급사 실제 발송 속도(준비기간·평균 발송일) + 위탁 발주 하루(lib/shippingLead.ts). 예전에는 2일 고정이었다.
  const outboundPlan = outboundDays(detail.data.shipSpeed);
  notes.push(`출고 소요일 ${outboundPlan.days}일 — ${outboundPlan.basis}`);
  if (outboundPlan.warning) notes.push(outboundPlan.warning);

  if (b.draftId) {
    const { DatabaseSync } = await import("node:sqlite");
    const { dataPath } = await import("@/lib/paths");
    const { readDraft } = await import("@/lib/productDraft");
    const { renderDraft } = await import("@/lib/draftRender");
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
  if (!specIn?.modelNo) {
    return Response.json(
      { error: "모델명이 없습니다. 쿠팡 필수 항목이라 등록할 수 없습니다." },
      { status: 400 },
    );
  }

  const supplierTitle = detail.data.title;
  /**
   * 🔴 쿠팡 상품명 — 도매 원문("[도매라인]최저가*…")을 그대로 보내지 않는다. 사람이 확인·수정한 제목, 없으면 규칙 제안.
   *    어느 쪽이든 쿠팡 규칙(listingRules titleProblems)에 남은 문제가 있으면 거절한다 — 노출 중지 ~ 영구 이용 제한 사유다.
   */
  const title = fromDraft?.title ?? (b.title?.trim() || suggestTitle(supplierTitle).title);
  const titleIssues = titleProblems(title);
  if (titleIssues.length) {
    return Response.json({ error: `상품명이 쿠팡 규칙에 맞지 않습니다 — ${titleIssues.join(" / ")}`, field: "title" }, { status: 400 });
  }
  const outboundShippingFee = readSettings().outboundShippingFee;
  const shippingBase = shippingCostForSale(detail.data, market, outboundShippingFee);
  if (!shippingBase.ok) return Response.json({ error: shippingBase.reason, field: "shipping" }, { status: 400 });
  // 원가 = lib/margin.ts purchaseCost(해당 시장·최소 주문 수량의 상세 공급가) — 초안·SKU 화면·등록 준비와 같은 함수.
  //    원가 장부·감시 기준가에만 쓴다(쿠팡으로 보내는 본문에는 안 들어간다). 못 정하면 null — 장부에 틀린 원가를 쓰지 않고 사유를 남긴다.
  const bought = purchaseCost(detail.data, market);
  const costPrice = bought.ok ? bought.cost : null;

  // 🔴 품절 상품은 등록하지 않는다. 재고 0 을 1 로 올려 구매 가능 상태로 만들면
  //    주문을 받고도 보낼 물건이 없다(위탁 1번 사망원인, 레포트 §4-1).
  if (!(detail.data.inventory > 0)) {
    return Response.json(
      {
        error: `품절 상품입니다 — 도매꾹 재고 ${detail.data.inventory}개. 구매 가능 상태로 등록할 수 없습니다.`,
        field: "inventory",
      },
      { status: 400 },
    );
  }
  // 도매꾹 공식 getItemView의 desc.license.usable=false는 다른 마켓에서 상세이미지를
  // 사용할 수 없다는 뜻이다. 등록 화면을 우회해도 공급사 이미지를 전송하지 못하게 막는다.
  if (!detail.data.imageReusable) {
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
  const resaleMinimum = detail.data.resaleMinimum > 0 ? detail.data.resaleMinimum : null;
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
  const legal = legalJudge({
    // 법무 판정은 도매 원문으로 — 다듬은 제목에서 빠진 말에 걸리는 규칙을 놓치지 않게
    name: supplierTitle,
    categoryPath: detail.data.categoryPath,
    origin: detail.data.countryName,
    keyword: fromDraft?.keyword ?? null,
  });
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
   */
  const ackable = legal.hits.filter((h) => h.level === "GATE" || h.level === "CERT" || h.level === "AGE");
  const acked = new Set((Array.isArray(b.legalAck) ? b.legalAck : []).filter((x): x is string => typeof x === "string"));
  const unacked = ackable.filter((h) => !acked.has(h.id));
  if (unacked.length) {
    return Response.json(
      {
        error: `법무 확인이 필요합니다 — ${unacked.map((h) => `${h.label}(${h.matchedOn}) — ${h.action}`).join(" / ")} · 항목마다 확인했다고 표시해야 등록합니다`,
        field: "legalAck",
        hits: unacked.map((h) => h.id),
      },
      { status: 400 },
    );
  }
  if (ackable.length) notes.push(`법무 확인 ${ackable.length}건을 사람이 확인하고 등록: ${ackable.map((h) => h.label).join(", ")}`);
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
  if (detail.data.inventory < perSale) {
    return Response.json(
      { error: `도매 재고 ${detail.data.inventory}개 < 한 건에 보내는 수량 ${perSale}개 — 한 건도 보낼 수 없습니다`, field: "attributes" },
      { status: 400 },
    );
  }

  // 🔴 옵션 등록 — 지금 읽은 도매꾹 옵션으로 고른 키·재고·판매 가능·숨김·재판매가·아이템 이름·값 규격을 본다(lib/coupangAttributes.ts buildOptionItems)
  let optionPlan: Extract<ReturnType<typeof buildOptionItems>, { ok: true }> | null = null;
  if (b.options || b.bundles?.length) {
    const built = buildOptionItems({
      options: detail.data.options,
      optionsError: detail.data.optionsError,
      picks: b.options ? b.options.items : b.bundles!.map((x) => ({ key: "", label: "", sellPrice: x.sellPrice, units: x.units })),
      setAttributes: b.options?.setAttributes ?? [],
      metaByName,
      perSale,
      resaleMinimum,
      baseCost: costPrice,
      inventory: detail.data.inventory,
    });
    if (!built.ok) return Response.json({ error: built.reason, field: "options" }, { status: 400 });
    optionPlan = built;
  } else if (detail.data.options) {
    // 옛 화면·수동 경로 호환 — 막지 않고 한 아이템으로 올리되, 구매자가 옵션을 못 고른다는 사실을 숨기지 않는다
    notes.push(`매입처 옵션 ${detail.data.options.items.length}개 중 하나만 올림 — 구매자가 옵션(${detail.data.options.sets.map((s) => s.name).join(" · ")})을 고를 수 없습니다. 옵션 등록은 새 등록 화면에서 옵션을 고르십시오`);
  } else if (detail.data.optionsError) {
    notes.push(`${detail.data.optionsError} — 옵션 상품인지 확인하지 못한 채 한 아이템으로 올림`);
  }

  // 판매하는 각 구성 수량으로 배송비를 확인한다. 사입 입고비 배분·고객 출고비도 같은 공통 계산이다.
  const shippingPlans: { units: number; fee: number; note: string }[] = [];
  for (const units of new Set(optionPlan?.items.map((item) => item.units) ?? [perSale])) {
    const plan = shippingCostForSale(detail.data, market, outboundShippingFee, units);
    if (!plan.ok) return Response.json({ error: `${units}개 구성: ${plan.reason}`, field: "shipping" }, { status: 400 });
    shippingPlans.push({ units, fee: plan.fee, note: plan.note });
  }
  const shippingFee = Math.max(...shippingPlans.map((plan) => plan.fee));
  notes.push(...shippingPlans.map((plan) => plan.note));
  if (detail.data.shippingBearer === "C") notes.push("고객 무료배송 — 공급처 발주 시 선불 선택 또는 판매자 배송비 정산이 필요합니다");

  // ── 🔴 등록 법무 검증 (SOURCING-REPORT §7 P2-6) ──────────────────────────
  //    화면에서 막아도 서버가 다시 막는다 — 여기가 최종 게이트다.
  const PLACEHOLDER = /상세\s*페이지\s*참조|상세정보\s*별도\s*표시|별도\s*표기|해당\s*없음/;

  // ① 인증/허가에 "상세페이지 참조"류 금지 — 상품정보제공고시 Ⅳ.2 위반
  if (specIn.kcCert && PLACEHOLDER.test(specIn.kcCert)) {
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
  if (certHit && certifications[0]!.certificationType === "NOT_REQUIRED") {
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
    content: noticeSuggestion(field.name, { title, spec: specIn, certification: certType === "NOT_REQUIRED" ? "인증대상 아님" : (certCode || selectedCert?.label || ""), contact: addr.companyContactNumber }),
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
  const heroUrl = fromDraft?.heroImage ?? detail.data.thumbOriginal;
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
  });

  if (fromDraft || b.previewDigest) {
    const { detailHtmlDigest } = await import("@/lib/draftRender");
    if (detailHtmlDigest(html) !== b.previewDigest) {
      return Response.json({ error: "최종 상세페이지가 확인한 미리보기와 달라졌습니다 — 등록 정보를 다시 불러온 뒤 상세페이지를 확인하십시오", field: "preview" }, { status: 409 });
    }
  }

  // 필수 구매옵션 — 화면에서 받은 값을 규격대로 맞춘 것(optionValues)을 전부 싣는다. 비면 MOTA_V2(노출제한)가 된다.
  //    옵션 등록이면 아이템마다 옵션 값(optionPlan.items[].attributes)을 뒤에 더 붙인다.
  const attributes = [{ attributeTypeName: "모델명/품번", attributeValueName: specIn.modelNo }, ...optionValues];

  // 아이템 공통 필드 — 옵션 등록이어도 아이템마다 같다(대표이미지는 쿠팡 문서상 아이템마다 필수)
  const sharedItem = {
    maximumBuyForPerson: 0,
    maximumBuyForPersonPeriod: 1,
    outboundShippingTimeDay: outboundPlan.days,
    // 단위가격(개당 가격) 표시용 구성 개수 — 구매옵션 수량과 같다(쿠팡 문서: 단일 단위면 1)
    unitCount: perSale,
    // 연령 확인 대상(AGE — 성인용품·레이저 등)은 19세 이상 판매로 올린다(쿠팡 문서 adultOnly: ADULT_ONLY · EVERYONE)
    adultOnly: adultHit ? "ADULT_ONLY" : "EVERYONE",
    taxType: "TAX",
    parallelImported: "NOT_PARALLEL_IMPORTED",
    overseasPurchased: "NOT_OVERSEAS_PURCHASED",
    pccNeeded: false,
    externalVendorSku: `DOMEGGOOK-${b.no}`,
    emptyBarcode: true,
    emptyBarcodeReason: "바코드 없음",
    modelNo: specIn.modelNo,
    certifications,
    // 🔴 반드시 thumb.original — 리스트 썸네일(150px)은 최소요건 미달로 반려된다
    images: [
      { imageOrder: 0, imageType: "REPRESENTATION", vendorPath: heroUrl },
    ],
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
        externalVendorSku: `DOMEGGOOK-${b.no}${o.key ? `-${o.key}` : ""}${optionPlan.bundle ? `@${o.units}` : ""}`,
        attributes: [...attributes, ...o.attributes],
      }))
    : [
        {
          // 아이템 이름 = 보내는 구성 — 구매옵션 색상(값 하나로 맞춘 것), 없으면 개수. 사양의 색상 목록("블루, 화이트, …")은 한 아이템 이름이 아니다
          itemName: optionValues.find((a) => a.attributeTypeName === "색상")?.attributeValueName ?? `${perSale}개`,
          originalPrice: b.sellPrice,
          salePrice: b.sellPrice,
          // 한 건에 perSale 개를 보낸다 — 도매 재고를 그 개수로 나눈 만큼만 팔 수 있다
          maximumBuyCount: Math.min(Math.floor(detail.data.inventory / perSale), 999),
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
    ...(specIn.brand?.trim() ? { brand: specIn.brand.trim() } : {}),
    deliveryMethod: "SEQUENCIAL",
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
    returnCharge: detail.data.returnShippingFee > 0 ? detail.data.returnShippingFee : shippingBase.outbound,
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
    target: String(b.no),
    before: {
      market, title, supplierTitle, legalAck: [...acked], certExemptReason: certExemptReason || null, claimAck: Boolean(b.claimAck), sellPrice: b.sellPrice, costPrice, unitsPerSale: perSale, shippingFee, categoryCode: b.categoryCode, draftId: b.draftId ?? null, requestApproval: Boolean(b.requestApproval),
      itemCount: items.length,
      // 옵션 등록이면 고른 도매꾹 조합 키(아이템 순서) — 옵션 없이 올리면 null
      // 옵션마다 실제로 보낸 값(키·이름·판매가) — before.sellPrice(기본 판매가)는 옵션 등록에서 쿠팡에 가지 않는다
      optionItems: optionPlan ? optionPlan.items.map((o) => ({ key: o.key, label: o.label, salePrice: o.salePrice, units: o.units })) : null,
      bundle: optionPlan?.bundle ?? false,
      shippingPlans,
      deliveryChargeType: payload.deliveryChargeType,
    },
  } as const;
  appendApprovalLog({ ...logBase, at: new Date().toISOString(), result: "attempt" });

  const res = await coupangWrite<{ data?: number | string }>(
    "POST",
    "/v2/providers/seller_api/apis/api/v1/marketplace/seller-products",
    payload,
  );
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
        dome_no: String(b.no),
        market,
        name: title,
        // 감시(lib/watch.ts)의 price_up 판정 기준가 — 등록 시점 원가를 함께 남긴다(원가 미확인이면 싣지 않는다 — 아래 costWarning)
        //    기준가를 잰 원가 기준도 함께 — 감시가 같은 기준(purchaseCost)으로 현재 원가를 잰다
        ...(costPrice != null ? { supplyPrice: costPrice, supplyPriceBasis: "purchaseCost" as const } : {}),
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
