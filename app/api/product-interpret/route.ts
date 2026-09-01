import { NextRequest } from "next/server";
import {
  interpretProductTitles,
  type ProductInterpretation,
  type ProductTitleInput,
} from "@/lib/productInterpretation.ts";

export const dynamic = "force-dynamic";

const TTL_MS = 6 * 60 * 60_000;
const cache = new Map<string, { expiresAt: number; value: ProductInterpretation }>();
const inFlight = new Map<string, Promise<ProductInterpretation>>();

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(req: NextRequest) {
  let body: { query?: unknown; items?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, reason: "JSON 요청 본문이 필요합니다" }, { status: 400 });
  }

  const query = text(body.query, 100);
  const rawItems = Array.isArray(body.items) ? body.items : [];
  const items: ProductTitleInput[] = rawItems
    .map((raw) => {
      const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      return {
        id: text(row.id, 120),
        platform: text(row.platform, 30),
        title: text(row.title, 220),
      };
    })
    .filter((item) => item.id && item.title)
    .slice(0, 30);
  if (!query || !items.length) {
    return Response.json({ ok: false, reason: "query와 상품명이 필요합니다" }, { status: 400 });
  }

  const key = JSON.stringify([query.toLocaleLowerCase("ko"), items.map((item) => [item.id, item.title])]);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return Response.json({ ok: true, ...hit.value, cached: true });
  }

  const promise = inFlight.get(key) ?? interpretProductTitles(query, items);
  if (!inFlight.has(key)) {
    inFlight.set(key, promise);
    // finally()가 만드는 새 rejected Promise를 방치하면 모델 타임아웃을 응답에서 처리한 뒤에도
    // unhandledRejection 로그가 남는다. 성공·실패 양쪽에서 정리하되 새 거절은 만들지 않는다.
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
      reason: `상품명 해석 생략 — ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
