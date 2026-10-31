import type { DatabaseSync } from "node:sqlite";
import { renderDraft, searchTags } from "./draftRender.ts";
import { readScan, scanGate, type StoredScan } from "./imageClaims.ts";
import type { ProductDraft } from "./productDraft.ts";

/**
 * 쿠팡 상품 생성 규칙 중 저장분으로 확인할 수 있는 것만 본다.
 * 쿠팡 쓰기·쿠팡 조회·이미지 다운로드는 하지 않는다.
 * 픽셀 크기·카테고리 메타는 여기서 확인하지 않았다고 unverified 에 적는다. ready 를 가짜로 통과시키지 않기 위해
 * 그 항목은 '통과'로 세지 않고, ready 는 아래 로컬 검사가 모두 통과일 때만 true 다.
 */

export interface DraftCheck {
  id: string;
  label: string;
  state: "pass" | "fail";
  reason: string;
}

export interface DraftCheckResult {
  ready: boolean;
  checks: DraftCheck[];
  /** 이 드라이런이 보지 않은 것. 통과로 세지 않는다 */
  unverified: string[];
}

const OPEN = new Set(["draft", "ai_reviewed", "ready", "held", "approved"]);

export function checkDraftForReady(draft: ProductDraft, scan: StoredScan | null, trademarkBlock: string | null = null): DraftCheckResult {
  const checks: DraftCheck[] = [];
  const push = (id: string, label: string, pass: boolean, reason: string) => checks.push({ id, label, state: pass ? "pass" : "fail", reason });

  push(
    "status",
    "상태",
    OPEN.has(draft.status),
    OPEN.has(draft.status) ? `상태 ${draft.status}` : `상태 ${draft.status} 는 등록 준비로 둘 수 없습니다`,
  );

  const rendered = renderDraft(draft);
  push(
    "materials",
    "등록 재료",
    rendered.missing.length === 0,
    rendered.missing.length ? rendered.missing.join(" / ") : "대표이미지·상세 사진·사양이 있습니다",
  );

  const tags = searchTags(draft);
  const long = tags.filter((t) => [...t].length > 20);
  const tagPass = tags.length <= 20 && long.length === 0;
  push(
    "search-tags",
    "검색어",
    tagPass,
    tagPass ? `검색어 ${tags.length}개` : `검색어는 20개까지, 하나당 20자까지입니다 — ${tags.length}개${long.length ? ` · 긴 검색어 ${long.length}개` : ""}`,
  );

  const price = draft.price.mid;
  push("price", "판매가", price > 0, price > 0 ? `판매가 ${price.toLocaleString("ko-KR")}원` : "판매가가 없습니다");

  const blocks = (draft.reviewNotes ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("🔴"));
  push("review-block", "검수 차단", blocks.length === 0, blocks.length ? blocks[0]! : "검수 차단 줄이 없습니다");

  push(
    "trademark",
    "상표",
    !trademarkBlock,
    trademarkBlock ? `상표 차단 — ${trademarkBlock}` : "저장된 상표 차단이 없습니다",
  );

  const urls = [rendered.heroImage ?? "", ...rendered.detailImages].filter(Boolean);
  const gate = urls.length ? scanGate(scan, urls, false) : { ok: true as const, note: "사진이 없어 문구 검사를 건너뜁니다" };
  push("image-scan", "사진 문구", gate.ok, gate.ok ? (gate.note ?? "사진 문구 검사가 깨끗합니다") : gate.reason);

  return {
    ready: checks.every((c) => c.state === "pass"),
    checks,
    unverified: [
      "대표이미지 정사각·500px·3MB — 파일을 받지 않았습니다",
      "카테고리 메타·구매옵션·고시 형식 — 쿠팡 메타 API 를 부르지 않았습니다",
      "공급사 품절·휴가·실시간 가격 — 공급사 API 를 부르지 않았습니다",
    ],
  };
}

export function checkStoredDraft(db: DatabaseSync, draft: ProductDraft, trademarkBlock: string | null = null): DraftCheckResult {
  return checkDraftForReady(draft, readScan(db, draft.id), trademarkBlock);
}
