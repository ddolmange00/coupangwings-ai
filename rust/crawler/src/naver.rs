//! naver_shop.py `NaverShopCrawler` — 쇼핑 검색 JSON, 전부 실패하면 통합검색 가격비교 카드.

use std::sync::LazyLock;

use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};
use serde_json::{Value, json};

use crate::http::{HttpError, Session, anti_block_headers, build_url, human_delay};
use crate::normalize::RawRow;
use crate::pycompat::{py_int, py_int_value, py_strip, py_type_name, truthy};

pub const SEARCH_API: &str = "https://search.shopping.naver.com/api/search/all";
pub const INTEGRATED_SEARCH: &str = "https://search.naver.com/search.naver";
/// 링크가 없을 때의 "네이버에서 이 상품명으로 찾기" 주소(lib/marketLinks.ts naverSearchUrl 과 같은 자리).
pub const SHOPPING_SEARCH: &str = "https://search.shopping.naver.com/search/all";
const SHOPPING_REFERER: &str = "https://search.shopping.naver.com/";

/// 한 페이지의 products 처리 결과.
#[derive(Debug, PartialEq)]
pub enum ProductsOutcome {
    /// `if not products:` — 결과 없음, 페이지 반복 종료.
    Empty,
    /// products 개수 (로그용).
    Appended(usize),
}

fn page_error(message: String) -> HttpError {
    HttpError::Decode(message)
}

/// `p.get(key, "")` 를 문자열로 쓰는 자리 — None 등 비문자열이면 Python 이 AttributeError/TypeError.
fn str_field(product: &serde_json::Map<String, Value>, key: &str) -> Result<String, String> {
    match product.get(key) {
        None => Ok(String::new()),
        Some(Value::String(text)) => Ok(text.clone()),
        Some(other) => Err(format!("{} object has no attribute 'replace'", py_type_name(other))),
    }
}

fn raw_field(product: &serde_json::Map<String, Value>, key: &str, default: Value) -> Value {
    product.get(key).cloned().unwrap_or(default)
}

/// 네이버 광고 클릭(ader·m.ader·adcr.naver.com)·중계(cr3.shopping.naver.com/v2/bridge)·이동(search.shopping.naver.com/gate…) 주소인가.
/// 광고 클릭은 1회용이고 중계·이동 주소는 다시 열면 HTTP 400 이라(실측 2026-09-26) 저장·표시하지 않는다 — lib/marketLinks.ts 와 같은 규칙.
pub fn is_relay_link(url: &str) -> bool {
    let url = url.trim();
    let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else {
        return false;
    };
    let host_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..host_end].to_ascii_lowercase();
    let path = rest[host_end..].to_ascii_lowercase();
    matches!(host.as_str(), "ader.naver.com" | "m.ader.naver.com" | "adcr.naver.com")
        || host
            .strip_suffix(".shopping.naver.com")
            .and_then(|sub| sub.strip_prefix("cr"))
            .is_some_and(|digits| digits.chars().all(|c| c.is_ascii_digit()))
        || (host == "search.shopping.naver.com" && path.starts_with("/gate"))
}

/// 링크가 상품명 검색 주소(market_link 가 광고·중계 대신 넣은 값)인가 — 상품 한 건을 가리키지 않아 행을 가르는 열쇠가 못 된다.
pub fn is_search_link(url: &str) -> bool {
    url.trim().starts_with(&format!("{SHOPPING_SEARCH}?"))
}

/// 저장할 상품 링크 — 앞 후보부터 열 수 있는 절대 주소(광고·중계 아님)를 고르고, 없으면 상품명 검색 주소.
/// 🔴 네이버 상품번호 고정 주소(catalog/{nvMid})는 만들지 않는다 — 봇 차단(418)으로 열리는지 검증할 수 없었다.
pub fn market_link(candidates: &[&str], title: &str) -> String {
    for candidate in candidates {
        let candidate = candidate.trim();
        if (candidate.starts_with("https://") || candidate.starts_with("http://")) && !is_relay_link(candidate) {
            return candidate.to_string();
        }
    }
    let title = title.trim();
    if title.is_empty() { String::new() } else { build_url(SHOPPING_SEARCH, &[("query", title)]) }
}

/// 쇼핑 검색 JSON 응답에서 행을 `out` 에 붙인다. Python 처럼 도중 오류가 나면 그때까지 붙인
/// 행은 남기고 오류를 돌려준다.
pub fn append_api_products(payload: &Value, out: &mut Vec<RawRow>) -> Result<ProductsOutcome, String> {
    let root = payload
        .as_object()
        .ok_or_else(|| format!("{} object has no attribute 'get'", py_type_name(payload)))?;
    let products = match root.get("shoppingResult") {
        None => return Ok(ProductsOutcome::Empty),
        Some(Value::Object(result)) => result.get("products").cloned().unwrap_or(Value::Array(vec![])),
        Some(other) => return Err(format!("{} object has no attribute 'get'", py_type_name(other))),
    };
    if !truthy(&products) {
        return Ok(ProductsOutcome::Empty);
    }
    let Value::Array(products) = products else {
        return Err(format!("products 가 목록이 아닙니다: {}", py_type_name(&products)));
    };
    for product in &products {
        let product = product
            .as_object()
            .ok_or_else(|| format!("{} object has no attribute 'get'", py_type_name(product)))?;
        let title = str_field(product, "productTitle")?.replace("<b>", "").replace("</b>", "");
        let price = py_int_value(&raw_field(product, "price", json!(0)))?;
        let mut categories = Vec::new();
        for key in ["category1Name", "category2Name", "category3Name"] {
            let value = raw_field(product, key, json!(""));
            if !truthy(&value) {
                continue;
            }
            match value {
                Value::String(name) => categories.push(name),
                other => {
                    return Err(format!(
                        "sequence item {}: expected str instance, {} found",
                        categories.len(),
                        py_type_name(&other).trim_matches('\'')
                    ));
                }
            }
        }
        let mut row = RawRow::new();
        row.insert("플랫폼".into(), json!("네이버"));
        row.insert("상품명".into(), json!(py_strip(&title)));
        row.insert("가격".into(), json!(price));
        row.insert("쇼핑몰".into(), raw_field(product, "mallName", json!("")));
        row.insert("카테고리".into(), json!(categories.join(" / ")));
        row.insert("브랜드".into(), raw_field(product, "brand", json!("")));
        row.insert("제조사".into(), raw_field(product, "maker", json!("")));
        row.insert("평점".into(), raw_field(product, "score", json!(0)));
        row.insert("리뷰수".into(), raw_field(product, "reviewCount", json!(0)));
        row.insert("배송비".into(), raw_field(product, "deliveryFee", json!(0)));
        // 판매몰 상품 주소(mallProductUrl) 우선 · pcUrl 이 광고·중계 주소면 버리고 상품명 검색 주소로 둔다
        let text_of = |key: &str| product.get(key).and_then(Value::as_str).unwrap_or_default();
        row.insert("링크".into(), json!(market_link(&[text_of("mallProductUrl"), text_of("pcUrl")], py_strip(&title))));
        row.insert("이미지".into(), raw_field(product, "imageUrl", json!("")));
        out.push(row);
    }
    Ok(ProductsOutcome::Appended(products.len()))
}

fn fetch_api_page(session: &mut Session, keyword: &str, page: u32, out: &mut Vec<RawRow>) -> Result<ProductsOutcome, HttpError> {
    session.update_headers(&anti_block_headers(SHOPPING_REFERER));
    let page_text = page.to_string();
    let url = build_url(
        SEARCH_API,
        &[
            ("sort", "rel"),
            ("pagingIndex", &page_text),
            ("pagingSize", "40"),
            ("viewType", "list"),
            ("productSet", "total"),
            ("query", keyword),
            ("frm", "NVSHATC"),
            ("ajax", "true"),
        ],
    );
    let response = session.get(&url, None, 15)?;
    response.raise_for_status()?;
    let payload = response.json()?;
    append_api_products(&payload, out).map_err(page_error)
}

/// 네이버 수집 결과 — 어느 경로에서 읽었는지와 중간 실패를 함께 넘긴다.
#[derive(Debug, Clone, PartialEq)]
pub struct NaverRows {
    pub rows: Vec<RawRow>,
    /// 쇼핑 검색 API 가 0건이라 통합검색 가격 카드로 채운 표본인지 (쇼핑몰·배송비 정보가 빈약하다).
    pub integrated_fallback: bool,
    /// 결과는 있지만 도중에 실패한 사유 (시도 기록의 reason 으로 나간다).
    pub warning: Option<String>,
}

/// API 페이지에서 행을 얻었을 때 — 실패한 페이지가 있으면 사유로 남긴다.
pub fn api_result(rows: Vec<RawRow>, api_errors: &[String]) -> NaverRows {
    let warning = (!api_errors.is_empty()).then(|| format!("쇼핑 검색 API 일부 실패: {}", api_errors.join(" / ")));
    NaverRows { rows, integrated_fallback: false, warning }
}

/// API 가 0건이라 통합검색 폴백까지 간 결과. 0건인데 오류가 있었으면 그 오류로 실패시킨다
/// (Python 은 여기서 오류를 stderr 에만 남기고 "결과 없음" 으로 바꿨다).
pub fn fallback_result(api_errors: &[String], fallback: Result<Vec<RawRow>, String>) -> Result<NaverRows, String> {
    let api_part = if api_errors.is_empty() {
        "쇼핑 검색 API 결과 없음".to_string()
    } else {
        format!("쇼핑 검색 API 실패: {}", api_errors.join(" / "))
    };
    match fallback {
        Ok(rows) if !rows.is_empty() => Ok(NaverRows {
            rows,
            integrated_fallback: true,
            warning: Some(format!("통합검색 가격 카드 폴백 표본 — {api_part}")),
        }),
        Ok(rows) if api_errors.is_empty() => Ok(NaverRows { rows, integrated_fallback: true, warning: None }),
        Ok(_) => Err(format!("{api_part}; 통합검색 폴백: 가격 카드 0건")),
        Err(error) => Err(format!("{api_part}; 통합검색 폴백 실패: {error}")),
    }
}

/// `NaverShopCrawler().search(keyword, max_pages)`
pub fn search(keyword: &str, max_pages: u32) -> Result<NaverRows, String> {
    let mut session = Session::new()?;
    let mut all_items = Vec::new();
    let mut api_errors = Vec::new();
    for page in 1..=max_pages {
        match fetch_api_page(&mut session, keyword, page, &mut all_items) {
            Ok(ProductsOutcome::Empty) => {
                eprintln!("  [네이버] 페이지 {page}: 결과 없음");
                break;
            }
            Ok(ProductsOutcome::Appended(count)) => {
                eprintln!("  ✅ [네이버] 페이지 {page}: {count}개");
                human_delay(2.0, 4.0);
            }
            Err(error) => {
                eprintln!("  ❌ [네이버] 페이지 {page}: {error}");
                api_errors.push(format!("페이지 {page}: {error}"));
                if matches!(error.status_code(), Some(401 | 403 | 418 | 429)) {
                    break;
                }
                human_delay(3.0, 5.0);
            }
        }
    }
    if !all_items.is_empty() {
        return Ok(api_result(all_items, &api_errors));
    }
    // 쇼핑 내부 JSON 주소는 같은 IP에서도 418을 돌려줄 수 있다. 그때는 접근 가능한
    // 네이버 통합검색의 가격비교 카드만 읽어 최소 표본을 복구한다.
    let fallback = fetch_integrated(&mut session, keyword);
    match &fallback {
        Ok(rows) if !rows.is_empty() => eprintln!("  ✅ [네이버 통합검색 폴백]: {}개", rows.len()),
        Ok(_) => eprintln!("  ⚠️ [네이버 통합검색 폴백]: 가격 카드 0건"),
        Err(error) => eprintln!("  ❌ [네이버 통합검색 폴백]: {error}"),
    }
    fallback_result(&api_errors, fallback)
}

fn fetch_integrated(session: &mut Session, keyword: &str) -> Result<Vec<RawRow>, String> {
    session.update_headers(&anti_block_headers(SHOPPING_REFERER));
    let url = build_url(INTEGRATED_SEARCH, &[("query", keyword), ("where", "nexearch")]);
    let response = session.get(&url, None, 15)?;
    response.raise_for_status()?;
    parse_integrated(&response.text())
}

static LI: LazyLock<Selector> = LazyLock::new(|| Selector::parse("li").expect("li"));
static IMG_ALT: LazyLock<Selector> = LazyLock::new(|| Selector::parse("img[alt]").expect("img[alt]"));
static SPAN: LazyLock<Selector> = LazyLock::new(|| Selector::parse("span").expect("span"));
static A_HREF: LazyLock<Selector> = LazyLock::new(|| Selector::parse("a[href]").expect("a[href]"));
static DIGITS_COMMAS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9,]+$").expect("DIGITS_COMMAS"));
static SHIPPING_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"배송비\s*([0-9,]+)\s*원").expect("SHIPPING_RE"));
static RATING_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b([1-5]\.[0-9]{1,2})\s+([0-9,]+)\b").expect("RATING_RE"));

/// BeautifulSoup `_all_strings(strip)` — script/style/template 안 문자열과 주석은 제외.
pub fn soup_strings(element: ElementRef<'_>, strip: bool) -> Vec<String> {
    let mut strings = Vec::new();
    collect_strings(element, strip, &mut strings);
    strings
}

fn collect_strings(element: ElementRef<'_>, strip: bool, out: &mut Vec<String>) {
    for child in element.children() {
        match child.value() {
            Node::Text(value) => {
                let raw: &str = value;
                let piece = if strip { py_strip(raw) } else { raw };
                if !piece.is_empty() {
                    out.push(piece.to_string());
                }
            }
            Node::Element(inner) => {
                if matches!(inner.name(), "script" | "style" | "template") {
                    continue;
                }
                if let Some(child_element) = ElementRef::wrap(child) {
                    collect_strings(child_element, strip, out);
                }
            }
            _ => {}
        }
    }
}

/// BeautifulSoup `get_text(separator, strip=True)`.
pub fn soup_text(element: ElementRef<'_>, separator: &str) -> String {
    soup_strings(element, true).join(separator)
}

/// `BeautifulSoup(alt, "lxml").get_text(" ", strip=True)` — alt 안의 태그·엔티티를 한 번 더 푼다.
fn reparse_text(fragment: &str) -> String {
    let parsed = Html::parse_fragment(fragment);
    soup_text(parsed.root_element(), " ")
}

fn next_element_sibling(element: ElementRef<'_>) -> Option<ElementRef<'_>> {
    element.next_siblings().find_map(ElementRef::wrap)
}

fn int_digits(value: &str) -> Result<i64, String> {
    py_int(&value.replace(',', ""))
}

/// `NaverShopCrawler._search_integrated` 의 HTML 파싱부.
pub fn parse_integrated(html: &str) -> Result<Vec<RawRow>, String> {
    let document = Html::parse_document(html);
    let mut items = Vec::new();
    let mut seen: Vec<(String, i64)> = Vec::new();
    for card in document.select(&LI) {
        let Some(image_el) = card.select(&IMG_ALT).next() else {
            continue;
        };
        let title = reparse_text(image_el.value().attr("alt").unwrap_or_default());
        if title.is_empty() {
            continue;
        }

        let mut prices = Vec::new();
        for span in card.select(&SPAN) {
            let value = soup_text(span, "");
            if !DIGITS_COMMAS.is_match(&value) {
                continue;
            }
            let Some(sibling) = next_element_sibling(span) else {
                continue;
            };
            if soup_text(sibling, "") != "원" {
                continue;
            }
            let context = span
                .parent()
                .and_then(ElementRef::wrap)
                .map(|parent| soup_text(parent, " "))
                .unwrap_or_default();
            if ["배송비", "포인트", "적립"].iter().any(|word| context.contains(word)) {
                continue;
            }
            let parsed = int_digits(&value)?;
            if parsed > 0 {
                prices.push(parsed);
            }
        }
        let Some(min_price) = prices.iter().copied().min() else {
            continue;
        };

        let parent_link = image_el
            .ancestors()
            .filter_map(ElementRef::wrap)
            .find(|ancestor| ancestor.value().name() == "a" && ancestor.value().attr("href").is_some());
        let link_el = parent_link.or_else(|| {
            card.select(&A_HREF).find(|anchor| soup_text(*anchor, " ").contains(title.as_str()))
        });
        let href = link_el.and_then(|anchor| anchor.value().attr("href")).unwrap_or_default();
        // 가격 카드의 링크는 대부분 광고 클릭·중계 주소다 — 그러면 상품명 검색 주소로 둔다(판매몰 주소는 그대로)
        let link = market_link(&[href], &title);
        let image = [image_el.value().attr("src"), image_el.value().attr("data-src")]
            .into_iter()
            .flatten()
            .find(|value| !value.is_empty())
            .unwrap_or_default()
            .to_string();
        let card_text = soup_text(card, " ");
        let shipping = if card_text.contains("배송비 무료") {
            json!(0)
        } else {
            match SHIPPING_RE.captures(&card_text) {
                Some(found) => json!(int_digits(&found[1])?),
                None => Value::Null,
            }
        };
        let (rating, reviews) = match RATING_RE.captures(&card_text) {
            Some(found) => (
                json!(found[1].parse::<f64>().map_err(|error| error.to_string())?),
                json!(int_digits(&found[2])?),
            ),
            None => (json!(0), json!(0)),
        };
        let key = (title.clone(), min_price);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        let mut row = RawRow::new();
        row.insert("플랫폼".into(), json!("네이버"));
        row.insert("상품명".into(), json!(title));
        row.insert("가격".into(), json!(min_price));
        row.insert("쇼핑몰".into(), json!(""));
        row.insert("카테고리".into(), json!(""));
        row.insert("브랜드".into(), json!(""));
        row.insert("제조사".into(), json!(""));
        row.insert("평점".into(), rating);
        row.insert("리뷰수".into(), reviews);
        row.insert("배송비".into(), shipping);
        row.insert("링크".into(), json!(link));
        row.insert("이미지".into(), json!(image));
        items.push(row);
    }
    items.truncate(40);
    Ok(items)
}
