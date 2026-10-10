import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { TrademarkBadge, TrademarkVerdict } from "../ui/src/lib/api/contract/trademark.ts";
import { env } from "./env.ts";
import { readKiprisCache } from "./kipris.ts";
import { readableDataPath } from "./paths.ts";
import { badgeOf, compileBook, judgeTrademark, unknownProperNouns, type BrandBook, type CompiledBook, type TrademarkInput } from "./trademark.ts";
import { readLogo } from "./trademarkLogo.ts";

/**
 * 상표 판독의 **서버 쪽** — 사전 파일 읽기(fs)와 초안 재료 모으기(DB). 판정 자체는 lib/trademark.ts(순수).
 * 등록 준비(GET /api/v2/register/prepare)·등록(app/api/products/create)·검수 목록·소싱이 **같은 함수**로 같은 판정을 낸다.
 * 🔴 판정은 네트워크를 쓰지 않는다 — 로고 판독·KIPRIS 조회는 [이미지 문구 검사] 때 저장해 둔 것만 읽는다(같은 재료 = 같은 판정).
 */

const KEY = Symbol.for("coupangwings.brandBook");
const g = globalThis as unknown as Record<symbol, { path: string; mtime: number; book: CompiledBook | null } | undefined>;

/** 사전(brands.json — 사용자 데이터 폴더 우선, 없으면 앱 기본) — 파일이 바뀌면 다시 읽는다. 못 읽으면 null(판정 불가 → 등록 막음) */
export function trademarkBook(): CompiledBook | null {
  const file = readableDataPath("brands.json");
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const cur = g[KEY];
  if (cur && cur.path === file && cur.mtime === mtime) return cur.book;
  let book: CompiledBook | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as BrandBook;
    book = Array.isArray(raw?.brands) && raw.brands.length > 0 ? compileBook(raw) : null;
  } catch {
    book = null;
  }
  g[KEY] = { path: file, mtime, book };
  return book;
}

const parse = <T>(v: unknown, fallback: T): T => {
  try {
    return typeof v === "string" ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

interface StoredText {
  desc: string[];
  photos: { url: string; lines: string[] }[];
  heroLogoUnnamed: boolean;
}

/** 초안 여럿의 저장된 글자(이미지 문구 검사 lines_json · 공급사 상세 읽기 desc/images) — 표가 없으면 빈 것 */
function storedText(db: DatabaseSync, ids: string[]): Map<string, StoredText> {
  const out = new Map<string, StoredText>();
  const get = (id: string) => {
    let s = out.get(id);
    if (!s) out.set(id, (s = { desc: [], photos: [], heroLogoUnnamed: false }));
    return s;
  };
  if (!ids.length) return out;
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const marks = chunk.map(() => "?").join(",");
    try {
      for (const r of db.prepare(`SELECT draft_id, lines_json, hero_json FROM draft_image_scan WHERE draft_id IN (${marks})`).all(...chunk) as { draft_id: string; lines_json: string | null; hero_json: string | null }[]) {
        const s = get(r.draft_id);
        s.photos.push(...parse<{ url: string; lines: string[] }[]>(r.lines_json, []).filter((p) => Array.isArray(p?.lines)));
        const hero = parse<{ logo?: boolean } | null>(r.hero_json, null);
        s.heroLogoUnnamed = hero?.logo === true;
      }
    } catch {
      // 옛 DB — 표 없음
    }
    try {
      for (const r of db.prepare(`SELECT draft_id, desc_json, images_json FROM draft_supplier_read WHERE draft_id IN (${marks})`).all(...chunk) as { draft_id: string; desc_json: string | null; images_json: string | null }[]) {
        const s = get(r.draft_id);
        // 🔴 상품 설명 칸(item)만 — 배송 안내(deli)·행사 안내(event)는 공급사 공지("가품 판매 시 보상" …)라 이 상품의 표기가 아니다(자동 채우기와 같은 범위 · 검수 2026-10-11)
        s.desc.push(...parse<{ key?: string; text?: string }[]>(r.desc_json, []).filter((d) => d.key === "item").map((d) => d.text ?? "").filter(Boolean));
        s.photos.push(
          ...parse<{ url: string; section?: string; lines: string[] }[]>(r.images_json, [])
            .filter((p) => p?.section === "item" && Array.isArray(p.lines))
            .map((p) => ({ url: p.url, lines: p.lines })),
        );
      }
    } catch {
      // 옛 DB — 표 없음
    }
  }
  return out;
}

/** 초안 하나의 판정 재료 — 상품명(여럿)·공급사 글·사진 글자·로고 판독·KIPRIS 저장분 */
export function trademarkInput(db: DatabaseSync | null, draftId: string | null, titles: string[], book: CompiledBook | null = trademarkBook()): TrademarkInput {
  const input: TrademarkInput = { titles };
  const keyPresent = Boolean(env().KIPRIS_SERVICE_KEY);
  if (!db || !draftId) return { ...input, kipris: { keyPresent, results: [] } };
  const t = storedText(db, [draftId]).get(draftId);
  input.desc = t?.desc ?? [];
  input.photos = t?.photos ?? [];
  input.heroLogoUnnamed = t?.heroLogoUnnamed ?? false;
  input.logo = readLogo(db, draftId);
  const candidates = book ? unknownProperNouns(book, input.photos.flatMap((p) => p.lines)) : [];
  input.kipris = { keyPresent, results: keyPresent ? readKiprisCache(db, candidates) : [] };
  return input;
}

/** 판정에 넣을 상품명들 — 빈 것·같은 것은 뺀다(도매 원문·초안 제목·쿠팡 상품명·해외 원문을 함께 본다) */
export function trademarkTitles(...titles: (string | null | undefined)[]): string[] {
  return [...new Set(titles.map((t) => (t ?? "").trim()).filter(Boolean))];
}

/** 초안 하나(또는 초안 없는 수동 등록 — 상품명만) 판정. 사전을 못 읽으면 reason 이 찬다(호출자가 막는다) */
export function judgeDraftTrademark(db: DatabaseSync | null, draftId: string | null, titles: string[], opts: { requireLogo?: boolean } = {}): TrademarkVerdict {
  const book = trademarkBook();
  return judgeTrademark(book, { ...trademarkInput(db, draftId, titles, book), requireLogo: opts.requireLogo === true });
}

/**
 * 검수 목록 배지 — 행마다 상품명(+ 저장된 사진 글자·로고)으로 판정. 500행도 한 번에(저장 글자는 IN 질의 두 번).
 * 사전을 못 읽으면 빈 맵(배지 없음 — 등록 단계가 판정 불가로 막는다).
 */
export function trademarkBadges(db: DatabaseSync, drafts: { id: string; titles: string[] }[]): Map<string, TrademarkBadge> {
  const book = trademarkBook();
  const out = new Map<string, TrademarkBadge>();
  if (!book) return out;
  const text = storedText(db, drafts.map((d) => d.id));
  for (const d of drafts) {
    const t = text.get(d.id);
    const v = judgeTrademark(book, { titles: d.titles, desc: t?.desc, photos: t?.photos, logo: t ? readLogo(db, d.id) : null });
    const b = badgeOf(v);
    if (b) out.set(d.id, b);
  }
  return out;
}
