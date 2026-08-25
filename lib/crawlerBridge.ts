import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  isSourcePlatform,
  type SourceAttempt,
  type SourceItem,
  type SourcePlatform,
} from "./multiSource.ts";

export interface CrawlerPayload {
  ok: boolean;
  keyword: string;
  overseasKeyword: string;
  items: SourceItem[];
  attempts: SourceAttempt[];
  analytics: Record<string, unknown>;
  collectedAt: string;
}

export interface CrawlRequest {
  keyword: string;
  overseasKeyword: string;
  sources: SourcePlatform[];
  maxPages?: number;
  maxItems?: number;
  extended?: boolean;
}

const MAX_STDOUT_BYTES = 12 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
let serialQueue: Promise<void> = Promise.resolve();

function resolveCommand(): { command: string; prefix: string[]; cwd: string } {
  const configured = process.env.KAIBRA_CRAWLER_PATH?.trim();
  if (configured && fs.existsSync(configured)) {
    return { command: configured, prefix: [], cwd: path.dirname(configured) };
  }

  const script = path.join(process.cwd(), "incoming_crawlers", "runner.py");
  const configuredPython = process.env.KAIBRA_PYTHON?.trim();
  if (configuredPython && fs.existsSync(script)) {
    return { command: configuredPython, prefix: [script], cwd: path.dirname(script) };
  }

  const localExe = path.join(process.cwd(), "crawler-dist", "kaibra-crawler.exe");
  if (process.platform === "win32" && fs.existsSync(localExe)) {
    return { command: localExe, prefix: [], cwd: path.dirname(localExe) };
  }

  if (!fs.existsSync(script)) {
    throw new Error("수집기 실행 파일이 없습니다. 설치 파일을 다시 빌드하십시오.");
  }
  return {
    command: process.env.KAIBRA_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3"),
    prefix: [script],
    cwd: path.dirname(script),
  };
}

export function validateCrawlerPayload(value: unknown): CrawlerPayload {
  if (!value || typeof value !== "object") throw new Error("수집기 응답이 객체가 아닙니다");
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.items) || !Array.isArray(raw.attempts)) {
    throw new Error("수집기 응답에 items/attempts가 없습니다");
  }
  const items = raw.items.filter((item): item is SourceItem => {
    if (!item || typeof item !== "object") return false;
    const row = item as Partial<SourceItem>;
    return (
      isSourcePlatform(row.platform) &&
      typeof row.title === "string" &&
      typeof row.priceMin === "number" &&
      Number.isFinite(row.priceMin) &&
      row.priceMin > 0 &&
      typeof row.currency === "string"
    );
  });
  return {
    ok: Boolean(raw.ok),
    keyword: String(raw.keyword ?? ""),
    overseasKeyword: String(raw.overseasKeyword ?? ""),
    items,
    attempts: raw.attempts as SourceAttempt[],
    analytics:
      raw.analytics && typeof raw.analytics === "object"
        ? (raw.analytics as Record<string, unknown>)
        : {},
    collectedAt: String(raw.collectedAt ?? new Date().toISOString()),
  };
}

function execute(request: CrawlRequest): Promise<CrawlerPayload> {
  const runtime = resolveCommand();
  const args = [
    ...runtime.prefix,
    "--keyword",
    request.keyword,
    "--overseas-keyword",
    request.overseasKeyword,
    "--sources",
    request.sources.join(","),
    "--max-pages",
    String(Math.max(1, Math.min(request.maxPages ?? 1, 2))),
    "--max-items",
    String(Math.max(1, Math.min(request.maxItems ?? 40, 80))),
  ];
  if (request.extended) args.push("--extended");
  const timeoutMs = request.sources.some((source) => source !== "naver") ? 6 * 60_000 : 90_000;

  return new Promise((resolve, reject) => {
    const child = spawn(/*turbopackIgnore: true*/ runtime.command, args, {
      cwd: runtime.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutSize = 0;
    let stderrSize = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`수집기가 ${Math.round(timeoutMs / 60_000)}분 안에 끝나지 않았습니다`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutSize += chunk.length;
      if (stdoutSize <= MAX_STDOUT_BYTES) stdout.push(chunk);
      else child.kill();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrSize += chunk.length;
      if (stderrSize <= MAX_STDERR_BYTES) stderr.push(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`수집기 실행 실패 — ${error.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const log = Buffer.concat(stderr).toString("utf8").trim();
      if (stdoutSize > MAX_STDOUT_BYTES) {
        reject(new Error("수집기 응답이 허용 크기를 초과했습니다"));
        return;
      }
      if (code !== 0) {
        reject(new Error(`수집기 종료 코드 ${code}${log ? ` — ${log.slice(-1000)}` : ""}`));
        return;
      }
      try {
        resolve(validateCrawlerPayload(JSON.parse(Buffer.concat(stdout).toString("utf8"))));
      } catch (error) {
        reject(
          new Error(
            `수집기 JSON 해석 실패 — ${error instanceof Error ? error.message : String(error)}` +
              (log ? ` · 로그: ${log.slice(-500)}` : ""),
          ),
        );
      }
    });
  });
}

/** Chrome가 여러 개 동시에 떠서 PC를 압박하지 않도록 수집 프로세스를 한 번에 하나만 실행한다. */
export async function crawlSources(request: CrawlRequest): Promise<CrawlerPayload> {
  let release: () => void = () => undefined;
  const turn = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = serialQueue;
  serialQueue = previous.then(() => turn, () => turn);
  await previous.catch(() => undefined);
  try {
    return await execute(request);
  } finally {
    release();
  }
}
