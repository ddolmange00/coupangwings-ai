import type { Connect, Plugin } from "vite";
import type { MeRes, RecentRes, SessionRes } from "../src/lib/api/contract/session.ts";
import type { JobState, StatusRes } from "../src/lib/api/contract/status.ts";
import type { Fail } from "../src/lib/api/contract/common.ts";
import type { GoogleShoppingRes } from "../src/lib/api/contract/google.ts";
import { handleSourcing } from "./mock-sourcing.ts";
import { handleDrafts, mockImage } from "./mock-drafts.ts";
import { handleProducts } from "./mock-products.ts";
import { handleOperationsSummary } from "./mock-operations-summary.ts";
import { handleFunnel } from "./mock-funnel.ts";
import { handleSkus } from "./mock-skus.ts";
import { handleOrders } from "./mock-orders.ts";
import { handleOperations } from "./mock-operations.ts";
import { handleResults } from "./mock-results.ts";
import { handleSetup } from "./mock-setup.ts";
import { handlePartner } from "./mock-partner.ts";
import { handleSettings } from "./mock-settings.ts";

type ServerResponse = Parameters<Connect.SimpleHandleFunction>[1];

/**
 * 가짜 /api/v2 — `npm run dev:mock` 에서만 켜진다(vite.config.ts). 운영 서버에 이름을 쓰지 않고 게이트·상태 띠를 시험하려고 둔다.
 * 운영 접속 기록에 시험 이름이 쌓이면 두 사람의 "최근 들어온 사람"에 뜬다 — 그래서 쓰기 시험은 여기서만 한다.
 *
 * 시나리오는 쿠키로 고른다(스크린샷 스크립트가 심는다):
 *   mock_status = idle(기본) · running · failed · statusfail · drop(열린 뒤 끊김 → 다시 연결 중) · closed(503 → 영구 종료)
 *   mock_recent = rows(기본) · empty · fail
 *   mock_log    = ok(기본) · fail(이름은 저장, 기록만 실패)
 *   mock_role   = owner(기본, 주인 포트) · anon(공개 포트 로그인 전 — 로그인 게이트) · partner(동업자 "민수")
 *   mock_today  = ok(기본) · novendor(쿠팡 업체코드 없음)
 *   mock_ops    = ok(기본) · fail · partial — 홈 방식별 요약(dev/mock-operations-summary.ts)
 *   mock_funnel = ok(기본) · fail · partial — 홈 판매 퍼널(dev/mock-funnel.ts)
 *   mock_sourcing = ok(기본) · nosnapshot · treefail — S2·S3 가짜 응답은 dev/mock-sourcing.ts · S7·S8 은 dev/mock-drafts.ts
 *   로그인 게이트 시험: mock_role=anon 에서 "민수"/"password1" 로 로그인, 가입 요청은 대기 → /__mock/approve 로 승인.
 * 이름 쿠키는 운영과 같은 kaibra_worker 를 쓴다(화면은 어차피 읽지 못한다 — httpOnly).
 */

const WORKER_COOKIE = "kaibra_worker";
const NAME_MAX = 20;

function cookies(req: Connect.IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    out.set(part.slice(0, at).trim(), decodeURIComponent(part.slice(at + 1).trim()));
  }
  return out;
}

/** lib/worker.ts normalizeWorkerName 과 같은 규칙·같은 거절 문장. */
function normalize(raw: unknown): { ok: true; name: string } | Fail {
  if (typeof raw !== "string") return { ok: false, reason: "이름은 글자로 보내야 합니다" };
  const name = raw.trim();
  if (!name) return { ok: false, reason: "이름을 입력하십시오 — 빈 값은 저장하지 않습니다" };
  if (/\p{C}/u.test(name)) return { ok: false, reason: "이름에 제어문자가 들어 있습니다 — 눈에 보이는 글자만 씁니다" };
  const length = [...name].length;
  if (length > NAME_MAX) return { ok: false, reason: `이름은 ${NAME_MAX}자 이하여야 합니다 — 지금 ${length}자입니다` };
  return { ok: true, name };
}

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

function readBody(req: Connect.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (text += chunk));
    req.on("end", () => resolve(text));
    req.on("error", reject);
  });
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function idleJob(kind: JobState["kind"], label: string): JobState {
  return { kind, jobId: null, target: null, label, running: false, phase: null, done: null, total: null, failed: null, current: null, startedAt: null, finishedAt: minutesAgo(300), lastError: null };
}

/** 키워드 단위 작업(#15 조회 · #16 대조) — 진행 중이거나 10분 안에 끝난 것만 싣는다(계약 status.ts). */
function keywordJob(kind: "lookup" | "match", jobId: string, target: string, patch: Partial<JobState>): JobState {
  const label = kind === "lookup" ? "상품 조회" : "상품단위 대조";
  return { ...idleJob(kind, label), jobId, target, finishedAt: null, ...patch };
}

/**
 * mock_status 시나리오:
 *   running — 수집 1건 진행  ·  busy — 수집 + 조회 3 + 대조 1 진행(띠 접기 시험)
 *   failed — 매일 소싱 실패 + 대조 실패(키워드)  ·  statusfail — 상태 확인 실패
 */
function statusFor(scenario: string): StatusRes {
  const asOf = new Date().toISOString();
  const collect = idleJob("collect", "키워드 수집");
  const daily = idleJob("daily", "매일 소싱");
  const ops = idleJob("ops", "판매 적재");
  const extra: JobState[] = [];
  if (scenario === "statusfail") {
    return { ok: false, reason: "Node(127.0.0.1:3001) 가 응답하지 않습니다 — connect ECONNREFUSED" };
  }
  if (scenario === "running" || scenario === "busy") {
    Object.assign(collect, { running: true, phase: "bids", done: 412, total: 1280, failed: 3, current: "캠핑 폴딩 의자", startedAt: minutesAgo(14), finishedAt: null });
  }
  if (scenario === "busy") {
    extra.push(
      keywordJob("lookup", "lk-1", "무선 청소기 거치대", { running: true, phase: "도매꾹", done: 2, total: 6, failed: 0, startedAt: minutesAgo(1) }),
      keywordJob("lookup", "lk-2", "차박 매트", { running: true, phase: "1688", done: 4, total: 6, failed: 1, startedAt: minutesAgo(2) }),
      keywordJob("lookup", "lk-3", "고양이 스크래쳐", { running: true, phase: "네이버쇼핑", done: 1, total: 6, failed: 0, startedAt: minutesAgo(0.5) }),
      keywordJob("match", "mt-1", "욕실 수납 선반", { running: true, phase: null, done: 12, total: 40, failed: 0, startedAt: minutesAgo(1.5) }),
    );
  }
  if (scenario === "failed") {
    Object.assign(daily, { finishedAt: minutesAgo(22), lastError: "도매꾹 상품 조회 429 — 요청 한도를 넘었습니다. 10분 뒤 다시 실행하십시오" });
    extra.push(
      keywordJob("match", "mt-9", "캠핑 폴딩 의자", { finishedAt: minutesAgo(3), lastError: "시장가 체인 응답 없음 — 30초 제한 초과" }),
    );
  }
  return { ok: true, asOf, jobs: [collect, daily, ops, ...extra] };
}

function events(req: Connect.IncomingMessage, res: ServerResponse, scenario: string) {
  if (scenario === "closed") {
    res.statusCode = 503;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("가짜 503");
    return;
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Connection", "keep-alive");
  res.write(`event: status\ndata: ${JSON.stringify(statusFor(scenario))}\n\n`);
  if (scenario === "drop") {
    // 다시 연결 대기를 10분으로 늘려 두고 끊는다 — 브라우저가 "다시 연결 중"에 머문다(스크린샷용 고정 상태).
    res.write("retry: 600000\n\n");
    setTimeout(() => res.end(), 400);
    return;
  }
  const ping = setInterval(() => res.write("event: ping\ndata: {}\n\n"), 20_000);
  req.on("close", () => clearInterval(ping));
}

/** 가입 요청(메모리) — 서버를 다시 켜면 사라진다 */
const mockRequests = new Map<string, { name: string; note: string; sentAt: string; status: "pending" | "active" | "rejected" }>();

const handle: Connect.NextHandleFunction = async (req, res, next) => {
  const url = new URL(req.url ?? "/", "http://mock.local");
  const jar = cookies(req);
  const method = req.method ?? "GET";
  if (url.pathname === "/__mock/approve") {
    for (const r of mockRequests.values()) if (r.status === "pending") r.status = "active";
    return send(res, 200, { ok: true, asOf: new Date().toISOString() });
  }
  if (!url.pathname.startsWith("/api/")) return next();

  if (url.pathname.startsWith("/api/v2/settings") || url.pathname.startsWith("/api/v2/activity")) {
    const hit = handleSettings(method, url, method === "GET" ? "" : await readBody(req), jar.get("mock_role") ?? "owner");
    if (hit) return send(res, hit.status, hit.body);
  }

  if (url.pathname.startsWith("/api/v2/products") || url.pathname.startsWith("/api/v2/costs/")) {
    const hit = handleProducts(method, url, method === "GET" ? "" : await readBody(req));
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname.startsWith("/api/v2/operations/") && url.pathname !== "/api/v2/operations/summary") {
    const hit = handleOperations(method, url, method === "GET" ? "" : await readBody(req), jar);
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname === "/api/v2/operations/summary") {
    const hit = handleOperationsSummary(method, url, jar.get("mock_ops") ?? "ok");
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname === "/api/v2/funnel") {
    const hit = handleFunnel(method, url, jar.get("mock_funnel") ?? "ok");
    if (hit) return send(res, hit.status, hit.body);
  }
  if (method === "GET" && url.pathname === "/api/v2/today") {
    const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
    const vendor = jar.get("mock_today") !== "novendor";
    const rows = [
      { id: "review", label: "검수 대기 초안", count: 3, oldestAt: ago(18), href: "/review", spa: true, reason: null, note: "사람이 볼 차례" },
      { id: "paid", label: "결제완료 주문", count: 2, oldestAt: ago(2), href: "/orders?tab=approve", spa: true, reason: null, note: "최근 7일 · 발주 확인 대기" },
      { id: "invoice", label: "송장 입력 대기", count: 1, oldestAt: ago(30), href: "/orders?tab=invoice", spa: true, reason: null, note: "최근 7일 · 상품준비중" },
      { id: "inquiry", label: "미답변 문의", count: 0, oldestAt: null, href: "/orders?tab=inquiry", spa: true, reason: null, note: "최근 7일 · 24시간 안 답변 = 판매자 점수" },
      { id: "return", label: "반품 처리 대기", count: null, oldestAt: null, href: "/orders?tab=return", spa: true, reason: "429 Too Many Requests — 쿠팡 요청 한도. 잠시 뒤 새로고침하십시오", note: "최근 7일 · 완료 전" },
      { id: "blocked", label: "노출제한 상품", count: 0, oldestAt: null, href: "/products?filter=blocked", spa: true, reason: null, note: "지금 판매 노출이 막힌 상품" },
      { id: "supplier", label: "공급사 경보 미해소", count: 1, oldestAt: ago(5), href: "/products?filter=alert", spa: true, reason: null, note: "품절·가격변동·상품 사라짐" },
      { id: "floor", label: "손익분기 미달 상품", count: 0, oldestAt: null, href: "/products?filter=belowFloor", spa: true, reason: null, note: "판매가 < 원가 장부 손익분기가 · 상품 12개 중 12개 판정 불가(원가·판매가 미확인)" },
      { id: "rejected", label: "반려된 상품", count: 1, oldestAt: ago(26), href: "/products?filter=rejected", spa: true, reason: null, note: "쿠팡 승인 반려 · 사유 보고 Wing 에서 고치기 · 마지막 점검 기준 · 등록 상품 7개 중 7개 점검" },
      { id: "priceCheck", label: "가격 조정 제안", count: 3, oldestAt: null, href: "/products?filter=priceCheck", spa: true, reason: null, note: "최소마진 미달 · 같은 상품 시세와 10% 넘게 차이 · 마지막 점검 기준 · 등록 상품 7개 중 7개 점검" },
    ].filter((r) => vendor || r.id === "review" || r.id === "supplier");
    return send(res, 200, {
      ok: true, asOf: new Date().toISOString(), rows,
      vendorMissing: vendor ? null : "쿠팡 업체코드가 설정되지 않아 주문·문의·반품·상품 행을 부르지 못했습니다",
      goal: { target: 5_000_000, isSet: true, sales: vendor ? 1_240_000 : null, gap: vendor ? 3_760_000 : null, daysLeft: 7, source: "쿠팡 정산 API · 최근 30일", reason: vendor ? null : "쿠팡 업체코드(COUPANG_VENDOR_ID)가 비어 정산을 부르지 못했습니다" },
      sourcing: { lastScoredAt: ago(6), passed: 12, profitableSkus: 25, reason: null },
      coupangFetchedAt: vendor ? ago(0.3) : null,
    });
  }
  if (method === "POST" && url.pathname === "/api/v2/cache/invalidate") {
    return send(res, 200, { ok: true, asOf: new Date().toISOString(), scope: url.searchParams.get("scope"), cleared: 7 });
  }
  if (url.pathname === "/api/img") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "image/svg+xml");
    res.end(mockImage(url.searchParams.get("u") ?? ""));
    return;
  }
  if (url.pathname.startsWith("/api/v2/partner/") || url.pathname === "/api/v2/llm/status") {
    const hit = handlePartner(method, url, method === "GET" ? "" : await readBody(req), res);
    if (hit === "streamed") return;
    if (hit) return send(res, hit.status, hit.body);
  }
  if (/^\/api\/v2\/(sourcing\/(criteria|markets|runs|daily-run)|drafts\/sync)/.test(url.pathname)) {
    const hit = handleSetup(method, url, method === "GET" ? "" : await readBody(req));
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname === "/api/v2/briefing" && method === "GET") {
    return send(res, 200, {
      ok: true,
      asOf: new Date().toISOString(),
      limit: 25,
      approval: { value: 2, reason: null },
      approved: { value: 1, reason: null },
      listed: { value: 0, reason: null },
      held: { value: 1, reason: null },
      autoDrop: { value: 1, reason: null },
      keywords: { passed: 12, lastScoredAt: new Date(Date.now() - 6 * 3600_000).toISOString(), reason: null },
      collection: { startedAt: new Date(Date.now() - 7 * 3600_000).toISOString(), finishedAt: new Date(Date.now() - 6 * 3600_000).toISOString(), error: null, reason: null },
      llm: { provider: "none", available: false, pending: 1, model: null, reason: "Ollama가 꺼져 있어 에이전트 작업으로 남겼습니다." },
      attention: [
        { id: "held-1", title: "메모리폼 경추베개 커버 분리형", reason: "상위 25건 밖 · 기대이익 모름", kind: "held" },
        { id: "drop-1", title: "라텍스 요가매트 6mm", reason: "기대이익이 최소이익 1,000원보다 낮습니다", kind: "auto_drop" },
      ],
    });
  }
  if ((method === "GET" || method === "POST") && url.pathname === "/api/v2/drafts/shortlist") {
    const listed = handleDrafts("GET", new URL("/api/v2/drafts?status=ai_reviewed", "http://mock.local"), "");
    const rows = ((listed?.body as { rows?: unknown[] } | undefined)?.rows ?? []).slice(0, 2);
    return send(res, 200, {
      ok: true,
      asOf: new Date().toISOString(),
      persisted: true,
      limit: 25,
      rows,
      held: [{ id: "supply:5002@2026-09-22", title: "메모리폼 경추베개 커버 분리형", reason: "상위 25건 밖 · 기대이익 모름", rank: 3, profitWon: null, status: "held" }],
      dropped: [{ id: "supply:5004@2026-09-20", title: "라텍스 요가매트 6mm", reason: "기대이익이 최소이익보다 낮습니다", rank: null, profitWon: 410, status: "dropped" }],
      counts: { shortlist: rows.length, held: 1, autoDrop: 1, approved: 1, listed: 0, ready: 1 },
    });
  }
  if (url.pathname.startsWith("/api/v2/drafts") || url.pathname.startsWith("/api/v2/register")) {
    const hit = handleDrafts(method, url, method === "GET" ? "" : await readBody(req));
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname.startsWith("/api/v2/orders") || url.pathname.startsWith("/api/v2/cs/")) {
    const hit = handleOrders(method, url, method === "GET" ? "" : await readBody(req));
    if (hit) return send(res, hit.status, hit.body);
  }
  if (method === "POST" && url.pathname === "/api/v2/market/google") {
    // 구글 쇼핑 흉내 — 실측(2026-09-26 컵홀더) 모양: 같은 상품 후보 1 · 비슷한 상품 2 · 관련 없는 결과(검색어 "360" 의 카메라) 버림 · 배송비 없음
    const b = JSON.parse((await readBody(req)) || "{}") as { query?: string; title?: string };
    if (!b.query?.trim() || !b.title?.trim()) return send(res, 400, { ok: false, reason: "query·title 이 필요합니다" } satisfies Fail);
    const body: GoogleShoppingRes = {
      ok: true,
      asOf: new Date().toISOString(),
      items: [
        { title: `${b.title.slice(0, 30)} PP`, price: 4800, mall: "gsshop", reviewCount: null, url: "https://www.google.com/search?ibp=oshop&q=mock-a", similarity: 0.59, kind: "same" },
        { title: "360도 유모차 컵홀더 음료홀더, 1", price: 2790, mall: "coupang.com", reviewCount: null, url: "https://www.google.com/search?ibp=oshop&q=mock-b", similarity: 0.4, kind: "related" },
        { title: "유모차 / 카시트 / 자전거 2in1 360도 회전 컵홀더", price: 3870, mall: "coupang.com", reviewCount: 12, url: null, similarity: 0.37, kind: "related" },
      ],
      unrelated: 36,
      dropped: 1,
      remaining: 2301,
    };
    return send(res, 200, body);
  }
  if (url.pathname.startsWith("/api/v2/results/")) {
    const hit = handleResults(method, url);
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname.startsWith("/api/v2/sourcing/skus") || url.pathname.startsWith("/api/v2/sourcing/overseas/")) {
    const hit = handleSkus(method, url);
    if (hit) return send(res, hit.status, hit.body);
  }
  if (url.pathname.startsWith("/api/v2/sourcing/") || url.pathname === "/api/v2/collect") {
    const hit = handleSourcing(method, url, method === "GET" ? "" : await readBody(req), jar);
    if (hit) return send(res, hit.status, hit.body);
  }

  if (method === "GET" && url.pathname === "/api/v2/auth/me") {
    const role = jar.get("mock_role") ?? "owner";
    const now = new Date().toISOString();
    if (role === "partner") return send(res, 200, { ok: true, asOf: now, role: "partner", name: "민수", pendingRequests: null });
    if (role === "anon") return send(res, 200, { ok: true, asOf: now, role: null, name: null, pendingRequests: null });
    const parsed = normalize(jar.get(WORKER_COOKIE) ?? "");
    return send(res, 200, { ok: true, asOf: now, role: "owner", name: parsed.ok ? parsed.name : "대표", pendingRequests: [...mockRequests.values()].filter((r) => r.status === "pending").length });
  }
  if (method === "POST" && url.pathname === "/api/v2/auth/login") {
    const body = JSON.parse((await readBody(req)) || "{}") as { name?: string; password?: string };
    if (body.name !== "민수" || body.password !== "password1") {
      return send(res, 401, { ok: false, reason: "이름 또는 비밀번호가 맞지 않습니다 · 남은 시도 4번" } satisfies Fail);
    }
    return send(res, 200, { ok: true, asOf: new Date().toISOString(), name: "민수", role: "partner" }, {
      "Set-Cookie": "mock_role=partner; Path=/; SameSite=Lax",
    });
  }
  if (method === "POST" && url.pathname === "/api/v2/auth/logout") {
    return send(res, 200, { ok: true, asOf: new Date().toISOString() }, { "Set-Cookie": "mock_role=anon; Path=/; SameSite=Lax" });
  }
  if (method === "POST" && url.pathname === "/api/v2/auth/requests") {
    const body = JSON.parse((await readBody(req)) || "{}") as { name?: string; note?: string };
    const token = String(Date.now());
    const sentAt = new Date().toISOString();
    mockRequests.set(token, { name: body.name ?? "", note: body.note ?? "", sentAt, status: "pending" });
    return send(res, 200, { ok: true, asOf: sentAt, status: "pending", name: body.name, sentAt }, {
      "Set-Cookie": `mock_request=${token}; Path=/; SameSite=Lax`,
    });
  }
  if (url.pathname === "/api/v2/auth/requests/mine") {
    const r = mockRequests.get(jar.get("mock_request") ?? "");
    if (!r) return send(res, 404, { ok: false, reason: "이 기기에서 보낸 가입 요청이 없습니다" } satisfies Fail);
    if (method === "DELETE") {
      mockRequests.delete(jar.get("mock_request") ?? "");
      return send(res, 200, { ok: true, asOf: new Date().toISOString() });
    }
    const entered = r.status === "active";
    return send(res, 200, { ok: true, asOf: new Date().toISOString(), ...r, entered }, entered ? { "Set-Cookie": "mock_role=partner; Path=/; SameSite=Lax" } : {});
  }

  if (method === "GET" && url.pathname === "/api/v2/me") {
    const parsed = normalize(jar.get(WORKER_COOKIE) ?? "");
    const body: MeRes = { ok: true, asOf: new Date().toISOString(), name: parsed.ok ? parsed.name : null };
    return send(res, 200, body);
  }
  if (method === "GET" && url.pathname === "/api/v2/session/recent") {
    const mode = jar.get("mock_recent") ?? "rows";
    if (mode === "fail") {
      const body: Fail = { ok: false, reason: "접속 기록을 읽지 못했습니다 — sourcing.db 가 잠겨 있습니다(SQLITE_BUSY)" };
      return send(res, 500, body);
    }
    const rows = mode === "empty" ? [] : [
      { name: "이정민", lastSeenAt: minutesAgo(95) },
      { name: "김하늘", lastSeenAt: minutesAgo(60 * 26) },
    ];
    const body: RecentRes = { ok: true, asOf: new Date().toISOString(), rows };
    return send(res, 200, body);
  }
  if (method === "POST" && url.pathname === "/api/v2/session") {
    let raw: unknown;
    try {
      raw = (JSON.parse(await readBody(req)) as { name?: unknown }).name;
    } catch (e) {
      return send(res, 400, { ok: false, reason: `본문이 JSON 이 아닙니다 — ${String(e)}` } satisfies Fail);
    }
    const parsed = normalize(raw);
    if (!parsed.ok) return send(res, 400, parsed);
    const logReason = jar.get("mock_log") === "fail" ? "접속 기록을 남기지 못했습니다 — database is locked" : null;
    const body: SessionRes = { ok: true, asOf: new Date().toISOString(), name: parsed.name, logReason };
    return send(res, 200, body, {
      "Set-Cookie": `${WORKER_COOKIE}=${encodeURIComponent(parsed.name)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=157680000`,
    });
  }
  if (method === "GET" && url.pathname === "/api/v2/events") {
    return events(req, res, jar.get("mock_status") ?? "idle");
  }
  const body: Fail = { ok: false, reason: `가짜 응답 모드에는 없는 경로입니다 — ${method} ${url.pathname}` };
  return send(res, 404, body);
};

/** 개발 서버(dev:mock)와 빌드 미리보기(preview --mode mock) 둘 다에 같은 가짜 응답을 단다. */
export function mockApi(): Plugin {
  return {
    name: "ddolx-mock-api",
    configureServer(server) {
      server.middlewares.use(handle);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handle);
    },
  };
}
