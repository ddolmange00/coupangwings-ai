import type { NoteReq, RoadmapRes, RoadmapStage } from "@/ui/src/lib/api/contract/partner";
import { currentStage, ROADMAP } from "../../../../lib/roadmap.ts";

/** S13 #53·#55·#56 모양 — 순수 함수(시험 대상) */

type RoadmapBody = Omit<Extract<RoadmapRes, { ok: true }>, "ok" | "asOf" | "updatedAt">;

export function roadmapOf(checked: Record<string, boolean>): RoadmapBody {
  const stages: RoadmapStage[] = ROADMAP.map((s) => {
    const required = s.items.filter((i) => !i.optional);
    return {
      id: s.id,
      title: s.title,
      range: s.range,
      items: s.items.map((i) => ({ id: i.id, label: i.label, why: i.why, href: i.href ?? null, optional: Boolean(i.optional), checked: Boolean(checked[i.id]) })),
      done: required.filter((i) => checked[i.id]).length,
      total: required.length,
    };
  });
  const cur = currentStage(checked);
  return { stages, currentId: cur.stage.id, nextId: cur.next?.id ?? null };
}

export const NOTE_MAX = 2_000;
export const TAG_MAX = 20;

/** #56 본문 — 빈 내용·긴 내용·모르는 동작 거절 */
export function parseNote(body: unknown): { ok: true; req: NoteReq } | { ok: false; reason: string } {
  if (!body || typeof body !== "object") return { ok: false, reason: "JSON 본문이 필요합니다" };
  const b = body as Record<string, unknown>;
  const id = typeof b.id === "string" ? b.id.trim() : "";
  if (b.action === "delete") return id ? { ok: true, req: { action: "delete", id } } : { ok: false, reason: "id 가 필요합니다" };
  if (b.action !== "add" && b.action !== "update") return { ok: false, reason: "action 은 add · update · delete 중 하나" };
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text) return { ok: false, reason: "내용을 입력하십시오" };
  if ([...text].length > NOTE_MAX) return { ok: false, reason: `메모는 ${NOTE_MAX.toLocaleString("ko-KR")}자 이하여야 합니다 — 지금 ${[...text].length}자` };
  const tag = typeof b.tag === "string" ? b.tag.trim() : "";
  if ([...tag].length > TAG_MAX) return { ok: false, reason: `꼬리표는 ${TAG_MAX}자 이하여야 합니다` };
  if (b.action === "update") return id ? { ok: true, req: { action: "update", id, text, tag } } : { ok: false, reason: "id 가 필요합니다" };
  return { ok: true, req: { action: "add", text, tag } };
}

/** #53 대화 — 역할·빈 글 거르고 최근 30개 · 한 글 2만 자(옛 partner/route.ts 와 같은 규칙) */
export function cleanMessages(raw: unknown): { role: "user" | "assistant"; content: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (m): m is { role: "user" | "assistant"; content: string } =>
        typeof m === "object" && m !== null && ((m as { role?: unknown }).role === "user" || (m as { role?: unknown }).role === "assistant") && typeof (m as { content?: unknown }).content === "string" && Boolean((m as { content: string }).content.trim()),
    )
    .slice(-30)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 20_000) }));
}
