//! 정적 파일 직접 서빙 — Next(`router-server.js`) 와 같은 캐시 규칙.
//!
//! - `/_next/static/*` → `<ROOT>/.next/standalone/.next/static` · `Cache-Control: public, max-age=31536000, immutable`
//! - 그 외 GET/HEAD → `<ROOT>/.next/standalone/public` 에 **실제 있는 파일**만 · `Cache-Control: public, max-age=0`
//!   (Next public 폴더 문서값). 둘 다 ETag(`W/"크기-mtime"`, Next 의 send 와 같은 값)·If-None-Match → 304.
//! - 텍스트류(js·css·json·svg 등)는 압축 대상으로 표시한다(`mark_compressible` — gzip·Vary). ETag 는 압축
//!   여부와 무관하게 같은 **약한** ETag 다: 약한 검증자는 의미가 같은 표현(인코딩만 다른 것)끼리 공유할 수 있고
//!   (RFC 9110 §8.8.1), 이관 전 Next(send 의 ETag + compression 미들웨어)도 같은 값을 줬다.
//! - 파일이 없으면 None → 호출자가 Next 로 프록시한다(Next 404 화면 그대로).
//! - 경로 탈출 차단: 세그먼트별로 퍼센트 디코딩 후 `.`·`..`·빈 세그먼트·`/`·`\`·`:`·NUL·제어문자를 거부하고,
//!   실경로(canonicalize)가 루트+세그먼트와 **글자 그대로** 같을 때만 서빙한다. 테스트로 확인한 불일치 사례:
//!   대소문자 차이, (Windows) 끝 점·끝 공백 이름(Win32 는 `logo.svg.` 를 `logo.svg` 로 열지만 여기선 서빙 안 함),
//!   (Windows) 밖을 가리키는 junction.
//!   `/_next/static/` 아래의 거부 경로는 404(Next 로도 넘기지 않음), public 쪽 거부 경로는 Next 로 넘긴다
//!   (`/api/x/a%2Fb` 같은 정상 동적 경로일 수 있다).

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use axum::body::Body;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use percent_encoding::percent_decode_str;

use crate::{Config, fail, mark_compressible};

const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const PUBLIC: &str = "public, max-age=0";

/// 확장자(소문자) → (Content-Type, 압축 대상). Next 가 쓰는 send(mime) 와 같은 값, 텍스트류는 utf-8.
/// 압축 대상 = 텍스트류·svg·비압축 글꼴(ttf·otf·eot)·wasm. 이미 압축된 형식(래스터 이미지·woff·woff2·
/// 동영상·음성·zip·pdf)은 다시 압축하지 않는다.
fn content_type(ext: &str) -> (&'static str, bool) {
    match ext {
        "js" | "mjs" | "cjs" => ("application/javascript; charset=utf-8", true),
        "css" => ("text/css; charset=utf-8", true),
        "html" | "htm" => ("text/html; charset=utf-8", true),
        "json" | "map" => ("application/json; charset=utf-8", true),
        "txt" => ("text/plain; charset=utf-8", true),
        "xml" => ("application/xml", true),
        "webmanifest" => ("application/manifest+json", true),
        "svg" => ("image/svg+xml", true),
        "png" => ("image/png", false),
        "jpg" | "jpeg" => ("image/jpeg", false),
        "gif" => ("image/gif", false),
        "webp" => ("image/webp", false),
        "avif" => ("image/avif", false),
        "ico" => ("image/x-icon", false),
        "bmp" => ("image/bmp", false),
        "woff" => ("font/woff", false),
        "woff2" => ("font/woff2", false),
        "ttf" => ("font/ttf", true),
        "otf" => ("font/otf", true),
        "eot" => ("application/vnd.ms-fontobject", true),
        "wasm" => ("application/wasm", true),
        "pdf" => ("application/pdf", false),
        "mp4" => ("video/mp4", false),
        "webm" => ("video/webm", false),
        "mp3" => ("audio/mpeg", false),
        "wav" => ("audio/wav", false),
        "zip" => ("application/zip", false),
        _ => ("application/octet-stream", false),
    }
}

/// `a/b%20c/d.js` → ["a", "b c", "d.js"]. 파일 경로로 쓸 수 없는 세그먼트가 하나라도 있으면 None.
pub(crate) fn decode_segments(rel: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for raw in rel.split('/') {
        let seg = percent_decode_str(raw).decode_utf8().ok()?;
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg
                .chars()
                .any(|c| matches!(c, '/' | '\\' | ':') || c.is_control())
        {
            return None;
        }
        out.push(seg.into_owned());
    }
    Some(out)
}

pub(crate) struct Found {
    bytes: Vec<u8>,
    etag: String,
    ext: String,
}

/// 루트 아래 `segs` 파일을 찾아 읽는다. 없으면(또는 글자 그대로 일치하지 않으면) Ok(None).
pub(crate) fn locate(root: &Path, segs: &[String]) -> Result<Option<Found>, String> {
    let not_here = |e: &std::io::Error| {
        matches!(
            e.kind(),
            ErrorKind::NotFound
                | ErrorKind::NotADirectory
                | ErrorKind::InvalidFilename
                | ErrorKind::IsADirectory
        )
    };
    let root = match fs::canonicalize(root) {
        Ok(r) => r,
        Err(e) if not_here(&e) => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", root.display())),
    };
    let want: PathBuf = segs.iter().fold(root, |p, s| p.join(s));
    let real = match fs::canonicalize(&want) {
        Ok(r) => r,
        Err(e) if not_here(&e) => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", want.display())),
    };
    if real != want {
        return Ok(None);
    }
    let meta = fs::metadata(&real).map_err(|e| format!("{}: {e}", real.display()))?;
    if !meta.is_file() {
        return Ok(None);
    }
    // Node 의 stat.mtime 은 mtimeMs 를 반올림한 값이다(send 의 ETag 재료) — 같게 맞춰 이관 전 브라우저
    // 캐시의 검증자가 그대로 304 를 받게 한다.
    let mtime_ms = (meta
        .modified()
        .map_err(|e| format!("{} 수정 시각: {e}", real.display()))?
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("{} 수정 시각: {e}", real.display()))?
        .as_nanos()
        + 500_000)
        / 1_000_000;
    let bytes = fs::read(&real).map_err(|e| format!("{}: {e}", real.display()))?;
    let ext = real
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    Ok(Some(Found {
        etag: format!("W/\"{:x}-{:x}\"", bytes.len(), mtime_ms),
        bytes,
        ext,
    }))
}

/// If-None-Match 가 ETag 와 (약한 비교로) 맞는가.
fn not_modified(headers: &HeaderMap, etag: &str) -> bool {
    let bare = |t: &str| t.trim().trim_start_matches("W/").to_string();
    let mine = bare(etag);
    headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|t| t.trim() == "*" || bare(t) == mine)
}

/// 정적 파일이면 응답, 아니면 None(→ Next 로 프록시). GET/HEAD 에서만 부른다.
pub async fn try_serve(cfg: &Config, raw_path: &str, headers: &HeaderMap) -> Option<Response> {
    let (root, rel, next_static) = match raw_path.strip_prefix("/_next/static/") {
        Some(rest) => (cfg.next_static_dir(), rest, true),
        None => (cfg.public_dir(), raw_path.strip_prefix('/')?, false),
    };
    let Some(segs) = decode_segments(rel) else {
        return if next_static {
            Some(fail(
                StatusCode::NOT_FOUND,
                &format!("정적 경로 거부 — {raw_path}"),
            ))
        } else {
            None
        };
    };
    let found = match find(root, segs).await {
        Ok(f) => f?,
        Err(resp) => return Some(resp),
    };
    Some(respond(
        found,
        headers,
        if next_static { IMMUTABLE } else { PUBLIC },
    ))
}

/// 찾은 파일 → 응답(ETag·If-None-Match → 304·Content-Type·압축 표시·Cache-Control).
pub(crate) fn respond(found: Found, headers: &HeaderMap, cache_control: &'static str) -> Response {
    let etag = match HeaderValue::from_str(&found.etag) {
        Ok(v) => v,
        Err(e) => {
            return fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("ETag 생성 실패 — {e}"),
            );
        }
    };
    let (ctype, compressible) = content_type(&found.ext);
    let mut resp = if not_modified(headers, &found.etag) {
        let mut r = Response::new(Body::empty());
        *r.status_mut() = StatusCode::NOT_MODIFIED;
        r
    } else {
        let mut r = Response::new(Body::from(found.bytes));
        r.headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static(ctype));
        r
    };
    if compressible {
        mark_compressible(&mut resp);
    }
    let h = resp.headers_mut();
    h.insert(CACHE_CONTROL, HeaderValue::from_static(cache_control));
    h.insert(ETAG, etag);
    resp
}

/// 블로킹 스레드에서 `root` 아래 파일을 찾는다. 읽기 오류·작업 실패는 500 응답으로.
pub(crate) async fn find(root: PathBuf, segs: Vec<String>) -> Result<Option<Found>, Response> {
    match tokio::task::spawn_blocking(move || locate(&root, &segs)).await {
        Ok(Ok(f)) => Ok(f),
        Ok(Err(e)) => {
            eprintln!("[ddolx-server] 정적 파일 읽기 실패 — {e}");
            Err(fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("정적 파일 읽기 실패 — {e}"),
            ))
        }
        Err(e) => Err(fail(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("정적 파일 작업 실패 — {e}"),
        )),
    }
}
