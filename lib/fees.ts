import fs from "node:fs";
import path from "node:path";

/**
 * 쿠팡 카테고리별 판매수수료율 — 공식 표(2019-11-25) 125행.
 *
 * 출처: https://cloud.mkt.coupang.com/Fee-Table → data/coupang_fees.json
 * (RESEARCH.md §3.6 · 로그인 불필요한 1차 출처)
 *
 * 🔴 **판정에는 쓰지 않는다. 참고 표시 전용.**
 *    ①공식 페이지가 "결제수수료를 이중으로 부과하지 않습니다"라고 명시해
 *      기존 실효 15.2% 산식의 **결제 2.9% 는 1차 근거가 미확인**이고,
 *    ②표 기준일이 2019년이라 이후 개정·부가세 포함 여부를 모른다.
 *    → 확정 전까지 마진 판정은 **보수적인 15.2%(margin.ts)를 유지**하고,
 *      이 값은 "참고" 한 줄로만 띄운다(RESEARCH §3.6 불일치 2건).
 */

const FILE = () => path.join(process.cwd(), "..", "data", "coupang_fees.json");

interface FeeRow {
  major: string;
  mid: string | null;
  minor: string | null;
  rate: number;
}

interface FeeBook {
  source: string;
  as_of: string;
  major_defaults: Record<string, number>;
  rows: FeeRow[];
  notes?: string[];
}

const KEY = Symbol.for("coupangwings.feeBook");
const g = globalThis as unknown as Record<symbol, FeeBook | null | undefined>;

function book(): FeeBook | null {
  if (g[KEY] !== undefined) return g[KEY] ?? null;
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf-8")) as FeeBook;
    g[KEY] = j && Array.isArray(j.rows) ? j : null;
  } catch {
    g[KEY] = null;
  }
  return g[KEY] ?? null;
}

export interface FeeLookup {
  /** 판매수수료율(0~1) */
  rate: number;
  /** % 표기 */
  percent: number;
  /** 어느 행에서 나왔는지 — 화면이 근거를 밝힐 수 있게 */
  matched: string;
  asOf: string;
}

/**
 * 카테고리 경로로 요율을 찾는다.
 * minor → mid → major_defaults 순으로 좁은 것부터. 못 찾으면 사유를 돌려준다.
 *
 * @param cat1 대분류(예: "생활용품")
 * @param cat2 중분류(선택)
 */
export function categoryFee(
  cat1: string | null | undefined,
  cat2?: string | null,
): { ok: true; data: FeeLookup } | { ok: false; reason: string } {
  const b = book();
  if (!b) {
    return { ok: false, reason: "수수료표를 읽지 못했습니다 — data/coupang_fees.json 확인" };
  }
  const major = (cat1 ?? "").trim();
  if (!major) return { ok: false, reason: "카테고리 미분류 — 요율을 특정할 수 없습니다" };

  const mid = (cat2 ?? "").trim();
  const inMajor = b.rows.filter((r) => r.major === major);

  // ① 중분류/소분류 정확 매칭
  if (mid) {
    const exact =
      inMajor.find((r) => r.minor === mid) ??
      inMajor.find((r) => r.mid === mid && !r.minor) ??
      inMajor.find((r) => r.mid === mid);
    if (exact) {
      return {
        ok: true,
        data: {
          rate: exact.rate / 100,
          percent: exact.rate,
          matched: [exact.major, exact.mid, exact.minor].filter(Boolean).join(" > "),
          asOf: b.as_of,
        },
      };
    }
  }

  // ② 대분류의 "기본 수수료" 행
  const base = inMajor.find((r) => r.mid === "기본 수수료");
  if (base) {
    return {
      ok: true,
      data: {
        rate: base.rate / 100,
        percent: base.rate,
        matched: `${base.major} > 기본 수수료`,
        asOf: b.as_of,
      },
    };
  }

  // ③ major_defaults
  const def = b.major_defaults?.[major];
  if (typeof def === "number") {
    return {
      ok: true,
      data: {
        rate: def / 100,
        percent: def,
        matched: `${major} (대분류 기본)`,
        asOf: b.as_of,
      },
    };
  }

  return { ok: false, reason: `'${major}' 는 공식 수수료표(125행)에 없습니다` };
}

/** 화면 한 줄 — 참고 표시 전용임을 문구에 박아둔다 */
export function feeNote(f: FeeLookup): string {
  return `쿠팡 카테고리 요율 ${f.percent}% [${f.asOf.slice(0, 4)} 공식표 — 정산 실측 전 참고]`;
}

/**
 * 도매꾹 카테고리 트리 → 쿠팡 수수료 대분류 매핑.
 *
 * 🔴 왜 필요한가(2026-08-03): 상품 상세가 요율을 띄우려고 **키워드 분류**에 의존했고,
 *    키워드가 미분류면 요율이 통째로 사라졌다. 상품은 자기 카테고리를 이미 알고 있다
 *    (도매꾹 getItemView 의 category.parents) — 거기서 맺으면 다른 화면이 필요 없다.
 *
 * 🔴 이름 기반 매핑이라 정확한 분류가 아니다. 못 맺으면 **사유를 돌려준다**(추정 금지).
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

export function feeFromCategoryPath(
  path: string[] | null | undefined,
): { ok: true; data: FeeLookup } | { ok: false; reason: string } {
  const segs = (path ?? []).filter(Boolean);
  if (segs.length === 0) {
    return { ok: false, reason: "도매꾹 카테고리 정보가 없어 요율을 맺지 못했습니다" };
  }
  const joined = segs.join(" ").toLowerCase();

  for (const [major, hints] of MAJOR_HINTS) {
    if (hints.some((h) => joined.includes(h.toLowerCase()))) {
      const r = categoryFee(major);
      if (r.ok) {
        return {
          ok: true,
          data: { ...r.data, matched: `${r.data.matched} ← 도매꾹 «${segs.join(" > ")}»` },
        };
      }
    }
  }
  return {
    ok: false,
    reason: `도매꾹 분류 «${segs.join(" > ")}» 를 쿠팡 대분류에 맺지 못했습니다`,
  };
}
