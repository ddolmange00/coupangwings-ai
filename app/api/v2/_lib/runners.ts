import { NextRequest } from "next/server";
import { POST as multiSourcePost } from "@/app/api/multi-source/route";
import { POST as marketRefreshPost } from "@/app/api/market-refresh/route";
import { POST as supplyRefreshPost } from "@/app/api/supply-refresh/route";
import { POST as extractPost } from "@/app/api/products/extract/route";
import { POST as matchRunPost } from "@/app/api/keyword-match-run/route";
import { readRun } from "@/lib/extractionRun";
import type { MultiSourcePayload } from "@/lib/multiSource";
import { SOURCE_LABEL, isSourcePlatform } from "@/lib/multiSource";
import type { LookupRunners, StepOutcome } from "./lookup";

/**
 * #15·#16 의 실제 조회 — **기존 라우트의 POST 를 그대로 부른다**(C-1: 과도기에는 기존 Node 로직을 감싼다).
 * 조회 로직(다중 소스 run·자동 추출 run)이 라우트 파일 안에만 있고 route.ts 는 다른 이름을 export 할 수 없어,
 * 같은 동작을 보장하는 길은 그 핸들러를 부르는 것뿐이다 — 캐시·동시 실행 합류·캐시 무효화·저장까지 옛 버튼과 같다.
 */

const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const read = async <T>(res: Response): Promise<T> => (await res.json()) as T;

const platformLabel = (platform: string) => (isSourcePlatform(platform) ? SOURCE_LABEL[platform] : platform);

async function source(keyword: string, mode: "quick" | "full", refresh: boolean): Promise<StepOutcome> {
  const body = await read<MultiSourcePayload | { ok: false; reason: string }>(
    await multiSourcePost(post("/api/multi-source", { keyword, mode, refresh })),
  );
  if (!("attempts" in body)) return { ok: false, count: null, reason: body.reason };
  const failures = body.attempts.filter((a) => !a.ok).map((a) => `${platformLabel(a.platform)} — ${a.reason || "사유 미기록"}`);
  const notes = [
    ...(body.cached ? ["저장분(유효기간 안)을 썼습니다 — 새로 받으려면 다시 조회(refresh)"] : []),
    ...(failures.length ? [`실패: ${failures.join(" | ")}`] : []),
  ];
  return {
    ok: body.ok,
    count: body.items.filter((item) => item.matchStatus !== "excluded").length,
    reason: notes.length ? notes.join(" · ") : null,
  };
}

async function market(keyword: string): Promise<StepOutcome> {
  const body = await read<{ ok: boolean; sampleN?: number; reason?: string; joined?: boolean }>(
    await marketRefreshPost(post("/api/market-refresh", { keyword })),
  );
  return {
    ok: body.ok,
    count: body.sampleN ?? null,
    reason: body.ok ? (body.joined ? "진행 중이던 같은 조회에 합류했습니다" : null) : (body.reason ?? "시장가 수집 실패(사유 미기록)"),
  };
}

async function supply(keyword: string): Promise<StepOutcome> {
  const body = await read<{ ok: boolean; rowsWritten?: number; failed?: number; notes?: string[]; reason?: string }>(
    await supplyRefreshPost(post("/api/supply-refresh", { keyword })),
  );
  if (!body.ok) return { ok: false, count: null, reason: body.reason ?? "공급 수집 실패(사유 미기록)" };
  return {
    ok: (body.failed ?? 0) === 0,
    count: body.rowsWritten ?? null,
    reason: (body.failed ?? 0) > 0 ? (body.notes ?? []).join(" | ") || "일부 실패(사유 미기록)" : null,
  };
}

async function detail(keyword: string): Promise<StepOutcome & { started: boolean }> {
  const body = await read<{ ok: boolean; started?: boolean; reason?: string }>(
    await extractPost(post(`/api/products/extract?keyword=${encodeURIComponent(keyword)}`, undefined)),
  );
  return {
    ok: body.ok,
    started: Boolean(body.started),
    count: null,
    reason: body.ok ? (body.started ? null : (body.reason ?? null)) : (body.reason ?? "상세 확인 시작 실패(사유 미기록)"),
  };
}

async function match(keyword: string): Promise<StepOutcome & { total: number | null; failed: number | null }> {
  const body = await read<{ ok: boolean; rowsWritten?: number; failed?: number; notes?: string[]; reason?: string }>(
    await matchRunPost(post("/api/keyword-match-run", { keyword })),
  );
  if (!body.ok) return { ok: false, count: null, total: null, failed: null, reason: body.reason ?? "대조 실패(사유 미기록)" };
  const failed = body.failed ?? 0;
  return {
    ok: failed === 0,
    // done = 저장한 대조 행(product_match) 수 · failed = 대조에 실패한 키워드 수(collectMatchForKeyword StageResult)
    count: body.rowsWritten ?? null,
    total: null,
    failed,
    reason: failed > 0 ? (body.notes ?? []).join(" | ") || "대조 일부 실패(사유 미기록)" : null,
  };
}

export const realRunners: LookupRunners = { source, market, supply, detail, match, extraction: readRun };
