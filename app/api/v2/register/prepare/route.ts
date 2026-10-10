import { NextRequest } from "next/server";
import type { ImageScan, LegalHit, RegisterPrepareRes } from "@/ui/src/lib/api/contract/drafts";
import { suggestTitle, titleProblems } from "@/ui/src/lib/api/contract/listingRules";
import { renderDraft } from "@/lib/draftRender";
import { HERO_MAX_BYTES, checkDetailImages, inspectHero } from "@/lib/heroImage";
import { readScan } from "@/lib/imageClaims";
import { judgeDraftTrademark, trademarkTitles } from "@/lib/trademarkStore";
import type { TrademarkVerdict } from "@/ui/src/lib/api/contract/trademark";
import { judge as legalJudge } from "@/lib/legalGate";
import { outboundDays, vacationStop } from "@/lib/shippingLead";
import type { SupplyDetail } from "@/lib/domeggook";
import { GET as legacyPrepare } from "@/app/api/products/prepare/route";
import { draftModeOf, readDraft, type ProductDraft } from "@/lib/productDraft";
import { overseasLegalPath } from "@/lib/overseasLegal";
import { overseasLegalBook } from "@/lib/overseasLegalBook";
import { overseasLegalName } from "@/lib/overseasDraft";
import { SOURCING_MODE_LABEL } from "@/ui/src/lib/api/contract/overseas";
import { supplyDetail } from "@/lib/domeggook";
import { readSettings } from "@/lib/settings";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";
import type { SideDetail, SideInput } from "../../_lib/marketEvidence";
import { overseasRegisterView, reshapePrepare } from "../../_lib/register";
import { coupangGet } from "@/lib/coupang";
import { env } from "@/lib/env";

/**
 * 판매자 연락처 — 쿠팡 반품지의 companyContactNumber(등록 create 가 같은 조회로 같은 값을 쓴다 · 읽기만).
 * 상세페이지 A/S 안내와 고시 'A/S 책임자와 전화번호' 제안에 쓴다. 못 읽으면 null(쿠팡 문의하기로만 안내).
 */
/**
 * 추가 이미지 후보 검사 — 크기를 먼저 HEAD 로 본다. 3MB 를 넘는 사진(공급사 세로 상세 사진은 대개 수 MB)은 받지 않고 거른다
 * (inspectHero 는 사진을 통째로 받는다 — 후보 8장을 다 받으면 등록 준비 한 번에 수십 MB).
 */
async function inspectExtra(url: string): Promise<{ url: string; problems: string[] }> {
  try {
    const head = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(8_000) });
    const bytes = Number(head.headers.get("content-length") ?? 0);
    if (bytes > HERO_MAX_BYTES) return { url, problems: [`${(bytes / 1024 / 1024).toFixed(1)}MB — 쿠팡 이미지는 3MB 이하여야 합니다`] };
  } catch {
    // HEAD 를 안 받는 서버가 있다 — 받아서 본다
  }
  const r = await inspectHero(url);
  return { url: r.url || url, problems: r.problems };
}

async function returnCenterPhone(): Promise<string | null> {
  const vendorId = env().COUPANG_VENDOR_ID;
  if (!vendorId) return null;
  type Body = { content?: { placeAddresses?: { companyContactNumber?: string }[] }[] };
  const r = await coupangGet<Body & { data?: Body }>(`/v2/providers/openapi/apis/api/v4/vendors/${vendorId}/returnShippingCenters`, "pageNum=1&pageSize=10");
  if (!r.ok) return null;
  const body = (r.data?.data ?? r.data) as Body | undefined;
  return body?.content?.[0]?.placeAddresses?.[0]?.companyContactNumber?.trim() || null;
}

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * #33 등록 재료 — 초안 id 로 옛 prepare 라우트를 그대로 부른다(같은 재료·같은 차단 사유).
 * 외부 호출이 있다(도매꾹·쿠팡 카테고리 추천·메타) — 화면은 버튼으로만 부른다(진입 = 읽기만, C-4).
 * 시장 근거 패널의 위탁·사입 두 칸을 위해 **다른 시장 도매꾹 상세를 1회 더** 조회한다(배송 규칙이 시장 칸마다 다르다).
 * 그 조회가 실패하면 그 칸에 사유가 실린다(등록 재료는 그대로 낸다).
 */
export async function GET(req: NextRequest) {
  const draftId = req.nextUrl.searchParams.get("draftId")?.trim() ?? "";
  const category = req.nextUrl.searchParams.get("category")?.trim() ?? "";
  if (!draftId) return fail("draftId 가 필요합니다", 400);
  if (category && !/^\d{1,12}$/.test(category)) return fail(`카테고리 코드는 숫자여야 합니다 — ${category}`, 400);
  const db = openReadOnly();
  if (!db) return fail(NO_DB_REASON, 409);
  let no: string;
  let market: "supply" | "dome";
  let draftRow: ProductDraft;
  try {
    const draft = readDraft(db, draftId);
    if (!draft) return fail(`초안을 찾지 못했습니다 — ${draftId}`, 404);
    draftRow = draft;
    no = draft.supplyNo;
    market = draft.supplySource === "도매꾹" ? "dome" : "supply";
  } finally {
    db.close();
  }
  // 🔴 카테고리는 한 번 정하면 초안에 남는다(등록 입력 registration.category) — 불러올 때마다 다시 추천받지 않는다(2026-10-10)
  const savedCategory = draftRow.registration?.category?.code ?? "";
  const useCategory = category || savedCategory;
  const categorySource = category ? "param" : savedCategory ? "saved" : "predicted";
  try {
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/products/prepare";
    url.search = new URLSearchParams({ no, market, draftId, ...(useCategory ? { category: useCategory } : {}) }).toString();
    const res = await legacyPrepare(new NextRequest(url, { headers: req.headers }));
    const j = (await res.json()) as Record<string, unknown>;
    if (!res.ok) return fail(typeof j.error === "string" ? j.error : `등록 재료를 모으지 못했습니다 — HTTP ${res.status}`, res.status);
    // 🔴 해외 초안(CP-28)은 도매꾹 상품이 아니다 — 위탁·사입 두 시장 칸을 조회하지 않는다(옛 prepare 도 해외 스냅샷으로 답한다)
    const mode = draftModeOf(draftRow);
    const other = market === "supply" ? "dome" : "supply";
    const read = mode === "domestic" ? await supplyDetail(no, other) : null;
    const notDomestic: SideInput = { ok: false, reason: `${SOURCING_MODE_LABEL[mode]} 초안 — 국내 도매(위탁·사입) 시장 칸이 없습니다` };
    const otherSide: SideInput = !read ? notDomestic : read.ok ? { ok: true, detail: read.data } : { ok: false, reason: `도매꾹 ${other === "dome" ? "사입" : "위탁"} 상세 조회 실패 — ${read.reason}` };
    const mine = j.supplySide as SideDetail | undefined;
    const mineSide: SideInput = mode !== "domestic" ? notDomestic : mine ? { ok: true, detail: mine } : { ok: false, reason: "옛 prepare 응답에 매입 상세(supplySide)가 없습니다" };
    const core = reshapePrepare(draftId, j as unknown as Parameters<typeof reshapePrepare>[1], draftRow, {
      got: market === "supply" ? { supply: mineSide, dome: otherSide } : { supply: otherSide, dome: mineSide },
      outboundShippingFee: readSettings().outboundShippingFee,
    });
    // 등록 게이트 재료 — create 가 같은 함수로 다시 본다(상품명 listingRules · 법무 legalGate · 대표이미지 heroImage · 이미지 문구 imageClaims)
    const supplierTitle = typeof j.title === "string" ? j.title : draftRow.title;
    const suggestion = suggestTitle(supplierTitle);
    const overseasView = overseasRegisterView(draftRow);
    const o = draftRow.overseas;
    const regTitle = draftRow.registration?.title?.trim() || null;
    const verdict = mode === "domestic"
      ? legalJudge({ name: supplierTitle, categoryPath: core.source.categoryPath, keyword: draftRow.keyword })
      : legalJudge({ name: overseasLegalName(o?.title ?? draftRow.title, o?.same.title, regTitle), categoryPath: [], origin: draftRow.registration?.spec?.madeIn ?? null, keyword: draftRow.keyword });
    // IP(상표) 는 확인 권고로 함께 보이되 등록 게이트(legalAck)는 GATE·CERT·AGE 만 요구한다 — create 와 같은 규칙
    let hits: LegalHit[] = verdict.hits.map((h) => ({ id: h.id, level: h.level, label: h.label, action: h.action, matchedOn: h.matchedOn }));
    const overseasBlockers: string[] = [];
    if (mode !== "domestic") {
      // 해외 — 방식별 법무 경로의 확인·고지 단계가 확인 항목이다(create 가 같은 hitId 로 legalAck 를 본다). 막힘은 차단 사유로
      const book = overseasLegalBook();
      if (!book) overseasBlockers.push("해외 법무 규칙표(legal_gates.json overseas)를 읽지 못했습니다 — 판정 전에는 등록하지 않습니다");
      else {
        const path = overseasLegalPath(mode, verdict.hits, {
          name: overseasLegalName(o?.title ?? draftRow.title, o?.same.title, regTitle),
          book,
          certNumbers: draftRow.registration?.spec?.kcCert ? [draftRow.registration.spec.kcCert] : [],
          kcMarked: o?.inputs.kcMarked,
          kcClassConfirmed: o?.inputs.kcClass ?? null,
        });
        hits = path.steps
          .filter((st) => st.status === "gate" || st.status === "notice")
          .map((st) => ({ id: st.hitId, level: "GATE" as const, label: st.status === "notice" ? "고지 후 가능" : "사람 확인", action: st.text, matchedOn: SOURCING_MODE_LABEL[mode] }));
        overseasBlockers.push(...path.steps.filter((st) => st.status === "blocked").map((st) => `법무 차단 — ${st.text}`));
      }
      if (overseasView?.vendorSkuError) overseasBlockers.push(overseasView.vendorSkuError);
      if (overseasView?.buyLimitError) overseasBlockers.push(overseasView.buyLimitError);
    }
    const rendered = renderDraft(draftRow);
    // 쿠팡 추가 이미지 후보 — **상세페이지에 실린 사진만**(대표 제외). 이미지 문구 검사(lib/imageClaims.ts)가 본 사진이 그것뿐이다.
    //    "상품 사진(전체)" 칸에는 사람이 문구 때문에 상세에서 뺀 사진·교체 전 대표가 남아 있다 — 그걸 쿠팡 사진 칸으로 보내면 안 된다(검수 2026-10-10 S1).
    const heroUrl = rendered.heroImage ?? core.source.heroImage;
    const extraCandidates = rendered.detailImages.filter((u) => u !== heroUrl).slice(0, 8);
    const [hero, detailImages, extraChecks, returnCenter] = await Promise.all([
      inspectHero(heroUrl),
      checkDetailImages(rendered.detailImages),
      Promise.all(extraCandidates.map((u) => inspectExtra(u))),
      returnCenterPhone(),
    ]);
    const ro = openReadOnly();
    let imageScan: ImageScan | null = null;
    let trademark: TrademarkVerdict;
    try {
      imageScan = ro ? readScan(ro, draftId) : null;
      // 상표 판독 — create 가 같은 함수·같은 재료(저장된 사진 글자·로고·KIPRIS)로 다시 본다. 상품명은 도매 원문·초안·저장된 쿠팡 상품명·제안 모두
      trademark = judgeDraftTrademark(ro, draftId, trademarkTitles(supplierTitle, draftRow.title, regTitle, suggestion.title, mode !== "domestic" ? overseasLegalName(o?.title ?? draftRow.title, o?.same.title, regTitle) : null), { requireLogo: true });
    } finally {
      ro?.close();
    }
    // 옛 규칙표의 상표 줄(ip-brand — 상품명만·21개)은 상표 판독이 브랜드를 찾았으면 겹치므로 뺀다(같은 것을 두 줄로 보이지 않게)
    if (trademark.hits.some((h) => h.level)) hits = hits.filter((h) => h.id !== "ip-brand");
    // 출고 소요일·공급사 휴가·수탁자 — 등록(create)이 같은 함수로 같은 값을 쓴다
    const ship = (j.supplierShip ?? null) as {
      shipSpeed: SupplyDetail["shipSpeed"];
      vacation: SupplyDetail["vacation"];
      extraFee: SupplyDetail["extraFee"];
      supplierCompany: SupplyDetail["supplierCompany"];
    } | null;
    const overseasShip = (j.overseasShip ?? null) as { outbound: { days: number; basis: string; warning: string | null }; forwarder: string | null } | null;
    const plan = mode !== "domestic" && overseasShip ? overseasShip.outbound : outboundDays(ship?.shipSpeed);
    const vacation = mode === "domestic" ? vacationStop(ship?.vacation) : null;
    const extraBlockers = [
      ...(verdict.reason ? [`법무 판정 불가 — ${verdict.reason}`] : []),
      ...(trademark.reason ? [`상표 판정 불가 — ${trademark.reason}`] : []),
      ...(vacation?.block ? [vacation.reason] : []),
      ...overseasBlockers,
    ];
    return Response.json({
      ok: true,
      asOf: new Date().toISOString(),
      prepare: {
        ...core,
        registrationImages: detailImages.kept,
        imageWarnings: [
          ...(detailImages.upgraded ? [`상세사진 ${detailImages.upgraded}장 HTTPS 주소로 변경`] : []),
          ...detailImages.dropped.map((x) => `상세사진 제외 — ${x.why}`),
        ],
        blockers: [...core.blockers, ...extraBlockers],
        shipping: {
          outboundDays: plan.days,
          basis: plan.basis,
          warning: plan.warning,
          vacation,
          // 해외 구매대행은 배송대행업체(개인정보 처리 위탁 수탁자) — 사입은 위탁 고지 없음(null)
          supplier: mode === "domestic" ? (ship?.supplierCompany?.name ?? null) : (overseasShip?.forwarder ?? null),
          extraFee: ship?.extraFee ?? { jeju: null, islands: null },
        },
        titleCheck: { supplier: supplierTitle, suggested: suggestion.title, removed: suggestion.removed, problems: titleProblems(suggestion.title) },
        legal: { hits, certNeeded: mode === "domestic" && hits.some((h) => h.level === "CERT") },
        sourcingMode: mode,
        overseas: overseasView,
        categorySource,
        policy: core.source.returnPolicy
          ? { initialFee: core.source.returnPolicy.initialFee, returnFee: core.source.returnPolicy.returnFee, outboundDays: plan.days, phone: returnCenter }
          : null,
        extraImageCheck: extraChecks.map((c, i) => ({ url: c.url || extraCandidates[i]!, ok: c.problems.length === 0, why: c.problems[0] ?? null })),
        hero: { url: hero.url, width: hero.facts?.width ?? null, height: hero.facts?.height ?? null, problems: hero.problems, warnings: hero.warnings },
        imageScan,
        trademark,
      },
    } satisfies RegisterPrepareRes);
  } catch (error) {
    return fail(`등록 재료를 모으지 못했습니다 — ${message(error)}`, 500);
  }
}
