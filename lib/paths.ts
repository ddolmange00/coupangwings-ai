import fs from "node:fs";
import path from "node:path";

function configured(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? path.resolve(value) : null;
}

/**
 * 개발 환경은 저장소 내부를 기본으로 쓰되, 예전 macOS 배치(../data)가 실제로
 * 존재하면 그대로 읽는다. 설치 앱은 Electron이 KAIBRA_DATA_DIR을 userData로 지정한다.
 */
export function dataDir(): string {
  const explicit = configured("KAIBRA_DATA_DIR");
  if (explicit) return explicit;

  const local = path.join(process.cwd(), "data");
  const legacy = path.join(process.cwd(), "..", "data");
  return !fs.existsSync(local) && fs.existsSync(legacy) ? legacy : local;
}

export function dataPath(name: string): string {
  return path.join(dataDir(), name);
}

/**
 * 사용자가 만든 파일이 있으면 그것을 우선하고, 없으면 앱에 포함된 읽기 전용 기본 자료를 쓴다.
 * 법규표·수수료표·플레이북처럼 설치 직후부터 필요한 기준 자료용이다.
 */
export function readableDataPath(name: string): string {
  const userFile = dataPath(name);
  if (fs.existsSync(userFile)) return userFile;
  const bundled = path.join(process.cwd(), "defaults", name);
  return fs.existsSync(bundled) ? bundled : userFile;
}

export function configDir(): string {
  return configured("KAIBRA_CONFIG_DIR") ?? process.cwd();
}

export function configFilePath(): string {
  return path.join(configDir(), ".env");
}
