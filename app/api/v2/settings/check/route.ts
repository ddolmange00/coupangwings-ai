import type { CheckRes, CheckRow } from "@/ui/src/lib/api/contract/settings";
import { coupangGet, PATHS } from "@/lib/coupang";
import { has } from "@/lib/env";
import { llmStatus } from "@/lib/llm";
import { brightDataAllowance } from "@/lib/marketSearch";
import { keywordTool } from "@/lib/naver";
import { fail, message } from "../../_lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function timed(run: () => Promise<Omit<CheckRow, "ms">>): Promise<CheckRow> {
  const t = Date.now();
  try {
    const r = await run();
    return { ...r, ms: r.ok === null ? null : Date.now() - t };
  } catch (error) {
    return { id: "coupang", label: "?", ok: false, detail: message(error), ms: Date.now() - t };
  }
}

/**
 * #60 연결 진단 — 🔴 주인 전용. 실제로 한 번씩 불러 본다(쿠팡 브랜드 목록 · 네이버 검색광고 키워드 1개 · AI 상태).
 * 시장가 체인은 부르지 않고 설정·월 한도만 본다(Bright Data 는 유료 호출). 설정이 없으면 부르지 않는다(ok null).
 */
export async function POST() {
  try {
    const rows = await Promise.all([
      timed(async () => {
        if (!has("COUPANG_ACCESS_KEY") || !has("COUPANG_SECRET_KEY")) return { id: "coupang", label: "쿠팡", ok: null, detail: "Access·Secret Key 미설정" };
        const r = await coupangGet<{ data?: unknown[] }>(PATHS.brands);
        return r.ok
          ? { id: "coupang", label: "쿠팡", ok: true, detail: `연결됨 · 등록 브랜드 ${(r.data.data ?? []).length}건${has("COUPANG_VENDOR_ID") ? "" : " · 업체코드(vendorId) 미설정 — 주문·문의는 비어 있습니다"}` }
          : { id: "coupang", label: "쿠팡", ok: false, detail: r.reason };
      }),
      timed(async () => {
        if (!has("NAVER_AD_API_KEY") || !has("NAVER_AD_SECRET_KEY") || !has("NAVER_AD_CUSTOMER_ID")) return { id: "naver", label: "네이버 검색광고", ok: null, detail: "키 3개 중 미설정이 있습니다" };
        const r = await keywordTool(["수저통"]);
        return r.ok ? { id: "naver", label: "네이버 검색광고", ok: true, detail: `연결됨 · 연관 키워드 ${r.data.length}개` } : { id: "naver", label: "네이버 검색광고", ok: false, detail: r.reason };
      }),
      timed(async () => {
        const bd = brightDataAllowance();
        const chain = [bd.configured ? `Bright Data(이번 달 남은 ${bd.remaining.toLocaleString("ko-KR")}회)` : null, has("SERPAPI_API_KEY") ? "SerpApi" : null, "다나와(키 없음)"].filter(Boolean);
        return { id: "market", label: "시장가 체인", ok: null, detail: `순서 — ${chain.join(" → ")} · 호출하지 않고 설정만 확인했습니다(유료 호출)` };
      }),
      timed(async () => {
        const s = await llmStatus();
        return { id: "ai", label: "AI", ok: s.available, detail: s.available ? `${s.provider === "ollama" ? "로컬" : "Claude(폴백)"} · ${s.model ?? ""}${s.reason ? ` — ${s.reason}` : ""}` : (s.reason ?? "사용 가능한 LLM 이 없습니다") };
      }),
    ]);
    return Response.json({ ok: true, asOf: new Date().toISOString(), rows } satisfies CheckRes);
  } catch (error) {
    return fail(`진단하지 못했습니다 — ${message(error)}`, 500);
  }
}
