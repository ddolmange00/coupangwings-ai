/**
 * S13 파트너 — Node 어댑터(`app/api/v2/partner/**` · `app/api/v2/llm/status`).
 *   #53 POST /api/v2/partner/chat       상담(스트리밍 text/plain — 헤더 X-Kaibra-Provider·X-Kaibra-Model). 저장 없음
 *   #54 GET  /api/v2/llm/status         엔진 표기(로컬/Claude 폴백) — 주소·설치 모델 목록은 싣지 않는다(연결 = S14 주인 전용)
 *   #55 GET·PUT /api/v2/partner/roadmap 성장 로드맵 체크(현재 단계 = 다 못 끝낸 첫 단계)
 *   #56 GET·POST /api/v2/partner/notes  메모
 *   #57 GET  /api/v2/partner/playbook   참고사항(플레이북)
 *
 * 🔴 상담은 <데이터>에 있는 사실만 쓴다(옛 partner/route.ts 시스템 프롬프트 그대로). 실패는 JSON Fail(사유 원문).
 */
import type { Res } from "./common";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatReq {
  messages: ChatMessage[];
}

export type LlmStatusRes = Res<{
  available: boolean;
  /** ollama = 로컬 · anthropic = Claude(폴백) · none = 없음 */
  provider: "ollama" | "anthropic" | "none";
  model: string | null;
  /** 연결 안 됨·폴백 사유 */
  reason: string | null;
}>;

export interface RoadmapItem {
  id: string;
  label: string;
  why: string;
  /** 앱 안 관련 화면(옛 주소 — 화면이 새 주소로 바꾼다) */
  href: string | null;
  optional: boolean;
  checked: boolean;
}

export interface RoadmapStage {
  id: string;
  title: string;
  range: string;
  items: RoadmapItem[];
  done: number;
  /** 필수 항목 수 */
  total: number;
}

export type RoadmapRes = Res<{
  stages: RoadmapStage[];
  currentId: string;
  /** 현재 단계의 다음 할 일 */
  nextId: string | null;
  updatedAt: string | null;
}>;

export interface RoadmapReq {
  id: string;
  value: boolean;
}

export interface Note {
  id: string;
  text: string;
  tag: string;
  createdAt: string;
  updatedAt: string;
}

export type NotesRes = Res<{ notes: Note[] }>;

export type NoteReq =
  | { action: "add"; text: string; tag?: string }
  | { action: "update"; id: string; text: string; tag?: string }
  | { action: "delete"; id: string };

export interface PlaybookCard {
  id: string;
  title: string;
  summary: string;
  tag: string;
  evidence: string;
  body: string[];
}

export type PlaybookRes = Res<{ cards: PlaybookCard[]; source: string; reason: string | null }>;
