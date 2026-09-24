import type { NextRequest } from "next/server";
import { POST as legacyChat } from "@/app/api/partner/route";
import { fail, message } from "../../_lib/http";
import { cleanMessages } from "../../_lib/partner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * #53 상담 — 옛 partner 라우트(같은 시스템 프롬프트·<데이터> 맥락·로컬 → Claude 폴백)를 그대로 부른다.
 * 성공은 text/plain 스트림 그대로, 실패는 JSON Fail(사유 원문) — 화면이 한 모양으로 사유를 그린다.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("JSON 본문이 필요합니다", 400);
  }
  const messages = cleanMessages((body as { messages?: unknown } | null)?.messages);
  if (!messages.length) return fail("보낼 질문이 없습니다", 400);
  if (messages.at(-1)?.role !== "user") return fail("마지막 글이 질문이 아닙니다", 400);
  try {
    const res = await legacyChat(new Request(req.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }) }));
    if (!res.ok) return fail((await res.text()).slice(0, 500) || `상담에 실패했습니다 — HTTP ${res.status}`, res.status);
    return res;
  } catch (error) {
    return fail(`상담을 시작하지 못했습니다 — ${message(error)}`, 500);
  }
}
