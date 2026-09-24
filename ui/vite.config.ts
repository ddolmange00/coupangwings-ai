import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { mockApi } from "./dev/mock-api.ts";

/**
 * 개발 서버 두 가지.
 *   npm run dev       — /api 를 운영 게이트웨이(127.0.0.1:3000)로 프록시한다. 🔴 실데이터다 — 쓰기 버튼을 시험하지 않는다.
 *   npm run dev:mock  — 프록시를 끄고 /api/v2 를 가짜 응답으로 받는다(dev/mock-api.ts). 이름 저장·상태 띠 시험은 여기서만.
 *   빌드 미리보기도 같다: vite preview(운영 프록시) · vite preview --mode mock(가짜 응답).
 */
const API_PROXY = { "/api": { target: "http://127.0.0.1:3000", changeOrigin: false } };

export default defineConfig(({ mode }) => ({
  plugins: [...(mode === "mock" ? [mockApi()] : []), sveltekit()],
  server: mode === "mock" ? {} : { proxy: API_PROXY },
  preview: mode === "mock" ? {} : { proxy: API_PROXY },
}));
