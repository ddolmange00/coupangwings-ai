//! #5 GET /api/v2/events — 상태 띠 SSE(계약 ui/src/lib/api/contract/status.ts).
//!
//! 진행 상태는 Next 메모리에 있어 Node #4(`GET /api/v2/status`)가 답한다. 이 서버는 **연결된 브라우저가 1명 이상일 때만**
//! #4 를 서버 안에서 주기(기본 2초)마다 읽고, 값이 바뀔 때만 `event: status` 로 민다. 브라우저는 폴링하지 않는다.
//! - 비교는 최상위 `asOf` 를 뺀 JSON 값으로 한다 — asOf 는 매 응답 "지금"이라 넣으면 매번 바뀐 것이 된다.
//!   중계는 받은 JSON 을 구조체로 옮기지 않고 그대로(한 줄로 다시 쓴 것만) 싣는다 — status.ts 가 바뀌어도 이 서버는 안 바뀐다.
//! - Node 가 답하지 않거나 JSON 이 아니면 `{ ok:false, reason }` 을 status 이벤트로 싣는다(화면: "상태 확인 실패 — 사유").
//! - `event: ping` `data: {}` 를 연결마다 20초 간격으로(연결 유지).
//! - 마지막 브라우저가 끊기면 다음 주기에 읽기를 멈추고 값을 비운다. 다시 들어오면 즉시 한 번 읽는다.
//!
//! 응답은 압축하지 않는다(압축 버퍼에 이벤트가 갇히면 안 된다 — Compressible 표시 없음).

use std::convert::Infallible;
use std::sync::{Arc, Mutex, PoisonError};

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::response::Response;
use futures_util::stream;
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::{Instant, MissedTickBehavior, interval, interval_at};

use crate::AppState;

/// Node #4 경로
pub const STATUS_PATH: &str = "/api/v2/status";
const STATUS_BODY_LIMIT: usize = 1 << 20;

pub struct Events {
    /// 지금 값(status 이벤트 data 한 줄). 읽기가 멈춰 있으면 None.
    tx: watch::Sender<Option<Arc<str>>>,
    /// 읽기 작업이 도는가 — 구독·종료 판단을 같은 잠금 안에서 해 경합을 없앤다.
    running: Mutex<bool>,
}

impl Default for Events {
    fn default() -> Self {
        Self::new()
    }
}

impl Events {
    pub fn new() -> Self {
        let (tx, _) = watch::channel(None);
        Self {
            tx,
            running: Mutex::new(false),
        }
    }

    /// 지금 연결된 브라우저 수(테스트·관찰용)
    pub fn clients(&self) -> usize {
        self.tx.receiver_count()
    }
}

/// Node #4 응답 → (이벤트 data, 비교용 값)
async fn fetch_status(st: &AppState) -> (String, Value) {
    let failed = |reason: String| {
        let v = json!({ "ok": false, "reason": format!("상태 확인 실패 — {reason}") });
        (v.to_string(), v)
    };
    let (status, body) = match st
        .upstream
        .get_bytes(STATUS_PATH, st.config.events_fetch_timeout, STATUS_BODY_LIMIT)
        .await
    {
        Ok(r) => r,
        Err(e) => return failed(format!("{STATUS_PATH}: {e}")),
    };
    let parsed: Option<Value> = serde_json::from_slice(&body).ok();
    let ok_flag = parsed
        .as_ref()
        .and_then(|v| v.get("ok"))
        .and_then(Value::as_bool);
    let value = match (parsed, ok_flag) {
        (Some(v), Some(true)) if status.is_success() => v,
        // Node 가 사유를 실어 보낸 Fail 은 상태 코드와 무관하게 그대로 중계한다.
        (Some(v), Some(false)) => v,
        (Some(_), _) if status.is_success() => {
            return failed(format!("{STATUS_PATH} 응답에 ok 가 없습니다 — 계약(status.ts) 위반"));
        }
        (None, _) if status.is_success() => {
            return failed(format!("{STATUS_PATH} 응답이 JSON 이 아닙니다"));
        }
        _ => {
            return failed(format!(
                "{STATUS_PATH} 가 HTTP {} 를 돌려줬습니다{}",
                status.as_u16(),
                if status == StatusCode::NOT_FOUND {
                    " — Node 에 이 경로가 없습니다"
                } else {
                    ""
                }
            ));
        }
    };
    let mut cmp = value.clone();
    if let Some(obj) = cmp.as_object_mut() {
        obj.remove("asOf");
    }
    (value.to_string(), cmp)
}

async fn poll_loop(st: AppState) {
    let mut tick = interval(st.config.events_poll);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut last: Option<Value> = None;
    loop {
        tick.tick().await;
        {
            let mut running = st.events.running.lock().unwrap_or_else(PoisonError::into_inner);
            if st.events.tx.receiver_count() == 0 {
                *running = false;
                st.events.tx.send_replace(None);
                return;
            }
        }
        let (data, cmp) = fetch_status(&st).await;
        if last.as_ref() != Some(&cmp) {
            last = Some(cmp);
            st.events.tx.send_replace(Some(Arc::from(data)));
        }
    }
}

fn frame(event: &str, data: &str) -> Bytes {
    Bytes::from(format!("event: {event}\ndata: {data}\n\n"))
}

struct Conn {
    rx: watch::Receiver<Option<Arc<str>>>,
    ping: tokio::time::Interval,
    first: bool,
}

/// #5 — text/event-stream
pub async fn events(State(st): State<AppState>) -> Response {
    let rx = {
        let mut running = st.events.running.lock().unwrap_or_else(PoisonError::into_inner);
        let rx = st.events.tx.subscribe();
        if !*running {
            *running = true;
            tokio::spawn(poll_loop(Arc::clone(&st)));
        }
        rx
    };
    let every = st.config.events_ping;
    let conn = Conn {
        rx,
        ping: interval_at(Instant::now() + every, every),
        first: true,
    };
    let body = stream::unfold(conn, |mut c| async move {
        if c.first {
            c.first = false;
            let now = c.rx.borrow_and_update().clone();
            if let Some(data) = now {
                return Some((Ok::<_, Infallible>(frame("status", &data)), c));
            }
        }
        loop {
            tokio::select! {
                changed = c.rx.changed() => {
                    if changed.is_err() {
                        return None;
                    }
                    let now = c.rx.borrow_and_update().clone();
                    if let Some(data) = now {
                        return Some((Ok(frame("status", &data)), c));
                    }
                }
                _ = c.ping.tick() => return Some((Ok(frame("ping", "{}")), c)),
            }
        }
    });
    let mut resp = Response::new(Body::from_stream(body));
    let h = resp.headers_mut();
    h.insert(CONTENT_TYPE, HeaderValue::from_static("text/event-stream; charset=utf-8"));
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}
