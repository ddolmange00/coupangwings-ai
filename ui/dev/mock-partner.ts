import type { Note, RoadmapRes, RoadmapStage } from "../src/lib/api/contract/partner.ts";

/** 가짜 S13 응답(dev:mock 전용) — 상담은 글자를 조금씩 흘려보낸다 */
const now = () => new Date().toISOString();
const checked: Record<string, boolean> = { "biz-reg": true, "telecom-reg": true, "consign-notice": true };
let notes: Note[] = [
  { id: "n1", text: "수저통 공급사(도매매 ○○) — 10월부터 단가 5% 인상 예고. 판매가 재점검", tag: "원가", createdAt: now(), updatedAt: new Date(Date.now() - 26 * 3600_000).toISOString() },
];
type StageSeed = Omit<RoadmapStage, "done" | "total" | "items"> & { items: { id: string; label: string; why: string; href: string | null; optional: boolean }[] };
const STAGES: StageSeed[] = [
  { id: "s0", title: "0단계 · 준비", range: "등록 전", items: [
    { id: "biz-reg", label: "사업자등록 (업종코드 525101)", why: "통신판매 사업자 자격 요건.", href: null, optional: false },
    { id: "telecom-reg", label: "통신판매업 신고", why: "연매출 1.2억 규모는 신고 면제 대상이 아니다.", href: null, optional: false },
    { id: "consign-notice", label: "위탁판매 고지 문구 확인", why: "고지 없이 배송정보를 넘기면 개인정보보호법 위반.", href: "/products/new", optional: false },
    { id: "margin-floor", label: "마진 하한 설정", why: "쿠팡 가격조정 자동 하향이 실존 위협 — 하한이 있어야 감시가 된다.", href: "/settings", optional: false },
  ] },
  { id: "s1", title: "1단계 · 첫 매출", range: "월 0~300만", items: [
    { id: "first-10", label: "상품 10개 등록", why: "노출·전환 데이터를 모으려면 최소 표본이 필요하다.", href: "/products", optional: false },
    { id: "cs-24h", label: "문의 24시간 안 답변 습관", why: "판매자 점수에 바로 반영된다.", href: "/cs", optional: false },
  ] },
  { id: "s2", title: "2단계 · 반복 판매", range: "월 300~1,000만", items: [
    { id: "profit-check", label: "상품별 실마진 점검", why: "매출이 늘수록 적자 상품이 묻힌다.", href: "/profit", optional: false },
  ] },
];
function roadmap(): RoadmapRes {
  const stages: RoadmapStage[] = STAGES.map((s) => {
    const items = s.items.map((i) => ({ ...i, checked: Boolean(checked[i.id]) }));
    const req = items.filter((i) => !i.optional);
    return { ...s, items, done: req.filter((i) => i.checked).length, total: req.length };
  });
  const cur = stages.find((s) => s.done < s.total) ?? stages[stages.length - 1]!;
  return { ok: true, asOf: now(), stages, currentId: cur.id, nextId: cur.items.find((i) => !i.optional && !i.checked)?.id ?? null, updatedAt: now() };
}

export function handlePartner(method: string, url: URL, body: string, res: import("node:http").ServerResponse): { status: number; body: unknown } | "streamed" | null {
  const p = url.pathname;
  if (p === "/api/v2/llm/status") return { status: 200, body: { ok: true, asOf: now(), available: true, provider: "ollama", model: "qwen3:14b", reason: null } };
  if (p === "/api/v2/partner/roadmap" && method === "GET") return { status: 200, body: roadmap() };
  if (p === "/api/v2/partner/roadmap" && method === "PUT") {
    const b = JSON.parse(body) as { id: string; value: boolean };
    checked[b.id] = b.value;
    return { status: 200, body: roadmap() };
  }
  if (p === "/api/v2/partner/notes" && method === "GET") return { status: 200, body: { ok: true, asOf: now(), notes } };
  if (p === "/api/v2/partner/notes" && method === "POST") {
    const b = JSON.parse(body) as { action: string; id?: string; text?: string; tag?: string };
    if (b.action === "add") notes = [{ id: `n${Date.now()}`, text: (b.text ?? "").trim(), tag: (b.tag ?? "").trim(), createdAt: now(), updatedAt: now() }, ...notes];
    else if (b.action === "update") notes = notes.map((n) => (n.id === b.id ? { ...n, text: b.text ?? n.text, tag: b.tag ?? n.tag, updatedAt: now() } : n));
    else if (b.action === "delete") notes = notes.filter((n) => n.id !== b.id);
    return { status: 200, body: { ok: true, asOf: now(), notes } };
  }
  if (p === "/api/v2/partner/playbook") {
    return { status: 200, body: { ok: true, asOf: now(), source: "docs/SOURCING-REPORT.md", reason: null, cards: [
      { id: "p1", title: "최저가 싸움은 피한다", summary: "추천가는 시장 분포 25% 자리", tag: "가격", evidence: "시장 표본 42개", body: ["최저가 1위는 광고비로 마진이 사라진다", "25% 자리 = 진입 가능 + 마진 유지"] },
      { id: "p2", title: "위탁은 회전, 사입은 확정", summary: "위탁 10% · 사입 15% 하한", tag: "마진", evidence: "대표님 2026-09-21 확정", body: ["사입은 MOQ×단가만큼 돈이 묶인다"] },
    ] } };
  }
  if (p === "/api/v2/partner/chat" && method === "POST") {
    const answer = "결론부터 말씀드리겠습니다.\n\n1. 검수 대기 초안 7건을 오늘 처리하십시오 — 등록까지 가야 매출이 생깁니다.\n2. 원가 미입력 상품의 원가를 채우십시오 — 실마진이 미확인입니다.\n3. 문의 24시간 안 답변을 지키십시오.\n\n최근 30일 매출은 <데이터>에 있는 그대로 2,612,000원이며, 목표까지 차이는 7,388,000원입니다.";
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "X-Kaibra-Provider": "ollama", "X-Kaibra-Model": "qwen3:14b" });
    let i = 0;
    const t = setInterval(() => {
      res.write(answer.slice(i, i + 12));
      i += 12;
      if (i >= answer.length) {
        clearInterval(t);
        res.end();
      }
    }, 40);
    return "streamed";
  }
  return null;
}
