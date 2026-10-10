import { NextRequest } from "next/server";
import type { ImageScan, LegalHit, RegisterPrepareRes } from "@/ui/src/lib/api/contract/drafts";
import { suggestTitle, titleProblems } from "@/ui/src/lib/api/contract/listingRules";
import { renderDraft } from "@/lib/draftRender";
import { checkDetailImages, inspectHero } from "@/lib/heroImage";
import { readScan } from "@/lib/imageClaims";
import { judge as legalJudge } from "@/lib/legalGate";
import { outboundDays, vacationStop } from "@/lib/shippingLead";
import type { SupplyDetail } from "@/lib/domeggook";
import { GET as legacyPrepare } from "@/app/api/products/prepare/route";
import { readDraft, type ProductDraft } from "@/lib/productDraft";
import { supplyDetail } from "@/lib/domeggook";
import { readSettings } from "@/lib/settings";
import { NO_DB_REASON, fail, message, openReadOnly } from "../../_lib/http";
import type { SideDetail, SideInput } from "../../_lib/marketEvidence";
import { reshapePrepare } from "../../_lib/register";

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
  try {
    const url = new URL(req.nextUrl.toString());
    url.pathname = "/api/products/prepare";
    url.search = new URLSearchParams({ no, market, draftId, ...(category ? { category } : {}) }).toString();
    const res = await legacyPrepare(new NextRequest(url, { headers: req.headers }));
    const j = (await res.json()) as Record<string, unknown>;
    if (!res.ok) return fail(typeof j.error === "string" ? j.error : `등록 재료를 모으지 못했습니다 — HTTP ${res.status}`, res.status);
    const other = market === "supply" ? "dome" : "supply";
    const read = await supplyDetail(no, other);
    const otherSide: SideInput = read.ok ? { ok: true, detail: read.data } : { ok: false, reason: `도매꾹 ${other === "dome" ? "사입" : "위탁"} 상세 조회 실패 — ${read.reason}` };
    const mine = j.supplySide as SideDetail | undefined;
    const mineSide: SideInput = mine ? { ok: true, detail: mine } : { ok: false, reason: "옛 prepare 응답에 매입 상세(supplySide)가 없습니다" };
    const core = reshapePrepare(draftId, j as unknown as Parameters<typeof reshapePrepare>[1], draftRow, {
      got: market === "supply" ? { supply: mineSide, dome: otherSide } : { supply: otherSide, dome: mineSide },
      outboundShippingFee: readSettings().outboundShippingFee,
    });
    // 등록 게이트 재료 — create 가 같은 함수로 다시 본다(상품명 listingRules · 법무 legalGate · 대표이미지 heroImage · 이미지 문구 imageClaims)
    const supplierTitle = typeof j.title === "string" ? j.title : draftRow.title;
    const suggestion = suggestTitle(supplierTitle);
    const verdict = legalJudge({ name: supplierTitle, categoryPath: core.source.categoryPath, keyword: draftRow.keyword });
    // IP(상표) 는 확인 권고로 함께 보이되 등록 게이트(legalAck)는 GATE·CERT·AGE 만 요구한다 — create 와 같은 규칙
    const hits: LegalHit[] = verdict.hits.map((h) => ({ id: h.id, level: h.level, label: h.label, action: h.action, matchedOn: h.matchedOn }));
    const rendered = renderDraft(draftRow);
    const [hero, detailImages] = await Promise.all([inspectHero(rendered.heroImage ?? core.source.heroImage), checkDetailImages(rendered.detailImages)]);
    const ro = openReadOnly();
    let imageScan: ImageScan | null = null;
    try {
      imageScan = ro ? readScan(ro, draftId) : null;
    } finally {
      ro?.close();
    }
    // 출고 소요일·공급사 휴가·수탁자 — 등록(create)이 같은 함수로 같은 값을 쓴다
    const ship = (j.supplierShip ?? null) as {
      shipSpeed: SupplyDetail["shipSpeed"];
      vacation: SupplyDetail["vacation"];
      extraFee: SupplyDetail["extraFee"];
      supplierCompany: SupplyDetail["supplierCompany"];
    } | null;
    const plan = outboundDays(ship?.shipSpeed);
    const vacation = vacationStop(ship?.vacation);
    const extraBlockers = [
      ...(verdict.reason ? [`법무 판정 불가 — ${verdict.reason}`] : []),
      ...(vacation?.block ? [vacation.reason] : []),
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
          supplier: ship?.supplierCompany?.name ?? null,
          extraFee: ship?.extraFee ?? { jeju: null, islands: null },
        },
        titleCheck: { supplier: supplierTitle, suggested: suggestion.title, removed: suggestion.removed, problems: titleProblems(suggestion.title) },
        legal: { hits, certNeeded: hits.some((h) => h.level === "CERT") },
        hero: { url: hero.url, width: hero.facts?.width ?? null, height: hero.facts?.height ?? null, problems: hero.problems, warnings: hero.warnings },
        imageScan,
      },
    } satisfies RegisterPrepareRes);
  } catch (error) {
    return fail(`등록 재료를 모으지 못했습니다 — ${message(error)}`, 500);
  }
}
