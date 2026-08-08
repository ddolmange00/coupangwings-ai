import { NextRequest } from "next/server";
import { readNotes, addNote, updateNote, deleteNote } from "@/lib/growth";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ ok: true, notes: readNotes() });
}

export async function POST(req: NextRequest) {
  let b: { action?: string; id?: string; text?: string; tag?: string };
  try {
    b = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }
  try {
    if (b.action === "delete") {
      if (!b.id) return Response.json({ ok: false, reason: "id 가 필요합니다" }, { status: 400 });
      return Response.json({ ok: true, notes: deleteNote(b.id) });
    }
    const text = (b.text ?? "").trim();
    if (!text) return Response.json({ ok: false, reason: "내용을 입력하십시오" }, { status: 400 });
    if (b.action === "update") {
      if (!b.id) return Response.json({ ok: false, reason: "id 가 필요합니다" }, { status: 400 });
      return Response.json({ ok: true, notes: updateNote(b.id, text, b.tag) });
    }
    return Response.json({ ok: true, notes: addNote(text, (b.tag ?? "").trim()) });
  } catch (e) {
    return Response.json(
      { ok: false, reason: `저장 실패 — ${e instanceof Error ? e.message : String(e)}` },
      { status: 500 },
    );
  }
}
