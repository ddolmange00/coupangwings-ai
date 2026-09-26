import { env } from "./env.ts";
import { llmChat } from "./llm.ts";
import { keepOverseasProducts } from "./supplyOptions.ts";

/**
 * Exa 검색 — 해외 소싱(알리·테무·1688) **참고** 채널.
 *
 * 🔴 정규식 가격 추출을 버리고 **outputSchema 구조화 추출**로 바꿨다(2026-08-03).
 *    정규식은 알리바바 한국어 리스팅에서 거의 전부 null 이었다(실측).
 *
 * 실측 비교(query="dehumidifier", numResults=10):
 *   type=auto,      contents.highlights        → items 6,  가격 0건   (3.4s, $0.007)
 *   type=deep-lite, contents.text 3000자        → items 8,  가격 1건   (5.1s, $0.012)
 *   type=deep,      contents.text + livecrawl  → items 10, 가격 10건  (17.4s, $0.012)
 *   → **deep + livecrawl 채택.** 17초는 1일 캐시 뒤라 사용자가 체감하지 않는다.
 *
 * 공식 계약(docs.exa.ai 코딩 에이전트 가이드 실독):
 *   · `outputSchema`·`systemPrompt` 는 **top-level** — `contents` 안에 넣으면 조용히 무시된다
 *     (첫 시도에서 output:null 로 실측 확인).
 *   · 응답은 `output.content`(스키마 주면 object) + `output.grounding`(필드별 인용).
 *   · 스키마 제약: 중첩 2단 · 프로퍼티 총 10개. 인용 필드는 넣지 않는다(grounding 이 자동).
 */

const ENDPOINT = "https://api.exa.ai/search";

/**
 * 🔴 소싱처를 **언어로 갈라야** 한다. 실측(2026-09-02):
 *    영어("knife block")로 1688 을 치면 안 나오고, 중국어("刀架 厨房 批发")로 치면
 *    304 스테인리스 칼꽂이가 **5.36 CNY(약 1,050원)** 에 MOQ 1000件으로 잡힌다.
 *    같은 상품의 국내 시세가 12,370원이다 — 진짜 공장가는 중국어로만 열린다.
 *    업계 표준 동선(아이템스카우트 등)이 "키워드 → 1688"인 이유가 이것이다.
 */
export const SOURCING_DOMAINS = [
  "aliexpress.com",
  "temu.com",
  "alibaba.com",
] as const;

/** 중국어로만 열리는 도매처. 영어 질의로는 결과가 안 나온다. */
export const CHINA_DOMAINS = ["1688.com", "taobao.com"] as const;

/** 중국 도매 검색에 붙이는 말 — 소매 페이지가 아니라 도매 목록을 잡기 위한 것. */
const CHINA_QUERY_SUFFIX = " 批发";

export type ExaResult<T> = { ok: true; data: T } | { ok: false; reason: string };

export interface GlobalItem {
  name: string;
  /** 페이지 표기 그대로의 숫자. 없으면 null — 지어내지 않는다 */
  priceValue: number | null;
  /** ISO 3자 통화. 없으면 null */
  currency: string | null;
  url: string | null;
  site: string | null;
  shippingNote: string | null;
  moq: string | null;
  /** 별점(5점 만점). 페이지에 없으면 null — 0 으로 두면 "나쁨"과 구별이 안 된다. */
  rating: number | null;
  /** 리뷰·평가 수. 평점이 몇 명의 것인지 모르면 평점만으로는 못 믿는다. */
  reviewCount: number | null;
}

export interface GlobalSearch {
  items: GlobalItem[];
  /** 실제로 검색에 쓴 쿼리 — 번역됐는지 화면이 말할 수 있게 */
  query: string;
  translated: boolean;
  translateNote: string | null;
  tookMs: number;
  /** 중국 도매(1688·타오바오) 트랙에 쓴 중국어 질의. 못 만들었으면 null */
  chinaQuery: string | null;
  /** 트랙별 실패 사유 — 한쪽이 죽어도 다른 쪽 결과를 살리되 이유는 남긴다 */
  trackNotes: string[];
}

/** 프로퍼티 10개 제한: items(1) + 하위 7개 = 8 */
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          price_value: { type: "number" },
          currency: { type: "string" },
          url: { type: "string" },
          site: { type: "string" },
          moq: { type: "string" },
          // 🔴 값싼 것을 고르면 반품으로 돌아온다 — 품질 신호가 없으면 원가 비교는 반쪽이다.
          //    실측(2026-09-03): 자리를 만드니 알리·알리바바에서 평점 4.3~4.6 ·
          //    리뷰 800~2,000건이 실제로 나왔다(자리가 없을 때는 전건 미확인이었다).
          //    다만 이 값은 **LLM 이 페이지에서 읽은 것**이지 구조화 API 필드가 아니다 —
          //    사실이 아니라 신호로 다룬다(sold_count 는 요청해도 안 나와서 뺐다).
          rating: { type: "number" },
          review_count: { type: "number" },
        },
        required: ["name"],
      },
    },
  },
  required: ["items"],
} as const;

const SYSTEM_PROMPT =
  "Extract only product listings with their listed price. Collapse duplicates. " +
  "price_value = numeric price exactly as shown on the page; currency = 3-letter ISO code " +
  "(USD/CNY/EUR/KRW). moq = minimum order quantity. " +
  "rating = star rating out of 5 if shown. review_count = number of ratings or reviews if shown. " +
  "If a field is not visible on the page, omit it rather than guessing.";

/**
 * 🔴 직역 금지 프롬프트 + few-shot.
 *    실측(2026-08-03): 직역 프롬프트는 "러브젤 → love jelly" 를 내놨고, 그런 단어로는
 *    해외 사이트에서 아무것도 안 잡힌다. 무선청소기는 공백까지 뭉개
 *    "wirelessvacuumcleaner", 음식물처리기는 한 문장짜리 설명을 뱉었다.
 *    few-shot 3개를 넣으니 personal lubricant / wireless vacuum cleaner /
 *    food waste disposal unit 로 교정됐다.
 */
const TRANSLATE_PROMPT = (kw: string) =>
  "You are naming a product for search on Amazon/AliExpress.\n" +
  "Rules: do NOT translate literally. Output the English product name shoppers actually use.\n" +
  "Examples:\n러브젤 -> personal lubricant\n냉감패드 -> cooling gel mattress pad\n셀카봉 -> selfie stick\n\n" +
  "Reply with ONLY the English product name, no punctuation.\n\n" +
  `${kw} ->`;

/**
 * 🔴 재확인(2차 질의) 단계는 **넣었다가 뺐다.**
 *    실측(2026-08-03): 1차 few-shot 이 "러브젤 → personal lubricant" 로 맞게 냈는데,
 *    "이게 맞나?"라고 되묻자 qwen 이 **"love jelly" 로 스스로 뒤집었다.**
 *    유도 질문이 오히려 정답을 무너뜨린다 — few-shot 한 번이 더 정확하다.
 *    (러브젤·냉감패드·셀카봉·무선청소기·음식물처리기 전부 1차에서 정답)
 */

/** 번역 캐시 — 같은 키워드를 매번 로컬 LLM 에 물어보지 않는다 */
const TKEY = Symbol.for("coupangwings.exaTranslate");
const gt = globalThis as unknown as Record<symbol, Map<string, string> | undefined>;
const translateCache: Map<string, string> = (gt[TKEY] ??= new Map());

/**
 * 한국어 키워드 → 영어 상품명. LLM 1회 호출(로컬 qwen2.5 우선 · 없으면 Claude 폴백).
 * 🔴 실패하면 **원문 그대로 쓰고 그 사실을 기록**한다 — 조용히 한국어로 검색하면
 *    결과가 왜 빈약한지 아무도 모른다.
 */
/** 번역 1회 — 로컬 Ollama 우선, 없으면 Claude 폴백(lib/llm.ts:llmChat) */
async function translateOnce(prompt: string, timeoutMs: number): Promise<string> {
  const res = await llmChat(
    "해외 쇼핑몰 검색어 번역기입니다. 설명 없이 상품명만 답합니다.",
    [{ role: "user", content: prompt }],
    // 상품명 한 줄이면 충분하다 — 클라우드 폴백 비용을 여기서 막는다
    { timeoutMs, maxTokens: 64 },
  );
  return res.text;
}

export async function toEnglish(
  keyword: string,
): Promise<{ query: string; translated: boolean; note: string | null }> {
  // 🔴 번역은 lib/translate.ts 가 SSOT 다 — 용어집 → 파파고 → LLM 순으로 내려간다.
  //    여기서 LLM 을 직접 부르던 것이 "칼꽂이 → knife sharpener" 오역의 자리였다.
  const { translateProductTerm, papagoTranslate } = await import("./translate.ts");
  const result = await translateProductTerm(keyword, "en", {
    llm: (korean) => translateOnce(TRANSLATE_PROMPT(korean), 30_000),
    // 역번역 대조 — 틀린 번역을 버리진 않지만 사람이 알아볼 수 있게 표시한다.
    back: (foreign) =>
      translateOnce(`Translate this product name to Korean. Answer with the Korean name only.

${foreign}`, 20_000),
    papago: (text, target) => papagoTranslate(text, target),
  });
  if (result.source !== "original") translateCache.set(keyword, result.query);
  return {
    query: result.query,
    translated: result.lang !== "ko",
    note: result.note,
  };
}

interface ExaRaw {
  output?: {
    content?: { items?: Record<string, unknown>[] } | string;
  };
  costDollars?: { total?: number };
}

function str(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
}

/** Exa 검색 1회 — 도메인 묶음 하나를 친다. 트랙별로 따로 부른다. */
async function exaTrack(
  key: string,
  query: string,
  domains: readonly string[],
  numResults: number,
): Promise<{ ok: true; items: GlobalItem[] } | { ok: false; reason: string }> {
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify({
        query,
        numResults,
        // deep + livecrawl 이라야 가격이 잡힌다(위 실측표). 1일 캐시 뒤라 지연은 감춰진다.
        type: "deep",
        includeDomains: [...domains],
        outputSchema: OUTPUT_SCHEMA,
        systemPrompt: SYSTEM_PROMPT,
        contents: { text: { maxCharacters: 4000 }, maxAgeHours: 0 },
      }),
      signal: AbortSignal.timeout(150_000),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, reason: `Exa 조회 실패 (${res.status}) — ${text.slice(0, 200)}` };

    const json = JSON.parse(text) as ExaRaw;
    const content = json.output?.content;
    const raw = typeof content === "object" && content ? (content.items ?? []) : [];
    return {
      ok: true,
      items: raw.map((r) => {
        const p = Number(r.price_value);
        return {
          name: str(r.name) ?? "(이름 없음)",
          priceValue: Number.isFinite(p) && p > 0 ? p : null,
          currency: str(r.currency)?.toUpperCase() ?? null,
          url: str(r.url),
          site: str(r.site),
          shippingNote: str(r.shipping_note),
          moq: str(r.moq),
          rating: Number.isFinite(Number(r.rating)) && Number(r.rating) > 0 ? Number(r.rating) : null,
          reviewCount:
            Number.isFinite(Number(r.review_count)) && Number(r.review_count) >= 0 ? Number(r.review_count) : null,
        };
      }),
    };
  } catch (e) {
    return { ok: false, reason: `Exa 호출 실패 — ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * 해외 매입 후보 — **영어 트랙과 중국어 트랙을 함께** 돈다.
 *
 * 🔴 한 언어로는 반쪽이다. 실측(2026-09-02, 칼꽂이):
 *    영어 "knife block" → AliExpress 목판 칼꽂이 4.5~13 USD(소매가에 가깝다)
 *    중국어 "刀架 批发" → 1688 304 스테인리스 칼꽂이 **5.36 CNY(약 1,050원)** MOQ 1000件
 *    진짜 공장가는 중국어로만 열리고, 그게 마진의 실체다.
 * 두 트랙은 병렬로 돌고, 한쪽이 죽어도 다른 쪽 결과를 살리되 사유는 trackNotes 에 남긴다.
 */
export async function searchGlobal(
  keyword: string,
  numResults = 10,
): Promise<ExaResult<GlobalSearch>> {
  const key = env().EXA_API_KEY;
  if (!key) {
    return {
      ok: false,
      reason:
        "EXA_API_KEY 가 .env 에 없습니다 — dashboard.exa.ai 에서 발급하십시오(무료 크레딧 제공)",
    };
  }

  const t0 = Date.now();
  const { translateProductTerm, papagoTranslate } = await import("./translate.ts");


  const [en, zh] = await Promise.all([
    toEnglish(keyword),
    // 중국어는 LLM 폴백을 두지 않는다 — 중국어 상품명을 LLM 이 지어내면 검색이 통째로 어긋난다.
    translateProductTerm(keyword, "zh-CN", {
      llm: async () => {
        throw new Error("중국어는 용어집·파파고로만 만든다");
      },
      papago: (text, target) => papagoTranslate(text, target),
    }).catch(() => null),
  ]);


  const chinaQuery = zh && zh.lang === "zh-CN" ? `${zh.query}${CHINA_QUERY_SUFFIX}` : null;
  const trackNotes: string[] = [];
  if (!chinaQuery) {
    trackNotes.push(
      `중국 도매(1688·타오바오)를 건너뜁니다 — 중국어 검색어를 못 만들었습니다${zh?.note ? ` (${zh.note})` : ""}`,
    );
  }

  const [enTrack, zhTrack] = await Promise.all([
    exaTrack(key, en.query, SOURCING_DOMAINS, numResults),
    chinaQuery ? exaTrack(key, chinaQuery, CHINA_DOMAINS, numResults) : Promise.resolve(null),
  ]);

  if (!enTrack.ok) trackNotes.push(`해외몰 트랙 실패 — ${enTrack.reason}`);
  if (zhTrack && !zhTrack.ok) trackNotes.push(`중국 도매 트랙 실패 — ${zhTrack.reason}`);

  // 🔴 상품 상세 주소만 남긴다 — 카테고리·검색 페이지의 가격은 그 상품을 그 값에 산다는 근거가 아니다(lib/supplyOptions.ts isOverseasProductUrl).
  //    버린 수는 사유로 남긴다(trackNotes → 화면의 검색어 설명).
  const products = keepOverseasProducts([
    ...(enTrack.ok ? enTrack.items : []),
    ...(zhTrack?.ok ? zhTrack.items : []),
  ]);
  if (products.note) trackNotes.push(products.note);
  const items = products.kept;
  if (!items.length) {
    return { ok: false, reason: trackNotes.join(" · ") || "해외 후보를 찾지 못했습니다" };
  }

  return {
    ok: true,
    data: {
      items,
      query: en.query,
      translated: en.translated,
      translateNote: en.note,
      chinaQuery,
      trackNotes,
      tookMs: Date.now() - t0,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 쿠팡 판매가 [참고] — Exa **인덱스 캐시**에서만 읽는다
// ─────────────────────────────────────────────────────────────────────────

/**
 * 🔴 쿠팡을 직접 호출·크롤링하지 않는다(CLAUDE.md §3.1 red line).
 *    이 채널은 Exa 가 이미 가진 검색 인덱스를 조회할 뿐이고, 우리 앱은 쿠팡에
 *    어떤 요청도 보내지 않는다.
 *
 * 🔴 `maxAgeHours: -1`(캐시 전용)이 **필수**다. 0(라이브 크롤)로 두면 쿠팡이
 *    Access denied 로 막아 전부 실패한다(실측 2026-08-03).
 *    대가로 **수집 시점을 알 수 없다** — 화면에 그 사실을 반드시 함께 띄운다.
 */
export interface CoupangPrice {
  name: string;
  priceKrw: number | null;
  url: string | null;
}

const COUPANG_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          price_krw: { type: "number" },
          url: { type: "string" },
        },
        required: ["name"],
      },
    },
  },
  required: ["items"],
} as const;

export async function coupangPrices(
  query: string,
  numResults = 10,
): Promise<ExaResult<CoupangPrice[]>> {
  const key = env().EXA_API_KEY;
  if (!key) {
    return {
      ok: false,
      reason: "EXA_API_KEY 가 .env 에 없습니다 — dashboard.exa.ai 에서 발급하십시오",
    };
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify({
        query,
        numResults,
        type: "deep",
        includeDomains: ["coupang.com"],
        outputSchema: COUPANG_SCHEMA,
        systemPrompt:
          "쿠팡 상품 페이지 캐시에서 상품명과 판매가(원)만 추출. 확실한 것만, 불확실하면 생략.",
        // 캐시 전용 — 라이브 크롤은 쿠팡이 차단한다
        contents: { text: { maxCharacters: 4000 }, maxAgeHours: -1 },
      }),
      signal: AbortSignal.timeout(120_000),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, reason: `쿠팡 인덱스 조회 실패 (${res.status}) — ${text.slice(0, 200)}` };
    }
    const json = JSON.parse(text) as ExaRaw;
    const content = json.output?.content;
    const raw = typeof content === "object" && content ? (content.items ?? []) : [];
    const items: CoupangPrice[] = raw
      .map((r) => {
        const p = Number(r.price_krw);
        return {
          name: str(r.name) ?? "(이름 없음)",
          priceKrw: Number.isFinite(p) && p > 0 ? p : null,
          url: str(r.url),
        };
      })
      .filter((i) => i.priceKrw !== null);
    return { ok: true, data: items };
  } catch (e) {
    return {
      ok: false,
      reason: `쿠팡 인덱스 호출 실패 — ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
