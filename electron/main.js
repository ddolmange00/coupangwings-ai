// 쿠팡윙스AI — Electron 메인 프로세스.
// 브라우저를 여는 게 아니라 **자체 창을 가진 데스크톱 앱**이다.
// Next.js 서버는 앱 안에서 자식 프로세스로 돌고, 창을 닫으면 같이 죽는다.
const { app, BrowserWindow, shell, dialog, Menu } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const path = require("node:path");
const http = require("node:http");

const PORT = 3111; // 개발 서버(3000)와 겹치지 않게
const URL = `http://localhost:${PORT}`;
const isDev = !app.isPackaged;

let win = null;
let server = null;
/** 재빌드 실패 사유. 값이 있으면 지금 뜬 화면은 최신이 아니다. */
let buildFailed = null;

/** 앱 루트 (packaged: Resources/app, dev: app/) */
function appRoot() {
  return isDev ? path.join(__dirname, "..") : path.join(process.resourcesPath, "app");
}

function waitForServer(timeoutMs = 60000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http
        .get(URL, (res) => {
          res.resume();
          resolve();
        })
        .on("error", () => {
          if (Date.now() - started > timeoutMs) reject(new Error("서버 응답 없음"));
          else setTimeout(tick, 400);
        });
    };
    tick();
  });
}

const fs = require("node:fs");
const os = require("node:os");
const LOG = path.join(os.homedir(), "Library", "Logs", "쿠팡윙스AI.log");

function log(msg) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {
    /* 로깅 실패는 앱을 막지 않는다 */
  }
}

/**
 * 🔴 소스가 빌드보다 새로우면 다시 빌드한다.
 *
 * `next start` 는 프리빌드된 `.next` 를 그대로 띄운다. 그래서 코드를 고쳐도
 * 빌드를 안 하면 **앱은 예전 화면을 조용히 계속 보여준다**(2026-08-03 실사고 —
 * 대시보드를 다 고쳤는데 앱에는 옛날 문구가 그대로 떠 있었다).
 * 조용한 실패 금지(CLAUDE.md §3.4) 원칙상 이건 앱이 스스로 막아야 한다.
 */
function needsRebuild(root) {
  const buildId = path.join(root, ".next", "BUILD_ID");
  if (!fs.existsSync(buildId)) return "빌드 없음";
  const builtAt = fs.statSync(buildId).mtimeMs;

  let newest = 0;
  let newestFile = "";
  const skip = new Set(["node_modules", ".next", ".git", "electron"]);
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || skip.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?|css|json)$/.test(e.name)) {
        const m = fs.statSync(p).mtimeMs;
        if (m > newest) {
          newest = m;
          newestFile = path.relative(root, p);
        }
      }
    }
  };
  try {
    walk(root);
  } catch (e) {
    log(`[staleness] 스캔 실패 ${e.message}`);
    return null; // 판정 못 하면 빌드를 강요하지 않는다
  }
  return newest > builtAt ? `${newestFile} 가 빌드보다 새로움` : null;
}

/**
 * 🔴 Next 서버를 띄울 **진짜 node 바이너리**를 찾는다.
 *
 * 예전에는 `spawn(process.execPath, …, { ELECTRON_RUN_AS_NODE: 1 })` 로 Electron 자신을
 * node 처럼 썼는데, 그 자식 프로세스가 **Dock 에 "exec" 유령 아이콘으로 튀어나온다**
 * (Electron 헬퍼가 GUI 앱으로 등록되기 때문). node 로 띄우면 Dock 에 아무것도 안 뜬다.
 *
 * launch 스크립트가 nvm/homebrew PATH 를 이미 세팅해 주므로 PATH 에서 찾으면 되고,
 * 못 찾으면 **기존 방식으로 폴백**한다(앱이 안 뜨는 것보다 아이콘 하나가 낫다).
 */
function findNode() {
  const r = spawnSync("/usr/bin/env", ["sh", "-lc", "command -v node"], {
    encoding: "utf8",
  });
  const found = (r.stdout || "").trim().split("\n").pop();
  if (r.status === 0 && found && fs.existsSync(found)) {
    log(`[node] PATH 에서 찾음: ${found}`);
    return { cmd: found, asNode: false };
  }
  log(`[node] PATH 에서 못 찾음(status=${r.status}) → Electron-as-node 로 폴백 (Dock 에 exec 아이콘이 뜰 수 있음)`);
  return { cmd: process.execPath, asNode: true };
}

/** Electron-as-node 폴백일 때만 스위치를 켠다 — 진짜 node 에는 넣으면 안 된다 */
function nodeEnv(runtime, extra) {
  const env = { ...process.env, NODE_ENV: "production", ...extra };
  if (runtime.asNode) env.ELECTRON_RUN_AS_NODE = "1";
  else delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function startServer() {
  const root = appRoot();
  const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
  const runtime = findNode();
  log(`root=${root}`);
  log(`nextBin=${nextBin} exists=${fs.existsSync(nextBin)}`);
  log(`.next exists=${fs.existsSync(path.join(root, ".next"))}`);
  log(`execPath=${process.execPath}`);

  const stale = needsRebuild(root);
  if (stale) {
    log(`[rebuild] ${stale} → 빌드 실행`);
    // ⚠️ GUI 로 띄운 프로세스는 TMPDIR 이 달라서 Turbopack 워커가 패닉한다(실측:
    //    "Failed to open /var/folders/.../next-panic-*.log"). 쓸 수 있는 경로를 명시한다.
    const tmp = path.join(root, ".next-tmp");
    fs.mkdirSync(tmp, { recursive: true });
    const r = spawnSync(runtime.cmd, [nextBin, "build"], {
      cwd: root,
      env: nodeEnv(runtime, { TMPDIR: tmp }),
      encoding: "utf8",
    });
    log(`[rebuild] exit=${r.status}`);
    if (r.status !== 0) {
      // next build 는 오류를 stdout 으로도 낸다 — 둘 다 남겨야 원인이 보인다
      log(`[rebuild:out] ${(r.stdout || "").slice(-2000)}`);
      log(`[rebuild:err] ${(r.stderr || "").slice(-2000)}`);
      // 🔴 빌드가 실패하면 **낡은 화면을 조용히 띄우지 않는다**(CLAUDE.md §3.4).
      //    고친 줄 알았는데 예전 화면이 떠 있는 것이 이 프로젝트의 실사고였다.
      buildFailed = `${stale} — 재빌드 실패(로그: ~/Library/Logs/쿠팡윙스AI.log)`;
    }
  }

  server = spawn(runtime.cmd, [nextBin, "start", "-p", String(PORT)], {
    cwd: root,
    env: nodeEnv(runtime),
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => log(`[next] ${String(d).trim()}`));
  server.stderr.on("data", (d) => log(`[next:err] ${String(d).trim()}`));
  server.on("error", (e) => log(`[spawn error] ${e.message}`));
  server.on("exit", (code, sig) => log(`[next exit] code=${code} sig=${sig}`));
}

function stopServer() {
  if (server && !server.killed) {
    server.kill("SIGTERM");
    server = null;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: "카이브라 AI",
    titleBarStyle: "hiddenInset", // macOS 네이티브 느낌
    backgroundColor: "#0a0a0a",
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });

  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    win = null;
  });

  // 외부 링크는 기본 브라우저로 (앱 창을 벗어나지 않게)
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(URL)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  return win;
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "쿠팡윙스AI",
        submenu: [
          { role: "about", label: "쿠팡윙스AI 정보" },
          { type: "separator" },
          { role: "hide", label: "가리기" },
          { role: "quit", label: "종료" },
        ],
      },
      {
        label: "보기",
        submenu: [
          { role: "reload", label: "새로고침" },
          { role: "toggleDevTools", label: "개발자 도구" },
          { type: "separator" },
          { role: "resetZoom", label: "실제 크기" },
          { role: "zoomIn", label: "확대" },
          { role: "zoomOut", label: "축소" },
          { type: "separator" },
          { role: "togglefullscreen", label: "전체 화면" },
        ],
      },
      {
        label: "편집",
        submenu: [
          { role: "undo", label: "실행 취소" },
          { role: "redo", label: "다시 실행" },
          { type: "separator" },
          { role: "cut", label: "잘라내기" },
          { role: "copy", label: "복사" },
          { role: "paste", label: "붙여넣기" },
          { role: "selectAll", label: "전체 선택" },
        ],
      },
    ]),
  );
}

app.whenReady().then(async () => {
  // 도크 아이콘 — .app 번들 밖(개발 실행)에서도 로켓이 뜨게 한다
  try {
    app.dock?.setIcon(path.join(__dirname, "icon.png"));
  } catch {
    /* 아이콘 실패는 치명적이지 않다 */
  }
  buildMenu();
  const w = createWindow();
  // 서버가 뜨는 동안 보여줄 화면 — 흰 화면 대신 상태를 알린다
  w.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(`<html><body style="margin:0;height:100vh;display:grid;place-items:center;
        background:#0a0a0a;color:#e5e5e5;font-family:-apple-system,'Apple SD Gothic Neo',sans-serif">
        <div style="text-align:center">
          <div style="font-size:15px;letter-spacing:.02em">카이브라 <span style="color:#60a5fa">AI</span></div>
          <div style="margin-top:10px;font-size:12px;color:#737373">시작하는 중…</div>
        </div></body></html>`),
  );

  startServer();
  try {
    await waitForServer();
    // 🔴 재빌드가 실패했으면 낡은 화면을 그냥 띄우지 않는다 — 반드시 알린다(§3.4).
    if (buildFailed) {
      dialog.showMessageBoxSync(w, {
        type: "warning",
        title: "화면이 최신이 아닙니다",
        message: "코드가 바뀌었는데 재빌드에 실패했습니다.",
        detail: `${buildFailed}\n\n지금 보이는 화면은 이전 빌드입니다.\n터미널에서 아래를 실행해 주십시오.\n\n  cd ~/쿠팡윙스AI/app && npm run build`,
        buttons: ["그래도 열기"],
      });
    }
    w.loadURL(URL);
  } catch (err) {
    dialog.showErrorBox(
      "시작하지 못했습니다",
      `Next.js 서버가 응답하지 않습니다.\n\n${err.message}`,
    );
    app.quit();
  }
});

app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});
app.on("before-quit", stopServer);
process.on("exit", stopServer);

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    const w = createWindow();
    w.loadURL(URL);
  }
});
