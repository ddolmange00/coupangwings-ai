import { createContext } from "svelte";
import type { CallFail } from "../api/client";
import type { KeywordsRes, TreeRes } from "../api/contract/keywords";
import type { LookupDepth, LookupRes, MatchRes, SearchRes } from "../api/contract/keywordDetail";
import { fetchKeywords, fetchTree, searchKeyword } from "../api/sourcing";
import type { Waiting } from "./jobs";

/**
 * S2 목록 상태 — (explore) 레이아웃이 하나 만들고 S2·S3 가 같이 쓴다(넓은 화면에서 S3 옆에 목록이 남는다).
 * #9 트리는 한 번, #10 표는 범위·필터가 바뀔 때 한 번(S2 완료 조건 ③). 한 번 받은 표는 메모리에 두고
 * 뒤로가기·S3 왕복 때 바로 보여 준 뒤 새로 받아 바꾼다(B-9 "직전 목록 데이터 재사용").
 * 실패(Fail)는 캐시하지 않는다 — 다음 진입에서 다시 부른다.
 */

export type SearchPhase =
  | { phase: "idle" }
  | { phase: "running"; q: string }
  | { phase: "done"; q: string; res: Extract<SearchRes, { ok: true }> }
  | { phase: "failed"; q: string; reason: string };

/**
 * S3 SKU 후보 패널(SkuPanel)의 키워드별 진행 상태 — 기다리는 긴 작업·빠른 조회 결과·시작 결과·끝 알림.
 * 상세는 키워드가 바뀔 때마다 새로 그린다(레이아웃 {#key keyword} 크로스페이드) — 패널 안에 두면 다른 키워드에 다녀오는 사이
 * 기다리던 작업이 사라져 끝나도 표를 다시 읽지 않고 실패 사유도 못 본다. 그래서 키워드별로 여기(레이아웃 수명) 둔다.
 */
export class SkuPanelState {
  waiting = $state<Waiting[]>([]);
  quick = $state<LookupRes | CallFail | null>(null);
  quickBusy = $state(false);
  started = $state<{ depth: LookupDepth | "match"; res: LookupRes | MatchRes | CallFail } | null>(null);
  finishedNotes = $state<string[]>([]);
}

export class Explorer {
  tree = $state<TreeRes | CallFail | null>(null);
  /** 지금 보이는 표 — key 는 #10 쿼리 문자열 */
  list = $state<{ key: string; res: KeywordsRes | CallFail } | null>(null);
  /** 받는 중(이전 값이 보이는 중일 수도 있다) */
  loading = $state(false);
  search = $state<SearchPhase>({ phase: "idle" });

  #cache = new Map<string, Extract<KeywordsRes, { ok: true }>>();
  #ctrl: AbortController | null = null;
  #treeCtrl: AbortController | null = null;
  #wanted = "";
  #panels = new Map<string, SkuPanelState>();

  /** 이 키워드의 SKU 패널 상태 — 없으면 만든다(세션 동안 유지) */
  skuPanel(keyword: string): SkuPanelState {
    let st = this.#panels.get(keyword);
    if (!st) {
      st = new SkuPanelState();
      this.#panels.set(keyword, st);
    }
    return st;
  }

  loadTree(force = false): void {
    if (this.tree !== null && !force) return;
    this.#treeCtrl?.abort();
    const ctrl = new AbortController();
    this.#treeCtrl = ctrl;
    void fetchTree(ctrl.signal).then((res) => {
      if (!ctrl.signal.aborted) this.tree = res;
    });
  }

  /** 이 쿼리의 표를 보인다. 캐시가 있으면 먼저 보이고 새로 받는다. */
  show(key: string): void {
    if (this.#wanted === key && (this.loading || this.list?.key === key)) return;
    this.#wanted = key;
    const cached = this.#cache.get(key);
    this.list = cached ? { key, res: cached } : null;
    this.#fetch(key);
  }

  /** 저장분이 바뀌었다(★·수집·검색) — 캐시를 비우고 지금 표를 다시 받는다. */
  invalidate(): void {
    this.#cache.clear();
    if (this.#wanted) this.#fetch(this.#wanted);
  }

  /** 받을 표가 없는 상태(검색어 없는 검색 범위) */
  clear(): void {
    this.#ctrl?.abort();
    this.#wanted = "";
    this.list = null;
    this.loading = false;
  }

  #fetch(key: string): void {
    this.#ctrl?.abort();
    const ctrl = new AbortController();
    this.#ctrl = ctrl;
    this.loading = true;
    void fetchKeywords(key, ctrl.signal).then((res) => {
      if (ctrl.signal.aborted) return;
      if (res.ok) this.#cache.set(key, res);
      this.list = { key, res };
      this.loading = false;
    });
  }

  /**
   * #11 직접 검색 — 그 자리에서 조회·적재. 끝나면 표를 다시 받는다(결과 = #10 search 범위의 같은 표).
   * 외부 조회가 실패해도 저장분 표는 그대로 보인다(S2 빈 상태: "사유 + 저장분 있으면 저장분").
   */
  async runSearch(q: string): Promise<void> {
    this.search = { phase: "running", q };
    const res = await searchKeyword(q);
    this.search = res.ok ? { phase: "done", q, res } : { phase: "failed", q, reason: res.reason };
    this.invalidate();
  }
}

export const [getExplorer, setExplorer] = createContext<Explorer>();
