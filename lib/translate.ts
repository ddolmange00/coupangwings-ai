import fs from "node:fs";
import path from "node:path";
import { env } from "./env.ts";
import { dataPath } from "./paths.ts";
import { productSimilarity } from "./productMatch.ts";

/**
 * 상품명 번역 SSOT — 용어집 → 파파고 → LLM 순으로 내려간다.
 *
 * 🔴 왜 3단인가: LLM 한 번에 맡기면 조용히 틀린다. 실측(2026-09-02)에서
 *    **"칼꽂이" → "knife sharpener"(칼갈이)** 로 번역돼 숫돌 목록이 칼꽂이 시세와 붙었고
 *    "마진 78% 해볼 만함"으로 표시됐다. 더 나쁜 건, 그날 번역이 **타임아웃돼 한국어 원문으로
 *    검색한 회차가 오히려 진짜 칼꽂이를 찾았다**는 것이다 — 번역이 성공할수록 나빠졌다.
 *
 * 그래서 순서를 이렇게 둔다:
 *   ① 용어집(우리가 확정한 것)  — 결정적. 한 번 고치면 다시는 안 틀린다.
 *   ② 파파고 NMT               — 한국어 상용 번역 전용 모델. 용어집 옵션도 지원한다.
 *   ③ LLM                      — 위 둘이 없을 때만. 역번역 대조로 의심스러우면 표시한다.
 *
 * 🔴 목적지가 영어만이 아니다. 1688·타오바오는 중국어 사이트다 —
 *    업계 표준 소싱 경로가 "키워드 → 1688"인데(아이템스카우트도 같은 동선) 영어로는 못 찾는다.
 */

export type TargetLang = "en" | "zh-CN";

export interface Translation {
  /** 실제로 검색에 쓸 문자열 */
  query: string;
  lang: TargetLang | "ko";
  /** 어디서 나온 값인가 — 화면이 신뢰도를 다르게 표시해야 한다 */
  source: "glossary" | "papago" | "llm" | "original";
  /** 번역을 못 했거나 의심스러운 이유. 없으면 null */
  note: string | null;
  /**
   * 역번역해서 원문과 대조한 결과. LLM 경로에서만 채운다.
   * 🔴 이건 **게이트가 아니라 경고**다. 올바른 번역도 역번역하면 동의어가 되어
   *    유사도가 낮게 나온다("러브젤" → "personal lubricant" → "개인용 윤활제").
   *    자동으로 버리면 맞는 번역까지 버린다 — 사람에게 보여주고 용어집에 넣게 한다.
   */
  backCheck: { back: string; similarity: number; suspicious: boolean } | null;
}

/** 역번역 유사도가 이 아래면 화면에 의심 표시를 단다(버리지는 않는다). */
export const BACK_CHECK_FLOOR = 0.3;

interface GlossaryEntry {
  en?: string;
  "zh-CN"?: string;
  /** 왜 이렇게 정했는지 — 나중에 누가 봐도 되돌리지 않게 */
  why?: string;
}

/**
 * 우리가 확정한 상품 용어. 여기 있으면 LLM 을 부르지 않는다.
 *
 * 씨앗은 **실측에서 틀렸던 것**으로 채운다 — 추측으로 사전을 만들지 않는다.
 * 새 항목은 화면의 "용어 고치기"로 쌓인다(사용자 파일이 우선).
 */
const SEED_GLOSSARY: Record<string, GlossaryEntry> = {
  // 🔴 중국어는 **동음이의를 피하도록 분류어를 붙여** 확정한다.
  //    실측(2026-09-02): "刀架" 만으로 1688 을 치면 주방 칼꽂이와 **선반 공구홀더**
  //    (899 CNY 공업용 tool holder)가 섞여 나온다. "厨房"(주방)을 붙이면 갈린다.
  칼꽂이: {
    en: "knife block",
    "zh-CN": "厨房刀架",
    why: "실측: LLM 이 knife sharpener(칼갈이)로 오역 · 중국어 刀架 는 공업용 툴홀더와 겹쳐 厨房 을 붙임",
  },
  칼블럭: { en: "knife block", "zh-CN": "厨房刀架" },
  칼갈이: { en: "knife sharpener", "zh-CN": "磨刀器" },
  수저통: { en: "cutlery holder", "zh-CN": "厨房筷子筒" },
  핀뱃지: { en: "enamel pin badge", "zh-CN": "金属胸章" },
};

const USER_GLOSSARY_FILE = () => dataPath("product-terms.json");

function readUserGlossary(): Record<string, GlossaryEntry> {
  try {
    const raw = fs.readFileSync(USER_GLOSSARY_FILE(), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, GlossaryEntry>) : {};
  } catch {
    // 파일이 없는 건 정상이다 — 씨앗만 쓴다.
    return {};
  }
}

/** 사용자가 고친 항목이 씨앗을 이긴다. 우리가 틀렸을 때 즉시 덮을 수 있어야 한다. */
export function glossary(): Record<string, GlossaryEntry> {
  return { ...SEED_GLOSSARY, ...readUserGlossary() };
}

/** 용어를 확정해 저장한다 — 같은 오역을 두 번 겪지 않게. */
export function saveTerm(korean: string, entry: GlossaryEntry): void {
  const file = USER_GLOSSARY_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const current = readUserGlossary();
  current[korean.trim()] = { ...current[korean.trim()], ...entry };
  fs.writeFileSync(file, JSON.stringify(current, null, 2), "utf-8");
}

// ─────────────────────────────────────────────────────────────────────────
// 파파고 — 한국어 상용 번역 전용 NMT
// ─────────────────────────────────────────────────────────────────────────

/**
 * 🔴 호스트가 `papago.apigw.ntruss.com` 이다.
 *    문서·블로그에 널리 퍼진 `naveropenapi.apigw.ntruss.com/nmt/v1/translation` 은
 *    실측(2026-09-02) 같은 키로 **403** 을 낸다. 그쪽을 쓰면 "키가 틀렸나" 하고 헤맨다.
 */
const PAPAGO_ENDPOINT = "https://papago.apigw.ntruss.com/nmt/v1/translation";

export type PapagoResult =
  | { ok: true; text: string }
  | { ok: false; reason: string; needsSubscription: boolean };

/**
 * 파파고 번역 1회.
 *
 * 🔴 키가 **검색용 API HUB 앱과 별개**다. 실측(2026-09-02):
 *    검색용 NCP_APIGW 키 → 401 errorCode 210(미구독).
 *    파파고 전용 앱 키(PAPAGO_CLIENT_*) → 200. 콘솔에서 앱을 따로 만들어야 한다.
 * 실측 품질: "칼꽂이" → en "Knife holder" · zh-CN "刀架".
 *    같은 말을 LLM 은 "knife sharpener"(칼갈이)로 틀렸다 — 파파고가 그 오역을 고친다.
 */
export async function papagoTranslate(
  text: string,
  target: TargetLang,
  fetchImpl: typeof fetch = fetch,
  /** 테스트에서 .env 없이 호출할 수 있게 하는 이음매. 운영에서는 넘기지 않는다. */
  creds?: { id: string; secret: string },
): Promise<PapagoResult> {
  const e = creds ? null : env();
  const id = creds?.id ?? e?.PAPAGO_CLIENT_ID;
  const secret = creds?.secret ?? e?.PAPAGO_CLIENT_SECRET;
  if (!id || !secret) {
    return {
      ok: false,
      reason: "PAPAGO_CLIENT_ID / PAPAGO_CLIENT_SECRET 가 .env 에 없습니다 — 네이버 클라우드에서 파파고 전용 앱을 만들어 발급받습니다",
      needsSubscription: false,
    };
  }
  try {
    const response = await fetchImpl(PAPAGO_ENDPOINT, {
      method: "POST",
      headers: {
        "X-NCP-APIGW-API-KEY-ID": id,
        "X-NCP-APIGW-API-KEY": secret,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: new URLSearchParams({ source: "ko", target, text }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json()) as {
      message?: { result?: { translatedText?: string } };
      error?: { errorCode?: string; message?: string };
    };
    if (!response.ok) {
      const code = body.error?.errorCode ?? String(response.status);
      // 210 = 인증은 됐는데 이 API 를 구독하지 않았다. 키 문제와 구분해서 알린다.
      const needsSubscription = code === "210";
      return {
        ok: false,
        needsSubscription,
        reason: needsSubscription
          ? "파파고 미구독 — 콘솔에서 이 앱에 Papago Translation 을 추가해야 합니다"
          : `파파고 호출 실패 (${code}) ${body.error?.message ?? ""}`.trim(),
      };
    }
    const out = body.message?.result?.translatedText?.trim();
    if (!out) return { ok: false, reason: "파파고 응답에 번역문이 없습니다", needsSubscription: false };
    return { ok: true, text: out };
  } catch (error) {
    return {
      ok: false,
      needsSubscription: false,
      reason: `파파고 요청 실패 — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export interface TranslateDeps {
  /** LLM 번역 1회. 용어집·파파고가 없을 때만 부른다. */
  llm: (korean: string, target: TargetLang) => Promise<string>;
  /** 역번역 1회 — 대조용. 없으면 backCheck 를 만들지 않는다. */
  back?: (foreign: string, target: TargetLang) => Promise<string>;
  papago?: (text: string, target: TargetLang) => Promise<PapagoResult>;
}

/**
 * 한국어 상품 키워드를 목적지 언어로. 용어집 → 파파고 → LLM.
 *
 * 한국어가 아니면 그대로 쓴다(이미 영어·중국어면 번역할 게 없다).
 */
export async function translateProductTerm(
  keyword: string,
  target: TargetLang,
  deps: TranslateDeps,
): Promise<Translation> {
  const term = keyword.trim();
  if (!/[가-힣]/.test(term)) {
    return { query: term, lang: "ko", source: "original", note: null, backCheck: null };
  }

  const hit = glossary()[term]?.[target];
  if (hit) return { query: hit, lang: target, source: "glossary", note: null, backCheck: null };

  if (deps.papago) {
    const p = await deps.papago(term, target);
    if (p.ok) return { query: p.text, lang: target, source: "papago", note: null, backCheck: null };
    // 파파고가 안 되면 LLM 으로 내려가되 그 이유를 들고 간다 — 조용히 사라지지 않게.
    const fallback = await viaLlm(term, target, deps);
    return { ...fallback, note: [p.reason, fallback.note].filter(Boolean).join(" · ") || null };
  }

  return viaLlm(term, target, deps);
}

async function viaLlm(term: string, target: TargetLang, deps: TranslateDeps): Promise<Translation> {
  let out: string;
  try {
    out = (await deps.llm(term, target)).trim().split("\n")[0].replace(/^["']|["'.]$/g, "").trim();
  } catch (error) {
    return {
      query: term,
      lang: "ko",
      source: "original",
      note: `번역 실패로 한국어 원문으로 검색합니다 — ${error instanceof Error ? error.message : String(error)}`,
      backCheck: null,
    };
  }
  if (!out || out.length > 60 || (target === "en" && /[가-힣]/.test(out))) {
    return {
      query: term,
      lang: "ko",
      source: "original",
      note: "번역 결과가 상품명 형태가 아니라 한국어 원문으로 검색합니다",
      backCheck: null,
    };
  }

  // 역번역 대조 — 버리는 게 아니라 의심스러우면 표시한다(§ Translation.backCheck).
  let backCheck: Translation["backCheck"] = null;
  if (deps.back) {
    try {
      const back = (await deps.back(out, target)).trim().split("\n")[0].replace(/^["']|["'.]$/g, "").trim();
      const similarity = productSimilarity(term, back);
      backCheck = { back, similarity, suspicious: similarity < BACK_CHECK_FLOOR };
    } catch {
      // 역번역 실패는 번역 실패가 아니다 — 대조만 못 한 것으로 둔다.
      backCheck = null;
    }
  }

  return {
    query: out,
    lang: target,
    source: "llm",
    note: backCheck?.suspicious
      ? `번역 확인 필요 — "${term}" → "${out}" → 되돌리면 "${backCheck.back}" 입니다. 다르면 용어를 고쳐 주십시오.`
      : null,
    backCheck,
  };
}
