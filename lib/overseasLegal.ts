import type { GateHit } from "./legalGateView.ts";
import type { OverseasMode } from "./importCost.ts";

/**
 * 해외 매입 방식별 법무 경로(CP-28) — 순수 함수(파일을 읽지 않는다 · 화면 번들 안전).
 * 입력은 기존 합법성 게이트(lib/legalGate.ts judge)의 적중 목록 + 상품명 + 규칙표의 overseas 부(defaults/legal_gates.json).
 * 규칙표 읽기는 lib/overseasLegalBook.ts(서버 전용).
 *
 * 근거(2026-10-10 law.go.kr DRF 원문 조회 — 규칙표 overseas.source):
 *   구매대행 — 전안법 §35: 1호 안전인증대상 중 별표13 제1·2호 품목, 2호 안전확인대상전기용품 중 별표13 제3호 품목,
 *             3호 안전확인대상생활용품 **전부**는 KC 표시 없이 구매대행 가능. 그 밖의 안전인증·안전확인 전기용품은 불가(§10②·§19②).
 *             §36①·시행규칙 §57① 고지(구매대행 유통 · 안전관리대상 · KC 표시가 있을 때만 도안+번호).
 *             어린이제품 안전특별법 §30 — 구매대행 금지.
 *   사입    — 판매자가 수입업자 = 인증 의무 주체(§5①·§15①·§23①, 형사). KC 대상이면 번호 필수, '인증대상 아님 사유' 통과 없음.
 * 🔴 이름 키워드 판정이다 — 안전인증·안전확인·공급자적합성을 이름으로 가를 수 없고 별표13 에 '유사한 기기' 행이 있다.
 *    그래서 허용 경로도 사람이 품목 행을 확인하게 한다(classificationNeeded).
 * 🔴 judge() 입력에 방식 이름("구매대행")이나 고지 문구를 넣지 않는다 — gate-food-import 규칙이 "구매대행" 단어에 걸린다.
 */

export interface ProxyExemptRow {
  id: string;
  /** 별표13 표 번호 — "1" 안전인증 전기 · "2" 안전인증 생활 · "3" 안전확인 전기 */
  table?: string;
  /** 법령 행 표기 */
  row: string;
  keywords: string[];
  /** 제외 표현 — 상품명에 있으면 그 행이 아니다(예: 직류전원장치의 '휴대폰충전' · 안정기내장형램프의 'led') */
  except?: string[];
}

export interface OverseasLegalBook {
  source: string;
  as_of: string;
  /** 목록통관 배제(특송고시 별표1)와 겹치는 규칙 id — 미국 출발 USD 200 특례를 쓰지 않는다 */
  listClearanceExcludedRuleIds: string[];
  proxyNotice: { always: string[]; marked: string };
  /** 별표13 에 없는 안전인증대상생활용품(별표3 제2호) — 구매대행 불가 */
  proxyBlockedLiving: ProxyExemptRow[];
  /** 별표13 구매대행 특례 품목 */
  proxyExempt: ProxyExemptRow[];
}

export type LegalPathStatus = "allowed" | "notice" | "gate" | "blocked";

export interface LegalPathStep {
  hitId: string;
  status: LegalPathStatus;
  text: string;
}

export interface OverseasLegalPath {
  mode: OverseasMode;
  /** 가장 무거운 단계 — blocked > gate > notice > allowed */
  status: LegalPathStatus;
  steps: LegalPathStep[];
  /** 구매대행 §36 고지 문구(상세페이지 게시) — 안전관리대상제품이 아니면 null */
  notice: string[] | null;
  /** 적중한 별표13 행(구매대행) */
  exemptRows: { id: string; row: string }[];
  /** 이름 판정이라 사람이 품목 행·인증 구분을 확인해야 한다 */
  classificationNeeded: boolean;
  /** 사입: 인증·신고번호가 필요한 적중이 있다 */
  requiresCertNumber: boolean;
  /** 목록통관 배제 품목(일반 수입신고 · 미국 USD 200 특례 없음) — lib/importCost.ts listClearanceExcluded 로 넘긴다 */
  listClearanceExcluded: boolean;
}

export interface OverseasLegalInput {
  /** 상품명(국문 번역명 권장) — 별표13 키워드 대조 */
  name: string;
  /** 쿠팡·공급 분류 경로(대조 보조) */
  categoryPath?: string[] | null;
  book: OverseasLegalBook;
  /** 사입: 확인한 인증·신고번호(공급자적합성·안전기준준수는 시험성적서 번호). 빈 문자열은 없음으로 본다 */
  certNumbers?: string[] | null;
  /** 구매대행: 제품·포장에 KC 표시가 있는가 — 있으면 §57① 도안·번호 고지가 필요하다 */
  kcMarked?: boolean;
  /**
   * 구매대행: 사람이 확인한 전기용품 구분 — 별표13 에 없는 전기 적중을 막지 않을 근거.
   *   supplier_conformity = 공급자적합성확인 대상(구매대행업자는 규제 주체가 아님 — 메모리 kc-certification-law-2026 §26② 해석, 가정)
   *   not_covered         = 전기용품 아님(교류 30V·직류 42V 이하 등 — 운용요령 §3③)
   * 사람 확인(GATE)으로만 바뀌고, 사유는 화면에 그대로 남는다.
   */
  kcClassConfirmed?: { kind: "supplier_conformity" | "not_covered"; reason: string } | null;
}

const RANK: Record<LegalPathStatus, number> = { allowed: 0, notice: 1, gate: 2, blocked: 3 };

function norm(s: string): string {
  return s.toLowerCase().replace(/[\s\-_/()[\]{}.,·]/g, "");
}

function rowHits(text: string, rows: readonly ProxyExemptRow[]): ProxyExemptRow[] {
  return rows.filter(
    (r) => !(r.except ?? []).some((e) => e && text.includes(norm(e))) && r.keywords.some((k) => k && text.includes(norm(k))),
  );
}

/** 전안법 안전관리대상(전기·생활) 적중인가 — §36 고지 대상 */
const KC_SAFETY_RULES = new Set(["cert-electric", "cert-living"]);

export function overseasLegalPath(mode: OverseasMode, legalHits: readonly GateHit[], input: OverseasLegalInput): OverseasLegalPath {
  const text = norm([input.name, ...(input.categoryPath ?? [])].join(" "));
  const book = input.book;
  const steps: LegalPathStep[] = [];
  const exemptRows: { id: string; row: string }[] = [];
  let classificationNeeded = false;
  let requiresCertNumber = false;
  const certs = (input.certNumbers ?? []).map((c) => c.trim()).filter(Boolean);
  const listClearanceExcluded = legalHits.some((h) => book.listClearanceExcludedRuleIds.includes(h.id));
  const safetyTarget = legalHits.some((h) => KC_SAFETY_RULES.has(h.id));

  for (const h of legalHits) {
    if (h.level === "BLOCK") {
      steps.push({ hitId: h.id, status: "blocked", text: `${h.label} — 매입 방식과 무관하게 취급 불가` });
      continue;
    }
    if (mode === "overseas_stock") {
      if (h.level === "CERT") {
        requiresCertNumber = true;
        steps.push(
          certs.length
            ? { hitId: h.id, status: "gate", text: `${h.label} — 수입자로서 인증·신고번호 ${certs.join(", ")} 확인 · 텍스트 게시(번호 유효성은 사람이 확인)` }
            : {
                hitId: h.id,
                status: "blocked",
                text: `${h.label} — 사입은 판매자가 수입업자라 인증 의무 주체입니다(전안법 §5①·§15①·§23① — 형사). 인증·신고번호 없이 등록할 수 없습니다('인증대상 아님 사유'로 통과 불가)`,
              },
        );
        continue;
      }
      steps.push({ hitId: h.id, status: h.level === "IP" ? "allowed" : "gate", text: `${h.label} — ${h.action}` });
      continue;
    }

    // 구매대행
    if (h.id === "cert-kids") {
      steps.push({ hitId: h.id, status: "blocked", text: "어린이제품 — 어린이제품 안전특별법 §30 은 구매대행·수입대행도 금지합니다" });
      continue;
    }
    if (h.id === "cert-electric") {
      const rows = rowHits(text, book.proxyExempt).filter((r) => r.table === "1" || r.table === "3");
      if (rows.length) {
        exemptRows.push(...rows.map((r) => ({ id: r.id, row: r.row })));
        classificationNeeded = true;
        steps.push({ hitId: h.id, status: "notice", text: `전기용품 — 구매대행 특례 품목(${rows.map((r) => r.row).join(" · ")}) — §36 고지 후 가능. 품목 행이 맞는지 사람이 확인하십시오` });
      } else if (input.kcClassConfirmed?.reason.trim()) {
        classificationNeeded = true;
        const what = input.kcClassConfirmed.kind === "supplier_conformity" ? "공급자적합성확인 대상" : "전기용품 아님";
        steps.push({ hitId: h.id, status: "gate", text: `전기용품 — 별표13 에 없으나 사람이 «${what}»으로 확인: ${input.kcClassConfirmed.reason.trim()}` });
      } else {
        steps.push({
          hitId: h.id,
          status: "blocked",
          text: "전기용품 — 별표13 구매대행 특례 목록에 없습니다. 안전인증·안전확인 대상이면 KC 없이 구매대행할 수 없습니다(전안법 §10②·§19②)",
        });
      }
      continue;
    }
    if (h.id === "cert-living") {
      const blocked = rowHits(text, book.proxyBlockedLiving);
      const exempt = rowHits(text, book.proxyExempt).filter((r) => r.table === "2");
      if (blocked.length) {
        steps.push({ hitId: h.id, status: "blocked", text: `안전인증대상생활용품(${blocked.map((r) => r.row).join(" · ")}) — 별표13 에 없어 구매대행 불가(§10②)` });
      } else {
        exemptRows.push(...exempt.map((r) => ({ id: r.id, row: r.row })));
        classificationNeeded = true;
        steps.push({
          hitId: h.id,
          status: "notice",
          text: exempt.length
            ? `생활용품 — 구매대행 특례 품목(${exempt.map((r) => r.row).join(" · ")}) — §36 고지 후 가능`
            : "생활용품 — 안전확인대상생활용품은 전부 구매대행 가능(§35 3호), 공급자적합성·안전기준준수 대상도 구매대행업자 규제 밖(가정) — §36 고지 후 가능. 안전인증 대상이 아닌지 확인하십시오",
        });
      }
      continue;
    }
    if (h.id === "cert-radio") {
      steps.push({ hitId: h.id, status: "gate", text: "방송통신기자재 — 전파법의 구매대행 적용(개인 사용 면제가 판매 게시에도 되는지)은 미확인입니다. 사람이 판단하십시오" });
      continue;
    }
    steps.push({ hitId: h.id, status: h.level === "IP" ? "allowed" : "gate", text: `${h.label} — ${h.action}` });
  }

  let notice: string[] | null = null;
  if (mode === "overseas_proxy" && safetyTarget) {
    notice = [...book.proxyNotice.always];
    if (input.kcMarked) {
      const n = certs[0];
      notice.push(book.proxyNotice.marked.replace("{certNumber}", n ?? "(번호 확인 필요)"));
      if (!n) steps.push({ hitId: "kc-mark", status: "gate", text: "제품에 KC 표시가 있으면 도안과 인증·신고번호를 함께 고지해야 합니다(시행규칙 §57①) — 번호를 넣으십시오" });
    }
  }
  const status = steps.reduce<LegalPathStatus>((w, s) => (RANK[s.status] > RANK[w] ? s.status : w), "allowed");
  return { mode, status, steps, notice, exemptRows, classificationNeeded, requiresCertNumber, listClearanceExcluded };
}
