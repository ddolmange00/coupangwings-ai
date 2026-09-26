//! runner.py 의 `base_item`·`normalize`·`analytics_rows` — 소스별 원시 행을 앱 공통 가격 계약
//! (lib/multiSource.ts `SourceItem`)으로 정규화한다.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::naver::is_search_link;
use crate::pycompat::{integer, number, py_float_repr, text, utc_isoformat_now};

/// Python 크롤러가 돌려주던 dict (키는 한글 필드명, 삽입 순서 유지).
pub type RawRow = Map<String, Value>;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceItem {
    pub id: String,
    pub platform: String,
    pub title: String,
    pub price_min: f64,
    pub price_max: Option<f64>,
    pub currency: String,
    pub shipping_price: Option<f64>,
    pub min_order_qty: i64,
    pub seller: String,
    pub rating: Option<f64>,
    pub review_count: Option<i64>,
    pub sales_text: String,
    pub url: String,
    pub image: String,
    pub category: String,
    pub brand: String,
    pub maker: String,
    pub discount_text: String,
    pub collected_at: String,
}

/// runner.py `item_id()` — sha256(f"{platform}\n{title}\n{url}\n{price}")[:20].
pub fn item_id(platform: &str, title: &str, url: &str, price: f64) -> String {
    let raw = format!("{platform}\n{title}\n{url}\n{}", py_float_repr(price));
    let digest = Sha256::digest(raw.as_bytes());
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    hex[..20].to_string()
}

/// `base_item()` 의 키워드 인자 — 기본값은 Python 시그니처와 같다.
pub struct BaseFields {
    pub title: Value,
    pub price: Value,
    pub currency: String,
    pub url: Value,
    pub image: Value,
    pub seller: Value,
    pub shipping: Value,
    pub moq: Value,
    pub rating: Value,
    pub review_count: Value,
    pub sales_text: Value,
    pub category: Value,
    pub brand: Value,
    pub maker: Value,
    pub discount_text: Value,
}

impl BaseFields {
    pub fn new(title: Value, price: Value, currency: String) -> BaseFields {
        BaseFields {
            title,
            price,
            currency,
            url: Value::from(""),
            image: Value::from(""),
            seller: Value::from(""),
            shipping: Value::Null,
            moq: Value::from(1),
            rating: Value::Null,
            review_count: Value::Null,
            sales_text: Value::from(""),
            category: Value::from(""),
            brand: Value::from(""),
            maker: Value::from(""),
            discount_text: Value::from(""),
        }
    }
}

/// 상품명 검색 주소는 상품 한 건을 가리키지 않는다(광고·중계 주소 대신 넣은 값 — naver::market_link) — 제목만 같고
/// 가격·판매몰이 다른 행이 같은 주소를 갖는다. 그런 행은 판매몰까지 붙여 id 를 가른다(가격은 item_id 가 따로 넣는다).
fn identity_url(url: &str, seller: &str) -> String {
    if is_search_link(url) { format!("{url}\n{seller}") } else { url.to_string() }
}

pub fn base_item(platform: &str, fields: &BaseFields) -> Option<SourceItem> {
    let clean_title = text(&fields.title);
    let clean_url = text(&fields.url);
    let parsed_price = number(&fields.price)?;
    if clean_title.is_empty() || parsed_price <= 0.0 {
        return None;
    }
    let seller = text(&fields.seller);
    Some(SourceItem {
        id: item_id(platform, &clean_title, &identity_url(&clean_url, &seller), parsed_price),
        platform: platform.to_string(),
        title: clean_title,
        price_min: parsed_price,
        price_max: None,
        currency: fields.currency.clone(),
        shipping_price: number(&fields.shipping),
        min_order_qty: integer(&fields.moq).filter(|moq| *moq != 0).unwrap_or(1),
        seller,
        rating: number(&fields.rating),
        review_count: integer(&fields.review_count),
        sales_text: text(&fields.sales_text),
        url: clean_url,
        image: text(&fields.image),
        category: text(&fields.category),
        brand: text(&fields.brand),
        maker: text(&fields.maker),
        discount_text: text(&fields.discount_text),
        collected_at: utc_isoformat_now(),
    })
}

/// `row.get(key)` — 키가 없으면 None.
pub fn get(row: &RawRow, key: &str) -> Value {
    row.get(key).cloned().unwrap_or(Value::Null)
}

/// `row.get(key, row.get(fallback))`
fn get_or(row: &RawRow, key: &str, fallback: &str) -> Value {
    match row.get(key) {
        Some(value) => value.clone(),
        None => get(row, fallback),
    }
}

fn currency_or_usd(row: &RawRow) -> String {
    let currency = text(&get(row, "통화"));
    if currency.is_empty() { "USD".to_string() } else { currency }
}

/// runner.py `normalize(platform, rows)`.
pub fn normalize(platform: &str, rows: &[RawRow]) -> Vec<SourceItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for row in rows {
        let fields = match platform {
            "naver" => {
                let mut fields = BaseFields::new(get(row, "상품명"), get(row, "가격"), "KRW".into());
                fields.url = get(row, "링크");
                fields.image = get(row, "이미지");
                fields.seller = get(row, "쇼핑몰");
                fields.shipping = get(row, "배송비");
                fields.rating = get(row, "평점");
                fields.review_count = get(row, "리뷰수");
                fields.category = get(row, "카테고리");
                fields.brand = get(row, "브랜드");
                fields.maker = get(row, "제조사");
                fields
            }
            "coupang" => {
                let mut fields = BaseFields::new(get(row, "상품명"), get(row, "가격"), "KRW".into());
                fields.url = get(row, "링크");
                fields.image = get(row, "이미지");
                fields.seller = Value::from("쿠팡");
                fields.rating = get(row, "평점");
                fields.review_count = get(row, "리뷰수");
                fields.discount_text = get(row, "할인율");
                fields
            }
            "1688" => {
                let mut fields = BaseFields::new(get(row, "상품명"), get(row, "가격_CNY"), "CNY".into());
                fields.url = get(row, "링크");
                fields.image = get(row, "이미지");
                fields.seller = get(row, "판매자");
                fields.moq = get(row, "MOQ");
                fields.sales_text = get(row, "판매량");
                fields
            }
            "temu" => {
                let mut fields =
                    BaseFields::new(get(row, "상품명"), get_or(row, "가격", "가격_USD"), currency_or_usd(row));
                fields.url = get(row, "링크");
                fields.image = get(row, "이미지");
                fields.seller = Value::from("Temu");
                fields
            }
            _ => {
                let mut fields =
                    BaseFields::new(get(row, "상품명"), get_or(row, "가격", "가격_USD"), currency_or_usd(row));
                fields.url = get(row, "링크");
                fields.image = get(row, "이미지");
                fields.seller = Value::from("AliExpress");
                fields.rating = get(row, "평점");
                fields.sales_text = get(row, "주문수");
                fields
            }
        };
        let Some(mut item) = base_item(platform, &fields) else {
            continue;
        };
        if platform == "aliexpress" {
            item.price_max = number(&get_or(row, "가격_최대", "가격_USD_최대"));
        }
        // 상품 주소는 주소로 가른다. 주소가 없거나 상품명 검색 주소면 (제목·가격·판매몰)로 — 검색 주소는 제목이 같으면 같아서
        // 가격·판매자 다른 행이 합쳐졌다(2026-09-26 광고 주소 → 검색 주소 교체 뒤).
        let key = if item.url.is_empty() {
            format!("{}\0{}", item.title, py_float_repr(item.price_min))
        } else if is_search_link(&item.url) {
            format!("{}\0{}\0{}", item.title, py_float_repr(item.price_min), item.seller)
        } else {
            item.url.clone()
        };
        if !seen.insert(key) {
            continue;
        }
        items.push(item);
    }
    items
}

static NON_QUERY_CHARS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[^0-9a-z가-힣]+").expect("NON_QUERY_CHARS"));
static WHITESPACE_RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").expect("WHITESPACE_RUN"));

const ACCESSORY_WORDS: [&str; 9] = ["케이스", "커버", "거치대", "리필", "필터", "부품", "이어팁", "충전기", "케이블"];

/// runner.py `analytics_rows()` — 추가 통계에 쓸 네이버 행을 키워드 관련 상품으로 거른다.
pub fn analytics_rows(keyword: &str, rows: &[RawRow]) -> Vec<RawRow> {
    let lowered_keyword = keyword.to_lowercase();
    let compact_query = NON_QUERY_CHARS.replace_all(&lowered_keyword, "").into_owned();
    let mut accepted = Vec::new();
    for row in rows {
        let title = text(&get(row, "상품명")).to_lowercase();
        let compact_title = NON_QUERY_CHARS.replace_all(&title, "").into_owned();
        if ACCESSORY_WORDS.iter().any(|word| title.contains(word) && !keyword.contains(word)) {
            continue;
        }
        if !compact_query.is_empty() && !compact_title.contains(&compact_query) {
            let query_tokens: Vec<&str> = WHITESPACE_RUN
                .split(&lowered_keyword)
                .filter(|token| token.chars().count() >= 2)
                .collect();
            let token_match = !query_tokens.is_empty() && query_tokens.iter().any(|token| title.contains(token));
            let query_chars: Vec<char> = compact_query.chars().collect();
            let bigrams: Vec<String> = query_chars.windows(2).map(|pair| pair.iter().collect()).collect();
            let bigram_score = if bigrams.is_empty() {
                0.0
            } else {
                bigrams.iter().filter(|gram| compact_title.contains(gram.as_str())).count() as f64
                    / bigrams.len() as f64
            };
            if !token_match && bigram_score < 0.5 {
                continue;
            }
        }
        accepted.push(row.clone());
    }
    accepted
}
