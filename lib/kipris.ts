import type { DatabaseSync } from "node:sqlite";
import type { KiprisInput } from "./trademark.ts";

/**
 * **KIPRIS Plus 상표 검색**(특허청 · 한국특허정보원) — 사전에 없는 고유명사(사진 글자 속 대문자 라틴 낱말)를 등록 상표와 대조한다. 선택 기능.
 *
 * 끝점(2026-10-11 확인): https://plus.kipris.or.kr/kipo-api/kipi/trademarkInfoSearchService/getWordSearch
 *   · 키 없이 부르면 resultCode 10(INVALID_REQUEST_PARAMETER_ERROR), 등록 안 된 키면 30(SERVICE_KEY_IS_NOT_REGISTERED_ERROR) — 끝점과 키 이름(ServiceKey)은 실측.
 *   · 검색 인자(searchString·numOfRows·pageNo)와 응답 항목 이름(title·applicationStatus·applicantName …)은 공개 래퍼(nuri428/mcp_kipris) 기준이다 —
 *     **유효한 키로 확인하기 전까지는 미검증**. 그래서 항목은 이름을 가정하지 않고 <item> 아래 태그를 통째로 읽고, 상표명은 title 이 없으면 다른 이름 칸에서 찾는다.
 *   · 키는 plus.kipris.or.kr 에서 무료 가입 후 '상표' 서비스를 따로 신청해야 쓸 수 있다(신청 안 한 서비스는 코드 30).
 * 🔴 키가 없으면 절대 부르지 않는다(판정은 "KIPRIS 키 없음 — 사전·사진 판독만"). 결과는 DB(kipris_lookup)에 30일 저장해 같은 낱말을 다시 묻지 않는다.
 * 🔴 조회 실패는 '등록 상표 없음'이 아니다 — registered null 로 남긴다.
 */

export const KIPRIS_ENDPOINT = "https://plus.kipris.or.kr/kipo-api/kipi/trademarkInfoSearchService/getWordSearch";
export const KIPRIS_TTL_DAYS = 30;
/** 한 번에 묻는 낱말 상한 — 사진 하나에서 후보가 많아도 이만큼만(무료 호출 한도를 아낀다) */
export const KIPRIS_MAX_TERMS = 5;

export type KiprisItem = Record<string, string>;

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

/** 평평한 XML 응답 → 결과 코드·항목. 성공(00)이 아니면 사유 */
export function parseKiprisXml(xml: string): { ok: true; items: KiprisItem[]; total: number | null } | { ok: false; reason: string } {
  const tag = (name: string, s = xml) => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s);
    return m ? decode(m[1]!) : null;
  };
  const code = tag("resultCode");
  const msg = tag("resultMsg") ?? "";
  if (code === null) return { ok: false, reason: "응답에 결과 코드(resultCode)가 없습니다 — 응답 모양이 다릅니다" };
  if (code !== "00" && code !== "0") return { ok: false, reason: `KIPRIS 결과 코드 ${code}${msg ? ` · ${msg}` : ""}` };
  const items: KiprisItem[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const item: KiprisItem = {};
    for (const f of m[1]!.matchAll(/<([A-Za-z][\w]*)>([\s\S]*?)<\/\1>/g)) item[f[1]!] = decode(f[2]!);
    items.push(item);
  }
  const total = Number(tag("totalCount") ?? NaN);
  return { ok: true, items, total: Number.isFinite(total) ? total : null };
}

const markName = (i: KiprisItem) => i.title ?? i.trademarkName ?? i.tradeMarkName ?? i.productName ?? "";
const compact = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** 같은 글자(공백·기호 무시)의 상표가 '등록' 상태로 있나 — 상태 칸 이름이 다르면 어느 칸이든 '등록'이 들어 있는지 본다 */
export function registeredMatches(term: string, items: KiprisItem[]): string[] {
  const want = compact(term);
  return items
    .filter((i) => compact(markName(i)) === want)
    .filter((i) => /등록/.test(i.applicationStatus ?? i.registerStatus ?? Object.values(i).join(" ")))
    .map((i) => `${markName(i)}${i.registrationNumber ? ` 등록 ${i.registrationNumber}` : ""}${i.applicantName ? ` · ${i.applicantName}` : ""}`);
}

export type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** 낱말 하나 묻기 — 키가 없으면 부르지 않는다 */
export async function kiprisSearch(term: string, key: string | undefined, fetchFn: Fetcher = fetch as unknown as Fetcher): Promise<KiprisInput> {
  if (!key) return { term, registered: null, marks: [], error: "KIPRIS 키 없음" };
  const url = `${KIPRIS_ENDPOINT}?${new URLSearchParams({ searchString: term, numOfRows: "20", pageNo: "1", ServiceKey: key })}`;
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { term, registered: null, marks: [], error: `HTTP ${res.status}` };
    const parsed = parseKiprisXml(await res.text());
    if (!parsed.ok) return { term, registered: null, marks: [], error: parsed.reason };
    const marks = registeredMatches(term, parsed.items);
    return { term, registered: marks.length > 0, marks, error: null };
  } catch (error) {
    return { term, registered: null, marks: [], error: error instanceof Error ? error.message : String(error) };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 저장 — kipris_lookup (lib/sourcingSchema.ts)
// ─────────────────────────────────────────────────────────────────────────

/** 저장된 조회 결과(유효 기간 안 · 성공한 것만 — 실패는 다시 묻는다). 표가 없으면 빈 목록 */
export function readKiprisCache(db: DatabaseSync, terms: string[], now = new Date()): KiprisInput[] {
  if (!terms.length) return [];
  const since = new Date(now.getTime() - KIPRIS_TTL_DAYS * 86_400_000).toISOString();
  try {
    const rows = db
      .prepare(`SELECT term, registered, marks_json, error FROM kipris_lookup WHERE term IN (${terms.map(() => "?").join(",")}) AND checked_at >= ?`)
      .all(...terms, since) as { term: string; registered: number | null; marks_json: string | null; error: string | null }[];
    return rows.map((r) => ({
      term: r.term,
      registered: r.registered === null ? null : r.registered === 1,
      marks: (() => {
        try {
          return JSON.parse(r.marks_json ?? "[]") as string[];
        } catch {
          return [];
        }
      })(),
      error: r.error,
    }));
  } catch {
    return [];
  }
}

export function saveKiprisResult(db: DatabaseSync, r: KiprisInput, now = new Date()): void {
  db.prepare(
    `INSERT INTO kipris_lookup (term, checked_at, registered, marks_json, error) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(term) DO UPDATE SET checked_at=excluded.checked_at, registered=excluded.registered, marks_json=excluded.marks_json, error=excluded.error`,
  ).run(r.term, now.toISOString(), r.registered === null ? null : r.registered ? 1 : 0, JSON.stringify(r.marks), r.error);
}

/**
 * 후보 낱말을 묻고 저장한다 — 저장된 것(성공)은 다시 묻지 않는다. 키가 없으면 아무것도 하지 않는다(keyPresent false).
 */
export async function lookupTerms(
  db: DatabaseSync,
  terms: string[],
  key: string | undefined,
  fetchFn?: Fetcher,
  now = new Date(),
): Promise<{ keyPresent: boolean; results: KiprisInput[] }> {
  if (!key) return { keyPresent: false, results: [] };
  const want = [...new Set(terms)].slice(0, KIPRIS_MAX_TERMS);
  const cached = readKiprisCache(db, want, now).filter((r) => r.registered !== null);
  const results = [...cached];
  for (const term of want.filter((t) => !cached.some((r) => r.term === t))) {
    const r = await kiprisSearch(term, key, fetchFn);
    saveKiprisResult(db, r, now);
    results.push(r);
  }
  return { keyPresent: true, results };
}
