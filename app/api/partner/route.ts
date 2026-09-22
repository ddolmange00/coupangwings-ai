import Anthropic from "@anthropic-ai/sdk";
import { env, has } from "@/lib/env";
import { dbStatus, sourcingCandidates } from "@/lib/db";
import { coupangGet, PATHS } from "@/lib/coupang";
import { fetchRevenue, unwrap, type RevenueItem } from "@/lib/coupangOps";
import { readCosts } from "@/lib/costs";
import { readGrowth, readNotes } from "@/lib/growth";
import { llmStatus, ollamaChat, ollamaTextStream, type ChatMessage } from "@/lib/llm";
import { readSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SYSTEM = `당신은 쿠팡 셀러 대표님의 매출 관리 비서이자 냉정한 동업자다.

말투: 상대를 "대표님"이라 부르고 격식체(~합니다)를 쓴다. 결론부터 짧고 정밀하게 말한다. 필러·영합·무내용 칭찬은 하지 않는다.

원칙:
1. <데이터>에 있는 사실과 계산만 사용한다. 없는 수치는 "미확인"이라고 쓴다.
2. 검색량은 수요 신호이지 판매 보장이 아니다. 인과와 매출을 예측하지 않는다.
3. 대표님의 판단이 데이터와 어긋나면 근거를 들어 반대한다.
4. 조언은 우선순위를 정하고, 마지막에 지금 실행할 행동 1~3개로 끝낸다.
5. 외부 전송·상품 수정·주문 승인은 제안만 하고 직접 실행했다고 말하지 않는다.
6. API나 AI 연결 설정이 빠졌다면 파일 편집이 아니라 앱의 "설정" 화면을 안내한다.
7. "원가 입력 상품" 수를 "원가 미입력 상품" 수로 뒤집어 해석하지 않는다. 미입력 수는 별도 근거가 없으면 미확인이다.
8. 데이터에 0으로 적힌 값도 문맥상 다른 지표의 0건이라고 바꾸지 않는다.`;

async function buildContext() {
  const db = dbStatus();
  const settings = readSettings();
  const growth = readGrowth();
  const notes = readNotes().slice(0, 12);
  const costs = readCosts();
  const [brands, revenueRaw] = await Promise.all([
    coupangGet<{ data: unknown[] }>(PATHS.brands),
    has("COUPANG_VENDOR_ID")
      ? fetchRevenue(30)
      : Promise.resolve({ ok: false, status: null, reason: "COUPANG_VENDOR_ID 미설정" } as const),
  ]);
  const revenue = unwrap<RevenueItem>(revenueRaw);
  const sales = revenue.error
    ? null
    : revenue.rows.reduce((sum, row) => sum + (row.saleAmount ?? row.settlementAmount ?? 0), 0);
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
  const completed = Object.entries(growth.checked)
    .filter(([, value]) => value)
    .map(([key]) => key);

  return `<데이터 기준시각="${new Date().toISOString()}">
쿠팡 연결: ${brands.ok ? "정상" : `실패 — ${brands.reason}`}
등록 브랜드: ${brands.ok ? (brands.data.data ?? []).length : "미확인"}건
최근 30일 매출: ${sales === null ? `미확인 — ${revenue.error}` : `${sales.toLocaleString("ko-KR")}원`}
이번달 목표: ${settings.monthlyTarget.toLocaleString("ko-KR")}원${settings.updatedAt ? " (직접 설정)" : " (기본값·미설정)"}
목표까지 단순 차이: ${sales === null ? "미확인" : `${Math.max(0, settings.monthlyTarget - sales).toLocaleString("ko-KR")}원`}
원가 입력 상품: ${Object.keys(costs).length}개

키워드 적재: ${db.exists ? `${db.days.length}일 · 고유 ${db.distinctKeywords}개` : `없음${db.reason ? ` — ${db.reason}` : ""}`}
소싱 범위: ${settings.sourcingFocus.length ? `켜진 수집 시장 ${settings.sourcingFocus.join(", ")} (미리 정한 상위>중위>하위 트리 안에서만 수집)` : "켜진 수집 시장 없음 — 사용자 추가 시드만 수집"} (사용자가 '최신 수집'을 실행할 때만 수집)
사용자 추가 시드: ${settings.sourcingSeeds.length ? settings.sourcingSeeds.join(", ") : "없음"}
상위 소싱 후보 (월검색 3,000+ / 광고깊이 5~8 / 광고 클릭 있음):
${candidates.ok
    ? top.length
      ? top.map((row) => `- ${row.keyword}: 월 ${row.total_qc.toLocaleString()}회, 광고깊이 ${row.pl_avg_depth}, 경쟁 ${row.comp_idx}`).join("\n")
      : "(조건 통과 후보 없음)"
    : `(조회 실패 — ${candidates.reason})`}

성장 로드맵 완료: ${completed.length}개${completed.length ? ` — ${completed.join(", ")}` : ""}
최근 메모:
${notes.length ? notes.map((note) => `- ${note.tag ? `[${note.tag}] ` : ""}${note.text}`).join("\n") : "(없음)"}

항상 미확인으로 둘 것: 쿠팡 광고 성과, 미래 판매량, 전환율, 원가 미입력 상품의 실제 마진
</데이터>`;
}

function cloudStream(messages: ChatMessage[], context: string): ReadableStream<Uint8Array> {
  const client = new Anthropic({ apiKey: env().ANTHROPIC_API_KEY });
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        const stream = client.beta.messages.stream({
          model: env().ANTHROPIC_MODEL || "claude-opus-5",
          max_tokens: 8000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          system: `${SYSTEM}\n\n${context}`,
          messages,
        });
        stream.on("text", (delta) => controller.enqueue(encoder.encode(delta)));
        await stream.finalMessage();
      } catch (error) {
        controller.enqueue(
          encoder.encode(`\n\n[Claude 오류] ${error instanceof Error ? error.message : String(error)}`),
        );
      } finally {
        controller.close();
      }
    },
  });
}

export async function POST(req: Request) {
  let body: { messages?: ChatMessage[] };
  try {
    body = (await req.json()) as { messages?: ChatMessage[] };
  } catch {
    return new Response("JSON 본문이 필요합니다", { status: 400 });
  }
  const messages = (body.messages ?? [])
    .filter(
      (message): message is ChatMessage =>
        (message?.role === "user" || message?.role === "assistant") &&
        typeof message.content === "string" &&
        Boolean(message.content.trim()),
    )
    .slice(-30)
    .map((message) => ({ ...message, content: message.content.slice(0, 20_000) }));
  if (!messages.length) return new Response("messages가 필요합니다", { status: 400 });

  const context = await buildContext();
  const status = await llmStatus();
  if (status.provider === "ollama" && status.model) {
    try {
      const local = await ollamaChat(`${SYSTEM}\n\n${context}`, messages, { stream: true });
      if (!local.body) throw new Error("Ollama 응답 본문이 없습니다");
      return new Response(ollamaTextStream(local.body), {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Kaibra-Provider": "ollama",
          "X-Kaibra-Model": status.model,
        },
      });
    } catch (error) {
      if (!env().ANTHROPIC_API_KEY) {
        return new Response(
          `로컬 LLM 호출 실패 — ${error instanceof Error ? error.message : String(error)}`,
          { status: 503 },
        );
      }
    }
  }

  if (env().ANTHROPIC_API_KEY) {
    const model = env().ANTHROPIC_MODEL || "claude-opus-5";
    return new Response(cloudStream(messages, context), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Kaibra-Provider": "anthropic",
        "X-Kaibra-Model": model,
      },
    });
  }

  return new Response(status.reason ?? "사용 가능한 LLM이 없습니다", { status: 503 });
}
