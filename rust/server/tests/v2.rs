//! `/api/v2` 네이티브 라우트와 `/v2` SPA — 실제 라우터를 임시 포트에 띄워 HTTP 로 검증한다.
//! (s) #1·#2·#3 이름 게이트 — 쿠키·access_log·거절 사유·기록 실패(logReason)
//! (p) /v2 SPA — 캐시 규칙·SPA 되돌림·_app 404·빌드 없음 503
//! (e) #5 SSE — 첫 값·바뀔 때만·asOf 무시·ping·Node 실패·마지막 연결이 끊기면 읽기 멈춤
//! (t) #9 트리 — 시장·기준 분류 칸·앵커 경로 아래만·수동 제외·passed·켜짐·모르는 라벨·채점 전·스냅샷 없음
//! (k) #10 키워드 표 — 다섯 범위(시장 범위 = 트리 수와 같은 행)·행 규칙·풀 판정·검색 합치기·필터·오류 코드·사유 카드(있음·빈 배열·옛 행·손상·열 없음)
//! (w) #13 ★/숨김 — 기존 줄·새 줄(수집분·조회분)·법무 거절·저장분 없음·기록

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::routing::get;
use ddolx_server::{Config, build_state, router};
use http_body_util::BodyExt;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use rusqlite::Connection;
use serde_json::{Value, json};

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn write(p: &Path, body: &[u8]) {
    std::fs::create_dir_all(p.parent().expect("parent")).expect("mkdir");
    std::fs::write(p, body).expect("write");
}

/// 가짜 Next — `/api/v2/status` 는 테스트가 바꾸는 값, 읽힌 횟수를 센다.
#[derive(Default)]
struct Node {
    status: Mutex<Option<Value>>,
    hits: AtomicUsize,
}

async fn status(State(n): State<Arc<Node>>) -> axum::response::Response {
    use axum::response::IntoResponse;
    n.hits.fetch_add(1, Ordering::SeqCst);
    let v = n.status.lock().expect("lock").clone();
    match v {
        Some(v) => axum::Json(v).into_response(),
        None => (StatusCode::NOT_FOUND, "<html>404</html>").into_response(),
    }
}

async fn serve(app: Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = l.local_addr().expect("addr");
    tokio::spawn(async move { axum::serve(l, app).await.expect("serve") });
    format!("http://{addr}")
}

struct Env {
    _dir: tempfile::TempDir,
    root: PathBuf,
    data: PathBuf,
    base: String,
    node: Arc<Node>,
}

impl Env {
    fn db(&self) -> PathBuf {
        self.data.join("sourcing.db")
    }
    fn conn(&self) -> Connection {
        Connection::open(self.db()).expect("open")
    }
}

/// `fixture` = 픽스처 DB 를 깔지. 시장 파일·규칙표는 standalone/defaults 로 복사한다(돌고 있는 Next 와 같은 자리).
async fn setup(fixture: bool) -> Env {
    let dir = tempfile::tempdir().expect("tmp");
    let root = dir.path().join("repo");
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).expect("data");
    let defaults = root.join(".next/standalone/defaults");
    for name in ["curated_markets.json", "legal_gates.json"] {
        let src = std::fs::read(manifest().join("../../defaults").join(name)).expect("defaults");
        write(&defaults.join(name), &src);
    }
    if fixture {
        let conn = Connection::open(data.join("sourcing.db")).expect("open");
        let _: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0)).expect("wal");
        let sql = std::fs::read_to_string(manifest().join("tests/fixtures/sourcing.sql")).expect("sql");
        conn.execute_batch(&sql).expect("fixture");
    }
    let node = Arc::new(Node::default());
    let node_url = serve(
        Router::new()
            .route("/api/v2/status", get(status))
            .with_state(Arc::clone(&node)),
    )
    .await;
    let mut cfg = Config::new(&node_url, root.clone(), data.clone()).expect("config");
    cfg.events_poll = Duration::from_millis(50);
    cfg.events_ping = Duration::from_millis(300);
    cfg.events_fetch_timeout = Duration::from_secs(2);
    let base = serve(router(build_state(cfg).expect("state"))).await;
    Env {
        _dir: dir,
        root,
        data,
        base,
        node,
    }
}

fn client() -> Client<HttpConnector, Body> {
    Client::builder(TokioExecutor::new()).build(HttpConnector::new())
}

async fn call(req: axum::http::Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
    let resp = client().request(req).await.expect("request");
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body().collect().await.expect("body").to_bytes().to_vec();
    (status, headers, body)
}

async fn get_json(url: &str, cookie: Option<&str>) -> (StatusCode, Value) {
    let mut req = axum::http::Request::get(url);
    if let Some(c) = cookie {
        req = req.header(header::COOKIE, c);
    }
    let (status, _, body) = call(req.body(Body::empty()).expect("req")).await;
    (status, serde_json::from_slice(&body).unwrap_or_else(|e| panic!("JSON 아님 {e}: {}", String::from_utf8_lossy(&body))))
}

async fn post_json(url: &str, body: &str, cookie: Option<&str>) -> (StatusCode, HeaderMap, Value) {
    let mut req = axum::http::Request::post(url).header(header::CONTENT_TYPE, "application/json");
    if let Some(c) = cookie {
        req = req.header(header::COOKIE, c);
    }
    let (status, headers, bytes) = call(req.body(Body::from(body.to_string())).expect("req")).await;
    (status, headers, serde_json::from_slice(&bytes).expect("json"))
}

fn enc(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

fn row<'a>(body: &'a Value, keyword: &str) -> &'a Value {
    body["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .find(|r| r["keyword"] == keyword)
        .unwrap_or_else(|| panic!("{keyword} 행 없음: {body}"))
}

fn keywords_of(body: &Value) -> Vec<String> {
    body["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .map(|r| r["keyword"].as_str().expect("kw").to_string())
        .collect()
}

// ---------------------------------------------------------------- (s) 이름 게이트

#[tokio::test]
async fn s_session_cookie_and_access_log() {
    let env = setup(true).await;
    let (st, me) = get_json(&format!("{}/api/v2/me", env.base), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(me["name"], Value::Null);
    assert!(me["asOf"].as_str().expect("asOf").ends_with('Z'));

    let url = format!("{}/api/v2/session", env.base);
    let (st, h, body) = post_json(&url, r#"{"name":"  김대표 "}"#, None).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_eq!(body["name"], "김대표");
    assert_eq!(body["logReason"], Value::Null);
    let cookie = h.get(header::SET_COOKIE).expect("cookie").to_str().expect("ascii");
    assert!(cookie.starts_with("kaibra_worker=%EA%B9%80%EB%8C%80%ED%91%9C; Path=/; Expires="), "{cookie}");
    assert!(cookie.ends_with("; Max-Age=157680000; HttpOnly; SameSite=lax"), "{cookie}");

    let jar = "kaibra_worker=%EA%B9%80%EB%8C%80%ED%91%9C";
    let (_, _, body) = post_json(&url, r#"{"name":"박알바"}"#, Some(jar)).await;
    assert_eq!(body["logReason"], Value::Null);
    let (st, me) = get_json(&format!("{}/api/v2/me", env.base), Some(jar)).await;
    assert_eq!((st, me["name"].clone()), (StatusCode::OK, json!("김대표")));

    let logs: Vec<(String, String, Option<String>)> = env
        .conn()
        .prepare("SELECT name, action, detail FROM access_log ORDER BY id DESC LIMIT 2")
        .expect("stmt")
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .expect("q")
        .collect::<Result<_, _>>()
        .expect("rows");
    assert_eq!(
        logs,
        [
            ("박알바".to_string(), "name-change".to_string(), Some("김대표 → 박알바".to_string())),
            ("김대표".to_string(), "name-set".to_string(), Some("첫 접속".to_string())),
        ]
    );

    let (st, recent) = get_json(&format!("{}/api/v2/session/recent", env.base), None).await;
    assert_eq!(st, StatusCode::OK);
    let names: Vec<&str> = recent["rows"].as_array().expect("rows").iter().map(|r| r["name"].as_str().expect("n")).collect();
    assert_eq!(&names[..2], ["박알바", "김대표"]);
    assert!(recent["rows"][0]["lastSeenAt"].as_str().expect("at").ends_with('Z'));

    for (body, reason) in [
        ("not json", "JSON 본문이 필요합니다"),
        (r#"{"name":3}"#, "이름은 글자로 보내야 합니다"),
        (r#"{"name":"  "}"#, "이름을 입력하십시오 — 빈 값은 저장하지 않습니다"),
        (r#"{"name":"a\nb"}"#, "이름에 제어문자가 들어 있습니다 — 눈에 보이는 글자만 씁니다"),
    ] {
        let (st, h, v) = post_json(&url, body, None).await;
        assert_eq!((st, v["reason"].clone()), (StatusCode::BAD_REQUEST, json!(reason)));
        assert!(h.get(header::SET_COOKIE).is_none());
    }
}

#[tokio::test]
async fn s_session_log_failure_keeps_name() {
    // DB 파일 없음 → 이름은 저장(쿠키), 기록만 실패
    let env = setup(false).await;
    let url = format!("{}/api/v2/session", env.base);
    let (st, h, body) = post_json(&url, r#"{"name":"정"}"#, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(h.get(header::SET_COOKIE).is_some());
    let reason = body["logReason"].as_str().expect("logReason");
    assert!(reason.starts_with("접속 기록 실패 — 저장소 파일이 없습니다"), "{reason}");
    assert!(!env.db().exists(), "Rust 가 DB 를 만들면 안 된다");
    let (st, recent) = get_json(&format!("{}/api/v2/session/recent", env.base), None).await;
    assert_eq!((st, recent["rows"].clone()), (StatusCode::OK, json!([])));

    // 표 없음 → 만들지 않고 사유
    let conn = Connection::open(env.db()).expect("create");
    let _: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0)).expect("wal");
    conn.execute_batch("CREATE TABLE other(x)").expect("ddl");
    let (_, _, body) = post_json(&url, r#"{"name":"정"}"#, None).await;
    assert!(body["logReason"].as_str().expect("r").contains("access_log 표가 없습니다"));
    let exists: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='access_log')", [], |r| r.get(0))
        .expect("q");
    assert!(!exists);
}

// ---------------------------------------------------------------- (p) SPA

#[tokio::test]
async fn p_spa_serving() {
    let env = setup(false).await;
    let (st, _, body) = call(axum::http::Request::get(format!("{}/v2/sourcing", env.base)).body(Body::empty()).expect("req")).await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
    assert!(String::from_utf8_lossy(&body).contains("새 화면(Svelte) 빌드가 없습니다"));

    let build = env.root.join("ui/build");
    write(&build.join("index.html"), b"<!doctype html><title>v2</title>");
    write(&build.join("_app/immutable/entry/app.abc.js"), "export const 한 = 1;\n".repeat(200).as_bytes());
    write(&build.join("favicon.svg"), b"<svg/>");

    let get = |path: &str, gzip: bool| {
        let mut req = axum::http::Request::get(format!("{}{path}", env.base));
        if gzip {
            req = req.header(header::ACCEPT_ENCODING, "gzip");
        }
        call(req.body(Body::empty()).expect("req"))
    };
    for path in ["/v2", "/v2/", "/v2/index.html", "/v2/sourcing/k/%EB%83%84%EB%B9%84", "/v2/sourcing/k/a%2Fb"] {
        let (st, h, body) = get(path, false).await;
        assert_eq!(st, StatusCode::OK, "{path}");
        assert_eq!(h[header::CACHE_CONTROL], "no-cache", "{path}");
        assert_eq!(body, b"<!doctype html><title>v2</title>", "{path}");
    }
    let (st, h, body) = get("/v2/_app/immutable/entry/app.abc.js", true).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(h[header::CACHE_CONTROL], "public, max-age=31536000, immutable");
    assert_eq!(h[header::CONTENT_ENCODING], "gzip");
    assert!(body.len() < 1000);
    let etag = h[header::ETAG].to_str().expect("etag").to_string();
    let (st, _, _) = call(
        axum::http::Request::get(format!("{}/v2/_app/immutable/entry/app.abc.js", env.base))
            .header(header::IF_NONE_MATCH, etag)
            .body(Body::empty())
            .expect("req"),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_MODIFIED);
    let (st, h, _) = get("/v2/favicon.svg", false).await;
    assert_eq!((st, h[header::CACHE_CONTROL].to_str().expect("cc")), (StatusCode::OK, "public, max-age=0"));
    let (st, _, _) = get("/v2/_app/immutable/missing.js", false).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------- (e) SSE

async fn next_event(body: &mut Body, buf: &mut String) -> (String, String) {
    loop {
        if let Some(end) = buf.find("\n\n") {
            let frame = buf[..end].to_string();
            buf.drain(..end + 2);
            let mut event = String::new();
            let mut data = String::new();
            for line in frame.lines() {
                if let Some(v) = line.strip_prefix("event: ") {
                    event = v.to_string();
                } else if let Some(v) = line.strip_prefix("data: ") {
                    data = v.to_string();
                }
            }
            return (event, data);
        }
        let frame = tokio::time::timeout(Duration::from_secs(5), body.frame())
            .await
            .expect("이벤트 대기 시간 초과")
            .expect("스트림 끝")
            .expect("frame");
        if let Ok(bytes) = frame.into_data() {
            buf.push_str(&String::from_utf8_lossy(&bytes));
        }
    }
}

async fn next_status(body: &mut Body, buf: &mut String) -> Value {
    loop {
        let (event, data) = next_event(body, buf).await;
        if event == "status" {
            return serde_json::from_str(&data).expect("status json");
        }
    }
}

#[tokio::test]
async fn e_events_relay_changes_only() {
    let env = setup(false).await;
    // Node 에 #4 가 없으면 사유를 싣는다
    let resp = client()
        .request(axum::http::Request::get(format!("{}/api/v2/events", env.base)).body(Body::empty()).expect("req"))
        .await
        .expect("sse");
    assert_eq!(resp.headers()[header::CONTENT_TYPE], "text/event-stream; charset=utf-8");
    assert!(resp.headers().get(header::CONTENT_ENCODING).is_none());
    let mut body = Body::new(resp.into_body());
    let mut buf = String::new();
    let first = next_status(&mut body, &mut buf).await;
    assert_eq!(first["ok"], false);
    assert!(first["reason"].as_str().expect("r").contains("HTTP 404"), "{first}");

    let jobs = |running: bool| json!([{ "kind": "collect", "running": running }]);
    *env.node.status.lock().expect("lock") = Some(json!({ "ok": true, "asOf": "t1", "jobs": jobs(false) }));
    let v = next_status(&mut body, &mut buf).await;
    assert_eq!((v["ok"].clone(), v["asOf"].clone()), (json!(true), json!("t1")));
    // asOf 만 바뀌면 보내지 않는다 — ping 이 먼저 온다
    *env.node.status.lock().expect("lock") = Some(json!({ "ok": true, "asOf": "t2", "jobs": jobs(false) }));
    let (event, data) = next_event(&mut body, &mut buf).await;
    assert_eq!((event.as_str(), data.as_str()), ("ping", "{}"));
    *env.node.status.lock().expect("lock") = Some(json!({ "ok": true, "asOf": "t3", "jobs": jobs(true) }));
    let v = next_status(&mut body, &mut buf).await;
    assert_eq!(v["jobs"][0]["running"], true);

    // 두 번째 연결은 지금 값을 바로 받는다
    let resp2 = client()
        .request(axum::http::Request::get(format!("{}/api/v2/events", env.base)).body(Body::empty()).expect("req"))
        .await
        .expect("sse2");
    let mut body2 = Body::new(resp2.into_body());
    let mut buf2 = String::new();
    assert_eq!(next_status(&mut body2, &mut buf2).await["asOf"], "t3");

    // 모두 끊기면 읽기를 멈춘다
    drop(body);
    drop(body2);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let before = env.node.hits.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(env.node.hits.load(Ordering::SeqCst), before, "연결이 없는데 Node 를 계속 읽는다");
}

// ---------------------------------------------------------------- (t) 트리

#[tokio::test]
async fn t_tree_markets_and_counts() {
    let env = setup(true).await;
    write(
        &env.data.join("settings.json"),
        r#"{"sourcingFocus":["주방용품","인테리어소품","문구/오피스","없는시장"]}"#.as_bytes(),
    );
    let (st, t) = get_json(&format!("{}/api/v2/sourcing/tree", env.base), None).await;
    assert_eq!(st, StatusCode::OK, "{t}");
    assert_eq!(t["countsReason"], Value::Null);
    assert_eq!(t["snapshotDate"], "2026-09-23");
    assert_eq!(t["scoredSnapshotDate"], "2026-09-23");
    assert_eq!(t["unknownFocus"], json!(["없는시장"]));
    assert_eq!(t["settingsReason"], Value::Null);
    assert_eq!(t["scopeLabel"], "월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드");
    let markets = t["markets"].as_array().expect("markets");
    assert_eq!(markets.len(), 16);
    let market = |label: &str| markets.iter().find(|m| m["label"] == label).expect("market");
    let nodes = |m: &Value| -> Vec<(String, String, i64, Option<i64>)> {
        m["nodes"]
            .as_array()
            .expect("nodes")
            .iter()
            .map(|n| (n["label"].as_str().expect("l").into(), n["path"].as_str().expect("p").into(), n["keywords"].as_i64().expect("k"), n["passed"].as_i64()))
            .collect()
    };

    // 기대값은 픽스처 행에서 손으로 센 상수다(제품 식을 테스트에 다시 쓰지 않는다 — 독립 오라클).
    // 모집단 = 스냅샷 2026-09-23 · 월 1,000회 이상 · 광고 클릭 있음 · 비상품(is_product=0·sourcing_fit=0) 아님 · 소속 경로가 앵커 아래.
    //   취사도구 7 = 냄비1(자기 시드 계보 '주방용품 > 취사도구 > 냄비1') · 냄비3·4·5·6·8 · 옛시드1. 냄비2(판정 실패 → 경로 없음)·냄비7(월 800회) 제외.
    //     통과 3 = 냄비1 · 냄비3 · 냄비8(채점 통과·법무/범위 제외 아님). 냄비4(확인 대기)·냄비5(법무)·냄비6(채점 없음) 아님.
    //   보관/밀폐용기 4 = 밀폐용기1·2·3·5(밀폐용기4 비상품). 통과 2 = 밀폐용기1 · 밀폐용기5.
    let kitchen = market("주방용품");
    assert_eq!(kitchen["enabled"], true);
    assert_eq!(kitchen["anchors"], json!(["주방용품"]));
    assert_eq!((kitchen["keywords"].clone(), kitchen["passed"].clone()), (json!(11), json!(5)));
    // 앵커가 하나면 그 바로 아래 분류가 칸(키워드 많은 순)
    assert_eq!(
        nodes(kitchen),
        vec![
            ("취사도구".to_string(), "주방용품 > 취사도구".to_string(), 7, Some(3)),
            ("보관/밀폐용기".to_string(), "주방용품 > 보관/밀폐용기".to_string(), 4, Some(2)),
        ]
    );
    // 앵커가 중위보다 깊다 — 그 경로 아래만 센다(예전엔 중위 '인테리어용품' 전체 5개 = 수납함1 까지 셌다)
    let deco = market("인테리어소품");
    assert_eq!((deco["keywords"].clone(), deco["passed"].clone()), (json!(4), json!(2)));
    assert_eq!(nodes(deco), vec![], "앵커 자리에 바로 붙은 키워드뿐 — 더 깊은 칸 없음");
    assert_eq!(market("문구/오피스")["keywords"], 0);
    assert_eq!(market("캠핑")["enabled"], false);
    // 캠핑의자1·2·4·5·6(캠핑의자3 은 생활용품 경로) · 통과 = 캠핑의자1
    assert_eq!(
        nodes(market("캠핑")),
        vec![("캠핑의자".to_string(), "스포츠/레져 > 캠핑 > 캠핑의자".to_string(), 5, Some(1))]
    );
    let conn = env.conn();

    // 채점 전 — 키워드 수는 그대로, 통과는 null(0 이 아니라 모름)
    conn.execute("DELETE FROM keyword_score", []).expect("del");
    let (_, t) = get_json(&format!("{}/api/v2/sourcing/tree", env.base), None).await;
    assert!(t["countsReason"].as_str().expect("r").starts_with("채점 전입니다"));
    let kitchen = t["markets"].as_array().expect("m").iter().find(|m| m["label"] == "주방용품").expect("k").clone();
    assert_eq!((kitchen["keywords"].clone(), kitchen["passed"].clone()), (json!(11), Value::Null));
    assert_eq!(kitchen["nodes"][0]["passed"], Value::Null);

    // 스냅샷 없음 — 수는 null, 시장은 그대로(켜기/끄기 화면이 쓴다)
    conn.execute("DELETE FROM keyword_daily", []).expect("del");
    let (_, t) = get_json(&format!("{}/api/v2/sourcing/tree", env.base), None).await;
    assert_eq!(t["countsReason"], "아직 수집된 스냅샷이 없습니다 — 수집이 끝나면 셉니다");
    assert_eq!(t["markets"][0]["keywords"], Value::Null);
    assert_eq!(t["markets"][0]["nodes"], json!([]));

    // 시장 파일이 없으면 사유(빈 트리로 숨기지 않는다)
    std::fs::remove_file(env.root.join(".next/standalone/defaults/curated_markets.json")).expect("rm");
    let (st, t) = get_json(&format!("{}/api/v2/sourcing/tree", env.base), None).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(t["reason"].as_str().expect("r").starts_with("큐레이션 시장 파일이 없습니다"));
}

// ---------------------------------------------------------------- (k) 키워드 표

#[tokio::test]
async fn k_recommend_and_category_rows() {
    let env = setup(true).await;
    let url = |q: &str| format!("{}/api/v2/sourcing/keywords?{q}", env.base);
    let expected: Value = serde_json::from_str(
        &std::fs::read_to_string(manifest().join("tests/fixtures/expected.json")).expect("exp"),
    )
    .expect("json");

    // recommend — recommendKeywords 와 같은 순서, 행 규칙
    let (st, r) = get_json(&url(""), None).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["scope"], "recommend");
    let want: Vec<&str> = expected["recommend"][0]["result"]["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .map(|x| x["keyword"].as_str().expect("k"))
        .collect();
    assert_eq!(keywords_of(&r), want);
    assert_eq!(r["gradeBasis"], "percentile");
    assert_eq!(r["recommend"]["totals"]["legalExcluded"], 1);
    assert_eq!(r["excluded"]["hardGate"], Value::Null);
    assert_eq!(r["excluded"]["unclassified"], 2);
    let pot = row(&r, "냄비1");
    assert_eq!(pot["supplyCount"], 42, "공급은 supply_daily 최신");
    assert_eq!(pot["categorySource"], "수집 계보");
    assert_eq!(pot["watch"], "starred");
    assert_eq!(pot["lane"], "통과");
    assert!(pot["grade"].is_string());
    assert_eq!(row(&r, "수납함1")["categorySource"], "쿠팡 판정");
    // 🔴 분류 대기(쿠팡 판정·자기 시드 계보 없음)도 추천에 소속 없이 나온다 — 발굴 시드 '수납함'의 생활용품으로 묶지 않는다
    let waiting = row(&r, "수납함7");
    assert_eq!((waiting["top"].clone(), waiting["mid"].clone(), waiting["categorySource"].clone()), (Value::Null, Value::Null, Value::Null));

    // cat — 행 규칙
    let (st, c) = get_json(&url(&format!("scope=cat&top={}", enc("주방용품"))), None).await;
    assert_eq!(st, StatusCode::OK, "{c}");
    // 🔴 발굴 시드 계보는 물려주지 않는다 — 냄비2(쿠팡 판정 실패)는 시드 '냄비'의 주방용품에 들어가지 않는다(분류 대기)
    assert!(!keywords_of(&c).contains(&"냄비2".to_string()));
    assert_eq!(row(&c, "냄비1")["categorySource"], "수집 계보", "키워드 자신이 큐레이션 시드");
    assert_eq!(row(&c, "냄비3")["categorySource"], "쿠팡 판정");
    let (_, living) = get_json(&url(&format!("scope=cat&top={}", enc("생활용품"))), None).await;
    assert!(!keywords_of(&living).contains(&"수납함2".to_string()), "판정 없는 연관어는 시드 '수납함'의 생활용품에 들어가지 않는다");
    let legal = row(&c, "냄비5");
    assert_eq!((legal["lane"].clone(), legal["excludedKind"].clone(), legal["score"].clone()), (json!("제외"), json!("legal"), Value::Null));
    let gate = row(&c, "냄비6");
    assert_eq!((gate["lane"].clone(), gate["excludedKind"].clone()), (json!("제외"), json!("rejected")));
    assert_eq!(gate["reason"], "공급 0건 < 200 — 소싱 가능한 매물 부족");
    let confirmed = row(&c, "밀폐용기3");
    assert_eq!(confirmed["lane"], "통과");
    assert_eq!(confirmed["score"], Value::Null);
    assert!(confirmed["reason"].as_str().expect("r").starts_with("키워드 통과"));
    assert_eq!(row(&c, "냄비4")["lane"], "확인 대기");
    // 발굴 시드가 꺼진 키워드는 풀 판정 첫 조건(scope)
    let off = row(&c, "옛시드1");
    assert_eq!((off["lane"].clone(), off["excludedKind"].clone()), (json!("제외"), json!("scope")));
    assert_eq!(c["excluded"]["nonProduct"], 1, "밀폐용기4 — 비상품 제외로 목록에서 빠진 수");
    assert_eq!(c["excluded"]["legal"], 1);
    assert!(!keywords_of(&c).contains(&"밀폐용기4".to_string()));
    // 정렬 = 월 검색↓
    let qcs: Vec<i64> = c["rows"].as_array().expect("rows").iter().map(|x| x["monthlyQc"].as_i64().expect("qc")).collect();
    assert!(qcs.windows(2).all(|w| w[0] >= w[1]));

    // 스포츠/레져 — 풀 판정: 검색량 창 밖 · 분류 대기
    let (_, c) = get_json(&url(&format!("scope=cat&top={}", enc("스포츠/레져"))), None).await;
    let big = row(&c, "캠핑의자5");
    assert_eq!(big["excludedKind"], "outOfRange");
    assert_eq!(big["reason"], "월 검색 70,000회 — 추천 풀 창(1,000~60,000회) 밖");
    let wait = row(&c, "캠핑의자4");
    assert_eq!(wait["lane"], Value::Null);
    assert!(wait["reason"].as_str().expect("r").starts_with("분류 대기 — "));
    assert_eq!(c["excluded"]["unclassified"], 2);

    // 필터 — verdict·minQc
    let (_, c) = get_json(&url(&format!("scope=cat&top={}&verdict={}", enc("주방용품"), enc("제외"))), None).await;
    assert!(c["rows"].as_array().expect("rows").iter().all(|x| x["lane"] == "제외"));
    assert_eq!(c["filters"]["verdict"], "제외");
    let (_, c) = get_json(&url(&format!("scope=cat&top={}&minQc=50000", enc("주방용품"))), None).await;
    assert!(c["rows"].as_array().expect("rows").iter().all(|x| x["monthlyQc"].as_i64().expect("qc") >= 50000));
}

#[tokio::test]
async fn k_pool_exclusion_on_stored_rows() {
    let env = setup(true).await;
    let conn = env.conn();
    // 채점 행이 없는 캠핑 키워드들 — 형태·법무·매물 0·성인
    for (kw, adult) in [("캠핑의자수리", 0), ("캠핑전자담배", 0), ("캠핑매물없음", 0), ("캠핑성인", 1)] {
        conn.execute(
            "INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, mobile_clk, pc_clk, seed) VALUES('2026-09-23', ?1, 5000, 3, 1, '캠핑의자')",
            [kw],
        )
        .expect("kd");
        conn.execute(
            "INSERT INTO keyword_category(keyword, is_product, sourcing_fit, adult) VALUES(?1, 1, 1, ?2)",
            rusqlite::params![kw, adult],
        )
        .expect("cat");
        // 소속은 쿠팡 판정이 정한다(발굴 시드 계보는 물려주지 않는다)
        conn.execute(
            "INSERT INTO keyword_category_predict(keyword, category_id, category_path, top_category, mid_category, predicted_at, status)
             VALUES(?1, '304', '스포츠/레져 > 캠핑 > 캠핑의자', '스포츠/레져', '캠핑', '2026-09-23', 'ok')",
            [kw],
        )
        .expect("predict");
    }
    conn.execute("INSERT INTO supply_daily(snapshot_date, keyword, market, supply_count) VALUES('2026-09-23','캠핑매물없음','supply',0)", [])
        .expect("supply");
    let (st, c) = get_json(
        &format!("{}/api/v2/sourcing/keywords?scope=cat&top={}", env.base, enc("스포츠/레져")),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{c}");
    let kind = |kw: &str| (row(&c, kw)["excludedKind"].clone(), row(&c, kw)["reason"].clone());
    assert_eq!(kind("캠핑의자수리"), (json!("nonProduct"), json!("서비스·용역 검색어 — 상품을 등록할 말이 아닙니다")));
    assert_eq!(kind("캠핑전자담배").0, json!("legal"));
    assert_eq!(kind("캠핑매물없음"), (json!("noSupply"), json!("도매 매물 0건 — 팔 물건이 없습니다")));
    assert_eq!(kind("캠핑성인"), (json!("hardGate"), json!("성인 검색어 — 취급 대상이 아닙니다")));
    assert_eq!(c["excluded"]["hardGate"], 1);
    assert_eq!(c["excluded"]["noSupply"], 1);

    // 규칙표를 못 읽으면 법무를 건너뛰지 않고 실패
    std::fs::remove_file(env.root.join(".next/standalone/defaults/legal_gates.json")).expect("rm");
    let (st, c) = get_json(
        &format!("{}/api/v2/sourcing/keywords?scope=cat&top={}", env.base, enc("스포츠/레져")),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(c["reason"].as_str().expect("r").contains("합법성 규칙표를 읽지 못해"), "{c}");
}

#[tokio::test]
async fn k_search_starred_and_errors() {
    let env = setup(true).await;
    let url = |q: &str| format!("{}/api/v2/sourcing/keywords?{q}", env.base);

    // search — 채점 저장분 ∪ 직접 조회(keyword_lookup), 같은 키워드는 늦은 쪽
    let (st, s) = get_json(&url(&format!("scope=search&q={}", enc("냄비"))), None).await;
    assert_eq!(st, StatusCode::OK, "{s}");
    let kws = keywords_of(&s);
    for kw in ["냄비1", "냄비2", "냄비3", "냄비신상", "냄비위험"] {
        assert!(kws.contains(&kw.to_string()), "{kw} 없음 {kws:?}");
    }
    assert!(!kws.contains(&"냄비6".to_string()), "채점 행 없는 키워드는 search 저장분이 아니다");
    assert_eq!(row(&s, "냄비2")["score"], 91, "조회가 채점보다 늦다 → 조회 행");
    assert_eq!(row(&s, "냄비3")["score"], 77, "조회가 채점보다 이르다 → 채점 행");
    assert_eq!(row(&s, "냄비위험")["excludedKind"], "legal");
    assert_eq!(s["excluded"]["legal"], 2);
    let (st, e) = get_json(&url(&format!("scope=search&q={}", enc("냄비1"))), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(keywords_of(&e)[0], "냄비1", "q 와 같은 키워드가 먼저");

    // starred — 스냅샷에 없는 ★ 도 행으로
    let (st, s) = get_json(&url("scope=starred"), None).await;
    assert_eq!(st, StatusCode::OK, "{s}");
    let mut kws = keywords_of(&s);
    kws.sort();
    assert_eq!(kws, ["냄비1", "냄비3", "수납함2", "옛키워드"]);
    let old = row(&s, "옛키워드");
    assert_eq!((old["monthlyQc"].clone(), old["supplyCount"].clone(), old["watch"].clone()), (Value::Null, json!(8), json!("starred")));
    assert_eq!(s["portfolio"]["total"], 4);
    assert_eq!(keywords_of(&s).last().map(String::as_str), Some("옛키워드"), "월 검색 null 은 뒤");

    // 오류 — 조용히 무시하지 않는다
    for q in ["scope=bad", "minCoverage=60", "minQc=abc", "verdict=%EC%88%A8%EA%B9%80", "scope=cat", "scope=market", "scope=search", "limit=0"] {
        let (st, v) = get_json(&url(q), None).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{q}: {v}");
        assert!(v["reason"].is_string());
    }
    // 스냅샷 없음 → 409
    let empty = setup(false).await;
    let (st, _) = get_json(&format!("{}/api/v2/sourcing/keywords", empty.base), None).await;
    assert_eq!(st, StatusCode::CONFLICT);
}

#[tokio::test]
async fn k_market_scope_rows_match_tree() {
    let env = setup(true).await;
    let conn = env.conn();
    // 시장 경계를 시험할 행 — 소속은 쿠팡 판정 경로
    for (kw, path) in [
        ("젖병1", "주방용품 > 이유/유아식기 > 젖병"),                                 // 주방용품 수동 제외 아래
        ("주방용품세트1", "주방용품세트 > 기타"),                                       // 이름만 앞이 같다 — " > " 경계가 아니다
        ("파티픽1", "문구/오피스 > 문구/학용품 > 포장/파티용품 > 파티용품 > 파티픽"), // 파티/이벤트 앵커 아래
        ("파티픽2", "문구/오피스 > 문구/학용품 > 포장/파티용품 > 파티용품 > 파티픽"),
        ("연필1", "문구/오피스 > 문구/학용품 > 필기구/필통 > 연필"),                  // 문구/오피스 이지만 파티/이벤트 아님
        ("코팅기1", "문구/오피스 > 사무기기 > 코팅기"),                               // 문구/오피스 수동 제외 아래
    ] {
        conn.execute(
            "INSERT INTO keyword_daily(snapshot_date, keyword, total_qc, mobile_clk, pc_clk, seed) VALUES('2026-09-23', ?1, 5000, 3, 1, '냄비')",
            [kw],
        )
        .expect("kd");
        conn.execute("INSERT INTO keyword_category(keyword, is_product, sourcing_fit) VALUES(?1, 1, 1)", [kw])
            .expect("cat");
        let segs: Vec<&str> = path.split(" > ").collect();
        conn.execute(
            "INSERT INTO keyword_category_predict(keyword, category_id, category_path, top_category, mid_category, predicted_at, status)
             VALUES(?1, '900', ?2, ?3, ?4, '2026-09-23', 'ok')",
            rusqlite::params![kw, path, segs[0], segs.get(1)],
        )
        .expect("predict");
    }
    let url = |q: &str| format!("{}/api/v2/sourcing/keywords?{q}", env.base);
    let market_url = |m: &str, sub: Option<&str>| {
        url(&format!(
            "scope=market&m={}{}",
            enc(m),
            sub.map(|s| format!("&sub={}", enc(s))).unwrap_or_default()
        ))
    };

    // 주방용품 — 앵커(상위 전체) 아래 · 수동 제외 아래는 뺀다 · 이름 접두만 같은 경로는 아니다
    let (st, k) = get_json(&market_url("주방용품", None), None).await;
    assert_eq!(st, StatusCode::OK, "{k}");
    assert_eq!(k["scope"], "market");
    assert_eq!(k["filters"]["market"], "주방용품");
    assert_eq!(k["total"], 11, "트리 손셈과 같다(젖병1·주방용품세트1 빠짐)");
    let kws = keywords_of(&k);
    assert!(!kws.contains(&"젖병1".to_string()));
    assert!(!kws.contains(&"주방용품세트1".to_string()));
    assert_eq!(k["excluded"]["nonProduct"], 1, "밀폐용기4 — 비상품 제외로 목록에서 빠진 수(cat 과 같은 규칙)");
    assert_eq!(k["populationLabel"], "주방용품 · 월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드");
    // cat 과 같은 행 규칙(같은 함수)
    assert_eq!(row(&k, "냄비5")["excludedKind"], "legal");
    assert_eq!(row(&k, "밀폐용기3")["lane"], "통과", "채점 행 없는 확정(confirmed)도 cat 처럼 통과");

    // 칸(sub) — 한 칸만
    let (_, k) = get_json(&market_url("주방용품", Some("주방용품 > 보관/밀폐용기")), None).await;
    let mut kws = keywords_of(&k);
    kws.sort();
    assert_eq!(kws, ["밀폐용기1", "밀폐용기2", "밀폐용기3", "밀폐용기5"]);
    assert_eq!(k["populationLabel"], "주방용품 › 보관/밀폐용기 · 월 1,000회 이상 · 광고 클릭이 있는 탐색 키워드");

    // 파티/이벤트 — 앵커 두 곳(문구/학용품 전체가 아니라 포장/파티용품 아래만)
    let (_, k) = get_json(&market_url("파티/이벤트", None), None).await;
    let mut kws = keywords_of(&k);
    kws.sort();
    assert_eq!(kws, ["파티픽1", "파티픽2"]);
    // 문구/오피스 — 사무기기(수동 제외) 아래는 없다
    let (_, k) = get_json(&market_url("문구/오피스", None), None).await;
    let mut kws = keywords_of(&k);
    kws.sort();
    assert_eq!(kws, ["연필1", "파티픽1", "파티픽2"]);

    // 공통 필터는 cat 과 같다
    let (_, k) = get_json(&format!("{}&verdict={}", market_url("주방용품", None), enc("제외")), None).await;
    assert!(k["rows"].as_array().expect("rows").iter().all(|x| x["lane"] == "제외"));

    // 🔴 트리 수 = 목록 행 수 — 모든 시장 · 모든 칸
    let (_, t) = get_json(&format!("{}/api/v2/sourcing/tree", env.base), None).await;
    let party = t["markets"].as_array().expect("m").iter().find(|m| m["label"] == "파티/이벤트").expect("party");
    assert_eq!(
        party["nodes"],
        json!([
            { "label": "포장/파티용품", "path": "문구/오피스 > 문구/학용품 > 포장/파티용품", "keywords": 2, "passed": 0 },
            { "label": "이벤트꽃", "path": "가구/홈데코 > 원예/가드닝 > 이벤트꽃", "keywords": 0, "passed": 0 },
        ])
    );
    for m in t["markets"].as_array().expect("markets") {
        let label = m["label"].as_str().expect("label");
        let (st, k) = get_json(&market_url(label, None), None).await;
        assert_eq!(st, StatusCode::OK, "{label}: {k}");
        assert_eq!(k["total"], m["keywords"], "{label} 트리 수 ≠ 목록 행 수");
        // 통과 = 채점 행이 있는 '통과' 행 수(채점 없는 확정 ★ 통과는 표에만 — 계약 머리말)
        let scored_pass = k["rows"]
            .as_array()
            .expect("rows")
            .iter()
            .filter(|r| r["lane"] == "통과" && !r["score"].is_null())
            .count();
        assert_eq!(json!(scored_pass), m["passed"], "{label} 통과 수");
        for n in m["nodes"].as_array().expect("nodes") {
            let (_, k) = get_json(&market_url(label, n["path"].as_str()), None).await;
            assert_eq!(k["total"], n["keywords"], "{label} › {} 칸 수 ≠ 목록 행 수", n["path"]);
        }
    }

    // 오류 — 조용히 넘기지 않는다
    let (st, v) = get_json(&url("scope=market"), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert_eq!(v["reason"], "scope=market 에는 m(시장 이름)이 필요합니다");
    let (st, v) = get_json(&market_url("없는시장", None), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(v["reason"].as_str().expect("r").starts_with("모르는 시장 '없는시장'"), "{v}");
    let (st, v) = get_json(&market_url("주방용품", Some("생활용품 > 수납/정리")), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(v["reason"].as_str().expect("r").contains("기준 분류 안이 아닙니다"), "{v}");
    let (st, _) = get_json(&market_url("주방용품", Some("주방용품세트")), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "이름 접두만 같은 경로는 시장 안이 아니다");
}

#[tokio::test]
async fn k_reason_cards() {
    let env = setup(true).await;
    let url = |q: &str| format!("{}/api/v2/sourcing/keywords?{q}", env.base);

    // 사유 있는 행 · 빈 배열 행 · 옛 행(NULL) — 채점 행의 reasons 를 그대로 싣는다(순서·asOf 포함)
    let (st, r) = get_json(&url(""), None).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let pot = &row(&r, "냄비1")["reasons"];
    let tones: Vec<&str> = pot.as_array().expect("reasons").iter().map(|x| x["tone"].as_str().expect("tone")).collect();
    // 폐기한 신호(가격 여유 priceRoom — 키워드 시장 중앙값 비교, 2026-10-11)는 옛 행에 있어도 읽을 때 뺀다
    assert_eq!(tones, ["good", "good", "caution", "unknown"]);
    assert!(pot.as_array().expect("reasons").iter().all(|x| x["signal"] != "priceRoom"), "{pot}");
    assert_eq!(pot[0]["signal"], "salesVelocity");
    assert_eq!(pot[0]["asOf"], "2026-09-23");
    assert_eq!(pot[3]["asOf"], Value::Null, "재료가 없으면 asOf null");
    assert_eq!(row(&r, "냄비3")["reasons"], json!([]), "빈 배열로 저장된 행");
    assert_eq!(row(&r, "수납함1")["reasons"], json!([]), "reasons NULL = 옛 행");

    // 검색 — 조회 저장분(row_json)의 reasons, 필드가 없는 옛 row_json 은 빈 배열
    let (st, s) = get_json(&url(&format!("scope=search&q={}", enc("냄비"))), None).await;
    assert_eq!(st, StatusCode::OK, "{s}");
    assert_eq!(row(&s, "냄비신상")["reasons"].as_array().expect("r").len(), 2);
    assert_eq!(row(&s, "냄비2")["reasons"], json!([]), "조회 행이 이겼고 그 row_json 은 옛 행");
    assert_eq!(row(&s, "냄비1")["reasons"].as_array().expect("r").len(), 4, "채점 행(폐기 신호 1줄 뺌)");

    // 채점 행이 없는 행(카테고리 풀 판정 행)은 빈 배열
    let (_, c) = get_json(&url(&format!("scope=cat&top={}", enc("스포츠/레져"))), None).await;
    assert_eq!(row(&c, "캠핑의자5")["reasons"], json!([]));

    // 손상된 기록은 빈 카드로 숨기지 않는다 — 응답 오류(500)에 키워드와 사유
    let conn = env.conn();
    conn.execute("UPDATE keyword_score SET reasons = '{깨짐' WHERE keyword = '냄비1'", []).expect("upd");
    let (st, v) = get_json(&url(""), None).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR, "{v}");
    assert!(v["reason"].as_str().expect("r").contains("냄비1 사유 카드(keyword_score.reasons) JSON 해석 실패"), "{v}");
    // 계약 밖 신호 이름도 거절
    conn.execute(
        "UPDATE keyword_score SET reasons = '[{\"signal\":\"luck\",\"tone\":\"good\",\"text\":\"운\",\"asOf\":null}]' WHERE keyword = '냄비1'",
        [],
    )
    .expect("upd");
    let (st, _) = get_json(&url(""), None).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
    // asOf 키가 빠진 줄도 거절 — Node 엄격 파서(lib/db.ts parseKeywordReasons)와 같은 판정(null 은 허용, 키 누락은 손상)
    conn.execute(
        "UPDATE keyword_score SET reasons = '[{\"signal\":\"salesVelocity\",\"tone\":\"good\",\"text\":\"리뷰\"}]' WHERE keyword = '냄비1'",
        [],
    )
    .expect("upd");
    let (st, v) = get_json(&url(""), None).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR, "{v}");
    assert!(v["reason"].as_str().expect("r").contains("asOf"), "{v}");

    // 열이 없는 옛 채점 표 — 모든 행 빈 배열(오류 아님)
    conn.execute("ALTER TABLE keyword_score DROP COLUMN reasons", []).expect("drop");
    let (st, r) = get_json(&url(""), None).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert!(r["rows"].as_array().expect("rows").iter().all(|x| x["reasons"] == json!([])));
}

// ---------------------------------------------------------------- (w) ★/숨김

#[tokio::test]
async fn w_watch_rules() {
    let env = setup(true).await;
    let url = |kw: &str| format!("{}/api/v2/sourcing/keywords/{}/watch", env.base, enc(kw));
    let jar = Some("kaibra_worker=%EA%B9%80%EB%8C%80%ED%91%9C");

    // 기존 줄 — status 만(gate_note 그대로), 처리자 기록
    let (st, _, v) = post_json(&url("수납함3"), r#"{"status":"starred"}"#, jar).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["previous"].clone(), v["status"].clone(), v["logReason"].clone()), (json!("excluded"), json!("starred"), Value::Null));
    let conn = env.conn();
    let (status, note): (String, Option<String>) = conn
        .query_row("SELECT status, gate_note FROM watchlist WHERE keyword='수납함3'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .expect("row");
    assert_eq!((status.as_str(), note.as_deref()), ("starred", Some("옛 판정 메모")));
    let log: (String, String, String, String) = conn
        .query_row("SELECT name, action, target, detail FROM access_log ORDER BY id DESC LIMIT 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .expect("log");
    assert_eq!(log, ("김대표".into(), "watch-starred".into(), "수납함3".into(), "excluded → starred".into()));

    // 새 줄 — 수집분(최신 keyword_daily)으로
    let (st, _, v) = post_json(&url("수납함4"), r#"{"status":"excluded"}"#, None).await;
    assert_eq!((st, v["previous"].clone()), (StatusCode::OK, Value::Null));
    let made: (String, String, String, i64, f64, Option<String>) = conn
        .query_row(
            "SELECT reason, seed, status, base_qc, base_depth, gate_note FROM watchlist WHERE keyword='수납함4'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .expect("row");
    let (qc, depth): (i64, f64) = conn
        .query_row("SELECT total_qc, pl_avg_depth FROM keyword_daily WHERE keyword='수납함4'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .expect("kd");
    assert_eq!(made, ("화면에서 직접 판단".into(), "수납함".into(), "excluded".into(), qc, depth, None));
    let log: (String, String) = conn
        .query_row("SELECT name, detail FROM access_log ORDER BY id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .expect("log");
    assert_eq!(log, ("(이름 없음)".into(), "(새 후보) → excluded".into()));

    // 새 줄 — 수집분이 없으면 직접 조회분(keyword_lookup)으로
    let (st, _, _) = post_json(&url("냄비신상"), r#"{"status":"starred"}"#, jar).await;
    assert_eq!(st, StatusCode::OK);
    let (seed, qc): (String, i64) = conn
        .query_row("SELECT seed, base_qc FROM watchlist WHERE keyword='냄비신상'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .expect("row");
    assert_eq!((seed.as_str(), qc), ("직접 추가", 12345));

    // 법무 차단은 ★ 거절, 숨김은 허용
    for kw in ["냄비5", "냄비위험"] {
        let (st, _, v) = post_json(&url(kw), r#"{"status":"starred"}"#, jar).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{kw}");
        assert!(v["reason"].as_str().expect("r").starts_with("법무 차단 키워드는 ★ 확정할 수 없습니다 — "));
    }
    let (st, _, _) = post_json(&url("냄비5"), r#"{"status":"excluded"}"#, jar).await;
    assert_eq!(st, StatusCode::OK);

    // 저장분 없음 · 잘못된 본문
    let (st, _, v) = post_json(&url("처음보는키워드"), r#"{"status":"starred"}"#, jar).await;
    assert_eq!((st, v["reason"].clone()), (StatusCode::CONFLICT, json!("먼저 조회하십시오 — 저장된 수요 데이터가 없습니다")));
    let (st, _, _) = post_json(&url("냄비1"), r#"{"status":"hidden"}"#, jar).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) = post_json(&url("냄비1"), "nope", jar).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}
