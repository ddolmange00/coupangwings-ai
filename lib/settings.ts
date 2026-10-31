import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths.ts";
import { CURATED_MARKET_LABELS } from "./sourcingSeeds.ts";

/**
 * 사용자 설정 저장소 — `data/settings.json`.
 *
 * 🔴 sourcing.db 는 읽기전용 계약이라 여기에 쓰지 않는다(CLAUDE.md §3.1).
 *    목표 매출처럼 사람이 정하는 값은 별도 JSON 파일에 둔다 — 수집 파이프라인과
 *    소유권이 겹치지 않아 서로를 깨뜨리지 않는다.
 */
const FILE = () => dataPath("settings.json");

export interface Settings {
  /** 이번달 목표 매출(원). 대표님이 직접 정한다 — 기본값을 사실로 취급하지 않는다. */
  monthlyTarget: number;
  updatedAt: string | null;
  /** 큐레이션 시장 시드 외에 추가할 사용자 지정 상품군. */
  sourcingSeeds: string[];
  /** 2부터 sourcingSeeds는 전체 범위가 아니라 사용자 추가분을 뜻한다. */
  sourcingScopeVersion: 2;
  /**
   * 켜진 수집 시장 — lib/sourcingSeeds.ts CURATED_MARKETS 의 라벨(정확 일치).
   * 수집은 켜진 시장의 상위 > 중위 > 하위 트리에서 나온 시드만 돈다.
   * 빈 배열 = 켜진 시장 없음(사용자 추가 시드만). 파일에 필드가 없으면(구버전) 16개 시장 전부가 기본이다.
   * 모르는 라벨은 읽을 때 버리지 않는다 — 수집이 notes 에, 화면이 경고로 알린다.
   */
  sourcingFocus: string[];
  /**
   * LLM 상품성 분류 대상 상한(최신 스냅샷 검색량 순). 부재·무효값은 기본 60.
   * 값 자체의 재검토는 별도 과제 — 화면 노출용 조절 칸이다.
   */
  llmClassifyLimit?: number;
  /**
   * 광고 전환율 가정(0~1) — 주당 광고비 = 실효CPC ÷ CVR 계산에 쓴다(설계 A4/A6).
   * 부재·무효값은 0.02 [통설 하한]. 화면 입력으로 덮어 쓸 수 있다.
   */
  adCvr?: number;
  /**
   * 소싱 조건 — 자동 추출과 검색이 **같은 계약**을 쓴다(lib/criteria.ts).
   * 두 벌로 저장하는 이유: 자동화는 조여야 하고 검색은 풀어야 하는데,
   * 하나로 두면 자동화를 돌릴 때마다 조건을 다시 조여야 한다.
   * 부재면 코드 기본값(AUTO_CRITERIA / SEARCH_CRITERIA)을 쓴다.
   */
  autoCriteria?: unknown;
  searchCriteria?: unknown;
  /**
   * 사입 출고 택배비(원) — 사입 상품을 내가 고객에게 보낼 때 드는 택배비. 사입·위탁 비교와 묶음 원가(lib/supplyCompare.ts bundleTable)에 쓴다.
   * 부재·무효값은 기본 3,000원. 0 ~ 100,000 정수.
   */
  outboundShippingFee: number;
  /** 승인 대기에 올릴 상품 수. 기본 25. 1~200 */
  shortlistLimit: number;
  /** 이 이익(원)보다 낮으면 승인 대기에 올리지 않고 탈락. 기본 1,000 */
  minProfitWon: number;
  /** 동일상품 최저 합계에서 내리는 폭(원). 기본 100 */
  undercutWon: number;
  /** 실판매가 확인 시각이 이 시간보다 오래되면 가격에 쓰지 않는다. 기본 24 */
  priceFreshHours: number;
  /** 숏리스트 최소마진율(0~1). 기대이익 원 하한과 함께 본다. 기본 0.1 */
  minMarginRate: number;
  /** auto = Ollama 후 Claude. agent = Ollama를 부르지 않고 Claude 또는 에이전트 대기 */
  llmProvider: "auto" | "agent";
}

/** 목표를 아직 정하지 않았을 때의 출발점. 화면은 "설정 전"임을 함께 표시한다. */
export const DEFAULT_TARGET = 10_000_000;
export const DEFAULT_SOURCING_SEEDS: string[] = [];
const LEGACY_LIMITED_DEFAULT_SEEDS = ["생활용품", "주방용품", "반려동물용품"];

function normalizedAdditionalSeeds(settings: Partial<Settings>): string[] {
  if (!Array.isArray(settings.sourcingSeeds)) return DEFAULT_SOURCING_SEEDS;
  const normalized = [...new Set(
    settings.sourcingSeeds
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter(Boolean),
  )].slice(0, 20);
  const isLegacyDefault =
    settings.sourcingScopeVersion !== 2 &&
    normalized.length === LEGACY_LIMITED_DEFAULT_SEEDS.length &&
    normalized.every((seed, index) => seed === LEGACY_LIMITED_DEFAULT_SEEDS[index]);
  return isLegacyDefault ? [] : normalized;
}

function normalizedFocus(j: Partial<Settings>): string[] {
  // 필드 부재(구버전 파일·신규 설치) = 16개 시장 전부. 빈 배열 = 사용자가 시장을 전부 끈 것.
  if (!Array.isArray(j.sourcingFocus)) return [...CURATED_MARKET_LABELS];
  return [...new Set(
    j.sourcingFocus
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean),
  )];
}

/**
 * 한 번의 수집에서 LLM 이 분류할 키워드 수.
 * 60 이던 동안 누적 분류가 504건에 그쳐 sourcing_fit 게이트가 5,917건 중 21건밖에 막지
 * 못했다(실측 2026-09-02). 검색 지문이 앞에서 이슈어를 쳐낸 뒤라 같은 예산의 실효가
 * 올라간 것을 반영해 상향한다. 로컬 LLM 이 느리면 설정에서 낮출 수 있다.
 */
export const DEFAULT_LLM_CLASSIFY_LIMIT = 300;

/** 광고 전환율 가정 기본값 — 네이버 쇼핑광고 업종 평균 목표 2~5% 의 하한 [통설]. */
export const DEFAULT_AD_CVR = 0.02;

/** 사입 출고 택배비 기본값 — 대표님 지정(2026-09-26). 설정 화면에서 바꾼다 */
export const DEFAULT_OUTBOUND_SHIPPING_FEE = 3_000;
export const OUTBOUND_SHIPPING_FEE_MAX = 100_000;

/** 승인 대기 기본 칸 수 — 하루 20~30건 중 가운데 */
export const DEFAULT_SHORTLIST_LIMIT = 25;
export const DEFAULT_MIN_PROFIT_WON = 1_000;
export const DEFAULT_UNDERCUT_WON = 100;
export const DEFAULT_PRICE_FRESH_HOURS = 24;
export const DEFAULT_MIN_MARGIN_RATE = 0.1;
export const DEFAULT_LLM_PROVIDER = "auto" as const;

/** 0 ~ 100,000 정수만 값으로 본다. 0 은 "택배비 없음"이라는 사람의 선택이라 기본값으로 바꾸지 않는다 */
function isOutboundShippingFee(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= OUTBOUND_SHIPPING_FEE_MAX;
}

function normalizedClassifyLimit(j: Partial<Settings>): number {
  const value = Number(j.llmClassifyLimit);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_LLM_CLASSIFY_LIMIT;
  return Math.min(1_000, Math.round(value));
}

function normalizedAdCvr(j: Partial<Settings>): number {
  const value = Number(j.adCvr);
  if (!Number.isFinite(value) || value <= 0 || value > 1) return DEFAULT_AD_CVR;
  return value;
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function normalizedDeskPolicy(j: Partial<Settings>): Pick<Settings, "shortlistLimit" | "minProfitWon" | "undercutWon" | "priceFreshHours" | "minMarginRate" | "llmProvider"> {
  const rate = Number(j.minMarginRate);
  return {
    shortlistLimit: intIn(j.shortlistLimit, 1, 200, DEFAULT_SHORTLIST_LIMIT),
    minProfitWon: intIn(j.minProfitWon, 0, 10_000_000, DEFAULT_MIN_PROFIT_WON),
    undercutWon: intIn(j.undercutWon, 0, 1_000_000, DEFAULT_UNDERCUT_WON),
    priceFreshHours: intIn(j.priceFreshHours, 1, 24 * 14, DEFAULT_PRICE_FRESH_HOURS),
    minMarginRate: Number.isFinite(rate) && rate >= 0 && rate < 1 ? rate : DEFAULT_MIN_MARGIN_RATE,
    llmProvider: j.llmProvider === "agent" ? "agent" : DEFAULT_LLM_PROVIDER,
  };
}

export function readSettings(): Settings {
  try {
    const raw = fs.readFileSync(FILE(), "utf-8");
    const j = JSON.parse(raw) as Partial<Settings>;
    const t = Number(j.monthlyTarget);
    return {
      monthlyTarget: Number.isFinite(t) && t > 0 ? Math.round(t) : DEFAULT_TARGET,
      updatedAt: typeof j.updatedAt === "string" ? j.updatedAt : null,
      sourcingSeeds: normalizedAdditionalSeeds(j),
      sourcingScopeVersion: 2,
      sourcingFocus: normalizedFocus(j),
      llmClassifyLimit: normalizedClassifyLimit(j),
      adCvr: normalizedAdCvr(j),
      // 🔴 여기 안 적으면 저장은 되는데 되읽을 때 사라진다. readSettings 는 아는 필드만
      //    골라 새 객체를 만들기 때문이다 — 실사고(2026-09-02): 조건을 저장하고 새로고침하면
      //    기본값으로 돌아갔다. 필드를 늘릴 때 **쓰기와 읽기를 같이** 고쳐야 한다.
      autoCriteria: j.autoCriteria,
      searchCriteria: j.searchCriteria,
      outboundShippingFee: isOutboundShippingFee(j.outboundShippingFee) ? j.outboundShippingFee : DEFAULT_OUTBOUND_SHIPPING_FEE,
      ...normalizedDeskPolicy(j),
    };
  } catch {
    // 파일이 없거나 깨졌다 — 기본값으로 가되 updatedAt=null 로 "미설정"임을 알린다
    return {
      monthlyTarget: DEFAULT_TARGET,
      updatedAt: null,
      sourcingSeeds: DEFAULT_SOURCING_SEEDS,
      sourcingScopeVersion: 2,
      sourcingFocus: [...CURATED_MARKET_LABELS],
      llmClassifyLimit: DEFAULT_LLM_CLASSIFY_LIMIT,
      adCvr: DEFAULT_AD_CVR,
      outboundShippingFee: DEFAULT_OUTBOUND_SHIPPING_FEE,
      ...normalizedDeskPolicy({}),
    };
  }
}

export function writeSettings(monthlyTarget: number): Settings {
  const current = readSettings();
  const next: Settings = {
    ...current,
    monthlyTarget: Math.round(monthlyTarget),
    updatedAt: new Date().toISOString(),
  };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

export function writeSourcingSeeds(seeds: string[]): Settings {
  const normalized = [...new Set(seeds.map((x) => x.trim()).filter(Boolean))].slice(0, 20);
  const current = readSettings();
  const next: Settings = {
    ...current,
    sourcingSeeds: normalized,
  };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

/**
 * 켜진 수집 시장 저장 — 빈 배열은 "시장을 전부 끔"이라는 명시적 선택이다.
 * 라벨 검증(CURATED_MARKETS 정확 일치)은 호출부(app/api/settings)가 한다.
 */
export function writeSourcingFocus(focus: string[]): Settings {
  const normalized = [...new Set(focus.map((x) => x.trim()).filter(Boolean))];
  const current = readSettings();
  const next: Settings = {
    ...current,
    sourcingFocus: normalized,
  };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

/**
 * LLM 분류 상한 저장.
 * 🔴 이 함수가 없던 동안 settings.json 에 굳은 값(60)을 바꿀 방법이 아예 없었다 —
 *    코드 기본값을 300 으로 올려도 파일 값이 우선하므로 무의미했다(실측 2026-09-02).
 */
export function writeLlmClassifyLimit(limit: number): Settings {
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error("분류 상한은 1 이상이어야 합니다");
  }
  const current = readSettings();
  const next: Settings = { ...current, llmClassifyLimit: Math.min(1_000, Math.round(limit)) };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

/** 광고 전환율 가정 저장 — 화면에서 [가정]으로 표시되는 값이다(설계 A6). */
export function writeAdCvr(cvr: number): Settings {
  if (!Number.isFinite(cvr) || cvr <= 0 || cvr > 1) {
    throw new Error("전환율은 0보다 크고 1 이하인 값이어야 합니다");
  }
  const current = readSettings();
  const next: Settings = { ...current, adCvr: cvr };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

/** 사입 출고 택배비 저장 — 0 ~ 100,000 정수(범위 밖은 던진다. 화면 문구 검증은 app/api/v2/_lib/settings.ts parseOutboundShippingFee) */
export function writeOutboundShippingFee(fee: number): Settings {
  if (!isOutboundShippingFee(fee)) {
    throw new Error(`출고 택배비는 0 ~ ${OUTBOUND_SHIPPING_FEE_MAX.toLocaleString("ko-KR")}원 정수여야 합니다`);
  }
  const current = readSettings();
  const next: Settings = { ...current, outboundShippingFee: fee };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

export type DeskPolicyPatch = Partial<Pick<Settings, "shortlistLimit" | "minProfitWon" | "undercutWon" | "priceFreshHours" | "minMarginRate" | "llmProvider">>;

/** 보낸 칸만 검사한다. 빠지면 그대로 두고, 범위 밖이면 거절한다 */
export function parseDeskPolicy(raw: unknown): { ok: true; value: DeskPolicyPatch } | { ok: false; reason: string } {
  if (typeof raw !== "object" || raw == null || Array.isArray(raw)) return { ok: false, reason: "JSON 객체 본문이 필요합니다" };
  const o = raw as Record<string, unknown>;
  const value: DeskPolicyPatch = {};
  const integer = (key: keyof DeskPolicyPatch, min: number, max: number, label: string): string | null => {
    if (o[key] === undefined) return null;
    const n = o[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) return `${label}은 ${min.toLocaleString("ko-KR")}~${max.toLocaleString("ko-KR")} 정수여야 합니다`;
    (value as Record<string, number>)[key] = n;
    return null;
  };
  const bad = integer("shortlistLimit", 1, 200, "승인 대기 수")
    ?? integer("minProfitWon", 0, 10_000_000, "최소 이익")
    ?? integer("undercutWon", 0, 1_000_000, "내리는 폭")
    ?? integer("priceFreshHours", 1, 24 * 14, "가격 유효 시간");
  if (bad) return { ok: false, reason: bad };
  if (o.minMarginRate !== undefined) {
    const rate = o.minMarginRate;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate >= 1) return { ok: false, reason: "최소마진율은 0 이상 1 미만이어야 합니다" };
    value.minMarginRate = rate;
  }
  if (o.llmProvider !== undefined) {
    if (o.llmProvider !== "auto" && o.llmProvider !== "agent") return { ok: false, reason: "llmProvider 는 auto 또는 agent 여야 합니다" };
    value.llmProvider = o.llmProvider;
  }
  if (!Object.keys(value).length) return { ok: false, reason: "바꿀 칸이 없습니다 — shortlistLimit · minProfitWon · undercutWon · priceFreshHours · minMarginRate · llmProvider" };
  return { ok: true, value };
}

/** 승인 대기 칸 수·최소이익·가격 창·LLM 경로 */
export function writeDeskPolicy(patch: DeskPolicyPatch): Settings {
  const current = readSettings();
  const next: Settings = { ...current, ...normalizedDeskPolicy({ ...current, ...patch }) };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return next;
}

/** 소싱 조건 저장 — which 로 자동/검색을 가른다. */
export function writeCriteria(which: "auto" | "search", criteria: unknown): Settings {
  const current = readSettings();
  const next: Settings =
    which === "auto" ? { ...current, autoCriteria: criteria } : { ...current, searchCriteria: criteria };
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}
`, "utf-8");
  return next;
}
