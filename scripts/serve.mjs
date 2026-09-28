// 카이브라 AI 서버를 Electron 창 없이 올리고 내린다 — 공개 포트 :3000 은 Rust 게이트웨이(ddolx-server),
// Next standalone 은 :3001 로 물러나 Rust 가 처리하지 않는 요청을 받는다(Rust → Next 무손실 프록시).
//
// 왜 둘인가(실측 2026-09-23): Node 의 동기 SQLite 때문에 느린 쿼리 하나(58초)가 도는 동안 정적 파일 요청까지
// 전부 멈췄다. 지금 Rust 가 직접 받는 것은 정적 파일과 /api/v2(health·summary)이고, 화면(Next)은 여전히
// Node 에서 읽는다 — 읽기 격리 효과는 Svelte 화면이 /api/v2 를 부를 때부터다(rust/README.md).
//
// 커맨더센터 '쿠팡윙스 대시보드 켜기/끄기' 위임 경로(2026-09-05). 환경 변수는 electron/main.js
// startServer 와 같은 값(HOST·KAIBRA_CONFIG_DIR·KAIBRA_DATA_DIR·크롤러 경로)을 쓴다 —
// 앱과 이 스크립트가 같은 sourcing.db 를 보게 하려는 것이지, 별도 진실을 만들려는 것이 아니다.
//
//   node scripts/serve.mjs --ensure   둘 다 떠 있으면 0, 아니면 빠진 쪽만 분리 기동 후 준비 대기
//   node scripts/serve.mjs --stop     :3000·:3001 점유자가 이 저장소의 Rust 서버·Next server.js 일 때만 종료(남의 프로세스 무접촉)
//   node scripts/serve.mjs --status   JSON 한 줄
//   node scripts/serve.mjs --stage    rust/server/target/release 실행본을 target-stage 로 복사(실행 중엔 잠겨 실패 — 먼저 --stop)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 3000); // 공개 포트 — Rust 게이트웨이
const NODE_PORT = 3001; // Next standalone — Rust 가 프록시한다
const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");
const ENTRY = path.join(STANDALONE, "server.js");
const RUST_DIR = path.join(ROOT, "rust", "server");
const EXE = process.platform === "win32" ? "ddolx-server.exe" : "ddolx-server";
const RUST_BUILT = path.join(RUST_DIR, "target", "release", EXE);
const RUST_STAGED = path.join(RUST_DIR, "target-stage", EXE);
const BUILD_CMD = "cargo build --release --manifest-path rust/server/Cargo.toml && node scripts/serve.mjs --stage";
const USER_DATA = path.join(process.env.APPDATA ?? path.join(process.env.HOME ?? ROOT, ".config"), "카이브라 AI");
const DATA_DIR = path.join(USER_DATA, "data");
const LOG = path.join(USER_DATA, "logs", "카이브라-AI-serve.log");
const RUST_LOG = path.join(USER_DATA, "logs", "카이브라-AI-serve-rs.log");
const READY_TIMEOUT_MS = 60_000;
/**
 * 🔴 앱 갱신(scripts/update-app.ps1)이 교체 중이라는 표지 — 서버를 멈춘 뒤 Next 빌드(1~4분)가 도는 동안 .next 는 반쯤 지어져 있다.
 *    관제 keepalive(--ensure)가 그 사이에 서버를 켜면 반쯤 지어진 빌드로 뜬다(실측 2026-09-28: 교체 중 Next 빌드 3분 20초 —
 *    09:04 창에 시작해 09:08 keepalive 직후에야 끝났다). 표지가 있으면 --ensure 는 켜지 않는다.
 *    갱신 스크립트가 교체 시작에 쓰고 켜기 직전(되돌림 포함)에 지운다. 20분 넘은 표지는 갱신이 죽은 것이라 무시한다(서버가 영영 꺼져 있지 않게).
 */
const SWAP_LOCK = path.join(USER_DATA, "logs", "update-app.swap");
const SWAP_LOCK_MAX_MS = 20 * 60 * 1000;
function swapInProgress() {
  try {
    return Date.now() - fs.statSync(SWAP_LOCK).mtimeMs < SWAP_LOCK_MAX_MS;
  } catch (e) {
    if (e && e.code === "ENOENT") return false;
    throw e;
  }
}

function request(port, urlPath, timeout) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port, path: urlPath, timeout }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
      res.on("error", () => resolve(null));
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
  });
}

/** 외부 계약 헬스 — :3000/api/llm-status 가 5xx 아닌 응답(= Rust 가 받아 Next 까지 닿음). */
async function publicUp() {
  const r = await request(PORT, "/api/llm-status", 1_500);
  return Boolean(r && r.status < 500);
}

/** Next 직접 — :3001/api/llm-status. 5xx 가 아니고 **우리 응답 모양**(available 불리언)이어야 한다 —
 *  :3001 은 `next dev` 가 3000 을 못 쓸 때 옮겨 가는 포트라 남의 서버가 답할 수 있다. */
async function nodeUp() {
  const r = await request(NODE_PORT, "/api/llm-status", 1_500);
  if (!r || r.status >= 500) return false;
  try {
    return typeof JSON.parse(r.body).available === "boolean";
  } catch {
    return false;
  }
}

/** :3000 이 우리 Rust 게이트웨이인가 — /api/v2/health 가 게이트웨이 모양으로 답해야 한다.
 *  health 는 Next 를 최대 3초 기다려 확인하므로 대기 상한을 그보다 길게 둔다. */
async function gatewayUp() {
  const r = await request(PORT, "/api/v2/health", 5_000);
  if (!r || r.status !== 200) return false;
  try {
    const j = JSON.parse(r.body);
    return j.ok === true && typeof j.version === "string";
  } catch {
    return false;
  }
}

/** 🔴 PowerShell 자체가 실패하면(실행 불가·CIM 오류) 빈 결과로 삼키지 않고 던진다 —
 *  삼키면 점유자 목록이 비어 `--stop` 이 "꺼져 있음"으로 거짓 성공하고 `--ensure` 가 중복 기동한다. */
function ps(script) {
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", windowsHide: true,
  });
  if (r.error || r.status !== 0) {
    throw new Error(`PowerShell 실패(${r.error ? r.error.message : `exit ${r.status}`}) — ${(r.stderr || "").trim().slice(0, 300)}`);
  }
  return (r.stdout || "").trim();
}

function listenerPids(port) {
  if (process.platform !== "win32") {
    const out = spawnSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout || "";
    return [...new Set(out.split(/\s+/).filter(Boolean).map(Number))];
  }
  // 점유자 없음(ObjectNotFound)만 빈 목록이고, 그 밖의 오류는 exit 1 → ps() 가 던진다.
  const out = ps(
    `try { Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction Stop | ForEach-Object { $_.OwningProcess } } ` +
      `catch { if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { Write-Error $_; exit 1 } }; exit 0`,
  );
  return [...new Set(out.split(/\s+/).filter(Boolean).map(Number))];
}

function commandLine(pid) {
  if (process.platform !== "win32") {
    return (spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout || "").trim();
  }
  return ps(`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`);
}

/** 이 저장소의 프로세스면 "Rust"·"Next", 아니면 null. Windows 경로는 대소문자를 가리지 않는다. */
function ownerKind(pid) {
  const norm = (s) => {
    const t = s.split("\\").join("/");
    return process.platform === "win32" ? t.toLowerCase() : t;
  };
  const cmd = norm(commandLine(pid));
  if (cmd.includes(norm(STANDALONE)) && cmd.includes("server.js")) return "Next";
  if (cmd.includes(norm(RUST_DIR)) && cmd.includes("ddolx-server")) return "Rust";
  return null;
}

/** 분리 기동 — 준비 전에 죽으면 exited 에 종료 코드가 남는다. */
function launch(label, command, args, cwd, env, logFile, port) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, "a");
  fs.writeSync(log, `\n=== serve.mjs start ${label} ${new Date().toISOString()} ${HOST}:${port} ===\n`);
  const child = spawn(command, args, { cwd, env, detached: true, windowsHide: true, stdio: ["ignore", log, log] });
  const state = { label, logFile, exited: null };
  child.on("exit", (code, signal) => { state.exited = signal ?? code; });
  child.on("error", (e) => { state.exited = e.message; });
  child.unref();
  console.log(`starting ${label} on ${HOST}:${port} (PID ${child.pid}) …`);
  return state;
}

async function ensure() {
  if (swapInProgress()) {
    console.log(`앱 갱신 교체 중 — 켜지 않습니다(${SWAP_LOCK}, 갱신 스크립트가 끝나면 스스로 켭니다)`);
    return 0;
  }
  const [gw, node] = await Promise.all([gatewayUp(), nodeUp()]);
  if (gw && node) {
    console.log(`카이브라 AI 서버 already up on ${HOST}:${PORT} (Rust) → ${HOST}:${NODE_PORT} (Next)`);
    return 0;
  }
  // 실행본이 없을 때 Next 를 :3000 에 올리는 폴백은 없다 — 사유를 남기고 멈춘다.
  if (!gw && !fs.existsSync(RUST_STAGED)) {
    console.error(`Rust 서버 실행 파일이 없습니다 — ${BUILD_CMD}  (찾은 위치: ${RUST_STAGED})`);
    return 1;
  }
  // :3001 이 무응답이어도 점유자가 우리 Next 면 "바쁨"이다(수집 끝 동기 계산·Ollama 지연 — 1.5초 probe 초과).
  // 다시 띄우지 않고, Rust 기동은 Next 상태와 무관하게 진행한다.
  let nodeBusy = null;
  if (!node) {
    const holders = listenerPids(NODE_PORT);
    if (holders.length) {
      if (!holders.map(ownerKind).includes("Next")) {
        console.error(`포트 ${NODE_PORT} 점유자(PID ${holders.join(",")})가 이 저장소의 Next 가 아닙니다 — 건드리지 않습니다`);
        return 1;
      }
      nodeBusy = holders;
    }
  }
  const startNode = !node && !nodeBusy;
  if (startNode && !fs.existsSync(ENTRY)) {
    console.error(`${ENTRY} 가 없습니다. npm run build:app 을 먼저 실행하십시오.`);
    return 1;
  }
  if (!gw) {
    const holders = listenerPids(PORT);
    if (holders.length) {
      const kinds = holders.map(ownerKind);
      if (kinds.includes("Next")) {
        console.error(`포트 ${PORT} 에 이전 구성의 Next 서버(PID ${holders.join(",")})가 떠 있습니다 — node scripts/serve.mjs --stop 후 --ensure 하십시오`);
      } else if (kinds.includes("Rust")) {
        console.error(`포트 ${PORT} 의 Rust 서버(PID ${holders.join(",")})가 응답하지 않습니다 — ${RUST_LOG} 확인 후 node scripts/serve.mjs --stop · --ensure`);
      } else {
        console.error(`포트 ${PORT} 점유자(PID ${holders.join(",")})가 Rust 게이트웨이로 응답하지 않습니다 — 남의 프로세스일 수 있어 건드리지 않습니다`);
      }
      return 1;
    }
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 공개 포트(동업자 로그인 전용, tailscale funnel 이 가리킴)는 기본으로 연다 — 관제 keepalive 가 다시 띄워도 빠지지 않게(2026-09-24 대표님 지시).
  const base = { KAIBRA_PUBLIC_PORT: "3100", ...process.env, KAIBRA_CONFIG_DIR: USER_DATA, KAIBRA_DATA_DIR: DATA_DIR, KAIBRA_PLATFORM: process.platform };
  delete base.ELECTRON_RUN_AS_NODE;
  const started = [];
  if (startNode) {
    const env = { ...base, NODE_ENV: "production", HOSTNAME: HOST, PORT: String(NODE_PORT) };
    const crawler = path.join(ROOT, "crawler-dist", "kaibra-crawler.exe");
    if (fs.existsSync(crawler)) env.KAIBRA_CRAWLER_PATH = crawler;
    started.push(launch("Next", process.execPath, [ENTRY], STANDALONE, env, LOG, NODE_PORT));
  }
  if (!gw) {
    const env = { ...base, PORT: String(PORT), KAIBRA_NODE_URL: `http://${HOST}:${NODE_PORT}`, KAIBRA_ROOT: ROOT };
    started.push(launch("Rust", RUST_STAGED, [], ROOT, env, RUST_LOG, PORT));
  }
  const busyNote = nodeBusy ? ` — Next(PID ${nodeBusy.join(",")})는 떠 있지만 응답 지연 중이라 다시 띄우지 않았습니다` : "";
  if (!started.length) {
    console.log(`Rust ${HOST}:${PORT} 정상${busyNote}`);
    return 0;
  }
  // Next 를 띄웠으면 공개 헬스(Rust → Next)까지, Rust 만 띄웠으면 게이트웨이 응답까지 기다린다.
  const ready = startNode ? publicUp : gatewayUp;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const dead = started.find((s) => s.exited !== null);
    if (dead) {
      console.error(`${dead.label} 서버가 준비 전에 종료했습니다(${dead.exited}) — ${dead.logFile}`);
      return 1;
    }
    if (await ready()) {
      console.log(`ready: http://${HOST}:${PORT} (Rust) → http://${HOST}:${NODE_PORT} (Next)${busyNote}`);
      return 0;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  const [g2, n2] = await Promise.all([gatewayUp(), nodeUp()]);
  console.error(`서버가 ${READY_TIMEOUT_MS / 1000}s 안에 준비되지 않았습니다 — Rust ${g2 ? "응답" : "무응답"}(${RUST_LOG}) · Next ${n2 ? "응답" : "무응답"}(${LOG})`);
  return 1;
}

async function stop() {
  let rc = 0;
  let found = false;
  // Rust 를 먼저 — 새 요청이 Next 로 들어가지 않게 한다.
  for (const port of [PORT, NODE_PORT]) {
    for (const pid of listenerPids(port)) {
      found = true;
      const kind = ownerKind(pid);
      if (!kind) {
        console.error(`PID ${pid}(포트 ${port}) 는 이 저장소의 서버가 아닙니다 — 건드리지 않음`);
        rc = 1;
        continue;
      }
      if (process.platform === "win32") {
        const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true });
        if (r.status !== 0) { console.error(`taskkill 실패 PID ${pid}: ${(r.stderr || r.stdout).trim()}`); rc = 1; continue; }
      } else {
        try { process.kill(pid, "SIGTERM"); } catch (e) { console.error(`kill 실패 PID ${pid}: ${e.message}`); rc = 1; continue; }
      }
      console.log(`stopped ${kind} PID ${pid} (포트 ${port})`);
    }
  }
  if (!found) {
    console.log(`카이브라 AI 서버 not running on ${HOST}:${PORT}·${NODE_PORT}`);
    return 0;
  }
  const busy = () => [PORT, NODE_PORT].filter((p) => listenerPids(p).length);
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && busy().length) await new Promise((r) => setTimeout(r, 200));
  const left = busy();
  if (left.length) { console.error(`포트 ${left.join(",")} 가 아직 점유돼 있습니다`); return 1; }
  return rc;
}

async function status() {
  const [up, gw, node] = await Promise.all([publicUp(), gatewayUp(), nodeUp()]);
  console.log(JSON.stringify({
    host: HOST,
    port: PORT,
    up,
    pids: listenerPids(PORT),
    rust: { port: PORT, up: gw, exe: RUST_STAGED, staged: fs.existsSync(RUST_STAGED) },
    node: { port: NODE_PORT, up: node, pids: listenerPids(NODE_PORT) },
  }));
  return 0;
}

function stage() {
  if (!fs.existsSync(RUST_BUILT)) {
    console.error(`${RUST_BUILT} 가 없습니다 — cargo build --release --manifest-path rust/server/Cargo.toml`);
    return 1;
  }
  fs.mkdirSync(path.dirname(RUST_STAGED), { recursive: true });
  try {
    fs.copyFileSync(RUST_BUILT, RUST_STAGED);
  } catch (e) {
    console.error(`스테이징 실패 — ${e.message} (실행 중이면 node scripts/serve.mjs --stop 먼저)`);
    return 1;
  }
  console.log(`staged: ${RUST_STAGED}`);
  return 0;
}

const arg = process.argv[2];
const run = { "--ensure": ensure, "--stop": stop, "--status": status, "--stage": stage }[arg];
if (!run) {
  console.error("사용: node scripts/serve.mjs --ensure | --stop | --status | --stage");
  process.exit(2);
}
try {
  process.exit(await run());
} catch (e) {
  console.error(`${arg} 실패 — ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
