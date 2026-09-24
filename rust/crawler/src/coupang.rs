//! coupang.py `CoupangCrawler` — 검색 결과 `li.search-product` 카드.

use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use crate::browser::{Browser, BrowserConfig, Engine};
use crate::http::human_delay;
use crate::normalize::RawRow;
use crate::pycompat::{py_int, py_strip};

pub const BLOCKED_MESSAGE: &str = "쿠팡이 현재 네트워크의 자동 검색 접근을 차단했습니다 (Access Denied)";
pub const CARD_SELECTOR: &str = "li.search-product";

pub const CONFIG: BrowserConfig = BrowserConfig {
    lang: "ko_KR",
    accept_language: "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
    // 봇 탐지 우회 (coupang.py 원문 그대로)
    init_script: r#"
                Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
                Object.defineProperty(navigator, 'plugins', {get: () => [1, 2, 3, 4, 5]});
                Object.defineProperty(navigator, 'languages', {get: () => ['ko-KR', 'ko']});
            "#,
};

/// 카드 하나에서 Selenium 으로 읽던 값. 필수 요소가 없으면 None(= NoSuchElement → 건너뜀).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Card {
    pub name: Option<String>,
    pub price: Option<String>,
    pub rating: Option<String>,
    pub review: Option<String>,
    pub discount: Option<String>,
    pub link: String,
    pub image: String,
}

pub const EXTRACT_SCRIPT: &str = r#"
const cards = Array.from(document.querySelectorAll("li.search-product"));
return JSON.stringify(cards.map((item) => {
  const read = (css) => { const el = item.querySelector(css); return el ? text(el) : null; };
  const linkEl = item.querySelector("a.search-product-link");
  const imageEl = item.querySelector("img.search-product-wrap-img");
  return {
    name: read("div.name"),
    price: read("strong.price-value"),
    rating: read("em.rating"),
    review: read("span.rating-total-count"),
    discount: read("span.discount-percentage"),
    link: linkEl ? (attr(linkEl, "href") || "") : "",
    image: imageEl ? (attr(imageEl, "data-img-src") || attr(imageEl, "src") || "") : "",
  };
}));
"#;

/// `"access denied" in title.lower() or "Access Denied" in page_source`
pub fn is_blocked(title: &str, page_source_has_access_denied: bool) -> bool {
    title.to_lowercase().contains("access denied") || page_source_has_access_denied
}

/// 카드 → 원시 행 (`int(price_text.replace(",", ""))` 실패 카드는 건너뜀).
pub fn rows_from_cards(cards: &[Card]) -> Vec<RawRow> {
    let mut rows = Vec::new();
    for card in cards {
        let (Some(name), Some(price_text)) = (&card.name, &card.price) else {
            continue;
        };
        let Ok(price) = py_int(&price_text.replace(',', "")) else {
            continue;
        };
        let review = card
            .review
            .as_deref()
            .map(|value| value.trim_matches(|c| c == '(' || c == ')'))
            .unwrap_or_default();
        let mut row = RawRow::new();
        row.insert("플랫폼".into(), json!("쿠팡"));
        row.insert("상품명".into(), json!(py_strip(name)));
        row.insert("가격".into(), json!(price));
        row.insert("평점".into(), json!(card.rating.clone().unwrap_or_default()));
        row.insert("리뷰수".into(), json!(review));
        row.insert("할인율".into(), json!(card.discount.clone().unwrap_or_default()));
        row.insert("링크".into(), json!(card.link));
        row.insert("이미지".into(), json!(card.image));
        rows.push(row);
    }
    rows
}

/// 현재 페이지의 카드를 읽는다 (테스트에서 픽스처 페이지에도 쓴다).
pub fn extract_cards(browser: &mut Browser) -> Result<Vec<Card>, String> {
    browser.extract(EXTRACT_SCRIPT)
}

/// `CoupangCrawler(headless=True).search(keyword, max_pages)`
pub fn search(keyword: &str, max_pages: u32, engine: Engine) -> Result<Vec<RawRow>, String> {
    let mut browser = Browser::launch(engine, &CONFIG)?;
    let mut all_items = Vec::new();
    for page in 1..=max_pages {
        let url = format!("https://www.coupang.com/np/search?component=&q={keyword}&page={page}");
        eprintln!("   [쿠팡] 페이지 {page} 접속...");
        browser.navigate(&url)?;
        human_delay(4.0, 6.0);
        let title = browser.title()?;
        if is_blocked(&title, browser.page_source_contains("Access Denied")?) {
            return Err(BLOCKED_MESSAGE.to_string());
        }
        // driver.implicitly_wait(10) 뒤 find_elements — 카드가 나타날 때까지 최대 10초.
        let count = browser.wait_for_count(CARD_SELECTOR, Duration::from_secs(10))?;
        if count == 0 {
            eprintln!("  ⚠️ [쿠팡] 페이지 {page}: 결과 없음");
            break;
        }
        let cards = extract_cards(&mut browser)?;
        all_items.extend(rows_from_cards(&cards));
        eprintln!("  ✅ [쿠팡] 페이지 {page}: {}개", cards.len());
        human_delay(4.0, 7.0);
    }
    Ok(all_items)
}
