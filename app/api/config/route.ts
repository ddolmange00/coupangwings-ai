import { EDITABLE_ENV_KEYS, writeEnvValues, type EditableEnvKey } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: { values?: Record<string, unknown> };
  try {
    body = (await req.json()) as { values?: Record<string, unknown> };
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  const allowed = new Set<string>(EDITABLE_ENV_KEYS);
  const values: Partial<Record<EditableEnvKey, string>> = {};
  for (const [key, value] of Object.entries(body.values ?? {})) {
    if (!allowed.has(key) || typeof value !== "string") continue;
    values[key as EditableEnvKey] = value;
  }
  if (Object.keys(values).length === 0) {
    return Response.json({ ok: false, reason: "저장할 설정이 없습니다" }, { status: 400 });
  }
  try {
    writeEnvValues(values);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json(
      { ok: false, reason: `설정 저장 실패 — ${error instanceof Error ? error.message : String(error)}` },
      { status: 500 },
    );
  }
}
