import adapter from "@sveltejs/adapter-static";

/**
 * SPA — 서버 렌더 없음. 정적 파일을 Rust 게이트웨이(ddolx-server)가 서빙하고, 모르는 경로는 index.html 로 떨어진다.
 * paths.base "/v2" 는 미리보기 기간 값이다(옛 Next 화면과 나란히 둔다). 전환 때 lead 가 "" 로 바꾼다.
 */
/**
 * 산출 폴더 — 앱 갱신(scripts/update-app.ps1)은 UI_BUILD_DIR=build-next 로 지어 두고 서버를 멈춘 교체 창에서 build 와 바꿔 끼운다.
 * 게이트웨이가 읽는 ui/build 를 서버가 켜진 채 새로 지으면 새 화면이 옛 Node API 응답을 받아 깨진다.
 */
const out = process.env.UI_BUILD_DIR || "build";

/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    adapter: adapter({ pages: out, assets: out, fallback: "index.html", precompress: false, strict: true }),
    paths: { base: "/v2" },
    typescript: {
      // tests/ 는 node --test 가 타입을 벗겨 바로 돌린다(@types/node 는 의존성 목록 밖) — svelte-check 대상에서 뺀다.
      config: (tsconfig) => {
        tsconfig.exclude = [...(tsconfig.exclude ?? []), "../tests/**"];
        return tsconfig;
      },
    },
  },
};

export default config;
