import { createContext } from "svelte";
import type { StatusRes } from "../api/contract/status";
import type { Conn } from "./band";

/**
 * #5 GET /api/v2/events (SSE) 한 줄기 — 앱 전체에 1개. 폴링하지 않는다(S0 완료 조건 ③).
 * 이름이 정해진 뒤 셸이 start() 한다(이름 전 데이터 요청 0건 — S0 완료 조건 ①).
 *
 * 끊기면 브라우저가 스스로 다시 붙는다(retrying). 서버가 연결을 거절해 브라우저가 포기하면(closed)
 * 자동으로 다시 붙지 않고 [다시 연결] 버튼을 기다린다 — 재시도 루프를 만들지 않는다.
 * 숨은 탭에서는 받기만 하고 화면 값은 바꾸지 않는다(렌더 정지, B-9). 다시 보이면 마지막 값을 한 번에 반영한다.
 */
export class StatusStream {
  conn = $state<Conn>("connecting");
  status = $state<StatusRes | null>(null);

  #source: EventSource | null = null;
  #held: { conn: Conn; status: StatusRes | null } | null = null;
  #onVisible = () => {
    if (!document.hidden && this.#held) {
      this.conn = this.#held.conn;
      this.status = this.#held.status;
      this.#held = null;
    }
  };

  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  start(): void {
    if (this.#source) return;
    document.addEventListener("visibilitychange", this.#onVisible);
    this.#open();
  }

  stop(): void {
    this.#source?.close();
    this.#source = null;
    document.removeEventListener("visibilitychange", this.#onVisible);
  }

  /** closed 뒤 사람이 누르는 [다시 연결]. */
  reconnect(): void {
    this.#source?.close();
    this.#source = null;
    this.#apply("connecting", this.status);
    this.#open();
  }

  #open(): void {
    const source = new EventSource(this.url);
    this.#source = source;
    source.onopen = () => this.#apply("open", this.#current().status);
    source.onerror = () => {
      this.#apply(source.readyState === EventSource.CLOSED ? "closed" : "retrying", this.#current().status);
    };
    source.addEventListener("status", (event) => {
      let next: StatusRes;
      try {
        next = JSON.parse((event as MessageEvent<string>).data) as StatusRes;
      } catch (e) {
        next = { ok: false, reason: `상태 이벤트를 읽지 못했습니다 — ${e instanceof Error ? e.message : String(e)}` };
      }
      this.#apply("open", next);
    });
  }

  /** 숨은 탭이면 붙잡아 두고, 보이면 바로 반영한다. */
  #current(): { conn: Conn; status: StatusRes | null } {
    return this.#held ?? { conn: this.conn, status: this.status };
  }

  #apply(conn: Conn, status: StatusRes | null): void {
    if (document.hidden) {
      this.#held = { conn, status };
      return;
    }
    this.conn = conn;
    this.status = status;
  }
}

/** 셸이 만든 줄기 하나를 화면들이 같이 읽는다(S3 조회 진행 · S2 수집 중 표시). 두 번째 연결을 만들지 않는다. */
export const [getStatusStream, setStatusStream] = createContext<StatusStream>();
