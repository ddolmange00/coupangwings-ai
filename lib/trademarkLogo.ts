import type { DatabaseSync } from "node:sqlite";
import { tilesTopDown, type Ask } from "./imageClaims.ts";
import { isNoLogoName, type LogoInput } from "./trademark.ts";

/**
 * **사진 로고 질문** — 대표이미지 + 상세 사진 앞 4장에 "브랜드 로고·상표·라이선스 캐릭터가 보이나"를 묻는다(lib/trademark.ts 판정의 logo 재료).
 * 비전 호출 길(ask)·사진 자르기(tilesTopDown)는 이미지 문구 검사(lib/imageClaims.ts)와 같은 것을 쓴다 — 모델 고르기도 같다(app/api/v2/_lib/imageScan.ts).
 * 🔴 사진마다 **첫 조각만** 묻는다(긴 상세 사진의 위쪽 1,200px). 호출 수 = 최대 5 — 이 PC 는 코인 봇과 모델을 교대한다(lib/vision.ts 머리말).
 *    나머지 조각의 로고는 사진 글자(OCR)와 사람 확인이 맡는다.
 * 🔴 판독 실패(사진 못 받음·응답 없음·형식 오류)는 ok false + 사유 — '로고 없음'으로 적지 않는다(대표님 2026-10-11 "봇 실패를 없음으로 오판하지 않게").
 * 🔴 모델이 답한 이름은 사전과 대조만 한다(lib/trademark.ts matchLogoName) — 사전에 없는 이름도 '확인 대상'으로 올린다(모델 말을 판정으로 쓰지 않는다).
 */

export const LOGO_MAX_IMAGES = 4;

const LOGO_PROMPT =
  "이 사진에 브랜드 로고·상표·라이선스 캐릭터(디즈니·산리오·포켓몬 같은)가 보이는가? 보이면 이름, 없으면 none. " +
  "상품 자체나 포장에 찍힌 것도 포함. 추측하지 말고 보이는 것만. " +
  '반드시 {"visible": true 또는 false, "names": ["이름", ...]} 모양의 JSON 하나만 출력하세요. 없으면 {"visible": false, "names": []}.';
const LOGO_SCHEMA = {
  type: "object",
  properties: { visible: { type: "boolean" }, names: { type: "array", items: { type: "string" } } },
  required: ["visible", "names"],
} as const;

export interface LogoDeps {
  ask: Ask;
  tiles?: (url: string) => Promise<string[]>;
}

export interface LogoResult {
  checkedAt: string;
  model: string | null;
  images: LogoInput[];
}

function parseAnswer(text: string): { visible: boolean; names: string[] } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { visible?: unknown; names?: unknown };
    if (typeof j.visible !== "boolean" || !Array.isArray(j.names)) return null;
    const names = j.names.filter((n): n is string => typeof n === "string").map((n) => n.trim()).filter((n) => !isNoLogoName(n));
    return { visible: j.visible, names: j.visible ? names.slice(0, 6) : [] };
  } catch {
    return null;
  }
}

async function askOne(url: string, deps: LogoDeps): Promise<{ img: LogoInput; model: string | null }> {
  let first: string | undefined;
  try {
    [first] = await (deps.tiles ?? tilesTopDown)(url);
  } catch (error) {
    return { img: { url, ok: false, names: [], error: `사진을 받지 못했습니다 — ${error instanceof Error ? error.message : String(error)}` }, model: null };
  }
  if (!first) return { img: { url, ok: false, names: [], error: "사진 조각이 없습니다" }, model: null };
  const opts = { format: LOGO_SCHEMA, numPredict: 200, timeoutMs: 120_000 };
  // 한 번 실패하면 한 번 더 — 모델 교대 순간의 일시 실패(lib/imageClaims.ts readTile 과 같은 규칙)
  let r = await deps.ask(LOGO_PROMPT, first, opts);
  if (!r.ok) r = await deps.ask(LOGO_PROMPT, first, opts);
  if (!r.ok) return { img: { url, ok: false, names: [], error: r.reason }, model: null };
  let a = parseAnswer(r.text);
  let model = r.model;
  if (!a) {
    const again = await deps.ask(LOGO_PROMPT, first, opts);
    if (again.ok) {
      a = parseAnswer(again.text);
      model = again.model;
    }
  }
  if (!a) return { img: { url, ok: false, names: [], error: "응답 형식이 맞지 않습니다" }, model };
  return { img: { url, ok: true, names: a.names, error: null }, model };
}

/** 대표이미지 + 상세 사진 앞 LOGO_MAX_IMAGES 장(대표와 같은 주소는 뺀다) */
export async function askLogos(hero: string | null, images: string[], deps: LogoDeps, now = () => new Date()): Promise<LogoResult> {
  const bare = (u: string) => u.replace(/^https?:/i, "");
  const urls = [...(hero ? [hero] : []), ...images.filter((u) => !hero || bare(u) !== bare(hero)).slice(0, LOGO_MAX_IMAGES)];
  const out: LogoInput[] = [];
  let model: string | null = null;
  for (const url of urls) {
    const r = await askOne(url, deps);
    if (r.model) model = r.model;
    out.push(r.img);
  }
  return { checkedAt: now().toISOString(), model, images: out };
}

// ─────────────────────────────────────────────────────────────────────────
// 저장 — draft_trademark (lib/sourcingSchema.ts)
// ─────────────────────────────────────────────────────────────────────────

export function saveLogo(db: DatabaseSync, draftId: string, r: LogoResult): void {
  db.prepare(
    `INSERT INTO draft_trademark (draft_id, logo_checked_at, logo_model, logo_json) VALUES (?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET logo_checked_at=excluded.logo_checked_at, logo_model=excluded.logo_model, logo_json=excluded.logo_json`,
  ).run(draftId, r.checkedAt, r.model, JSON.stringify(r.images));
}

/** 표가 없거나(옛 DB) 행·로고 판독이 없으면 null(= 아직 안 물어봄) */
export function readLogo(db: DatabaseSync, draftId: string): LogoResult | null {
  let row: { logo_checked_at: string | null; logo_model: string | null; logo_json: string | null } | undefined;
  try {
    row = db.prepare("SELECT logo_checked_at, logo_model, logo_json FROM draft_trademark WHERE draft_id = ?").get(draftId) as typeof row;
  } catch {
    return null;
  }
  if (!row?.logo_checked_at || !row.logo_json) return null;
  try {
    return { checkedAt: row.logo_checked_at, model: row.logo_model, images: JSON.parse(row.logo_json) as LogoInput[] };
  } catch {
    return null;
  }
}
