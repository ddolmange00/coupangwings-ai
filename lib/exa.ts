import { env } from "./env";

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
const OLLAMA = "http://localhost:11434/api/generate";

export const SOURCING_DOMAINS = [
  "aliexpress.com",
  "temu.com",
  "1688.com",
  "alibaba.com",
] as const;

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
}

export interface GlobalSearch {
  items: GlobalItem[];
  /** 실제로 검색에 쓴 쿼리 — 번역됐는지 화면이 말할 수 있게 */
  query: string;
  translated: boolean;
  translateNote: string | null;
  tookMs: number;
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
          shipping_note: { type: "string" },
          moq: { type: "string" },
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
  "(USD/CNY/EUR/KRW). shipping_note = shipping/delivery text if shown. moq = minimum order quantity. " +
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
 * 한국어 키워드 → 영어 상품명. 로컬 qwen2.5 1회 호출.
 * 🔴 실패하면 **원문 그대로 쓰고 그 사실을 기록**한다 — 조용히 한국어로 검색하면
 *    결과가 왜 빈약한지 아무도 모른다.
 */
/** 로컬 qwen 호출 한 번 */
async function ollama(prompt: string, timeoutMs: number): Promise<string> {
  const res = await fetch(OLLAMA, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen2.5:14b",
      prompt,
      stream: false,
      options: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`ollama ${res.status}`);
  const j = (await res.json()) as { response?: string };
  return j.response ?? "";
}

export async function toEnglish(
  keyword: string,
): Promise<{ query: string; translated: boolean; note: string | null }> {
  if (!/[가-힣]/.test(keyword)) return { query: keyword, translated: false, note: null };

  const hit = translateCache.get(keyword);
  if (hit) return { query: hit, translated: true, note: null };

  try {
    const raw = await ollama(TRANSLATE_PROMPT(keyword), 30_000);
    const out = raw.trim().split("\n")[0].replace(/^["']|["'.]$/g, "").trim();
    if (!out || /[가-힣]/.test(out) || out.length > 60) {
      throw new Error("번역 결과가 영어 상품명이 아님");
    }

    translateCache.set(keyword, out);
    return { query: out, translated: true, note: null };
  } catch (e) {
    return {
      query: keyword,
      translated: false,
      note: `영어 번역 실패로 한국어 원문으로 검색했습니다 — ${e instanceof Error ? e.message : String(e)}`,
    };
  }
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
  const { query, translated, note } = await toEnglish(keyword);

  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify({
        query,
        numResults,
        // deep + livecrawl 이라야 가격이 잡힌다(위 실측표). 1일 캐시 뒤라 지연은 감춰진다.
        type: "deep",
        includeDomains: [...SOURCING_DOMAINS],
        outputSchema: OUTPUT_SCHEMA,
        systemPrompt: SYSTEM_PROMPT,
        contents: { text: { maxCharacters: 4000 }, maxAgeHours: 0 },
      }),
      signal: AbortSignal.timeout(120_000),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, reason: `Exa 조회 실패 (${res.status}) — ${text.slice(0, 300)}` };
    }

    const json = JSON.parse(text) as ExaRaw;
    const content = json.output?.content;
    const raw = typeof content === "object" && content ? (content.items ?? []) : [];

    const items: GlobalItem[] = raw.map((r) => {
      const p = Number(r.price_value);
      return {
        name: str(r.name) ?? "(이름 없음)",
        priceValue: Number.isFinite(p) && p > 0 ? p : null,
        currency: str(r.currency)?.toUpperCase() ?? null,
        url: str(r.url),
        site: str(r.site),
        shippingNote: str(r.shipping_note),
        moq: str(r.moq),
      };
    });

    return {
      ok: true,
      data: { items, query, translated, translateNote: note, tookMs: Date.now() - t0 },
    };
  } catch (e) {
    return { ok: false, reason: `Exa 호출 실패 — ${e instanceof Error ? e.message : String(e)}` };
  }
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
