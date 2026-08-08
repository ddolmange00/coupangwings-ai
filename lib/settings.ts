import fs from "node:fs";
import path from "node:path";

/**
 * 사용자 설정 저장소 — `data/settings.json`.
 *
 * 🔴 sourcing.db 는 읽기전용 계약이라 여기에 쓰지 않는다(CLAUDE.md §3.1).
 *    목표 매출처럼 사람이 정하는 값은 별도 JSON 파일에 둔다 — 수집 파이프라인과
 *    소유권이 겹치지 않아 서로를 깨뜨리지 않는다.
 */
const FILE = () => path.join(process.cwd(), "..", "data", "settings.json");

export interface Settings {
  /** 이번달 목표 매출(원). 대표님이 직접 정한다 — 기본값을 사실로 취급하지 않는다. */
  monthlyTarget: number;
  updatedAt: string | null;
}

/** 목표를 아직 정하지 않았을 때의 출발점. 화면은 "설정 전"임을 함께 표시한다. */
export const DEFAULT_TARGET = 10_000_000;

export function readSettings(): Settings {
  try {
    const raw = fs.readFileSync(FILE(), "utf-8");
    const j = JSON.parse(raw) as Partial<Settings>;
    const t = Number(j.monthlyTarget);
    return {
      monthlyTarget: Number.isFinite(t) && t > 0 ? Math.round(t) : DEFAULT_TARGET,
      updatedAt: typeof j.updatedAt === "string" ? j.updatedAt : null,
    };
  } catch {
    // 파일이 없거나 깨졌다 — 기본값으로 가되 updatedAt=null 로 "미설정"임을 알린다
    return { monthlyTarget: DEFAULT_TARGET, updatedAt: null };
  }
}

export function writeSettings(monthlyTarget: number): Settings {
  const next: Settings = {
    monthlyTarget: Math.round(monthlyTarget),
    updatedAt: new Date().toISOString(),
  };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}
