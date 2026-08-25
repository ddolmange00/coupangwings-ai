import { generateCsDraft, normalizeCsDraftInput } from "@/lib/csDraft.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  let input;
  try {
    input = normalizeCsDraftInput(body);
  } catch (error) {
    return Response.json(
      { ok: false, reason: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }

  try {
    return Response.json({ ok: true, ...(await generateCsDraft(input)) });
  } catch (error) {
    return Response.json(
      { ok: false, reason: error instanceof Error ? error.message : String(error) },
      { status: 503 },
    );
  }
}
