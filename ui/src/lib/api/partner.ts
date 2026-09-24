import { getJson, sendJson, type CallFail, type Fetcher } from "./client";
import type { ChatMessage, LlmStatusRes, NoteReq, NotesRes, PlaybookRes, RoadmapReq, RoadmapRes } from "./contract/partner";

/** S13 호출 — #53~#57 */

export function fetchLlmStatus(fetcher?: Fetcher): Promise<LlmStatusRes | CallFail> {
  return getJson<LlmStatusRes>("/api/v2/llm/status", { fetcher });
}
export function fetchRoadmap(fetcher?: Fetcher): Promise<RoadmapRes | CallFail> {
  return getJson<RoadmapRes>("/api/v2/partner/roadmap", { fetcher });
}
export function checkRoadmap(req: RoadmapReq): Promise<RoadmapRes | CallFail> {
  return sendJson<RoadmapRes>("PUT", "/api/v2/partner/roadmap", req);
}
export function fetchNotes(fetcher?: Fetcher): Promise<NotesRes | CallFail> {
  return getJson<NotesRes>("/api/v2/partner/notes", { fetcher });
}
export function writeNote(req: NoteReq): Promise<NotesRes | CallFail> {
  return sendJson<NotesRes>("POST", "/api/v2/partner/notes", req);
}
export function fetchPlaybook(fetcher?: Fetcher): Promise<PlaybookRes | CallFail> {
  return getJson<PlaybookRes>("/api/v2/partner/playbook", { fetcher });
}

export type ChatDone = { ok: true; provider: string | null; model: string | null; text: string } | { ok: false; reason: string; partial: string };

/**
 * #53 상담 스트림 — 글이 오는 대로 ondelta 로 넘긴다. 실패는 서버 사유 원문(JSON Fail) 또는 연결 사유.
 * 🔴 끊기면 받은 데까지(partial)를 버리지 않는다 — 화면이 "여기까지 받음 + 사유"로 그린다.
 */
export async function streamChat(messages: ChatMessage[], ondelta: (text: string) => void, signal?: AbortSignal): Promise<ChatDone> {
  let res: Response;
  try {
    res = await fetch("/api/v2/partner/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/plain, application/json" },
      body: JSON.stringify({ messages }),
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch (e) {
    return { ok: false, reason: e instanceof DOMException && e.name === "AbortError" ? "멈췄습니다" : `서버에 연결하지 못했습니다 — ${e instanceof Error ? e.message : String(e)}`, partial: "" };
  }
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const j = (await res.json().catch(() => null)) as { ok?: boolean; reason?: string } | null;
    return { ok: false, reason: j?.reason ?? `상담에 실패했습니다 — HTTP ${res.status}`, partial: "" };
  }
  if (!res.ok || !res.body) return { ok: false, reason: `상담에 실패했습니다 — HTTP ${res.status}`, partial: "" };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      text += chunk;
      ondelta(chunk);
    }
  } catch (e) {
    return { ok: false, reason: e instanceof DOMException && e.name === "AbortError" ? "멈췄습니다" : `응답이 끊겼습니다 — ${e instanceof Error ? e.message : String(e)}`, partial: text };
  }
  return { ok: true, provider: res.headers.get("x-kaibra-provider"), model: res.headers.get("x-kaibra-model"), text };
}
