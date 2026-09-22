import { NextRequest } from "next/server";
import {
  readSettings,
  writeSettings,
  writeSourcingSeeds,
  writeSourcingFocus,
  writeAdCvr,
  writeLlmClassifyLimit,
} from "@/lib/settings";
import { resolveFocusMarkets } from "@/lib/sourcingSeeds";

export const dynamic = "force-dynamic";

/** 목표 매출 한도 — 오타로 0원·1조원이 들어가 화면 산수가 무의미해지는 것을 막는다 */
const MIN = 100_000;
const MAX = 10_000_000_000;

export async function GET() {
  return Response.json({ ok: true, ...readSettings() });
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, reason: "JSON 본문이 필요합니다" }, { status: 400 });
  }

  const raw = (body as { monthlyTarget?: unknown })?.monthlyTarget;
  const seedInput = (body as { sourcingSeeds?: unknown })?.sourcingSeeds;
  const focusInput = (body as { sourcingFocus?: unknown })?.sourcingFocus;

  // LLM 분류 상한 — 저장된 값이 코드 기본값을 이기므로 화면에서 바꿀 길이 있어야 한다.
  const classifyInput = (body as { llmClassifyLimit?: unknown })?.llmClassifyLimit;
  if (classifyInput !== undefined) {
    const limit = Number(classifyInput);
    if (!Number.isFinite(limit) || limit <= 0 || limit > 1_000) {
      return Response.json(
        { ok: false, reason: "분류 상한은 1~1,000 사이의 값이어야 합니다" },
        { status: 400 },
      );
    }
    try {
      return Response.json({ ok: true, ...writeLlmClassifyLimit(limit) });
    } catch (error) {
      return Response.json(
        { ok: false, reason: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
  }

  // 광고 전환율 가정 — [가정]으로 표시되는 값이라 별도 분기(설계 design-ad-cost.md A6)
  const adCvrInput = (body as { adCvr?: unknown })?.adCvr;
  if (adCvrInput !== undefined) {
    const cvr = Number(adCvrInput);
    if (!Number.isFinite(cvr) || cvr <= 0 || cvr > 1) {
      return Response.json(
        { ok: false, reason: "전환율은 0보다 크고 100% 이하의 값이어야 합니다" },
        { status: 400 },
      );
    }
    try {
      return Response.json({ ok: true, ...writeAdCvr(cvr) });
    } catch (error) {
      return Response.json(
        { ok: false, reason: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
  }

  if (Array.isArray(focusInput)) {
    const focus = focusInput.filter((value): value is string => typeof value === "string");
    // 켜진 시장 = CURATED_MARKETS 라벨 정확 일치. 모르는 라벨은 저장하지 않고 거절한다 — 저장했다가 수집이 무시하면 조용한 누락이다.
    const { unknown } = resolveFocusMarkets(focus);
    if (unknown.length) {
      return Response.json(
        { ok: false, reason: `알 수 없는 수집 시장입니다 — ${unknown.join(", ")}` },
        { status: 400 },
      );
    }
    try {
      return Response.json({ ok: true, ...writeSourcingFocus(focus) });
    } catch (error) {
      return Response.json(
        { ok: false, reason: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
  }
  if (Array.isArray(seedInput)) {
    const seeds = seedInput.filter((value): value is string => typeof value === "string");
    if (seeds.length > 20) {
      return Response.json({ ok: false, reason: "사용자 추가 시드는 최대 20개입니다" }, { status: 400 });
    }
    try {
      return Response.json({ ok: true, ...writeSourcingSeeds(seeds) });
    } catch (error) {
      return Response.json(
        { ok: false, reason: error instanceof Error ? error.message : String(error) },
        { status: 400 },
      );
    }
  }
  const n = typeof raw === "string" ? Number(raw.replace(/[,\s원]/g, "")) : Number(raw);

  if (!Number.isFinite(n)) {
    return Response.json({ ok: false, reason: "숫자를 입력하십시오" }, { status: 400 });
  }
  if (n < MIN || n > MAX) {
    return Response.json(
      {
        ok: false,
        reason: `${MIN.toLocaleString("ko-KR")}원 ~ ${MAX.toLocaleString("ko-KR")}원 사이여야 합니다`,
      },
      { status: 400 },
    );
  }

  try {
    const saved = writeSettings(n);
    return Response.json({ ok: true, ...saved });
  } catch (e) {
    // 저장 실패를 성공처럼 보여주지 않는다 — 다음에 열면 옛 값이 그대로일 것이다
    return Response.json(
      { ok: false, reason: `저장 실패 — ${e instanceof Error ? e.message : String(e)}` },
      { status: 500 },
    );
  }
}
