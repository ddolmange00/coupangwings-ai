export interface ProductTitleInput {
  id: string;
  platform: string;
  title: string;
}

export interface ProductTypeGroup {
  label: string;
  itemIds: string[];
  modifiers: string[];
}

export interface ProductInterpretation {
  summary: string;
  groups: ProductTypeGroup[];
  provider: string;
  model: string;
}

const PRODUCT_INTERPRETATION_FORMAT = {
  type: "object",
  properties: {
    summary: { type: "string" },
    groups: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          itemIds: { type: "array", items: { type: "string" } },
          modifiers: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
        required: ["label", "itemIds", "modifiers"],
      },
    },
  },
  additionalProperties: false,
  required: ["summary", "groups"],
} as const;

function cleanText(value: unknown, max = 80): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** LLM이 입력에 없던 상품이나 과도한 그룹을 만들지 못하도록 출력 경계를 다시 검증한다. */
export function normalizeProductInterpretation(
  raw: unknown,
  allowedIds: ReadonlySet<string>,
): Pick<ProductInterpretation, "summary" | "groups"> {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rows = Array.isArray(obj.groups) ? obj.groups : [];
  const seen = new Set<string>();
  const groups: ProductTypeGroup[] = [];

  for (const row of rows.slice(0, 8)) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const label = cleanText(item.label, 30);
    if (!label) continue;
    const itemIds = (Array.isArray(item.itemIds) ? item.itemIds : [])
      .map((id) => cleanText(id, 120))
      .filter((id) => allowedIds.has(id) && !seen.has(id));
    if (!itemIds.length) continue;
    itemIds.forEach((id) => seen.add(id));
    const modifiers = [...new Set(
      (Array.isArray(item.modifiers) ? item.modifiers : [])
        .map((modifier) => cleanText(modifier, 24))
        .filter(Boolean),
    )].slice(0, 6);
    groups.push({ label, itemIds, modifiers });
  }

  return {
    summary: cleanText(obj.summary, 160),
    groups,
  };
}

/**
 * 상품 검색 결과의 제목만 읽어 유형을 묶는다. 가격은 구조화된 수집 필드의 소유이므로
 * 프롬프트에도 넣지 않고 출력 스키마에도 두지 않는다.
 */
export async function interpretProductTitles(
  query: string,
  input: ProductTitleInput[],
): Promise<ProductInterpretation> {
  const items = input
    .filter((item) => item.id && item.title)
    .slice(0, 30)
    .map((item) => ({
      id: item.id.slice(0, 120),
      platform: item.platform.slice(0, 30),
      title: item.title.replace(/\s+/g, " ").trim().slice(0, 220),
    }));
  if (!items.length) throw new Error("해석할 상품명이 없습니다");

  // 정규화·스키마 검증은 LLM 런타임과 독립적으로 테스트할 수 있어야 한다.
  // 실제 해석 요청에서만 모델 모듈을 올려 클라이언트/단위 테스트 경계를 보존한다.
  const { llmChat } = await import("./llm.ts");
  let result;
  try {
    result = await llmChat(
    "쇼핑 검색 결과 해석기입니다. 입력에 있는 상품명만 읽고 같은 기본 상품 유형끼리 묶습니다. " +
      "세트 수량, 규격, 재질, 용도, 호환 모델은 modifiers에 짧게 적습니다. " +
      "가격·마진·인기도·품질을 추측하지 말고, 입력에 없는 상품 ID를 만들지 마십시오. " +
      "액세서리나 리필처럼 본품과 다른 유형은 별도 그룹으로 분리하십시오.",
    [{ role: "user", content: `검색어: ${query}\n상품 목록 JSON:\n${JSON.stringify(items)}` }],
    {
      schema: PRODUCT_INTERPRETATION_FORMAT,
      timeoutMs: 120_000,
      numPredict: 900,
      maxTokens: 1_200,
      temperature: 0,
    },
    );
  } catch (error) {
    const { enqueueAgentTaskSafe } = await import("./agentTasks.ts");
    enqueueAgentTaskSafe({
      kind: "classify",
      title: query,
      payload: { reason: error instanceof Error ? error.message : String(error) },
    });
    throw error;
  }
  const parsed = JSON.parse(result.text || "{}") as unknown;
  const normalized = normalizeProductInterpretation(parsed, new Set(items.map((item) => item.id)));
  return { ...normalized, provider: result.provider, model: result.model };
}
