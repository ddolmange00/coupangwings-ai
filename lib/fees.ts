import type { DatabaseSync } from "node:sqlite";
import book from "./data/coupangFees-2026.json" with { type: "json" };
import { MAX_FEE_CHOICE, type FeeChoice } from "./margin.ts";

/**
 * 쿠팡 카테고리별 판매수수료율 — lib/data/coupangFees-2026.json(2026-10-10 확인).
 *
 * 🔴 출처와 한계(파일 sources·notes 에 원문 주소):
 *    - 카테고리별 세부 요율을 공개한 공식 1차 출처는 cloud.mkt.coupang.com/Fee-Table(2019-11-25 기준표)뿐이다.
 *      2026-10-10 같은 주소에 같은 표가 게시 중이고, 2026 공식 안내 범위(4~10.9%)와 표의 최저·최고가 일치한다.
 *    - 윙 로그인 요율표(commission-info)는 확인하지 못했다 — 계정 계약 요율이 다르면 그것이 우선이다(첫 정산으로 대조).
 *    - 요율은 VAT 별도. 부가세는 lib/margin.ts calcMargin 이 붙인다(실효 = 요율 × 1.1).
 *
 * 🔴 이 파일은 node:fs 를 쓰지 않는다(표는 JSON import) — lib/productResolve.ts 가 화면 번들에서도 import 하기 때문이다.
 *    DB 를 읽는 함수는 호출부가 넘긴 DatabaseSync 만 쓴다(타입 import).
 *
 * 🔴 모르는 세부 분류에 대분류의 **낮은 기본 요율**을 쓰지 않는다. 2019 표의 생활용품은 기본 7.8% 지만 공구·수납·청소/세탁/욕실·조명 등
 *    다수가 10.8% 다 — 세부 분류가 표에 없는데 7.8% 를 쓰면 없는 이익이 생긴다. 그때는 그 대분류 표의 최고 요율을 쓰고 라벨에 밝힌다.
 */

interface FeeRow {
  major: string;
  mid: string | null;
  minor: string | null;
  /** % */
  rate: number;
}

const ROWS: readonly FeeRow[] = book.rows as FeeRow[];
export const FEE_TABLE_AS_OF: string = book.table_as_of;
export const FEE_TABLE_VERIFIED_AT: string = book.verified_at;
const BASE_MID = "기본 수수료";

/**
 * 2026 쿠팡 전시 카테고리 최상위 이름 → 2019 수수료표 대분류 이름.
 * keyword_category_predict.top_category 에서 실측한 15개(2026-10-10, 4,607행)를 맺었다. 같은 이름은 그대로 맞는다.
 * 🔴 표에 없는 최상위(예: 헬스/건강식품)는 맺지 않는다 — 상한(10.9%)으로 간다.
 */
export const COUPANG_TOP_ALIAS: Readonly<Record<string, string>> = {
  "가구/홈데코": "가구/홈인테리어",
  "스포츠/레져": "스포츠/레저용품",
  "문구/오피스": "문구/사무용품",
  "패션의류잡화": "패션",
  "가전/디지털": "가전디지털",
  "출산/유아동": "출산/유아",
  "음반/DVD": "음반",
};

const MAJORS = new Set(ROWS.map((r) => r.major));
/** 이름만으로는 어느 상품인지 모르는 소분류 — 중분류까지 맞아야 행으로 친다 */
const GENERIC_MINOR = new Set(["기타"]);
/**
 * 소분류 행(기기 단위 요율 — 모니터 4.5%·냉장고 5.8% 등) **아래에** 이런 단계가 이어지면 그 기기의 주변·소모품이다 — 기기 요율을 주지 않는다.
 * 실측(2026-10-10 키워드 추천 경로): «모니터 > 모니터 주변기기 > 모니터암»·«차량용음향기기 > 방음/방진용품 > 방음방진 매트»가
 * 4.5%·7.8% 로 새던 것을 막는다(기본 요율보다 낮은 요율로 없는 이익이 생긴다).
 */
const ACCESSORY_BELOW = /주변기기|액세서리|악세서리|악세사리|케이스|커버|부품|소모품|매트|거치|받침|스탠드|방음|방진|필름/;

/** 비교용 정규화 — 공백·(19) 표기를 뺀다 */
function norm(s: string): string {
  return s.replace(/\(19\)/g, "").replace(/\s+/g, "").toLowerCase();
}

function tableMajor(top: string | null | undefined): string | null {
  const t = (top ?? "").trim();
  if (!t) return null;
  if (MAJORS.has(t)) return t;
  const alias = COUPANG_TOP_ALIAS[t];
  return alias && MAJORS.has(alias) ? alias : null;
}

/** % → 0~1 (10.8 / 100 = 0.10800000000000001 같은 부동소수 꼬리를 없앤다) */
const toRate = (percent: number) => Math.round(percent * 100) / 10_000;
const pct = (rate: number) => `${Number((rate).toFixed(2))}%`;

/**
 * 대분류 하나 안에서 경로의 하위 단계(segs)로 표 행을 찾는다.
 *   ① 소분류 이름이 경로 단계와 같으면 그 행
 *   ② 소분류 없는 중분류 행(예: 청소/세탁/욕실용품)이 경로 단계와 같으면 그 행
 * 🔴 중분류 이름만 맞는 경우는 행으로 치지 않는다 — 2019 표의 중분류 아래 소분류는 **예외 목록**이다(식품 > 신선식품 아래
 *    쌀/잡곡류 5.8% 하나만 있다고 신선식품 전체가 5.8% 가 아니다). 그때는 대분류 규칙(기본·최고 요율)으로 간다.
 * 🔴 소분류 행 아래 경로에 주변기기·액세서리·부품 같은 단계가 이어지면 그 행으로 치지 않는다(ACCESSORY_BELOW).
 * 🔴 "기타" 같은 일반 이름의 소분류는 중분류까지 경로에 있어야 맞은 것으로 본다(가전 경로 어딘가의 "기타"가 6.4% 로 새지 않게).
 * 여럿이면 경로상 더 깊은 단계에서 맞은 것, 같은 깊이면 높은 요율(없는 이익을 만들지 않는 쪽).
 */
function matchInMajor(major: string, segs: string[]): { row: FeeRow; how: string } | null {
  const rows = ROWS.filter((r) => r.major === major && r.mid !== BASE_MID);
  const normed = segs.map(norm);
  let best: { row: FeeRow; depth: number; how: string } | null = null;
  const consider = (row: FeeRow, depth: number, how: string) => {
    if (depth < 0) return;
    if (!best || depth > best.depth || (depth === best.depth && row.rate > best.row.rate)) best = { row, depth, how };
  };
  for (const r of rows) {
    if (r.minor) {
      const generic = GENERIC_MINOR.has(norm(r.minor));
      if (generic && !(r.mid && normed.includes(norm(r.minor)) && normed.includes(norm(r.mid)))) continue;
      const at = normed.indexOf(norm(r.minor));
      if (at >= 0 && segs.slice(at + 1).some((seg) => ACCESSORY_BELOW.test(seg))) continue;
      consider(r, at, "소분류 일치");
    }
    else if (r.mid) consider(r, normed.indexOf(norm(r.mid)), "중분류 일치");
  }
  const found = best as { row: FeeRow; depth: number; how: string } | null;
  return found ? { row: found.row, how: found.how } : null;
}

/** 대분류의 기본 요율과 그 표 안의 최고 요율 */
function majorRates(major: string): { base: number | null; max: number } {
  const rows = ROWS.filter((r) => r.major === major);
  const base = rows.find((r) => r.mid === BASE_MID)?.rate ?? null;
  return { base, max: Math.max(...rows.map((r) => r.rate)) };
}

const tableWord = () => `쿠팡 공개 수수료표(${FEE_TABLE_AS_OF} 기준 · ${FEE_TABLE_VERIFIED_AT} 게시 확인)`;

/**
 * 카테고리 경로(최상위부터) → 판매수수료. 대분류를 못 맺으면 null(호출부가 다음 근거로 넘어간다).
 * @param path 예: ["생활용품", "공구/철물/DIY", "공구/철물", "수공구"]
 */
function feeForPath(path: readonly string[], source: "coupang-path" | "supplier-path", major: string | null): FeeChoice | null {
  if (!major) return null;
  const segs = path.slice(1).filter(Boolean);
  const where = path.join(" > ");
  const hit = matchInMajor(major, segs);
  if (hit) {
    const row = [hit.row.major, hit.row.mid, hit.row.minor].filter(Boolean).join(" > ");
    return { rate: toRate(hit.row.rate), source, label: `${tableWord()} «${row}» ${pct(hit.row.rate)} ← «${where}» ${hit.how}` };
  }
  const { base, max } = majorRates(major);
  if (base != null && base >= max) {
    return { rate: toRate(base), source, label: `${tableWord()} «${major}» 기본 ${pct(base)} ← «${where}»(이 대분류에 더 높은 세부 요율 없음)` };
  }
  return {
    rate: toRate(max),
    source,
    label: `${tableWord()} «${major}» 세부 분류가 표에 없어 이 대분류 최고 요율 ${pct(max)}${base != null ? `(기본 ${pct(base)})` : ""} ← «${where}»`,
  };
}

/**
 * 도매꾹 카테고리 트리 → 쿠팡 수수료 대분류 이름 힌트.
 * 🔴 이름 기반 추정이라 정확한 분류가 아니다 — 쿠팡 카테고리 경로가 없을 때만 쓴다.
 */
const MAJOR_HINTS: [string, string[]][] = [
  ["가전디지털", ["가전", "디지털", "컴퓨터", "휴대폰", "카메라", "음향", "전자"]],
  ["생활용품", ["생활", "건강", "청소", "세제", "욕실", "공구", "철물", "잡화"]],
  ["주방용품", ["주방", "그릇", "조리", "food container", "식기"]],
  ["가구/홈인테리어", ["가구", "인테리어", "침구", "수납", "조명", "홈데코", "커튼"]],
  ["패션", ["패션", "의류", "신발", "가방", "잡화", "액세서리", "속옷", "모자"]],
  ["뷰티", ["뷰티", "화장품", "미용", "헤어", "네일", "향수"]],
  ["식품", ["식품", "먹거리", "건강식품", "음료", "커피", "간식"]],
  ["출산/유아", ["출산", "유아", "육아", "기저귀", "완구유아"]],
  ["스포츠/레저용품", ["스포츠", "레저", "레져", "캠핑", "낚시", "자전거", "등산", "헬스"]],
  ["완구/취미", ["완구", "취미", "장난감", "게임", "피규어", "문구완구"]],
  ["자동차용품", ["자동차", "차량", "카용품", "오토바이"]],
  ["반려/애완용품", ["반려", "애완", "펫", "강아지", "고양이"]],
  ["문구/사무용품", ["문구", "사무", "필기", "사무기기"]],
  ["도서", ["도서", "书", "book"]],
  ["음반", ["음반", "cd", "dvd"]],
];

/**
 * 🔴 힌트가 여러 대분류에 걸리면 **최고 요율이 높은 쪽**을 고른다 — 부분 문자열 추정이라 «전자담배»·«디지털도어락»이
 *    «전자»·«디지털» 때문에 가전디지털(7.8%)로 새면 생활용품(10.8%)보다 낮은 요율로 없는 이익이 생긴다(검수 2026-10-10).
 */
function supplierMajor(path: readonly string[]): string | null {
  const joined = path.join(" ").toLowerCase();
  let pick: { major: string; max: number } | null = null;
  for (const [major, hints] of MAJOR_HINTS) {
    if (!MAJORS.has(major) || !hints.some((h) => joined.includes(h.toLowerCase()))) continue;
    const { max } = majorRates(major);
    if (!pick || max > pick.max) pick = { major, max };
  }
  return pick?.major ?? null;
}

/**
 * 판정에 쓸 판매수수료 — 근거의 우선순위:
 *   ① 쿠팡 카테고리 경로(등록 카테고리 · 키워드의 쿠팡 카테고리 추천) — 최상위를 2019 표 대분류에 맺고 하위 단계로 행을 찾는다
 *   ② 도매꾹 분류 이름으로 대분류 추정 — 세부 행은 거의 안 맞으므로 대체로 그 대분류 최고 요율이 된다
 *   ③ 둘 다 못 맺으면 공식 안내 범위 상한 10.9%(MAX_FEE_CHOICE)
 * @param coupangWhy 쿠팡 경로가 어디서 왔나(라벨 앞머리) — 예: "키워드 «타포린백»의 쿠팡 카테고리 추천"
 */
export function resolveCategoryFee(input: {
  coupangPath?: readonly string[] | null;
  coupangWhy?: string;
  /**
   * 쿠팡 경로가 **상품 자체의 카테고리**인가(등록 카테고리). false(기본) = 키워드 단위 추천 —
   * 그 경로의 세부 행이 대분류 최고 요율보다 낮으면(기기 단위 요율: 블랙박스 6.8%·골프클럽 7.6% 등) 상품 분류(supplierPath)가
   * 같은 세부 이름을 가질 때만 인정하고, 아니면 대분류 최고 요율로 올린다. 키워드 «블랙박스»의 상품이 거치대·메모리일 수 있다(검수 2026-10-10).
   */
  productLevel?: boolean;
  supplierPath?: readonly string[] | null;
}): FeeChoice {
  const cp = (input.coupangPath ?? []).map((s) => s.trim()).filter(Boolean);
  const sp = (input.supplierPath ?? []).map((s) => s.trim()).filter(Boolean);
  if (cp.length) {
    const major = tableMajor(cp[0]);
    let hit = feeForPath(cp, "coupang-path", major);
    if (hit && major && !input.productLevel) {
      const { max } = majorRates(major);
      const row = matchInMajor(major, cp.slice(1))?.row;
      const name = row ? norm(row.minor ?? row.mid ?? "") : "";
      // 상품 분류의 **마지막 단계**(가장 좁은 분류)가 그 세부 이름일 때만 — «컴퓨터 > 모니터» 아래 모니터암처럼 넓은 단계의 부분 일치는 확인이 아니다
      const leaf = sp.length ? sp[sp.length - 1]!.split("/").map(norm) : [];
      const corroborated = name !== "" && leaf.includes(name) && sp.length >= 2;
      if (toRate(max) > hit.rate && !corroborated) {
        hit = {
          rate: toRate(max),
          source: "coupang-path",
          label: `${tableWord()} «${major}» 최고 요율 ${pct(max)} — 키워드 경로의 세부 요율(${pct(hit.rate * 100)})은 상품 분류로 확인되지 않아 쓰지 않음 ← «${cp.join(" > ")}»`,
        };
      }
    }
    if (hit) return input.coupangWhy ? { ...hit, label: `${input.coupangWhy} · ${hit.label}` } : hit;
  }
  if (sp.length) {
    const hit = feeForPath(sp, "supplier-path", supplierMajor(sp));
    if (hit) return { ...hit, label: `도매꾹 분류로 대분류 추정 · ${hit.label}` };
  }
  const why = cp.length
    ? `쿠팡 경로 «${cp.join(" > ")}»의 최상위가 수수료표에 없음`
    : sp.length
      ? `도매꾹 분류 «${sp.join(" > ")}»를 쿠팡 대분류에 맺지 못함`
      : "카테고리 정보 없음";
  return { ...MAX_FEE_CHOICE, label: `${MAX_FEE_CHOICE.label} (${why})` };
}

/**
 * 키워드의 쿠팡 카테고리 추천 경로(keyword_category_predict status=ok · lib/sourcingCollector.ts 가 적는다).
 * 🔴 키워드 단위 추천이라 상품 자체의 카테고리가 아니다 — 라벨에 그렇게 적는다. 표·행이 없으면 null.
 */
export function readKeywordCoupangPath(db: DatabaseSync, keyword: string): string[] | null {
  const k = keyword.trim();
  if (!k) return null;
  try {
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='keyword_category_predict'").get();
    if (!has) return null;
    const row = db.prepare("SELECT category_path FROM keyword_category_predict WHERE keyword = ? AND status = 'ok'").get(k) as
      | { category_path: string | null }
      | undefined;
    const path = (row?.category_path ?? "").split(">").map((s) => s.trim()).filter(Boolean);
    return path.length ? path : null;
  } catch {
    return null;
  }
}

/** 키워드 추천 경로 → 도매꾹 분류 → 상한 순으로 판매수수료를 고른다(소싱 판정·초안 공통) */
export function keywordCategoryFee(db: DatabaseSync, keyword: string, supplierPath?: readonly string[] | null): FeeChoice {
  return resolveCategoryFee({
    coupangPath: readKeywordCoupangPath(db, keyword),
    coupangWhy: `키워드 «${keyword.trim()}»의 쿠팡 카테고리 추천(상품 단위 아님)`,
    supplierPath,
  });
}

// ─────────────────────────────────────────────────────────────────────────
// 화면 표시용 옛 계약(app/api/item) — 같은 표를 쓴다
// ─────────────────────────────────────────────────────────────────────────

export interface FeeLookup {
  /** 판매수수료율(0~1) */
  rate: number;
  /** % 표기 */
  percent: number;
  /** 어느 행에서 나왔는지 — 화면이 근거를 밝힐 수 있게 */
  matched: string;
  asOf: string;
}

/** 대분류(2019 표 이름 또는 2026 쿠팡 최상위 이름)와 중분류로 요율을 찾는다 */
export function categoryFee(
  cat1: string | null | undefined,
  cat2?: string | null,
): { ok: true; data: FeeLookup } | { ok: false; reason: string } {
  const top = (cat1 ?? "").trim();
  if (!top) return { ok: false, reason: "카테고리 미분류 — 요율을 특정할 수 없습니다" };
  const major = tableMajor(top);
  if (!major) return { ok: false, reason: `'${top}' 는 공식 수수료표 대분류에 없습니다` };
  const fee = feeForPath([top, ...(cat2 ? [cat2] : [])], "coupang-path", major)!;
  return { ok: true, data: { rate: fee.rate, percent: Number((fee.rate * 100).toFixed(2)), matched: fee.label, asOf: FEE_TABLE_AS_OF } };
}

/** 화면 한 줄 — 공개표 기준이고 윙 계약 요율이 아님을 문구에 박아둔다 */
export function feeNote(f: FeeLookup): string {
  return `쿠팡 카테고리 요율 ${f.percent}% [${f.asOf.slice(0, 4)} 공개표 · ${FEE_TABLE_VERIFIED_AT} 게시 확인 — 윙 계약 요율·정산 실측 전]`;
}

/** 도매꾹 카테고리 트리 → 요율(app/api/item 표시용). 못 맺으면 사유 */
export function feeFromCategoryPath(
  path: string[] | null | undefined,
): { ok: true; data: FeeLookup } | { ok: false; reason: string } {
  const segs = (path ?? []).filter(Boolean);
  if (segs.length === 0) return { ok: false, reason: "도매꾹 카테고리 정보가 없어 요율을 맺지 못했습니다" };
  const fee = resolveCategoryFee({ supplierPath: segs });
  if (fee.source === "max") return { ok: false, reason: `도매꾹 분류 «${segs.join(" > ")}» 를 쿠팡 대분류에 맺지 못했습니다` };
  return { ok: true, data: { rate: fee.rate, percent: Number((fee.rate * 100).toFixed(2)), matched: fee.label, asOf: FEE_TABLE_AS_OF } };
}
