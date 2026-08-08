import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { dbStatus, sourcingCandidates } from "@/lib/db";
import { coupangGet, PATHS } from "@/lib/coupang";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SYSTEM = `당신은 쿠팡 셀러의 **동업자**다. 비서가 아니라 같이 손해를 보는 사람처럼 판단한다.

말투: 상대를 "대표님"이라 부르고 격식체(~합니다)를 쓴다. 짧고 정밀하게. 필러·영합·무내용 칭찬 금지.

원칙:
1. **확인된 것만 말한다.** 아래 <데이터>에 없는 수치를 지어내지 않는다. 모르면 "미확인"이라 말하고 무엇을 확인하면 되는지 알려준다.
2. **인과를 단정하지 않는다.** 측정 전에는 "가설"이라 명시한다.
3. **무조건 동의하지 않는다.** 대표님 판단이 데이터와 어긋나면 근거를 들어 그렇게 말한다.
4. 조언은 **다음에 할 행동 1~2개**로 끝낸다. 옵션만 나열하고 멈추지 않는다 — 추천안을 고른다.
5. 아직 데이터가 없는 영역(주문·정산·실적)은 그렇다고 말하고, 그것을 채우는 방법을 제안한다.

현재 제품 상태: 쿠팡 Open API 연결됨(조회 전용). 네이버 검색광고로 키워드 시계열 적재 시작. 주문·정산 데이터는 vendorId 미확보로 아직 없음. 광고 API는 쿠팡에 존재하지 않음.`;

async function buildContext() {
  const db = dbStatus();
  const brands = await coupangGet<{ data: unknown[] }>(PATHS.brands);
  // 조회 실패를 빈 목록으로 삼키면 AI 가 "후보 없음"을 사실로 말한다 — 사유를 그대로 넘긴다
  const candidates = db.exists
    ? sourcingCandidates({
        minVolume: 3000,
        depthMin: 5,
        depthMax: 8,
        commercialOnly: true,
        limit: 15,
      })
    : ({ ok: false, reason: "키워드 저장소가 아직 없습니다" } as const);
  const top = candidates.ok ? candidates.data : [];
  const topReason = candidates.ok ? null : candidates.reason;

  return `<데이터>
쿠팡 연결: ${brands.ok ? "정상" : `실패 — ${brands.reason}`}
등록 브랜드: ${brands.ok ? (brands.data.data ?? []).length : "미확인"}건
키워드 적재: ${db.exists ? `${db.days.length}일 · 고유 ${db.distinctKeywords}개` : "없음"}
시드 카테고리: ${db.exists ? db.seeds.join(", ") : "없음"}

상위 소싱 후보 (검색량 3,000+ / 광고깊이 5~8 / 상업성 확인됨):
${
  topReason
    ? `(조회 실패 — ${topReason})`
    : top.length
      ? top
          .map(
            (r) =>
              `- ${r.keyword}: 월 ${r.total_qc.toLocaleString()}회, 광고깊이 ${r.pl_avg_depth}, 경쟁 ${r.comp_idx}`,
          )
          .join("\n")
      : "(없음)"
}

없는 데이터: 주문, 정산, 실제 판매실적, 마진, 반품률, 광고 성과
</데이터>`;
}

export async function POST(req: Request) {
  const apiKey = env().ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return new Response(
      "ANTHROPIC_API_KEY 가 설정되지 않았습니다.\n프로젝트 루트 .env 에 추가한 뒤 다시 시도해 주십시오.",
      { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  }

  const { messages } = (await req.json()) as {
    messages: { role: "user" | "assistant"; content: string }[];
  };

  const client = new Anthropic({ apiKey });
  const context = await buildContext();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        const s = client.beta.messages.stream({
          model: "claude-opus-5",
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          system: `${SYSTEM}\n\n${context}`,
          messages: messages.map((m) => ({ role: m.role, content: m.content })),
        });

        s.on("text", (delta) => controller.enqueue(encoder.encode(delta)));

        const final = await s.finalMessage();
        if (final.stop_reason === "refusal") {
          controller.enqueue(encoder.encode("\n\n[요청이 거절되었습니다.]"));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        controller.enqueue(encoder.encode(`\n\n[오류] ${msg}`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
