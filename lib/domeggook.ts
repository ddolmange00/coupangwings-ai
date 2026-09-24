import { env } from "./env.ts";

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
  /** 상세의 deli — 리스트 없이 배송비/부담주체를 얻는다 */
  shippingFee: number;
  shippingBearer: string;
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
  country: string;
  manufacturer: string;
  /** 대부분 '상세페이지 참조' 같은 placeholder — GTIN 자동화의 한계 */
  model: string;
  /** 🔴 쿠팡 등록용 대표이미지. 리스트의 thumb(150px)은 최소요건 미달이라 반드시 이걸 쓴다 */
  thumbOriginal: string;
  /** 공급사가 이미지 외부 사용을 허용했는지.
   *  공식 getItemView 계약상 false면 다른 마켓·샵에서 사용할 수 없으므로 등록 게이트로 쓴다. */
  imageReusable: boolean;
  /** ⚠️ 도매꾹 API 에 인증 데이터가 없다 — 항상 false 이므로 **판정에 쓰지 않는다**(실측 2026-08-04) */
  hasSafetyCert: boolean;
  categoryPath: string[];
  /** 원산지 원문(예: '수입산_아시아_중국' · '국산' · '수입산__') */
  countryRaw: string;
  /** 원문에서 뽑은 국가명. 분할 실패 시 원본 그대로 */
  countryName: string;
  /** selectOpt 조합 수. 없으면 1 */
  optionCount: number;
  /** selectOpt 를 읽어 낸 옵션(색상 등) — 못 읽으면 null(원문은 optionsRaw). 옵션이 없는 상품이면 빈 배열 */
  options: SupplyOption[] | null;
  /** selectOpt 원문(최대 4,000자) — 파서가 모르는 모양이면 화면이 그대로 보여 준다 */
  optionsRaw: string;
  sellerType: string;
  categoryCode: string;
}

function num(v: unknown): number {
  // 여러 숫자가 든 설명 문자열을 하나의 거대 숫자로 이어 붙이지 않는다.
  const token = /-?[\d,]+/.exec(String(v ?? ""))?.[0] ?? "";
  const n = parseInt(token.replace(/,/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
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
  if (!raw.includes("+")) return { price: num(raw), tiers: [] };

  const tiers: PriceTier[] = [];
  for (const part of raw.split("|")) {
    const [q, p] = part.split("+");
    const qty = num(q);
    const price = num(p);
    if (price > 0) tiers.push({ qty: qty || 1, price });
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
  const hasCert = Array.isArray(certs)
    ? certs.some((c) => String((c as Record<string, unknown>).cert) === "Y")
    : false;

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
  const shipping = shippingFromDeli(deli);
  // 🔴 배송비를 못 읽으면 0 으로 두지 않는다 — 0 은 "무료"라는 주장이고, 그 위에서 계산한 마진은 거짓 흑자다.
  if (shipping.fee == null) {
    return {
      ok: false,
      status: 200,
      reason: `배송비 형식을 모릅니다 — deli.pay=${JSON.stringify(deli.pay ?? null)} deli.supply=${JSON.stringify(deli.supply ?? null).slice(0, 120)} (lib/domeggook.ts shippingFromDeli 에 형식을 추가하십시오)`,
    };
  }
  const fee = shipping.fee;
  const bearer = shipping.bearer;

  return {
    ok: true,
    data: {
      no,
      title: String(basis.title ?? ""),
      shippingFee: fee,
      shippingBearer: bearer,
      // 🔴 계단가 형식이 올 수 있다 — num() 을 직접 쓰면 숫자가 이어붙는다(parsePrice 주석 참조)
      priceDome: parsePrice(price.dome).price,
      priceSupply: parsePrice(price.supply).price,
      priceDomeTiers: parsePrice(price.dome).tiers,
      priceSupplyTiers: parsePrice(price.supply).tiers,
      resaleMinimum: num(resale.minimum),
      returnShippingFee: num(ret.deliAmt),
      inventory: num(qty.inventory),
      domeMoq: num(qty.domeMoq) || 1,
      country: String(detail.country ?? ""),
      countryRaw: String(detail.country ?? ""),
      countryName: parseCountry(String(detail.country ?? "")),
      optionCount: countOptions(g.selectOpt),
      options: parseOptions(g.selectOpt),
      optionsRaw: rawOptions(g.selectOpt),
      sellerType: String(((g.seller ?? {}) as Record<string, unknown>).type ?? ""),
      categoryCode: String(current.code ?? ""),
      manufacturer: String(detail.manufacturer ?? ""),
      model: String(detail.model ?? ""),
      thumbOriginal: String(thumb.original ?? ""),
      imageReusable: String(license?.usable) === "true",
      hasSafetyCert: hasCert,
      categoryPath: path,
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
 */
export function shippingFromDeli(deli: Record<string, unknown>): { fee: number | null; bearer: "S" | "P" | "C" } {
  const payText = String(deli.pay ?? "");
  if (/무료/.test(payText)) return { fee: 0, bearer: "S" };
  const bearer: "P" | "C" = payText.includes("판매자") ? "P" : payText.includes("구매자") || /^착불$/.test(payText.trim()) ? "C" : "P";
  const cell = (deli.supply ?? {}) as Record<string, unknown>;
  return { fee: parseDeliFee(cell), bearer };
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
  if (cell.fee != null && String(cell.fee).trim() !== "") return num(cell.fee);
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
  const r = await call<{ domeggook: Record<string, unknown> }>({
    mode: "getItemView",
    no,
    market,
  });
  if (!r.ok) return r;
  const desc = (r.data.domeggook?.desc ?? {}) as Record<string, unknown>;
  return { ok: true, data: imageUrlsFromHtml(String(desc.contents ?? "")) };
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

/** selectOpt 조합 수. 구조가 다양해 방어적으로 센다 — 못 세면 1(옵션 없음)로 본다. */
export function countOptions(v: unknown): number {
  if (!v) return 1;
  try {
    const o = typeof v === "string" ? JSON.parse(v) : v;
    if (Array.isArray(o)) return Math.max(1, o.length);
    if (o && typeof o === "object") {
      const rec = o as Record<string, unknown>;
      for (const k of ["list", "items", "opts", "options", "combi"]) {
        const arr = rec[k];
        if (Array.isArray(arr)) return Math.max(1, arr.length);
      }
      const n = Object.keys(rec).length;
      return n > 0 ? n : 1;
    }
  } catch {
    /* 파싱 실패 — 옵션 없음으로 본다 */
  }
  return 1;
}

/** 도매꾹 선택옵션 한 줄(조합 하나) */
export interface SupplyOption {
  name: string;
  /** 기본가에 더해지는 금액 — 사입(도매꾹)·위탁(도매매) 각각. 모르면 0 */
  domDelta: number;
  supDelta: number;
  /** 옵션 재고. 모르면 null */
  qty: number | null;
  /** 공급사가 숨긴(판매 중지) 옵션 */
  hidden: boolean;
}

function rawOptions(v: unknown): string {
  if (!v) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 4000 ? `${s.slice(0, 4000)}…` : s;
}

const pick = (o: Record<string, unknown>, keys: string[]): unknown => keys.map((k) => o[k]).find((x) => x !== undefined && x !== null && x !== "");
const delta = (v: unknown): number => {
  const n = Number(String(v ?? "0").replace(/[,\s원]/g, ""));
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/**
 * selectOpt → 옵션 목록. 🔴 도매꾹 공개 문서의 모양({set:[{name,opts,domPrice,supPrice}], data:{"00":{name,dom,sup,qty,hid}}})과
 * 흔한 배열 모양을 받는다. 실응답 표본이 저장소에 없다 — 모르는 모양이면 null 을 돌려 화면이 원문(optionsRaw)과 함께
 * "직접 확인"을 띄운다(지어내지 않는다). 옵션이 없으면 [].
 */
export function parseOptions(v: unknown): SupplyOption[] | null {
  if (v === undefined || v === null || v === "") return [];
  let o: unknown;
  try {
    o = typeof v === "string" ? JSON.parse(v) : v;
  } catch {
    return null;
  }
  const fromRow = (r: Record<string, unknown>): SupplyOption | null => {
    const name = String(pick(r, ["name", "optName", "opt", "title", "value"]) ?? "").trim();
    if (!name) return null;
    const q = pick(r, ["qty", "stock", "inventory", "cnt"]);
    const hid = pick(r, ["hid", "hide", "hidden", "soldout"]);
    return {
      name,
      domDelta: delta(pick(r, ["dom", "domPrice", "price", "add", "addPrice"])),
      supDelta: delta(pick(r, ["sup", "supPrice", "supply", "price", "add", "addPrice"])),
      qty: q === undefined ? null : delta(q),
      hidden: hid === true || hid === 1 || hid === "1" || hid === "Y" || hid === "true",
    };
  };
  if (Array.isArray(o)) {
    const rows = o.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object").map(fromRow);
    return rows.length && rows.every(Boolean) ? (rows as SupplyOption[]) : null;
  }
  if (!o || typeof o !== "object") return null;
  const rec = o as Record<string, unknown>;
  // ① 조합별 data 맵 — 가장 정확하다(조합마다 가격·재고)
  if (rec.data && typeof rec.data === "object") {
    const vals = Object.values(rec.data as Record<string, unknown>).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object");
    const rows = vals.map(fromRow);
    if (rows.length && rows.every(Boolean)) return rows as SupplyOption[];
  }
  // ② set 하나(색상만) — opts 와 같은 순서의 domPrice·supPrice
  if (Array.isArray(rec.set) && rec.set.length === 1) {
    const s = rec.set[0] as Record<string, unknown>;
    const opts = Array.isArray(s?.opts) ? s.opts : null;
    if (opts?.length) {
      const dp = Array.isArray(s.domPrice) ? s.domPrice : [];
      const sp = Array.isArray(s.supPrice) ? s.supPrice : [];
      return opts.map((name, i) => ({ name: String(name).trim(), domDelta: delta(dp[i]), supDelta: delta(sp[i]), qty: null, hidden: false })).filter((r) => r.name);
    }
  }
  for (const k of ["list", "items", "opts", "options"]) {
    const arr = rec[k];
    if (Array.isArray(arr)) return parseOptions(arr);
  }
  return null;
}

/** 모델명이 실제 식별자인지 placeholder 인지 판정 (쿠팡 GTIN 의무화 대응 판정용) */
export function isUsableModel(model: string): boolean {
  const m = model.trim();
  if (!m || m.length < 2) return false;
  return !/참조|별도|해당\s*없음|^[.\-·]+$|없음/.test(m);
}
