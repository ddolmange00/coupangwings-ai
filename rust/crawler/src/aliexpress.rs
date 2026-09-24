//! aliexpress.py `AliExpressCrawler` — 갤러리 카드 → product-card → `/item/` 링크 카드 순 선택자.

use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::browser::{Browser, BrowserConfig, Engine};
use crate::http::human_delay;
use crate::normalize::RawRow;
use crate::pycompat::py_strip;

pub const CAPTCHA_MESSAGE: &str = "AliExpress가 슬라이더 인증을 요구했습니다";

pub const CONFIG: BrowserConfig = BrowserConfig {
    lang: "en-US",
    accept_language: "en-US,en;q=0.9",
    init_script: r#"
                Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
            "#,
};

/// 카드 하나에서 Selenium 으로 읽던 값.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Card {
    /// 상품명 후보 (h3.product-title → a[class*='title'] → div[title], img[alt]); 셋 다 없으면 None.
    pub name: Option<String>,
    /// `div.product-price span` 의 텍스트 (없으면 None).
    #[serde(rename = "priceSpan")]
    pub price_span: Option<String>,
    /// `div[class*='price-sale']` → 없으면 `div[class*='price']` 의 텍스트 (없으면 None).
    /// 두 선택자를 쉼표로 묶으면 문서 순서상 먼저인 바깥 `us--price` 칸(할인율 "-78%"·정가 포함)이 잡혀
    /// 최저가가 78 이 된다(2026-09-24 데스크톱 페이지 실측 — Python 원본도 같은 결함).
    #[serde(rename = "priceDiv")]
    pub price_div: Option<String>,
    pub orders: String,
    pub rating: String,
    pub link: String,
    pub image: String,
}

pub const EXTRACT_SCRIPT: &str = r#"
let items = Array.from(document.querySelectorAll("div.search-item-card-wrapper-gallery"));
if (!items.length) items = Array.from(document.querySelectorAll("div[class*='product-card']"));
if (!items.length) items = Array.from(document.querySelectorAll("a[href*='/item/']"));
return JSON.stringify(items.map((item) => {
  const one = (css) => item.querySelector(css);
  let el;
  let name = null;
  if ((el = one("h3.product-title"))) name = text(el);
  else if ((el = one("a[class*='title']"))) name = text(el);
  else if ((el = one("div[title], img[alt]"))) name = attr(el, "title") || attr(el, "alt") || text(el) || "";
  const priceSpan = one("div.product-price span");
  const priceDiv = one("div[class*='price-sale']") || one("div[class*='price']");
  let orders = "";
  if ((el = one("span.product-review-count"))) orders = text(el);
  else if ((el = one("span[class*='trade']"))) orders = text(el);
  let rating = "";
  if ((el = one("div.product-rating"))) rating = attr(el, "aria-label") || "";
  else if ((el = one("span[class*='starRating']"))) rating = text(el);
  let link = attr(item, "href");
  if (!link) { el = one("a.product-card, a"); link = el ? (attr(el, "href") || "") : ""; }
  el = one("img");
  const image = el ? (attr(el, "src") || attr(el, "data-src") || "") : "";
  return {
    name,
    priceSpan: priceSpan ? text(priceSpan) : null,
    priceDiv: priceDiv ? text(priceDiv) : null,
    orders, rating, link, image,
  };
}));
"#;

static PRICE_VALUE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[0-9,]+(?:\.[0-9]+)?").expect("PRICE_VALUE"));

/// `[float(v.replace(",", "")) for v in re.findall(...)]` — 하나라도 float 변환에 실패하면 Err.
fn price_range(price_text: &str) -> Result<(f64, Option<f64>), ()> {
    let values = PRICE_VALUE
        .find_iter(price_text)
        .map(|found| found.as_str().replace(',', "").parse::<f64>().map_err(|_| ()))
        .collect::<Result<Vec<f64>, ()>>()?;
    let price = values.first().copied().unwrap_or(0.0);
    let price_max = if values.len() > 1 { values.last().copied() } else { None };
    Ok((price, price_max))
}

/// 가격 문자열의 통화 기호.
pub fn currency_of(price_text: &str) -> &'static str {
    let upper = price_text.to_uppercase();
    if price_text.contains('₩') || upper.contains("KRW") {
        "KRW"
    } else if price_text.contains('¥') || upper.contains("CNY") {
        "CNY"
    } else {
        "USD"
    }
}

/// `"captcha"` 또는 `"punish"` 가 제목·URL 에 있으면 슬라이더 인증 관문.
pub fn is_captcha(title: &str, current_url: &str) -> bool {
    let marker = format!("{title}\n{current_url}").to_lowercase();
    marker.contains("captcha") || marker.contains("punish")
}

pub fn rows_from_cards(cards: &[Card]) -> Vec<RawRow> {
    let mut rows = Vec::new();
    for card in cards {
        let Some(raw_name) = &card.name else {
            continue;
        };
        let name = py_strip(raw_name);
        // 1차 선택자 값이 없거나 숫자 변환에 실패하면 2차 선택자, 그것도 안 되면 0.
        let mut price_text = String::new();
        let primary = match &card.price_span {
            Some(text) => {
                price_text = text.clone();
                price_range(text)
            }
            None => Err(()),
        };
        let (price, price_max) = match primary {
            Ok(range) => range,
            Err(()) => match &card.price_div {
                Some(text) => {
                    price_text = text.clone();
                    price_range(text).unwrap_or((0.0, None))
                }
                None => (0.0, None),
            },
        };
        let currency = currency_of(&price_text);
        if price == 0.0 || name.is_empty() {
            continue;
        }
        let usd = |value: Option<f64>| if currency == "USD" { json!(value) } else { Value::Null };
        let mut row = RawRow::new();
        row.insert("플랫폼".into(), json!("AliExpress"));
        row.insert("상품명".into(), json!(name));
        row.insert("가격".into(), json!(price));
        row.insert("가격_최대".into(), json!(price_max));
        row.insert("통화".into(), json!(currency));
        row.insert("가격_USD".into(), usd(Some(price)));
        row.insert("가격_USD_최대".into(), usd(price_max));
        row.insert("주문수".into(), json!(card.orders));
        row.insert("평점".into(), json!(card.rating));
        row.insert("링크".into(), json!(card.link));
        row.insert("이미지".into(), json!(card.image));
        rows.push(row);
    }
    rows
}

pub fn extract_cards(browser: &mut Browser) -> Result<Vec<Card>, String> {
    browser.extract(EXTRACT_SCRIPT)
}

/// `AliExpressCrawler(headless=True).search(keyword, max_pages)`
pub fn search(keyword: &str, max_pages: u32, engine: Engine) -> Result<Vec<RawRow>, String> {
    let mut browser = Browser::launch(engine, &CONFIG)?;
    let mut all_items = Vec::new();
    for page in 1..=max_pages {
        let url = format!("https://www.aliexpress.com/wholesale?SearchText={keyword}&page={page}");
        eprintln!("   [알리] 페이지 {page}...");
        browser.navigate(&url)?;
        human_delay(5.0, 8.0);
        let title = browser.title()?;
        let current_url = browser.current_url()?;
        if is_captcha(&title, &current_url) {
            return Err(CAPTCHA_MESSAGE.to_string());
        }
        let cards = extract_cards(&mut browser)?;
        if cards.is_empty() {
            eprintln!("  ⚠️ [알리] 페이지 {page}: 결과 없음");
            break;
        }
        all_items.extend(rows_from_cards(&cards));
        eprintln!("  ✅ [알리] 페이지 {page}: {}개", cards.len());
        human_delay(4.0, 6.0);
    }
    Ok(all_items)
}
