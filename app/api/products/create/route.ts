import { supplyDetail, detailImages } from "@/lib/domeggook";
import { buildDetailHtml, pickDetailImages, type ProductSpec } from "@/lib/detailPage";
import { coupangGet, coupangWrite } from "@/lib/coupang";
import { addListing } from "@/lib/listings";
import { appendApprovalLog } from "@/lib/approvalsLog";
import { WORKER_COOKIE, workerNameFromCookie } from "@/lib/worker";
import { cookies } from "next/headers";
import { writeCost } from "@/lib/costs";
import { buildOptionItems, commonAttributeValues, unitsPerSale, type AttributeMeta } from "@/lib/coupangAttributes";
import { env } from "@/lib/env";
import { purchaseCost } from "@/lib/margin";
import { isBlocked, judge as legalJudge } from "@/lib/legalGate";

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
  /**
   * 옵션 등록 — 없으면 아이템 1개(옛 방식). 있으면 고른 옵션마다 쿠팡 아이템 1개(lib/coupangAttributes.ts buildOptionItems).
   * 🔴 키·재고·판매 가능·숨김은 여기서 다시 읽은 도매꾹 상세로 본다 — 화면 값은 고른 키와 가격만 믿는다.
   *    setAttributes = 옵션 단계(sets) 순서대로 쿠팡 구매옵션 이름. 그 이름은 공통 attributes 에서 빼고 아이템마다 옵션 값으로 싣는다.
   */
  options?: { items: { key: string; label: string; sellPrice: number }[]; setAttributes: string[] };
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
  attributes?: (Partial<AttributeMeta> & { required?: string })[];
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
    /** 초안의 발견 키워드 — 법무 판정 입력(draftOne 과 같은 입력) */
    keyword: string;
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
        keyword: draft.keyword,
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
    name: title,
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
      !b.options.items.every((it) => it && typeof it.key === "string" && typeof it.label === "string" && typeof it.sellPrice === "number") ||
      !Array.isArray(b.options.setAttributes) ||
      !b.options.setAttributes.every((n) => typeof n === "string"))
  ) {
    return Response.json(
      { error: "options 는 { items: { key 글자, sellPrice 숫자 }[], setAttributes: 글자[] } 여야 합니다", field: "options" },
      { status: 400 },
    );
  }
  // 옵션 단계에 매긴 쿠팡 구매옵션 이름 — 공통 값에서 빼고 아이템마다 옵션 값으로 싣는다
  const optionSetNames = new Set((b.options?.setAttributes ?? []).map((n) => n.trim()).filter(Boolean));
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
  if (b.options) {
    const built = buildOptionItems({
      options: detail.data.options,
      optionsError: detail.data.optionsError,
      picks: b.options.items,
      setAttributes: b.options.setAttributes,
      metaByName,
      perSale,
      resaleMinimum,
      baseCost: costPrice,
    });
    if (!built.ok) return Response.json({ error: built.reason, field: "options" }, { status: 400 });
    optionPlan = built;
  } else if (detail.data.options) {
    // 옛 화면·수동 경로 호환 — 막지 않고 한 아이템으로 올리되, 구매자가 옵션을 못 고른다는 사실을 숨기지 않는다
    notes.push(`매입처 옵션 ${detail.data.options.items.length}개 중 하나만 올림 — 구매자가 옵션(${detail.data.options.sets.map((s) => s.name).join(" · ")})을 고를 수 없습니다. 옵션 등록은 새 등록 화면에서 옵션을 고르십시오`);
  } else if (detail.data.optionsError) {
    notes.push(`${detail.data.optionsError} — 옵션 상품인지 확인하지 못한 채 한 아이템으로 올림`);
  }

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

  // 필수 구매옵션 — 화면에서 받은 값을 규격대로 맞춘 것(optionValues)을 전부 싣는다. 비면 MOTA_V2(노출제한)가 된다.
  //    옵션 등록이면 아이템마다 옵션 값(optionPlan.items[].attributes)을 뒤에 더 붙인다.
  const attributes = [{ attributeTypeName: "모델명/품번", attributeValueName: specIn.modelNo }, ...optionValues];

  // 아이템 공통 필드 — 옵션 등록이어도 아이템마다 같다(대표이미지는 쿠팡 문서상 아이템마다 필수)
  const sharedItem = {
    maximumBuyForPerson: 0,
    maximumBuyForPersonPeriod: 1,
    outboundShippingTimeDay: 2,
    // 단위가격(개당 가격) 표시용 구성 개수 — 구매옵션 수량과 같다(쿠팡 문서: 단일 단위면 1)
    unitCount: perSale,
    adultOnly: "EVERYONE",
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
      { imageOrder: 0, imageType: "REPRESENTATION", vendorPath: detail.data.thumbOriginal },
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
        // 아이템마다 다른 판매자 상품코드 — 도매꾹 조합 키를 붙인다(같은 코드를 여러 아이템에 쓰면 쿠팡 동작 미확인 · 주문에서 옵션을 바로 잇는다)
        externalVendorSku: `DOMEGGOOK-${b.no}-${o.key}`,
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
      market, title, sellPrice: b.sellPrice, costPrice, unitsPerSale: perSale, shippingFee, categoryCode: b.categoryCode, draftId: b.draftId ?? null, requestApproval: Boolean(b.requestApproval),
      itemCount: items.length,
      // 옵션 등록이면 고른 도매꾹 조합 키(아이템 순서) — 옵션 없이 올리면 null
      // 옵션마다 실제로 보낸 값(키·이름·판매가) — before.sellPrice(기본 판매가)는 옵션 등록에서 쿠팡에 가지 않는다
      optionItems: optionPlan ? optionPlan.items.map((o) => ({ key: o.key, label: o.label, salePrice: o.salePrice })) : null,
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
        // 마진 계산에 쓴 것과 같은 원가: 판매 한 건 원가 = 단가 × 보내는 개수(구매옵션 수량) + 셀러가 부담하는 배송비만
        // (착불이면 구매자 부담이라 0 — lib/margin.ts:68 과 같은 규칙). 배송은 한 건에 한 번이다.
        // 🔴 장부는 상품 단위 한 값 — 옵션 등록이면 buildOptionItems 가 낸 값(옵션 원가가 다르면 가장 비싼 옵션 기준)
        const ledgerCost = optionPlan?.ledgerCost ?? bought.cost * perSale;
        if (optionPlan?.costVaries) {
          costSaved = `옵션별 원가가 달라 가장 비싼 옵션 기준(한 건 ${ledgerCost.toLocaleString("ko-KR")}원)으로 원가 장부에 썼습니다 — 싼 옵션 주문의 실마진은 장부보다 큽니다`;
        }
        writeCost(sellerProductId, {
          cost: ledgerCost,
          shipping: detail.data.shippingBearer === "P" ? shippingFee : 0,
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
