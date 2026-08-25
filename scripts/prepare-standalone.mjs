import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const standalone = path.join(root, ".next", "standalone");

if (!fs.existsSync(path.join(standalone, "server.js"))) {
  throw new Error(".next/standalone/server.js가 없습니다. next build 결과를 확인하십시오.");
}

function replaceDir(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

replaceDir(path.join(root, "public"), path.join(standalone, "public"));
replaceDir(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"));
replaceDir(path.join(root, "defaults"), path.join(standalone, "defaults"));

// 트레이싱이 끌어온 개인 데이터·크롤러 사본 제거.
// next.config.ts 의 outputFileTracingExcludes 는 Windows 에서 경로 구분자 문제로
// 무력함이 실측됐다(picomatch 가 `\` 를 이스케이프로 해석) — 여기서 확실히 지운다.
// 런타임은 KAIBRA_DATA_DIR(userData)·KAIBRA_CRAWLER_PATH(resources/crawler)를 쓰므로
// 이 사본들은 소비되지 않는 죽은 데이터다(electron/main.js:114-128).
for (const dead of ["data", "crawler-dist", "incoming_crawlers"]) {
  fs.rmSync(path.join(standalone, dead), { recursive: true, force: true });
}

// 🔴 개발용 .env(시크릿 평문)가 next build 트레이싱으로 standalone 에 복사된다.
// 설치 앱은 %APPDATA%\카이브라 AI\.env(설정 화면이 쓰는 파일)에서 키를 읽으므로
// 이 사본은 소비되지 않으면서, 설치 폴더가 OneDrive 동기화 경로라 클라우드로
// 올라가는 유출 경로만 된다(2026-08-26 검수) — 배포물에서 지운다.
fs.rmSync(path.join(standalone, ".env"), { force: true });

console.log(`Electron runtime prepared: ${path.relative(root, standalone)}`);
