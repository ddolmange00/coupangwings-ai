import { supplyDetail, detailImages } from "@/lib/domeggook";
import { buildDetailHtml, pickDetailImages, type ProductSpec } from "@/lib/detailPage";
import { coupangGet, coupangWrite } from "@/lib/coupang";
import { addListing } from "@/lib/listings";
import { appendApprovalLog } from "@/lib/approvalsLog";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";
import { cookies } from "next/headers";
import { writeCost } from "@/lib/costs";
import { env } from "@/lib/env";

import { checkOptions, normalizeAttr, type AttrMeta } from "../../../../ui/src/lib/review/attrs.ts";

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
  /** 🔴 true 면 승인요청까지 간다 = 실제 판매 노출. 기본 false(임시저장) */
  requestApproval?: boolean;
  /** 판매 옵션(여러 색상 등) — 줄마다 쿠팡 아이템 하나. 없거나 1줄이면 단품(예전과 같다) */
  options?: { name: string; axisValue?: string; priceDelta?: number }[];
  /** 줄마다 값이 달라지는 필수 구매옵션 이름(예: 색상) */
  axis?: string | null;
  /**
   * 검수를 거친 **초안 id**. 주면 상세페이지·사양·사진을 그 초안에서 가져온다.
   *
   * 🔴 이게 없으면 파이프라인이 끊긴다. 지금까지 이 라우트는 초안을 안 거치고 스스로
   *    상세를 만들었다 — 사람과 AI 가 검수한 내용과 실제로 올라가는 내용이 **다른 것**이었다.
   *    검수의 의미는 "검수한 것이 나간다"에 있다.
   */
  draftId?: string;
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
  attributes?: {
    attributeTypeName?: string;
    required?: string;
    dataType?: string;
    inputType?: string;
    inputValues?: unknown[];
    basicUnit?: string;
    usableUnits?: unknown[];
    exposed?: string;
  }[];
  noticeCategories?: {
    noticeCategoryName: string;
    noticeCategoryDetailNames?: { noticeCategoryDetailName: string }[];
  }[];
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
    html: string;
    heroImage: string | null;
    detailImages: string[];
    spec: ProductSpec;
    summary: string | null;
    overriddenSpec: string[];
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
      const r = renderDraft(draft, {
        spec: b.spec,
        detailImages: b.images,
        summary: b.summary,
        highlights: b.highlights,
      });
      if (r.missing.length) {
        return Response.json({ error: `초안에 없는 것이 있습니다 — ${r.missing.join(" / ")}` }, { status: 409 });
      }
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
        html: r.html,
        heroImage: r.heroImage,
        detailImages: r.detailImages,
        spec: r.spec,
        summary: r.summary,
        overriddenSpec: r.overriddenSpec,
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

  // --- 재료 수집 -------------------------------------------------------------
  // ⚠️ 자기 상품번호로 다시 검색(searchSupply)하지 않는다 — 제목·배송비는 상세가 이미 준다
  //    (lib/domeggook.ts:264-265). 불필요한 단일 실패점이었다.
  const market = b.market === "dome" ? ("dome" as const) : ("supply" as const);
  const detail = await supplyDetail(b.no, market);
  if (!detail.ok) return Response.json({ error: detail.reason }, { status: 502 });
  const title = detail.data.title;
  const shippingFee = detail.data.shippingFee;
  // 매입가는 시장 구분을 따른다 — 위탁=priceSupply, 사입=priceDome (원가 장부·감시 기준가에 쓴다)
  const costPrice = market === "dome" ? detail.data.priceDome : detail.data.priceSupply;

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
  const mandatoryNames = (metaBody?.attributes ?? [])
    .filter((a) => a.required === "MANDATORY" && a.attributeTypeName)
    .map((a) => String(a.attributeTypeName));
  const givenAttrs = new Map(
    (b.attributes ?? [])
      .filter((a) => a?.attributeTypeName)
      .map((a) => [a.attributeTypeName, String(a.attributeValueName ?? "").trim()]),
  );
  // 판매 옵션 줄이 있으면 축(색상 등) 값은 줄마다 들어간다 — 공통 칸이 비어도 빠진 것이 아니다
  const axisFromRows = Boolean(b.axis && (b.options ?? []).some((o) => o?.name?.trim()));
  const missingMandatory = mandatoryNames.filter(
    (name) =>
      !(name === "모델명/품번" ? specIn.modelNo?.trim() : axisFromRows && name === b.axis ? true : givenAttrs.get(name)),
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

  // 🔴 구매옵션 값 규칙 — 쿠팡이 "유효하지 않은 구매 옵션 값 혹은 단위"로 거절하기 전에 여기서 사유와 함께 막는다
  //    (실사고 2026-09-24). 단위 없는 숫자는 기본 단위를 붙이고, 선택지 표기는 쿠팡 것으로 맞춘다 — 규칙은 화면과 한 파일(ui/src/lib/review/attrs.ts).
  const attrMeta = new Map(
    (metaBody?.attributes ?? [])
      .filter((a) => a.attributeTypeName)
      .map((a) => [
        String(a.attributeTypeName),
        {
          name: String(a.attributeTypeName),
          dataType: a.dataType ?? null,
          inputType: a.inputType ?? null,
          inputValues: Array.isArray(a.inputValues) ? a.inputValues.map((x) => String(typeof x === "object" && x ? ((x as { attributeValueName?: unknown }).attributeValueName ?? "") : x)).filter(Boolean) : [],
          basicUnit: a.basicUnit ?? null,
          usableUnits: Array.isArray(a.usableUnits) ? a.usableUnits.map(String) : [],
          exposed: a.exposed ?? null,
        } satisfies AttrMeta,
      ]),
  );
  const normalized = new Map<string, string>();
  for (const [name, value] of givenAttrs) {
    const m = attrMeta.get(name);
    // 옵션 줄이 있으면 축 값은 줄마다 따로 본다(아래 checkOptions) — 공통 칸에서는 빼 둔다
    if (!value || name === "모델명/품번" || (axisFromRows && name === b.axis)) continue;
    if (!m) {
      normalized.set(name, value);
      continue;
    }
    const n = normalizeAttr(m, value);
    if (!n.ok) return Response.json({ error: n.reason, field: "attributes", missing: [name] }, { status: 400 });
    normalized.set(name, n.value);
  }
  // 판매 옵션(여러 줄) — 줄마다 축(색상 등) 값을 같은 규칙으로 본다
  const optionRows = (b.options ?? []).filter((o) => o && typeof o.name === "string" && o.name.trim());
  const axisMeta = b.axis ? (attrMeta.get(b.axis) ?? { name: b.axis }) : null;
  if (optionRows.length > 1 && !axisMeta) {
    return Response.json({ error: "판매 옵션이 여러 줄이면 줄마다 달라지는 항목(예: 색상)을 정해야 합니다", field: "options" }, { status: 400 });
  }
  const optionProblems = checkOptions(axisMeta, optionRows.map((o) => ({ name: o.name.trim(), axisValue: String(o.axisValue ?? ""), priceDelta: Number(o.priceDelta ?? 0) })));
  if (optionProblems.length) return Response.json({ error: optionProblems.join(" / "), field: "options" }, { status: 400 });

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
  const certType = (b.certificationType ?? "").trim();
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
  // 유형을 골랐는데 번호가 없으면 빈 코드가 전송돼 반려 사유가 된다 — 미리 막는다
  if (certType && certType !== "NOT_REQUIRED" && !certCode) {
    return Response.json(
      {
        error: `인증 유형(${certType})을 선택했으면 인증번호(KC 인증번호 칸)를 입력해야 합니다.`,
        field: "kcCert",
      },
      { status: 400 },
    );
  }
  const certifications =
    certType && certType !== "NOT_REQUIRED"
      ? [{ certificationType: certType, certificationCode: certCode }]
      : [{ certificationType: "NOT_REQUIRED", certificationCode: "" }];

  // ⚠️ `??` 가 아니라 `||` 다 — 화면에서 지운 필드는 ""(빈 문자열)로 오므로
  //    `??` 로는 폴백이 걸리지 않고 빈 고시가 그대로 전송된다.
  const noticeValue: Record<string, string> = {
    "품명 및 모델명": `${title.slice(0, 40)} (모델명 ${specIn.modelNo})`,
    "인증/허가 사항": certCode || "인증대상 아님",
    "KC 인증정보": certCode || "인증대상 아님",
    "제조국(원산지)": madeIn,
    제조국: madeIn,
    "제조자(수입자)": specIn.maker?.trim() || "상세페이지 참조",
    "소비자상담 관련 전화번호": addr.companyContactNumber ?? "",
    "A/S 책임자와 전화번호": addr.companyContactNumber ?? "",
    "정격전압, 소비전력": specIn.power?.trim() || "상세페이지 참조",
    "크기,용량,형태": specIn.size?.trim() || "상세페이지 참조",
    크기: specIn.size?.trim() || "상세페이지 참조",
    무게: specIn.weight?.trim() || "상세페이지 참조",
  };
  const notices = (group.noticeCategoryDetailNames ?? []).map((d) => ({
    noticeCategoryName: b.noticeGroup,
    noticeCategoryDetailName: d.noticeCategoryDetailName,
    content: noticeValue[d.noticeCategoryDetailName] ?? "상세페이지 참조",
  }));
  // 폴백으로 나간 항목 수를 센다 — 몇 개가 빈 채로 올라갔는지 침묵하지 않는다
  const fallbackNotices = notices.filter((n) => n.content === "상세페이지 참조").length;
  if (fallbackNotices > 0) {
    notes.push(
      `고시 ${fallbackNotices}개 항목이 '상세페이지 참조'로 전송됨 — Wing에서 보완 권장`,
    );
  }
  const emptyNotices = notices.filter((n) => !n.content.trim());
  if (emptyNotices.length > 0) {
    notes.push(
      `고시 ${emptyNotices.length}개 항목이 빈 값으로 전송됨(${emptyNotices
        .map((n) => n.noticeCategoryDetailName)
        .join(", ")}) — 반품지 연락처 등 원본이 비어 있습니다`,
    );
  }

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

  /**
   * 🔴 **초안이 있으면 초안이 만든 HTML 을 그대로 쓴다.** 여기서 다시 만들면
   *    검수한 것과 올라가는 것이 달라진다 — 검수의 의미가 사라진다.
   *    초안이 없을 때만(수동 등록) 예전처럼 이 자리에서 만든다.
   */
  const html =
    fromDraft?.html ??
    buildDetailHtml({
      title,
      heroImage: detail.data.thumbOriginal,
      detailImages: gallery,
      spec: specIn,
      summary: b.summary,
      highlights: b.highlights,
    });

  // 필수 구매옵션 — 화면에서 받은 값을 전부 싣는다. 비면 MOTA_V2(노출제한)가 된다.
  const attributes = [
    { attributeTypeName: "모델명/품번", attributeValueName: specIn.modelNo },
    ...[...normalized.entries()].map(([attributeTypeName, attributeValueName]) => ({ attributeTypeName, attributeValueName })),
  ];
  // 판매 옵션 → 쿠팡 아이템. 1줄 이하면 예전처럼 단품 하나
  const axisOf = (o: { name: string; axisValue?: string }) => {
    if (!axisMeta) return null;
    const n = normalizeAttr(axisMeta, String(o.axisValue ?? "").trim() || o.name.trim());
    return n.ok ? n.value : o.name.trim();
  };
  const variants =
    optionRows.length > 1
      ? optionRows.map((o) => ({ name: o.name.trim().slice(0, 150), price: b.sellPrice + Math.round(Number(o.priceDelta ?? 0)), axisValue: axisOf(o) }))
      : [{ name: (optionRows[0]?.name.trim() || specIn.color?.trim() || "1개").slice(0, 150), price: b.sellPrice + Math.round(Number(optionRows[0]?.priceDelta ?? 0)), axisValue: optionRows[0] ? axisOf(optionRows[0]) : null }];
  const badPrice = variants.find((v) => !Number.isInteger(v.price) || v.price <= 0);
  if (badPrice) return Response.json({ error: `옵션 "${badPrice.name}" 판매가가 0원 이하입니다 — 추가금을 확인하십시오`, field: "options" }, { status: 400 });

  // --- 페이로드 --------------------------------------------------------------
  const payload = {
    displayCategoryCode: b.categoryCode,
    sellerProductName: title.slice(0, 100),
    vendorId,
    saleStartedAt: new Date().toISOString().slice(0, 19),
    saleEndedAt: "2099-12-31T23:59:59",
    displayProductName: title.slice(0, 100),
    // 브랜드는 화면에서 필수가 아니다 — 비어 오면 여기서 "노브랜드"로 채운다(`??` 는 ""를 못 잡는다)
    brand: specIn.brand?.trim() || "노브랜드",
    deliveryMethod: "SEQUENCIAL",
    deliveryCompanyCode: "CJGLS",
    deliveryChargeType: "NOT_FREE",
    deliveryCharge: shippingFee,
    freeShipOverAmount: 0,
    deliveryChargeOnReturn: shippingFee,
    remoteAreaDeliverable: "N",
    unionDeliveryType: "NOT_UNION_DELIVERY",
    returnCenterCode: ret.returnCenterCode,
    returnChargeName: ret.shippingPlaceName ?? "반품지",
    companyContactNumber: addr.companyContactNumber ?? "",
    returnZipCode: addr.returnZipCode ?? "",
    returnAddress: addr.returnAddress ?? "",
    returnAddressDetail: addr.returnAddressDetail ?? "",
    returnCharge: shippingFee,
    outboundShippingPlaceCode: outbound.outboundShippingPlaceCode,
    vendorUserId,
    requested: Boolean(b.requestApproval),
    items: variants.map((v) => ({
        itemName: v.name,
        originalPrice: v.price,
        salePrice: v.price,
        maximumBuyCount: Math.min(detail.data.inventory, 999),
        maximumBuyForPerson: 0,
        maximumBuyForPersonPeriod: 1,
        outboundShippingTimeDay: 2,
        unitCount: 1,
        adultOnly: "EVERYONE",
        taxType: "TAX",
        parallelImported: "NOT_PARALLEL_IMPORTED",
        overseasPurchased: "NOT_OVERSEAS_PURCHASED",
        pccNeeded: false,
        externalVendorSku: variants.length > 1 ? `DOMEGGOOK-${b.no}-${variants.indexOf(v) + 1}` : `DOMEGGOOK-${b.no}`,
        emptyBarcode: true,
        emptyBarcodeReason: "바코드 없음",
        modelNo: specIn.modelNo,
        certifications,
        // 🔴 반드시 thumb.original — 리스트 썸네일(150px)은 최소요건 미달로 반려된다
        images: [
          { imageOrder: 0, imageType: "REPRESENTATION", vendorPath: detail.data.thumbOriginal },
        ],
        contents: [
          { contentsType: "HTML", contentDetails: [{ content: html, detailType: "TEXT" }] },
        ],
        attributes: v.axisValue && b.axis ? [...attributes.filter((x) => x.attributeTypeName !== b.axis), { attributeTypeName: b.axis, attributeValueName: v.axisValue }] : attributes,
        notices,
      })),
  };

  // 🔴 되돌리기 어려운 쿠팡 쓰기다 — 누가·무엇을·어떤 근거로 올렸는지 다른 쓰기 호출과 같은 장부에 남긴다.
  //    "등록된 상품이 어떻게 등록됐는지"(대표님 2026-09-22)를 되찾는 유일한 기록이다.
  const worker = workerNameFromCookie((await cookies()).get(WORKER_COOKIE)?.value);
  const logBase = {
    action: "product-create",
    worker,
    target: String(b.no),
    before: { market, title, sellPrice: b.sellPrice, costPrice, shippingFee, categoryCode: b.categoryCode, draftId: b.draftId ?? null, requestApproval: Boolean(b.requestApproval), options: variants.map((v) => `${v.name}${v.axisValue && v.axisValue !== v.name ? `(${v.axisValue})` : ""} ${v.price}원`), attributes },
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
        // 감시(lib/watch.ts)의 price_up 판정 기준가 — 등록 시점 원가를 함께 남긴다
        supplyPrice: costPrice,
        shipFee: shippingFee,
      });
    } catch (e) {
      // 등록은 성공했는데 장부만 실패한 경우 — 조용히 넘기지 않는다
      listingSaved = `감시 장부 기록 실패 — ${e instanceof Error ? e.message : String(e)}`;
    }
    try {
      // 마진 계산에 쓴 것과 같은 원가: 도매꾹 단가 + 셀러가 부담하는 배송비만
      // (착불이면 구매자 부담이라 0 — lib/margin.ts:68 과 같은 규칙)
      writeCost(sellerProductId, {
        cost: costPrice,
        shipping: detail.data.shippingBearer === "P" ? shippingFee : 0,
        name: title,
      });
    } catch (e) {
      costSaved = `원가 장부 기록 실패 — ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const baseNote = b.requestApproval
    ? "승인요청까지 전송됐습니다. 승인되면 실제 판매에 노출됩니다."
    : "임시저장됐습니다. 승인요청은 가지 않았습니다.";

  return Response.json({
    ok: true,
    sellerProductId,
    listingWarning: listingSaved,
    costWarning: costSaved,
    requested: Boolean(b.requestApproval),
    notes,
    note: [baseNote, ...notes].join(" · "),
  });
}
