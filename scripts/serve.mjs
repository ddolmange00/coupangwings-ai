// 카이브라 AI 내장 서버(Next standalone)를 Electron 창 없이 :3000 에 올리고 내린다.
//
// 커맨드 센터 '쿠팡윙스 대시보드 켜기/끄기' 위임 경로(2026-09-05). 환경 변수는 electron/main.js
// startServer 와 같은 값(HOST·PORT·KAIBRA_CONFIG_DIR·KAIBRA_DATA_DIR·크롤러 경로)을 쓴다 —
// 앱과 이 스크립트가 같은 sourcing.db 를 보게 하려는 것이지, 별도 진실을 만들려는 것이 아니다.
//
//   node scripts/serve.mjs --ensure   이미 떠 있으면 0, 아니면 분리 기동 후 준비 대기
//   node scripts/serve.mjs --stop     :3000 점유자가 이 저장소의 server.js 일 때만 종료(남의 프로세스 무접촉)
//   node scripts/serve.mjs --status   JSON 한 줄
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");
const ENTRY = path.join(STANDALONE, "server.js");
const USER_DATA = path.join(process.env.APPDATA ?? path.join(process.env.HOME ?? ROOT, ".config"), "카이브라 AI");
const LOG = path.join(USER_DATA, "logs", "카이브라-AI-serve.log");
const READY_TIMEOUT_MS = 60_000;

function probe(timeout = 1_500) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: "/api/llm-status", timeout }, (res) => {
      res.resume();
      resolve(res.statusCode < 500);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

function ps(script) {
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", windowsHide: true,
  });
  return (r.stdout || "").trim();
}

function listenerPids() {
  if (process.platform !== "win32") {
    const out = spawnSync("lsof", ["-t", `-iTCP:${PORT}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout || "";
    return [...new Set(out.split(/\s+/).filter(Boolean).map(Number))];
  }
  const out = ps(`Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess`);
  return [...new Set(out.split(/\s+/).filter(Boolean).map(Number))];
}

function commandLine(pid) {
  if (process.platform !== "win32") {
    return (spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout || "").trim();
  }
  return ps(`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`);
}

function ours(pid) {
  const slash = (s) => s.split("\\").join("/");
  const cmd = slash(commandLine(pid));
  return cmd.includes(slash(STANDALONE)) && cmd.includes("server.js");
}

async function waitReady(ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await probe()) return true;
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

async function ensure() {
  if (await probe()) {
    console.log(`카이브라 AI 서버 already up on ${HOST}:${PORT}`);
    return 0;
  }
  const holders = listenerPids();
  if (holders.length) {
    console.error(`포트 ${PORT} 점유자(PID ${holders.join(",")})가 응답하지 않습니다 — 남의 프로세스일 수 있어 건드리지 않습니다`);
    return 1;
  }
  if (!fs.existsSync(ENTRY)) {
    console.error(`${ENTRY} 가 없습니다. npm run build:app 을 먼저 실행하십시오.`);
    return 1;
  }
  fs.mkdirSync(path.join(USER_DATA, "data"), { recursive: true });
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOSTNAME: HOST,
    PORT: String(PORT),
    KAIBRA_CONFIG_DIR: USER_DATA,
    KAIBRA_DATA_DIR: path.join(USER_DATA, "data"),
    KAIBRA_PLATFORM: process.platform,
  };
  const crawler = path.join(ROOT, "crawler-dist", "kaibra-crawler.exe");
  if (fs.existsSync(crawler)) env.KAIBRA_CRAWLER_PATH = crawler;
  delete env.ELECTRON_RUN_AS_NODE;
  const log = fs.openSync(LOG, "a");
  fs.writeSync(log, `\n=== serve.mjs start ${new Date().toISOString()} ${HOST}:${PORT} ===\n`);
  const child = spawn(process.execPath, [ENTRY], {
    cwd: STANDALONE, env, detached: true, windowsHide: true, stdio: ["ignore", log, log],
  });
  child.unref();
  console.log(`starting 카이브라 AI 서버 on ${HOST}:${PORT} (PID ${child.pid}) …`);
  if (!(await waitReady(READY_TIMEOUT_MS))) {
    console.error(`서버가 ${READY_TIMEOUT_MS / 1000}s 안에 준비되지 않았습니다 — ${LOG}`);
    return 1;
  }
  console.log(`ready: http://${HOST}:${PORT}`);
  return 0;
}

async function stop() {
  const pids = listenerPids();
  if (!pids.length) {
    console.log(`카이브라 AI 서버 not running on ${HOST}:${PORT}`);
    return 0;
  }
  let rc = 0;
  for (const pid of pids) {
    if (!ours(pid)) {
      console.error(`PID ${pid} 는 이 저장소의 server.js 가 아닙니다 — 건드리지 않음`);
      rc = 1;
      continue;
    }
    if (process.platform === "win32") {
      const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true });
      if (r.status !== 0) { console.error(`taskkill 실패 PID ${pid}: ${(r.stderr || r.stdout).trim()}`); rc = 1; continue; }
    } else {
      try { process.kill(pid, "SIGTERM"); } catch (e) { console.error(`kill 실패 PID ${pid}: ${e.message}`); rc = 1; continue; }
    }
    console.log(`stopped PID ${pid}`);
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && listenerPids().length) await new Promise((r) => setTimeout(r, 200));
  if (listenerPids().length) { console.error(`포트 ${PORT} 가 아직 점유돼 있습니다`); return 1; }
  return rc;
}

async function status() {
  const up = await probe();
  console.log(JSON.stringify({ host: HOST, port: PORT, up, pids: listenerPids() }));
  return 0;
}

const arg = process.argv[2];
const run = arg === "--ensure" ? ensure : arg === "--stop" ? stop : arg === "--status" ? status : null;
if (!run) {
  console.error("사용: node scripts/serve.mjs --ensure | --stop | --status");
  process.exit(2);
}
process.exit(await run());
