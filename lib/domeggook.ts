import { env } from "./env.ts";
import type { ShippingRule } from "./supplyCompare.ts";

const URL_BASE = "https://domeggook.com/ssl/api/";

export type Market = "dome" | "supply"; // dome=사입, supply=위탁(도매매)

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; status: number | null; reason: string };

export interface SupplyItem {
  no: string;
  title: string;
  thumb: string;
  seller: string;
  /** 시장(market) 기준 매입가 */
  price: number;
  /** 최소 구매 수량 */
  unitQty: number;
  shippingFee: number;
  /** 'P'=선불(셀러 부담) / 'C'=착불(구매자 부담) */
  shippingBearer: string;
  fromOversea: boolean;
  url: string;
}

export interface SupplyDetail {
  no: string;
  /** 상세의 basis.title — 리스트 검색 없이 제목을 얻는다 */
  title: string;
  /** 조회한 시장(deli.supply/deli.dome)의 공급 배송비 원문. 고객 무료배송 원가는 shippingCostForSale로 계산한다. */
  shippingFee: number;
  shippingBearer: string;
  /** **조회한 시장 칸**(위탁 deli.supply · 사입 deli.dome)의 배송비 규칙 원본(수량별 계산용 — lib/supplyCompare.ts shippingForUnits). 칸이 없거나 수량별로 못 셀 때는 rule.unknown 에 사유 */
  shippingRule: ShippingRule;
  /** 개당 매입가 — **최소 수량 구간** 기준(가장 비싼 쪽). 소량 시작을 전제로 보수적으로 잡는다 */
  priceDome: number;
  priceSupply: number;
  /** 수량별 계단가. 비어 있으면 단일가 상품 */
  priceDomeTiers: PriceTier[];
  priceSupplyTiers: PriceTier[];
  /** 도매꾹이 정한 최소 재판매가 — 판매가 하한의 실데이터 */
  resaleMinimum: number;
  returnShippingFee: number;
  inventory: number;
  /** 사입(도매꾹) 최소 주문 수량 — 초기 자본을 결정한다 */
  domeMoq: number;
  /**
   * 구매 단위(qty.supplyUnit · qty.domeUnit). 실측(2026-09-24, 20건): 전부 1.
   * 1 이 아니면 "개당가 × 단위" 인지 공식 문서로 확인하지 못했다 — lib/margin.ts purchaseCost 가 원가 미확인으로 돌린다.
   * null = 필드가 없거나 0·형식 오류(parseUnit) — 1 로 메우지 않는다(원가 미확인 — 구매 단위 미상).
   */
  supplyUnit: number | null;
  domeUnit: number | null;
  country: string;
  manufacturer: string;
  /** 대부분 '상세페이지 참조' 같은 placeholder — GTIN 자동화의 한계 */
  model: string;
  /** 🔴 쿠팡 등록용 대표이미지. 리스트의 thumb(150px)은 최소요건 미달이라 반드시 이걸 쓴다 */
  thumbOriginal: string;
  /** 공급사가 이미지 외부 사용을 허용했는지.
   *  공식 getItemView 계약상 false면 다른 마켓·샵에서 사용할 수 없으므로 등록 게이트로 쓴다. */
  imageReusable: boolean;
  /** 공급처 인증정보 제공 여부. 공식 상세 API safetyCert 근거이며 유효한 인증임을 뜻하지 않아 승인 판정에 쓰지 않는다. */
  hasSafetyCert: boolean;
  categoryPath: string[];
  /** 원산지 원문(예: '수입산_아시아_중국' · '국산' · '수입산__') */
  countryRaw: string;
  /** 원문에서 뽑은 국가명. 분할 실패 시 원본 그대로 */
  countryName: string;
  /**
   * 살 수 있는 옵션 조합 수 — 이 시장 판매·숨김 아님·재고 있음(parseSupplyOptions 결과 중). 상세페이지 "N가지 옵션" 문구(lib/draftCopy.ts)에 나간다 —
   * 숨김·품절까지 세면 올리지 않는 옵션까지 약속하게 된다. 옵션이 없거나 옵션 원본을 못 읽었으면 1(못 읽은 사유는 optionsError)
   */
  optionCount: number;
  /** 매입처 옵션(selectOpt 조합) — 조합이 1개 이하면 null. 쿠팡 옵션 등록(아이템 여러 개)의 재료 */
  options: SupplyOptions | null;
  /** selectOpt 를 읽지 못한 사유(모르는 type·깨진 JSON·키가 set 과 안 맞음). 읽었거나 옵션이 없으면 null */
  optionsError: string | null;
  sellerType: string;
  categoryCode: string;
  /**
   * 출고 속도 — 공식 getItemView(상품상세정보조회 문서, 2026-10-01 확인):
   *   deli.periodDeli "상품준비기간 숫자값(0~30) 0은 즉시배송, 1은 내일배송" · deli.sendAvg "결제 후 평균 N일 내에 송장정보가 입력됨"(실측 평균)
   *   deli.wating "즉시배송가능·1일 소요·2일이상 소요". null = 응답에 없음(모름 — 0 으로 메우지 않는다).
   */
  shipSpeed: { prepDays: number | null; sendAvgDays: number | null; waiting: string };
  /** 제주·도서산간 추가 배송비(deli.feeExtra). null = 모름 */
  extraFee: { jeju: number | null; islands: number | null };
  /**
   * 공급사(사업자회원) — seller.company. 위탁판매 개인정보 처리위탁 고지의 수탁자 이름(lib/detailPage.ts consignmentNotice).
   * null = 개인 정회원(공식 문서: "본 항목이 없는 경우, 개인정회원")
   */
  supplierCompany: { name: string; cno: string; phone: string } | null;
  /** 공급사 휴가기간(seller.vacation) — 이 기간 주문은 출고가 안 된다. 없으면 null */
  vacation: { start: string; end: string; days: number | null } | null;
}

/** 숫자 칸 — 응답에 없거나 숫자가 아니면 null(0 으로 메우지 않는다) */
function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** 상세의 seller·deli → 출고 속도·추가 배송비·공급사·휴가(순수 함수 — 시험 대상) */
export function parseShipAndSeller(g: Record<string, unknown>): Pick<SupplyDetail, "shipSpeed" | "extraFee" | "supplierCompany" | "vacation"> {
  const deli = (g.deli ?? {}) as Record<string, unknown>;
  const extra = (deli.feeExtra ?? {}) as Record<string, unknown>;
  const seller = (g.seller ?? {}) as Record<string, unknown>;
  const company = seller.company as Record<string, unknown> | undefined;
  const vac = seller.vacation as Record<string, unknown> | undefined;
  const companyName = company ? String(company.name ?? "").trim() : "";
  const vacStart = vac ? String(vac.startDate ?? "").trim() : "";
  const vacEnd = vac ? String(vac.endDate ?? "").trim() : "";
  return {
    shipSpeed: { prepDays: numOrNull(deli.periodDeli), sendAvgDays: numOrNull(deli.sendAvg), waiting: String(deli.wating ?? "").trim() },
    extraFee: { jeju: numOrNull(extra.jeju), islands: numOrNull(extra.islands) },
    supplierCompany: companyName ? { name: companyName, cno: String(company!.cno ?? "").trim(), phone: String(company!.phone ?? "").trim() } : null,
    vacation: vacStart || vacEnd ? { start: vacStart, end: vacEnd, days: numOrNull(vac!.days) } : null,
  };
}

function num(v: unknown): number {
  // 여러 숫자가 든 설명 문자열을 하나의 거대 숫자로 이어 붙이지 않는다.
  const token = /-?[\d,]+/.exec(String(v ?? ""))?.[0] ?? "";
  const n = parseInt(token.replace(/,/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/** 공급가/배송비 금액 칸: 설명·조건·음수를 0원으로 오인하지 않는다. */
function money(v: unknown): number | null {
  const raw = String(v ?? "").trim();
  if (!/^\d[\d,]*\s*원?$/.test(raw)) return null;
  const n = Number(raw.replace(/[,\s원]/g, ""));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * 구매 단위(qty.supplyUnit · qty.domeUnit) — 양의 정수(숫자 또는 숫자만 든 문자열)만 받는다.
 * 🔴 없음·0·형식 오류는 null 이다. `num() || 1` 로 메우면 모르는 단위가 "1개"라는 주장이 되어 원가가 확정돼 버린다.
 */
export function parseUnit(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

/** 수량별 계단가 한 구간 */
export interface PriceTier {
  /** 이 수량 이상일 때 */
  qty: number;
  /** 개당 가격 */
  price: number;
}

/**
 * 도매꾹 가격 파싱.
 *
 * 🔴 응답이 두 형태로 온다(실측 2026-08-03):
 *      단일가   `"6500"`
 *      계단가   `"1+3900|5+3890|10+3880|30+3870|50+3860"`  = `수량+개당가` 를 `|` 로 이어붙인 것
 *
 * ⚠️ 계단가를 `num()` 에 넣으면 구분자만 지우고 숫자가 **이어붙는다** —
 *    `"1+9700|20+9650|…"` → 1,970,020,965,040,…원 이라는 천문학적 값이 나온다(실측 버그).
 *    반드시 이 함수로 파싱한다.
 */
export function parsePrice(v: unknown): { price: number; tiers: PriceTier[] } {
  const raw = String(v ?? "").trim();
  if (!raw) return { price: 0, tiers: [] };
  if (!raw.includes("+")) return { price: money(raw) ?? 0, tiers: [] };

  const tiers: PriceTier[] = [];
  for (const part of raw.split("|")) {
    const [q, p] = part.split("+");
    const qty = parseUnit(q);
    const price = money(p);
    if (part.split("+").length !== 2 || qty == null || price == null || price <= 0) return { price: 0, tiers: [] };
    tiers.push({ qty, price });
  }
  if (tiers.length === 0) return { price: 0, tiers: [] };

  tiers.sort((a, b) => a.qty - b.qty);
  // 대표가는 **최소 수량 구간**의 가격 = 가장 비싼 쪽. 부업 셀러는 소량으로 시작하므로
  // 대량 할인가를 기본값으로 보여주면 마진을 과대평가하게 된다.
  return { price: tiers[0].price, tiers };
}

/**
 * 🔴 전역 호출 간격 — 수집 파이프라인·화면 온디맨드·상품 대조가 같은 API 를 동시에 때리면
 *    도매꾹이 HTTP 429 를 던져 화면까지 죽는다(실사고 2026-08-26 "도매매 연결이 안 되네").
 *    프로세스 안의 모든 호출을 한 줄로 세워 최소 간격을 보장하고, 429 는 잠깐 쉬고 재시도한다.
 */
const CALL_GAP_MS = 700;
const RETRY_429_DELAYS_MS = [1_500, 4_000];
let callChain: Promise<void> = Promise.resolve();

function throttled<T>(task: () => Promise<T>): Promise<T> {
  const run = callChain.then(async () => {
    const out = await task();
    await new Promise((resolve) => setTimeout(resolve, CALL_GAP_MS));
    return out;
  });
  // 체인은 실패해도 계속 흘러야 한다 — 한 번의 오류가 뒤 호출 전부를 죽이면 안 된다
  callChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function call<T>(
  params: Record<string, string | number>,
): Promise<Result<T>> {
  const key = env().DOMEGGOOK_API_KEY;
  if (!key) {
    return { ok: false, status: null, reason: "DOMEGGOOK_API_KEY 가 .env 에 없습니다" };
  }
  const qs = new URLSearchParams({
    ver: "4.0",
    aid: key,
    om: "json",
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
  });
  try {
    let res: Response;
    let text: string;
    let attempt = 0;
    for (;;) {
      res = await throttled(() =>
        fetch(`${URL_BASE}?${qs}`, {
          headers: { "User-Agent": "Mozilla/5.0" },
          cache: "no-store",
        }),
      );
      text = await res.text();
      if (res.status !== 429 || attempt >= RETRY_429_DELAYS_MS.length) break;
      await new Promise((resolve) => setTimeout(resolve, RETRY_429_DELAYS_MS[attempt]));
      attempt += 1;
    }
    if (res.status === 429) {
      return {
        ok: false,
        status: 429,
        reason: "도매꾹 호출 한도 초과(429) — 잠시 뒤 자동으로 풀립니다. 수집과 화면 조회가 겹치면 잦아집니다",
      };
    }
    if (!res.ok) {
      // 🔴 본문 없는 HTTP 오류가 "도매꾹 조회 실패: " 처럼 사유 없이 뜨던 실사고(2026-08-26)
      return {
        ok: false,
        status: res.status,
        reason: text.slice(0, 300).trim() || `HTTP ${res.status} — 응답 본문 없음`,
      };
    }
    const json = JSON.parse(text);
    // 도매꾹은 HTTP 200 으로 에러를 돌려준다 — 조용히 넘기지 않는다
    if (json.errors) {
      return {
        ok: false,
        status: 200,
        reason:
          `${json.errors.dcode ?? ""} ${json.errors.dmessage ?? json.errors.message ?? ""}`.trim() ||
          "도매꾹이 오류를 반환했으나 사유를 주지 않았습니다",
      };
    }
    return { ok: true, data: json as T };
  } catch (err) {
    return {
      ok: false,
      status: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

interface ListRaw {
  domeggook: {
    header?: { numberOfItems?: number | string };
    list?: { item?: unknown };
  };
}

/**
 * 정렬 — 공식 문서(openapi.domeggook.com 상품리스트, 2026-09-05 확인) 의 `so` 값 그대로.
 *   se 정확도 · rd 랭킹순 · ha 인기순 · aa 저가순 · ad 고가순 · sd 신규판매자순 ·
 *   qa 적은판매단위순 · qd 많은판매단위순 · da 최근등록순
 */
export type SupplySort = "se" | "rd" | "ha" | "aa" | "ad" | "sd" | "qa" | "qd" | "da";

/** 키워드로 매입 후보 검색. totalCount 는 공급 지표(네이버 total 대체)로도 쓴다. */
export async function searchSupply(
  keyword: string,
  market: Market = "supply",
  size = 20,
  options: { sort?: SupplySort } = {},
): Promise<Result<{ totalCount: number; items: SupplyItem[] }>> {
  const r = await call<ListRaw>({
    mode: "getItemList",
    market,
    kw: keyword,
    sz: size,
    ...(options.sort ? { so: options.sort } : {}),
  });
  if (!r.ok) return r;

  const rawTotal = r.data.domeggook?.header?.numberOfItems;
  const parsedTotal = Number(String(rawTotal ?? "").replace(/,/g, ""));
  if (rawTotal == null || !Number.isFinite(parsedTotal) || parsedTotal < 0) {
    return {
      ok: false,
      status: 200,
      reason: `도매꾹 응답의 header.numberOfItems가 없거나 비수치입니다: ${String(rawTotal)}`,
    };
  }

  const raw = r.data.domeggook?.list?.item;
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const items: SupplyItem[] = arr.map((x) => {
    const it = x as Record<string, unknown>;
    const deli = (it.deli ?? {}) as Record<string, unknown>;
    return {
      no: String(it.no ?? ""),
      title: String(it.title ?? ""),
      thumb: String(it.thumb ?? ""),
      seller: String(it.nick ?? ""),
      price: num(it.price),
      unitQty: num(it.unitQty) || 1,
      shippingFee: num(deli.fee),
      shippingBearer: String(deli.who ?? ""),
      fromOversea: String(deli.fromOversea) === "true",
      url: String(it.url ?? ""),
    };
  });

  return {
    ok: true,
    data: { totalCount: Math.round(parsedTotal), items },
  };
}

/** 상품 상세. **market 파라미터가 필수** — 빠지면 PARAMETER_ERROR. */
export async function supplyDetail(
  no: string,
  market: Market = "supply",
): Promise<Result<SupplyDetail>> {
  const r = await call<{ domeggook: Record<string, unknown> }>({
    mode: "getItemView",
    no,
    market,
  });
  if (!r.ok) return r;

  const g = r.data.domeggook ?? {};
  const price = (g.price ?? {}) as Record<string, unknown>;
  const resale = (price.resale ?? {}) as Record<string, unknown>;
  const detail = (g.detail ?? {}) as Record<string, unknown>;
  const ret = (g.return ?? {}) as Record<string, unknown>;
  const qty = (g.qty ?? {}) as Record<string, unknown>;
  const cat = (g.category ?? {}) as Record<string, unknown>;
  const thumb = (g.thumb ?? {}) as Record<string, unknown>;
  const license = ((g.desc ?? {}) as Record<string, unknown>).license as
    | Record<string, unknown>
    | undefined;
  const parents = ((cat.parents ?? {}) as Record<string, unknown>).elem;
  const current = (cat.current ?? {}) as Record<string, unknown>;

  const path = [
    ...(Array.isArray(parents)
      ? parents.map((p) => String((p as Record<string, unknown>).name ?? ""))
      : []),
    String(current.name ?? ""),
  ].filter(Boolean);

  const certs = detail.safetyCert;
  const certRows = Array.isArray(certs) ? certs : certs && typeof certs === "object" ? [certs] : [];
  // 공급자가 인증정보를 제공했다는 사실만 기록. 인증 유효성/상품 일치 확인을 대신하지 않는다.
  const hasCert = certRows.some((c) => String((c as Record<string, unknown>).cert) === "Y");

  const basis = (g.basis ?? {}) as Record<string, unknown>;
  // ⚠️ 상세의 deli 는 리스트와 구조가 다르다.
  //    리스트: {fee, who}  /  상세: {method, pay, dome:{type,fee|tbl}, supply:{type,fee|tbl}}
  //    상세에는 who 가 없고 `pay` 가 누가 내는지를 문장으로 준다.
  //      "구매자(선불,착불)선택" → 구매자가 낸다 → 셀러 부담 0 (C)
  //      "판매자(무료배송)"      → 셀러가 낸다 (P)
  //      "선결제"               → 주문 때 셀러가 결제한다 (P)
  //    실측 2026-08-02: 이 상품의 리스트 who = "C" 였는데 초기 파싱이 P 로 오판해
  //    배송비 3,000원을 마진에서 잘못 차감했다(마진 -1,958 → 실제 +1,042).
  const deli = (g.deli ?? {}) as Record<string, unknown>;
  const shipping = shippingFromDeli(deli, market);
  // 🔴 배송비를 못 읽으면 0 으로 두지 않는다 — 0 은 "무료"라는 주장이고, 그 위에서 계산한 마진은 거짓 흑자다.
  if (shipping.fee == null) {
    return {
      ok: false,
      status: 200,
      reason: `배송비 형식을 모릅니다 — deli.pay=${JSON.stringify(deli.pay ?? null)} deli.${market}=${JSON.stringify(deli[market] ?? null).slice(0, 120)} (lib/domeggook.ts shippingFromDeli 에 형식을 추가하십시오)`,
    };
  }
  const fee = shipping.fee;
  const bearer = shipping.bearer;
  const opts = parseSupplyOptions(g.selectOpt, market);

  return {
    ok: true,
    data: {
      no,
      title: String(basis.title ?? ""),
      shippingFee: fee,
      shippingBearer: bearer,
      shippingRule: shipping.rule,
      // 🔴 계단가 형식이 올 수 있다 — num() 을 직접 쓰면 숫자가 이어붙는다(parsePrice 주석 참조)
      priceDome: parsePrice(price.dome).price,
      priceSupply: parsePrice(price.supply).price,
      priceDomeTiers: parsePrice(price.dome).tiers,
      priceSupplyTiers: parsePrice(price.supply).tiers,
      resaleMinimum: money(resale.minimum ?? resale.minumum) ?? 0,
      returnShippingFee: num(ret.deliAmt),
      inventory: num(qty.inventory),
      domeMoq: num(qty.domeMoq) || 1,
      supplyUnit: parseUnit(qty.supplyUnit),
      domeUnit: parseUnit(qty.domeUnit),
      country: String(detail.country ?? ""),
      countryRaw: String(detail.country ?? ""),
      countryName: parseCountry(String(detail.country ?? "")),
      optionCount: opts.options ? Math.max(1, opts.options.items.filter((it) => it.sellable && !it.hidden && it.stock > 0).length) : 1,
      options: opts.options,
      optionsError: opts.error,
      sellerType: String(((g.seller ?? {}) as Record<string, unknown>).type ?? ""),
      categoryCode: String(current.code ?? ""),
      manufacturer: String(detail.manufacturer ?? ""),
      model: String(detail.model ?? ""),
      thumbOriginal: String(thumb.original ?? ""),
      imageReusable: String(license?.usable) === "true",
      hasSafetyCert: hasCert,
      categoryPath: path,
      ...parseShipAndSeller(g),
    },
  };
}

/**
 * 상세 응답의 deli 전체 → 1건 주문의 배송비와 부담 주체.
 *
 * 🔴 `pay` 가 먼저다. 실측(2026-09-06 자동 실행, 실상품 12건 원문): 무료배송 상품은 `pay:"무료배송"` 이고
 *    `supply` 칸은 **null** 이거나 `{type:"고정배송비"}` 에 fee 가 없다 — 칸만 보면 "형식 모름"으로 떨어져 탈모샴푸 6/6·철제선반 5/6 이
 *    상세 조회 실패로 버려졌다(목록 API 는 같은 상품을 fee 0·who S 로 준다). "무료"가 있으면 셀 모양과 무관하게 0원·S 다.
 *    부담 주체: 판매자(무료배송)→S · 구매자(선불,착불)선택→C · 선결제→P(주문 때 셀러가 낸다) · 그 밖은 P(보수적).
 * fee와 rule은 모두 조회한 시장 칸이다. 사입 입고비를 위탁 배송비로 대체하지 않는다.
 * 고객 출고 배송비·입고비 배부는 lib/supplyCompare.ts shippingCostForSale에서 계산한다.
 */
export function shippingFromDeli(
  deli: Record<string, unknown>,
  market: Market,
): { fee: number | null; bearer: "S" | "P" | "C"; rule: ShippingRule } {
  // 공식 getItemView: supply 배송 설정이 없으면 dome 설정, supply.pay가 있으면 공통 pay보다 우선.
  const slot = market === "supply" && deli.supply == null ? "dome" : market;
  const cellRaw = deli[slot];
  const marketCell = (cellRaw && typeof cellRaw === "object" ? cellRaw : {}) as Record<string, unknown>;
  const payText = String(market === "supply" ? marketCell.pay ?? deli.pay ?? "" : deli.pay ?? "");
  const raw = `pay=${JSON.stringify(payText)} · deli.${slot}=${JSON.stringify(cellRaw ?? null)}`.slice(0, 240);
  if (/무료/.test(payText)) return { fee: 0, bearer: "S", rule: { type: "무료배송", bearer: "S", fee: 0, perUnits: null, raw, unknown: null } };
  const bearer: "P" | "C" = payText.includes("판매자") ? "P" : payText.includes("구매자") || /^착불$/.test(payText.trim()) ? "C" : "P";
  const rule: ShippingRule =
    cellRaw == null || typeof cellRaw !== "object"
      ? { type: "", bearer, fee: null, perUnits: null, raw, unknown: `도매꾹 상세에 deli.${market} 칸이 없습니다 — 이 시장의 수량별 배송비를 모릅니다` }
      : { ...parseShippingRule(cellRaw as Record<string, unknown>), bearer, raw };
  return { fee: parseDeliFee(marketCell), bearer, rule };
}

/**
 * 배송비 한 칸 → 수량별 계산 규칙(부담 주체·원문은 shippingFromDeli 가 채운다).
 * 계산할 수 있는 형식은 무료·고정배송비·**모든 구간이 같은** 수량별비례뿐이다. 나머지는 unknown 사유 — 첫 금액으로 때우지 않는다.
 */
function parseShippingRule(cell: Record<string, unknown>): Omit<ShippingRule, "bearer" | "raw"> {
  const type = String(cell.type ?? "");
  const unknown = (why: string) => ({ type, fee: null, perUnits: null, unknown: why });
  if (/무료/.test(type)) return { type, fee: 0, perUnits: null, unknown: null };
  const hasFee = cell.fee != null && String(cell.fee).trim() !== "";
  if (type === "고정배송비") {
    const fee = hasFee ? money(cell.fee) : null;
    return fee != null ? { type, fee, perUnits: null, unknown: null } : unknown("고정배송비인데 금액(fee)이 없거나 형식이 올바르지 않습니다");
  }
  if (type === "수량별비례" || type === "수량별차등") {
    const tbl = String(cell.tbl ?? "").trim();
    const segments = tbl.split("|").map((s) => /^\s*(\d+)\s*\+\s*([\d,]+)\s*$/.exec(s));
    if (!tbl || segments.some((m) => m == null)) return unknown(`${type} 구간표(tbl) 형식을 모릅니다`);
    const tiers = segments.map((m) => ({ qty: Number(m![1]), fee: Number(m![2].replace(/,/g, "")) }));
    if (tiers.some((t) => !Number.isSafeInteger(t.qty) || t.qty <= 0 || !Number.isSafeInteger(t.fee) || t.fee < 0)) return unknown(`${type} 구간 수량/금액이 올바르지 않습니다`);
    if (type === "수량별비례" && tiers.length > 2) return unknown("수량별비례 3구간 이상은 공식 문서 예시에 없어 해석하지 않습니다");
    if (type === "수량별차등") {
      tiers.sort((a, b) => a.qty - b.qty);
      if (new Set(tiers.map((t) => t.qty)).size !== tiers.length) return unknown("수량별차등에 같은 수량의 중복 구간이 있습니다");
    }
    return { type, fee: tiers[0].fee, perUnits: type === "수량별비례" && tiers.every((t) => t.qty === tiers[0].qty && t.fee === tiers[0].fee) ? tiers[0].qty : null, tiers, unknown: null };
  }
  return unknown(`모르는 배송비 형식 type=${JSON.stringify(cell.type ?? null)}`);
}

/**
 * 상세 응답의 배송비 한 칸(deli.supply / deli.dome) → **1건(최소 수량) 주문의 배송비**.
 *
 * 🔴 실측(2026-09-05, 실상품 14건 원문): 형식이 셋이다.
 *   · `{type:"고정배송비", fee:3000|"2500"}`          → fee 그대로
 *   · `{type:"수량별비례", tbl:"30+3000|30+3000"}`     → 30개마다 3,000원 — 1건 주문은 첫 구간 3,000원
 *   · `{type:"수량별차등", tbl:"1+3000|100+3000"}`     → 1개 이상 3,000 / 100개 이상 3,000 — 첫 구간
 *   `num(fee)` 만 읽던 옛 파서는 tbl 형식 4/14건을 **0원(무료)** 로 읽었고, 그 위에서 120원짜리 상품이
 *   "마진 10%" 로 초안까지 갔다(실제는 배송비 3,000원이라 주문마다 -2,984원). 위 표기와 다른 형식은 null 이다 —
 *   호출부가 실패로 올리지, 0 으로 때우지 않는다.
 */
export function parseDeliFee(cell: Record<string, unknown>): number | null {
  const type = String(cell.type ?? "");
  if (cell.fee != null && String(cell.fee).trim() !== "") return money(cell.fee);
  if (/무료/.test(type)) return 0;
  const tbl = String(cell.tbl ?? "").trim();
  if (tbl) {
    const first = tbl.split("|")[0] ?? "";
    const m = /^\s*(\d+)\s*\+\s*([\d,]+)\s*$/.exec(first);
    if (m) return parseInt(m[2].replace(/,/g, ""), 10);
    return null;
  }
  return null;
}

/** 상세설명 HTML 에서 이미지 URL 을 뽑는다. 비전 추출의 입력이 된다. */
export async function detailImages(
  no: string,
  market: Market = "supply",
): Promise<Result<string[]>> {
  const r = await supplierDetailContent(no, market);
  if (!r.ok) return r;
  return { ok: true, data: imageUrlsFromHtml(r.data.sections.map((s) => s.html).join("\n")) };
}

/** 상세설명 칸 — item 상품 설명 · deli 배송 안내 · event 행사 안내 · otherItem 공급사 다른 상품 소개 */
export type DetailSectionKey = "item" | "deli" | "event" | "otherItem";
export const DETAIL_SECTION_KEYS: readonly DetailSectionKey[] = ["item", "deli", "event", "otherItem"];

/**
 * 공급사 상세설명 원문(getItemView desc.contents) — 칸마다 HTML · 태그를 뺀 글 · 사진 주소.
 * 빈 칸 자동 채우기(lib/supplierRead.ts)가 "공급사가 정말 안 줬나"를 판정하는 재료다(글과 사진 글자를 **전부** 읽은 뒤에만 '공급사 미제공').
 * desc.contents 가 문자열이면 item 한 칸으로 본다.
 */
export async function supplierDetailContent(
  no: string,
  market: Market = "supply",
): Promise<Result<{ sections: { key: DetailSectionKey; html: string; text: string; images: string[] }[] }>> {
  const r = await call<{ domeggook: Record<string, unknown> }>({
    mode: "getItemView",
    no,
    market,
  });
  if (!r.ok) return r;
  const desc = (r.data.domeggook?.desc ?? {}) as Record<string, unknown>;
  const contents = desc.contents;
  const raw: [DetailSectionKey, string][] = typeof contents === "string"
    ? [["item", contents]]
    : contents && typeof contents === "object"
      ? DETAIL_SECTION_KEYS.map((key) => [key, String((contents as Record<string, unknown>)[key] ?? "")])
      : [];
  return { ok: true, data: { sections: raw.map(([key, html]) => ({ key, html, text: htmlText(html), images: imageUrlsFromHtml(html) })) } };
}

/** HTML → 글(태그·스크립트·스타일 제거, 줄 단위) */
export function htmlText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    // 숫자 문자 참조(&#160; · &#x27;) — 실측(2026-10-11 운영 공급사 상세): "&#160; &#160;- 기본 배송비 …" 가 글에 그대로 남았다
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * 상세설명 HTML → 이미지 URL 목록(순서 유지·중복 제거).
 * 🔴 따옴표 종류를 가리지 않는다. 실측(2026-09-05, 요가매트 53971425): 공급사 HTML 이 `<img src='…' />` **홑따옴표**라
 *    `src="…"` 만 잡던 옛 정규식이 0장을 냈고, 그 초안은 사진도 사양 판독도 없이 나갔다. `//cdn…` 은 https 로 보정한다.
 */
export function imageUrlsFromHtml(html: string): string[] {
  const urls = [...html.matchAll(/<img[^>]*?\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))/gi)]
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? "").trim())
    .map((u) => (u.startsWith("//") ? `https:${u}` : u))
    .filter((u) => /^https?:\/\//i.test(u));
  return [...new Set(urls)];
}

/**
 * 원산지 파싱 — '수입산_아시아_중국'(언더바 3분할) · '국산' · '중국' · '수입산__'(하위 공백)
 * 이 혼재한다(실측 2026-08-04). 분할에 실패하면 **원본을 그대로 돌려준다**(지어내지 않는다).
 */
export function parseCountry(raw: string): string {
  const t = (raw ?? "").trim();
  if (!t) return "";
  if (!t.includes("_")) return t;
  const parts = t.split("_").map((x) => x.trim()).filter(Boolean);
  // '수입산_아시아_중국' → 중국 / '수입산__' → 수입산
  return parts.length > 1 ? parts[parts.length - 1] : parts[0] || t;
}

/** 매입처 옵션 조합 한 줄 — selectOpt.data 한 칸(화면 계약 ui/src/lib/api/contract/drafts.ts SupplyOptionItem 과 같은 모양) */
export interface SupplyOptionItem {
  /** 조합 키 — 단계별 두 자리 번호를 "_" 로 잇는다("00" · "00_01"). 발주·재고 감시가 이 키로 옵션을 찾는다 */
  key: string;
  /** 단계(sets) 순서대로 값 */
  values: string[];
  /** 도매꾹 조합 이름(data[key].name) — "네이비/95(115)". 쿠팡 아이템 이름으로 쓴다 */
  label: string;
  /** 이 시장의 옵션 추가금(위탁 supPrice · 사입 domPrice). 옵션 원가 = 기본 공급가 + 추가금 */
  addPrice: number;
  /** 옵션 재고(qty) */
  stock: number;
  /** 이 시장에서 파는 옵션인가(위탁 sup · 사입 dom = "1") */
  sellable: boolean;
  /** 못 사는 옵션 — 공급사 옵션 상태 hid 가 판매중이 아님("1" 판매종료 · "2" 숨김, optHid). 도매꾹이 주문을 막는다 */
  hidden: boolean;
  /** hidden 의 까닭이 판매종료(hid "1")인가 — 거절·경보 문구를 숨김과 가른다. 이 칸이 없는 옛 기록은 숨김으로 말한다 */
  ended?: boolean;
}

export interface SupplyOptions {
  sets: { name: string; values: string[] }[];
  items: SupplyOptionItem[];
}

/** "0"·"-500"·"1,000"·숫자 → 정수. 그 밖은 null(0 으로 메우지 않는다) */
function optInt(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/,/g, "");
  return /^-?\d+$/.test(t) ? Number(t) : null;
}

/** 숫자·글자 칸 → 다듬은 글자. 그 밖은 "" */
function optCode(v: unknown): string {
  return typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
}

/** "0"/"1"(또는 0/1) → 불리언. 그 밖은 null */
function optFlag(v: unknown): boolean | null {
  const t = optCode(v);
  return t === "1" ? true : t === "0" ? false : null;
}

/**
 * 옵션 상태 hid. 도매꾹 옵션 선택 스크립트(js_itemSelectOption2.php, 2026-10-14 확인) 기준:
 *   "0" 판매중 · "1" 판매종료(목록에 "(판매종료)"로 보이나 고를 수 없음) · "2" 숨김(목록에 안 보임). 0 이 아니면 도매꾹이 주문을 막는다.
 * 그 밖은 null — 모르는 상태를 판매중으로 읽으면 못 사는 옵션이 쿠팡에 올라간다.
 */
function optHid(v: unknown): "sale" | "ended" | "hidden" | null {
  const t = optCode(v);
  return t === "0" ? "sale" : t === "1" ? "ended" : t === "2" ? "hidden" : null;
}

/**
 * 도매꾹 getItemView 의 selectOpt(JSON 문자열) → 옵션 조합.
 *
 * 실측(2026-09-26) 모양:
 *   단일 단계(49959915) `{"type":"combination","set":[{"name":"색상","opts":["블루",…]}],"data":{"00":{"name":"블루","dom":"1","domPrice":"0","sup":"1","supPrice":"0","qty":"9427","hid":"0"},…}}`
 *   두 단계(44642098)  set = [컬러 4, 사이즈 4], data 키 "00_00"…"03_03"(단계별 두 자리 인덱스를 "_" 로), qty "0" 품절·hid "1" 판매종료가 섞여 있다.
 *   hid "2"(숨김) — 61398842 햇빛가리개 조합 "00"(2026-10-14). 0/1 만 받던 때는 옵션 전체를 못 읽어 한 가지로만 올릴 수 있었다.
 * 시장별 칸: 위탁(supply) = sup·supPrice · 사입(dome) = dom·domPrice.
 *
 * 🔴 모르는 type·깨진 JSON·키가 set 과 안 맞음·칸 형식 오류는 error 로 돌려준다 — 옵션 없음(1개)으로 삼키면
 *    옵션 상품이 한 색만 올라가고 구매자는 고를 수 없다. 없음(빈 값)만 옵션 없음이다. 조합 1개 이하면 options null.
 */
export function parseSupplyOptions(selectOpt: unknown, market: Market): { options: SupplyOptions | null; error: string | null } {
  if (selectOpt == null || (typeof selectOpt === "string" && !selectOpt.trim())) return { options: null, error: null };
  const fail = (why: string) => ({ options: null, error: `매입처 옵션(selectOpt)을 읽지 못했습니다 — ${why}` });
  let o: unknown;
  if (typeof selectOpt === "string") {
    try {
      o = JSON.parse(selectOpt);
    } catch (e) {
      return fail(`JSON 형식 오류(${e instanceof Error ? e.message : String(e)})`);
    }
  } else {
    o = selectOpt;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return fail("객체가 아닙니다");
  const rec = o as Record<string, unknown>;
  if (rec.type !== "combination") return fail(`모르는 옵션 형식 type=${JSON.stringify(rec.type ?? null)}(combination 만 읽습니다)`);
  if (!Array.isArray(rec.set) || rec.set.length === 0) return fail("set(옵션 단계)이 없습니다");
  const sets: SupplyOptions["sets"] = [];
  for (const [i, raw] of rec.set.entries()) {
    const s = (raw ?? {}) as Record<string, unknown>;
    const name = typeof s.name === "string" ? s.name.trim() : "";
    if (!name) return fail(`set[${i}] 에 이름(name)이 없습니다`);
    if (!Array.isArray(s.opts) || s.opts.length === 0 || !s.opts.every((v) => typeof v === "string")) {
      return fail(`set[${i}](${name}) 의 opts 가 글자 목록이 아닙니다`);
    }
    sets.push({ name, values: s.opts as string[] });
  }
  if (!rec.data || typeof rec.data !== "object" || Array.isArray(rec.data)) return fail("data(조합 목록)가 없습니다");
  const data = rec.data as Record<string, unknown>;
  const priceKey = market === "dome" ? "domPrice" : "supPrice";
  const flagKey = market === "dome" ? "dom" : "sup";
  const items: SupplyOptionItem[] = [];
  for (const key of Object.keys(data).sort()) {
    const parts = key.split("_");
    if (parts.length !== sets.length || !parts.every((p) => /^\d{2}$/.test(p))) {
      return fail(`조합 키 "${key}" 가 옵션 단계 ${sets.length}개와 맞지 않습니다`);
    }
    const values: string[] = [];
    for (const [i, p] of parts.entries()) {
      const v = sets[i].values[Number(p)];
      if (v === undefined) return fail(`조합 키 "${key}" 의 ${i + 1}단계 번호 ${p} 가 ${sets[i].name} 값 ${sets[i].values.length}개 밖입니다`);
      values.push(v);
    }
    const cell = (data[key] ?? {}) as Record<string, unknown>;
    const label = typeof cell.name === "string" ? cell.name.trim() : "";
    const addPrice = optInt(cell[priceKey]);
    const stock = optInt(cell.qty);
    const sellable = optFlag(cell[flagKey]);
    const hid = optHid(cell.hid);
    if (!label) return fail(`조합 "${key}" 에 이름(name)이 없습니다`);
    // 🔴 키 번호 → set 값으로 푼 값과 도매꾹 조합 이름이 같아야 한다(1단계 "블루", 2단계 "네이비/95(115)").
    //    다르면 키 번호가 다른 순서(orgSet·정렬 변경) 기준일 수 있다 — 쿠팡 옵션 값과 발주 옵션이 어긋나 오배송이 나므로 옵션 등록을 막는다.
    if (label !== values.join("/")) return fail(`조합 "${key}" 이름 "${label}" 이 번호로 푼 값 "${values.join("/")}" 과 다릅니다(옵션 순서 기준 불일치)`);
    if (addPrice === null) return fail(`조합 "${key}" 의 ${priceKey}=${JSON.stringify(cell[priceKey] ?? null)} 가 정수가 아닙니다`);
    if (stock === null || stock < 0) return fail(`조합 "${key}" 의 재고 qty=${JSON.stringify(cell.qty ?? null)} 가 0 이상 정수가 아닙니다`);
    if (sellable === null) return fail(`조합 "${key}" 의 ${flagKey}=${JSON.stringify(cell[flagKey] ?? null)} 가 0/1 이 아닙니다`);
    if (hid === null) return fail(`조합 "${key}" 의 hid=${JSON.stringify(cell.hid ?? null)} 가 0(판매중)/1(판매종료)/2(숨김) 이 아닙니다`);
    items.push({ key, values, label, addPrice, stock, sellable, hidden: hid !== "sale", ended: hid === "ended" });
  }
  return { options: items.length > 1 ? { sets, items } : null, error: null };
}

/** 모델명이 실제 식별자인지 placeholder 인지 판정 — 본체는 ui/src/lib/api/contract/specValues.ts(화면·자동 채우기와 같은 함수) */
export { isUsableModel } from "../ui/src/lib/api/contract/specValues.ts";
