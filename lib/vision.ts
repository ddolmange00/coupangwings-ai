import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env.ts";
import { listOllamaModels, matchModelName, type OllamaModelInfo } from "./llm.ts";
import type { ProductSpec } from "./detailPage.ts";
import { isRealSpecValue } from "../ui/src/lib/api/contract/specValues.ts";

/**
 * 상세페이지 이미지에서 제품 사양을 추출한다.
 *
 * 🔴 이 모듈이 AI 상품 등록기의 핵심이다.
 * 실측(RESEARCH §2.0.4): 도매매 API 는 모델명을 `상세페이지 참조` 로만 주고
 * 브랜드·KC인증·규격을 아예 주지 않는다. 그 값들은 **이미지 안에** 있다.
 *
 * 🔴 읽는 방식은 **구조화 출력(JSON 스키마) + 상품정보제공고시 지향 프롬프트** 하나다.
 *    실측(2026-09-05, 도매꾹 실상품 5건·조각 17장, temperature 0·think=false):
 *      · 자유 서술로 물으면 gemma4 는 키가 흔들리고 80~90초 반복 루프에 빠졌다.
 *      · 스키마를 강제하니 gemma4 1.7~23초, qwen3.5 2.6~65초(모델 재적재 포함)로 안정됐다.
 *    모델별 정확도(고시표가 실제로 있는 5상품):
 *      · qwen3.5:9b — 5/5. 모델명·KC·재질·제조국·제조사를 원문 그대로("ABS,플라스틱"·"협력업체 / (주)한담컴퍼니"),
 *        표에 없는 항목은 비움, 자리표시자("상품페이지 참조")는 그대로 옮김 → 아래 clean() 이 거른다. 지어낸 값 0.
 *      · gemma4:12b — 2/5. 스푼저울 고시표를 "쇼핑몰_브랜드_공지 / KC_전파_안전인증_번호_공지"로 지어냈고,
 *        재질 "ABS,플라스틱"→"ABS, 폴리카보네이트", 제조사 "(주)한담컴퍼니"→"한담랩퍼니/한담드레피니"로 오독했다.
 *      · qwen3-vl:8b — think 를 꺼도 사고가 안 꺼져 본문이 빈 채로 온다 · glm-ocr — 빠르나 한글 오독.
 *    → 상세페이지 사양은 틀리면 허위표시(제재)라 **정확한 쪽(qwen3.5:9b)** 을 기본으로 둔다(VISION_PREFERENCE).
 *
 * ⚠️ 이 PC 는 OLLAMA_MAX_LOADED_MODELS=1 이라 모델을 하나만 올린다. 비전 호출은 코인 봇의 gemma4 를 밀어내고,
 *    봇의 다음 호출이 다시 밀어낸다(한 번 바꿀 때 ~10~20초). 그래서 **호출 횟수를 최소로**(표를 찾으면 즉시 중단,
 *    상한 MAX_TABLE_CALLS) 하고 한 상품의 호출을 연달아 붙인다. 이것이 정확도와 바꾼 비용이다.
 *
 * 비전 모델은 설정의 OLLAMA_VISION_MODEL 을 우선 쓰고, 없으면 실측 선호 순서 → 설치 목록의 vision capability 순으로
 * 고른다(resolveVisionModel). 로컬이 실패하면 Claude 키가 있을 때만 폴백한다.
 */

const ollamaBase = () =>
  (env().OLLAMA_BASE_URL || process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/+$/, "");

/** 이름만으로 비전 계열임을 아는 관용 패턴 — capabilities 를 안 주는 구버전 Ollama 폴백 */
const VISION_NAME_HINT = /vl|vision|llava|minicpm|moondream|bakllava|gemma3(?![\w-]*text)/i;

/** 실측 선호 순서(위 헤더의 2026-09-05 벤치). 설치돼 있는 것 중 앞선 것을 쓴다. */
export const VISION_PREFERENCE = ["qwen3.5:9b", "gemma4:12b"] as const;

/**
 * 🔴 비전 모델 자동 감지 — 이름 하드코딩 금지.
 * 실사고(2026-08-26): 기본값 'qwen3.5:9b' 가 설치 목록에 없어 비전 추출이 전면 실패했는데,
 * 실제로는 qwen3-vl:8b(vision capability)가 깔려 있었다. 설정값이 있으면 그것만 믿고,
 * 없으면 /api/tags 의 capabilities 로 비전 가능한 **로컬** 모델을 실측 선호 순서로 고른다.
 */
export async function resolveVisionModel(): Promise<
  { ok: true; model: string } | { ok: false; reason: string }
> {
  let infos: OllamaModelInfo[];
  try {
    infos = await listOllamaModels();
  } catch (e) {
    return {
      ok: false,
      reason: `Ollama 연결 실패(${ollamaBase()}) — ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const configured = (env().OLLAMA_VISION_MODEL || "").trim();
  if (configured) {
    const hit = infos.find((m) => matchModelName(m.name, configured));
    if (hit) return { ok: true, model: hit.name };
    return {
      ok: false,
      reason: `설정한 비전 모델 '${configured}'이 Ollama에 없습니다 (설치됨: ${
        infos.map((m) => m.name).join(", ") || "없음"
      })`,
    };
  }
  const visionCapable = infos.filter(
    (m) =>
      m.capabilities.includes("vision") ||
      (m.capabilities.length === 0 && VISION_NAME_HINT.test(m.name)),
  );
  const prefRank = (name: string) => {
    const i = VISION_PREFERENCE.findIndex((p) => matchModelName(name, p));
    return i < 0 ? VISION_PREFERENCE.length : i;
  };
  // 실측 선호 → 로컬 가중치 → 이름이 비전 전용(vl/llava…)인 것 순
  const ranked = [...visionCapable].sort(
    (a, b) =>
      prefRank(a.name) - prefRank(b.name) ||
      Number(a.remote) - Number(b.remote) ||
      Number(VISION_NAME_HINT.test(b.name)) - Number(VISION_NAME_HINT.test(a.name)),
  );
  const picked = ranked[0];
  if (!picked) {
    return {
      ok: false,
      reason: `비전 가능한 Ollama 모델이 없습니다 (설치됨: ${
        infos.map((m) => m.name).join(", ") || "없음"
      }) — 설정에서 OLLAMA_VISION_MODEL 을 지정하거나 'ollama pull qwen3.5:9b' 로 받으십시오`,
    };
  }
  return { ok: true, model: picked.name };
}

/**
 * 고시표 지향 프롬프트 — 항목 대응을 **프롬프트에 박아** 모델이 라벨을 값으로 쓰거나 키를 바꾸지 못하게 한다.
 * 자리표시자는 "그대로 적으라"고 한다: 모델이 비우게 두면 지어낸 값과 구분이 안 되고, 그대로 옮기면 clean() 이 거른다.
 */
const TABLE_PROMPT =
  "이 이미지는 한국 쇼핑몰 상품 상세페이지의 일부입니다. 이미지 안에 '상품정보제공고시', '상품 정보', '제품 사양', " +
  "'제품명/사이즈/소재/제조국' 같은 표나 목록이 있으면 각 항목의 **오른쪽에 실제로 적힌 값**만 그대로 옮겨 적으세요. " +
  "항목 대응: 브랜드→brand, 모델명/품번/기본모델명→modelNo, KC·전파·안전인증번호→kcCert, 재질/소재→material, 색상→color, " +
  "전원/전압/배터리→power, 크기/사이즈(cm 수치 포함)→size, 무게/중량→weight, 제조국/원산지→madeIn, 제조사/수입자/제조자→maker, " +
  "품명/제품명→productName. 이미지에 없는 항목은 빈 문자열 \"\" 로 두세요. 라벨(항목명)을 값으로 쓰지 말고, 지어내지 마세요. " +
  "'상세페이지 참조'·'이미지 참조'·'해당없음' 도 그대로 적으세요.";

const KC_PROMPT =
  "이미지에서 KC 마크 옆의 '전파안전인증번호' 또는 '안전인증번호'를 찾아 정확히 읽어주세요. " +
  "영문·숫자·하이픈을 그대로. 값만 답하고 없으면 '없음'이라고만 답하세요.";

const BRAND_PROMPT =
  "이 상품 상세페이지 상단의 브랜드 로고에 적힌 브랜드명을 읽어주세요. " +
  "값만 답하고 없으면 '없음'이라고만 답하세요.";

const TABLE_KEYS = ["brand", "modelNo", "kcCert", "material", "color", "power", "size", "weight", "madeIn", "maker", "productName"] as const;
type TableKey = (typeof TABLE_KEYS)[number];
const TABLE_SCHEMA = {
  type: "object",
  properties: Object.fromEntries(TABLE_KEYS.map((k) => [k, { type: "string" }])),
  required: [...TABLE_KEYS],
} as const;

/** 한 상품에 쓰는 표 판독 호출 상한 — 모델 재적재 비용(헤더 ⚠️) 때문에 낮게 둔다. 표를 찾으면 그 전에 멈춘다. */
export const MAX_TABLE_CALLS = 4;

export interface VisionResult {
  spec: ProductSpec;
  summary?: string;
  highlights?: string[];
  /** 못 찾은 필수 필드 — 사람이 채워야 할 목록 */
  missing: string[];
  /** 어느 엔진이 읽었는지 */
  engine: "local" | "claude";
  model: string;
}

export type VisionOutcome =
  | { ok: true; data: VisionResult }
  | { ok: false; reason: string };

const REQUIRED = ["modelNo", "brand"] as const;

// --- 공통 -------------------------------------------------------------------

/**
 * 🔴 긴 상세 이미지는 **조각내서** 준다.
 * 실측: 원본(15,379px 세로)을 통째로 주면 하단 '제품 사양' 표를 못 읽는다.
 *       하단을 크롭해 확대하면 9/9 로 정확히 읽는다.
 * → 세로가 아주 길면 아래쪽부터 겹치게 잘라 여러 장으로 만든다(사양표는 보통 하단).
 *   벤치(2026-09-05)에서 고시표는 5/5 모두 **맨 아래 조각**에 있었고 그 위 조각은 치수만 줬다 → 조각 2장이면 된다.
 */
async function toTiles(url: string, maxTiles = 2): Promise<string[]> {
  let buf: Buffer;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return [];
    buf = Buffer.from(await res.arrayBuffer());
  } catch {
    return [];
  }

  try {
    const sharp = (await import("sharp")).default;
    const meta = await sharp(buf).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    // 가로 대비 세로가 3배 이상이면 세로로 긴 상세 이미지로 본다
    if (!w || !h || h < w * 3) {
      return [buf.toString("base64")];
    }

    const sliceH = Math.min(Math.round(w * 2.2), h); // 대략 정사각~2배 비율 조각
    const tiles: string[] = [];
    for (let i = 0; i < maxTiles; i++) {
      const bottom = h - i * Math.round(sliceH * 0.85); // 15% 겹치게
      const top = Math.max(0, bottom - sliceH);
      if (bottom - top < 100) break;
      const t = await sharp(buf)
        .extract({ left: 0, top, width: w, height: bottom - top })
        .resize({ width: Math.min(w * 2, 1600) }) // 작은 글자를 키운다
        .jpeg({ quality: 90 })
        .toBuffer();
      tiles.push(t.toString("base64"));
      if (top === 0) break;
    }
    return tiles;
  } catch {
    return [buf.toString("base64")];
  }
}

/** ```json ...``` 울타리를 벗기고 JSON 을 뽑는다 */
function parseLoose(text: string): Record<string, string> {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return {};
  try {
    const parsed = JSON.parse(m[0]) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, typeof v === "string" ? v : v == null ? "" : String(v)]));
  } catch {
    return {};
  }
}

/**
 * 자리표시자 — 값이 아니라 "다른 데 보라"는 말이다. 모델은 이걸 그대로 옮기라고 했으니 여기서 거른다.
 * 실측 문구: "상세페이지 참조"·"상세이미지 참조"·"상품페이지 참조"·"별도표기"·"해당없음"(스푼저울 고시표).
 */
const PLACEHOLDER = /^(없음|N\/A|-|해당\s*없음|별도\s*표기|미정|기타|(상세|상품)\s*(페이지|이미지)\s*참조|이미지\s*참조|참조)$/i;
const clean = (v?: string) => {
  const t = (v ?? "").replace(/\s+/g, " ").trim();
  if (!t || PLACEHOLDER.test(t) || !isRealSpecValue(t)) return undefined;
  return t;
};

/**
 * 표 판독 한 줄을 사양으로 정규화한다(순수 — 테스트 대상).
 * · 자리표시자·빈값은 뺀다 · 줄바꿈으로 나열된 값(KC 번호 2개)은 " / " 로 잇는다
 * · productName 은 사양이 아니지만 "…(기본모델명:203)" 안의 모델명은 건진다
 * · 라벨을 값으로 쓴 오판("KC_전파_안전인증_번호_공지" 류)은 뺀다 — 값에 밑줄·'공지'·'인증번호' 라벨어가 있으면 읽은 게 아니다
 */
export function normalizeVisionRow(raw: Record<string, string>): ProductSpec {
  const labelLike = (v: string) => /_|공지|인증번호$|항목|^브랜드$|^모델명$|^재질$|^색상$/.test(v);
  const take = (k: TableKey) => {
    const joined = (raw[k] ?? "")
      .split(/\r?\n|\s*\/\s*(?=[A-Z]{2,}[-0-9])/)
      .map((s) => clean(s))
      .filter((s): s is string => Boolean(s) && !labelLike(s!));
    return joined.length ? joined.join(" / ") : undefined;
  };
  const spec: ProductSpec = {
    brand: take("brand"),
    modelNo: take("modelNo"),
    kcCert: take("kcCert"),
    material: take("material"),
    color: take("color"),
    power: take("power"),
    size: take("size"),
    weight: take("weight"),
    madeIn: take("madeIn"),
    maker: take("maker"),
  };
  if (!spec.modelNo) {
    const inline = (raw.productName ?? "").match(/(?:기본)?모델명\s*[:：]\s*([^)\s]+)/);
    if (inline) spec.modelNo = clean(inline[1]);
  }
  if (isDiagramDump(spec.size)) delete spec.size;
  if (isNotAMaker(spec.maker)) delete spec.maker;
  for (const k of Object.keys(spec) as (keyof ProductSpec)[]) if (spec[k] == null) delete spec[k];
  return spec;
}

/**
 * 🔴 **치수 도해를 사양표 값으로 들고 온 것**을 버린다.
 *
 * 실측(2026-09-15, gold 8건): 세면기 9130482 의 사양표에는 크기 행이 아예 없는데, 모델은
 * 제품 그림에 붙은 치수들을 긁어 `size:"53mm x 150mm x 143mm x 36mm"` 를 냈다(Q8 은 9개까지
 * 긁었다 — `…/70mm/215mm/19mm/32mm/1.5M/500mm`). 도해 수치는 부속·부위별 치수라 쿠팡
 * 상품 크기 고시에 그대로 나가면 틀린 표기가 된다.
 *
 * 판정: **수치+단위 토큰이 4개 이상**이면 도해를 긁은 것으로 본다. 같은 gold 에서 정상 크기의
 * 최대 토큰 수는 3 이었다("17cm x 34cm, 두께 6mm" · "25x12x11 cm").
 */
export function isDiagramDump(size: string | undefined): boolean {
  if (!size) return false;
  const tokens = size.match(/\d+(?:\.\d+)?\s*(?:mm|cm|m|M)\b/g) ?? [];
  return tokens.length >= 4;
}

/**
 * 🔴 제조사 자리에 **제조사가 아닌 것**이 온 것을 버린다.
 *
 * 실측(2026-09-15): 요가매트 53971425 는 표가 '제조국/제조사 · 중국 수입제품' 한 행이라
 * 모델이 `maker:"중국 수입제품"` 을 냈고, 세면기는 'A/S및문의 · 판매자 연락처 참조' 에서
 * `maker:"판매자 연락처 참조"` 를 냈다. 둘 다 회사 이름이 아니다 — 그대로 두면 쿠팡
 * 제조자 고시에 "중국 수입제품"이 올라간다.
 */
export function isNotAMaker(maker: string | undefined): boolean {
  const v = (maker ?? "").trim();
  if (!v) return false;
  // 자리표시자·안내문구
  if (/참조|문의|연락처|상세페이지|별도표기|해당\s*없음/.test(v)) return true;
  // 법인 표지가 하나도 없는데 국가·수입 표현만 있는 값 — '중국 수입제품' 류
  const hasCompanyMark = /\(?주\)?|㈜|회사|컴퍼니|corp|inc|ltd|co\.|company|社|산업|물산|무역|공업/i.test(v);
  return !hasCompanyMark && /수입제품|수입산|국산|중국|대한민국|한국|베트남|미얀마|인도|태국|일본|미국/.test(v);
}

/** 값이 있는 항목 수 — "표를 찾았다"의 판정 재료 */
export function specFieldCount(spec: ProductSpec): number {
  return Object.entries(spec).filter(([k, v]) => k !== "extra" && typeof v === "string" && v.trim()).length;
}

/**
 * 표를 찾았나 — 모델명이 있거나 값이 3개 이상이면 고시표를 읽은 것이다.
 * (벤치: 고시표 조각은 5~9개 값을 한 번에 줬고, 표 없는 조각은 치수 1개 이하였다.)
 */
export function isTableHit(spec: ProductSpec): boolean {
  return Boolean(spec.modelNo) || specFieldCount(spec) >= 3;
}

/** 먼저 읽은 값을 유지하며 합친다 — 표 조각을 먼저 물으므로 표 값이 이긴다 */
export function mergeSpec(base: ProductSpec, add: ProductSpec): ProductSpec {
  const out: ProductSpec = { ...base };
  for (const [k, v] of Object.entries(add) as [keyof ProductSpec, string | undefined][]) {
    if (k === "extra" || !v) continue;
    if (!out[k]) out[k] = v;
  }
  return out;
}

/**
 * KC 인증번호 꼴 — 국가기술표준원·전파연구원 번호는 영문 접두 + 숫자·하이픈이다(MSIP-REI-…·R-R-…·XU101361-18001C·CB…).
 * 🔴 따로 물은 답은 이 꼴일 때만 받는다: 틀린 인증번호는 빈칸보다 나쁘다(허위 인증표시).
 */
const KC_SHAPE = /^[A-Z]{1,4}(?:-[A-Z0-9]{1,5}){0,2}-?[A-Z0-9-]{4,}$/;
export function acceptKc(answer: string | null | undefined): string | undefined {
  const t = clean(answer ?? "");
  if (!t) return undefined;
  const token = t.split(/\s|[,;·]/)[0]?.replace(/[.:]$/, "") ?? "";
  // 실제 번호는 숫자가 한 자리뿐인 것도 있다(MSIP-REI-PO7-SWEEPING-ROBOT, 로봇청소기 실측) — 숫자 1개 이상 + 하이픈 또는 8자 이상
  if (!KC_SHAPE.test(token) || !/\d/.test(token) || /[가-힣]/.test(token) || (!token.includes("-") && token.length < 8)) return undefined;
  return token;
}

/** 브랜드 답 — 짧은 한 단어만. 라벨어·밑줄·'없음' 류는 읽은 게 아니다. */
export function acceptBrand(answer: string | null | undefined): string | undefined {
  const t = clean(answer ?? "");
  if (!t) return undefined;
  const token = t.replace(/^브랜드\s*[:：]\s*/, "").split(/\s|[,;·]/)[0] ?? "";
  if (!token || token.length > 30 || /_|공지|브랜드|로고|없음|참조|알\s*수/.test(token)) return undefined;
  return token;
}

/**
 * 🔴 어떤 이미지를 볼지 고른다.
 * 실측(RESEARCH §2.0.4): 도매매 상세 이미지 31장 중 뒤쪽은 **공급사 추천상품 배너**
 * (전혀 다른 상품)였고, **파일 크기 상위가 실제 상세·사양표**였다.
 * 앞에서부터 N장만 보면 사양표를 놓친다(실측: modelNo 누락).
 * → 크기 상위를 먼저(표가 있을 확률 순), 첫 장(브랜드 로고)은 맨 뒤에 붙인다.
 */
async function pickImages(urls: string[], take = 5): Promise<{ tableFirst: string[]; logo: string | null }> {
  // 🔴 공지·배송·반품·고객센터 이미지는 사양이 없다. 그런데 파일이 크다 —
  //    실측(2026-09-15, 수전 66309359): 상세 13장 중 **최대 파일이 배송안내(CS_B2B_ON.jpg)**였고
  //    크기 상위만 보던 규칙이 그걸 1순위로 읽었다. 이름으로 먼저 걸러낸다.
  const usable = urls.filter((u) => !isNoticeImage(u));
  const pool = (usable.length ? usable : urls).slice(0, 24);
  const sized = await Promise.all(
    pool.map(async (u) => {
      try {
        const r = await fetch(u, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(10_000) });
        return { u, size: Number(r.headers.get("content-length") ?? 0) };
      } catch {
        return { u, size: 0 };
      }
    }),
  );
  const biggest = sized
    .sort((a, b) => b.size - a.size)
    .map((s) => s.u)
    .slice(0, take);
  const first = urls[0] ?? null;
  return { tableFirst: biggest, logo: first && !biggest.includes(first) ? first : null };
}

/** 공급사가 상품마다 돌려쓰는 안내 이미지 — 파일명에 드러난다 */
const NOTICE_IMAGE = /\b(cs|delivery|notice|guide|banner|event|coupon|as)\b|공지|안내|필독|배송|반품|교환|환불|쿠폰|이벤트|추천|기획전/i;

function safeDecode(u: string): string {
  try {
    return decodeURIComponent(u);
  } catch {
    return u;
  }
}

/** 사양이 없는 안내 이미지인가 — 파일명 판정 */
export function isNoticeImage(url: string): boolean {
  return NOTICE_IMAGE.test(safeDecode(url));
}

/**
 * 장별 조각 목록 → **깊이 우선이 아니라 너비 우선** 순서.
 * [[A0,A1],[B0,B1],[C0]] → [A0,B0,C0,A1,B1]
 * 사양표는 각 장의 맨 아래(깊이 0)에 몰려 있으므로, 같은 호출 예산으로 더 많은 장의 아래를 본다.
 */
export function interleaveTiles(perImage: string[][]): string[] {
  const out: string[] = [];
  const deepest = Math.max(0, ...perImage.map((t) => t.length));
  for (let depth = 0; depth < deepest; depth++) {
    for (const tiles of perImage) if (tiles[depth]) out.push(tiles[depth]);
  }
  return out;
}

// --- 로컬 (ollama) ----------------------------------------------------------

/**
 * 🔴 num_predict 는 thinking 토큰까지 포함한 총량이다. 스키마 강제 + think:false 에서 표 한 장의 답은 50~150 토큰이다
 *    (벤치 eval_count 49~148). 600 이면 넉넉하고, 반복 루프(gemma4 1차 벤치 80~90초)를 여기서 끊는다.
 *    타임아웃은 모델 재적재(헤더 ⚠️)까지 감안해 넉넉히 둔다 — 없으면 Ollama 가 멈췄을 때 야간 소싱 전체가 매달린다.
 */
async function ollamaAsk(
  model: string,
  prompt: string,
  imageB64: string,
  options: { numPredict?: number; format?: unknown; timeoutMs?: number } = {},
): Promise<string | null> {
  try {
    const res = await fetch(`${ollamaBase()}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        ...(options.format ? { format: options.format } : {}),
        // num_ctx 20,480 = 이 PC 공유 계약(값이 다르면 Ollama 가 모델을 재적재해 다른 소비자를 밀어낸다, 2026-09-05)
        options: { temperature: 0, num_predict: options.numPredict ?? 600, num_ctx: 20_480 },
        messages: [{ role: "user", content: prompt, images: [imageB64] }],
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 240_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { message?: { content?: string } };
    return j.message?.content ?? null;
  } catch {
    return null;
  }
}

/**
 * 이미지 한 장에 한 번 묻기 — 사양 판독 밖의 쓰임(이미지 문구 검사 lib/imageClaims.ts)용. 모델은 사양 판독과 같은 규칙으로 고른다.
 * 실패는 사유로 돌려준다(빈 답을 "글자 없음"으로 읽지 않게).
 */
export async function visionAsk(
  prompt: string,
  imageB64: string,
  options: { numPredict?: number; format?: unknown; timeoutMs?: number; model?: string } = {},
): Promise<{ ok: true; text: string; model: string } | { ok: false; reason: string }> {
  let model = options.model;
  if (!model) {
    const picked = await resolveVisionModel();
    if (!picked.ok) return { ok: false, reason: picked.reason };
    model = picked.model;
  }
  const text = await ollamaAsk(model, prompt, imageB64, options);
  return text === null ? { ok: false, reason: `비전 모델(${model}) 응답 없음 — Ollama 가 멈췄거나 시간 초과` } : { ok: true, text, model };
}

/**
 * 표 조각을 크기 순으로 묻고 **표를 찾으면 멈춘다.** KC·브랜드는 표에서 못 얻었을 때만 한 번씩 더 묻는다.
 * 호출 수 = 표 ≤ MAX_TABLE_CALLS + KC ≤ 1 + 브랜드 ≤ 1.
 */
async function extractLocal(model: string, imageUrls: string[]): Promise<VisionResult | null> {
  const picked = await pickImages(imageUrls);
  const perImage = await Promise.all(picked.tableFirst.map((u) => toTiles(u)));
  /**
   * 🔴 **각 이미지의 맨 아래를 먼저 훑는다.** 실측(2026-09-15, 데이터셋 180조각 스크리닝):
   *    사양표의 **93%(26/28)가 최하단 조각**에 있었고, 그 표가 실린 이미지의 순번은 0~5 에
   *    고르게 흩어져 있었다. 한 장의 조각을 연달아 보던 옛 순서는 호출 예산(MAX_TABLE_CALLS)을
   *    앞 두 장에 다 쓰고 나머지 장의 표를 아예 못 봤다.
   *    같은 호출 수로 더 많은 장의 맨 아래를 보게 순서만 바꾼다.
   */
  const tableTiles = interleaveTiles(perImage);
  if (!tableTiles.length && !picked.logo) return null;

  let spec: ProductSpec = {};
  let calls = 0;
  for (const b of tableTiles) {
    if (calls >= MAX_TABLE_CALLS) break;
    calls += 1;
    const txt = await ollamaAsk(model, TABLE_PROMPT, b, { format: TABLE_SCHEMA });
    if (!txt) continue;
    const got = normalizeVisionRow(parseLoose(txt));
    spec = mergeSpec(spec, got);
    if (isTableHit(got)) break;
  }

  // KC — 표에 없었을 때만, 가장 큰 조각 한 장에 콕 집어 묻는다(꼴이 맞을 때만 받는다)
  if (!spec.kcCert && tableTiles[0]) {
    const kc = acceptKc(await ollamaAsk(model, KC_PROMPT, tableTiles[0], { numPredict: 200 }));
    if (kc) spec.kcCert = kc;
  }

  // 브랜드 — 표에 없었을 때만, 로고가 있는 첫 장(없으면 첫 조각)에 한 번
  if (!spec.brand) {
    const logoB64 = picked.logo ? (await toTiles(picked.logo, 1))[0] : tableTiles[0];
    if (logoB64) {
      const brand = acceptBrand(await ollamaAsk(model, BRAND_PROMPT, logoB64, { numPredict: 200 }));
      if (brand) spec.brand = brand;
    }
  }

  // 🔴 읽을 수 있었는데 사양표가 없었던 것은 실패가 아니다 — 빈 사양으로 낸다(호출부가 "판독 0항목"으로 적는다).
  //    실측(2026-09-06 자동 실행): 사진만 9장인 상품 4건이 "읽지 못했습니다"로 실패 목록에 올라 사람을 헷갈리게 했다.
  return {
    spec,
    missing: REQUIRED.filter((k) => !spec[k]),
    engine: "local",
    model,
  };
}

// --- 클라우드 (Claude) 폴백 --------------------------------------------------

const SYSTEM = `당신은 상품 상세페이지 이미지에서 제품 사양을 정확히 읽어내는 도구다.

규칙:
1. **이미지에 실제로 보이는 값만** 추출한다. 추측하거나 지어내지 않는다.
2. 값이 안 보이면 그 필드는 생략한다.
3. 여러 이미지에서 값이 충돌하면 '제품 사양' 표에 있는 값을 우선한다.
4. 모델명은 "기본모델명", "MODEL", "품번" 등으로 표기된 실제 식별자다.
   "상세페이지 참조" 같은 안내 문구는 모델명이 아니다 — 그런 경우 생략한다.
5. 반드시 JSON만 출력한다.`;

const SCHEMA = {
  type: "object" as const,
  properties: {
    brand: { type: "string" },
    modelNo: { type: "string" },
    kcCert: { type: "string" },
    material: { type: "string" },
    color: { type: "string" },
    power: { type: "string" },
    size: { type: "string" },
    weight: { type: "string" },
    madeIn: { type: "string" },
    maker: { type: "string" },
    summary: { type: "string", description: "제품 한 줄 소개 (40자 이내)" },
    highlights: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
  required: [] as string[],
};

async function extractClaude(imageUrls: string[], localReason: string): Promise<VisionOutcome> {
  const apiKey = env().ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      reason: `${localReason} · ANTHROPIC_API_KEY 도 없습니다`,
    };
  }
  const client = new Anthropic({ apiKey });
  try {
    const res = await client.messages.create({
      model: "claude-opus-5",
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            ...imageUrls.slice(0, 6).map((url) => ({
              type: "image" as const,
              source: { type: "url" as const, url },
            })),
            {
              type: "text" as const,
              text: "이 상세페이지 이미지들에서 제품 사양을 추출하십시오. '제품 사양' 표를 우선하십시오.",
            },
          ],
        },
      ],
    });
    const block = res.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") {
      return { ok: false, reason: "모델이 텍스트를 반환하지 않았습니다" };
    }
    const parsed = JSON.parse(block.text) as ProductSpec & {
      summary?: string;
      highlights?: string[];
    };
    const { summary, highlights, ...rest } = parsed;
    const spec = normalizeVisionRow(Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === "string" ? v : ""])));
    return {
      ok: true,
      data: {
        spec,
        summary,
        highlights,
        missing: REQUIRED.filter((k) => !spec[k]),
        engine: "claude",
        model: "claude-opus-5",
      },
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

// --- 진입점 -----------------------------------------------------------------

export async function extractSpec(imageUrls: string[]): Promise<VisionOutcome> {
  if (!imageUrls.length) return { ok: false, reason: "분석할 이미지가 없습니다" };

  // 로컬 우선 — 무료이고 실측 정확도가 클라우드와 같았다
  const resolved = await resolveVisionModel();
  let localReason: string;
  let localEmpty: VisionResult | null = null;
  if (resolved.ok) {
    const local = await extractLocal(resolved.model, imageUrls);
    if (local && specFieldCount(local.spec) > 0) return { ok: true, data: local };
    localEmpty = local;
    localReason = local
      ? `로컬 비전 모델(${resolved.model})이 이미지에서 사양표를 찾지 못했습니다`
      : `로컬 비전 모델(${resolved.model})이 이미지를 읽지 못했습니다`;
  } else {
    localReason = resolved.reason;
  }

  const cloud = await extractClaude(imageUrls, localReason);
  if (cloud.ok) return cloud;
  // 🔴 사양표가 없는 것은 실패가 아니다 — 이미지는 읽었고 표가 없었으면 빈 사양으로 낸다.
  if (localEmpty) return { ok: true, data: localEmpty };
  return cloud;
}
