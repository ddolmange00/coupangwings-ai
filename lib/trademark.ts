import type {
  CounterfeitSignal,
  TrademarkConfidence,
  TrademarkEvidence,
  TrademarkHit,
  TrademarkKiprisStatus,
  TrademarkLevel,
  TrademarkLogoStatus,
  TrademarkVerdict,
  TrademarkWhere,
} from "../ui/src/lib/api/contract/trademark.ts";

/**
 * **상표 판독** — 순수 함수(fs·DB 없음). 사전(defaults/brands.json)은 호출자가 넘긴다(lib/trademarkStore.ts trademarkBook).
 *
 * 🔴 왜: 승인된 초안 supply:68173981(토트백, 제목 "… 정품 공장 제품")의 사진에 "TRADER JOE'S / Reusable Tote Bag" 이 찍혀 있었고
 *    우리 OCR 이 이미 그 글자를 읽어 두었는데(draft_supplier_read) 아무것도 걸리지 않았다. 옛 검사(legal_gates.json ip-brand)는
 *    상품명만, 브랜드 21개만 봤다(대표님 2026-10-11 "상표권침해 판독 알고리즘").
 *
 * 맞추는 규칙(오탐을 줄이는 쪽으로 정했다 — 시험 tests/trademark.test.ts):
 *  · 정규화: NFKC · 소문자 · 악센트 제거(hermès→hermes) · 아포스트로피 삭제(JOE'S→joes) · 한글과 라틴·숫자 사이를 끊는다("나이키NIKE"·"아이폰15").
 *  · **낱말 경계에서만** 맞춘다 — "LG" 는 "LGBT" 안에서, "애플" 은 "파인애플" 안에서 걸리지 않는다. 여러 낱말 별칭은 낱말 순서 그대로(트레이더 조스).
 *    사진 글자는 **한 사진의 줄을 이어** 맞춘다(OCR 이 "TRADER" / "JOE'S" 를 두 줄로 나눈다).
 *  · 한글은 띄어쓰기가 없다("나이키운동화") — 한글 별칭(2자 이상)이 낱말 앞에 붙고 **나머지가 사전의 상품 낱말·조사·호환·스타일 꼬리**이면 맞춘다
 *    (신뢰 medium). 낱말 가운데·끝에 섞인 것은 맞추지 않는다(머리말 '정품·신상' 만 예외).
 *  · 흔한 낱말과 겹치는 별칭: weak = 근처(앞뒤 3낱말)에 상품 낱말이나 그 브랜드 문맥이 있어야, strict = 그 브랜드 문맥(ctx·다른 별칭)이 있어야 센다.
 *    아니면 약한 일치(level 없음 — 보이기만). 로고 판독은 어느 쪽이든 센다(로고가 보였다는 것 자체가 강한 근거).
 *  · except = 그 브랜드의 오탐 표현(코치자켓·오메가3) — 걸린 자리 근처에 있으면 버린다.
 *  · 호환 표기(호환·전용·~용·for·호환 대상 액세서리 낱말)는 compatCategories(전자·가전·자동차·장난감 …) 브랜드에서만 인정한다 — 명품 "호환"은 없다.
 *    로고 판독은 호환이 될 수 없다(물건에 로고가 찍혀 있다는 뜻).
 *  · 모조품 표기는 위치를 가리지 않고 합친다 — 사진의 브랜드 + 상품명의 "정품 공장" = 차단.
 */

export interface BrandEntry {
  id?: string;
  name: string;
  /** 표시용 한글 이름(없으면 name) */
  ko?: string;
  cat: string;
  /** 하위 상품 줄이면 부모 브랜드 id — 걸리면 부모 브랜드로 모은다 */
  parent?: string;
  aliases?: string[];
  weak?: string[];
  strict?: string[];
  ctx?: string[];
  except?: string[];
}

export interface CounterfeitRule {
  label: string;
  pattern: string;
  strength: "strong" | "weak";
}

export interface BrandBook {
  source: string;
  as_of: string;
  compatCategories: string[];
  productWords: string[];
  compatWords: string[];
  compatBefore: string[];
  /** 범주별 호환 대상 액세서리 낱말 — "*" 는 모든 호환 인정 범주 */
  compatNouns: Record<string, string[]>;
  styleWords: string[];
  koTails: string[];
  koHeads: string[];
  counterfeit: CounterfeitRule[];
  /** 모조품 표기의 부정 문맥(정규식 글) — 없으면 DEFAULT_NEGATION */
  counterfeitNegation?: { after: string; before: string };
  englishStop: string[];
  brands: BrandEntry[];
}

type AliasKind = "strong" | "weak" | "strict";
interface AliasRef {
  brand: number;
  tokens: string[];
  kind: AliasKind;
  raw: string;
}
interface CompiledBrand {
  id: string;
  name: string;
  cat: string;
  compatOk: boolean;
  ctx: Set<string>;
  /** 이 브랜드 별칭의 낱말 — 다른 별칭이 근처에 있으면 문맥으로 센다 */
  own: Set<string>;
  except: string[];
}
export interface CompiledBook {
  brands: CompiledBrand[];
  byFirst: Map<string, AliasRef[]>;
  /** 한 낱말짜리 한글 별칭 — 붙여 쓴 낱말("나이키운동화") 앞부분 대조용 */
  koSingle: Map<string, AliasRef[]>;
  counterfeit: { label: string; re: RegExp; strength: "strong" | "weak" }[];
  negAfter: RegExp;
  negBefore: RegExp;
  product: Set<string>;
  productLong: string[];
  compatWords: Set<string>;
  compatBefore: Set<string>;
  /** 모든 범주 액세서리 낱말 합 — 문맥·후보 거르기용 */
  compatNouns: Set<string>;
  compatByCat: Map<string, { set: Set<string>; long: string[] }>;
  style: Set<string>;
  koTails: Set<string>;
  koHeads: Set<string>;
  stop: Set<string>;
  aliasTokens: Set<string>;
}

// ─────────────────────────────────────────────────────────────────────────
// 정규화·낱말
// ─────────────────────────────────────────────────────────────────────────

const HANGUL = /\p{Script=Hangul}/u;
const TOKEN_RE = /[\p{Script=Hangul}]+|[\p{Script=Latin}\p{Nd}&]+|[\p{L}\p{N}]+/gu;

/** NFKC · 악센트 제거 · 소문자 · 아포스트로피 삭제 — 한글 음절은 NFD→NFC 로 되돌린다 */
export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/['’‘`´]/g, "");
}

export function tokenize(s: string): string[] {
  const out = normalize(s).match(TOKEN_RE) ?? [];
  // 홀로 선 '&' 는 여러 낱말 별칭(dolce & gabbana)에만 의미가 있다 — 그대로 둔다
  return out;
}

export function slug(s: string): string {
  return tokenize(s).join("-") || "brand";
}

export const isHangul = (t: string) => HANGUL.test(t);

// ─────────────────────────────────────────────────────────────────────────
// 사전 컴파일
// ─────────────────────────────────────────────────────────────────────────

export function compileBook(book: BrandBook): CompiledBook {
  const byFirst = new Map<string, AliasRef[]>();
  const koSingle = new Map<string, AliasRef[]>();
  const aliasTokens = new Set<string>();
  const compatCats = new Set(book.compatCategories);
  const brands: CompiledBrand[] = [];
  const seenIds = new Set<string>();
  const push = (m: Map<string, AliasRef[]>, k: string, ref: AliasRef) => {
    const cur = m.get(k);
    if (cur) {
      if (!cur.some((r) => r.brand === ref.brand && r.tokens.join(" ") === ref.tokens.join(" "))) cur.push(ref);
    } else m.set(k, [ref]);
  };
  // 하위 상품 줄(parent — 눕시·네버풀·레이디 디올 …)은 부모 브랜드 id·이름으로 모은다(사람은 브랜드마다 한 번 확인한다)
  const idOf = (b: BrandEntry) => b.id ?? slug(b.name);
  const parentName = new Map(book.brands.filter((b) => !b.parent).map((b) => [idOf(b), b.ko ? `${b.ko}(${b.name})` : b.name]));
  for (const b of book.brands) {
    let id = b.parent && parentName.has(b.parent) ? b.parent : idOf(b);
    if (!(b.parent && parentName.has(b.parent))) {
      while (seenIds.has(id)) id = `${id}-x`;
      seenIds.add(id);
    }
    const idx = brands.length;
    const own = new Set<string>();
    const kinds: [AliasKind, string[]][] = [
      ["strict", b.strict ?? []],
      ["weak", b.weak ?? []],
      ["strong", b.aliases ?? []],
    ];
    const listed = new Set(kinds.flatMap(([, list]) => list.map((a) => tokenize(a).join(" "))));
    // 이름도 별칭이다 — 이미 어느 목록에 있으면 그 목록의 무게를 따른다
    if (!listed.has(tokenize(b.name).join(" "))) kinds.push(["strong", [b.name]]);
    if (b.ko && !listed.has(tokenize(b.ko).join(" "))) kinds.push(["strong", [b.ko]]);
    for (const [kind, list] of kinds) {
      for (const raw of list) {
        const tokens = tokenize(raw);
        if (!tokens.length) continue;
        for (const t of tokens) {
          own.add(t);
          aliasTokens.add(t);
        }
        const variants = [tokens];
        // 여러 낱말 별칭은 붙여 쓴 꼴도("trader joes" → "traderjoes") — 같은 문자 체계일 때만
        if (tokens.length > 1 && tokens.every((t) => isHangul(t)) === tokens.some((t) => isHangul(t))) variants.push([tokens.join("")]);
        for (const v of variants) {
          const ref: AliasRef = { brand: idx, tokens: v, kind, raw };
          push(byFirst, v[0]!, ref);
          if (v.length === 1 && isHangul(v[0]!) && v[0]!.length >= 2) push(koSingle, v[0]!, ref);
        }
      }
    }
    brands.push({
      id,
      name: b.parent && parentName.has(b.parent) ? parentName.get(b.parent)! : b.ko ? `${b.ko}(${b.name})` : b.name,
      cat: b.cat,
      compatOk: compatCats.has(b.cat),
      ctx: new Set((b.ctx ?? []).flatMap((c) => tokenize(c))),
      own,
      except: (b.except ?? []).map((e) => tokenize(e).join("")).filter(Boolean),
    });
  }
  const set = (xs: string[]) => new Set(xs.flatMap((x) => tokenize(x).join("")).filter(Boolean));
  const product = set(book.productWords);
  const compatByCat = new Map<string, { set: Set<string>; long: string[] }>();
  const all = Object.values(book.compatNouns).flat();
  for (const [cat, words] of Object.entries(book.compatNouns)) {
    const s2 = set([...words, ...(cat === "*" ? [] : book.compatNouns["*"] ?? [])]);
    compatByCat.set(cat, { set: s2, long: [...s2].filter((w) => w.length >= 2 && isHangul(w)) });
  }
  const compatNouns = set(all);
  return {
    brands,
    byFirst,
    koSingle,
    counterfeit: book.counterfeit.map((c) => ({ label: c.label, re: new RegExp(c.pattern, "iu"), strength: c.strength })),
    negAfter: new RegExp(book.counterfeitNegation?.after ?? DEFAULT_NEGATION.after, "iu"),
    negBefore: new RegExp(book.counterfeitNegation?.before ?? DEFAULT_NEGATION.before, "iu"),
    product,
    productLong: [...product].filter((w) => w.length >= 2),
    compatWords: set(book.compatWords),
    compatBefore: set(book.compatBefore),
    compatNouns,
    compatByCat,
    style: set(book.styleWords),
    koTails: set(book.koTails),
    koHeads: set(book.koHeads),
    stop: new Set(book.englishStop.map((w) => w.toLowerCase())),
    aliasTokens,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// 대조
// ─────────────────────────────────────────────────────────────────────────

export interface RawHit {
  brandIdx: number;
  brandId: string;
  brand: string;
  alias: string;
  where: TrademarkWhere;
  snippet: string;
  url: string | null;
  confidence: TrademarkConfidence;
  compat: boolean;
  /** 브랜드 바로 옆 '~st'·'스타일'·'풍' — 모조품 표기 */
  style: boolean;
}

export interface Segment {
  where: Exclude<TrademarkWhere, "logo" | "kipris">;
  url: string | null;
  lines: string[];
}

interface Tok {
  t: string;
  line: number;
}

function segTokens(lines: string[]): Tok[] {
  const out: Tok[] = [];
  lines.forEach((l, line) => {
    for (const t of tokenize(l)) out.push({ t, line });
  });
  return out;
}

/** 걸린 줄(앞뒤 한 줄) — 원문 그대로, 길면 자른다 */
function snippetOf(lines: string[], from: number, to: number, alias: string): string {
  const a = Math.max(0, from - (lines.length > 1 ? 1 : 0));
  const b = Math.min(lines.length - 1, to + (lines.length > 1 ? 1 : 0));
  const text = lines.slice(a, b + 1).map((l) => l.trim()).filter(Boolean).join(" / ");
  if (text.length <= 120) return text;
  const at = normalize(text).indexOf(normalize(alias).split(/\s+/)[0] ?? "");
  const start = Math.max(0, (at < 0 ? 0 : at) - 40);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 110)}…`;
}

function tailKind(c: CompiledBook, tail: string): "ok" | "compat" | "style" | "product" | null {
  if (!tail) return "ok";
  if (c.compatWords.has(tail)) return "compat";
  if (c.style.has(tail)) return "style";
  if (c.product.has(tail) || c.compatNouns.has(tail)) return "product";
  if (c.koTails.has(tail)) return "ok";
  // 상품 낱말로 시작하는 꼬리("운동화세트") — 2자 이상 상품 낱말만
  if (c.productLong.some((w) => tail.startsWith(w))) return "product";
  return null;
}

/** 호환 대상 액세서리 낱말 — 붙여 쓴 한글("건조기받침대"·"바닥매트")은 끝이 2자 이상 낱말이면 */
const isCompatNoun = (c: CompiledBook, cat: string, t: string) => {
  const g = c.compatByCat.get(cat) ?? c.compatByCat.get("*");
  if (!g) return false;
  return g.set.has(t) || (isHangul(t) && g.long.some((w) => t.length > w.length && t.endsWith(w)));
};

const isProductWord = (c: CompiledBook, t: string) => c.product.has(t) || c.compatNouns.has(t) || (isHangul(t) && c.productLong.some((w) => t.length > w.length && t.endsWith(w)));

/**
 * 글 조각(상품명·공급사 글·사진 한 장의 줄들) → 사전 일치. 약한 일치(low)도 돌려준다 — 판정(judgeTrademark)이 거른다.
 */
export function matchSegment(c: CompiledBook, seg: Segment): RawHit[] {
  const toks = segTokens(seg.lines);
  const out: RawHit[] = [];
  const n = toks.length;
  for (let i = 0; i < n; i++) {
    const t = toks[i]!.t;
    const found: { ref: AliasRef; end: number; tail: string; head: boolean }[] = [];
    for (const ref of c.byFirst.get(t) ?? []) {
      const L = ref.tokens.length;
      if (i + L > n) continue;
      let ok = true;
      for (let k = 1; k < L; k++) if (toks[i + k]!.t !== ref.tokens[k]) ok = false;
      if (ok) found.push({ ref, end: i + L, tail: "", head: false });
    }
    // 한글 붙여 쓰기 — 앞부분이 별칭이고 꼬리가 상품 낱말·조사·호환·스타일
    if (!found.length && isHangul(t) && t.length >= 3) {
      for (let p = t.length - 1; p >= 2; p--) {
        const refs = c.koSingle.get(t.slice(0, p));
        if (!refs) continue;
        const tail = t.slice(p);
        if (tailKind(c, tail) === null) continue;
        for (const ref of refs) found.push({ ref, end: i + 1, tail, head: false });
        break;
      }
      if (!found.length) {
        for (const h of c.koHeads) {
          if (t.length > h.length + 1 && t.startsWith(h)) for (const ref of c.koSingle.get(t.slice(h.length)) ?? []) found.push({ ref, end: i + 1, tail: "", head: true });
        }
      }
    }
    for (const f of found) {
      const b = c.brands[f.ref.brand]!;
      const lo = Math.max(0, i - 3);
      const hi = Math.min(n, f.end + 3);
      const near = [...toks.slice(lo, i), ...toks.slice(f.end, hi)].map((x) => x.t);
      // 오탐 표현 — 걸린 자리 앞뒤 2낱말을 붙인 글 안에 있으면 버린다
      if (b.except.length) {
        const around = toks.slice(Math.max(0, i - 2), Math.min(n, f.end + 2)).map((x) => x.t).join("");
        const self = toks.slice(i, f.end).map((x) => x.t).join("");
        if (b.except.some((e) => around.includes(e) && (e.includes(self) || self.includes(e)))) continue;
      }
      const tk = tailKind(c, f.tail);
      const ownNear = near.some((x) => b.ctx.has(x) || (b.own.has(x) && !f.ref.tokens.includes(x)));
      const productNear = tk === "product" || near.some((x) => isProductWord(c, x));
      let confidence: TrademarkConfidence;
      if (f.ref.kind === "strict") confidence = ownNear ? "medium" : "low";
      else if (f.ref.kind === "weak") confidence = ownNear || productNear ? "medium" : "low";
      else if (f.tail || f.head) confidence = "medium";
      else {
        const word = f.ref.tokens.join("");
        const latinShort = !isHangul(word) && word.length <= 3;
        confidence = f.ref.tokens.length > 1 || (isHangul(word) ? word.length >= 3 : word.length >= 4) ? "high" : latinShort ? "medium" : "medium";
      }
      // 호환 표기 — 호환 인정 범주만. 브랜드 바로 옆 '정품'은 그 브랜드 물건을 판다는 말이라 호환이 아니다("정품 브라운 체온계 (필터 포함)")
      let compat = false;
      const genuineNear = f.tail === "정품" || f.head || toks.slice(Math.max(0, i - 2), Math.min(n, f.end + 2)).some((x) => x.t === "정품");
      if (b.compatOk && !genuineNear) {
        const after = toks.slice(f.end, Math.min(n, f.end + 4)).map((x) => x.t);
        const before = toks.slice(Math.max(0, i - 2), i).map((x) => x.t);
        compat =
          tk === "compat" ||
          after.some((x) => c.compatWords.has(x) || isCompatNoun(c, b.cat, x) || (isHangul(x) && x.length >= 2 && x.endsWith("용") && c.compatWords.has("용"))) ||
          before.some((x) => c.compatBefore.has(x)) ||
          (tk === "product" && isCompatNoun(c, b.cat, f.tail)) ||
          // 상품명에 액세서리 낱말(케이스·거치대·매트·받침대 …)이 있으면 기기 이름은 '어디에 쓰는 물건인가'다 — 상품명만(사진·글은 근처만 본다)
          (seg.where === "title" && toks.some((x) => isCompatNoun(c, b.cat, x.t)));
      }
      const next = toks[f.end]?.t ?? "";
      const styleAt = tk === "style" ? f.end : c.style.has(next) ? f.end + 1 : -1;
      // "샤넬 스타일 아닌 …"·"나이키st 아님" — 부정이 바로 뒤에 붙으면 스타일 표기가 아니다
      const styleNegated = styleAt >= 0 && /^(아닌|아님|아니|아닙|없)/.test(toks[styleAt]?.t ?? "");
      const style = styleAt >= 0 && !styleNegated;
      out.push({
        brandIdx: f.ref.brand,
        brandId: b.id,
        brand: b.name,
        alias: f.ref.raw,
        where: seg.where,
        snippet: snippetOf(seg.lines, toks[i]!.line, toks[f.end - 1]!.line, f.ref.raw),
        url: seg.url,
        confidence,
        compat,
        style,
      });
    }
  }
  return out;
}

/** 로고 판독 이름 하나 → 사전 브랜드(이름 전체가 별칭이거나 이름 안에 별칭 낱말 순서가 있으면). 못 찾으면 null */
export function matchLogoName(c: CompiledBook, name: string): { brandIdx: number; alias: string } | null {
  const toks = tokenize(name);
  if (!toks.length) return null;
  const compact = toks.join("");
  // 이름 전체가 붙여 쓴 별칭인 경우 먼저
  for (const ref of c.byFirst.get(compact) ?? []) if (ref.tokens.length === 1) return { brandIdx: ref.brand, alias: ref.raw };
  let best: { brandIdx: number; alias: string; len: number } | null = null;
  for (let i = 0; i < toks.length; i++) {
    for (const ref of c.byFirst.get(toks[i]!) ?? []) {
      const L = ref.tokens.length;
      if (i + L > toks.length) continue;
      if (ref.tokens.every((t, k) => toks[i + k] === t) && (!best || L > best.len)) best = { brandIdx: ref.brand, alias: ref.raw, len: L };
    }
  }
  return best ? { brandIdx: best.brandIdx, alias: best.alias } : null;
}

/**
 * 모조품 표기의 **부정 문맥** — 판매자 보증·공지 문구("가품은 절대 취급하지 않습니다"·"가품 판매 시 200% 보상"·"짝퉁 근절")는 모조품 표기가 아니다.
 * 걸린 말 뒤 18자(문장 끝 · / | 까지) 또는 앞 10자에 이 말이 있으면 버린다. 사전(brands.json counterfeitNegation)이 덮어쓸 수 있다.
 */
export const DEFAULT_NEGATION = {
  // 앞부분(^…) = 걸린 말 바로 뒤에 붙어야 하는 것(없음·아님·~시) · 나머지 = 18자 안 어디든(취급하지 않·보상·신고·근절 …)
  after:
    "^\\s*(은|는|이|가|을|를|과|와|으로|로)?\\s*(절대|일체|결코)?\\s*(없|아님|아닌|아닙|아니|(판매|유통|발견|적발|확인|의심|구매)\\s*시|시(\\s|$)|일\\s*경우|이면|라면|판정)" +
    "|취급\\s*하?지\\s*않|취급\\s*안|판매\\s*하?지\\s*않|팔지\\s*않|유통\\s*하?지\\s*않|보상|환불\\s*보장|신고|근절|금지|적발|판명|방지",
  before: "(무|노|안티|근절|방지|no|non|anti)\\s*$",
};

/** 모조품 표기 — 조각(글 한 줄·사진 한 장)마다. 부정 문맥만 있는 표기는 뺀다 */
export function counterfeitSignals(c: CompiledBook, seg: Segment): CounterfeitSignal[] {
  const out: CounterfeitSignal[] = [];
  const text = seg.lines.join(" ").normalize("NFKC").replace(/\s+/g, " ");
  for (const r of c.counterfeit) {
    const re = new RegExp(r.re.source, r.re.flags.includes("g") ? r.re.flags : `${r.re.flags}g`);
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      const end = at + m[0].length;
      const after = text.slice(end, end + 18).split(/[.!?·/|]/)[0] ?? "";
      const before = text.slice(Math.max(0, at - 10), at);
      if (c.negAfter.test(after) || c.negBefore.test(before)) continue;
      const start = Math.max(0, at - 30);
      out.push({ label: r.label, strength: r.strength, where: seg.where, snippet: `${start > 0 ? "…" : ""}${text.slice(start, end + 30).trim()}`, url: seg.url });
      break;
    }
  }
  return out;
}

/** 로고 판독 답 중 '없음·모름'을 뜻하는 것 — 상표 이름으로 쓰지 않는다 */
export function isNoLogoName(name: string): boolean {
  const n = name.normalize("NFKC").trim().toLowerCase();
  if (!n) return true;
  if (/^(none|no|n\/?a|null|nil|undefined|unknown|nothing|not\s*visible|no\s*logo|없음|없다|없습니다|모름|미상|알\s*수\s*없음|-|—|\?)$/.test(n)) return true;
  return /(로고|브랜드|상표|캐릭터)\s*(가\s*)?(없|미상|불명|확인\s*(불가|안\s*됨|할\s*수\s*없))|알\s*수\s*없|판별\s*(불가|할\s*수\s*없)|식별\s*(불가|할\s*수\s*없)|unknown|unidentified|unbranded|generic|no\s*(visible\s*)?(logo|brand)/.test(n);
}

/**
 * 로고 판독이 돌려준 이름 중 상표가 아닌 일반 표기 — 기능·소재·인증·판촉 낱말(사전에 없는 이름이라고 '상표 로고'로 사람 확인을 요구하지 않는다).
 * 🔴 실측 2026-10-20: 도시락 대표이미지의 "UV"(자외선 살균 표기)가 사전에 없는 로고로 잡혀 등록이 막혔다.
 *    낱말 전체가 일반 표기일 때만 거른다 — "UV 클린" 같은 섞인 이름은 그대로 사람이 본다.
 */
const GENERIC_MARK = /^(uv|led|usb|usb-?c|type-?c|bpa\s*free|bpa|free|kc|ce|fda|iso|rohs|haccp|gmp|eco|new|hot|best|sale|premium|original|made\s*in\s*korea|korea|1\+1|2\+1|no\.?\s*1|top|wifi|wi-?fi|bluetooth|5g|4k|hd|full\s*hd|stainless|steel|silicone|pp|pe|abs|tpu|pvc|eva|cotton|100%|100%\s*cotton)$/;
export function isGenericMark(name: string): boolean {
  return GENERIC_MARK.test(name.replace(/[™®©]/g, "").normalize("NFKC").trim().toLowerCase());
}

// ─────────────────────────────────────────────────────────────────────────
// 사전에 없는 고유명사 — KIPRIS 조회 후보
// ─────────────────────────────────────────────────────────────────────────

/**
 * 사진 글자에서 사전에 없는 라틴 고유명사 후보 — 대문자로 시작하거나 전부 대문자인 4자 이상 낱말, 흔한 영어·상품 낱말 제외.
 * 원문 대소문자를 봐야 해서 줄 원문을 직접 훑는다. 최대 limit 개.
 */
export function unknownProperNouns(c: CompiledBook, lines: string[], limit = 5): string[] {
  const out: string[] = [];
  for (const line of lines) {
    for (const m of line.normalize("NFKC").matchAll(/[A-Za-z][A-Za-z'’]*[A-Za-z]/g)) {
      const raw = m[0].replace(/['’]/g, "");
      if (raw.length < 4) continue;
      if (!(/^[A-Z][a-z]+$/.test(raw) || /^[A-Z]{4,}$/.test(raw))) continue;
      const low = raw.toLowerCase();
      if (c.stop.has(low) || c.aliasTokens.has(low) || c.product.has(low) || c.compatNouns.has(low)) continue;
      if (!out.includes(low)) out.push(low);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// 판정
// ─────────────────────────────────────────────────────────────────────────

export interface LogoInput {
  url: string;
  ok: boolean;
  names: string[];
  error: string | null;
}

export interface KiprisInput {
  term: string;
  /** true = 같은 글자의 등록 상표가 있음 · false = 없음 · null = 조회 실패 */
  registered: boolean | null;
  marks: string[];
  error: string | null;
}

export interface TrademarkInput {
  titles?: string[];
  desc?: string[];
  /** 사진 한 장마다 읽은 줄 */
  photos?: { url: string; lines: string[] }[];
  /** 로고 질문 결과 — undefined = 아직 안 물어봄 */
  logo?: { checkedAt: string; model: string | null; images: LogoInput[] } | null;
  kipris?: { keyPresent: boolean; results: KiprisInput[] } | null;
  /** 대표이미지 검사에서 로고는 보였는데 이름은 모름(lib/imageClaims.ts hero.logo) */
  heroLogoUnnamed?: boolean;
  /** 등록 단계 — 로고 판독을 안 했거나 전부 실패했으면 사람 확인(GATE)을 요구한다. 목록 배지·소싱은 쓰지 않는다 */
  requireLogo?: boolean;
}

/** 로고 판독 안 됨 확인 항목 id */
export const LOGO_UNREAD_ID = "tm-logo-unread";

const WHERE_KO: Record<TrademarkWhere, string> = { title: "상품명", desc: "공급사 글", photo: "사진 글자", logo: "사진 로고", kipris: "특허청 상표" };

const LEVEL_RANK: Record<TrademarkLevel, number> = { BLOCK: 3, GATE: 2, IP: 1 };
const CONF_RANK: Record<TrademarkConfidence, number> = { high: 3, medium: 2, low: 1 };

function logoStatus(logo: TrademarkInput["logo"]): TrademarkLogoStatus {
  if (!logo) return { status: "not-run", checkedAt: null, model: null, asked: 0, unreadable: [], note: "사진 로고 판독을 아직 안 했습니다 — [이미지 문구 검사]를 돌리면 함께 묻습니다(판독 전에는 '로고 없음'이 아닙니다)" };
  const bad = logo.images.filter((i) => !i.ok).map((i) => ({ url: i.url, error: i.error ?? "읽지 못했습니다" }));
  const asked = logo.images.length;
  const status = asked === 0 ? "failed" : bad.length === 0 ? "read" : bad.length === asked ? "failed" : "partial";
  const note =
    status === "read"
      ? `사진 ${asked}장 로고 판독함`
      : status === "partial"
        ? `사진 ${asked}장 중 ${bad.length}장 로고 판독 못 함 — 그 사진은 직접 보십시오('없음' 아님)`
        : `로고 판독 못 함 — 사진을 직접 보십시오('없음' 아님)`;
  return { status, checkedAt: logo.checkedAt, model: logo.model, asked, unreadable: bad, note };
}

function kiprisStatus(k: TrademarkInput["kipris"], candidates: string[]): TrademarkKiprisStatus {
  if (!k || !k.keyPresent) return { status: "no-key", note: "KIPRIS 키 없음 — 사전·사진 판독만", terms: [] };
  if (!candidates.length) return { status: "not-needed", note: "사전에 없는 고유명사 후보가 없어 특허청 상표 조회를 하지 않았습니다", terms: [] };
  const terms = candidates.map((term) => k.results.find((r) => r.term === term) ?? { term, registered: null, marks: [], error: "아직 조회하지 않았습니다([이미지 문구 검사] 때 조회)" });
  const failed = terms.filter((t) => t.registered === null);
  return {
    status: failed.length === terms.length ? "error" : "cached",
    note: failed.length ? `특허청 상표 조회 ${terms.length}건 중 ${failed.length}건 못 함 — 그 낱말은 직접 확인하십시오` : `특허청 상표 조회 ${terms.length}건`,
    terms,
  };
}

/**
 * 재료 → 판정. 사전을 못 읽었으면(book null) reason 을 채운다 — 호출자는 등록을 막아야 한다(fail-closed).
 */
export function judgeTrademark(c: CompiledBook | null, input: TrademarkInput): TrademarkVerdict {
  const titles = (input.titles ?? []).map((t) => t.trim()).filter(Boolean);
  const uniqTitles = [...new Set(titles)];
  const descLines = (input.desc ?? []).flatMap((d) => d.split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);
  const photos = (input.photos ?? []).filter((p) => p.lines.some((l) => l.trim()));
  const logo = logoStatus(input.logo);
  const checked = { titles: uniqTitles.length, descLines: descLines.length, photoImages: photos.length, logoImages: logo.asked };
  if (!c) {
    return {
      level: null,
      hits: [],
      signals: [],
      logo,
      kipris: { status: "no-key", note: "상표 사전을 읽지 못해 조회하지 않았습니다", terms: [] },
      checked,
      notes: [],
      reason: "상표 사전(brands.json)을 읽지 못했습니다 — 판정 전에는 등록하지 않습니다",
    };
  }
  const segs: Segment[] = [
    ...uniqTitles.map((t) => ({ where: "title" as const, url: null, lines: [t] })),
    ...descLines.map((l) => ({ where: "desc" as const, url: null, lines: [l] })),
    ...photos.map((p) => ({ where: "photo" as const, url: p.url, lines: p.lines })),
  ];
  // 조각 표지 — 상품명·공급사 글 한 줄·사진 한 장. 로고는 그 사진 주소("logo:" 접두)로 같은 사진의 글자와 짝짓는다
  const segKey = (i: number) => (segs[i]!.where === "photo" ? `img:${segs[i]!.url}` : `s${i}`);
  const raw = segs.flatMap((s, i) => matchSegment(c, s).map((h) => ({ ...h, seg: segKey(i) })));
  const signals: CounterfeitSignal[] = [];
  /** 판정용 — 표기마다 조각 표지(화면 목록 signals 는 표기·위치별 한 번만) */
  const sigAt: { sig: CounterfeitSignal; seg: string }[] = [];
  const seenSig = new Set<string>();
  segs.forEach((s, i) => {
    for (const sig of counterfeitSignals(c, s)) {
      sigAt.push({ sig, seg: segKey(i) });
      const key = `${sig.label}|${sig.where}`;
      if (seenSig.has(key)) continue;
      seenSig.add(key);
      signals.push(sig);
    }
  });

  // 브랜드별로 모은다(사람은 브랜드마다 한 번 확인한다). segOf = 증거마다 조각 표지
  type Bucket = { brand: string; brandId: string | null; category: string | null; ev: TrademarkEvidence[]; segOf: Map<TrademarkEvidence, string>; style: boolean; kipris: boolean };
  const byBrand = new Map<string, Bucket>();
  const add = (key: string, brand: string, brandId: string | null, category: string | null, e: TrademarkEvidence, seg: string, style = false, kipris = false) => {
    const cur: Bucket = byBrand.get(key) ?? { brand, brandId, category, ev: [], segOf: new Map<TrademarkEvidence, string>(), style: false, kipris };
    const same = cur.ev.find((x) => x.where === e.where && x.snippet === e.snippet && x.url === e.url);
    if (!same) {
      cur.ev.push(e);
      cur.segOf.set(e, seg);
    }
    cur.style ||= style;
    byBrand.set(key, cur);
  };
  for (const h of raw) {
    add(`tm-${h.brandId}`, h.brand, h.brandId, c.brands[h.brandIdx]!.cat, { where: h.where, alias: h.alias, snippet: h.snippet, url: h.url, confidence: h.confidence, compat: h.compat }, h.seg, h.style);
  }
  for (const img of input.logo?.images ?? []) {
    if (!img.ok) continue;
    for (const name of img.names) {
      const clean = name.trim();
      // "unknown"·"로고 없음"·"none" 같은 답은 상표 이름이 아니다 · UV·LED·BPA FREE 같은 기능·인증 표기도 아니다
      if (isNoLogoName(clean) || isGenericMark(clean)) continue;
      const m = matchLogoName(c, clean);
      if (m) {
        const b = c.brands[m.brandIdx]!;
        add(`tm-${b.id}`, b.name, b.id, b.cat, { where: "logo", alias: m.alias, snippet: `로고: ${clean}`, url: img.url, confidence: "high", compat: false }, `img:${img.url}`);
      } else {
        add(`tm-logo-${slug(clean)}`, clean, null, null, { where: "logo", alias: clean, snippet: `로고: ${clean}(사전에 없는 이름)`, url: img.url, confidence: "medium", compat: false }, `img:${img.url}`);
      }
    }
  }
  // 사진 글자 후보 → 특허청 등록 상표(키가 있고 조회해 둔 것만 — 판정은 네트워크를 쓰지 않는다)
  const candidates = unknownProperNouns(c, photos.flatMap((p) => p.lines));
  const kipris = kiprisStatus(input.kipris, candidates);
  for (const t of kipris.terms) {
    if (t.registered !== true) continue;
    const photo = photos.find((p) => p.lines.some((l) => normalize(l).includes(t.term)));
    add(`tm-kipris-${slug(t.term)}`, t.term.toUpperCase(), null, null, { where: "kipris", alias: t.term, snippet: `특허청 등록 상표와 같은 글자: ${t.marks.slice(0, 3).join(" · ") || t.term}`, url: photo?.url ?? null, confidence: "medium", compat: false }, photo ? `img:${photo.url}` : "kipris", false, true);
  }

  // 같은 브랜드의 상품명이 호환 표기면 사진·글 속 같은 브랜드 글자도 호환 맥락으로 본다(로고는 예외)
  for (const v of byBrand.values()) {
    const titleCompat = v.ev.some((e) => e.where === "title" && e.compat && e.confidence !== "low");
    if (titleCompat) for (const e of v.ev) if (e.where === "desc" || e.where === "photo") e.compat = true;
  }

  /**
   * 🔴 차단은 **브랜드와 모조품 표기가 같은 조각**에 있거나, **둘 다 이 상품 자체(상품명·상품 사진·사진 로고)**에 있을 때만이다.
   *    공급사 글(다른 칸·다른 줄)과 엮인 조합은 사람이 볼 일(GATE)이다 — 공급사 공지 문구가 다른 줄의 브랜드와 엮여 풀 수 없는 차단이 되던 오판(검수 2026-10-11).
   */
  const PRODUCT: ReadonlySet<TrademarkWhere> = new Set(["title", "photo", "logo"]);
  const qualifies = (v: Bucket, usable: TrademarkEvidence[], sig: { sig: CounterfeitSignal; seg: string }) =>
    usable.some((e) => v.segOf.get(e) === sig.seg) || (PRODUCT.has(sig.sig.where) && usable.some((e) => PRODUCT.has(e.where)));

  const strongSig = signals.filter((s) => s.strength === "strong");
  const hits: TrademarkHit[] = [];
  for (const [id, v] of byBrand) {
    v.ev.sort((a, b) => CONF_RANK[b.confidence] - CONF_RANK[a.confidence]);
    const usable = v.ev.filter((e) => e.confidence !== "low");
    let level: TrademarkLevel | null = null;
    let why = "약한 일치 — 흔한 낱말과 겹치는 이름이라 상품 문맥이 없으면 판정에 쓰지 않습니다";
    if (usable.length) {
      const compatOnly = usable.every((e) => e.compat);
      const near = v.kipris ? [] : sigAt.filter((s) => qualifies(v, usable, s));
      const far = v.kipris ? [] : sigAt.filter((s) => !near.includes(s));
      const blockSig = compatOnly ? near.filter((s) => s.sig.strength === "strong") : near;
      const words = (xs: { sig: CounterfeitSignal }[]) => [...new Set(xs.map((s) => s.sig.label))];
      if (!v.kipris && (v.style || blockSig.length)) {
        level = "BLOCK";
        why = `상표 + 모조품 표기(${[...(v.style ? ["브랜드+스타일 표기(st·스타일·풍)"] : []), ...words(blockSig)].join(", ")}) — 위조품 판매는 상표법 위반(형사)이라 등록하지 않습니다`;
      } else if (far.some((s) => s.sig.strength === "strong" || !compatOnly)) {
        // 공급사 글의 다른 줄 등 — 같은 상품을 두고 한 말인지 사람이 본다
        level = "GATE";
        why = `상표가 보이고, 다른 칸(${[...new Set(far.map((s) => WHERE_KO[s.sig.where]))].join("·")})에 모조품 표기(${words(far).join(", ")})가 있습니다 — 같은 상품을 두고 한 말인지 확인하고 이유를 적어야 등록합니다`;
      } else if (compatOnly) {
        level = "IP";
        why = "호환 표기만 있습니다 — 상표권자 제품이 아님을 밝히는 지명식 사용은 대개 허용되지만, 로고·브랜드 글자가 상품에 찍혀 있지 않은지 확인하십시오";
      } else {
        level = "GATE";
        why = v.kipris
          ? "사진 글자가 특허청 등록 상표와 같습니다 — 정품 매입 증빙이나 권리자 허락이 있는지 확인하고 이유를 적어야 등록합니다"
          : v.brandId
            ? "브랜드(라이선스 캐릭터 포함)가 보입니다 — 정품 매입 증빙이나 권리자 허락이 있는지 확인하고 이유를 적어야 등록합니다"
            : "사진에서 사전에 없는 상표 로고가 보였습니다 — 무엇인지 확인하고 이유를 적어야 등록합니다";
      }
    }
    hits.push({ id, brand: v.brand, brandId: v.brandId, category: v.category, level, why, evidence: v.ev.slice(0, 8) });
  }
  // 브랜드는 못 찾았지만 강한 모조품 표기만 있는 경우 — 어느 브랜드인지 사람이 봐야 한다
  if (!hits.some((h) => h.level) && strongSig.length) {
    hits.push({
      id: "tm-counterfeit",
      brand: "브랜드 미확인",
      brandId: null,
      category: null,
      level: "GATE",
      why: `모조품 표기(${[...new Set(strongSig.map((s) => s.label))].join(", ")})가 있는데 어느 브랜드인지 사전에서 못 찾았습니다 — 사진을 보고 확인한 이유를 적어야 등록합니다`,
      evidence: strongSig.map((s) => ({ where: s.where, alias: s.label, snippet: s.snippet, url: s.url, confidence: "medium" as const, compat: false })),
    });
  }
  // 🔴 등록 단계(requireLogo): 로고를 안 물었거나 하나도 못 읽었으면 '로고 없음'이 아니다 — 사람이 사진을 보고 이유를 적어야 한다
  if (input.requireLogo && (logo.status === "not-run" || logo.status === "failed")) {
    hits.push({
      id: LOGO_UNREAD_ID,
      brand: "로고 판독 안 됨",
      brandId: null,
      category: null,
      level: "GATE",
      why: `로고 판독 안 됨 — 사진을 직접 보고 상표 없음을 확인하십시오(${logo.status === "not-run" ? "아직 안 물어봄 — [이미지 문구 검사]를 돌리면 함께 묻습니다" : "모든 사진 판독 실패"})`,
      evidence: logo.unreadable.slice(0, 5).map((u) => ({ where: "logo" as const, alias: "판독 못 함", snippet: u.error, url: u.url, confidence: "medium" as const, compat: false })),
    });
  }
  hits.sort((a, b) => (b.level ? LEVEL_RANK[b.level] : 0) - (a.level ? LEVEL_RANK[a.level] : 0));
  const level = hits.reduce<TrademarkLevel | null>((acc, h) => (h.level && (!acc || LEVEL_RANK[h.level] > LEVEL_RANK[acc]) ? h.level : acc), null);
  const notes: string[] = [];
  if (input.heroLogoUnnamed) notes.push("대표이미지에 로고가 보인다는 판정이 있습니다(이름 미상) — 무슨 로고인지 사진을 직접 보십시오");
  if (!photos.length) notes.push("사진 글자를 아직 읽지 않았습니다 — 상품명·공급사 글만 봤습니다");
  return { level, hits, signals, logo, kipris, checked, notes, reason: null };
}

/** 검수 목록 배지 — 판정이 있는 브랜드만(약한 일치는 빼고) */
export function badgeOf(v: TrademarkVerdict): { level: TrademarkLevel; brands: string[] } | null {
  if (!v.level) return null;
  return { level: v.level, brands: v.hits.filter((h) => h.level).map((h) => h.brand).slice(0, 3) };
}
