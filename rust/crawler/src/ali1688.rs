//! ali_1688.py `Alibaba1688Crawler` — 상품 검색(offer_search) HTML.

use std::sync::LazyLock;

use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use serde_json::json;

use crate::http::{HttpError, Session, anti_block_headers, build_url, human_delay};
use crate::naver::soup_text;
use crate::normalize::RawRow;

// 회사 검색이 아니라 상품 검색 주소여야 상품 카드·가격·MOQ가 응답된다.
pub const SEARCH_URL: &str = "https://s.1688.com/selloffer/offer_search.htm";
pub const BLOCKED_MESSAGE: &str = "1688이 로그인 또는 슬라이더 인증을 요구했습니다";

fn selector(css: &str) -> Selector {
    Selector::parse(css).unwrap_or_else(|error| panic!("선택자 {css}: {error:?}"))
}

static CARD: LazyLock<Selector> = LazyLock::new(|| selector("div.sm-offer-item, div[data-aplus-report]"));
static TITLE: LazyLock<Selector> = LazyLock::new(|| selector("a.sm-offer-detail, a.title"));
static PRICE: LazyLock<Selector> = LazyLock::new(|| selector("div.sm-offer-price span, .price"));
static MOQ: LazyLock<Selector> = LazyLock::new(|| selector("div.sm-offer-quantity, .quantity"));
static SELLER: LazyLock<Selector> = LazyLock::new(|| selector("a.sm-offer-companyName, .company-name"));
static SALES: LazyLock<Selector> = LazyLock::new(|| selector("div.sm-offer-trade, .sale-quantity"));
static IMG: LazyLock<Selector> = LazyLock::new(|| selector("img"));
static PRICE_NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[0-9.]+").expect("PRICE_NUMBER"));
static MOQ_NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[0-9]+").expect("MOQ_NUMBER"));

fn first<'a>(card: ElementRef<'a>, css: &Selector) -> Option<ElementRef<'a>> {
    card.select(css).next()
}

fn https_if_protocol_relative(value: &str) -> String {
    match value.strip_prefix("//") {
        Some(rest) => format!("https://{rest}"),
        None => value.to_string(),
    }
}

/// 응답 본문이 슬라이더/로그인 관문인지 (`_____tmd_____` 또는 `x5secdata`).
pub fn is_blocked(body: &str) -> bool {
    body.contains("_____tmd_____") || body.contains("x5secdata")
}

/// `Alibaba1688Crawler._parse` — 카드 하나의 예외(가격 float 변환 실패)는 그 카드만 건너뛴다.
pub fn parse(html: &str) -> Vec<RawRow> {
    let document = Html::parse_document(html);
    let mut items = Vec::new();
    for card in document.select(&CARD) {
        let title = first(card, &TITLE).map(|el| soup_text(el, "")).unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let price_text = first(card, &PRICE).map(|el| soup_text(el, "")).unwrap_or_else(|| "0".to_string());
        let price_cny = match PRICE_NUMBER.find(&price_text.replace(',', "")) {
            Some(found) => match found.as_str().parse::<f64>() {
                Ok(value) => value,
                Err(_) => continue,
            },
            None => 0.0,
        };
        let moq_text = first(card, &MOQ).map(|el| soup_text(el, "")).unwrap_or_else(|| "1".to_string());
        let moq = match MOQ_NUMBER.find(&moq_text) {
            Some(found) => match found.as_str().parse::<i64>() {
                Ok(value) => value,
                Err(_) => continue,
            },
            None => 1,
        };
        let seller = first(card, &SELLER).map(|el| soup_text(el, "")).unwrap_or_default();
        let sales = first(card, &SALES).map(|el| soup_text(el, "")).unwrap_or_default();
        let link = first(card, &TITLE)
            .and_then(|el| el.value().attr("href"))
            .filter(|href| !href.is_empty())
            .map(https_if_protocol_relative)
            .unwrap_or_default();
        let image = first(card, &IMG)
            .map(|el| {
                let lazy = el.value().attr("data-lazyload-src").filter(|value| !value.is_empty());
                https_if_protocol_relative(lazy.or_else(|| el.value().attr("src")).unwrap_or_default())
            })
            .unwrap_or_default();
        let mut row = RawRow::new();
        row.insert("플랫폼".into(), json!("1688"));
        row.insert("상품명".into(), json!(title));
        row.insert("가격_CNY".into(), json!(price_cny));
        row.insert("MOQ".into(), json!(moq));
        row.insert("판매자".into(), json!(seller));
        row.insert("판매량".into(), json!(sales));
        row.insert("링크".into(), json!(link));
        row.insert("이미지".into(), json!(image));
        items.push(row);
    }
    items
}

/// `_init_cookies` — Python 은 실패를 `except: pass` 로 넘겼다. 동작(계속 진행)은 같게 두고
/// 실패 사실은 stderr 에 남긴다.
fn init_cookies(session: &Session) {
    let headers = anti_block_headers("https://www.1688.com/");
    if let Err(error) = session.get("https://www.1688.com/", Some(&headers), 10) {
        eprintln!("  ⚠️ [1688] 초기 쿠키 요청 실패(계속 진행): {error}");
    }
}

fn fetch_page(session: &Session, keyword: &str, page: u32) -> Result<Vec<RawRow>, HttpError> {
    let page_text = page.to_string();
    let url = build_url(
        SEARCH_URL,
        &[
            ("keywords", keyword),
            ("beginPage", &page_text),
            ("sortType", "pop"),
            ("descendOrder", "true"),
            ("pageSize", "20"),
        ],
    );
    let headers = anti_block_headers("https://s.1688.com/");
    let response = session.get(&url, Some(&headers), 20)?;
    response.raise_for_status()?;
    let body = response.text();
    if is_blocked(&body) {
        return Err(HttpError::Decode(BLOCKED_MESSAGE.to_string()));
    }
    Ok(parse(&body))
}

/// `Alibaba1688Crawler().search(keyword, max_pages)`
pub fn search(keyword: &str, max_pages: u32) -> Result<Vec<RawRow>, String> {
    let session = Session::new()?;
    init_cookies(&session);
    let mut all_items = Vec::new();
    let mut last_error: Option<String> = None;
    for page in 1..=max_pages {
        match fetch_page(&session, keyword, page) {
            Ok(items) if items.is_empty() => {
                eprintln!("  ⚠️ [1688] 페이지 {page}: 결과 없음");
                break;
            }
            Ok(items) => {
                eprintln!("  ✅ [1688] 페이지 {page}: {}개", items.len());
                all_items.extend(items);
                human_delay(3.0, 5.0);
            }
            Err(error) => {
                eprintln!("  ❌ [1688] 페이지 {page}: {error}");
                last_error = Some(error.to_string());
                human_delay(5.0, 8.0);
            }
        }
    }
    match last_error {
        Some(error) if all_items.is_empty() => Err(error),
        _ => Ok(all_items),
    }
}
