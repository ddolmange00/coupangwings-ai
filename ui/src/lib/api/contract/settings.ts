/**
 * S14 설정 › 연결·키 — Node 어댑터(`app/api/v2/settings/**`). 🔴 주인 전용 — Rust 게이트웨이가 /api/v2/settings 를 owner 아니면 403(읽기도).
 *   #58  GET  /api/v2/settings           연결 키 상태("설정됨 · N자"만) · 로컬 AI · 시장가 공급자 · 기준값 · 목표 · 선행 조건 부족 · 데이터 경로(C-9)
 *   #59  PUT  /api/v2/settings/keys      새 키 값 저장(허용 키만 · 빈칸은 그대로 둠) → #58 모양. 🔴 값은 응답·기록 어디에도 없다(키 이름만 기록)
 *   #59b PUT  /api/v2/settings/target    이번 달 목표 매출
 *   #59c PUT  /api/v2/settings/outbound-shipping  사입 출고 택배비(사입 상품을 고객에게 보내는 택배비 — 사입·위탁 비교·묶음 원가)
 *   #60  POST /api/v2/settings/check     연결 진단(쿠팡 · 네이버 검색광고 · 시장가 체인 · AI — 사유 원문). 외부 호출이라 버튼으로만
 *
 * 원본: app/settings/page.tsx(KEYS · MARKET_FIELDS · LOCAL_FIELDS · 기준값 표) · lib/env.ts masked · app/api/config · app/api/settings.
 */
import type { Res } from "./common";

export interface KeyField {
  key: string;
  label: string;
  /** 비밀 값 — 입력 칸이 password */
  secret: boolean;
  /** "설정됨 · N자" 또는 null(미설정). 🔴 값의 어떤 조각도 싣지 않는다 */
  state: string | null;
  /** 이 키가 없으면 막히는 화면 수(lib/nav.ts requires 에서 파생) */
  blocks: number;
}

export interface KeyGroup {
  id: "coupang" | "naver" | "supply" | "market" | "ai";
  title: string;
  note: string;
  fields: KeyField[];
}

export interface SettingsBody {
  groups: KeyGroup[];
  ai: { available: boolean; provider: "ollama" | "anthropic" | "none"; model: string | null; reason: string | null };
  /** Bright Data 월 한도 — 설정됐을 때만 */
  brightData: { configured: boolean; remaining: number; perDay: number; daysLeft: number };
  rates: { categoryFee: number; paymentFee: number; vat: number; effective: number; monthlyServiceFee: number };
  target: { monthlyTarget: number; isSet: boolean; updatedAt: string | null; min: number; max: number };
  /** 사입 출고 택배비(원) — 사입 상품을 내가 고객에게 보낼 때 드는 택배비. 저장값이 없으면 defaultFee(3,000). min~max 정수 */
  outboundShipping: { fee: number; defaultFee: number; min: number; max: number };
  /** 선행 조건 부족 — 없는 키와 그 때문에 막힌 화면 */
  missing: { key: string; label: string; pages: string[] }[];
  /** 주인에게만 — 데이터 폴더·설정 파일 경로 */
  paths: { dataDir: string; configFile: string };
}

export type SettingsRes = Res<SettingsBody>;

export interface KeysReq {
  /** 키 → 새 값. 빈 문자열은 무시(지우려면 clear 에) */
  values: Record<string, string>;
  /** 지울 키 */
  clear?: string[];
}

export interface TargetReq {
  monthlyTarget: number;
}

export interface OutboundShippingReq {
  outboundShippingFee: number;
}

export interface CheckRow {
  id: "coupang" | "naver" | "market" | "ai";
  label: string;
  /** true 연결됨 · false 실패 · null 설정 없음(부르지 않음) */
  ok: boolean | null;
  detail: string;
  ms: number | null;
}

export type CheckRes = Res<{ rows: CheckRow[] }>;
