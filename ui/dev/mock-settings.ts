import type { CheckRes, SettingsRes } from "../src/lib/api/contract/settings.ts";

/** 가짜 S14 연결·키(dev:mock 전용) — 🔴 값은 저장만 하고 "설정됨 · N자"로만 돌려준다 */
const now = () => new Date().toISOString();
const store = new Map<string, string>([["COUPANG_ACCESS_KEY", "a".repeat(36)], ["COUPANG_SECRET_KEY", "s".repeat(40)], ["NAVER_AD_API_KEY", "n".repeat(64)], ["NAVER_AD_SECRET_KEY", "x".repeat(40)], ["NAVER_AD_CUSTOMER_ID", "1234567"], ["DOMEGGOOK_API_KEY", "d".repeat(32)], ["OLLAMA_BASE_URL", "http://127.0.0.1:11434"], ["OLLAMA_MODEL", "qwen3:14b"]]);
let target = { monthlyTarget: 10_000_000, updatedAt: null as string | null };
let outboundShippingFee = 3000;
const G: { id: "coupang" | "naver" | "supply" | "market" | "ai"; title: string; note: string; fields: [string, string, boolean][] }[] = [
  { id: "coupang", title: "쿠팡 Open API", note: "업체코드가 없으면 주문·문의·내 상품·성과가 비어 있습니다.", fields: [["COUPANG_ACCESS_KEY", "Access Key", true], ["COUPANG_SECRET_KEY", "Secret Key", true], ["COUPANG_VENDOR_ID", "업체코드(vendorId)", false], ["COUPANG_VENDOR_USER_ID", "사용자 ID", false]] },
  { id: "naver", title: "네이버", note: "검색광고 = 검색량·광고 깊이 · API HUB = 검색·유행·쇼핑인사이트 · 파파고 = 번역.", fields: [["NAVER_AD_CUSTOMER_ID", "검색광고 CUSTOMER_ID", false], ["NAVER_AD_API_KEY", "검색광고 API Key", true], ["NAVER_AD_SECRET_KEY", "검색광고 Secret Key", true], ["NAVER_SEARCH_CLIENT_ID", "API HUB Client ID", false], ["NAVER_SEARCH_CLIENT_SECRET", "API HUB Client Secret", true]] },
  { id: "supply", title: "공급·해외", note: "도매꾹 = 도매 매물·상세 · Exa = 해외 교차 확인(유료 검색).", fields: [["DOMEGGOOK_API_KEY", "도매꾹 API Key", true], ["EXA_API_KEY", "Exa API Key", true]] },
  { id: "market", title: "시장가 공급자", note: "Bright Data → SerpApi → 다나와 순서.", fields: [["BRIGHTDATA_API_KEY", "Bright Data API Key", true], ["BRIGHTDATA_SERP_ZONE", "Bright Data SERP zone", false], ["SERPAPI_API_KEY", "SerpApi API Key", true]] },
  { id: "ai", title: "AI", note: "로컬(Ollama)이 먼저, 안 되면 Claude.", fields: [["OLLAMA_BASE_URL", "Ollama 주소", false], ["OLLAMA_MODEL", "상담·분류 모델", false], ["OLLAMA_VISION_MODEL", "이미지 분석 모델", false], ["ANTHROPIC_API_KEY", "Claude API Key(폴백)", true]] },
];
function body(): SettingsRes {
  const state = (k: string) => (store.get(k) ? `설정됨 · ${store.get(k)?.length}자` : null);
  return {
    ok: true, asOf: now(),
    groups: G.map((g) => ({ id: g.id, title: g.title, note: g.note, fields: g.fields.map(([key, label, secret]) => ({ key, label, secret, state: state(key), blocks: key === "COUPANG_VENDOR_ID" ? 6 : 0 })) })),
    ai: { available: true, provider: "ollama", model: "qwen3:14b", reason: null },
    brightData: { configured: store.has("BRIGHTDATA_API_KEY"), remaining: 4210, perDay: 140, daysLeft: 7 },
    rates: { categoryFee: 0.109, paymentFee: 0.029, vat: 0.1, effective: 0.1518, monthlyServiceFee: 55000 },
    target: { ...target, isSet: target.updatedAt !== null, min: 100000, max: 10_000_000_000 },
    outboundShipping: { fee: outboundShippingFee, defaultFee: 3000, min: 0, max: 100_000 },
    missing: store.has("COUPANG_VENDOR_ID") ? [] : [{ key: "COUPANG_VENDOR_ID", label: "쿠팡 Open API 업체코드(vendorId)", pages: ["주문·배송", "문의·반품", "내 상품", "수익·정산", "세금", "운영 원장"] }],
    paths: { dataDir: "C:/Users/ddolm/AppData/Roaming/kaibra/data", configFile: "C:/Users/ddolm/AppData/Roaming/kaibra/.env" },
  };
}
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
function logs(url: URL) {
  const who = url.searchParams.get("who");
  const kind = url.searchParams.get("kind");
  const pick = <T extends { who: string; kind: string }>(rows: T[]) => rows.filter((r) => (!who || r.who === who) && (!kind || r.kind === kind));
  return {
    account: pick([
      { at: ago(0.5), who: "민수", role: "partner" as const, kind: "login" as const, action: "로그인", target: "", ip: "121.134.**.** · 서울(추정)" },
      { at: ago(26), who: "대표", role: "owner" as const, kind: "account" as const, action: "가입 승인", target: "민수", ip: "Tailscale" },
      { at: ago(27), who: "민수", role: "partner" as const, kind: "login" as const, action: "로그인 실패", target: "", ip: "121.134.**.** · 서울(추정)" },
    ]),
    work: pick([
      { at: ago(0.3), who: "민수", role: null, kind: "coupang" as const, action: "송장 등록", target: "1001", ip: "", result: "ok" as const, detail: null },
      { at: ago(0.4), who: "민수", role: null, kind: "decision" as const, action: "초안 승인", target: "supply:5000@2026-09-20", ip: "", detail: null },
      { at: ago(2), who: "대표", role: null, kind: "coupang" as const, action: "판매가 변경 실패", target: "8800001", ip: "", result: "fail" as const, detail: "HTTP 400 — 가격을 50% 넘게 바꿀 수 없습니다" },
      { at: ago(3), who: "대표", role: null, kind: "coupang" as const, action: "주문 승인(상품준비중)", target: "5003", ip: "", result: "attempt" as const, detail: "결과 기록 없음 — 쿠팡에서 실제로 됐는지 확인하십시오" },
      { at: ago(5), who: "대표", role: null, kind: "work" as const, action: "소싱 조건 저장", target: "auto", ip: "", detail: "자동 추출 조건" },
    ]),
  };
}

export function handleSettings(method: string, url: URL, raw: string, role: string): { status: number; body: unknown } | null {
  const p = url.pathname;
  if (p === "/api/v2/activity" || p === "/api/v2/activity/work") {
    if (role !== "owner") return { status: 403, body: { ok: false, reason: "대표님(주인) 전용입니다" } };
    const l = logs(url);
    return p === "/api/v2/activity" ? { status: 200, body: { ok: true, asOf: now(), rows: l.account } } : { status: 200, body: { ok: true, asOf: now(), rows: l.work, issues: [] } };
  }
  if (!p.startsWith("/api/v2/settings")) return null;
  if (role !== "owner") return { status: 403, body: { ok: false, reason: "대표님(주인) 전용입니다 — 설정·작업 기록·계정 관리는 동업자 계정으로 열 수 없습니다" } };
  if (method === "GET" && p === "/api/v2/settings") return { status: 200, body: body() };
  if (method === "PUT" && p === "/api/v2/settings/keys") {
    const b = JSON.parse(raw) as { values?: Record<string, string>; clear?: string[] };
    for (const [k, v] of Object.entries(b.values ?? {})) if (v.trim()) store.set(k, v.trim());
    for (const k of b.clear ?? []) store.delete(k);
    return { status: 200, body: body() };
  }
  if (method === "PUT" && p === "/api/v2/settings/target") {
    const n = Number((JSON.parse(raw) as { monthlyTarget: number }).monthlyTarget);
    if (!Number.isFinite(n) || n < 100000) return { status: 400, body: { ok: false, reason: "100,000원 ~ 10,000,000,000원 사이여야 합니다" } };
    target = { monthlyTarget: n, updatedAt: now() };
    return { status: 200, body: body() };
  }
  if (method === "PUT" && p === "/api/v2/settings/outbound-shipping") {
    const n = Number((JSON.parse(raw) as { outboundShippingFee: number }).outboundShippingFee);
    if (!Number.isInteger(n) || n < 0 || n > 100_000) return { status: 400, body: { ok: false, reason: "0원 ~ 100,000원 사이여야 합니다" } };
    outboundShippingFee = n;
    return { status: 200, body: body() };
  }
  if (p === "/api/v2/settings/desk") {
    if (method === "GET") {
      return { status: 200, body: { ok: true, asOf: now(), shortlistLimit: 25, minProfitWon: 1000, undercutWon: 100, priceFreshHours: 24, minMarginRate: 0.1, llmProvider: "auto" } };
    }
    if (method === "PUT") return { status: 200, body: { ok: true, asOf: now(), ...(JSON.parse(raw) as object), shortlistLimit: 25, minProfitWon: 1000, undercutWon: 100, priceFreshHours: 24, minMarginRate: 0.1, llmProvider: "auto" } };
  }
  if (method === "POST" && p === "/api/v2/settings/check") {
    const res: CheckRes = { ok: true, asOf: now(), rows: [
      { id: "coupang", label: "쿠팡", ok: store.has("COUPANG_VENDOR_ID"), detail: store.has("COUPANG_VENDOR_ID") ? "연결됨 · 등록 브랜드 3건" : "HTTP 401 — vendorId 가 없습니다(업체코드 미설정)", ms: 412 },
      { id: "naver", label: "네이버 검색광고", ok: true, detail: "연결됨 · 연관 키워드 312개", ms: 688 },
      { id: "market", label: "시장가 체인", ok: null, detail: "순서 — 다나와(키 없음) · 호출하지 않고 설정만 확인했습니다(유료 호출)", ms: null },
      { id: "ai", label: "AI", ok: true, detail: "로컬 · qwen3:14b", ms: 31 },
    ] };
    return { status: 200, body: res };
  }
  return null;
}
