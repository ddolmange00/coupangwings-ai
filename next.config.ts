import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Electron 배포에는 추적된 런타임 파일만 넣는다. public/.next/static 은
  // scripts/prepare-standalone.mjs 가 standalone 트리에 복사한다.
  output: "standalone",
  serverExternalPackages: ["sharp"],
  /**
   * 🔴 배포물에 개인 데이터가 딸려 들어가는 것을 막는다.
   *    트레이서가 `data/sourcing.db`(개인 수집 DB)와 `crawler-dist/`(크롤러 exe 47MB)를
   *    standalone 트리로 복사했는데, 런타임은 둘 다 그 사본을 쓰지 않는다 —
   *    데이터는 KAIBRA_DATA_DIR(userData), 크롤러는 KAIBRA_CRAWLER_PATH(resources/crawler)다.
   *    즉 죽은 사본이면서 개인정보 유출 경로였다.
   *    키는 라우트 글로브(picomatch, contains 매칭)라 '*' 가 전 라우트 + next-server 트레이스를 덮는다.
   *    ⚠️ Windows 한계(실측 2026-08-16, next 16.3.0): collect-build-traces.js 가 값을
   *       `path.join(dir, exclude)` 로 절대경로화하면서 구분자가 `\` 가 되고, picomatch 는 그것을
   *       이스케이프로 읽어 **어떤 파일과도 매칭되지 않는다**(같은 패턴을 `/` 로 주면 true).
   *       즉 win32 빌드에서는 이 설정이 무력하다 — 개인 DB 제거를 여기에만 의존하지 말 것.
   *    ⚠️ `defaults/` 는 제외하지 않는다 — scripts/prepare-standalone.mjs 가 직접 복사하는
   *       읽기 전용 기준 자료(lib/paths.ts:readableDataPath)라 트레이싱과 무관하다.
   */
  outputFileTracingExcludes: {
    "*": ["data/**", "crawler-dist/**", "incoming_crawlers/**"],
  },
};

export default nextConfig;
