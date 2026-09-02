import fs from "node:fs";
import path from "node:path";
import { dataDir, readableDataPath } from "./paths.ts";

/**
 * 성장 로드맵 상태 + 메모 + 플레이북 — **AI 상담 컨텍스트의 원본**.
 *
 * 🔴 대표님 요구의 핵심: 이 데이터 구조 자체가 상담 입력이다. DIFY·로컬 LLM 으로
 *    옮겨도 그대로 먹일 수 있어야 하므로, 화면 전용 포맷이 아니라 **의미 단위 JSON**으로 둔다.
 *
 * settings.json·costs.json 과 같은 파일 기록 패턴(sourcing.db 읽기전용 계약과 무관).
 */

const dataFile = (name: string) => path.join(dataDir(), name);

// ── 체크리스트 ────────────────────────────────────────────────────────────
export interface GrowthState {
  checked: Record<string, boolean>;
  updatedAt: string | null;
}

export function readGrowth(): GrowthState {
  try {
    const j = JSON.parse(fs.readFileSync(dataFile("growth.json"), "utf-8"));
    return {
      checked: j?.checked && typeof j.checked === "object" ? j.checked : {},
      updatedAt: typeof j?.updatedAt === "string" ? j.updatedAt : null,
    };
  } catch {
    return { checked: {}, updatedAt: null };
  }
}

export function writeGrowth(id: string, value: boolean): GrowthState {
  const cur = readGrowth();
  const next: GrowthState = {
    checked: { ...cur.checked, [id]: value },
    updatedAt: new Date().toISOString(),
  };
  const f = dataFile("growth.json");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

// ── 메모 ──────────────────────────────────────────────────────────────────
export interface Note {
  id: string;
  text: string;
  tag: string;
  createdAt: string;
  updatedAt: string;
}

export function readNotes(): Note[] {
  try {
    const j = JSON.parse(fs.readFileSync(dataFile("notes.json"), "utf-8"));
    return Array.isArray(j) ? (j as Note[]) : [];
  } catch {
    return [];
  }
}

function saveNotes(list: Note[]): Note[] {
  const f = dataFile("notes.json");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${JSON.stringify(list, null, 2)}\n`, "utf-8");
  return list;
}

export function addNote(text: string, tag = ""): Note[] {
  const now = new Date().toISOString();
  const note: Note = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    tag,
    createdAt: now,
    updatedAt: now,
  };
  return saveNotes([note, ...readNotes()]);
}

export function updateNote(id: string, text: string, tag?: string): Note[] {
  return saveNotes(
    readNotes().map((n) =>
      n.id === id ? { ...n, text, tag: tag ?? n.tag, updatedAt: new Date().toISOString() } : n,
    ),
  );
}

export function deleteNote(id: string): Note[] {
  return saveNotes(readNotes().filter((n) => n.id !== id));
}

// ── 플레이북 ──────────────────────────────────────────────────────────────
export interface PlaybookCard {
  id: string;
  title: string;
  summary: string;
  tag: string;
  evidence: string;
  body: string[];
}

export function readPlaybook(): { cards: PlaybookCard[]; source: string; reason: string | null } {
  try {
    const j = JSON.parse(fs.readFileSync(readableDataPath("playbook.json"), "utf-8"));
    return {
      cards: Array.isArray(j?.cards) ? j.cards : [],
      source: j?.source ?? "",
      reason: null,
    };
  } catch (e) {
    return {
      cards: [],
      source: "",
      reason: `플레이북을 읽지 못했습니다 — ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
