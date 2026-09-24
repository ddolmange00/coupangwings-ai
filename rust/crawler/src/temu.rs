//! temu.py `TemuCrawler` — 검색 결과를 스크롤하며 goods-item/product-item 카드를 읽는다.

use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::browser::{Browser, BrowserConfig, Engine};
use crate::http::human_delay;
use crate::normalize::RawRow;
use crate::pycompat::py_strip;

pub const LOGIN_MESSAGE: &str = "Temu가 검색 전에 로그인을 요구했습니다";
pub const CAPTCHA_MESSAGE: &str = "Temu가 CAPTCHA 또는 접근 확인을 요구했습니다";

pub const CONFIG: BrowserConfig = BrowserConfig {
    lang: "en-US",
    accept_language: "en-US,en;q=0.9",
    // stealth 우회 (temu.py 원문 그대로)
    init_script: r#"
                Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
                Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
                Object.defineProperty(navigator, 'platform', {get: () => 'Win32'});
                window.chrome = {runtime: {}};
            "#,
};

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Card {
    /// `div[class*='title'], h2, h3, span` 의 텍스트 (요소가 없으면 None).
    #[serde(rename = "nameEl")]
    pub name_el: Option<String>,
    /// 위 요소가 없을 때만 채우는 카드 전체 텍스트.
    #[serde(rename = "itemText")]
    pub item_text: Option<String>,
    /// `div[class*='price'], span[class*='price']` 의 텍스트 (없으면 None).
    pub price: Option<String>,
    pub link: String,
    pub image: String,
}

pub const EXTRACT_SCRIPT: &str = r#"
let items = Array.from(document.querySelectorAll("div[class*='goods-item'], div[class*='product-item']"));
if (!items.length) items = Array.from(document.querySelectorAll("a[href*='/goods.html']"));
return JSON.stringify(items.map((item) => {
  const one = (css) => item.querySelector(css);
  let el = one("div[class*='title'], h2, h3, span");
  const nameEl = el ? text(el) : null;
  const itemText = el ? null : text(item);
  const priceEl = one("div[class*='price'], span[class*='price']");
  let link = attr(item, "href");
  if (!link) { el = one("a"); link = el ? (attr(el, "href") || "") : ""; }
  el = one("img");
  const image = el ? (attr(el, "src") || attr(el, "data-src") || "") : "";
  return { nameEl, itemText, price: priceEl ? text(priceEl) : null, link, image };
}));
"#;

static PRICE_NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[0-9.]+").expect("PRICE_NUMBER"));

/// 로그인 페이지로 돌려보냈거나 CAPTCHA/접근 확인 문구가 있으면 그 사유.
pub fn gate_reason(title: &str, current_url: &str, page_source_head: &str) -> Option<&'static str> {
    if current_url.contains("/login.html") {
        return Some(LOGIN_MESSAGE);
    }
    let marker = format!("{title}\n{current_url}\n{page_source_head}").to_lowercase();
    ["captcha", "verify you are human", "access denied", "punish"]
        .iter()
        .any(|word| marker.contains(word))
        .then_some(CAPTCHA_MESSAGE)
}

pub fn currency_of(price_text: &str) -> &'static str {
    let upper = price_text.to_uppercase();
    if price_text.contains('₩') || price_text.contains('원') || upper.contains("KRW") {
        "KRW"
    } else if price_text.contains('¥') || upper.contains("CNY") {
        "CNY"
    } else {
        "USD"
    }
}

pub fn rows_from_cards(cards: &[Card]) -> Vec<RawRow> {
    let mut rows = Vec::new();
    for card in cards {
        let name = match (&card.name_el, &card.item_text) {
            (Some(text), _) => py_strip(text).to_string(),
            (None, Some(text)) if !text.is_empty() => text.split('\n').next().unwrap_or_default().to_string(),
            (None, _) => String::new(),
        };
        if name.is_empty() || name.chars().count() < 5 {
            continue;
        }
        let Some(price_text) = &card.price else {
            continue;
        };
        // temu.py: float 변환 실패는 `except: price = 0` 으로 그 카드를 건너뛴다.
        let price = match PRICE_NUMBER.find(price_text) {
            Some(found) => found.as_str().parse::<f64>().unwrap_or(0.0),
            None => 0.0,
        };
        if price == 0.0 {
            continue;
        }
        let currency = currency_of(price_text);
        let mut row = RawRow::new();
        row.insert("플랫폼".into(), json!("Temu"));
        row.insert("상품명".into(), json!(name));
        row.insert("가격".into(), json!(price));
        row.insert("통화".into(), json!(currency));
        row.insert("가격_USD".into(), if currency == "USD" { json!(price) } else { Value::Null });
        row.insert("링크".into(), json!(card.link));
        row.insert("이미지".into(), json!(card.image));
        rows.push(row);
    }
    rows
}

pub fn extract_cards(browser: &mut Browser) -> Result<Vec<Card>, String> {
    browser.extract(EXTRACT_SCRIPT)
}

fn crawl(browser: &mut Browser, keyword: &str, max_pages: u32) -> Result<Vec<RawRow>, String> {
    let url = format!("https://www.temu.com/search_result.html?search_key={keyword}");
    eprintln!("   [테무] 접속...");
    browser.navigate(&url)?;
    human_delay(6.0, 10.0);
    let title = browser.title()?;
    let current_url = browser.current_url()?;
    let head = browser.page_source_prefix(5000)?;
    if let Some(reason) = gate_reason(&title, &current_url, &head) {
        return Err(reason.to_string());
    }
    let mut all_items = Vec::new();
    for scroll in 0..max_pages {
        browser.evaluate("window.scrollBy(0, document.body.scrollHeight);")?;
        human_delay(4.0, 6.0);
        let cards = extract_cards(browser)?;
        all_items.extend(rows_from_cards(&cards));
        eprintln!("  ✅ [테무] 스크롤 {}: 누적 {}개", scroll + 1, all_items.len());
        human_delay(5.0, 8.0);
    }
    Ok(all_items)
}

/// `TemuCrawler(headless=True).search(keyword, max_pages)`
pub fn search(keyword: &str, max_pages: u32, engine: Engine) -> Result<Vec<RawRow>, String> {
    let mut browser = Browser::launch(engine, &CONFIG)?;
    crawl(&mut browser, keyword, max_pages).inspect_err(|error| eprintln!("  ❌ [테무] 오류: {error}"))
}
