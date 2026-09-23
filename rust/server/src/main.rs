//! ddolx-server 실행본 — 설정은 환경 변수로만 받는다(scripts/serve.mjs 가 넣는다).
//!
//!   PORT              공개 포트(기본 3000). 바인딩 주소는 127.0.0.1 고정.
//!   KAIBRA_NODE_URL   Next standalone 주소(기본 http://127.0.0.1:3001)
//!   KAIBRA_DATA_DIR   sourcing.db 가 있는 폴더(필수)
//!   KAIBRA_ROOT       저장소 루트 — 정적 경로 계산용(필수)

use std::env::{self, VarError};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;

use ddolx_server::{Config, build_state, router};

fn var(name: &str) -> Result<Option<String>, String> {
    match env::var(name) {
        Ok(v) if v.trim().is_empty() => Ok(None),
        Ok(v) => Ok(Some(v)),
        Err(VarError::NotPresent) => Ok(None),
        Err(e) => Err(format!("{name}: {e}")),
    }
}

fn required(name: &str) -> Result<PathBuf, String> {
    var(name)?.map(PathBuf::from).ok_or_else(|| {
        format!("환경 변수 {name} 가 없습니다 — scripts/serve.mjs --ensure 로 기동하십시오")
    })
}

fn from_env() -> Result<(u16, Config), String> {
    let port = match var("PORT")? {
        Some(v) => v.parse::<u16>().map_err(|e| format!("PORT '{v}': {e}"))?,
        None => 3000,
    };
    let node = var("KAIBRA_NODE_URL")?.unwrap_or_else(|| "http://127.0.0.1:3001".to_string());
    let cfg = Config::new(
        &node,
        required("KAIBRA_ROOT")?,
        required("KAIBRA_DATA_DIR")?,
    )?;
    Ok((port, cfg))
}

#[tokio::main]
async fn main() -> ExitCode {
    let (port, config) = match from_env() {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[ddolx-server] 설정 오류 — {e}");
            return ExitCode::from(2);
        }
    };
    let summary = format!(
        "Next {} · 저장소 {} · 정적 {}",
        config.node_url(),
        config.db_path().display(),
        config.next_static_dir().display()
    );
    let st = match build_state(config) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[ddolx-server] 시작 실패 — {e}");
            return ExitCode::from(1);
        }
    };
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[ddolx-server] {addr} 바인딩 실패 — {e}");
            return ExitCode::from(1);
        }
    };
    eprintln!(
        "[ddolx-server] v{} http://{addr} — {summary}",
        ddolx_server::VERSION
    );
    if let Err(e) = axum::serve(listener, router(st)).await {
        eprintln!("[ddolx-server] 서버 종료 — {e}");
        return ExitCode::from(1);
    }
    ExitCode::SUCCESS
}
