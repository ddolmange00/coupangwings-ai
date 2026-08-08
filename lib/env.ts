import fs from "node:fs";
import path from "node:path";

/** 프로젝트 루트(app/의 상위)의 .env 를 읽는다. 값은 절대 로그로 출력하지 않는다. */
let cache: Record<string, string> | null = null;
let cachedMtime = 0;

export function env(): Record<string, string> {
  const file = path.join(process.cwd(), "..", ".env");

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
  "NAVER_CLIENT_ID",
  "NAVER_CLIENT_SECRET",
  "ANTHROPIC_API_KEY",
  "DOMEGGOOK_API_KEY",
] as const;

export function has(key: string): boolean {
  return Boolean(env()[key]);
}

/** 마스킹된 미리보기 — 진단 화면용. 원본은 절대 반환하지 않는다. */
export function masked(key: string): string | null {
  const v = env()[key];
  if (!v) return null;
  if (v.length <= 8) return "•".repeat(v.length);
  return `${v.slice(0, 4)}${"•".repeat(Math.min(v.length - 8, 20))}${v.slice(-4)}`;
}
