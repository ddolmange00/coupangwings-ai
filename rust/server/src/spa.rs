//! `/v2` — Svelte SPA(`<KAIBRA_ROOT>/ui/build`) 서빙.
//!
//! - `/v2/_app/immutable/*` : `public, max-age=31536000, immutable` (파일 이름에 내용 해시가 있다)
//! - `index.html`           : `no-cache` — 배포하면 다음 진입부터 새 청크 이름을 받는다
//! - 그 밖의 실파일          : `public, max-age=0` (ETag 재검증)
//! - 파일이 없는 `/v2/*`     : index.html(SPA 라우팅 — `/v2/sourcing/k/키워드` 등). 단 `/v2/_app/*` 아래는 404 —
//!   없는 JS 청크에 HTML 을 주면 MIME 오류로 원인이 가려진다.
//! - 빌드가 없으면(`ui/build/index.html` 부재) 503 + 사유(빈 화면 금지).
//!
//! 텍스트류는 압축 대상(statics 와 같은 ETag·gzip 규칙), 경로 탈출 차단도 statics 와 같은 함수다.

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::Response;

use crate::statics::{decode_segments, find, respond};
use crate::{AppState, fail};

const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const NO_CACHE: &str = "no-cache";
const REVALIDATE: &str = "public, max-age=0";

pub async fn serve(State(st): State<AppState>, uri: Uri, headers: HeaderMap) -> Response {
    let build = st.config.ui_build_dir();
    let rel = uri
        .path()
        .strip_prefix("/v2")
        .unwrap_or("")
        .trim_start_matches('/');
    let index = || vec!["index.html".to_string()];

    // 실파일 먼저 — 경로로 쓸 수 없는 세그먼트(`%2F` 가 든 키워드 등)는 SPA 경로로 본다.
    if !rel.is_empty()
        && let Some(segs) = decode_segments(rel)
    {
        match find(build.clone(), segs).await {
            Ok(Some(found)) => {
                let cache = if rel.starts_with("_app/immutable/") {
                    IMMUTABLE
                } else if rel == "index.html" {
                    NO_CACHE
                } else {
                    REVALIDATE
                };
                return respond(found, &headers, cache);
            }
            Ok(None) => {}
            Err(resp) => return resp,
        }
    }
    if rel.starts_with("_app/") {
        return fail(
            StatusCode::NOT_FOUND,
            &format!("화면 파일이 없습니다 — {} (빌드가 바뀌었으면 새로고침)", uri.path()),
        );
    }
    match find(build.clone(), index()).await {
        Ok(Some(found)) => respond(found, &headers, NO_CACHE),
        Ok(None) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            &format!(
                "새 화면(Svelte) 빌드가 없습니다 — {} 에 index.html 이 없습니다. ui 폴더에서 빌드한 뒤 다시 여십시오",
                build.display()
            ),
        ),
        Err(resp) => resp,
    }
}
