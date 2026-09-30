import fs from "node:fs";
import { readableDataPath } from "./paths.ts";
import type { GateHit, GateLevel, GateVerdict } from "./legalGateView.ts";

// 표시 상수·판정 헬퍼는 클라이언트도 쓰므로 legalGateView 가 SSOT — 여기서 재수출만 한다
export * from "./legalGateView.ts";

/**
 * 합법성 게이트 — "이 상품 다뤄도 되나".
 *
 * 근거: docs/SOURCING-REPORT.md §5 (법령 원문 대조 확정) · 규칙표는 data/legal_gates.json.
 *
 * 🔴 왜 최우선인가: 레포트 §6 갭 분석의 **최대 갭**이다. 앱이 러브젤(성인용품)을
 *    아무 경고 없이 소싱 후보로 띄우고 있었다. 마진이 아무리 좋아도 못 파는 물건이면
 *    소싱 자체가 무의미하다 — 그래서 판정 순서의 1번이다(§7 P1-4).
 *
 * 🔴 이것은 **블랙리스트이지 화이트리스트가 아니다.** 규칙에 안 걸렸다고 안전하다는
 *    뜻이 아니며, 화면 문구도 그렇게 말하지 않는다.
 */


export interface GateRule {
  id: string;
  level: GateLevel;
  label: string;
  detail: string;
  action: string;
  match: {
    keywords?: string[];
    /** 부분일치 오탐 표현 — 판정 전에 상품명·키워드에서 지운다('미끄럼'의 '럼', '소주잔'의 '소주'). 카테고리·원산지에는 쓰지 않는다 */
    except?: string[];
    categories?: string[];
    origin?: string[];
  };
}

interface GateBook {
  source: string;
  as_of: string;
  rules: GateRule[];
}

const FILE = () => readableDataPath("legal_gates.json");

const KEY = Symbol.for("coupangwings.legalGates");
const g = globalThis as unknown as Record<symbol, GateBook | null | undefined>;

function book(): GateBook | null {
  if (g[KEY] !== undefined) return g[KEY] ?? null;
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf-8")) as GateBook;
    g[KEY] = Array.isArray(j?.rules) ? j : null;
  } catch {
    g[KEY] = null;
  }
  return g[KEY] ?? null;
}

/** 공백·특수문자를 지우고 소문자로 — "러브 젤"·"러브-젤"도 잡는다 */
function norm(s: string): string {
  return s.toLowerCase().replace(/[\s\-_/()[\]{}.,·]/g, "");
}

/** 규칙의 오탐 표현(match.except)을 정규화한 글 안에서 지운다 — 긴 표현부터(짧은 것이 긴 것의 일부를 먼저 지우지 않게) */
export function withoutExceptions(normalized: string, except: string[] | undefined): string {
  if (!except?.length) return normalized;
  let out = normalized;
  for (const e of [...except].map(norm).filter(Boolean).sort((a, b) => b.length - a.length)) out = out.split(e).join(" ");
  return out;
}

const SEVERITY: Record<GateLevel, number> = { BLOCK: 5, GATE: 4, CERT: 3, AGE: 2, IP: 1 };

export interface GateInput {
  name?: string | null;
  categoryPath?: string[] | null;
  origin?: string | null;
  keyword?: string | null;
}

/**
 * 상품/키워드를 규칙표에 대조한다.
 * 이름·카테고리·원산지·키워드 어디서든 걸리면 hit.
 */
export function judge(input: GateInput): GateVerdict {
  const b = book();
  if (!b) {
    return {
      hits: [],
      worst: null,
      reason: "합법성 기본 규칙표를 읽지 못했습니다 — 앱 설치 파일을 다시 확인하십시오",
    };
  }

  const haystack = norm(
    [input.name ?? "", input.keyword ?? "", ...(input.categoryPath ?? [])].join(" "),
  );
  const cats = (input.categoryPath ?? []).map(norm);
  const origin = norm(input.origin ?? "");

  const hits: GateHit[] = [];
  for (const r of b.rules) {
    let matchedOn: string | null = null;
    const text = withoutExceptions(haystack, r.match.except);

    for (const k of r.match.keywords ?? []) {
      if (k && text.includes(norm(k))) {
        matchedOn = `"${k}"`;
        break;
      }
    }
    if (!matchedOn) {
      for (const c of r.match.categories ?? []) {
        if (c && cats.some((x) => x.includes(norm(c)))) {
          matchedOn = `카테고리 "${c}"`;
          break;
        }
      }
    }
    if (!matchedOn && origin) {
      for (const o of r.match.origin ?? []) {
        if (o && origin.includes(norm(o))) {
          matchedOn = `원산지 "${o}"`;
          break;
        }
      }
    }

    if (matchedOn) {
      hits.push({
        id: r.id,
        level: r.level,
        label: r.label,
        detail: r.detail,
        action: r.action,
        matchedOn,
      });
    }
  }

  hits.sort((a, b2) => SEVERITY[b2.level] - SEVERITY[a.level]);
  return { hits, worst: hits[0]?.level ?? null, reason: null };
}

