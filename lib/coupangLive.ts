import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * **쿠팡 실시간 검색** — 우리가 파는 곳(쿠팡)의 지금 가격을 직접 읽는다(대표님 2026-10-18).
 *
 * 왜 이 경로인가(실측 2026-10-18):
 *   - 서버 fetch(curl·Node)·헤드리스(moli·Playwright)는 쿠팡 Akamai 가 403 Access Denied 로 막는다.
 *   - opencli(@jackwener/opencli)의 browser 세션은 사람이 쓰는 Chrome(확장 연결)으로 검색 페이지를 열어 통과한다.
 *   - 🔴 opencli 내장 `coupang search` 는 쓰지 않는다 — 가격 칸의 '배송비 3,000원' 배지를 판매가로 읽는다
 *     (KK1018 크로스백: 화면 5,900원 + 배송비 3,000원 → 3,000원으로 냄). 그대로 쓰면 같은 상품 최저가가 거짓으로 낮아진다.
 *     그래서 검색 페이지를 열고 아래 PAGE_EXTRACT 로 상품 카드마다 판매가(취소선·배지 제외)·배송비 배지·무료배송·리뷰 수를 직접 읽는다.
 *
 * 배송비 — 배송비 배지 값, "무료배송"·로켓 표시면 0, 둘 다 없으면 null(모름). 모르면 판정(lib/margin.ts judgeSale)이 상품가를
 * 보수적인 비교 하한으로 쓴다 — 우리 판매가를 더 낮게 잡는 쪽이다.
 *
 * 🔴 Chrome 이 꺼져 있거나 opencli 확장이 연결되지 않으면 실패한다. 실패는 사유째 돌려준다(빈 결과로 삼키지 않는다) —
 *    호출부는 "쿠팡 가격 미확인"을 판정 근거에 그대로 싣는다.
 */

export interface CoupangLiveItem {
  productId: string;
  title: string;
  /** 화면 판매가(쿠폰·와우 할인 전 게시가) */
  price: number;
  /** 배송비 배지 값 · 0 = 무료배송(로켓 포함) · null = 표시 없음(모름) */
  shippingFee: number | null;
  reviewCount: number | null;
  rocket: string;
  url: string;
  /** 카드 대표이미지(thumbnail.coupangcdn.com — 서버 fetch 가능). 사진 대조(lib/imageMatch.ts)에 쓴다 */
  image: string | null;
}

export type CoupangLiveResult =
  | { ok: true; data: { query: string; items: CoupangLiveItem[]; fetchedAt: string; cached: boolean } }
  | { ok: false; reason: string };

const STEP_TIMEOUT_MS = 60_000;
const CACHE_TTL_MS = 6 * 60 * 60_000;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
/** opencli 브라우저 세션 이름 — 한 탭을 재사용한다 */
const SESSION = "kaibra-coupang";

const cache = new Map<string, { at: number; items: CoupangLiveItem[]; fetchedAt: string }>();
/** Chrome 탭 하나를 같이 쓴다 — 검색을 동시에 돌리지 않고 차례로 돈다 */
let queue: Promise<unknown> = Promise.resolve();

/**
 * 검색 결과 페이지에서 상품 카드를 읽는 스크립트(페이지 안에서 실행). 2026-10-18 쿠팡 마크업 기준:
 *   카드 = a[href*="/vp/products/{id}"] 의 가장 가까운 li · 가격 칸 = [class*="PriceArea"] · 정가 = del ·
 *   배송비 = [data-badge-type="feePrice"]("배송비 3,000원") · 리뷰 수 = 카드 글자의 "(3796)".
 */
const PAGE_EXTRACT = String.raw`(() => {
  const won = (t) => { const m = String(t || "").replace(/\s/g, "").match(/([\d,]+)원/); return m ? Number(m[1].replace(/,/g, "")) : null; };
  const seen = new Set(); const out = [];
  for (const a of document.querySelectorAll('a[href*="/vp/products/"]')) {
    const id = (a.getAttribute("href").match(/\/vp\/products\/(\d+)/) || [])[1];
    if (!id || seen.has(id)) continue;
    const li = a.closest("li"); if (!li) continue;
    seen.add(id);
    const pa = li.querySelector('[class*="PriceArea"],[class*="priceArea"]') || li;
    let price = null;
    for (const el of pa.querySelectorAll("span, strong, em, div")) {
      if (el.children.length || el.closest("del") || el.closest("[data-badge-type]")) continue;
      if (!/원/.test(el.textContent || "")) continue;
      const v = won(el.textContent); if (v != null) { price = v; break; }
    }
    const fee = li.querySelector('[data-badge-type="feePrice"]');
    const text = (li.innerText || "").replace(/\s+/g, " ");
    const titleEl = li.querySelector('[class*="productName"], .name');
    const title = (titleEl?.textContent || li.querySelector("img")?.getAttribute("alt") || "").trim();
    const rocket = [...li.querySelectorAll("img")].map((i) => i.getAttribute("alt") || "").find((s) => /로켓|rocket/i.test(s)) || "";
    const review = text.match(/\((\d[\d,]*)\)/);
    const img = [...li.querySelectorAll("img")].map((i) => i.getAttribute("src") || i.getAttribute("data-src") || "").find((s) => /thumbnail|vendor_inventory|retail/.test(s)) || null;
    out.push({ id, title, price, shippingFee: fee ? won(fee.textContent) : (/무료배송/.test(text) || rocket ? 0 : null),
      rocket, reviewCount: review ? Number(review[1].replace(/,/g, "")) : null, image: img });
  }
  return JSON.stringify({ title: document.title, url: location.href, items: out });
})()`;

/** opencli 진입점 — 전역 npm 설치(%APPDATA%\npm). .cmd 를 shell 로 부르면 인자 따옴표가 깨져 node 로 직접 부른다 */
function opencliEntry(): string | null {
  const base = process.env.APPDATA ? path.join(process.env.APPDATA, "npm", "node_modules", "@jackwener", "opencli", "dist", "src", "main.js") : null;
  return base && fs.existsSync(base) ? base : null;
}

/** 쿠팡 검색어 — 도매 제목의 [꺾쇠]·특수문자·모델 코드 꼬리를 걷어 낸다(긴 원문은 결과가 비는 일이 잦다) */
export function coupangQuery(title: string): string {
  return title
    .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !/^[A-Za-z]*\d{3,}[A-Za-z\d-]*$/.test(w))
    .slice(0, 8)
    .join(" ")
    .trim();
}

/** PAGE_EXTRACT 결과 → 우리 모양. 가격 없는 카드(품절·자리표시)는 버린다 */
export function parseCoupangPage(raw: unknown): { title: string; items: CoupangLiveItem[] } {
  const page = (raw && typeof raw === "object" ? raw : {}) as { title?: unknown; items?: unknown };
  const items: CoupangLiveItem[] = [];
  for (const r of Array.isArray(page.items) ? (page.items as Record<string, unknown>[]) : []) {
    const price = typeof r.price === "number" && Number.isFinite(r.price) ? r.price : null;
    const title = String(r.title ?? "").trim();
    const id = String(r.id ?? "");
    if (!title || !id || price == null || price <= 0) continue;
    const fee = typeof r.shippingFee === "number" && Number.isFinite(r.shippingFee) && r.shippingFee >= 0 ? r.shippingFee : null;
    items.push({
      productId: id,
      title,
      price,
      shippingFee: fee,
      reviewCount: typeof r.reviewCount === "number" && Number.isFinite(r.reviewCount) ? r.reviewCount : null,
      rocket: String(r.rocket ?? ""),
      url: `https://www.coupang.com/vp/products/${id}`,
      image: typeof r.image === "string" && /^https?:\/\//.test(r.image) ? r.image : r.image && String(r.image).startsWith("//") ? `https:${r.image}` : null,
    });
  }
  return { title: String(page.title ?? ""), items };
}

/** opencli 한 번 — stdout 을 돌려준다. 업데이트 안내(stderr)는 실패 사유에서 뺀다 */
function opencli(args: string[]): Promise<string> {
  const entry = opencliEntry();
  if (!entry) return Promise.reject(new Error("opencli 가 설치돼 있지 않습니다(%APPDATA%\\npm\\node_modules\\@jackwener\\opencli)"));
  return new Promise((resolve, reject) => {
    const child = spawn(/*turbopackIgnore: true*/ process.execPath, [entry, ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`opencli ${args[2] ?? ""} 가 ${STEP_TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다`));
    }, STEP_TIMEOUT_MS);
    child.stdout.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= MAX_STDOUT_BYTES) out.push(c);
      else child.kill();
    });
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`opencli 실행 실패 — ${e.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const text = Buffer.concat(out).toString("utf8");
      const log = Buffer.concat(err).toString("utf8").split("\n").filter((l) => l.trim() && !/update available|npm install|Download:/i.test(l)).join(" ").slice(-500);
      if (code !== 0) reject(new Error(`opencli ${args[2] ?? ""} 실패(종료 코드 ${code})${log ? ` — ${log}` : text ? ` — ${text.slice(0, 300)}` : ""}`));
      else resolve(text);
    });
  });
}

async function run(query: string): Promise<CoupangLiveItem[]> {
  const url = `https://www.coupang.com/np/search?q=${encodeURIComponent(query)}&listSize=36`;
  await opencli(["browser", SESSION, "open", url, "--window", "background"]);
  await opencli(["browser", SESSION, "wait", "selector", 'a[href*="/vp/products/"]']).catch(() => undefined);
  const text = await opencli(["browser", SESSION, "eval", PAGE_EXTRACT]);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`쿠팡 검색 페이지를 읽지 못했습니다 — ${text.slice(0, 200)}`);
  let raw: unknown = JSON.parse(text.slice(start, end + 1));
  // eval 이 문자열을 JSON 문자열로 한 번 더 감쌀 수 있다
  if (typeof raw === "string") raw = JSON.parse(raw);
  const page = parseCoupangPage(raw);
  if (/Access Denied/i.test(page.title)) throw new Error("쿠팡이 접근을 막았습니다(Access Denied) — Chrome 세션을 확인하십시오");
  return page.items;
}

const CHROME_EXE = [
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && path.join(process.env["PROGRAMFILES(X86)"]!, "Google", "Chrome", "Application", "chrome.exe"),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
].filter((p): p is string => Boolean(p));

/** opencli 확장이 Chrome 에 붙어 있나 — `opencli doctor` 의 "Extension: connected" 줄로 본다 */
async function extensionConnected(): Promise<boolean> {
  try {
    return /\[OK\]\s*Extension:\s*connected/i.test(await opencli(["doctor"]));
  } catch {
    return false;
  }
}

/**
 * 🔴 무인 자동화(매일 소싱)용 복구 — Chrome 이 꺼져 있거나 확장이 끊겼으면 Chrome 을 창 없이(--no-startup-window) 띄우고
 *    확장이 붙을 때까지(최대 45초) 기다린다. 사람이 Chrome 을 켜 둘 필요가 없다. 사용자 프로필 그대로라 로그인·확장이 같다.
 */
async function ensureBrowser(): Promise<string | null> {
  if (await extensionConnected()) return null;
  const exe = CHROME_EXE.find((p) => fs.existsSync(p));
  if (!exe) return "Chrome 이 설치돼 있지 않습니다";
  const child = spawn(/*turbopackIgnore: true*/ exe, ["--no-startup-window"], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
  for (let i = 0; i < 9; i++) {
    await new Promise((r) => setTimeout(r, 5_000));
    if (await extensionConnected()) return null;
  }
  return "Chrome 을 띄웠지만 opencli 확장이 45초 안에 연결되지 않았습니다";
}

/** 한 번 실패하면 브라우저를 되살리고 한 번 더 — 그래도 실패면 사유를 돌려준다 */
async function runWithRecovery(query: string): Promise<CoupangLiveItem[]> {
  try {
    return await run(query);
  } catch (first) {
    const why = await ensureBrowser();
    if (why) throw new Error(`${first instanceof Error ? first.message : String(first)} · 복구 실패: ${why}`);
    return run(query);
  }
}

/**
 * **노출상품 페이지(같은 상품 페이지) 읽기** — 쿠팡은 같은 상품을 한 페이지로 묶고 아이템위너 한 명의 가격을 보인다.
 * 우리 상품이 다른 판매자 페이지에 붙으면(상품 조회 productId) 그 페이지의 위너 가격보다 비싸면 노출되지 않는다.
 * 2026-10-18 마크업: 가격 칸 [class*="price-container"] 첫 "N원" = 위너 판매가 · "판매자: 이름" · "다른 판매자 보기(17)" ·
 * 판매 중이 아니면 "현재 판매 중인 상품이 아닙니다" + "지금 구매할 수 있는 같은 상품이 있습니다! N원".
 * 실측: 피크닉매트 9558794823 — 다른 판매자 17 · 위너 가지고도 6,210원(우리 12,900원).
 */
export interface CatalogPage {
  productId: string;
  url: string;
  /** 페이지에 보이는 판매가(아이템위너). 판매 중인 판매자가 없으면 null */
  winnerPrice: number | null;
  winnerSeller: string | null;
  /** "다른 판매자 보기(N)"의 N — 없으면 0(이 페이지 판매자 하나) */
  otherSellers: number;
  /** 품절 페이지가 안내하는 같은 상품 대체가 */
  samePrice: number | null;
  notOnSale: boolean;
}

const CATALOG_EXTRACT = String.raw`(() => {
  const t = (document.body.innerText || "").replace(/\s+/g, " ");
  const won = (s) => { const m = String(s || "").replace(/\s/g, "").match(/([\d,]+)원/); return m ? Number(m[1].replace(/,/g, "")) : null; };
  const pc = document.querySelector('[class*="price-container"]');
  const other = t.match(/다른 판매자 보기\s*\((\d+)\)/);
  const seller = t.match(/판매자:\s*(\S+)/);
  const same = t.match(/같은 상품이 있습니다!\s*([\d,]+)원/);
  return JSON.stringify({ title: document.title, winnerPrice: pc ? won(pc.innerText) : null, winnerSeller: seller ? seller[1] : null,
    otherSellers: other ? Number(other[1]) : 0, samePrice: same ? Number(same[1].replace(/,/g, "")) : null, notOnSale: /현재 판매 중인 상품이 아닙니다/.test(t) });
})()`;

async function runCatalog(productId: string): Promise<CatalogPage> {
  const url = `https://www.coupang.com/vp/products/${productId}`;
  await opencli(["browser", SESSION, "open", url, "--window", "background"]);
  await opencli(["browser", SESSION, "wait", "selector", '[class*="price-container"], h1, [class*="prod-buy"]']).catch(() => undefined);
  const text = await opencli(["browser", SESSION, "eval", CATALOG_EXTRACT]);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`쿠팡 상품 페이지를 읽지 못했습니다 — ${text.slice(0, 200)}`);
  let raw: unknown = JSON.parse(text.slice(start, end + 1));
  if (typeof raw === "string") raw = JSON.parse(raw);
  const r = raw as Record<string, unknown>;
  if (/Access Denied/i.test(String(r.title ?? ""))) throw new Error("쿠팡이 접근을 막았습니다(Access Denied)");
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  return {
    productId,
    url,
    winnerPrice: n(r.winnerPrice),
    winnerSeller: typeof r.winnerSeller === "string" ? r.winnerSeller : null,
    otherSellers: typeof r.otherSellers === "number" ? r.otherSellers : 0,
    samePrice: n(r.samePrice),
    notOnSale: r.notOnSale === true,
  };
}

const catalogCache = new Map<string, { at: number; page: CatalogPage }>();

/** 노출상품 페이지 읽기 — 같은 페이지는 1시간 재사용. 실패는 사유째 */
export async function readCatalogPage(productId: string | number): Promise<{ ok: true; data: CatalogPage } | { ok: false; reason: string }> {
  const id = String(productId);
  if (!/^\d{1,20}$/.test(id)) return { ok: false, reason: `노출상품ID 는 숫자여야 합니다 — ${id}` };
  const hit = catalogCache.get(id);
  if (hit && Date.now() - hit.at < 60 * 60_000) return { ok: true, data: hit.page };
  const job = queue.then(async () => {
    try {
      return await runCatalog(id);
    } catch (first) {
      const why = await ensureBrowser();
      if (why) throw new Error(`${first instanceof Error ? first.message : String(first)} · 복구 실패: ${why}`);
      return runCatalog(id);
    }
  });
  queue = job.catch(() => undefined);
  try {
    const page = await job;
    catalogCache.set(id, { at: Date.now(), page });
    return { ok: true, data: page };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** 쿠팡 실시간 검색. 같은 검색어는 6시간 재사용한다(Chrome 탭을 쓰는 비싼 호출) */
export async function searchCoupangLive(title: string): Promise<CoupangLiveResult> {
  const query = coupangQuery(title);
  if (!query) return { ok: false, reason: "쿠팡 검색어를 만들 수 없는 제목입니다" };
  const hit = cache.get(query);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { ok: true, data: { query, items: hit.items, fetchedAt: hit.fetchedAt, cached: true } };
  const job = queue.then(() => runWithRecovery(query));
  queue = job.catch(() => undefined);
  try {
    const items = await job;
    const fetchedAt = new Date().toISOString();
    cache.set(query, { at: Date.now(), items, fetchedAt });
    return { ok: true, data: { query, items, fetchedAt, cached: false } };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
