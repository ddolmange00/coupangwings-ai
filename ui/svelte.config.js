import adapter from "@sveltejs/adapter-static";

/**
 * SPA — 서버 렌더 없음. 정적 파일을 Rust 게이트웨이(ddolx-server)가 서빙하고, 모르는 경로는 index.html 로 떨어진다.
 * paths.base "/v2" 는 미리보기 기간 값이다(옛 Next 화면과 나란히 둔다). 전환 때 lead 가 "" 로 바꾼다.
 */
/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    adapter: adapter({ pages: "build", assets: "build", fallback: "index.html", precompress: false, strict: true }),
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
