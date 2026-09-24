//! 동업자 접근(ui/README.md E-2) — 주인 포트·공개 포트를 같은 상태로 임시 포트에 띄워 HTTP 로 검증한다.
//! (a) 가입 요청 → 승인 → 대기 화면 입장 → 로그인 · 권한 · 쿠키 재작성 · 차단 · 기록
//! (b) 로그인 5회 실패 잠김 (c) 거절 → 24시간 재요청 금지 (d) 입력 검증·중복·예약 이름·요청 받기 끔·취소
//! (e) 주인 포트의 Funnel 요청 거부 · 공개 포트의 교차 사이트 쓰기 거부 · 공개 포트에서 Tailscale 헤더 무시

use std::path::PathBuf;

use axum::Router;
use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, Method, StatusCode, header};
use ddolx_server::{Config, build_state, public_router, router};
use http_body_util::BodyExt;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde_json::{Value, json};

/// 가짜 Next — 받은 Cookie 헤더를 그대로 돌려준다.
async fn echo(req: Request) -> axum::Json<Value> {
    let cookie = req
        .headers()
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    axum::Json(json!({ "path": req.uri().path(), "cookie": cookie }))
}

async fn serve(app: Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = l.local_addr().expect("addr");
    tokio::spawn(async move { axum::serve(l, app).await.expect("serve") });
    format!("http://{addr}")
}

struct Env {
    _dir: tempfile::TempDir,
    owner: String,
    public: String,
}

async fn setup() -> Env {
    let dir = tempfile::tempdir().expect("tmp");
    let root: PathBuf = dir.path().join("repo");
    let data: PathBuf = dir.path().join("data");
    std::fs::create_dir_all(&data).expect("data");
    let node = serve(Router::new().fallback(echo)).await;
    let st = build_state(Config::new(&node, root, data).expect("config")).expect("state");
    let owner = serve(router(st.clone())).await;
    let public = serve(public_router(st)).await;
    Env {
        _dir: dir,
        owner,
        public,
    }
}

struct Resp {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

impl Resp {
    /// Set-Cookie 에서 `name=value` 를 찾는다(값이 비면 지우는 쿠키).
    fn cookie(&self, name: &str) -> Option<String> {
        self.headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .filter_map(|v| v.split(';').next())
            .find(|kv| kv.starts_with(&format!("{name}=")))
            .map(str::to_string)
    }
    fn reason(&self) -> &str {
        self.body["reason"].as_str().unwrap_or("")
    }
}

async fn send(method: Method, url: &str, headers: &[(&str, &str)], body: Option<Value>) -> Resp {
    let mut b = axum::http::Request::builder().method(method).uri(url);
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    let req = match body {
        Some(v) => b
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(v.to_string()))
            .expect("req"),
        None => b.body(Body::empty()).expect("req"),
    };
    let client: Client<HttpConnector, Body> = Client::builder(TokioExecutor::new()).build(HttpConnector::new());
    let resp = client.request(req).await.expect("request");
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = resp.into_body().collect().await.expect("body").to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Resp {
        status,
        headers,
        body,
    }
}

const IP: &str = "9.9.9.9, 211.234.5.6";

async fn request_signup(e: &Env, name: &str, password: &str, note: &str, xff: &str) -> Resp {
    send(
        Method::POST,
        &format!("{}/api/v2/auth/requests", e.public),
        &[("x-forwarded-for", xff)],
        Some(json!({ "name": name, "password": password, "note": note })),
    )
    .await
}

async fn login(e: &Env, name: &str, password: &str, xff: &str) -> Resp {
    send(
        Method::POST,
        &format!("{}/api/v2/auth/login", e.public),
        &[("x-forwarded-for", xff)],
        Some(json!({ "name": name, "password": password })),
    )
    .await
}

#[tokio::test]
async fn a_request_approve_login_permissions_block() {
    let e = setup().await;

    // 로그인 전 — 인증 API 만 열려 있다
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.public), &[], None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["role"], Value::Null);
    let r = send(Method::GET, &format!("{}/api/v2/sourcing/tree", e.public), &[], None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert_eq!(r.body["login"], true);
    let r = send(Method::GET, &format!("{}/sourcing", e.public), &[], None).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.headers[header::LOCATION], "/v2/login");
    let r = send(Method::GET, &format!("{}/api/v2/people", e.public), &[], None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // 주인 포트는 그대로 주인
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.owner), &[], None).await;
    assert_eq!(r.body["role"], "owner");
    assert_eq!(r.body["name"], "대표");

    // 가입 요청 → 대기
    let r = request_signup(&e, "민수", "password1", "형 나 민수", IP).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    assert_eq!(r.body["status"], "pending");
    let req_cookie = r.cookie("ddolx_request").expect("request cookie");
    let r = send(Method::GET, &format!("{}/api/v2/auth/requests/mine", e.public), &[("cookie", &req_cookie)], None).await;
    assert_eq!(r.body["status"], "pending");
    assert_eq!(r.body["note"], "형 나 민수");
    let r = login(&e, "민수", "password1", IP).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(r.reason().contains("승인 전"), "{}", r.reason());

    // 주인이 요청을 본다 — 접속 주소는 X-Forwarded-For 의 마지막 값
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.owner), &[], None).await;
    assert_eq!(r.body["pendingRequests"], 1, "주인 상단 알림용 대기 건수");
    let r = send(Method::GET, &format!("{}/api/v2/people", e.owner), &[], None).await;
    assert_eq!(r.status, StatusCode::OK);
    let req = &r.body["requests"][0];
    assert_eq!(req["name"], "민수");
    assert_eq!(req["ip"], "211.234.5.6");
    let id = req["id"].as_i64().expect("id");

    // 동업자는 승인할 수 없다(세션 없이도, 있어도)
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/approve", e.public), &[], None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);

    // 승인 → 대기 화면이 한 번 세션으로 바꿔 준다
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/approve", e.owner), &[], None).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    assert_eq!(r.body["status"], "active");
    let r = send(Method::GET, &format!("{}/api/v2/auth/requests/mine", e.public), &[("cookie", &req_cookie)], None).await;
    assert_eq!(r.body["status"], "active");
    assert_eq!(r.body["entered"], true);
    assert!(r.cookie("ddolx_session").is_some_and(|c| c.len() > "ddolx_session=".len()));
    assert_eq!(r.cookie("ddolx_request").as_deref(), Some("ddolx_request="));
    let again = send(Method::GET, &format!("{}/api/v2/auth/requests/mine", e.public), &[("cookie", &req_cookie)], None).await;
    assert_eq!(again.status, StatusCode::NOT_FOUND, "요청 토큰은 한 번만 세션으로 바뀐다");

    // 틀린 비밀번호 → 남은 시도, 맞으면 세션
    let r = login(&e, "민수", "wrongpass", IP).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED);
    assert!(r.reason().contains("남은 시도 4번"), "{}", r.reason());
    let r = login(&e, "민수", "password1", IP).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
    let session = r.cookie("ddolx_session").expect("session");
    let set = r.headers.get(header::SET_COOKIE).and_then(|v| v.to_str().ok()).unwrap_or("");
    assert!(set.contains("HttpOnly") && set.contains("Secure") && set.contains("SameSite=Lax"), "{set}");

    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.public), &[("cookie", &session)], None).await;
    assert_eq!(r.body["role"], "partner");
    assert_eq!(r.body["pendingRequests"], Value::Null, "동업자에게는 요청 수를 싣지 않는다");
    assert_eq!(r.body["name"], "민수");

    // 동업자 권한 — 주인 전용은 막히고 나머지는 통과
    let with = [("cookie", session.as_str())];
    let r = send(Method::GET, &format!("{}/api/v2/people", e.public), &with, None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(Method::GET, &format!("{}/api/v2/activity", e.public), &with, None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(Method::GET, &format!("{}/settings", e.public), &with, None).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.headers[header::LOCATION], "/v2/denied");
    let r = send(Method::POST, &format!("{}/api/config", e.public), &with, Some(json!({}))).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(Method::POST, &format!("{}/api/v2/session", e.public), &with, Some(json!({ "name": "대표" }))).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "동업자는 작업자 이름을 바꿀 수 없다");

    // 뒤(Next)로는 로그인 토큰이 가지 않고 작업자 이름이 동업자로 고정된다(지어낸 이름 쿠키는 버린다)
    let cookie = format!("{session}; kaibra_worker=%EB%8C%80%ED%91%9C; theme=1");
    let r = send(Method::GET, &format!("{}/api/drafts", e.public), &[("cookie", &cookie)], None).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body["cookie"], "theme=1; kaibra_worker=%EB%AF%BC%EC%88%98");
    let r = send(Method::GET, &format!("{}/api/settings", e.public), &with, None).await;
    assert_eq!(r.status, StatusCode::OK, "설정 읽기는 동업자도 된다(목표·시장 표시)");

    // 차단 → 세션 즉시 무효, 로그인 거절
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/block", e.owner), &[], None).await;
    assert_eq!(r.body["status"], "blocked");
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.public), &with, None).await;
    assert_eq!(r.body["role"], Value::Null);
    let r = login(&e, "민수", "password1", IP).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(r.reason().contains("차단"), "{}", r.reason());
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/block", e.owner), &[], None).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/unblock", e.owner), &[], None).await;
    assert_eq!(r.body["status"], "active");

    // 로그아웃시키기 — 모든 세션 삭제
    let r = login(&e, "민수", "password1", IP).await;
    let s2 = r.cookie("ddolx_session").expect("session");
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/logout-all", e.owner), &[], None).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.public), &[("cookie", &s2)], None).await;
    assert_eq!(r.body["role"], Value::Null);

    // 주인 전용 기록
    let r = send(Method::GET, &format!("{}/api/v2/activity", e.owner), &[], None).await;
    let actions: Vec<&str> = r.body["rows"].as_array().expect("rows").iter().filter_map(|x| x["action"].as_str()).collect();
    for a in ["가입 요청", "가입 승인", "로그인 실패", "로그인 성공", "차단", "차단 풀기", "로그아웃시키기"] {
        assert!(actions.contains(&a), "{a} 없음 — {actions:?}");
    }
    let r = send(Method::GET, &format!("{}/api/v2/activity?kind=account", e.owner), &[], None).await;
    assert!(r.body["rows"].as_array().expect("rows").iter().all(|x| x["kind"] == "account"));
    let r = send(Method::GET, &format!("{}/api/v2/people", e.owner), &[], None).await;
    assert_eq!(r.body["accounts"][0]["name"], "민수");
    assert_eq!(r.body["requests"].as_array().map(Vec::len), Some(0));
}

#[tokio::test]
async fn b_five_failures_lock_the_ip() {
    let e = setup().await;
    let r = request_signup(&e, "철수", "password1", "", IP).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = send(Method::GET, &format!("{}/api/v2/people", e.owner), &[], None).await;
    let id = r.body["requests"][0]["id"].as_i64().expect("id");
    send(Method::POST, &format!("{}/api/v2/people/{id}/approve", e.owner), &[], None).await;

    for left in [4, 3, 2, 1] {
        let r = login(&e, "철수", "nope-nope", IP).await;
        assert!(r.reason().contains(&format!("남은 시도 {left}번")), "{}", r.reason());
    }
    let r = login(&e, "없는사람", "nope-nope", IP).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "없는 이름도 실패로 센다");
    assert!(r.reason().contains("10분 동안 잠겼습니다"), "{}", r.reason());
    let r = login(&e, "철수", "password1", IP).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "잠긴 동안은 맞는 비밀번호도 거절");
    // 다른 IP 는 잠기지 않는다
    let r = login(&e, "철수", "password1", "5.5.5.5").await;
    assert_eq!(r.status, StatusCode::OK);
}

#[tokio::test]
async fn c_rejected_ip_waits_24h() {
    let e = setup().await;
    let r = request_signup(&e, "영희", "password1", "", IP).await;
    let req_cookie = r.cookie("ddolx_request").expect("cookie");
    let r = send(Method::GET, &format!("{}/api/v2/people", e.owner), &[], None).await;
    let id = r.body["requests"][0]["id"].as_i64().expect("id");
    let r = send(Method::POST, &format!("{}/api/v2/people/{id}/reject", e.owner), &[], None).await;
    assert_eq!(r.body["status"], "rejected");
    let r = send(Method::GET, &format!("{}/api/v2/auth/requests/mine", e.public), &[("cookie", &req_cookie)], None).await;
    assert_eq!(r.body["status"], "rejected");
    let r = request_signup(&e, "영희2", "password1", "", IP).await;
    assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(r.reason().contains("24시간"), "{}", r.reason());
    // 거절된 이름은 다른 IP 에서 다시 쓸 수 있다
    let r = request_signup(&e, "영희", "password1", "", "7.7.7.7").await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.body);
}

#[tokio::test]
async fn d_validation_duplicates_closed_and_cancel() {
    let e = setup().await;
    let r = request_signup(&e, "대표", "password1", "", "1.1.1.1").await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let r = request_signup(&e, "가", "password1", "", "1.1.1.1").await;
    assert!(r.reason().contains("2~12자"), "{}", r.reason());
    let r = request_signup(&e, "민수", "short", "", "1.1.1.1").await;
    assert!(r.reason().contains("8자 이상"), "{}", r.reason());
    let r = send(
        Method::POST,
        &format!("{}/api/v2/auth/requests", e.public),
        &[("x-forwarded-for", "1.1.1.2")],
        Some(json!({ "name": "민수", "password": "password1", "note": "가".repeat(41) })),
    )
    .await;
    assert!(r.reason().contains("40자"), "{}", r.reason());

    let r = request_signup(&e, "Minsu", "password1", "", "2.2.2.2").await;
    assert_eq!(r.status, StatusCode::OK);
    let cookie = r.cookie("ddolx_request").expect("cookie");
    let r = request_signup(&e, "minsu", "password1", "", "2.2.2.3").await;
    assert_eq!(r.status, StatusCode::CONFLICT, "대소문자만 다른 이름도 중복");

    // 취소하면 이름이 풀린다
    let r = send(Method::DELETE, &format!("{}/api/v2/auth/requests/mine", e.public), &[("cookie", &cookie)], None).await;
    assert_eq!(r.status, StatusCode::OK);
    let r = request_signup(&e, "minsu", "password1", "", "2.2.2.3").await;
    assert_eq!(r.status, StatusCode::OK);

    // 요청 받기 끔
    let r = send(Method::PUT, &format!("{}/api/v2/security", e.owner), &[], Some(json!({ "signupOpen": false }))).await;
    assert_eq!(r.body["signupOpen"], false);
    let r = request_signup(&e, "새사람", "password1", "", "3.3.3.3").await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(Method::PUT, &format!("{}/api/v2/security", e.public), &[], Some(json!({ "signupOpen": true }))).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "공개 포트에서는 보안 설정을 못 바꾼다");
}

#[tokio::test]
async fn e_listener_boundaries() {
    let e = setup().await;
    // Funnel 이 주인 포트를 잘못 가리키면 거부
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.owner), &[("tailscale-funnel-request", "?1")], None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    assert!(r.reason().contains("Funnel"), "{}", r.reason());
    // 공개 포트에서 Tailscale 신원 헤더를 지어내도 주인이 되지 않는다
    let r = send(Method::GET, &format!("{}/api/v2/people", e.public), &[("tailscale-user-login", "owner@example.com")], None).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.public), &[("tailscale-user-login", "owner@example.com")], None).await;
    assert_eq!(r.body["role"], Value::Null);
    // 다른 사이트에서 보낸 쓰기
    let r = send(
        Method::POST,
        &format!("{}/api/v2/auth/login", e.public),
        &[("origin", "https://evil.example")],
        Some(json!({ "name": "x", "password": "y" })),
    )
    .await;
    assert_eq!(r.status, StatusCode::FORBIDDEN);
    // 테일넷 serve 로 들어온 주인(Host 가 ts.net)은 그대로 주인
    let r = send(Method::GET, &format!("{}/api/v2/auth/me", e.owner), &[("host", "node.tail9d635c.ts.net:8444"), ("tailscale-user-login", "ddolm@example.com")], None).await;
    assert_eq!(r.body["role"], "owner");
}
