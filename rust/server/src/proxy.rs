//! Next 로 가는 무손실 리버스 프록시.
//!
//! - 메서드·경로·쿼리·헤더(홉 단위 제외)·본문을 그대로 넘긴다. **Host 는 원래 값 그대로** 둔다 —
//!   Tailscale(https://…:8444)·로컬(http://127.0.0.1:3000) 어느 쪽이든 Next 가 이관 전과 같은 Host·
//!   X-Forwarded-* 를 본다(Tailscale 이 붙인 X-Forwarded-* 도 그대로 통과).
//! - 응답은 상태·헤더(여러 Set-Cookie 포함)·본문을 그대로 돌려준다. 본문은 **버퍼링 없이 프레임 단위로**
//!   흘린다(채팅 ReadableStream·RSC 스트리밍). 리다이렉트는 따라가지 않는다(hyper 클라이언트는 원래 안 따라감).
//!   압축도 풀지 않고, 게이트웨이의 압축 레이어도 프록시 응답에는 걸리지 않는다(`Compressible` 표시 없음).
//! - 대기 상한은 연결 5초뿐이다. 응답 헤더·본문 대기에는 상한이 없다 — 이관 전 Next 직결과 같다(자체 호스팅
//!   Next 는 maxDuration 을 강제하지 않는다). 상한을 두면 비멱등 쓰기(products/create 쿠팡 등록)가 게이트웨이
//!   시간 초과 뒤 재시도로 중복될 수 있다.
//! - Next 가 죽어 있으면 502 + 한국어 사유 JSON(빈 화면 금지).

use std::error::Error as StdError;
use std::time::Duration;

use axum::body::Body;
use axum::extract::Request;
use axum::http::header::{CONNECTION, HOST};
use axum::http::uri::{Authority, PathAndQuery, Scheme};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, Version};
use axum::response::Response;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;

use crate::{Config, fail};

/// 홉 단위 헤더(RFC 9110 §7.6.1) — 프록시가 넘기지 않는다. content-length 는 본문을 그대로 흘리므로 유지한다.
const HOP_BY_HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

/// Node http 서버의 keepAliveTimeout 기본값(5초)보다 짧게 — 서버가 닫는 순간 재사용하다 끊기는 경합을 피한다.
const POOL_IDLE: Duration = Duration::from_secs(3);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

pub struct Upstream {
    client: Client<HttpConnector, Body>,
    scheme: Scheme,
    authority: Authority,
}

fn strip_hop_by_hop(h: &mut HeaderMap) {
    // Connection 헤더가 지명한 헤더도 홉 단위다.
    let named: Vec<HeaderName> = h
        .get_all(CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|t| HeaderName::from_bytes(t.trim().as_bytes()).ok())
        .collect();
    for n in named {
        h.remove(n);
    }
    for n in HOP_BY_HOP {
        h.remove(*n);
    }
}

/// 오류와 그 원인 사슬을 한 줄로.
fn chain(e: &dyn StdError) -> String {
    let mut s = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        s.push_str(": ");
        s.push_str(&c.to_string());
        cur = c.source();
    }
    s
}

impl Upstream {
    pub fn new(cfg: &Config) -> Self {
        let mut conn = HttpConnector::new();
        conn.set_connect_timeout(Some(CONNECT_TIMEOUT));
        conn.set_nodelay(true);
        let client = Client::builder(TokioExecutor::new())
            .pool_idle_timeout(POOL_IDLE)
            .build(conn);
        Self {
            client,
            scheme: cfg.node_scheme.clone(),
            authority: cfg.node_authority.clone(),
        }
    }

    fn base(&self) -> String {
        format!("{}://{}", self.scheme, self.authority)
    }

    fn uri_for(&self, pq: PathAndQuery) -> Result<Uri, String> {
        Uri::builder()
            .scheme(self.scheme.clone())
            .authority(self.authority.clone())
            .path_and_query(pq)
            .build()
            .map_err(|e| format!("업스트림 URI 생성 실패: {e}"))
    }

    pub async fn forward(&self, req: Request) -> Response {
        let (mut parts, body) = req.into_parts();
        let pq = parts
            .uri
            .path_and_query()
            .cloned()
            .unwrap_or_else(|| PathAndQuery::from_static("/"));
        let what = format!("{} {}", parts.method, pq);
        let uri = match self.uri_for(pq) {
            Ok(u) => u,
            Err(e) => return fail(StatusCode::BAD_REQUEST, &e),
        };
        // HTTP/2 요청은 Host 대신 :authority 로 온다 — 원래 호스트를 Host 로 옮겨 Next 가 같은 값을 보게 한다.
        if !parts.headers.contains_key(HOST)
            && let Some(a) = parts.uri.authority()
            && let Ok(v) = HeaderValue::from_str(a.as_str())
        {
            parts.headers.insert(HOST, v);
        }
        strip_hop_by_hop(&mut parts.headers);
        parts.uri = uri;
        parts.version = Version::HTTP_11;
        match self.client.request(Request::from_parts(parts, body)).await {
            Ok(resp) => {
                let (mut head, incoming) = resp.into_parts();
                strip_hop_by_hop(&mut head.headers);
                Response::from_parts(head, Body::new(incoming))
            }
            Err(e) => {
                let reason = if e.is_connect() {
                    format!(
                        "Next 서버({})에 연결하지 못했습니다 — 꺼져 있거나 기동 중입니다 ({what}): {}",
                        self.base(),
                        chain(&e)
                    )
                } else {
                    format!(
                        "Next 서버({}) 응답을 받지 못했습니다 ({what}): {}",
                        self.base(),
                        chain(&e)
                    )
                };
                eprintln!("[ddolx-server] 프록시 실패 — {reason}");
                fail(StatusCode::BAD_GATEWAY, &reason)
            }
        }
    }

    /// 서버 안에서 Next 의 `path` 를 GET 으로 읽는다(헤더·본문 전부 `timeout` 안에, 본문 상한 `limit` 바이트).
    /// 실패는 사람이 읽을 문장으로.
    pub async fn get_bytes(
        &self,
        path: &'static str,
        timeout: Duration,
        limit: usize,
    ) -> Result<(StatusCode, axum::body::Bytes), String> {
        let uri = self.uri_for(PathAndQuery::from_static(path))?;
        let req = Request::get(uri)
            .header(HOST, self.authority.as_str())
            .body(Body::empty())
            .map_err(|e| format!("요청 생성 실패: {e}"))?;
        let base = self.base();
        let work = async {
            let resp = self.client.request(req).await.map_err(|e| {
                if e.is_connect() {
                    format!("Next 서버({base})에 연결하지 못했습니다: {}", chain(&e))
                } else {
                    format!("Next 서버({base}) 응답을 받지 못했습니다: {}", chain(&e))
                }
            })?;
            let status = resp.status();
            let bytes = axum::body::to_bytes(Body::new(resp.into_body()), limit)
                .await
                .map_err(|e| format!("Next 서버({base}) 본문 읽기 실패: {}", chain(&e)))?;
            Ok((status, bytes))
        };
        match tokio::time::timeout(timeout, work).await {
            Ok(r) => r,
            Err(_) => Err(format!(
                "Next 서버({base})가 {}초 안에 답하지 않았습니다",
                timeout.as_secs_f32()
            )),
        }
    }

    /// `path` 에 GET 을 보내 `timeout` 안에 5xx 가 아닌 응답이 오면 true (serve.mjs probe 와 같은 기준).
    pub async fn responds(&self, path: &'static str, timeout: Duration) -> bool {
        let Ok(uri) = self.uri_for(PathAndQuery::from_static(path)) else {
            return false;
        };
        let req = match Request::get(uri).body(Body::empty()) {
            Ok(r) => r,
            Err(_) => return false,
        };
        matches!(
            tokio::time::timeout(timeout, self.client.request(req)).await,
            Ok(Ok(resp)) if resp.status().as_u16() < 500
        )
    }
}
