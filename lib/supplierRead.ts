import type { DatabaseSync } from "node:sqlite";
import type { DetailSectionKey, Market, Result } from "./domeggook.ts";
import { readImageText, type ScanDeps } from "./imageClaims.ts";

/**
 * **공급사 상세 원문 읽기** — 빈 칸 자동 채우기가 '공급사 미제공'이라고 말해도 되는지의 근거(대표님 2026-10-11).
 *
 * 🔴 "봇이 오류나서 그냥 못가져온 거를 미제공이라고 오판하지 않게" — 그래서 '미제공'은 아래가 **모두** 참일 때만이다.
 *    ① 공급사 상세설명 글을 받아 태그를 뺀 글로 읽었다(desc_ok)
 *    ② 상세설명 사진을 **전부** 글자로 읽었다(covered = total) — 초안에 고른 사진(최대 12장·파일명 거르기·사람이 뺀 사진)이 아니라 공급사 상세의 모든 사진.
 * 읽는 칸: item(상품 설명) · deli(배송 안내) · event(행사 안내). otherItem 은 공급사의 **다른 상품** 소개라 이 상품의 정보가 아니다 — 읽지 않는다.
 * 같은 주소를 이미 끝까지 읽었으면 다시 읽지 않는다(비전 호출을 아낀다 — 이 PC 는 코인 봇과 모델을 교대한다).
 */

export const READ_SECTIONS: readonly DetailSectionKey[] = ["item", "deli", "event"];
/** 사진 한 장의 조각 상한 — 세로 15,000px 상세(가로 860px)가 조각 13개다. 넘으면 그 사진은 '못 읽음'(끝까지 못 읽은 것을 읽었다고 하지 않는다) */
export const MAX_TILES_PER_IMAGE = 60;

export interface SupplierImageRead {
  url: string;
  section: DetailSectionKey;
  ok: boolean;
  lines: string[];
  error: string | null;
  readAt: string;
}

export interface SupplierRead {
  readAt: string;
  supplyNo: string;
  market: Market;
  descOk: boolean;
  desc: { key: DetailSectionKey; text: string }[];
  images: SupplierImageRead[];
  total: number;
  covered: number;
  model: string | null;
  error: string | null;
}

export type ContentFetch = (no: string, market: Market) => Promise<Result<{ sections: { key: DetailSectionKey; html: string; text: string; images: string[] }[] }>>;

export interface SupplierReadDeps extends ScanDeps {
  content: ContentFetch;
  /** 이미 읽어 둔 것 — 같은 주소를 끝까지 읽었으면 그대로 쓴다 */
  previous?: SupplierRead | null;
  /** 요청이 끊기면 남은 사진은 읽지 않는다(못 읽음으로 남는다) */
  signal?: AbortSignal;
  now?: () => Date;
}

export async function runSupplierRead(supplyNo: string, market: Market, deps: SupplierReadDeps): Promise<SupplierRead> {
  const now = () => (deps.now ? deps.now() : new Date()).toISOString();
  const got = await deps.content(supplyNo, market);
  if (!got.ok) {
    return { readAt: now(), supplyNo, market, descOk: false, desc: [], images: [], total: 0, covered: 0, model: null, error: `공급사 상세설명을 받지 못했습니다 — ${got.reason}` };
  }
  const sections = got.data.sections.filter((s) => READ_SECTIONS.includes(s.key));
  const targets: { url: string; section: DetailSectionKey }[] = [];
  for (const s of sections) for (const url of s.images) if (!targets.some((t) => t.url === url)) targets.push({ url, section: s.key });
  const prev = new Map((deps.previous?.images ?? []).filter((i) => i.ok).map((i) => [i.url, i]));
  const images: SupplierImageRead[] = [];
  let model: string | null = deps.previous?.model ?? null;
  for (const t of targets) {
    const done = prev.get(t.url);
    if (done) {
      images.push({ ...done, section: t.section });
      continue;
    }
    if (deps.signal?.aborted) {
      images.push({ ...t, ok: false, lines: [], error: "요청이 끊겨 읽지 않았습니다", readAt: now() });
      continue;
    }
    const r = await readImageText(t.url, deps, { left: MAX_TILES_PER_IMAGE });
    if (r.model) model = r.model;
    images.push({ ...t, ok: r.ok, lines: r.lines, error: r.ok ? null : r.problems.join(" · ").slice(0, 300) || "읽지 못했습니다", readAt: now() });
  }
  const covered = images.filter((i) => i.ok).length;
  return {
    readAt: now(),
    supplyNo,
    market,
    descOk: true,
    desc: sections.map((s) => ({ key: s.key, text: s.text })),
    images,
    total: images.length,
    covered,
    model,
    error: covered < images.length ? `사진 ${images.length}장 중 ${covered}장만 읽었습니다` : null,
  };
}

export function saveSupplierRead(db: DatabaseSync, draftId: string, r: SupplierRead): void {
  db.prepare(
    `INSERT INTO draft_supplier_read (draft_id, read_at, supply_no, market, desc_ok, desc_json, images_json, total, covered, model, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET read_at=excluded.read_at, supply_no=excluded.supply_no, market=excluded.market, desc_ok=excluded.desc_ok,
       desc_json=excluded.desc_json, images_json=excluded.images_json, total=excluded.total, covered=excluded.covered, model=excluded.model, error=excluded.error`,
  ).run(draftId, r.readAt, r.supplyNo, r.market, r.descOk ? 1 : 0, JSON.stringify(r.desc), JSON.stringify(r.images), r.total, r.covered, r.model, r.error);
}

/** 표가 없거나(옛 DB) 행이 없으면 null */
export function readSupplierRead(db: DatabaseSync, draftId: string): SupplierRead | null {
  let row: Record<string, unknown> | undefined;
  try {
    row = db.prepare("SELECT * FROM draft_supplier_read WHERE draft_id = ?").get(draftId) as Record<string, unknown> | undefined;
  } catch {
    return null;
  }
  if (!row) return null;
  const parse = <T>(v: unknown, fallback: T): T => {
    try {
      return typeof v === "string" ? (JSON.parse(v) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    readAt: String(row.read_at),
    supplyNo: String(row.supply_no),
    market: row.market === "dome" ? "dome" : "supply",
    descOk: Number(row.desc_ok) === 1,
    desc: parse(row.desc_json, []),
    images: parse(row.images_json, []),
    total: Number(row.total),
    covered: Number(row.covered),
    model: typeof row.model === "string" ? row.model : null,
    error: typeof row.error === "string" ? row.error : null,
  };
}
