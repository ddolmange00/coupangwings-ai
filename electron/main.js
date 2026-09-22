// DDOL X 윙스 — Electron 메인 프로세스.
// Next.js standalone 서버를 Electron의 Node 런타임으로 실행해 별도 Node 설치 없이 동작한다.
const { app, BrowserWindow, shell, dialog, Menu } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const HOST = "127.0.0.1";
const isDev = !app.isPackaged;
let port = 3111;
let appUrl = `http://${HOST}:${port}`;
let win = null;
let server = null;

const userDataOverride = process.env.KAIBRA_USER_DATA_DIR?.trim();
if (userDataOverride) {
  const isolatedUserData = path.resolve(userDataOverride);
  const isolatedLogs = path.join(isolatedUserData, "logs");
  fs.mkdirSync(isolatedLogs, { recursive: true });
  app.setPath("userData", isolatedUserData);
  app.setPath("logs", isolatedLogs);
} else {
  // 브랜드명을 DDOL X 윙스로 바꿔도 기존 카이브라 AI 데이터/설정은 그대로 읽는다.
  // 새 설치는 새 productName 기본 경로를 쓰고, 기존 폴더가 있는 사용자만 호환 경로를 유지한다.
  const legacyUserData = path.join(app.getPath("appData"), "카이브라 AI");
  if (fs.existsSync(legacyUserData)) {
    const legacyLogs = path.join(legacyUserData, "logs");
    fs.mkdirSync(legacyLogs, { recursive: true });
    app.setPath("userData", legacyUserData);
    app.setPath("logs", legacyLogs);
  }
}

// 🔴 중복 실행 잠금. quit()은 비동기라 whenReady 가 그 사이 실행돼 창을 만들다
//    종료와 경합하면 "시작하지 못했습니다(ERR_FAILED)" 에러 대화상자가 떴다(실사고 2026-08-17).
//    잠금에 실패한 인스턴스는 아무것도 하지 말고 조용히 꺼져야 한다.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

function runtimeRoot() {
  return isDev
    ? path.join(__dirname, "..", ".next", "standalone")
    : path.join(process.resourcesPath, "app");
}

function logPath() {
  return path.join(app.getPath("logs"), "DDOL-X-Wings.log");
}

function log(message) {
  try {
    const file = logPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // 로깅 실패가 앱 실행을 막지는 않는다.
  }
}

function probePort(preferred) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, HOST, () => {
        const address = fallback.address();
        const selected = typeof address === "object" && address ? address.port : preferred;
        fallback.close(() => resolve(selected));
      });
    });
    probe.listen(preferred, HOST, () => probe.close(() => resolve(preferred)));
  });
}

function waitForServer(timeoutMs = 60_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      http
        .get(appUrl, (response) => {
          response.resume();
          resolve();
        })
        .on("error", () => {
          if (Date.now() - started > timeoutMs) reject(new Error("내장 서버 응답 시간 초과"));
          else setTimeout(tick, 350);
        });
    };
    tick();
  });
}

function findRuntime() {
  if (process.platform !== "darwin") {
    return { command: process.execPath, electronAsNode: true };
  }
  const result = spawnSync("/usr/bin/env", ["sh", "-lc", "command -v node"], {
    encoding: "utf8",
  });
  const found = (result.stdout || "").trim().split("\n").pop();
  if (result.status === 0 && found && fs.existsSync(found)) {
    return { command: found, electronAsNode: false };
  }
  return { command: process.execPath, electronAsNode: true };
}

function startServer() {
  const root = runtimeRoot();
  const entry = path.join(root, "server.js");
  if (!fs.existsSync(entry)) {
    throw new Error(`${entry}가 없습니다. npm run build:app을 먼저 실행하십시오.`);
  }

  const runtime = findRuntime();
  const userData = app.getPath("userData");
  const dataDirectory = path.join(userData, "data");
  fs.mkdirSync(dataDirectory, { recursive: true });
  const childEnv = {
    ...process.env,
    NODE_ENV: "production",
    HOSTNAME: HOST,
    PORT: String(port),
    KAIBRA_CONFIG_DIR: userData,
    KAIBRA_DATA_DIR: dataDirectory,
    KAIBRA_PLATFORM: process.platform,
  };
  const crawlerPath = isDev
    ? path.join(__dirname, "..", "crawler-dist", "kaibra-crawler.exe")
    : path.join(process.resourcesPath, "crawler", "kaibra-crawler.exe");
  if (fs.existsSync(crawlerPath)) childEnv.KAIBRA_CRAWLER_PATH = crawlerPath;
  if (runtime.electronAsNode) childEnv.ELECTRON_RUN_AS_NODE = "1";
  else delete childEnv.ELECTRON_RUN_AS_NODE;

  log(`runtimeRoot=${root}`);
  log(`server=${entry}`);
  log(`dataDir=${dataDirectory}`);
  log(`runtime=${runtime.command} electronAsNode=${runtime.electronAsNode}`);
  server = spawn(runtime.command, [entry], {
    cwd: root,
    env: childEnv,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (data) => log(`[next] ${String(data).trim()}`));
  server.stderr.on("data", (data) => log(`[next:err] ${String(data).trim()}`));
  server.on("error", (error) => log(`[spawn:error] ${error.message}`));
  server.on("exit", (code, signal) => log(`[next:exit] code=${code} signal=${signal}`));
}

function stopServer() {
  if (!server || server.killed) return;
  server.kill();
  server = null;
}

function isInternalUrl(value) {
  try {
    return new URL(value).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: "DDOL X 윙스",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" } : {}),
    // Windows: "파일 편집 보기" 네이티브 메뉴줄이 앱 상단에 상시 노출돼 사이드바와
    // 어긋나 보였다(대표님 실측 스크린샷). 메뉴는 숨기고 Alt 키로만 연다 —
    // 단축키(Ctrl+R 새로고침, F12 개발자도구 등)는 메뉴가 살아 있어 그대로 동작한다.
    autoHideMenuBar: process.platform !== "darwin",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: "#0a0a0a",
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => {
    win = null;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isInternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (isInternalUrl(url)) return;
    event.preventDefault();
    void shell.openExternal(url);
  });
  return win;
}

function buildMenu() {
  const appMenu = {
    label: process.platform === "darwin" ? "DDOL X 윙스" : "파일",
    submenu: [
      ...(process.platform === "darwin"
        ? [{ role: "about", label: "DDOL X 윙스 정보" }, { type: "separator" }]
        : []),
      { role: "quit", label: "종료" },
    ],
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      appMenu,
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
      {
        label: "보기",
        submenu: [
          { role: "reload", label: "새로고침" },
          { role: "toggleDevTools", label: "개발자 도구" },
          { type: "separator" },
          { role: "resetZoom", label: "실제 크기" },
          { role: "zoomIn", label: "확대" },
          { role: "zoomOut", label: "축소" },
          { role: "togglefullscreen", label: "전체 화면" },
        ],
      },
    ]),
  );
}

app.whenReady().then(async () => {
  // 두 번째 인스턴스 — 위에서 quit() 예약됨. 창·서버를 만들지 않고 종료를 기다린다.
  if (!hasSingleInstanceLock) return;
  try {
    app.setAppUserModelId("kr.coupangwings.ai");
    app.dock?.setIcon(path.join(__dirname, "icon.png"));
    buildMenu();
    port = await probePort(3111);
    appUrl = `http://${HOST}:${port}`;
    const window = createWindow();
    await window.loadURL(
      "data:text/html;charset=utf-8," +
        encodeURIComponent(`<html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#e5e5e5;font-family:system-ui,sans-serif"><div style="text-align:center"><div style="font-weight:800;letter-spacing:.08em">DDOL X <span style="color:#14b8a6">윙스</span></div><div style="margin-top:10px;font-size:12px;color:#737373">시작하는 중…</div></div></body></html>`),
    );
    startServer();
    await waitForServer();
    await window.loadURL(appUrl);
    log(`[startup] ready url=${appUrl}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`[startup:error] ${message}`);
    dialog.showErrorBox("시작하지 못했습니다", `${message}\n\n로그: ${logPath()}`);
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && server) {
    const window = createWindow();
    void window.loadURL(appUrl);
  }
});
app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});
app.on("before-quit", stopServer);
process.on("exit", stopServer);
