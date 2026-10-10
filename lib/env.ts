import fs from "node:fs";
import path from "node:path";
import { configFilePath } from "./paths.ts";

/** 개발 저장소 또는 설치 앱의 사용자 설정 폴더에서 .env를 읽는다. 값은 로그로 출력하지 않는다. */
let cache: Record<string, string> | null = null;
let cachedMtime = 0;

export function env(): Record<string, string> {
  const file = configFilePath();

  // ⚠️ 무조건 캐시하면 .env 를 고쳐도 앱을 껐다 켜야 반영된다(실측 버그).
  //    파일 수정시각이 바뀌면 다시 읽는다.
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    /* 파일이 없으면 mtime 0 */
  }
  if (cache && mtime === cachedMtime) return cache;
  cachedMtime = mtime;

  const out: Record<string, string> = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const i = t.indexOf("=");
      out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
  }
  // 프로세스 환경변수가 있으면 우선.
  // 🔴 .env 에 **라인이 아예 없는** 키도 process.env 에서 받아야 한다. 예전에는
  //    Object.keys(out) 만 돌아 .env 에 없는 키(ANTHROPIC_API_KEY 등)가 프로세스
  //    환경으로 들어와도 영원히 "미설정"으로 보였다(적대 검수 B-6).
  for (const k of KNOWN_KEYS) {
    const v = process.env[k];
    if (v) out[k] = v;
  }
  for (const k of Object.keys(out)) {
    const v = process.env[k];
    if (v) out[k] = v;
  }
  cache = out;
  return out;
}

/**
 * 화면이 존재 여부를 묻는 키 목록.
 * process.env 는 열거는 되지만 수백 개라 전부 담지 않는다 — 이 앱이 쓰는 것만 본다.
 * 새 키를 쓰기 시작하면 여기에 추가한다(안 하면 .env 없이 env 변수만으로는 안 잡힌다).
 */
const KNOWN_KEYS = [
  "COUPANG_ACCESS_KEY",
  "COUPANG_SECRET_KEY",
  "COUPANG_VENDOR_ID",
  "COUPANG_VENDOR_USER_ID",
  "NAVER_AD_API_KEY",
  "NAVER_AD_SECRET_KEY",
  "NAVER_AD_CUSTOMER_ID",
  // 네이버 클라우드 API HUB — 검색·검색어트렌드·쇼핑인사이트를 한 앱이 모두 커버한다.
  // NAVER_SEARCH_* 가 우선이고 NCP_APIGW_* 는 검색 권한이 없는 구 앱용 폴백이다
  // (해석 순서는 lib/naverApiHub.ts apiHubCredentials 하나가 소유한다).
  "NAVER_SEARCH_CLIENT_ID",
  "NAVER_SEARCH_CLIENT_SECRET",
  "NCP_APIGW_API_KEY_ID",
  "NCP_APIGW_API_KEY",
  // 파파고 번역 — API HUB 와 **별도 앱**이다. 실측(2026-09-02): 검색용 NCP_APIGW 키로는
  // 미구독(210)이었고, 파파고 전용 앱 키로만 200 이 온다.
  "PAPAGO_CLIENT_ID",
  "PAPAGO_CLIENT_SECRET",
  "BRIGHTDATA_API_KEY",
  "BRIGHTDATA_SERP_ZONE",
  "SERPAPI_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "DOMEGGOOK_API_KEY",
  "EXA_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "OLLAMA_VISION_MODEL",
  // 소싱 절대 이익 하한(원) — lib/sourcingRun.ts minAbsProfitKrw. 없으면 기본 1,000원.
  "SOURCING_MIN_PROFIT_KRW",
  // KIPRIS Plus 상표 검색 키(선택) — lib/kipris.ts. 없으면 상표 판독은 사전·사진만 본다(부르지 않는다).
  "KIPRIS_SERVICE_KEY",
] as const;

export const EDITABLE_ENV_KEYS = [
  "COUPANG_ACCESS_KEY",
  "COUPANG_SECRET_KEY",
  "COUPANG_VENDOR_ID",
  "COUPANG_VENDOR_USER_ID",
  "NAVER_AD_CUSTOMER_ID",
  "NAVER_AD_API_KEY",
  "NAVER_AD_SECRET_KEY",
  "NAVER_SEARCH_CLIENT_ID",
  "NAVER_SEARCH_CLIENT_SECRET",
  "NCP_APIGW_API_KEY_ID",
  "NCP_APIGW_API_KEY",
  "PAPAGO_CLIENT_ID",
  "PAPAGO_CLIENT_SECRET",
  "BRIGHTDATA_API_KEY",
  "BRIGHTDATA_SERP_ZONE",
  "SERPAPI_API_KEY",
  "DOMEGGOOK_API_KEY",
  "EXA_API_KEY",
  "KIPRIS_SERVICE_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "OLLAMA_VISION_MODEL",
] as const;

export type EditableEnvKey = (typeof EDITABLE_ENV_KEYS)[number];

/**
 * 설정 화면 전용 .env 갱신. 허용 키만 받고 기존 주석/알 수 없는 키는 보존한다.
 * 임시 파일에 쓴 뒤 교체해 중간 상태의 파일을 읽는 일을 막는다.
 */
export function writeEnvValues(values: Partial<Record<EditableEnvKey, string>>): void {
  const file = configFilePath();
  const allowed = new Set<string>(EDITABLE_ENV_KEYS);
  const clean = Object.fromEntries(
    Object.entries(values)
      .filter(([key]) => allowed.has(key))
      .map(([key, value]) => [key, String(value ?? "").replace(/[\r\n]/g, "").trim()]),
  );
  if (Object.keys(clean).length === 0) return;

  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf-8").split(/\r?\n/) : [];
  const seen = new Set<string>();
  const next = existing.map((line) => {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    const key = match?.[1];
    if (!key || !(key in clean)) return line;
    seen.add(key);
    return `${key}=${clean[key]}`;
  });
  for (const [key, value] of Object.entries(clean)) {
    if (!seen.has(key)) next.push(`${key}=${value}`);
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${next.join("\n").replace(/\n+$/g, "")}\n`, "utf-8");
  try {
    fs.chmodSync(temp, 0o600);
  } catch {
    // Windows ACL은 chmod 의미가 제한적이다. 사용자 데이터 폴더 경계에 의존한다.
  }
  fs.renameSync(temp, file);
  cache = null;
  cachedMtime = 0;
}

export function has(key: string): boolean {
  return Boolean(env()[key]);
}

/**
 * 설정 상태 — 진단·설정 화면용. **값의 어떤 조각도 반환하지 않는다.**
 * 🔴 예전에는 앞 4자·뒤 4자를 붙여 돌려줬다. 링크로 둘이 같이 쓰는 화면에서 그 8자가 그대로 노출된다.
 *    화면이 답해야 할 질문은 "이 키가 들어 있나"이지 "값이 무엇인가"가 아니다.
 *    입력(쓰기)은 /api/config 가 그대로 받는다 — 여기는 읽기 표면만 막는다.
 */
export function masked(key: string): string | null {
  const v = env()[key];
  if (!v) return null;
  return `설정됨 · ${v.length}자`;
}
