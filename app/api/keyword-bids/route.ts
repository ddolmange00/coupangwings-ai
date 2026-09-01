import { NextRequest } from "next/server";
import { averagePositionBid, normalizeHintKeywords } from "@/lib/naver";

export const dynamic = "force-dynamic";

const TTL_MS = 6 * 60 * 60_000;
const cache = new Map<string, { expiresAt: number; bid1: number | null; bid3: number | null }>();

export async function POST(req: NextRequest) {
  let body: { keywords?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, reason: "JSON 요청 본문이 필요합니다" }, { status: 400 });
  }
  const originals = [...new Set(
    (Array.isArray(body.keywords) ? body.keywords : [])
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim().slice(0, 100))
      .filter(Boolean),
  )].slice(0, 100);
  if (!originals.length) {
    return Response.json({ ok: false, reason: "키워드가 필요합니다" }, { status: 400 });
  }

  const normalizedByOriginal = new Map(
    originals.map((keyword) => [keyword, normalizeHintKeywords([keyword])[0] ?? keyword]),
  );
  const keys = [...new Set(normalizedByOriginal.values())];
  const resolved = new Map<string, { bid1: number | null; bid3: number | null }>();
  const missing: string[] = [];
  const now = Date.now();
  for (const keyword of keys) {
    const hit = cache.get(keyword);
    if (hit && hit.expiresAt > now) resolved.set(keyword, { bid1: hit.bid1, bid3: hit.bid3 });
    else missing.push(keyword);
  }

  const reasons: string[] = [];
  for (let index = 0; index < missing.length; index += 20) {
    const chunk = missing.slice(index, index + 20);
    const result = await averagePositionBid(chunk, [1, 3]);
    if (!result.ok) {
      reasons.push(result.reason);
      continue;
    }
    for (const keyword of chunk) {
      const estimates = result.data.filter((row) => row.keyword === keyword);
      const value = {
        bid1: estimates.find((row) => row.position === 1)?.bid ?? null,
        bid3: estimates.find((row) => row.position === 3)?.bid ?? null,
      };
      resolved.set(keyword, value);
      cache.set(keyword, { expiresAt: now + TTL_MS, ...value });
    }
  }

  const rows = originals.map((keyword) => ({
    keyword,
    ...(resolved.get(normalizedByOriginal.get(keyword) ?? keyword) ?? { bid1: null, bid3: null }),
  }));
  return Response.json({
    ok: rows.some((row) => row.bid1 != null || row.bid3 != null),
    rows,
    reason: reasons.length ? [...new Set(reasons)].join(" | ") : null,
  });
}
