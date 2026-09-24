//! ddolx-server — 카이브라 AI 게이트웨이(127.0.0.1:3000).
//!
//! 왜: Node 의 동기 SQLite 때문에 느린 쿼리 하나(실측 58초)가 도는 동안 정적 파일 요청까지 전부 멈췄다.
//! 이 서버가 공개 포트를 받고, 요청을 세 갈래로 나눈다.
//!
//! - 정적 — `/_next/static/*`(immutable)·standalone `public/` 실파일을 디스크에서 직접(`statics`).
//!   Node 가 멈춰도 정적 파일은 나간다 — 지금 당장 효과가 있는 부분은 이것이다.
//! - `/api/v2/*` — 지금 라우트는 `health`·`summary/{key}` 두 개뿐이다(`api`). `sourcing.db` 를 읽기 전용
//!   연결 풀로 조회하고 쿼리는 전부 spawn_blocking. **지금 화면(Next)은 요약을 Node 에서 읽는다** —
//!   읽기 API 격리 효과는 화면(Svelte)이 v2 를 부르기 시작할 때부터다. 새 API 는 `api` 에 핸들러를 두고
//!   `router` 에 라우트를 더한다.
//! - 그 외 전부 — Next standalone(기본 127.0.0.1:3001)으로 무손실 스트리밍 프록시(`proxy`).
//!
//! 리스너 둘(auth): 주인 포트(`router`) — 로컬·테일넷 serve, 공개 포트(`public_router`) — Funnel, 로그인한 동업자만.
//!
//! 압축: Rust 가 만든 응답(정적 파일 중 압축 가능한 형식·JSON)만 Accept-Encoding 에 맞춰 gzip 한다
//! (Next 도 정적 파일을 gzip 으로 보냈다 — router-server.js `compress`). 프록시 응답은 Next 가 스스로 압축하므로
//! 건드리지 않는다 — 채팅 스트림이 압축 버퍼에 막히면 안 된다.

pub mod api;
pub mod auth;
pub mod curated;
pub mod db;
pub mod events;
pub mod keywords;
pub mod legacy;
pub mod legal;
pub mod proxy;
pub mod session;
pub mod sourcing;
pub mod spa;
pub mod statics;
pub mod unicode_other;
pub mod worker;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, LOCATION, VARY};
use axum::http::uri::{Authority, Scheme};
use axum::http::{Extensions, HeaderMap, HeaderValue, Method, StatusCode, Uri, Version};
use axum::response::Response;
use axum::routing::{get, post};
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{DefaultPredicate, Predicate};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const JSON_TYPE: &str = "application/json; charset=utf-8";

#[derive(Clone, Debug)]
pub struct Config {
    /// Next 서버 scheme(http 고정)
    pub node_scheme: Scheme,
    /// Next 서버 host:port
    pub node_authority: Authority,
    /// 저장소 루트 — 정적 경로(`.next/standalone/...`) 계산용
    pub root: PathBuf,
    /// `KAIBRA_DATA_DIR` — `sourcing.db` 가 있는 곳
    pub data_dir: PathBuf,
    /// 동시에 도는 DB 조회 상한(= 연결 풀 크기)
    pub db_pool_size: usize,
    /// SQLite busy_timeout
    pub db_busy_timeout: Duration,
    /// `/api/v2/health` 의 Next 응답 확인 대기 상한
    pub node_probe_timeout: Duration,
    /// #5 SSE — Node #4 를 읽는 주기(연결된 브라우저가 있을 때만)
    pub events_poll: Duration,
    /// #5 SSE — ping 간격
    pub events_ping: Duration,
    /// #5 SSE — Node #4 한 번 읽기 대기 상한
    pub events_fetch_timeout: Duration,
}

impl Config {
    /// `node_url` 은 `http://host:port` (경로 없음).
    pub fn new(node_url: &str, root: PathBuf, data_dir: PathBuf) -> Result<Self, String> {
        let uri: Uri = node_url
            .parse()
            .map_err(|e| format!("KAIBRA_NODE_URL '{node_url}' 해석 실패: {e}"))?;
        let scheme = uri.scheme().cloned().ok_or_else(|| {
            format!("KAIBRA_NODE_URL '{node_url}' 에 scheme 이 없습니다(예: http://127.0.0.1:3001)")
        })?;
        if scheme != Scheme::HTTP {
            return Err(format!("KAIBRA_NODE_URL '{node_url}' — http 만 지원합니다"));
        }
        let authority = uri
            .authority()
            .cloned()
            .ok_or_else(|| format!("KAIBRA_NODE_URL '{node_url}' 에 host:port 가 없습니다"))?;
        if !matches!(uri.path(), "" | "/") || uri.query().is_some() {
            return Err(format!(
                "KAIBRA_NODE_URL '{node_url}' 에 경로·쿼리를 붙이지 마십시오"
            ));
        }
        Ok(Self {
            node_scheme: scheme,
            node_authority: authority,
            root,
            data_dir,
            db_pool_size: 4,
            db_busy_timeout: Duration::from_secs(5),
            node_probe_timeout: Duration::from_secs(3),
            events_poll: Duration::from_secs(2),
            events_ping: Duration::from_secs(20),
            events_fetch_timeout: Duration::from_secs(5),
        })
    }

    pub fn node_url(&self) -> String {
        format!("{}://{}", self.node_scheme, self.node_authority)
    }

    /// Next 빌드 산출 정적 파일 — URL `/_next/static/*`
    pub fn next_static_dir(&self) -> PathBuf {
        self.root
            .join(".next")
            .join("standalone")
            .join(".next")
            .join("static")
    }

    /// standalone 트리의 public — URL `/*`
    pub fn public_dir(&self) -> PathBuf {
        self.root.join(".next").join("standalone").join("public")
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("sourcing.db")
    }

    /// 계정·세션·로그인 기록 — Rust 소유(auth)
    pub fn auth_db_path(&self) -> PathBuf {
        self.data_dir.join("auth.db")
    }

    /// 새 화면(Svelte SPA) 빌드 — URL `/v2/*`
    pub fn ui_build_dir(&self) -> PathBuf {
        self.root.join("ui").join("build")
    }

    /// 큐레이션 시장 — 돌고 있는 Next 가 읽는 standalone 복사본(scripts/prepare-standalone.mjs 가 defaults 를 복사).
    /// Node 를 은퇴시킬 때 `<ROOT>/defaults` 로 옮길지 다시 본다.
    pub fn curated_markets_path(&self) -> PathBuf {
        self.root
            .join(".next")
            .join("standalone")
            .join("defaults")
            .join("curated_markets.json")
    }

    /// lib/settings.ts FILE = dataPath("settings.json") — KAIBRA_DATA_DIR 아래(KAIBRA_CONFIG_DIR 가 아니다)
    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    /// 법무 규칙표 — lib/paths.ts readableDataPath("legal_gates.json"): 사용자 파일(KAIBRA_DATA_DIR) → 없으면 기본 자료(standalone)
    pub fn legal_files(&self) -> keywords::LegalFiles {
        keywords::LegalFiles {
            user_gates: self.data_dir.join("legal_gates.json"),
            bundled_gates: self
                .root
                .join(".next")
                .join("standalone")
                .join("defaults")
                .join("legal_gates.json"),
            markets: self.curated_markets_path(),
        }
    }
}

pub struct Inner {
    pub config: Config,
    pub upstream: proxy::Upstream,
    pub db: Arc<db::Pool>,
    /// access_log·watchlist 쓰기 연결 1개
    pub writer: Arc<db::Writer>,
    /// #5 SSE 방송
    pub events: events::Events,
    /// 동업자 계정·세션
    pub auth: Arc<auth::AuthDb>,
}

pub type AppState = Arc<Inner>;

pub fn build_state(config: Config) -> Result<AppState, String> {
    if config.db_pool_size == 0 {
        return Err("DB 연결 풀 크기는 1 이상이어야 합니다".to_string());
    }
    let upstream = proxy::Upstream::new(&config);
    let db = Arc::new(db::Pool::new(
        config.db_path(),
        config.db_pool_size,
        config.db_busy_timeout,
    ));
    let writer = Arc::new(db::Writer::new(config.db_path(), config.db_busy_timeout));
    let auth = Arc::new(auth::AuthDb::new(config.auth_db_path()));
    Ok(Arc::new(Inner {
        config,
        upstream,
        db,
        writer,
        events: events::Events::new(),
        auth,
    }))
}

/// 주인 포트 — 로컬·`tailscale serve`(테일넷)만 가리킨다. 들어온 요청은 전부 주인.
pub fn router(st: AppState) -> Router {
    routes()
        .layer(axum::middleware::from_fn(auth::owner_guard))
        .layer(CompressionLayer::new().compress_when(DefaultPredicate::new().and(marked)))
        .with_state(st)
}

/// 공개 포트 — `tailscale funnel` 만 가리킨다. 로그인한 동업자만, 주인 전용 경로는 403.
pub fn public_router(st: AppState) -> Router {
    routes()
        .layer(axum::middleware::from_fn_with_state(Arc::clone(&st), auth::public_guard))
        .layer(CompressionLayer::new().compress_when(DefaultPredicate::new().and(marked)))
        .with_state(st)
}

fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v2/health", get(api::health))
        .route("/api/v2/summary/{key}", get(api::summary))
        .route("/api/v2/me", get(session::me))
        .route("/api/v2/session/recent", get(session::recent))
        .route("/api/v2/session", post(session::set_session))
        .route("/api/v2/events", get(events::events))
        .route("/api/v2/auth/me", get(auth::me))
        .route("/api/v2/auth/login", post(auth::login))
        .route("/api/v2/auth/logout", post(auth::logout))
        .route("/api/v2/auth/requests", post(auth::create_request))
        .route(
            "/api/v2/auth/requests/mine",
            get(auth::my_request).delete(auth::cancel_request),
        )
        .route("/api/v2/people", get(auth::people))
        .route("/api/v2/people/{id}/{action}", post(auth::people_action))
        .route("/api/v2/activity", get(auth::activity))
        .route("/api/v2/security", get(auth::security).put(auth::set_security))
        .route("/api/v2/sourcing/tree", get(sourcing::tree))
        .route("/api/v2/sourcing/keywords", get(sourcing::keywords))
        .route("/api/v2/sourcing/keywords/{kw}/watch", post(sourcing::watch))
        .route("/v2", get(spa::serve))
        .route("/v2/", get(spa::serve))
        .route("/v2/{*rest}", get(spa::serve))
        .fallback(fallback)
}

/// 압축 대상 표시 — Rust 가 만든 응답에만 붙인다. 표시가 없는 응답(= Next 프록시)은 압축 레이어가
/// 본문을 그대로 흘린다(tower-http identity 본문 — 버퍼링 없음).
#[derive(Clone, Copy, Debug)]
pub struct Compressible;

fn marked(_: StatusCode, _: Version, _: &HeaderMap, ext: &Extensions) -> bool {
    ext.get::<Compressible>().is_some()
}

/// 응답을 압축 대상으로 표시하고 `Vary: Accept-Encoding` 을 단다(304 에도 같은 Vary 가 붙게 여기서 직접).
pub fn mark_compressible(resp: &mut Response) {
    resp.extensions_mut().insert(Compressible);
    resp.headers_mut()
        .append(VARY, HeaderValue::from_static("accept-encoding"));
}

/// 라우트에 없는 요청 — GET/HEAD 는 정적 파일을 먼저 찾고, 없으면 Next 로 넘긴다.
async fn fallback(State(st): State<AppState>, req: Request) -> Response {
    if (req.method() == Method::GET || req.method() == Method::HEAD)
        && let Some(resp) = statics::try_serve(&st.config, req.uri().path(), req.headers()).await
    {
        return resp;
    }
    // 옛 화면 주소 → 새 화면(API·정적 파일은 그대로 Next 로)
    if (req.method() == Method::GET || req.method() == Method::HEAD)
        && let Some(to) = legacy::redirect(req.uri().path(), req.uri().query())
        && let Ok(loc) = HeaderValue::from_str(&to)
    {
        let mut resp = Response::new(Body::empty());
        *resp.status_mut() = StatusCode::FOUND;
        resp.headers_mut().insert(LOCATION, loc);
        resp.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return resp;
    }
    st.upstream.forward(req).await
}

/// JSON 본문 응답(캐시 금지, 압축 대상).
pub fn json_bytes(code: StatusCode, body: Vec<u8>) -> Response {
    let mut resp = Response::new(Body::from(body));
    *resp.status_mut() = code;
    let h = resp.headers_mut();
    h.insert(CONTENT_TYPE, HeaderValue::from_static(JSON_TYPE));
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    mark_compressible(&mut resp);
    resp
}

/// `{ "ok": false, "reason": ... }` 응답.
pub fn fail(code: StatusCode, reason: &str) -> Response {
    let body = serde_json::json!({ "ok": false, "reason": reason });
    json_bytes(code, body.to_string().into_bytes())
}
