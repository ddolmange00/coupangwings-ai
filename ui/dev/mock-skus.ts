import type { MarketBundleRow, MarketEvidence, MarketSellerRow, MarketSupply, MarketSupplySide } from "../src/lib/api/contract/market.ts";
import type {
  OverseasAltRes,
  OverseasSku,
  OverseasSkuRes,
  SaleJudgementView,
  SkuCompareRes,
  SkuDetailRes,
  SkuLane,
  SkuListRes,
  SkuListRow,
} from "../src/lib/api/contract/skus.ts";
import type { LegalJudgement } from "../src/lib/api/contract/keywordDetail.ts";
import type { OverseasDraftRes } from "../src/lib/api/contract/overseas.ts";

/**
 * 가짜 S4·S5 응답(dev:mock 전용). 판정 세 경우가 한 번씩은 나온다 — 흉내는 lib/margin.ts judgeSale 의 모양만 따른다:
 *   추천 = 5000(동일상품) · 5001(판매가 예측) · 5004 / 비추천 = 6001 / 판단 보류 = 6002(판매가 미상) · 5010(원가 미확인)
 *   법무 차단 + 판매 판정 추천 = 7001(목록 밖 · /sourcing/sku/supply/7001 로만) — 화면이 법무를 앞세우는지 보는 자리.
 */

const now = () => new Date().toISOString();
const krw = (n: number) => `${n.toLocaleString("ko-KR")}원`;
const LIST_COST_NOTE = "원가 미확인 — 도매꾹 목록가뿐입니다(상세 미확인 · 다음 상품 대조 때 확정)";
const PREDICTED_SAMPLES = [
  { title: "TPE 요가매트 8mm 논슬립", price: 12900 },
  { title: "양면 요가매트 10mm", price: 12300 },
  { title: "요가매트 6mm 스트랩 포함", price: 11200 },
];

/** judgeSale 흉내 — 판매가(동일상품·예측) ≥ 최소마진가 추천 · 미만 비추천 · 원가 미확인·판매가 미상 판단 보류 */
export function judgeOf(cost: number | null, sell: number | null, min: number, predicted: boolean, costNote: string | null): SaleJudgementView {
  const basis = sell === null ? "unknown" : predicted ? "predicted" : "same";
  const base = {
    basis,
    basisLabel:
      basis === "same" ? `동일상품 · naver 같은 상품 ${krw(sell ?? 0)}` : basis === "predicted" ? "판매가 예측 · 같은 종류 상품 7건 중앙값" : "판매가 미상 — 국내에 같은 상품도 같은 종류 상품군도 확인하지 못했습니다",
    price: sell,
    sampleN: basis === "predicted" ? 7 : null,
    samples: basis === "predicted" ? PREDICTED_SAMPLES : [],
  } as const;
  if (cost === null) return { ...base, minMarginPrice: null, judgement: "판단 보류", reason: costNote ?? "원가 미확인 — 도매꾹 상세로 확인한 원가가 없습니다" };
  // 흉내 수수료 12% + 300원 — 개당 마진 = 판매가×0.88 − 원가 − 300 ≥ 판매가×최소마진
  const floor = Math.ceil((cost + 300) / (0.88 - min));
  if (sell === null) return { ...base, minMarginPrice: floor, judgement: "판단 보류", reason: `판매가 미상 — 판단 보류(최소마진가 ${krw(floor)})` };
  const word = basis === "same" ? "동일상품가" : "예측가";
  const rate = `${Math.round(min * 100)}%`;
  return sell >= floor
    ? { ...base, minMarginPrice: floor, judgement: "추천", reason: `${word} ${krw(sell)} ≥ 최소마진가 ${krw(floor)}(최소마진 ${rate})` }
    : { ...base, minMarginPrice: floor, judgement: "비추천", reason: `${word} ${krw(sell)} < 최소마진가 ${krw(floor)}(최소마진 ${rate})` };
}

const registerHrefOf = (origin: string, no: string, keyword: string, judge: SaleJudgementView) =>
  `/review/new?${new URLSearchParams({ origin, no, keyword, judgement: judge.judgement, reason: judge.reason }).toString()}`;
/** 판정 사유 흉내(서버 skuDetail.ts skuVerdictOf — 법무 차단은 호출하는 쪽이 따로) */
const verdictReasonOf = (judge: SaleJudgementView) =>
  judge.judgement === "판단 보류" ? `판단 보류 — ${judge.reason}` : judge.judgement === "비추천" ? `비추천 — ${judge.reason}` : `추천(${judge.basis === "same" ? "동일상품" : "판매가 예측"}) — ${judge.reason}`;

const row = (
  no: string,
  title: string,
  kw: string,
  cost: number,
  sell: number | null,
  origin: "supply" | "dome" = "supply",
  draft: SkuListRow["draft"] = null,
  opt: { predicted?: boolean; costUnconfirmed?: boolean } = {},
): SkuListRow => {
  const min = origin === "dome" ? 0.15 : 0.1;
  const costConfirmed = !opt.costUnconfirmed;
  const costNote = costConfirmed ? null : LIST_COST_NOTE;
  const judge = judgeOf(costConfirmed ? cost : null, sell, min, opt.predicted === true, costNote);
  const unit = sell === null || !costConfirmed ? null : Math.round(sell * 0.88 - cost - 300);
  const rate = sell === null || unit === null ? null : unit / sell;
  const lane: SkuLane = judge.judgement === "추천" ? "pass" : judge.judgement === "비추천" ? "below" : "unpriced";
  const verdict = judge.judgement === "판단 보류" ? "관찰" : judge.judgement === "비추천" ? "탈락" : judge.basis === "same" ? "S급" : "검토";
  return {
    // 경로는 판정 근거로(서버 skuList.ts) — 동일상품 EXACT · 판매가 예측 신규등록(동일상품가 없음) · 근거 없음 null
    id: `${origin}:${no}`, origin, no, title, keyword: kw, route: judge.basis === "same" ? "EXACT" : judge.basis === "predicted" ? "신규등록" : null, buyVia: origin === "dome" ? "사입" : "위탁", cost, costConfirmed, costNote, shipBorne: 0,
    sellPrice: sell, saleLabel: judge.basisLabel, similarity: sell && !opt.predicted ? 0.91 : null, breakEven: Math.round(cost * 1.25), marginUnit: unit, marginRate: rate,
    minMarginRate: min, vsMin: rate === null ? null : rate - min, lane, verdict, verdictReason: verdictReasonOf(judge), competition: "경쟁 보통", starred: kw === "경추베개", draft, matchedDate: "2026-09-23",
    judge, registerHref: registerHrefOf(origin, no, kw, judge), registerDisabledReason: null,
  };
};
const rows: SkuListRow[] = [
  row("5000", "스텐 수저통 3구 물빠짐 걸이형", "수저통", 5200, 11500, "supply", { id: "supply:5000@2026-09-20", status: "ai_reviewed" }),
  row("5001", "TPE 요가매트 8mm 양면 논슬립", "요가매트", 5900, 12300, "supply", null, { predicted: true }),
  row("5004", "메모리폼 경추베개 커버 분리형", "경추베개", 7800, 13100),
  row("5010", "실리콘 주방 집게 2P 세트", "주방집게", 3100, 8900, "supply", null, { costUnconfirmed: true }),
  row("6001", "라텍스 요가매트 6mm", "요가매트", 9100, 10900, "dome"),
  row("6002", "원목 수납선반 3단", "선반", 14000, null),
];
/** 법무 차단 품목 — 목록(#17)은 법무 차단 키워드를 빼므로 상세 주소로만 연다 */
const legalBlockedRow = row("7001", "어린이 자석 블록 100pcs 대용량", "자석블록", 6400, 15900);
const LEGAL_OK: LegalJudgement = { hits: [], worst: null, reason: null, blocked: false, needsAck: false, summary: "규칙표 해당 없음 — 블랙리스트 방식(안전 보증 아님)" };
const LEGAL_BLOCKED: LegalJudgement = {
  hits: [{ id: "magnet-kids", level: "BLOCK", label: "어린이 자석 완구", detail: "소형 강자석 — 삼킴 사고로 판매 금지 품목", action: "등록하지 않습니다", matchedOn: "상품명 '어린이 자석'" }],
  worst: "BLOCK", reason: null, blocked: true, needsAck: false, summary: "판매 금지 · 어린이 자석 완구",
};

export function handleSkus(method: string, url: URL): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (method === "GET" && p === "/api/v2/sourcing/skus") {
    const lane = (url.searchParams.get("lane") ?? "pass") as SkuLane;
    const sort = url.searchParams.get("sort") === "rate" ? "rate" : "unit";
    const key = (r: SkuListRow) => (sort === "rate" ? r.marginRate : r.marginUnit) ?? -Infinity;
    const res: SkuListRes = {
      ok: true, asOf: now(), lane, sort, rows: rows.filter((r) => r.lane === lane).sort((a, b) => key(b) - key(a)),
      counts: { pass: rows.filter((r) => r.lane === "pass").length, below: rows.filter((r) => r.lane === "below").length, unpriced: rows.filter((r) => r.lane === "unpriced").length },
      matchedTotal: rows.length, latestDate: "2026-09-23", excluded: { outOfFocus: 3, legal: 1 }, reason: null,
    };
    return { status: 200, body: res };
  }
  const ovd = /^\/api\/v2\/sourcing\/overseas\/([^/]+)\/([^/]+)\/draft$/.exec(p);
  if (ovd && method === "POST") return overseasDraft();
  const ov = /^\/api\/v2\/sourcing\/overseas\/([^/]+)\/([^/]+)(\/market)?$/.exec(p);
  if (ov) return overseas(method, url, ov[1] ?? "", decodeURIComponent(ov[2] ?? ""), Boolean(ov[3]));
  const cm = /^\/api\/v2\/sourcing\/skus\/([^/]+)\/([^/]+)\/(compare|overseas)$/.exec(p);
  if (cm) return cm[3] === "compare" ? compare(cm[1] ?? "", cm[2] ?? "") : alts(method);
  const m = /^\/api\/v2\/sourcing\/skus\/([^/]+)\/([^/]+)(\/match)?$/.exec(p);
  if (!m) return null;
  const [, origin = "", no = "", match] = m;
  if (origin !== "supply" && origin !== "dome") return { status: 400, body: { ok: false, reason: `해외 SKU(${origin})는 overseas 경로로 읽습니다` } };
  if (method === "POST" && match) return { status: 200, body: { ok: true, asOf: now(), verdict: "matched", marketTitle: "스텐 수저통 동일", marketPrice: 11900, similarity: 0.92, note: "사진 일치", persisted: true, persistWarning: null } };
  const r = (no === legalBlockedRow.no ? legalBlockedRow : rows.find((x) => x.no === no)) ?? row(no, `도매 상품 ${no}`, "수저통", 6000, null, origin as "supply" | "dome");
  const legal = r === legalBlockedRow ? LEGAL_BLOCKED : LEGAL_OK;
  // 상세는 도매꾹 상세를 다시 읽는다 — 원가를 못 읽으면 0 + 사유(contract SkuDetail.cost)
  const detailCostNote = r.costConfirmed
    ? `${r.buyVia}(${r.origin === "dome" ? "도매꾹" : "도매매"}) 상세 공급가 · 최소 주문 ${r.origin === "dome" ? 30 : 1}개 기준`
    : "원가 미확인 — 도매꾹 상세에 공급가가 없습니다(옵션가만 있음)";
  const judge = r.costConfirmed ? r.judge : { ...r.judge, reason: detailCostNote };
  const res: SkuDetailRes = {
    ok: true, asOf: now(),
    sku: {
      origin: r.origin, no, title: r.title, image: `https://cdn.example.com/sku-${no}.jpg`, keyword: url.searchParams.get("keyword") ?? r.keyword, buyVia: r.buyVia,
      sourceUrl: `https://domeggook.com/${no}`, cost: r.costConfirmed ? r.cost : 0, costConfirmed: r.costConfirmed, costNote: detailCostNote, costQty: r.origin === "dome" ? 30 : 1, tiers: r.origin === "dome" ? [{ qty: 1, price: r.cost }, { qty: 30, price: Math.round(r.cost * 0.93) }] : [{ qty: 1, price: r.cost }],
      moq: r.origin === "dome" ? 30 : null, initialCapital: r.origin === "dome" ? r.cost * 30 : null, shippingFee: 3000, shippingBearer: "C", inventory: 120, optionCount: 3,
      model: "DM-100", modelUsable: true, imageReusable: true, country: "중국", categoryPath: ["생활용품", "수납"], breakEven: r.breakEven,
      sale: r.sellPrice ? { basis: "same", price: r.sellPrice, label: "같은 상품 · naver 스텐 수저통 동일 · 유사도 0.91" } : { basis: "none", price: null, label: "아직 시장가 대조 전" },
      marginUnit: r.marginUnit, marginRate: r.marginRate, minMarginRate: r.minMarginRate, vsMin: r.vsMin, route: judge.basis === "same" ? "EXACT" : r.sellPrice ? "신규등록" : null,
      verdict: legal.blocked ? "탈락" : r.verdict,
      verdictReason: legal.blocked ? "법무 차단 품목" : verdictReasonOf(judge),
      judge,
      matches: r.sellPrice ? [{ source: "naver", title: "스텐 수저통 동일", price: r.sellPrice, similarity: 0.91, verdict: "matched", note: "사진 일치", date: "2026-09-23", keyword: r.keyword }] : [],
      // 5010 = 옛 대조(리뷰 수 NULL) — 판매 흔적 미확인 안내([시장가 대조])가 보이는 자리 · 판매가 없는 SKU = 대조 전(빈 표)
      marketEvidence: r.sellPrice ? mockMarket(no, judge, { myPrice: judge.price, old: no === "5010", where: "sku" }) : mockUnmatched(no, judge),
      legal,
      difficulty: { level: "보통", reasons: ["옵션 3가지 — 품절 감시 부담"] }, certReason: "자동 확인 불가 — 도매꾹 API 에 인증 데이터가 없습니다(실측). 공급사에 KC·전파인증 번호를 확인한 뒤 등록하십시오.",
      registerHref: legal.blocked ? null : registerHrefOf(r.origin, no, url.searchParams.get("keyword") ?? r.keyword, judge),
      registerDisabledReason: legal.blocked ? `법무 차단 — ${legal.summary}` : null,
      blockReason: legal.blocked ? `법무 차단 — ${legal.summary}` : null,
    },
  };
  return { status: 200, body: res };
}

// ── #18c 비교표 · #20 해외 교차 확인 · #18b 해외 SKU
function compare(origin: string, no: string): { status: number; body: SkuCompareRes } {
  const r = rows.find((x) => x.no === no);
  const cost = r?.cost ?? 6000;
  const sale = r?.sellPrice ?? null;
  return {
    status: 200,
    body: {
      ok: true, asOf: now(), salePrice: sale,
      saleLabel: sale !== null ? "동일상품 · naver 스텐 수저통 동일 · 유사도 0.91" : "판매가 미상 — 국내에 같은 상품도 같은 종류 상품군도 확인하지 못했습니다 — 손익분기만 비교합니다([시장가 대조] 뒤 마진이 채워집니다)",
      // 상품번호 끝자리 1 = 사입(도매꾹) 조회 실패 — 그 칸에 사유
      supply: mockSupply(no, origin === "dome" ? "dome" : "supply", cost, sale !== null ? 10_900 : null, { salePrice: sale, domeFails: no.endsWith("1") }),
    },
  };
}

// ── 시장 근거 패널 흉내(서버 app/api/v2/_lib/marketEvidence.ts 모양만) — 새 행(판매처·배송비·리뷰)과 옛 행(기록 없음)을 섞는다
const MOCK_FEE = 0.152;
const mockFloor = (cost: number, min: number) => Math.ceil(cost / (1 - MOCK_FEE - min));
const SUPPLY_NOTE_SKU = "위탁·사입 두 칸과 묶음 원가표는 매입 방식 비교(도매꾹 조회 2건)로 채웁니다";

/** 국내 판매처·판매가 근거·해외(초안 후보) — where sku 면 해외는 [해외 교차 확인] 전(null). old = 옛 대조·옛 초안(리뷰 수 모름·기록 없음) */
export function mockMarket(no: string, judge: SaleJudgementView, opt: { myPrice: number | null; old?: boolean; where: "sku" | "draft" }): MarketEvidence {
  const samePrice = judge.price ?? 11_900;
  const same: MarketSellerRow = opt.old
    ? { role: "same", title: "스텐 수저통 3구 물빠짐(옛 대조)", price: samePrice, mall: null, shippingFee: null, total: null, reviewCount: null, sold: "unknown", link: { url: "https://search.shopping.naver.com/search/all?query=%EC%8A%A4%ED%85%90", linkKind: "search" }, usedForPrice: false, unrecorded: opt.where === "draft" ? ["mall", "shippingFee"] : [] }
    : { role: "same", title: "스텐 수저통 3구 물빠짐 걸이형", price: samePrice, mall: "스마트스토어 ○○리빙", shippingFee: 3000, total: samePrice + 3000, reviewCount: 128, sold: "sold", link: { url: "https://smartstore.naver.com/example/products/1", linkKind: "product" }, usedForPrice: judge.basis === "same", unrecorded: [] };
  const usedSample = judge.basis === "predicted";
  const sellers: MarketSellerRow[] = [
    same,
    { role: "sample", title: "욕실 수저꽂이 스텐", price: 10_900, mall: "쿠팡", shippingFee: 0, total: 10_900, reviewCount: 42, sold: "sold", link: { url: "https://www.coupang.com/vp/products/2", linkKind: "product" }, usedForPrice: usedSample, unrecorded: [] },
    { role: "sample", title: "수저통 물빠짐 2구", price: 12_300, mall: null, shippingFee: null, total: null, reviewCount: 0, sold: "listed", link: { url: "https://search.shopping.naver.com/search/all?query=%EC%88%98%EC%A0%80%ED%86%B5", linkKind: "search" }, usedForPrice: usedSample, unrecorded: [] },
    { role: "sample", title: "스텐 수저통(옛 표본)", price: 9_900, mall: null, shippingFee: null, total: null, reviewCount: null, sold: "unknown", link: { url: "https://search.shopping.naver.com/search/all?query=%EC%8A%A4%ED%85%90%20%EC%88%98%EC%A0%80%ED%86%B5", linkKind: "search" }, usedForPrice: usedSample, unrecorded: ["mall", "shippingFee", "reviewCount"] },
  ];
  return {
    sellers,
    sellersNote: opt.where === "sku" ? "같은 종류 표본 7건 중 대조 때 저장한 상위 3건만 보입니다(중앙값은 전체 기준)" : null,
    sale: {
      basis: judge.basis, basisLabel: judge.basisLabel, judgement: judge.judgement, reason: judge.reason, price: judge.price, myPrice: opt.myPrice,
      range: { low: 9_900, high: Math.max(12_300, samePrice), n: sellers.length, label: `아래 표 ${sellers.length}건` },
      rematch: !opt.old
        ? null
        : opt.where === "sku"
          ? { text: "같은 상품의 리뷰 수가 없습니다(리뷰 수를 저장하기 전의 옛 대조이거나 판매처가 리뷰 수를 주지 않음) — 판매 흔적 미확인이라 판매가 근거가 아닙니다. 옛 대조라면 [시장가 대조]를 다시 하면 리뷰 수를 읽습니다", action: true }
          : { text: "같은 상품의 리뷰 수를 모릅니다(리뷰 수를 저장하기 전의 옛 초안이거나 리뷰 수를 주지 않는 판매처) — 판매 흔적 미확인이라 판매가 근거가 아닙니다. 초안 판정은 만들 때 모은 근거로 합니다 — SKU 상세의 대조 결과는 새로 만드는 초안부터 반영됩니다", action: true },
    },
    overseas:
      opt.where === "sku"
        ? null
        : {
            origin: "draft",
            rows: [
              { platform: "알리익스프레스", title: null, landedCost: 1_500, priceNote: "수입원가(관세·부가세 반영) — 국제배송비 미공표면 하한", moq: "1개", moqRecorded: true, url: "https://www.aliexpress.com/item/1005001.html" },
              { platform: "1688", title: null, landedCost: 2_100, priceNote: "수입원가(관세·부가세 반영) — 국제배송비 미공표면 하한", moq: null, moqRecorded: false, url: "https://detail.1688.com/offer/6001.html" },
            ],
            note: "상품 상세가 아닌 주소(카테고리·검색 페이지) 2건 제외 — 옛 초안에 남아 있던 후보",
          },
    supplyLinks: { supply: `https://domeme.domeggook.com/s/${no}`, dome: `https://domeggook.com/${no}` },
    supply: null,
    supplyNote: opt.where === "sku" ? SUPPLY_NOTE_SKU : "위탁·사입 두 칸과 묶음 원가표는 도매꾹 조회가 필요해 등록 단계([등록 정보 불러오기])와 SKU 상세에서 봅니다",
  };
}

/** 아직 시장가 대조 전인 SKU — 빈 표 + 사유 */
function mockUnmatched(no: string, judge: SaleJudgementView): MarketEvidence {
  return {
    sellers: [],
    sellersNote: "아직 시장가 대조 전입니다 — [시장가 대조]를 누르면 채워집니다",
    sale: { basis: judge.basis, basisLabel: judge.basisLabel, judgement: judge.judgement, reason: judge.reason, price: null, myPrice: null, range: null, rematch: null },
    overseas: null,
    supplyLinks: { supply: `https://domeme.domeggook.com/s/${no}`, dome: `https://domeggook.com/${no}` },
    supply: null,
    supplyNote: SUPPLY_NOTE_SKU,
  };
}

/** 위탁·사입 두 칸 + 묶음 원가표 — 위탁 = 개당가 × N + 배송 3,000원 한 번 · 사입 = 최소 3개 매입 · 입고 배송비 몫 + 출고 3,000원 */
export function mockSupply(no: string, current: "supply" | "dome", cost: number, marketUnit: number | null, opt: { salePrice: number | null; domeFails?: boolean }): MarketSupply {
  const domeCost = Math.round(cost * 0.9);
  const side = (market: "supply" | "dome"): MarketSupplySide => {
    const min = market === "dome" ? 0.15 : 0.1;
    const unit = market === "dome" ? domeCost : cost;
    const failed = market === "dome" && opt.domeFails === true;
    const atSale = opt.salePrice !== null && !failed ? Math.round(opt.salePrice * (1 - MOCK_FEE) - unit - (market === "supply" ? 3000 : 1000 + 3000)) : null;
    return {
      market,
      label: market === "dome" ? "사입(도매꾹)" : "위탁(도매매)",
      url: market === "dome" ? `https://domeggook.com/${no}` : `https://domeme.domeggook.com/s/${no}`,
      current: current === market,
      available: !failed,
      reason: failed ? "도매꾹 조회 실패 — 상품이 없습니다(도매꾹 사입 미등록)" : null,
      unitPrice: failed ? null : unit,
      moq: failed ? null : market === "dome" ? 3 : 1,
      tiers: [],
      shipping: failed ? null : { text: "20개까지 3,000원 · 넘으면 20개마다 3,000원 더(초과 구간은 미실측 가설) · 선결제 — 셀러가 주문 때 냄", unknown: null, raw: `pay="선결제" · deli.${market}={"type":"수량별비례","tbl":"20+3000|20+3000"}` },
      minMarginRate: min,
      // 사입 = 묶음 원가표 1개 행과 같은 원가(개당가 + 입고 배송비 몫 1,000 + 출고 3,000)
      breakEven: failed ? null : Math.ceil((unit + (market === "supply" ? 3000 : 1000 + 3000)) / (1 - MOCK_FEE)),
      initialCapital: market === "dome" && !failed ? unit * 3 : null,
      atSale: atSale !== null && opt.salePrice !== null ? { price: opt.salePrice, marginUnit: atSale, marginRate: atSale / opt.salePrice, pass: atSale / opt.salePrice >= min } : null,
    };
  };
  const bundles = (s: MarketSupplySide): MarketBundleRow[] =>
    [1, 2, 3, 5].map((n) => {
      const buyQty = s.market === "dome" ? Math.max(3, n) : n;
      if (s.unitPrice === null) {
        return { units: n, buyQty, goodsCost: null, shipping: null, totalCost: null, perUnit: null, minMarginPrice: null, note: s.reason ?? "원가 미확인", marketPrice: null, recommended: null, vsMarket: "최소마진가 계산 불가 — 비교 불가", suggestedPrice: null };
      }
      const goods = s.unitPrice * n;
      const shipping = s.market === "dome" ? Math.round((3000 * n) / buyQty) + 3000 : 3000;
      const total = goods + shipping;
      const floor = mockFloor(total, s.minMarginRate);
      const mp = marketUnit === null ? null : marketUnit * n;
      return {
        units: n,
        buyQty,
        goodsCost: goods,
        shipping,
        totalCost: total,
        perUnit: Math.round(total / n),
        minMarginPrice: floor,
        note: s.market === "dome" ? `개당 ${krw(s.unitPrice)} × ${n} + 입고 배송비 몫 + 출고 택배비 3,000원` : `개당 ${krw(s.unitPrice)} × ${n} + 공급사 배송비 3,000원(한 주문에 한 번 · 선결제)`,
        marketPrice: mp,
        recommended: mp === null ? null : floor <= mp,
        vsMarket: mp === null ? "시장 개당가 모름 — 비교 불가" : floor <= mp ? `최소마진가가 시장 ${n}개 ${krw(mp)}보다 ${krw(mp - floor)} 쌈` : `최소마진가가 시장 ${n}개 ${krw(mp)}보다 ${krw(floor - mp)} 비쌈`,
        suggestedPrice: mp === null ? null : Math.ceil(Math.max(floor, mp) / 10) * 10,
      };
    });
  const supply = side("supply");
  const dome = side("dome");
  return {
    supply,
    dome,
    bundles: { supply: bundles(supply), dome: bundles(dome) },
    outboundShippingFee: 3000,
    marketUnit: marketUnit === null ? null : { price: marketUnit, n: 7, label: "판매가 판정의 예측가(같은 종류 7건 중앙값)" },
    marketUnitReason: marketUnit === null ? "판매가 미상 — 시장 판매가 근거가 없어 시장가와 비교하지 않고 판매가도 채우지 않습니다(직접 정하십시오)" : null,
  };
}
function alts(method: string): { status: number; body: OverseasAltRes } | null {
  if (method !== "POST") return null;
  return { status: 200, body: { ok: true, asOf: now(), query: "stainless spoon holder 3 slot", translated: true, translateNote: null, minMarginRate: 0.15, salePrice: 11900, fxReason: null, importRatesReady: true, cached: false, items: [
    { name: "Stainless Steel Utensil Holder 3 Compartment", site: "AliExpress", url: "https://www.aliexpress.com/item/1.html", currency: "USD", priceValue: 3.2, krw: 4320, landedKrw: 4670, shippingMissing: true, dutyLabel: "관세 8%(주방용품)", vatPrepay: 470, moq: "1", landedReason: null, marginUnit: 5100, marginRate: 0.43, pass: true },
    { name: "304 spoon holder drain rack", site: "1688", url: "https://detail.1688.com/offer/2.html", currency: "CNY", priceValue: 58, krw: 10900, landedKrw: 11770, shippingMissing: true, dutyLabel: "관세 8%(주방용품)", vatPrepay: 1180, moq: "2", landedReason: null, marginUnit: -2300, marginRate: -0.19, pass: false },
    { name: "Temu utensil caddy", site: "Temu", url: null, currency: null, priceValue: null, krw: null, landedKrw: null, shippingMissing: true, dutyLabel: null, vatPrepay: null, moq: null, landedReason: "가격을 읽지 못했습니다", marginUnit: null, marginRate: null, pass: null },
  ] } };
}
let marketLoaded = false;
/**
 * 해외 판정 — 서버(lib/overseasOpportunity.ts)와 같은 모양: 국내 시세는 키워드 표본이라 판매가 근거가 아니다 → 늘 판매가 미상·판단 보류.
 * 원가 = 수입원가 8,530원 · 최소마진 15%. 상품번호 끝자리 1 은 원화 환산가가 없어 수입원가 미확인인 경우.
 */
function overseasJudge(id: string): SaleJudgementView {
  const judge = noFx(id) ? judgeOf(null, null, 0.15, false, "수입원가 미확인 — 원화 환산가가 없어 수입원가를 계산할 수 없습니다") : judgeOf(8530, null, 0.15, false, null);
  return { ...judge, basisLabel: "판매가 미상 — 국내 키워드 시세 30건 중앙값 22,900원(키워드로 모은 표본이라 같은 종류 판매가 예측이 아님)" };
}
const noFx = (id: string) => id.endsWith("1");
/**
 * 방식별 원가·판정 흉내(CP-28) — 서버 lib/overseasOpportunity.ts modes 모양. 쿼리(운영자 입력)를 읽는다:
 *   구매대행 원가 = 상품 7,900 + 판매처 배송비 + 배대지 + 매출 부가세 차이(÷11) · 사입 개당 원가 = (상품×수량 + 운임) × 1.08 + 통관 + 입고 ÷ 수량
 *   국내 동일상품(samePrice·sameReviews ≥ 1)이 있어야 판매가 근거(동일상품), 아니면 판단 보류.
 */
function overseasModes(id: string, q: URLSearchParams): NonNullable<NonNullable<OverseasSku["opportunity"]>["modes"]> {
  const num = (k: string) => (q.get(k)?.trim() ? Number(q.get(k)) : null);
  const samePrice = num("samePrice");
  const sold = (num("sameReviews") ?? 0) > 0;
  const sell = samePrice && sold ? samePrice : null;
  const landed = !noFx(id);
  const goods = 7900;
  const fwd = num("forwarderKrw");
  const plat = num("platformShipping");
  const proxyCost = landed ? goods + (plat ?? 0) * 188 + (fwd ?? 0) + Math.round((goods + (fwd ?? 0)) / 11) : null;
  const qty = Math.max(2, num("orderQty") ?? 2);
  const freight = num("freightKrw");
  const customs = num("customsFeeKrw");
  const inbound = num("inboundKrw");
  const cif = goods * qty + (freight ?? 0);
  const stockCost = landed ? Math.round((cif * 1.08 + (customs ?? 0) + (inbound ?? 0)) / qty) : null;
  const out = num("outboundShipKrw");
  const line = (key: string, label: string, amountKrw: number, tag: "확인" | "가정" | "미확인", note: string, inCost = true) => ({ key, label, amountKrw, tag, note, inCost });
  const pricing = (cost: number | null) => (cost && sell ? { salePrice: sell - 100, originalPrice: sell - 100, originalPriceNote: "", range: { low: Math.ceil((cost + 300) / 0.73), high: sell - 100 }, minViablePrice: Math.ceil((cost + 300) / 0.73), floorBinding: "margin" as const, expected: { margin: Math.round((sell - 100) * 0.88 - cost - 300), marginRate: ((sell - 100) * 0.88 - cost - 300) / (sell - 100), breakEvenPrice: Math.ceil((cost + 300) / 0.88), effectiveFeeRate: 0.12, lines: [] }, fee: { rate: 0.109, source: "max" as const, label: "카테고리 미확인 — 상한 10.9%(흉내)" }, position: { anchor: sell, diff: -100, label: "동일상품보다 100원 아래(흉내)" }, ad: { status: "none" as const, includedInMargin: false as const, bid: null, cvr: null, perOrder: null, marginAfterAd: null, marginRateAfterAd: null, note: "광고비 미확인(흉내)" }, returns: { applied: false, note: "반품 충당 미적용(흉내)" }, reasons: ["흉내 추천가"] } : null);
  const judge = (cost: number | null) => judgeOf(cost, sell, 0.15, false, cost === null ? "원화 환산가가 없어 원가를 계산할 수 없습니다" : null);
  return {
    overseas_proxy: {
      mode: "overseas_proxy",
      costKrw: proxyCost,
      breakdown: landed
        ? [
            line("fx", "환율 1 CNY = 188원", 0, "확인", "open.er-api.com 참고 환율(흉내)", false),
            line("goods", "상품가 42 CNY", goods, "확인", "판매처 게시가 × 환율"),
            plat === null ? line("platformShipping", "판매처 배송비", 0, "미확인", "게시 배송비 없음 — 0 으로 계산(원가 하한)") : line("platformShipping", "판매처 배송비", plat * 188, "확인", "운영자 확인값 × 환율"),
            fwd === null ? line("forwarder", "배대지(국제 운송·국내 배송)", 0, "미확인", "배대지 요금 미입력 — 0 으로 계산(원가 하한)") : line("forwarder", "배대지(국제 운송·국내 배송)", fwd, "가정", "운영자 입력 요금 — 실주문 실측 전"),
            line("deMinimis", "주문 1건 상품가 USD 5.72 ≤ 한도 USD 150 → 관·부가세 면제", 0, "확인", "관세법 시행규칙 §45②1", false),
            line("inputVatGap", "매출 부가세 차이(해외 매입분 매입세액 공제 없음)", Math.round((goods + (fwd ?? 0)) / 11), "가정", "세무 확인 전 보수 기준"),
          ]
        : [],
      warnings: landed ? ["한 주문 26개까지 한도 안 — 쿠팡 최대 구매 수량을 이 값 이하로 두십시오", ...(fwd === null || plat === null ? ["배송비 일부가 미입력이라 원가는 하한입니다"] : [])] : ["환율이 없어 원화 원가를 계산할 수 없습니다"],
      judge: judge(proxyCost),
      pricing: pricing(proxyCost),
      ...(landed ? { deMinimis: { status: "exempt" as const, limitUsd: 150, goodsUsd: 5.72, maxUnitsWithinLimit: 26, basis: "관세법 시행규칙 §45②1" }, customerPaysTax: false } : {}),
    },
    overseas_stock: {
      mode: "overseas_stock",
      costKrw: stockCost,
      breakdown: landed
        ? [
            line("goods", `상품가 42 CNY × ${qty}개`, goods * qty, "확인", "판매처 게시가 × 환율"),
            freight === null ? line("freight", "국제 운임", 0, "미확인", "해운·항공 견적 미입력 — 0 으로 계산(원가 하한)") : line("freight", "국제 운임", freight, "가정", "운영자 입력 견적"),
            line("duty", "관세 8%", Math.round(cif * 0.08), "가정", "소비재 기본 8% · 판매용 수입이라 소액면세 없음"),
            customs === null ? line("customsFee", "통관수수료", 0, "미확인", "미입력 — 0 으로 계산(원가 하한)") : line("customsFee", "통관수수료", customs, "가정", "운영자 입력 견적"),
            inbound === null ? line("inbound", "국내 입고 운송", 0, "미확인", "미입력 — 0 으로 계산(원가 하한)") : line("inbound", "국내 입고 운송", inbound, "가정", "운영자 입력 견적"),
            line("importVat", "수입부가세 10%(선납 — 매입세액 공제로 회수)", Math.round(cif * 1.08 * 0.1), "확인", "원가가 아니라 운전자본", false),
            out === null ? line("outbound", "국내 출고 택배(개당)", 0, "미확인", "택배 계약 단가 미입력", false) : line("outbound", "국내 출고 택배(개당)", out, "가정", "운영자 입력 — 판매자 부담", false),
          ]
        : [],
      warnings: landed ? [`로트 ${qty}개를 팔기 전까지 운전자본이 묶입니다`] : ["환율이 없어 원화 원가를 계산할 수 없습니다"],
      judge: judge(stockCost),
      pricing: pricing(stockCost),
      ...(landed ? { lot: { qty, moq: 2, workingCapitalKrw: Math.round(cif * 1.08 * 1.1 + (customs ?? 0) + (inbound ?? 0)), vatPrepayKrw: Math.round(cif * 1.08 * 0.1) } } : {}),
    },
  };
}
function overseasOpportunity(id: string, q: URLSearchParams): NonNullable<OverseasSku["opportunity"]> {
  const judge = overseasJudge(id);
  const landed = !noFx(id);
  return {
    priceKrw: landed ? 7900 : null, shippingKrw: null, landedCostKrw: landed ? 8530 : null, shippingMissing: true, dutyKrw: landed ? 630 : null, vatPrepayKrw: landed ? 916 : null,
    ...(marketLoaded
      ? { marketSampleN: 30, soldSampleN: 12, marketLow: 12900, marketP25: 17900, marketMedian: 22900, marketP75: 29800, marketHigh: 45000 }
      : { marketSampleN: 0, soldSampleN: 0, marketLow: null, marketP25: null, marketMedian: null, marketP75: null, marketHigh: null }),
    floorPrice: judge.minMarginPrice, minMarginRate: 0.15, priceGapRatio: landed && marketLoaded ? 2.7 : null, priceGapWarning: false,
    note: landed ? "국제배송비 미확정 — 현재 수입원가는 하한입니다." : "원화 환산가가 없어 수입원가를 계산할 수 없습니다",
    judge,
    same: q.get("sameUrl") ? { url: q.get("sameUrl")!, price: Number(q.get("samePrice") ?? 0), reviewCount: q.get("sameReviews") ? Number(q.get("sameReviews")) : null } : null,
    modes: overseasModes(id, q),
  };
}
/** 초안 만들기 흉내 — 운영은 POST …/overseas/{platform}/{id}/draft(lib/overseasDraft.ts). 늘 mock-drafts 의 해외 초안을 연다 */
function overseasDraft(): { status: number; body: OverseasDraftRes } {
  return { status: 200, body: { ok: true, asOf: now(), draftId: "ovs-p-1688-123456@2026-10-10", existing: false, note: "초안 만듦 — 판정 추천 · 추천 판매가 19,800원 · 상품코드 OVS-P-1688-123456(흉내)" } };
}
function overseas(method: string, url: URL, platform: string, id: string, market: boolean): { status: number; body: OverseasSkuRes | { ok: false; reason: string } } {
  if (market && method === "POST") marketLoaded = true;
  const keyword = url.searchParams.get("keyword") ?? "";
  const sku: OverseasSku = {
    platform: platform as OverseasSku["platform"], platformLabel: platform === "1688" ? "1688" : platform === "temu" ? "Temu" : "AliExpress", id, keyword, title: "코르크 요가매트 5mm 친환경 TPE 양면",
    image: null, url: "https://detail.1688.com/offer/5.html", currency: "CNY", priceOriginal: 42, priceKrw: noFx(id) ? null : 7900, fxRate: noFx(id) ? null : 188, shippingOriginal: null, moq: 2, seller: "义乌某工厂", rating: 4.7, reviewCount: 311, salesText: "월 3천+",
    firstSeen: "2026-09-18T02:00:00Z", lastSeen: "2026-09-23T02:00:00Z", sourceNote: "검색 인덱스 경유 — 원문 시점 보증 못 함",
    market: marketLoaded ? { collectedAt: now(), sampleN: 38, attempts: [{ platform: "naver", ok: true, itemCount: 30, reason: "" }, { platform: "coupang", ok: false, itemCount: 0, reason: "크롤러 시간 초과" }] } : null,
    // 운영과 같이 시세 조회 전에도 방식별 판정을 싣는다(분포 칸은 0건)
    opportunity: overseasOpportunity(id, url.searchParams),
    legal: LEGAL_OK,
    registerHref: null,
    registerDisabledReason: null,
  };
  return { status: 200, body: { ok: true, asOf: now(), sku } };
}
