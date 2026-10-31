export interface SupplyMatchInput {
  id: string;
  source: string;
  title: string;
}

export type SupplyMatchVerdict = "exact" | "similar" | "different";

export interface SupplyMatchRow {
  id: string;
  verdict: SupplyMatchVerdict;
  confidence: number;
  reason: string;
  missingSpecs: string[];
}

export interface SupplyMatchInterpretation {
  rows: SupplyMatchRow[];
  provider: string;
  model: string;
}

const FORMAT = {
  type: "object",
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          verdict: { type: "string", enum: ["exact", "similar", "different"] },
          confidence: { type: "number" },
          reason: { type: "string" },
          missingSpecs: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
        required: ["id", "verdict", "confidence", "reason", "missingSpecs"],
      },
    },
  },
  additionalProperties: false,
  required: ["rows"],
} as const;

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function normalizeSupplyMatches(
  raw: unknown,
  allowedIds: ReadonlySet<string>,
): SupplyMatchRow[] {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const input = Array.isArray(obj.rows) ? obj.rows : [];
  const seen = new Set<string>();
  const rows: SupplyMatchRow[] = [];
  for (const value of input) {
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    const id = clean(row.id, 140);
    const verdict = row.verdict;
    if (
      !allowedIds.has(id) ||
      seen.has(id) ||
      (verdict !== "exact" && verdict !== "similar" && verdict !== "different")
    ) continue;
    seen.add(id);
    const confidenceRawValue = Number(row.confidence);
    // 일부 로컬 모델은 확률 관례로 0~1을 반환한다. 화면 계약은 0~100이므로 명시 변환한다.
    const confidenceRaw = confidenceRawValue > 0 && confidenceRawValue <= 1
      ? confidenceRawValue * 100
      : confidenceRawValue;
    const confidence = Number.isFinite(confidenceRaw)
      ? Math.max(0, Math.min(100, Math.round(confidenceRaw)))
      : 0;
    const missingSpecs = [...new Set(
      (Array.isArray(row.missingSpecs) ? row.missingSpecs : [])
        .map((item) => clean(item, 30))
        .filter(Boolean),
    )].slice(0, 6);
    rows.push({
      id,
      verdict,
      confidence,
      reason: clean(row.reason, 180) || "판정 근거 미표기",
      missingSpecs,
    });
  }
  return rows;
}

/**
 * 판매 상품명과 공급 후보명을 LLM이 비교한다. LLM은 가격을 받지 않으며, 동일도 판정만 한다.
 * 구조화 가격·마진은 이후 계산 계층이 원본 필드로 산출한다.
 */
export async function interpretSupplyMatches(
  targetTitle: string,
  candidates: SupplyMatchInput[],
): Promise<SupplyMatchInterpretation> {
  const input = candidates
    .filter((item) => item.id && item.title)
    .slice(0, 24)
    .map((item) => ({
      id: item.id.slice(0, 140),
      source: item.source.slice(0, 30),
      title: item.title.replace(/\s+/g, " ").trim().slice(0, 260),
    }));
  if (!targetTitle.trim() || !input.length) throw new Error("비교할 판매 상품과 공급 후보가 필요합니다");

  const { llmChat } = await import("./llm.ts");
  let result;
  try {
    result = await llmChat(
    "온라인 판매 상품과 도매 공급 후보의 동일도를 판정합니다. " +
      "exact는 제목에 드러난 브랜드·모델·규격·수량·용도가 모순 없이 같은 경우에만 사용합니다. " +
      "핵심 제품은 같아 보이나 규격이나 구성 확인이 더 필요하면 similar, 다른 제품·액세서리·리필이면 different입니다. " +
      "제목에 없는 사양을 추측하지 말고 missingSpecs에 확인이 필요한 항목을 적으십시오. " +
      "confidence는 반드시 0부터 100 사이의 정수로 적고, 가격과 마진은 판정하지 마십시오.",
    [{
      role: "user",
      content: `판매 상품: ${targetTitle.slice(0, 300)}\n공급 후보 JSON:\n${JSON.stringify(input)}`,
    }],
    {
      schema: FORMAT,
      timeoutMs: 120_000,
      numPredict: 1_200,
      maxTokens: 1_600,
      temperature: 0,
    },
    );
  } catch (error) {
    const { enqueueAgentTaskSafe } = await import("./agentTasks.ts");
    enqueueAgentTaskSafe({
      kind: "adjudicate",
      title: targetTitle.slice(0, 80),
      payload: { reason: error instanceof Error ? error.message : String(error) },
    });
    throw error;
  }
  const parsed = JSON.parse(result.text || "{}") as unknown;
  return {
    rows: normalizeSupplyMatches(parsed, new Set(input.map((item) => item.id))),
    provider: result.provider,
    model: result.model,
  };
}
