import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env.ts";
import { readSettings } from "./settings.ts";

/** Ollama 도 Claude 도 없을 때. 호출부는 빈 문장을 만들지 말고 에이전트 작업으로 남긴다 */
export class LlmPendingError extends Error {
  readonly code = "llm-pending" as const;
  constructor(message: string) {
    super(message);
    this.name = "LlmPendingError";
  }
}

const DEFAULT_BASE_URL = "http://127.0.0.1:11434";
/**
 * 분류·번역 전용 클라우드 모델.
 * 🔴 상담·비전이 쓰는 상위 모델(claude-opus-5)을 여기 쓰지 않는다 — 키워드 60개를
 *    20개씩 나눠 매 수집마다 태우는 경로라 비용이 그대로 반복 비용이 된다.
 */
const CLOUD_UTILITY_MODEL = "claude-haiku-4-5-20251001";
// 2026-09-05 실측 교체(orca/control/ops/llm_bench): 키워드 분류 gemma4:12b 0.95 vs qwen3.5 0.85(3회 반복).
// 이 PC 는 Ollama 모델 1개만 적재되므로 코인 봇·관제와 같은 모델을 우선한다(수집 중 봇 모델 밀어내기 방지).
const MODEL_PREFERENCE = [
  "gemma4:12b",
  "qwen3.5:9b",
] as const;

/** Ollama /api/tags 한 항목 — capabilities 는 최신 Ollama 가 준다(구버전은 없을 수 있음) */
export interface OllamaModelInfo {
  name: string;
  /** ollama.com 원격 위임 모델(로컬 가중치 없음) — 로컬 우선 선택에서 후순위 */
  remote: boolean;
  capabilities: string[];
}

/**
 * 설치된 Ollama 모델 목록(capability 포함).
 * 🔴 어떤 모델이 깔려 있는지는 기계마다 다르다 — 이름을 하드코딩해 고르면
 *    "설정한 모델이 없어서 전부 실패" 사고가 난다(실사고 2026-08-26: 기본값
 *    qwen3.5:9b 부재 → 비전 추출 전면 불능. 실제로는 qwen3-vl:8b 가 설치돼 있었다).
 */
export async function listOllamaModels(timeoutMs = 2_000): Promise<OllamaModelInfo[]> {
  const res = await fetch(`${baseUrl()}/api/tags`, {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}`);
  const json = (await res.json()) as {
    models?: { name?: string; model?: string; remote_host?: string; capabilities?: string[] }[];
  };
  return (json.models ?? [])
    .map((x) => ({
      name: x.name ?? x.model ?? "",
      remote: Boolean(x.remote_host),
      capabilities: Array.isArray(x.capabilities) ? x.capabilities : [],
    }))
    .filter((x) => x.name);
}

/** 이름 관용 일치 — "qwen3-vl:8b" 설정이 "qwen3-vl:8b"든 "qwen3-vl:8b" 대신 ":latest" 꼬리가 붙든 잡는다 */
export function matchModelName(installed: string, wanted: string): boolean {
  if (installed === wanted) return true;
  const strip = (s: string) => (s.endsWith(":latest") ? s.slice(0, -":latest".length) : s);
  return strip(installed) === strip(wanted);
}

/**
 * 채팅용 모델 선택 — 설정값 → 선호 목록 → completion 가능한 로컬 모델 순.
 * embedding 전용 모델과 원격 위임 모델은 마지막까지 미룬다.
 */
export function pickChatModel(models: OllamaModelInfo[], configured?: string): string | null {
  if (configured) {
    const hit = models.find((m) => matchModelName(m.name, configured));
    if (hit) return hit.name;
    return null; // 설정한 모델이 없으면 임의 대체하지 않는다 — 호출부가 사유를 말한다
  }
  const usable = models.filter(
    (m) => m.capabilities.length === 0 || m.capabilities.includes("completion"),
  );
  for (const pref of MODEL_PREFERENCE) {
    const hit = usable.find((m) => matchModelName(m.name, pref));
    if (hit) return hit.name;
  }
  const local = usable.find((m) => !m.remote);
  return (local ?? usable[0])?.name ?? null;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmStatus {
  available: boolean;
  provider: "ollama" | "anthropic" | "none";
  model: string | null;
  baseUrl: string;
  models: string[];
  reason: string | null;
}

function baseUrl(): string {
  return (env().OLLAMA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export async function llmStatus(timeoutMs = 2_000): Promise<LlmStatus> {
  const base = baseUrl();
  if (readSettings().llmProvider === "agent") {
    if (env().ANTHROPIC_API_KEY) {
      return {
        available: true,
        provider: "anthropic",
        model: env().ANTHROPIC_MODEL || "claude-opus-5",
        baseUrl: base,
        models: [],
        reason: "설정이 에이전트 우선입니다. Ollama는 부르지 않고 Claude를 씁니다.",
      };
    }
    return {
      available: false,
      provider: "none",
      model: null,
      baseUrl: base,
      models: [],
      reason: "Ollama를 쓰지 않는 설정입니다. Claude 키도 없어 이 단계는 에이전트 작업으로 남깁니다.",
    };
  }
  try {
    const infos = await listOllamaModels(timeoutMs);
    const models = infos.map((m) => m.name);
    const configured = env().OLLAMA_MODEL?.trim();
    if (configured && !infos.some((m) => matchModelName(m.name, configured))) {
      const cloudAvailable = Boolean(env().ANTHROPIC_API_KEY);
      return {
        available: cloudAvailable,
        provider: cloudAvailable ? "anthropic" : "none",
        model: cloudAvailable ? env().ANTHROPIC_MODEL || "claude-opus-5" : null,
        baseUrl: base,
        models,
        reason: `설정한 로컬 모델 '${configured}'이 Ollama에 없습니다`,
      };
    }
    const selected = pickChatModel(infos, configured || undefined);
    if (!selected) throw new Error("설치된 Ollama 모델이 없습니다");
    return {
      available: true,
      provider: "ollama",
      model: selected,
      baseUrl: base,
      models,
      reason: null,
    };
  } catch (error) {
    if (env().ANTHROPIC_API_KEY) {
      return {
        available: true,
        provider: "anthropic",
        model: env().ANTHROPIC_MODEL || "claude-opus-5",
        baseUrl: base,
        models: [],
        reason: `Ollama 연결 실패로 Claude를 사용합니다 — ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return {
      available: false,
      provider: "none",
      model: null,
      baseUrl: base,
      models: [],
      reason: `Ollama 연결 실패 — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function ollamaChat(
  system: string,
  messages: ChatMessage[],
  options?: {
    model?: string;
    stream?: boolean;
    format?: object;
    timeoutMs?: number;
    numPredict?: number;
    temperature?: number;
  },
): Promise<Response> {
  const status = await llmStatus();
  if (status.provider !== "ollama" || !status.available || !status.model) {
    throw new Error(status.reason ?? "Ollama를 사용할 수 없습니다");
  }
  const res = await fetch(`${status.baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: options?.model ?? status.model,
      messages: [{ role: "system", content: system }, ...messages],
      stream: options?.stream ?? false,
      think: false,
      format: options?.format,
      // num_ctx 20,480 = 이 PC 의 공유 계약(stockbot·코인·관제와 동일). 값이 다르면 Ollama 가 모델 서버를
      // 재적재해 24시간 도는 코인 봇의 모델을 밀어낸다(실측 2026-09-05). 32K 는 12GB VRAM 에서 CPU 오프로드.
      options: { temperature: options?.temperature ?? 0.15, num_predict: options?.numPredict ?? 700, num_ctx: 20_480 },
    }),
    signal: AbortSignal.timeout(options?.timeoutMs ?? 180_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 500);
    throw new Error(`Ollama 호출 실패 (${res.status}) — ${detail}`);
  }
  return res;
}

export interface LlmChatResult {
  text: string;
  provider: "ollama" | "anthropic";
  /** 실제로 답한 모델 — 기록·표시가 llmStatus 의 이름과 어긋나지 않게 그대로 돌려준다 */
  model: string;
  /**
   * 로컬이 실패해 클라우드로 넘어갔으면 그 사유. 정상이면 없다.
   * 🔴 넘어간 사실을 남긴다 — 조용히 폴백하면 로컬이 죽은 줄 모르고 비용만 나간다.
   */
  fallbackReason?: string | null;
}

/**
 * provider 무관 1회 채팅.
 *
 * 🔴 `ollamaChat` 은 provider!=="ollama" 이면 던진다. 그래서 Claude 키만 있는 사용자는
 *    소싱 키워드 분류(lib/sourcingCollector.ts)와 해외 검색어 번역(lib/exa.ts)이 통째로
 *    죽어 있었다 — 상담·비전만 폴백을 갖고 있던 비대칭을 여기서 없앤다.
 *
 * @param schema 구조화 출력 JSON 스키마. Ollama 는 `format`, Anthropic 은
 *               `output_config.format`(json_schema)으로 같은 스키마를 쓴다(lib/vision.ts 패턴).
 */
export async function llmChat(
  system: string,
  messages: ChatMessage[],
  options?: {
    model?: string;
    schema?: Record<string, unknown>;
    timeoutMs?: number;
    /** Ollama 쪽 출력 상한 */
    numPredict?: number;
    /** Anthropic 쪽 출력 상한 — 비용 가드라 보수적으로 둔다 */
    maxTokens?: number;
    /** 판정류는 0 — 같은 입력이 실행마다 뒤집히지 않게 */
    temperature?: number;
  },
): Promise<LlmChatResult> {
  const status = await llmStatus();
  if (!status.available || !status.model) {
    throw new LlmPendingError(status.reason ?? "사용할 수 있는 LLM이 없습니다. 빈 문장으로 채우지 않습니다.");
  }

  /**
   * 🔴 **살아있음 판정과 실제 능력이 다르다.** llmStatus 는 `/api/tags` 로 판정하는데
   *    실제 작업은 `/api/chat` 이다. 실측(2026-09-03): tags 는 모델 13개를 정상 응답하는데
   *    chat 은 **어떤 모델로도 45초 타임아웃**이었다(qwen2.5:7b·14b·gemma4:12b·qwen3.5:9b 전부).
   *    그 상태에서 상세페이지 카피 생성이 3건 연속 죽었고, 폴백은 **경로에 닿지도 못했다** —
   *    provider 가 ollama 로 확정되면 아래 Anthropic 블록으로 내려오지 않기 때문이다.
   *    로컬이 응답을 못 하면 클라우드로 넘어가야 한다. 갈 곳이 없으면 원래 오류를 그대로 던진다.
   */
  let localFailure: string | null = null;
  if (status.provider === "ollama") {
    try {
      const res = await ollamaChat(system, messages, {
        model: options?.model,
        format: options?.schema,
        timeoutMs: options?.timeoutMs,
        numPredict: options?.numPredict,
        temperature: options?.temperature,
      });
      const json = (await res.json()) as { message?: { content?: string } };
      return { text: json.message?.content ?? "", provider: "ollama", model: status.model };
    } catch (error) {
      localFailure = error instanceof Error ? error.message : String(error);
      if (!env().ANTHROPIC_API_KEY) throw error;
    }
  }

  const apiKey = env().ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY 가 없습니다");
  const model = options?.model ?? CLOUD_UTILITY_MODEL;
  const client = new Anthropic({ apiKey });
  const res = await client.messages.create(
    {
      model,
      max_tokens: options?.maxTokens ?? 1_500,
      system,
      ...(options?.schema
        ? { output_config: { format: { type: "json_schema" as const, schema: options.schema } } }
        : {}),
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    },
    { timeout: options?.timeoutMs ?? 120_000 },
  );
  const block = res.content.find((b) => b.type === "text");
  if (!block || block.type !== "text") throw new Error("Claude가 텍스트를 반환하지 않았습니다");
  return { text: block.text, provider: "anthropic", model, fallbackReason: localFailure };
}

/** Ollama NDJSON 스트림에서 실제 답변 텍스트만 꺼내 브라우저로 전달한다. */
export function ollamaTextStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line) as { message?: { content?: string }; error?: string };
            if (event.error) throw new Error(event.error);
            if (event.message?.content) controller.enqueue(encoder.encode(event.message.content));
          }
        }
        if (buffer.trim()) {
          const event = JSON.parse(buffer) as { message?: { content?: string }; error?: string };
          if (event.error) throw new Error(event.error);
          if (event.message?.content) controller.enqueue(encoder.encode(event.message.content));
        }
      } catch (error) {
        controller.enqueue(
          encoder.encode(`\n\n[로컬 LLM 오류] ${error instanceof Error ? error.message : String(error)}`),
        );
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
  });
}

export interface KeywordClassification {
  keyword: string;
  isProduct: boolean;
  /**
   * 소싱 검색어로서의 적합성 — isProduct 와 다른 축이다(대표님 2026-08-26 실사고:
   * 아반떼·복숭아·밴드·워터파크가 "상품"이라 통과해 추천 후보에 올랐다).
   * false = 차량·기기 모델명(그 자체를 팔 수 없음), 신선 원물, 장소·시설,
   *         뜻이 여러 개로 갈리는 포괄어 등 "이 검색어로 팔 구체 상품을 특정할 수 없는" 것.
   */
  sourcingFit: boolean;
  category: string;
  subcategory: string;
  confidence: number;
}

/**
 * 프롬프트가 부적합 예시로 못박은 키워드 — LLM 이 예시조차 무시하고 true 를 주는
 * 비결정성이 실측됐다(2026-08-26: '밴드'가 1차 판정 false → 재판정 true 로 뒤집힘).
 * 예시로 명명한 것만큼은 코드가 결정적으로 강제한다. 프롬프트와 이 목록이 SSOT 쌍이다.
 */
export const UNFIT_EXAMPLES = new Set([
  "아반떼", "그랜저", "복숭아", "수박", "워터파크", "헬스장",
  "밴드", "클립", "시계", "크림", "가방", "신발", "의자",
]);

/** Anthropic 구조화 출력도 같은 스키마를 쓰므로 additionalProperties 를 닫아둔다. */
const CLASSIFICATION_FORMAT = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          isProduct: { type: "boolean" },
          sourcingFit: { type: "boolean" },
          category: { type: "string" },
          subcategory: { type: "string" },
          confidence: { type: "number" },
        },
        additionalProperties: false,
        required: ["keyword", "isProduct", "sourcingFit", "category", "subcategory", "confidence"],
      },
    },
  },
  additionalProperties: false,
  required: ["items"],
};

export interface KeywordClassificationResult {
  items: KeywordClassification[];
  provider: string;
  /** 판정에 실제로 쓴 모델 — 호출부가 출처를 그대로 기록한다 */
  model: string;
}

/** 수집 키워드의 상품 여부·대분류를 보조 판정한다(로컬 우선·Claude 폴백). 수치 생성에는 쓰지 않는다. */
export async function classifyKeywords(keywords: string[]): Promise<KeywordClassificationResult> {
  if (keywords.length === 0) return { items: [], provider: "none", model: "" };
  const allowed = new Set(keywords);
  const res = await llmChat(
    "쿠팡 상품 소싱 키워드 분류기입니다. 검색량이나 가격을 만들지 말고, 입력 키워드만 분류합니다. " +
      "isProduct: 서비스·장소·인물·뉴스·금융·도박 검색어는 상품이 아닙니다. " +
      "sourcingFit: 온라인 위탁판매 셀러가 이 검색어로 팔 구체 상품군을 특정할 수 있으면 true. " +
      "다음은 전부 false — 자동차·전자기기 모델명(아반떼, 그랜저: 검색자는 차를 찾지 용품이 아님), " +
      "신선식품 원물(복숭아, 수박), 장소·시설(워터파크, 헬스장), 여러 뜻으로 갈리는 포괄어(밴드, 클립), " +
      "한 단어짜리 대분류급 초포괄어(시계, 크림, 가방, 신발, 의자: 어떤 상품을 원하는지 특정 불가), " +
      "브랜드명 단독, 미디어·콘텐츠 제목, " +
      // 🔴 실측 2026-09-02: "티셔츠주문제작"이 상품(의류)으로 판정돼 A등급 93점 상위에
      //    올라왔다. 상품 명사가 들어 있어도 뒤에 붙은 말이 용역이면 상품이 아니다.
      //    (규칙 게이트는 lib/grade.ts SERVICE_SUFFIX 가 별도로 잡는다 — 여기는 그 보완이다.)
      "주문제작·인쇄·시공·수리 같은 용역(키링제작, 티셔츠주문제작, 사원증제작), " +
      "생물 분양(거북이분양), 의료·미용 시술과 그 비용(임플란트가격, 스케일링비용), " +
      "학원·자격증(미용사자격증), 정보 탐색형 어미(올리브유추천, ○○후기, ○○방법). " +
      "반대로 캠핑의자·차량용청소기·손목시계스트랩·수분크림처럼 " +
      "수식어가 붙어 상품군이 좁혀진 것은 true. " +
      "category와 subcategory는 짧은 한국어 명사로 답합니다.",
    [{ role: "user", content: `다음 키워드를 입력 순서대로 분류하십시오:\n${keywords.join("\n")}` }],
    // numPredict: 10개 묶음 출력은 약 500토큰(20개 묶음 960~1,020 실측 2026-09-27) — 잘리지 않게 넉넉히. 묶음 크기는 lib/sourcingCollector.ts CLASSIFY_BATCH
    { schema: CLASSIFICATION_FORMAT, timeoutMs: 240_000, numPredict: 1600, maxTokens: 2_000, temperature: 0 },
  );
  const parsed = JSON.parse(res.text || "{}") as { items?: KeywordClassification[] };
  const items = (parsed.items ?? [])
    .filter((x) => allowed.has(x.keyword) && typeof x.isProduct === "boolean")
    .map((x) => ({
      ...x,
      // 구모델 응답에 sourcingFit 이 없으면 "판정 안 함"으로 관대하게 true — 거짓 제외 방지.
      // 단 프롬프트의 부정 예시는 LLM 답과 무관하게 항상 false(비결정성 가드).
      sourcingFit: UNFIT_EXAMPLES.has(x.keyword)
        ? false
        : typeof x.sourcingFit === "boolean"
          ? x.sourcingFit
          : true,
      category: String(x.category ?? "").trim(),
      subcategory: String(x.subcategory ?? "").trim(),
      confidence: Math.max(0, Math.min(1, Number(x.confidence) || 0)),
    }));
  return { items, provider: res.provider, model: res.model };
}
