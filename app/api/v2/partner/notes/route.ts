import type { NextRequest } from "next/server";
import type { NotesRes } from "@/ui/src/lib/api/contract/partner";
import { addNote, deleteNote, readNotes, updateNote } from "@/lib/growth";
import { fail, message } from "../../_lib/http";
import { parseNote } from "../../_lib/partner";

export const dynamic = "force-dynamic";

const ok = (notes: Extract<NotesRes, { ok: true }>["notes"]): NotesRes => ({ ok: true, asOf: new Date().toISOString(), notes });

/** #56 메모 */
export async function GET() {
  try {
    return Response.json(ok(readNotes()));
  } catch (error) {
    return fail(`메모를 읽지 못했습니다 — ${message(error)}`, 500);
  }
}

export async function POST(req: NextRequest) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const parsed = parseNote(raw);
  if (!parsed.ok) return fail(parsed.reason, 400);
  const r = parsed.req;
  try {
    if (r.action === "delete") {
      if (!readNotes().some((n) => n.id === r.id)) return fail("이미 지워졌거나 없는 메모입니다", 404);
      return Response.json(ok(deleteNote(r.id)));
    }
    if (r.action === "update") {
      if (!readNotes().some((n) => n.id === r.id)) return fail("이미 지워졌거나 없는 메모입니다", 404);
      return Response.json(ok(updateNote(r.id, r.text, r.tag)));
    }
    return Response.json(ok(addNote(r.text, r.tag ?? "")));
  } catch (error) {
    return fail(`메모를 저장하지 못했습니다 — ${message(error)}`, 500);
  }
}
