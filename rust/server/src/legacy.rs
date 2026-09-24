//! 옛 Next 화면 주소 → 새 화면(/v2) — 2026-09-24 대표님 "기존꺼 없애고 이거만 남겨".
//!
//! 게이트웨이가 옛 화면 **주소**(GET·HEAD)만 새 화면으로 돌려보낸다. `/api/*`(v2 어댑터가 부르는 옛 라우트)·`/_next/*`·정적 파일은
//! 건드리지 않는다. 302 로 보낸다(308 은 브라우저가 오래 기억해 되돌리기 어렵다). 주소의 퍼센트 인코딩은 그대로 옮긴다.

/// `path`(퍼센트 인코딩된 원문)와 `query`(? 뒤 원문)에 해당하는 새 화면 주소. 옛 화면이 아니면 None.
pub fn redirect(path: &str, query: Option<&str>) -> Option<String> {
    let q = query.filter(|q| !q.is_empty());
    let segs: Vec<&str> = path.trim_end_matches('/').split('/').skip(1).collect();
    let segs: Vec<&str> = if path == "/" { Vec::new() } else { segs };
    let to = match segs.as_slice() {
        [] => "/v2/".to_string(),
        ["sourcing"] | ["sourcing", "keywords"] | ["sourcing", "trends"] | ["sourcing", "topics"] | ["sourcing", "topics", _] | ["sourcing", "category", _] => {
            // 옛 키워드 모니터(?q=) → 탐색 검색
            match q.and_then(|q| param(q, "q")) {
                Some(kw) => format!("/v2/sourcing/k/{kw}"),
                None => "/v2/sourcing".to_string(),
            }
        }
        ["sourcing", "categories"] => "/v2/sourcing/setup#markets".to_string(),
        ["sourcing", "criteria"] => "/v2/sourcing/setup#criteria".to_string(),
        ["sourcing", "special"] => "/v2/sourcing/setup#special".to_string(),
        ["sourcing", "drafts"] => "/v2/review".to_string(),
        ["sourcing", "item", market, no] => format!("/v2/sourcing/sku/{market}/{no}"),
        ["sourcing", "product", platform, id] => with_query(format!("/v2/sourcing/sku/{platform}/{id}"), q.and_then(|q| param(q, "keyword")).map(|k| format!("keyword={k}"))),
        ["sourcing", keyword] => format!("/v2/sourcing/k/{keyword}"),
        ["products"] => "/v2/products".to_string(),
        ["products", "new"] => {
            let get = |k: &str| q.and_then(|q| param(q, k));
            match (get("draftId"), get("no"), get("market")) {
                (Some(id), _, _) => format!("/v2/review/{id}"),
                (None, Some(no), Some(market)) => {
                    let mut tail = format!("origin={market}&no={no}");
                    if let Some(kw) = get("keyword") {
                        tail.push_str(&format!("&keyword={kw}"));
                    }
                    format!("/v2/review/new?{tail}")
                }
                _ => "/v2/review".to_string(),
            }
        }
        ["orders"] => "/v2/orders".to_string(),
        ["cs"] => "/v2/orders?tab=inquiry".to_string(),
        ["ops"] => "/v2/results".to_string(),
        ["profit"] => "/v2/results?tab=settlement".to_string(),
        ["tax"] => "/v2/results?tab=tax".to_string(),
        ["partner"] | ["growth"] => "/v2/partner".to_string(),
        ["settings"] => "/v2/settings".to_string(),
        _ => return None,
    };
    Some(to)
}

fn with_query(base: String, q: Option<String>) -> String {
    match q {
        Some(q) => format!("{base}?{q}"),
        None => base,
    }
}

/// 쿼리에서 값 하나(인코딩 원문 그대로 — 새 주소에 그대로 싣는다). 빈 값은 없음으로.
fn param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v)
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::redirect;

    #[test]
    fn legacy_pages_go_to_new_screens() {
        assert_eq!(redirect("/", None).as_deref(), Some("/v2/"));
        assert_eq!(redirect("/orders", None).as_deref(), Some("/v2/orders"));
        assert_eq!(redirect("/cs", None).as_deref(), Some("/v2/orders?tab=inquiry"));
        assert_eq!(redirect("/profit", None).as_deref(), Some("/v2/results?tab=settlement"));
        assert_eq!(redirect("/sourcing/criteria", None).as_deref(), Some("/v2/sourcing/setup#criteria"));
        assert_eq!(redirect("/sourcing/keywords", Some("q=%EC%88%98")).as_deref(), Some("/v2/sourcing/k/%EC%88%98"));
        assert_eq!(redirect("/sourcing/%EC%88%98", None).as_deref(), Some("/v2/sourcing/k/%EC%88%98"));
        assert_eq!(redirect("/sourcing/item/dome/123", None).as_deref(), Some("/v2/sourcing/sku/dome/123"));
        assert_eq!(redirect("/sourcing/product/1688/9", Some("keyword=a")).as_deref(), Some("/v2/sourcing/sku/1688/9?keyword=a"));
        assert_eq!(redirect("/products/new", Some("draftId=supply%3A1%402026")).as_deref(), Some("/v2/review/supply%3A1%402026"));
        assert_eq!(redirect("/products/new", Some("no=5&market=supply&keyword=k")).as_deref(), Some("/v2/review/new?origin=supply&no=5&keyword=k"));
        assert_eq!(redirect("/growth/", None).as_deref(), Some("/v2/partner"));
    }

    #[test]
    fn api_static_and_new_screens_untouched() {
        for p in ["/api/img", "/api/v2/today", "/_next/static/x.js", "/v2/", "/v2/orders", "/favicon.ico", "/icon.png", "/sourcing/item/dome", "/unknown"] {
            assert_eq!(redirect(p, None), None, "{p}");
        }
    }
}
