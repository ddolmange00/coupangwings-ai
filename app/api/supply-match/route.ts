import { NextRequest } from "next/server";
import {
  interpretSupplyMatches,
  type SupplyMatchInput,
  type SupplyMatchInterpretation,
} from "@/lib/supplyMatchInterpretation";

export const dynamic = "force-dynamic";

const TTL_MS = 12 * 60 * 60_000;
const cache = new Map<string, { expiresAt: number; value: SupplyMatchInterpretation }>();
const inFlight = new Map<string, Promise<SupplyMatchInterpretation>>();

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export async function POST(req: NextRequest) {
  let body: { targetTitle?: unknown; candidates?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, reason: "JSON 요청 본문이 필요합니다" }, { status: 400 });
  }
  const targetTitle = text(body.targetTitle, 300);
  const candidates: SupplyMatchInput[] = (Array.isArray(body.candidates) ? body.candidates : [])
    .map((value) => {
      const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
      return { id: text(row.id, 140), source: text(row.source, 30), title: text(row.title, 260) };
    })
    .filter((item) => item.id && item.title)
    .slice(0, 24);
  if (!targetTitle || !candidates.length) {
    return Response.json({ ok: false, reason: "판매 상품명과 공급 후보가 필요합니다" }, { status: 400 });
  }

  const key = JSON.stringify([targetTitle.toLocaleLowerCase("ko"), candidates.map((row) => [row.id, row.title])]);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return Response.json({ ok: true, ...hit.value, cached: true });

  const promise = inFlight.get(key) ?? interpretSupplyMatches(targetTitle, candidates);
  if (!inFlight.has(key)) {
    inFlight.set(key, promise);
    void promise.then(
      () => inFlight.delete(key),
      () => inFlight.delete(key),
    );
  }
  try {
    const value = await promise;
    cache.set(key, { expiresAt: Date.now() + TTL_MS, value });
    return Response.json({ ok: true, ...value, cached: false });
  } catch (error) {
    return Response.json({
      ok: false,
      reason: `LLM 동일도 판정 생략 — ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
