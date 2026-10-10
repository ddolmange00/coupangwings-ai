import type { KeyGroup, KeysReq } from "@/ui/src/lib/api/contract/settings";
import { EDITABLE_ENV_KEYS, type EditableEnvKey } from "../../../../lib/env.ts";
import { OUTBOUND_SHIPPING_FEE_MAX } from "../../../../lib/settings.ts";

/**
 * S14 연결·키 #58·#59 모양 — 순수 함수(시험 대상). 🔴 값은 받기만 하고 돌려주지 않는다 — 상태는 masked(key)("설정됨 · N자")만.
 */

type Spec = { key: EditableEnvKey; label: string; secret: boolean };

export const GROUPS: readonly { id: KeyGroup["id"]; title: string; note: string; fields: readonly Spec[] }[] = [
  {
    id: "coupang",
    title: "쿠팡 Open API",
    note: "업체코드가 없으면 주문·문의·내 상품·성과가 비어 있습니다.",
    fields: [
      { key: "COUPANG_ACCESS_KEY", label: "Access Key", secret: true },
      { key: "COUPANG_SECRET_KEY", label: "Secret Key", secret: true },
      { key: "COUPANG_VENDOR_ID", label: "업체코드(vendorId)", secret: false },
      { key: "COUPANG_VENDOR_USER_ID", label: "사용자 ID", secret: false },
    ],
  },
  {
    id: "naver",
    title: "네이버",
    note: "검색광고 = 검색량·광고 깊이(수집의 뿌리) · API HUB = 검색·유행·쇼핑인사이트 · 파파고 = 번역(별도 앱).",
    fields: [
      { key: "NAVER_AD_CUSTOMER_ID", label: "검색광고 CUSTOMER_ID", secret: false },
      { key: "NAVER_AD_API_KEY", label: "검색광고 API Key", secret: true },
      { key: "NAVER_AD_SECRET_KEY", label: "검색광고 Secret Key", secret: true },
      { key: "NAVER_SEARCH_CLIENT_ID", label: "API HUB Client ID", secret: false },
      { key: "NAVER_SEARCH_CLIENT_SECRET", label: "API HUB Client Secret", secret: true },
      { key: "NCP_APIGW_API_KEY_ID", label: "구 API HUB Client ID(선택)", secret: false },
      { key: "NCP_APIGW_API_KEY", label: "구 API HUB Client Secret(선택)", secret: true },
      { key: "PAPAGO_CLIENT_ID", label: "파파고 Client ID", secret: false },
      { key: "PAPAGO_CLIENT_SECRET", label: "파파고 Client Secret", secret: true },
    ],
  },
  {
    id: "supply",
    title: "공급·해외",
    note: "도매꾹 = 도매 매물·상세 · Exa = 해외 교차 확인(유료 검색) · KIPRIS = 특허청 상표 검색(무료 · plus.kipris.or.kr 가입 후 '상표' 서비스 신청 · 없으면 상표 판독은 사전·사진만).",
    fields: [
      { key: "DOMEGGOOK_API_KEY", label: "도매꾹 API Key", secret: true },
      { key: "EXA_API_KEY", label: "Exa API Key", secret: true },
      { key: "KIPRIS_SERVICE_KEY", label: "KIPRIS 상표 검색 키(선택)", secret: true },
    ],
  },
  {
    id: "market",
    title: "시장가 공급자",
    note: "앞 공급자가 미설정·오류·표본 3건 미만이면 다음으로 넘어갑니다(Bright Data → SerpApi → 다나와). Bright Data 는 월 5,000회에서 멈춥니다.",
    fields: [
      { key: "BRIGHTDATA_API_KEY", label: "Bright Data API Key", secret: true },
      { key: "BRIGHTDATA_SERP_ZONE", label: "Bright Data SERP zone", secret: false },
      { key: "SERPAPI_API_KEY", label: "SerpApi API Key", secret: true },
    ],
  },
  {
    id: "ai",
    title: "AI",
    note: "로컬(Ollama)이 먼저, 안 되면 Claude 로 넘어갑니다.",
    fields: [
      { key: "OLLAMA_BASE_URL", label: "Ollama 주소", secret: false },
      { key: "OLLAMA_MODEL", label: "상담·분류 모델", secret: false },
      { key: "OLLAMA_VISION_MODEL", label: "이미지 분석 모델", secret: false },
      { key: "ANTHROPIC_API_KEY", label: "Claude API Key(폴백)", secret: true },
      { key: "ANTHROPIC_MODEL", label: "Claude 모델", secret: false },
    ],
  },
];

export const KEY_LABEL: ReadonlyMap<string, string> = new Map(GROUPS.flatMap((g) => g.fields.map((f) => [f.key, `${g.title} ${f.label}`] as const)));

export function groupsOf(state: (key: string) => string | null, blocks: (key: string) => number): KeyGroup[] {
  return GROUPS.map((g) => ({ id: g.id, title: g.title, note: g.note, fields: g.fields.map((f) => ({ key: f.key, label: f.label, secret: f.secret, state: state(f.key), blocks: blocks(f.key) })) }));
}

const MAX_LEN = 2_000;

/**
 * #59 본문 — 허용 키만 · 빈칸은 무시 · 줄바꿈·제어문자 거절 · 지우기는 clear 로만.
 * 🔴 모르는 키를 조용히 버리지 않는다(오타면 사람이 "저장했다"고 믿는다) — 거절하고 이름을 말한다.
 */
export function parseKeys(body: unknown): { ok: true; values: Partial<Record<EditableEnvKey, string>>; clear: EditableEnvKey[] } | { ok: false; reason: string } {
  if (!body || typeof body !== "object") return { ok: false, reason: "JSON 본문이 필요합니다" };
  const b = body as Partial<KeysReq>;
  const allowed = new Set<string>(EDITABLE_ENV_KEYS);
  const values: Partial<Record<EditableEnvKey, string>> = {};
  for (const [k, v] of Object.entries(b.values ?? {})) {
    if (!allowed.has(k)) return { ok: false, reason: `바꿀 수 없는 키입니다 — ${k}` };
    if (typeof v !== "string") return { ok: false, reason: `${KEY_LABEL.get(k) ?? k} 값은 글자여야 합니다` };
    const t = v.trim();
    if (!t) continue;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(t)) return { ok: false, reason: `${KEY_LABEL.get(k) ?? k} 에 줄바꿈·제어문자가 있습니다 — 한 줄 값만 넣으십시오` };
    if (t.length > MAX_LEN) return { ok: false, reason: `${KEY_LABEL.get(k) ?? k} 값이 너무 깁니다` };
    values[k as EditableEnvKey] = t;
  }
  const clear: EditableEnvKey[] = [];
  for (const k of b.clear ?? []) {
    if (typeof k !== "string" || !allowed.has(k)) return { ok: false, reason: `지울 수 없는 키입니다 — ${String(k)}` };
    if (k in values) return { ok: false, reason: `${KEY_LABEL.get(k) ?? k} 를 넣으면서 지울 수는 없습니다` };
    clear.push(k as EditableEnvKey);
  }
  if (Object.keys(values).length === 0 && clear.length === 0) return { ok: false, reason: "바꿀 값이 없습니다 — 빈칸은 지금 값을 그대로 둡니다" };
  return { ok: true, values, clear };
}

/** 사입 출고 택배비 — 0 ~ OUTBOUND_SHIPPING_FEE_MAX 정수(lib/settings.ts 와 같은 한도). "3,000원" 표기도 받는다 */
export function parseOutboundShippingFee(raw: unknown): { ok: true; value: number } | { ok: false; reason: string } {
  const n = typeof raw === "string" ? Number(raw.replace(/[,\s원]/g, "")) : typeof raw === "number" ? raw : Number.NaN;
  if (typeof raw === "string" && !raw.trim()) return { ok: false, reason: "숫자를 입력하십시오" };
  if (!Number.isFinite(n)) return { ok: false, reason: "숫자를 입력하십시오" };
  if (!Number.isInteger(n)) return { ok: false, reason: "원 단위 정수로 입력하십시오" };
  if (n < 0 || n > OUTBOUND_SHIPPING_FEE_MAX) return { ok: false, reason: `0원 ~ ${OUTBOUND_SHIPPING_FEE_MAX.toLocaleString("ko-KR")}원 사이여야 합니다` };
  return { ok: true, value: n };
}

export const TARGET_MIN = 100_000;
export const TARGET_MAX = 10_000_000_000;

export function parseTarget(raw: unknown): { ok: true; value: number } | { ok: false; reason: string } {
  const n = typeof raw === "string" ? Number(raw.replace(/[,\s원]/g, "")) : Number(raw);
  if (!Number.isFinite(n)) return { ok: false, reason: "숫자를 입력하십시오" };
  if (n < TARGET_MIN || n > TARGET_MAX) return { ok: false, reason: `${TARGET_MIN.toLocaleString("ko-KR")}원 ~ ${TARGET_MAX.toLocaleString("ko-KR")}원 사이여야 합니다` };
  return { ok: true, value: Math.round(n) };
}
