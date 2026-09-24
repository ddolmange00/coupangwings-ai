//! 게이트웨이 계약 테스트 — 가짜 Next(테스트 안의 로컬 axum)와 임시 저장소로 검증한다.
//! (a) 상태·헤더·본문·여러 Set-Cookie 통과, Host 유지, 홉 단위 헤더 제거
//! (b) 스트리밍 — 첫 청크가 끝 전에 도착(버퍼링 없음)
//! (c) 리다이렉트 비추종
//! (d) 업스트림 다운 → 502 + 한국어 사유, health.node=false
//! (e) 정적 — immutable/ETag/304, public 실파일만, 경로 탈출 차단, 없으면 Next 로
//! (f) summary — 행 있음/행 없음/표 없음/DB 없음/모르는 key
//! (g) 느린 blocking 쿼리가 도는 중에도 정적·health·프록시가 즉시 응답
//! (h) gzip — Rust 가 만든 응답(정적·v2 JSON)만 압축, 프록시 응답은 그대로
//! (w) Windows 전용 — 끝 점·끝 공백·밖을 가리키는 junction 은 서빙하지 않음

use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use ddolx_server::{Config, build_state, router};
use http_body_util::BodyExt;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use rusqlite::Connection;
use serde_json::Value;
use tokio::sync::Notify;

const NOT_READY: &str = "요약 준비 중 — 오늘 수집이 끝나면 계산됩니다";
const SECRET: &str = "TOP-SECRET-DO-NOT-SERVE";
const BIG_JS: &str = "export const label = \"카이브라 AI 게이트웨이 압축 확인용 번들\";\n";
const SUMMARY_DDL: &str = "CREATE TABLE IF NOT EXISTS screen_summary (key TEXT PRIMARY KEY, snapshot_date TEXT, \
     computed_at TEXT NOT NULL, elapsed_ms INTEGER NOT NULL, payload TEXT NOT NULL)";

// ---------------------------------------------------------------- 가짜 Next

#[derive(Default)]
struct Mock {
    /// 라우트에 없는 경로(= Next 로 프록시된 정적/페이지 요청) 수
    fallback_hits: AtomicUsize,
    target_hits: AtomicUsize,
    release: Notify,
}

async fn echo(req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let body = axum::body::to_bytes(body, 1 << 20)
        .await
        .expect("echo body");
    let h = |n: &str| {
        parts
            .headers
            .get(n)
            .map(|v| v.to_str().expect("ascii header").to_string())
            .unwrap_or_default()
    };
    let text = format!(
        "{} {} host={} xfp={} cookie={} ct={} hop={} body={}",
        parts.method,
        parts.uri,
        h("host"),
        h("x-forwarded-proto"),
        h("cookie"),
        h("content-type"),
        h("x-secret-hop"),
        String::from_utf8_lossy(&body)
    );
    Response::builder()
        .status(StatusCode::CREATED)
        .header(
            header::SET_COOKIE,
            "kaibra_worker=%EB%AF%BC%EC%A7%80; Path=/; HttpOnly; SameSite=Lax",
        )
        .header(header::SET_COOKIE, "second=2; Path=/")
        .header("x-upstream", "yes")
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(text))
        .expect("echo response")
}

async fn stream(State(m): State<Arc<Mock>>) -> Response {
    let chunks = futures_util::stream::unfold(0u8, move |i| {
        let m = Arc::clone(&m);
        async move {
            match i {
                0 => Some((Ok::<_, Infallible>(Bytes::from_static(b"first\n")), 1)),
                1 => {
                    m.release.notified().await;
                    Some((Ok(Bytes::from_static(b"second\n")), 2))
                }
                _ => None,
            }
        }
    });
    Response::builder()
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from_stream(chunks))
        .expect("stream response")
}

fn mock_app(m: Arc<Mock>) -> Router {
    Router::new()
        .route("/echo", any(echo))
        .route("/stream", get(stream))
        .route(
            "/go",
            get(|| async { (StatusCode::FOUND, [(header::LOCATION, "/target")], "moved") }),
        )
        .route(
            "/target",
            get(|State(m): State<Arc<Mock>>| async move {
                m.target_hits.fetch_add(1, Ordering::SeqCst);
                "target"
            }),
        )
        .route(
            "/api/llm-status",
            get(|| async { axum::Json(serde_json::json!({ "available": false })) }),
        )
        .fallback(|State(m): State<Arc<Mock>>, req: Request| async move {
            m.fallback_hits.fetch_add(1, Ordering::SeqCst);
            (StatusCode::NOT_FOUND, format!("from-next {}", req.uri())).into_response()
        })
        .with_state(m)
}

async fn serve(app: Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = l.local_addr().expect("addr");
    tokio::spawn(async move {
        axum::serve(l, app).await.expect("serve");
    });
    format!("http://{addr}")
}

// ---------------------------------------------------------------- 게이트웨이 환경

struct Env {
    dir: tempfile::TempDir,
    base: String,
    mock: Arc<Mock>,
    db: PathBuf,
}

fn write(p: PathBuf, body: &[u8]) {
    std::fs::create_dir_all(p.parent().expect("parent")).expect("mkdir");
    std::fs::write(p, body).expect("write");
}

/// `node_url` 이 None 이면 가짜 Next 를 띄워 연결한다.
async fn setup(node_url: Option<String>, tweak: impl FnOnce(&mut Config)) -> Env {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path().join("repo");
    let sa = root.join(".next").join("standalone");
    write(sa.join(".next/static/chunks/app.js"), b"console.log(1)");
    write(
        sa.join(".next/static/chunks/big.js"),
        BIG_JS.repeat(200).as_bytes(),
    );
    write(sa.join(".next/static/media/f.woff2"), b"wOF2");
    write(sa.join("public/logo.svg"), b"<svg/>");
    write(
        sa.join("public/\u{d55c}\u{ae00}.txt"),
        "한글 파일".as_bytes(),
    );
    // 밖에 있는 비밀 — 어떤 경로로도 나오면 안 된다
    write(root.join("secret.txt"), SECRET.as_bytes());
    write(sa.join("secret.txt"), SECRET.as_bytes());
    write(sa.join(".next/secret.txt"), SECRET.as_bytes());
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).expect("mkdir data");

    let mock = Arc::new(Mock::default());
    let node = match node_url {
        Some(u) => u,
        None => serve(mock_app(Arc::clone(&mock))).await,
    };
    let mut cfg = Config::new(&node, root, data.clone()).expect("config");
    tweak(&mut cfg);
    let st = build_state(cfg).expect("state");
    let base = serve(router(st)).await;
    Env {
        dir,
        base,
        mock,
        db: data.join("sourcing.db"),
    }
}

fn client() -> Client<HttpConnector, Body> {
    Client::builder(TokioExecutor::new()).build(HttpConnector::new())
}

async fn send_raw(req: axum::http::Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
    let resp = client().request(req).await.expect("gateway request");
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = resp.into_body().collect().await.expect("body").to_bytes();
    (status, headers, bytes.to_vec())
}

async fn send(req: axum::http::Request<Body>) -> (StatusCode, HeaderMap, String) {
    let (status, headers, bytes) = send_raw(req).await;
    (
        status,
        headers,
        String::from_utf8_lossy(&bytes).into_owned(),
    )
}

async fn fetch(url: &str) -> (StatusCode, HeaderMap, String) {
    send(
        axum::http::Request::get(url)
            .body(Body::empty())
            .expect("req"),
    )
    .await
}

fn json(body: &str) -> Value {
    serde_json::from_str(body).unwrap_or_else(|e| panic!("JSON 아님({e}): {body}"))
}

fn hdr<'a>(h: &'a HeaderMap, name: &str) -> &'a str {
    h.get(name)
        .map(|v| v.to_str().expect("ascii"))
        .unwrap_or("")
}

// ---------------------------------------------------------------- (a)~(d) 프록시

#[tokio::test]
async fn a_proxy_passes_status_headers_body_and_cookies() {
    let env = setup(None, |_| {}).await;
    let req = axum::http::Request::post(format!("{}/echo?q=1&r=%ED%95%9C", env.base))
        .header(header::HOST, "node.tail9d635c.ts.net:8444")
        .header("x-forwarded-proto", "https")
        .header(header::COOKIE, "kaibra_worker=abc")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CONNECTION, "x-secret-hop")
        .header("x-secret-hop", "1")
        .body(Body::from("{\"x\":1}"))
        .expect("req");
    let (status, headers, body) = send(req).await;
    assert_eq!(status, StatusCode::CREATED);
    let cookies: Vec<&str> = headers
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|v| v.to_str().expect("ascii"))
        .collect();
    assert_eq!(
        cookies,
        [
            "kaibra_worker=%EB%AF%BC%EC%A7%80; Path=/; HttpOnly; SameSite=Lax",
            "second=2; Path=/"
        ]
    );
    assert_eq!(hdr(&headers, "x-upstream"), "yes");
    assert_eq!(hdr(&headers, "content-type"), "text/plain; charset=utf-8");
    assert_eq!(
        body,
        "POST /echo?q=1&r=%ED%95%9C host=node.tail9d635c.ts.net:8444 xfp=https cookie=kaibra_worker=abc \
         ct=application/json hop= body={\"x\":1}"
    );
}

#[tokio::test]
async fn b_streaming_is_not_buffered() {
    let env = setup(None, |_| {}).await;
    let req = axum::http::Request::get(format!("{}/stream", env.base))
        .body(Body::empty())
        .expect("req");
    let resp = client().request(req).await.expect("stream request");
    assert_eq!(resp.status(), StatusCode::OK);
    let mut body = resp.into_body();
    // 업스트림은 release 전까지 두 번째 청크를 보내지 않는다 — 버퍼링하면 첫 청크도 오지 않는다.
    let first = tokio::time::timeout(Duration::from_secs(5), body.frame())
        .await
        .expect("첫 청크가 스트림 끝 전에 도착해야 한다")
        .expect("frame")
        .expect("frame ok")
        .into_data()
        .expect("data frame");
    assert_eq!(&first[..], b"first\n");
    env.mock.release.notify_one();
    let rest = tokio::time::timeout(Duration::from_secs(5), body.collect())
        .await
        .expect("나머지")
        .expect("collect")
        .to_bytes();
    assert_eq!(&rest[..], b"second\n");
}

#[tokio::test]
async fn c_redirect_is_not_followed() {
    let env = setup(None, |_| {}).await;
    let (status, headers, body) = fetch(&format!("{}/go", env.base)).await;
    assert_eq!(status, StatusCode::FOUND);
    assert_eq!(hdr(&headers, "location"), "/target");
    assert_eq!(body, "moved");
    assert_eq!(env.mock.target_hits.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn d_upstream_down_gives_502_with_korean_reason() {
    let dead = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        format!("http://{}", l.local_addr().expect("addr"))
    };
    let env = setup(Some(dead.clone()), |_| {}).await;
    let (status, headers, body) = fetch(&format!("{}/api/llm-status", env.base)).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(
        hdr(&headers, "content-type"),
        "application/json; charset=utf-8"
    );
    let v = json(&body);
    assert_eq!(v["ok"], false);
    let reason = v["reason"].as_str().expect("reason");
    assert!(
        reason.starts_with(&format!("Next 서버({dead})에 연결하지 못했습니다")),
        "{reason}"
    );
    assert!(reason.contains("GET /api/llm-status"), "{reason}");

    let (status, _, body) = fetch(&format!("{}/api/v2/health", env.base)).await;
    assert_eq!(status, StatusCode::OK);
    let v = json(&body);
    assert_eq!(v["ok"], true);
    assert_eq!(v["node"], false);
    assert_eq!(v["db"], false);
    assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
}

// ---------------------------------------------------------------- (e) 정적

#[tokio::test]
async fn e_static_files_cache_headers_and_traversal() {
    let env = setup(None, |_| {}).await;
    let hits = || env.mock.fallback_hits.load(Ordering::SeqCst);

    let (status, headers, body) = fetch(&format!("{}/_next/static/chunks/app.js", env.base)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, "console.log(1)");
    assert_eq!(
        hdr(&headers, "content-type"),
        "application/javascript; charset=utf-8"
    );
    assert_eq!(
        hdr(&headers, "cache-control"),
        "public, max-age=31536000, immutable"
    );
    let etag = hdr(&headers, "etag").to_string();
    assert!(etag.starts_with("W/\""), "{etag}");
    let (status, headers, _) = fetch(&format!("{}/_next/static/media/f.woff2", env.base)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(hdr(&headers, "content-type"), "font/woff2");

    let req = axum::http::Request::get(format!("{}/_next/static/chunks/app.js", env.base))
        .header(header::IF_NONE_MATCH, etag.as_str())
        .body(Body::empty())
        .expect("req");
    let (status, _, body) = send(req).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(body, "");
    assert_eq!(hits(), 0, "직접 서빙한 정적 파일이 Next 로 가면 안 된다");

    // 경로 탈출 — 404, 비밀 비노출, Next 로도 넘기지 않음
    for p in [
        "/_next/static/../../secret.txt",
        "/_next/static/../secret.txt",
        "/_next/static/..%2F..%2F..%2Fsecret.txt",
        "/_next/static/%2e%2e/%2e%2e/%2e%2e/secret.txt",
        "/_next/static/chunks/..%5C..%5C..%5Csecret.txt",
        "/_next/static/C:%5CWindows%5Cwin.ini",
        "/_next/static/chunks//app.js",
        "/_next/static/chunks/app.js%00.png",
    ] {
        let (status, _, body) = fetch(&format!("{}{p}", env.base)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{p}");
        assert!(!body.contains(SECRET), "{p}: {body}");
        assert_eq!(json(&body)["ok"], false, "{p}");
    }
    assert_eq!(hits(), 0);

    // /_next/static 에 없는 파일 → Next
    let (status, _, body) = fetch(&format!("{}/_next/static/chunks/missing.js", env.base)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, "from-next /_next/static/chunks/missing.js");

    // public 실파일
    let (status, headers, body) = fetch(&format!("{}/logo.svg", env.base)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, "<svg/>");
    assert_eq!(hdr(&headers, "content-type"), "image/svg+xml");
    assert_eq!(hdr(&headers, "cache-control"), "public, max-age=0");
    let (status, headers, body) = fetch(&format!("{}/%ED%95%9C%EA%B8%80.txt", env.base)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, "한글 파일");
    assert_eq!(hdr(&headers, "content-type"), "text/plain; charset=utf-8");

    // public 밖·대소문자 불일치·GET 아닌 요청 → Next 로(비밀 비노출)
    let before = hits();
    for p in [
        "/..%2Fsecret.txt",
        "/..%2F..%2Fsecret.txt",
        "/%2e%2e/secret.txt",
        "/LOGO.SVG",
        "/secret.txt",
    ] {
        let (status, _, body) = fetch(&format!("{}{p}", env.base)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{p}");
        assert!(body.starts_with("from-next "), "{p}: {body}");
        assert!(!body.contains(SECRET), "{p}");
    }
    let req = axum::http::Request::post(format!("{}/logo.svg", env.base))
        .body(Body::empty())
        .expect("req");
    let (_, _, body) = send(req).await;
    assert_eq!(body, "from-next /logo.svg");
    assert_eq!(hits(), before + 6);
}

// ---------------------------------------------------------------- (f) summary

fn wal_writer(path: &PathBuf) -> Connection {
    let w = Connection::open(path).expect("open writer");
    w.execute_batch("PRAGMA journal_mode=WAL;").expect("wal");
    w
}

#[tokio::test]
async fn f_summary_three_states_and_errors() {
    let env = setup(None, |_| {}).await;
    let url = |k: &str| format!("{}/api/v2/summary/{k}", env.base);

    // DB 파일 없음 → 500(빈 성공 금지), 읽기 전용이라 파일을 만들지 않는다
    let (status, _, body) = fetch(&url("dbStatus")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    let v = json(&body);
    assert_eq!(v["ok"], false);
    assert!(
        v["reason"]
            .as_str()
            .expect("reason")
            .starts_with("저장소 조회 실패 — "),
        "{body}"
    );
    assert!(!env.db.exists(), "읽기 전용 연결이 DB 를 만들면 안 된다");

    // 표 없음
    let w = wal_writer(&env.db);
    w.execute_batch("CREATE TABLE keyword_daily (keyword TEXT);")
        .expect("ddl");
    let (status, _, body) = fetch(&url("dbStatus")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json(&body),
        serde_json::json!({ "ok": false, "reason": NOT_READY })
    );

    // 표는 있고 행 없음 (풀에 남은 연결이 새 스키마를 본다)
    w.execute_batch(SUMMARY_DDL).expect("ddl");
    let (status, _, body) = fetch(&url("dbStatus")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json(&body),
        serde_json::json!({ "ok": false, "reason": NOT_READY })
    );

    // 행 있음 — payload 는 키 순서·숫자 표기 그대로
    let payload = r#"{"z":1,"a":[1,2.50,{"k":"한글"}]}"#;
    w.execute(
        "INSERT INTO screen_summary VALUES ('dbStatus', '2026-09-23', '2026-09-23T18:40:00.000Z', 57900, ?1)",
        [payload],
    )
    .expect("insert");
    w.execute(
        "INSERT INTO screen_summary VALUES ('categoryReport', NULL, '2026-09-23T18:41:00.000Z', 2000, '[]')",
        [],
    )
    .expect("insert");
    let (status, headers, body) = fetch(&url("dbStatus")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        hdr(&headers, "content-type"),
        "application/json; charset=utf-8"
    );
    assert_eq!(hdr(&headers, "cache-control"), "no-store");
    assert_eq!(
        body,
        format!(
            r#"{{"ok":true,"key":"dbStatus","snapshotDate":"2026-09-23","computedAt":"2026-09-23T18:40:00.000Z","elapsedMs":57900,"data":{payload}}}"#
        )
    );
    let v = json(&fetch(&url("categoryReport")).await.2);
    assert_eq!(v["snapshotDate"], Value::Null);
    assert_eq!(v["data"], serde_json::json!([]));
    // 같은 표의 다른 key 는 아직 없음
    assert_eq!(
        json(&fetch(&url("activeSeedTree")).await.2)["reason"],
        NOT_READY
    );

    // 모르는 key → 404
    let (status, _, body) = fetch(&url("nope")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json(&body)["ok"], false);

    // 깨진 payload → 500(숨기지 않음)
    w.execute(
        "INSERT INTO screen_summary VALUES ('activeSeedTree', NULL, 'x', 1, '{broken')",
        [],
    )
    .expect("insert");
    let (status, _, body) = fetch(&url("activeSeedTree")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(
        json(&body)["reason"]
            .as_str()
            .expect("reason")
            .contains("payload JSON 파싱 실패"),
        "{body}"
    );

    // 쓰는 쪽이 모두 닫혀 -wal 이 없는 WAL DB 도 읽는다(Node 는 요청마다 열고 닫는다)
    let env2 = setup(None, |_| {}).await;
    {
        let w2 = wal_writer(&env2.db);
        w2.execute_batch(SUMMARY_DDL).expect("ddl");
        w2.execute(
            "INSERT INTO screen_summary VALUES ('dbStatus', NULL, 't', 1, '{}')",
            [],
        )
        .expect("insert");
    }
    let wal = env2.db.with_file_name("sourcing.db-wal");
    assert!(!wal.exists(), "전제: 마지막 연결이 닫히면 -wal 이 지워진다");
    let (status, _, body) = fetch(&format!("{}/api/v2/summary/dbStatus", env2.base)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(json(&body)["ok"], true);
}

// ---------------------------------------------------------------- (g) 느린 쿼리 격리

/// current_thread 런타임 — 쿼리가 비동기 스레드에서 돌면 다른 요청이 전부 멈춰 시간 단언이 깨진다.
#[tokio::test]
async fn g_slow_query_does_not_block_static_health_or_proxy() {
    let env = setup(None, |c| c.db_busy_timeout = Duration::from_secs(30)).await;
    // 롤백 저널 DB 에 EXCLUSIVE 잠금을 쥐면 읽기 연결은 busy_timeout 동안 SQLite 안에서 블로킹된다(실측 58초 쿼리의 대역).
    let w = Connection::open(&env.db).expect("open");
    w.execute_batch(SUMMARY_DDL).expect("ddl");
    w.execute(
        "INSERT INTO screen_summary VALUES ('dbStatus', '2026-09-23', 't', 1, '{\"n\":1}')",
        [],
    )
    .expect("insert");
    w.execute_batch("BEGIN EXCLUSIVE;").expect("lock");

    let base = env.base.clone();
    let slow = tokio::spawn(async move {
        let t = Instant::now();
        let r = fetch(&format!("{base}/api/v2/summary/dbStatus")).await;
        (r, t.elapsed())
    });
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(
        !slow.is_finished(),
        "잠금을 쥔 동안 조회가 끝나면 안 된다(대역이 성립하지 않음)"
    );

    let quick = Duration::from_secs(2);
    let t = Instant::now();
    let (status, _, body) = fetch(&format!("{}/_next/static/chunks/app.js", env.base)).await;
    assert_eq!((status, body.as_str()), (StatusCode::OK, "console.log(1)"));
    assert!(t.elapsed() < quick, "정적 {:?}", t.elapsed());

    let t = Instant::now();
    let (status, _, body) = fetch(&format!("{}/api/v2/health", env.base)).await;
    assert_eq!(status, StatusCode::OK);
    let v = json(&body);
    assert_eq!(
        (v["node"].clone(), v["db"].clone()),
        (Value::Bool(true), Value::Bool(true))
    );
    assert!(t.elapsed() < quick, "health {:?}", t.elapsed());

    let t = Instant::now();
    let (status, _, _) = fetch(&format!("{}/go", env.base)).await;
    assert_eq!(status, StatusCode::FOUND);
    assert!(t.elapsed() < quick, "proxy {:?}", t.elapsed());

    assert!(
        !slow.is_finished(),
        "느린 조회는 아직 잠금을 기다리고 있어야 한다"
    );
    w.execute_batch("COMMIT;").expect("unlock");
    let ((status, _, body), elapsed) = tokio::time::timeout(Duration::from_secs(10), slow)
        .await
        .expect("잠금 해제 뒤 끝나야 한다")
        .expect("join");
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(json(&body)["data"], serde_json::json!({ "n": 1 }));
    assert!(elapsed >= Duration::from_millis(400), "{elapsed:?}");
}

// ---------------------------------------------------------------- (h) 압축

fn gunzip(b: &[u8]) -> Vec<u8> {
    use std::io::Read;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(b)
        .read_to_end(&mut out)
        .expect("gunzip");
    out
}

#[tokio::test]
async fn h_gzip_for_rust_responses_only() {
    let env = setup(None, |_| {}).await;
    let req = |p: &str, gzip: bool| {
        let mut b = axum::http::Request::get(format!("{}{p}", env.base));
        if gzip {
            b = b.header(header::ACCEPT_ENCODING, "gzip, deflate, br");
        }
        b.body(Body::empty()).expect("req")
    };
    let big = BIG_JS.repeat(200);

    // 정적(압축 대상) — gzip, 풀면 원본과 같음
    let (status, headers, body) = send_raw(req("/_next/static/chunks/big.js", true)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(hdr(&headers, "content-encoding"), "gzip");
    assert_eq!(hdr(&headers, "vary"), "accept-encoding");
    assert_eq!(
        hdr(&headers, "cache-control"),
        "public, max-age=31536000, immutable"
    );
    assert!(body.len() < big.len() / 10, "압축 {}B", body.len());
    assert_eq!(gunzip(&body), big.as_bytes());
    let etag = hdr(&headers, "etag").to_string();

    // gzip 을 받지 않는 요청 — 원문, 같은 Vary·약한 ETag
    let (status, headers, body) = send_raw(req("/_next/static/chunks/big.js", false)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers.get("content-encoding").is_none());
    assert_eq!(hdr(&headers, "vary"), "accept-encoding");
    assert_eq!(hdr(&headers, "etag"), etag);
    assert_eq!(body, big.as_bytes());

    // 304 도 Vary 유지
    let mut r = req("/_next/static/chunks/big.js", true);
    r.headers_mut()
        .insert(header::IF_NONE_MATCH, etag.parse().expect("etag"));
    let (status, headers, body) = send_raw(r).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(hdr(&headers, "vary"), "accept-encoding");
    assert!(body.is_empty());

    // v2 JSON
    let (status, headers, body) = send_raw(req("/api/v2/health", true)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(hdr(&headers, "content-encoding"), "gzip");
    let v = json(&String::from_utf8(gunzip(&body)).expect("utf8"));
    assert_eq!(v["ok"], true);

    // 프록시 응답 — Next 가 준 그대로(압축·Vary 추가 없음)
    let (status, headers, body) = send_raw(req("/echo", true)).await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(headers.get("content-encoding").is_none());
    assert!(headers.get("vary").is_none());
    let text = String::from_utf8(body).expect("평문");
    assert!(text.starts_with("GET /echo host="), "{text}");
}

// ---------------------------------------------------------------- (w) Windows 경로 함정

/// canonicalize 결과가 요청 경로와 글자 그대로 같아야 서빙한다 — Windows 에서만 생기는 우회 경로를 확인한다.
#[cfg(windows)]
#[tokio::test]
async fn w_windows_trailing_dot_space_and_junction_are_not_served() {
    let env = setup(None, |_| {}).await;
    let root = env.dir.path().join("repo");
    let public = root.join(".next").join("standalone").join("public");
    let link = public.join("escape");
    let out = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&root)
        .output()
        .expect("mklink");
    assert!(out.status.success(), "junction 생성 실패: {out:?}");
    // 전제: 파일 시스템으로는 junction·끝 점·끝 공백 경로가 실제로 열린다
    assert_eq!(
        std::fs::read_to_string(link.join("secret.txt")).expect("junction read"),
        SECRET
    );
    assert_eq!(
        std::fs::read_to_string(public.join("logo.svg.")).expect("trailing dot read"),
        "<svg/>"
    );
    assert_eq!(
        std::fs::read_to_string(public.join("logo.svg ")).expect("trailing space read"),
        "<svg/>"
    );

    for p in ["/escape/secret.txt", "/logo.svg.", "/logo.svg%20"] {
        let (status, _, body) = fetch(&format!("{}{p}", env.base)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{p}");
        assert!(body.starts_with("from-next "), "{p}: {body}");
        assert!(!body.contains(SECRET), "{p}");
    }
    let (status, _, body) = fetch(&format!("{}/_next/static/chunks/app.js.", env.base)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body, "from-next /_next/static/chunks/app.js.");
}
