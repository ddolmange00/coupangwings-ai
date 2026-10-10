import type { DatabaseSync } from "node:sqlite";
import { FORBIDDEN } from "./draftReview.ts";

/**
 * **이미지 문구 검사** — 공급사 사진 속 글자를 비전 모델로 옮겨 적고, 표시광고·쿠팡 규정에 걸리는 문구를 찾는다.
 *
 * 🔴 왜: 상세페이지 본문은 대부분 공급사 사진이다. 카피 금지어 검사(lib/draftReview.ts reviewCopy)는 AI 가 쓴 문장만 보고
 *    사진 속 "특허·항균 99.9%·판매 1위·KC인증" 은 아무도 안 봤다(2026-10-01 조사). 표시광고법상 광고주는 판매자다 —
 *    도매처가 넣은 문구라도 우리 상세페이지에 실리면 우리 광고다.
 * 🔴 모델은 **옮겨 적기만** 한다. 판정은 이 파일의 규칙(정규식)이 한다 — 모델이 "문제없음"이라고 말하는 것을 믿지 않는다.
 * 🔴 판정은 막기가 아니라 **확인 요청**이다: 증빙(특허번호·시험성적서·인증서)이 있으면 사람이 확인하고 올린다.
 *    그래서 등록(create)은 찾은 것이 있으면 사람이 "확인했다"(claimAck)를 보내야 통과한다.
 */

export type ClaimKind = "claim" | "rank" | "contact" | "shipping" | "hero";

export interface ClaimFinding {
  kind: ClaimKind;
  /** 무엇이 문제인가 — 사람이 읽는 문장 */
  label: string;
  /** 걸린 원문 줄 */
  text: string;
  url: string;
}

/**
 * 사진 전용 규칙 — 카피 금지어(FORBIDDEN)에 더해, 사진에만 흔한 것:
 *  · 타 판매처·연락처 — 쿠팡 상세페이지에 외부 쇼핑몰·연락 수단을 싣는 것은 쿠팡 판매 정책 위반(구매자 외부 유도)
 *  · 배송 약속 — "당일발송·무료배송·오늘출발"은 우리 등록값(출고 2일·배송비)과 다른 약속이 된다
 *  · 효능 — 의료기기·건강기능식품으로 오인될 표현(치료·완화·혈액순환·다이어트)
 */
const IMAGE_RULES: { kind: ClaimKind; pattern: RegExp; why: string }[] = [
  { kind: "claim", pattern: /(실용신안|디자인\s*등록|특허\s*(출원|등록|번호|제))/, why: "특허·실용신안 표시는 등록번호로 확인한 것만 씁니다" },
  { kind: "claim", pattern: /(99\.9\s*%|무형광|유해\s*물질\s*(0|제로|불검출)|BPA\s*free|무독성|시험\s*성적|FDA|SGS|식약처|식품의약품안전처)/i, why: "시험·안전 주장은 시험성적서 등 증빙이 있어야 씁니다" },
  { kind: "claim", pattern: /(치료|완화|통증|혈액\s*순환|혈행|다이어트|체지방|면역|질환|의료기기|의학)/, why: "효능 표현은 의료기기·건강기능식품 오인 광고가 됩니다" },
  { kind: "rank", pattern: /(no\.?\s*1|판매\s*량\s*[0-9]|누적\s*판매|만\s*개\s*(돌파|판매)|베스트\s*셀러|랭킹|최초)/i, why: "순위·판매 실적은 근거 자료가 있어야 씁니다" },
  { kind: "contact", pattern: /(스마트\s*스토어|네이버\s*(쇼핑|스토어|톡톡)|11번가|g마켓|옥션|위메프|티몬|카카오\s*(톡|채널|플러스)|톡톡\s*상담|고객\s*센터|www\.|\.co\.kr|\.com\b|0\d{1,2}[-.\s)]\d{3,4}[-.\s]\d{4}|1[5-8]\d{2}[-.\s]\d{4})/i, why: "다른 판매처·연락처 — 쿠팡 밖으로 구매자를 이끄는 문구는 쓸 수 없습니다" },
  { kind: "shipping", pattern: /(당일\s*(발송|출고|배송)|오늘\s*(출발|발송)|무료\s*배송|익일\s*(발송|배송)|사은품|이벤트|쿠폰|적립금)/, why: "배송·혜택 약속이 쿠팡 등록값(출고일·배송비)과 다를 수 있습니다 — 우리가 지킬 수 있는 약속인지 확인하십시오" },
];

const RULES: { kind: ClaimKind; pattern: RegExp; why: string }[] = [
  ...FORBIDDEN.map((r) => ({
    kind: (/1위|최/.test(r.pattern.source) ? "rank" : "claim") as ClaimKind,
    // 사진의 "면 100%"·"폴리에스터 100%"는 혼용률 표기다 — 사진에서는 100% 를 단정 표현으로 보지 않는다
    pattern: r.pattern.source.includes("100%") ? /(완벽|절대|영구)/ : r.pattern,
    why: r.why,
  })),
  ...IMAGE_RULES,
];

/** 옮겨 적은 줄들 → 확인할 것. 같은 규칙·같은 줄은 한 번만. */
export function judgeClaims(pages: { url: string; lines: string[] }[]): ClaimFinding[] {
  const out: ClaimFinding[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const raw of page.lines) {
      const text = raw.replace(/\s+/g, " ").trim();
      if (!text) continue;
      for (const rule of RULES) {
        if (!rule.pattern.test(text)) continue;
        const key = `${rule.why}|${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: rule.kind, label: rule.why, text: text.slice(0, 160), url: page.url });
      }
    }
  }
  return out;
}

export interface HeroVerdict {
  text: boolean;
  logo: boolean;
  watermark: boolean;
  words: string;
}

/** 대표이미지 판정 → 확인할 것(쿠팡 대표이미지 가이드: 텍스트·로고·워터마크 금지) */
export function judgeHeroVerdict(url: string, v: HeroVerdict | null): ClaimFinding[] {
  if (!v) return [];
  const parts = [v.text ? "글자" : null, v.logo ? "로고" : null, v.watermark ? "워터마크" : null].filter(Boolean);
  if (!parts.length) return [];
  return [
    {
      kind: "hero",
      label: `대표이미지에 ${parts.join("·")}가 보입니다 — 쿠팡 대표이미지는 텍스트·로고·워터마크 없이 상품만`,
      text: v.words.slice(0, 160),
      url,
    },
  ];
}

// ─────────────────────────────────────────────────────────────────────────
// 읽기(비전) — 위 판정의 입력을 만든다
// ─────────────────────────────────────────────────────────────────────────

const OCR_PROMPT =
  "이 이미지는 한국 쇼핑몰 상품 상세페이지의 일부입니다. 이미지에 **보이는 글자를 줄 단위로 전부 그대로** 옮겨 적으세요. " +
  "홍보 문구·인증·특허·수치·연락처·주소·쇼핑몰 이름도 빠짐없이. 고치거나 요약하거나 지어내지 마세요. 글자가 없으면 빈 배열.";
const OCR_SCHEMA = { type: "object", properties: { lines: { type: "array", items: { type: "string" } } }, required: ["lines"] } as const;
/** 응답 형식이 깨졌을 때 한 번 더 — JSON 하나만 · 같은 줄 반복 금지(긴 상세 조각에서 모델이 줄을 되풀이하다 잘린 응답이 실측 형식 오류였다) */
const OCR_STRICT_PROMPT =
  OCR_PROMPT + ' 반드시 {"lines":["첫 줄","둘째 줄"]} 모양의 JSON 하나만 출력하세요. 설명·코드블록·다른 글은 쓰지 마세요. 같은 줄을 되풀이하지 마세요.';

const HERO_PROMPT =
  "이 이미지는 쇼핑몰 상품 대표이미지입니다. 상품 자체에 인쇄된 글자(상품 포장·본체의 글씨)는 빼고, 이미지 위에 **덧붙인** " +
  "①글자(홍보 문구·가격·수치) ②판매처·브랜드 로고 ③워터마크(반투명 글자·도장)가 있는지 답하세요. words 에는 덧붙인 글자를 그대로.";
const HERO_SCHEMA = {
  type: "object",
  properties: { text: { type: "boolean" }, logo: { type: "boolean" }, watermark: { type: "boolean" }, words: { type: "string" } },
  required: ["text", "logo", "watermark", "words"],
} as const;

/** 한 상품에서 읽는 조각 상한 — 넘으면 검사 안 한 부분이 있다고 판정에 싣는다(모르는 것을 통과로 두지 않는다) */
export const MAX_SCAN_TILES = 40;

export type Ask = (
  prompt: string,
  imageB64: string,
  options: { numPredict?: number; format?: unknown; timeoutMs?: number },
) => Promise<{ ok: true; text: string; model: string } | { ok: false; reason: string }>;

export interface ScanDeps {
  ask: Ask;
  /** 이미지 → 위에서 아래로 자른 조각(base64). 기본 = tilesTopDown */
  tiles?: (url: string) => Promise<string[]>;
  /** 조각 → 위·아래 두 조각(두 번 못 읽은 조각을 반으로 나눠 다시 읽는다). 기본 = splitTile · 나눌 수 없으면 빈 배열 */
  split?: (tileB64: string) => Promise<string[]>;
  /** 글자가 있을 수 없는 빈 조각인가(한 가지 색 — 긴 상세의 여백). 기본 = isBlankTile · 판정 못 하면 false */
  blank?: (tileB64: string) => Promise<boolean>;
}

/** 조각 규격 — 가로는 768~1024px 로 맞추고(작은 글자는 키우고 큰 사진은 줄인다) 세로는 1,200px 이하, 위아래 60px 겹침 */
export const TILE_MIN_WIDTH = 768;
export const TILE_MAX_WIDTH = 1024;
export const TILE_MAX_HEIGHT = 1200;
export const TILE_OVERLAP = 60;
/** 사진 한 장의 조각 상한 — 넘으면 그 사진은 일부만 읽은 것(ok 아님) */
export const MAX_TILES_PER_IMAGE = 30;
/** 조각 한 번 묻기의 시간 상한 — 실측(2026-10-11 운영 일괄): 240초 시간 초과가 같은 사진에서 되풀이됐다. 줄이고, 안 되면 반으로 나눠 다시 읽는다 */
export const TILE_TIMEOUT_MS = 150_000;

export interface ScanResult {
  scannedAt: string;
  model: string | null;
  urls: string[];
  hero: HeroVerdict | null;
  findings: ClaimFinding[];
  lines: { url: string; lines: string[] }[];
  /** 검사를 끝까지 못 한 사유 — 있으면 사람이 직접 보고 확인해야 등록된다 */
  error: string | null;
}

/**
 * 긴 상세 이미지를 **위에서 아래로** 겹쳐 자른다 — 홍보 문구는 대개 위쪽에 있다(사양 판독의 아래쪽 조각과 반대).
 * 🔴 실측(2026-10-11 운영 일괄): 800×21,615 · 860×21,500 같은 통짜 상세와 투명 배경 PNG 에서 판독이 매번 시간 초과·형식 오류였다.
 *    가로를 768~1024px 로 맞추고 세로 1,200px 이하로 자르며, 투명 배경은 흰색으로 깐다(검은 배경 위 검은 글자가 되지 않게).
 */
export async function tilesTopDown(url: string): Promise<string[]> {
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("빈 응답");
  return sliceImage(buf);
}

/** 이미지 버퍼 → 조각(base64 JPEG). 가로 TILE_MIN_WIDTH~TILE_MAX_WIDTH · 세로 TILE_MAX_HEIGHT 이하 · TILE_OVERLAP 겹침 */
export async function sliceImage(buf: Buffer): Promise<string[]> {
  const sharp = (await import("sharp")).default;
  const meta = await sharp(buf, { limitInputPixels: false }).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) throw new Error("이미지 크기를 읽지 못했습니다");
  const outW = Math.min(Math.max(w, TILE_MIN_WIDTH), TILE_MAX_WIDTH);
  const scale = outW / w;
  // 원본 좌표의 조각 높이·겹침 — 줄인(키운) 뒤 세로가 TILE_MAX_HEIGHT 를 넘지 않게
  const tileH = Math.max(1, Math.floor(TILE_MAX_HEIGHT / scale));
  const overlap = Math.floor(TILE_OVERLAP / scale);
  const step = Math.max(1, tileH - overlap);
  const out: string[] = [];
  for (let top = 0; top < h; top += step) {
    const height = Math.min(tileH, h - top);
    if (height < Math.ceil(60 / scale) && out.length) break;
    const t = await sharp(buf, { limitInputPixels: false })
      .extract({ left: 0, top, width: w, height })
      .resize({ width: outW, height: Math.max(1, Math.min(TILE_MAX_HEIGHT, Math.round(height * scale))), fit: "fill" })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 85 })
      .toBuffer();
    out.push(t.toString("base64"));
    if (top + height >= h) break;
  }
  return out;
}

/** 조각을 위·아래 반(40px 겹침)으로 — 너무 작으면 나누지 않는다(빈 배열) */
export async function splitTile(tileB64: string): Promise<string[]> {
  try {
    const sharp = (await import("sharp")).default;
    const buf = Buffer.from(tileB64, "base64");
    const { width = 0, height = 0 } = await sharp(buf).metadata();
    if (!width || height < 240) return [];
    const half = Math.ceil(height / 2);
    const top = await sharp(buf).extract({ left: 0, top: 0, width, height: Math.min(height, half + 20) }).jpeg({ quality: 85 }).toBuffer();
    const bottomTop = Math.max(0, half - 20);
    const bottom = await sharp(buf).extract({ left: 0, top: bottomTop, width, height: height - bottomTop }).jpeg({ quality: 85 }).toBuffer();
    return [top.toString("base64"), bottom.toString("base64")];
  } catch {
    return [];
  }
}

/** 한 가지 색뿐인 조각(긴 상세의 여백) — 글자가 있을 수 없다. 판정 못 하면 false(읽는다) */
export async function isBlankTile(tileB64: string): Promise<boolean> {
  try {
    const sharp = (await import("sharp")).default;
    const stats = await sharp(Buffer.from(tileB64, "base64")).stats();
    return stats.channels.slice(0, 3).every((c) => c.stdev < 2 && c.max - c.min < 24);
  } catch {
    return false;
  }
}

function parseJson<T>(text: string): T | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return null;
  }
}

/**
 * 사진 한 장의 글자를 줄 단위로 옮겨 적는다(위에서 아래로 자른 조각마다 1회 · 실패하면 한 번 더).
 * 🔴 ok = 사진을 받았고 **모든 조각**을 읽었다. 한 조각이라도 못 읽거나 조각 상한에 걸리면 ok false + problems(읽은 줄은 그대로 돌려준다).
 * @param budget 조각 상한(여러 사진이 나눠 쓴다) — 다 쓰면 남은 조각은 읽지 않고 실패로 적는다
 */
export async function readImageText(
  url: string,
  deps: ScanDeps,
  budget: { left: number } = { left: Number.POSITIVE_INFINITY },
): Promise<{ ok: boolean; fetched: boolean; lines: string[]; problems: string[]; model: string | null; tiles: number }> {
  const cut = deps.tiles ?? tilesTopDown;
  const problems: string[] = [];
  let tiles: string[];
  try {
    tiles = await cut(url);
  } catch (error) {
    return { ok: false, fetched: false, lines: [], problems: [`사진을 받지 못했습니다(${url.slice(-40)}) — ${error instanceof Error ? error.message : String(error)}`], model: null, tiles: 0 };
  }
  const page: string[] = [];
  let model: string | null = null;
  if (tiles.length > MAX_TILES_PER_IMAGE) problems.push(`사진(${url.slice(-40)}) 조각 ${tiles.length}개 중 ${MAX_TILES_PER_IMAGE}개만 읽었습니다(사진당 상한)`);
  for (const tile of tiles.slice(0, MAX_TILES_PER_IMAGE)) {
    if (budget.left <= 0) {
      problems.push(`조각 ${MAX_SCAN_TILES}개 상한에 걸려 뒤쪽 사진 일부를 읽지 못했습니다`);
      break;
    }
    budget.left--;
    // 한 가지 색뿐인 여백 조각은 묻지 않는다(글자가 있을 수 없다 — 읽은 것으로 센다)
    if (await (deps.blank ?? isBlankTile)(tile)) continue;
    const r = await readTile(tile, deps, 0);
    if (r.model) model = r.model;
    page.push(...r.lines);
    if (!r.ok) problems.push(`사진 판독 실패(${url.slice(-40)}) — ${r.why}`);
  }
  return { ok: problems.length === 0, fetched: true, lines: page, problems, model, tiles: tiles.length };
}

/** 조각 하나 읽기 — 실패하면 한 번 더 · 형식이 깨지면 엄격한 말로 한 번 더 · 그래도 안 되면 반으로 나눠 각각(한 단계만) */
async function readTile(tile: string, deps: ScanDeps, depth: number): Promise<{ ok: boolean; why: string; lines: string[]; model: string | null }> {
  const opts = { format: OCR_SCHEMA, numPredict: 1_200, timeoutMs: TILE_TIMEOUT_MS };
  // 한 번 실패하면 한 번 더 — 코인 봇과 모델을 교대하는 순간(10~20초)에 걸린 일시 실패가 대부분이다(실측 2026-10-01 11건 중 6건)
  let r = await deps.ask(OCR_PROMPT, tile, opts);
  if (!r.ok) r = await deps.ask(OCR_PROMPT, tile, opts);
  let why: string;
  let model: string | null = null;
  if (r.ok) {
    model = r.model;
    const j = parseJson<{ lines?: unknown }>(r.text);
    if (j && Array.isArray(j.lines)) return { ok: true, why: "", lines: j.lines.filter((l): l is string => typeof l === "string"), model };
    // 형식 오류 — 엄격한 말로 한 번 더(응답 길이도 조금 더)
    const strict = await deps.ask(OCR_STRICT_PROMPT, tile, { ...opts, numPredict: 1_600 });
    const j2 = strict.ok ? parseJson<{ lines?: unknown }>(strict.text) : null;
    if (strict.ok && j2 && Array.isArray(j2.lines)) return { ok: true, why: "", lines: j2.lines.filter((l): l is string => typeof l === "string"), model: strict.model };
    why = "응답 형식이 맞지 않습니다";
  } else why = r.reason;
  // 반으로 나눠 다시 — 글이 빽빽하거나 큰 조각은 반이면 응답이 짧고 빨라진다. 둘 다 읽어야 그 조각을 읽은 것이다
  if (depth === 0) {
    const halves = await (deps.split ?? splitTile)(tile);
    if (halves.length === 2) {
      const parts = [await readTile(halves[0]!, deps, 1), await readTile(halves[1]!, deps, 1)];
      const lines = parts.flatMap((x) => x.lines);
      const m = parts.find((x) => x.model)?.model ?? model;
      const bad = parts.find((x) => !x.ok);
      return bad ? { ok: false, why: `${why} · 반으로 나눠도 ${bad.why}`, lines, model: m } : { ok: true, why: "", lines, model: m };
    }
  }
  return { ok: false, why, lines: [], model };
}

/**
 * 대표이미지 1회 + 상세 사진 조각마다 1회 묻는다. 조각 상한을 넘거나 읽기에 실패한 사진은 error 에 적는다(통과로 두지 않는다).
 */
export async function scanImages(hero: string | null, images: string[], deps: ScanDeps, now = () => new Date()): Promise<ScanResult> {
  const cut = deps.tiles ?? tilesTopDown;
  const urls = [...(hero ? [hero] : []), ...images];
  const problems: string[] = [];
  let model: string | null = null;
  let heroVerdict: HeroVerdict | null = null;

  if (hero) {
    try {
      const [first] = await cut(hero);
      if (first) {
        const r = await deps.ask(HERO_PROMPT, first, { format: HERO_SCHEMA, numPredict: 300 });
        if (r.ok) {
          model = r.model;
          const v = parseJson<HeroVerdict>(r.text);
          if (v && typeof v.text === "boolean") heroVerdict = { text: v.text, logo: Boolean(v.logo), watermark: Boolean(v.watermark), words: String(v.words ?? "") };
          else problems.push("대표이미지 판정 응답을 읽지 못했습니다");
        } else problems.push(`대표이미지 — ${r.reason}`);
      }
    } catch (error) {
      problems.push(`대표이미지를 받지 못했습니다 — ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const lines: { url: string; lines: string[] }[] = [];
  const budget = { left: MAX_SCAN_TILES };
  for (const url of images) {
    const r = await readImageText(url, deps, budget);
    if (r.model) model = r.model;
    if (r.problems.length) problems.push(...r.problems);
    if (r.fetched) lines.push({ url, lines: r.lines });
    if (budget.left <= 0) break;
  }

  return {
    scannedAt: now().toISOString(),
    model,
    urls,
    hero: heroVerdict,
    findings: [...judgeHeroVerdict(hero ?? "", heroVerdict), ...judgeClaims(lines)],
    lines,
    error: problems.length ? [...new Set(problems)].join(" · ") : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 저장 — draft_image_scan (lib/sourcingSchema.ts)
// ─────────────────────────────────────────────────────────────────────────

export function saveScan(db: DatabaseSync, draftId: string, r: ScanResult): void {
  db.prepare(
    `INSERT INTO draft_image_scan (draft_id, scanned_at, model, urls_json, hero_json, findings_json, lines_json, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(draft_id) DO UPDATE SET scanned_at=excluded.scanned_at, model=excluded.model, urls_json=excluded.urls_json,
       hero_json=excluded.hero_json, findings_json=excluded.findings_json, lines_json=excluded.lines_json, error=excluded.error`,
  ).run(draftId, r.scannedAt, r.model, JSON.stringify(r.urls), r.hero ? JSON.stringify(r.hero) : null, JSON.stringify(r.findings), JSON.stringify(r.lines), r.error);
}

export interface StoredScan {
  scannedAt: string;
  model: string | null;
  urls: string[];
  hero: HeroVerdict | null;
  findings: ClaimFinding[];
  error: string | null;
}

/** 표가 없거나(옛 DB) 행이 없으면 null */
export function readScan(db: DatabaseSync, draftId: string): StoredScan | null {
  let row: Record<string, unknown> | undefined;
  try {
    row = db.prepare("SELECT * FROM draft_image_scan WHERE draft_id = ?").get(draftId) as Record<string, unknown> | undefined;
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
    scannedAt: String(row.scanned_at),
    model: typeof row.model === "string" ? row.model : null,
    urls: parse<string[]>(row.urls_json, []),
    hero: parse<HeroVerdict | null>(row.hero_json, null),
    findings: parse<ClaimFinding[]>(row.findings_json, []),
    error: typeof row.error === "string" ? row.error : null,
  };
}

/**
 * 등록 게이트 판정 — 순수 함수. 검사가 없거나, 검사 뒤 사진이 바뀌었으면 막는다.
 * 찾은 것·검사 오류가 있으면 사람이 확인했다는 표시(claimAck)가 있어야 통과한다.
 * (주소는 http→https 로만 바뀔 수 있어 비교는 스킴을 떼고 한다)
 */
export function scanGate(scan: StoredScan | null, sentUrls: string[], claimAck: boolean): { ok: true; note: string | null } | { ok: false; reason: string } {
  if (!scan) return { ok: false, reason: "이미지 문구 검사를 하지 않았습니다 — 등록 화면에서 [이미지 문구 검사]를 먼저 돌리십시오" };
  const bare = (u: string) => u.replace(/^https?:/i, "");
  const scanned = new Set(scan.urls.map(bare));
  const unscanned = sentUrls.filter((u) => !scanned.has(bare(u)));
  if (unscanned.length) return { ok: false, reason: `검사 뒤 바뀐 사진 ${unscanned.length}장이 있습니다 — 이미지 문구 검사를 다시 돌리십시오` };
  const count = scan.findings.length;
  if ((count || scan.error) && !claimAck) {
    return {
      ok: false,
      reason: `이미지 문구 검사에서 확인할 것 ${count}건${scan.error ? ` · 검사 못 한 부분: ${scan.error}` : ""} — 증빙을 확인하거나 사진을 빼고 "확인했습니다"를 표시해야 등록합니다`,
    };
  }
  return { ok: true, note: count || scan.error ? `이미지 문구 확인 ${count}건을 사람이 확인하고 등록${scan.error ? " (검사 못 한 부분 포함)" : ""}` : null };
}
