//! extended_crawler.py `ExtendedDataCrawler` + runner.py `extended_data()` — `--extended` 추가 통계.
//!
//! pandas/numpy 계산 규칙을 그대로 따른다: 합계는 numpy pairwise 합(0 초기값), 평균 = 합/개수,
//! 중위값 = 가운데 두 값 평균, 표준편차 = 2-pass 표본(ddof=1), 분위수 = numpy linear 보간,
//! 소수 반올림 = numpy round, 정수화 = `int()` 절삭. 셀러 동점 순서는 첫 등장 순이다.
//!
//! Python 에서 고친 점: 통합검색 폴백 표본이면 판매자·배송 통계를 0 대신 `{"error": 사유}` 로 낸다
//! (소비자는 숫자가 아니면 "—"). 관련검색어 조회 실패는 `relatedKeywordsError` 로 남긴다.
//! `newProductVelocity` 는 app/api/multi-source/route.ts 가 DB 값으로 덮어쓰므로 내지 않는다.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value, json};

use crate::http::{Session, anti_block_headers, requote_uri};
use crate::normalize::{RawRow, analytics_rows};
use crate::pycompat::{guard, np_round, py_int, py_int_from_float, py_str, py_strip, thousands};

/// `pd.DataFrame(rows)` 뒤 `dataframe_for_extended()` 를 거친 열들.
pub struct Frame {
    pub len: usize,
    pub price: Option<Vec<f64>>,
    pub rating: Option<Vec<f64>>,
    pub reviews: Option<Vec<f64>>,
    pub shipping: Option<Vec<f64>>,
    /// `쇼핑몰` 원값 (없는 칸은 Null).
    pub mall: Option<Vec<Value>>,
}

/// `pd.to_numeric(errors="coerce").fillna(0)` 의 한 칸.
fn coerce_number(value: Option<&Value>) -> f64 {
    let parsed = match value {
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
        Some(Value::String(text)) => py_strip(text).parse::<f64>().unwrap_or(f64::NAN),
        _ => f64::NAN,
    };
    if parsed.is_nan() { 0.0 } else { parsed }
}

impl Frame {
    pub fn from_rows(rows: &[RawRow]) -> Frame {
        let has = |key: &str| rows.iter().any(|row| row.contains_key(key));
        let numeric = |key: &str| has(key).then(|| rows.iter().map(|row| coerce_number(row.get(key))).collect());
        Frame {
            len: rows.len(),
            price: numeric("가격"),
            rating: numeric("평점"),
            reviews: numeric("리뷰수"),
            shipping: numeric("배송비"),
            mall: has("쇼핑몰").then(|| rows.iter().map(|row| row.get("쇼핑몰").cloned().unwrap_or(Value::Null)).collect()),
        }
    }

    fn is_empty(&self) -> bool {
        self.len == 0
    }
}

/// numpy `pairwise_sum` (float64, 0 초기값) — `ndarray.sum()` 과 비트 단위로 같다.
pub fn pairwise_sum(values: &[f64]) -> f64 {
    let count = values.len();
    if count < 8 {
        let mut total = 0.0;
        for value in values {
            total += value;
        }
        return total;
    }
    if count <= 128 {
        let mut partial = [0.0f64; 8];
        partial.copy_from_slice(&values[..8]);
        let mut index = 8;
        while index < count - (count % 8) {
            for lane in 0..8 {
                partial[lane] += values[index + lane];
            }
            index += 8;
        }
        let mut total = ((partial[0] + partial[1]) + (partial[2] + partial[3]))
            + ((partial[4] + partial[5]) + (partial[6] + partial[7]));
        while index < count {
            total += values[index];
            index += 1;
        }
        return total;
    }
    let mut half = count / 2;
    half -= half % 8;
    pairwise_sum(&values[..half]) + pairwise_sum(&values[half..])
}

pub fn mean(values: &[f64]) -> f64 {
    pairwise_sum(values) / values.len() as f64
}

fn sorted(values: &[f64]) -> Vec<f64> {
    let mut copy = values.to_vec();
    copy.sort_by(f64::total_cmp);
    copy
}

pub fn median(values: &[f64]) -> f64 {
    let ordered = sorted(values);
    let middle = ordered.len() / 2;
    if ordered.len() % 2 == 1 {
        ordered[middle]
    } else {
        (ordered[middle - 1] + ordered[middle]) / 2.0
    }
}

/// pandas `std()` (ddof=1, 2-pass). 표본이 1개 이하면 NaN.
pub fn sample_std(values: &[f64]) -> f64 {
    if values.len() <= 1 {
        return f64::NAN;
    }
    let average = pairwise_sum(values) / values.len() as f64;
    let squares: Vec<f64> = values.iter().map(|value| (average - value) * (average - value)).collect();
    (pairwise_sum(&squares) / (values.len() - 1) as f64).sqrt()
}

/// numpy `percentile(method="linear")` — 가상 인덱스 (n-1)q, `_lerp` 의 t≥0.5 분기까지 같다.
pub fn quantile(values: &[f64], q: f64) -> f64 {
    let ordered = sorted(values);
    let last = ordered.len() - 1;
    let virtual_index = last as f64 * q;
    if virtual_index >= last as f64 {
        return ordered[last];
    }
    let previous = virtual_index.floor();
    let gamma = virtual_index - previous;
    let low = ordered[previous as usize];
    let high = ordered[previous as usize + 1];
    let diff = high - low;
    if gamma >= 0.5 { high - diff * (1.0 - gamma) } else { low + diff * gamma }
}

fn min_of(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::INFINITY, f64::min)
}

fn max_of(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::NEG_INFINITY, f64::max)
}

fn count_where(values: &[f64], predicate: impl Fn(f64) -> bool) -> i64 {
    values.iter().filter(|value| predicate(**value)).count() as i64
}

/// `get_price_distribution(df)`
pub fn price_distribution(frame: &Frame) -> Result<Value, String> {
    let Some(prices) = frame.price.as_deref().filter(|_| !frame.is_empty()) else {
        return Ok(json!({}));
    };
    Ok(json!({
        "최저가": py_int_from_float(min_of(prices))?,
        "최고가": py_int_from_float(max_of(prices))?,
        "평균가": py_int_from_float(mean(prices))?,
        "중위값": py_int_from_float(median(prices))?,
        "표준편차": py_int_from_float(sample_std(prices))?,
        "가격대_분포": {
            "1만원 이하": count_where(prices, |p| p <= 10000.0),
            "1~3만원": count_where(prices, |p| p > 10000.0 && p <= 30000.0),
            "3~5만원": count_where(prices, |p| p > 30000.0 && p <= 50000.0),
            "5~10만원": count_where(prices, |p| p > 50000.0 && p <= 100000.0),
            "10만원 이상": count_where(prices, |p| p > 100000.0),
        },
        "가격_집중도": {
            "25%": py_int_from_float(quantile(prices, 0.25))?,
            "50%": py_int_from_float(quantile(prices, 0.50))?,
            "75%": py_int_from_float(quantile(prices, 0.75))?,
        },
    }))
}

/// `get_rating_stats(df)`
pub fn rating_stats(frame: &Frame) -> Result<Value, String> {
    let mut result = Map::new();
    if frame.is_empty() {
        return Ok(Value::Object(result));
    }
    if let Some(all) = &frame.rating {
        let ratings: Vec<f64> = all.iter().copied().filter(|value| *value > 0.0).collect();
        if !ratings.is_empty() {
            result.insert("평점_평균".into(), json!(np_round(mean(&ratings), 2)));
            result.insert("평점_중위값".into(), json!(np_round(median(&ratings), 2)));
            result.insert(
                "평점_분포".into(),
                json!({
                    "5점": count_where(&ratings, |r| r >= 4.8),
                    "4점대": count_where(&ratings, |r| (4.0..4.8).contains(&r)),
                    "3점 이하": count_where(&ratings, |r| r < 4.0),
                }),
            );
        }
    }
    if let Some(all) = &frame.reviews {
        let reviews: Vec<f64> = all.iter().copied().filter(|value| *value > 0.0).collect();
        if !reviews.is_empty() {
            result.insert("리뷰_평균".into(), json!(py_int_from_float(mean(&reviews))?));
            result.insert("리뷰_중위값".into(), json!(py_int_from_float(median(&reviews))?));
            result.insert("리뷰_합계".into(), json!(py_int_from_float(pairwise_sum(&reviews))?));
            result.insert("리뷰_최대".into(), json!(py_int_from_float(max_of(&reviews))?));
            result.insert(
                "리뷰_분포".into(),
                json!({
                    "리뷰 없음": count_where(all, |r| r == 0.0),
                    "1~100개": count_where(all, |r| r > 0.0 && r <= 100.0),
                    "100~1000개": count_where(all, |r| r > 100.0 && r <= 1000.0),
                    "1000개 이상": count_where(all, |r| r > 1000.0),
                }),
            );
        }
    }
    Ok(Value::Object(result))
}

/// `get_shipping_info(df)`
pub fn shipping_info(frame: &Frame) -> Result<Value, String> {
    if frame.is_empty() {
        return Ok(json!({}));
    }
    let mut result = Map::new();
    result.insert("무료배송_비율".into(), json!(0));
    result.insert("평균배송비".into(), json!(0));
    if let Some(shipping) = &frame.shipping {
        let free = count_where(shipping, |fee| fee == 0.0);
        result.insert("무료배송_비율".into(), json!(np_round(free as f64 / frame.len as f64 * 100.0, 1)));
        let paid: Vec<f64> = shipping.iter().copied().filter(|fee| *fee > 0.0).collect();
        let average = if paid.is_empty() { 0 } else { py_int_from_float(mean(&paid))? };
        result.insert("평균배송비".into(), json!(average));
        result.insert("최대배송비".into(), json!(py_int_from_float(max_of(shipping))?));
    }
    Ok(Value::Object(result))
}

/// `get_seller_stats(df)`
pub fn seller_stats(frame: &Frame) -> Result<Value, String> {
    let Some(malls) = frame.mall.as_deref().filter(|_| !frame.is_empty()) else {
        return Ok(json!({}));
    };
    // value_counts(): 개수 내림차순, 동점은 첫 등장 순.
    let mut counts: Vec<(String, i64)> = Vec::new();
    for value in malls {
        let name = match value {
            Value::Null => String::new(),
            other => py_strip(&py_str(other)).to_string(),
        };
        if name.is_empty() {
            continue;
        }
        match counts.iter_mut().find(|(existing, _)| *existing == name) {
            Some(entry) => entry.1 += 1,
            None => counts.push((name, 1)),
        }
    }
    if counts.is_empty() {
        return Ok(json!({ "총_셀러수": 0, "상위_셀러": {}, "셀러당_평균상품수": 0, "독점도(Top10)": 0 }));
    }
    counts.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    let top: Vec<&(String, i64)> = counts.iter().take(10).collect();
    let mut top_map = Map::new();
    for (name, count) in &top {
        top_map.insert(name.clone(), json!(count));
    }
    let values: Vec<f64> = counts.iter().map(|(_, count)| *count as f64).collect();
    let total: i64 = counts.iter().map(|(_, count)| count).sum();
    let top_total: i64 = top.iter().map(|(_, count)| count).sum();
    Ok(json!({
        "총_셀러수": counts.len(),
        "상위_셀러": top_map,
        "셀러당_평균상품수": np_round(mean(&values), 1),
        "독점도(Top10)": np_round(top_total as f64 / total as f64 * 100.0, 1),
    }))
}

/// `get_category_overview(df)`
pub fn category_overview(frame: &Frame) -> Result<Value, String> {
    if frame.is_empty() {
        return Ok(json!({}));
    }
    let average_price = match &frame.price {
        Some(prices) => json!(py_int_from_float(mean(prices))?),
        None => json!(0),
    };
    let price_range = match &frame.price {
        Some(prices) => json!(format!(
            "{}원 ~ {}원",
            thousands(py_int_from_float(min_of(prices))?),
            thousands(py_int_from_float(max_of(prices))?)
        )),
        None => json!("N/A"),
    };
    let average_rating = match &frame.rating {
        Some(ratings) => json!(np_round(mean(ratings), 2)),
        None => json!(0),
    };
    let total_reviews = match &frame.reviews {
        Some(reviews) => json!(py_int_from_float(pairwise_sum(reviews))?),
        None => json!(0),
    };
    let sellers = match &frame.mall {
        Some(malls) => {
            let distinct: HashSet<String> =
                malls.iter().filter(|value| !value.is_null()).map(Value::to_string).collect();
            json!(distinct.len())
        }
        None => json!(0),
    };
    Ok(json!({
        "총_상품수": frame.len,
        "평균_가격": average_price,
        "가격_범위": price_range,
        "평균_평점": average_rating,
        "총_리뷰수": total_reviews,
        "셀러_수": sellers,
    }))
}

static TOTAL_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"총\s*([0-9,]+)\s*건").expect("TOTAL_RE"));
static SHOPPING_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"쇼핑.*?([0-9,]+)\s*개").expect("SHOPPING_RE"));
static BLOG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"블로그.*?([0-9,]+)\s*개").expect("BLOG_RE"));
static CAFE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"카페.*?([0-9,]+)\s*개").expect("CAFE_RE"));
static RELATED_AREA_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"data-area="related".*?>([\w\s가-힣]+)</a>"#).expect("RELATED_AREA_RE"));
static PRODUCT_COUNT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"([0-9,]+)개의 상품").expect("PRODUCT_COUNT_RE"));
static CATEGORY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r">([^<]+)\s*\(([0-9,]+)\)<").expect("CATEGORY_RE"));
static RELATED_LINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"data-area="related"[^>]*>([^<]+)</a>"#).expect("RELATED_LINK_RE"));
static RELATED_CLASS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"class="related_srch"[^>]*>([^<]+)<"#).expect("RELATED_CLASS_RE"));

/// 통합검색 HTML 에서 검색결과 수·관련검색어를 읽는 부분 (`get_naver_search_volume` 의 파싱).
pub fn parse_search_volume(html: &str, result: &mut Map<String, Value>) -> Result<(), String> {
    let without_commas = html.replace(',', "");
    for (pattern, key) in [
        (&*TOTAL_RE, "전체_검색결과"),
        (&*SHOPPING_RE, "쇼핑_검색결과"),
        (&*BLOG_RE, "블로그_검색결과"),
        (&*CAFE_RE, "카페_검색결과"),
    ] {
        if let Some(found) = pattern.captures(&without_commas) {
            result.insert(key.into(), json!(py_int(&found[1])?));
        }
    }
    let related: Vec<String> = RELATED_AREA_RE
        .captures_iter(html)
        .take(10)
        .map(|found| found[1].to_string())
        .collect();
    result.insert("관련검색어".into(), json!(related));
    Ok(())
}

/// 추가 통계가 읽는 네이버 페이지 요청 한 건.
#[derive(Debug, Clone, PartialEq)]
pub struct PageRequest {
    pub url: String,
    pub referer: &'static str,
    /// `raise_for_status()` 를 부르는지 (관련검색어 조회는 부르지 않는다).
    pub raise_for_status: bool,
}

/// 페이지 본문을 가져오는 함수 — 운영은 [`Session`], 테스트는 픽스처.
pub type Fetch<'a> = dyn FnMut(&PageRequest) -> Result<String, String> + 'a;

/// `get_naver_search_volume(keyword)` — 실패는 `오류` 키에 남긴다.
///
/// 🔴 extended_crawler.py 주석 그대로: 이 값은 실제 상품수가 아니라 잡음을 물어 대개 1·0 이
///    나온다. 소비 측(MultiSourceSourcing.tsx searchCount)이 1 이하를 미확인으로 돌린다.
pub fn search_volume(fetch: &mut Fetch<'_>, keyword: &str) -> Value {
    let mut result = Map::new();
    result.insert("키워드".into(), json!(keyword));
    result.insert("전체_검색결과".into(), json!(0));
    result.insert("쇼핑_검색결과".into(), json!(0));
    result.insert("블로그_검색결과".into(), json!(0));
    result.insert("카페_검색결과".into(), json!(0));
    result.insert("관련검색어".into(), json!([]));
    let request = PageRequest {
        url: requote_uri(&format!("https://search.naver.com/search.naver?query={keyword}&where=nexearch")),
        referer: "https://www.naver.com/",
        raise_for_status: true,
    };
    if let Err(error) = fetch(&request).and_then(|html| parse_search_volume(&html, &mut result)) {
        eprintln!("  ⚠️ 검색량 오류: {error}");
        result.insert("오류".into(), json!(error));
    }
    Value::Object(result)
}

/// 쇼핑 검색 HTML 의 총 상품수·카테고리별 수 (`get_category_count` 의 파싱).
pub fn parse_category_count(html: &str, result: &mut Map<String, Value>) -> Result<(), String> {
    if let Some(found) = PRODUCT_COUNT_RE.captures(&html.replace(',', "")) {
        result.insert("전체_상품수".into(), json!(py_int(&found[1])?));
    }
    let mut categories = Vec::new();
    for found in CATEGORY_RE.captures_iter(html).take(20) {
        categories.push(json!({
            "카테고리": py_strip(&found[1]),
            "상품수": py_int(&found[2].replace(',', ""))?,
        }));
    }
    result.insert("카테고리별".into(), json!(categories));
    Ok(())
}

/// `get_category_count(keyword)`
pub fn category_count(fetch: &mut Fetch<'_>, keyword: &str) -> Value {
    let mut result = Map::new();
    result.insert("키워드".into(), json!(keyword));
    result.insert("전체_상품수".into(), json!(0));
    result.insert("카테고리별".into(), json!([]));
    let request = PageRequest {
        url: requote_uri(&format!("https://search.shopping.naver.com/search/all?query={keyword}")),
        referer: "https://search.shopping.naver.com/",
        raise_for_status: true,
    };
    if let Err(error) = fetch(&request).and_then(|html| parse_category_count(&html, &mut result)) {
        eprintln!("  ⚠️ 카테고리 수 오류: {error}");
        result.insert("오류".into(), json!(error));
    }
    Value::Object(result)
}

/// 관련 검색어 파싱 — Python set 순서는 실행마다 바뀌므로 첫 등장 순으로 고정한다.
pub fn parse_related_keywords(html: &str) -> Vec<String> {
    let mut related: Vec<String> = Vec::new();
    for pattern in [&*RELATED_LINK_RE, &*RELATED_CLASS_RE] {
        for found in pattern.captures_iter(html) {
            let keyword = py_strip(&found[1]).to_string();
            if !keyword.is_empty() && !related.contains(&keyword) {
                related.push(keyword);
            }
        }
    }
    related.truncate(20);
    related
}

/// `get_related_keywords(keyword)` — 조회 실패는 Err 로 돌려 호출부가 기록한다
/// (Python 은 빈 목록으로 숨겼다).
pub fn related_keywords(fetch: &mut Fetch<'_>, keyword: &str) -> Result<Vec<String>, String> {
    let request = PageRequest {
        url: requote_uri(&format!("https://search.naver.com/search.naver?query={keyword}")),
        referer: "https://www.naver.com/",
        raise_for_status: false,
    };
    fetch(&request).map(|html| parse_related_keywords(&html))
}

/// runner.py `extended_data()` 의 항목별 `except Exception as error: {"error": str(error)}`.
pub fn entry(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) => value,
        Err(error) => json!({ "error": error }),
    }
}

/// 통합검색 가격 카드 폴백 표본에는 쇼핑몰 이름이 없다 — 판매자 0명으로 보이지 않게 실패로 낸다.
pub const FALLBACK_SELLER_REASON: &str =
    "쇼핑 검색 API 대신 통합검색 가격 카드 표본이라 판매자(쇼핑몰) 정보가 없습니다";
/// 폴백 표본의 배송비는 카드 문구에 있을 때만 읽힌다 — 빈 칸을 무료로 세지 않게 실패로 낸다.
pub const FALLBACK_SHIPPING_REASON: &str =
    "쇼핑 검색 API 대신 통합검색 가격 카드 표본이라 배송비가 일부 카드에만 있어 무료배송 비율을 계산하지 않습니다";

/// 추가 통계가 쓰는 네이버 행과 그 출처.
#[derive(Debug, Clone, Default)]
pub struct NaverSample {
    pub rows: Vec<RawRow>,
    pub integrated_fallback: bool,
}

/// `--extended` 결과 — analytics 와 네이버 조회(검색량·카테고리 수·관련검색어) 성공 수·실패 사유.
#[derive(Debug, Clone)]
pub struct ExtendedOutcome {
    pub analytics: Map<String, Value>,
    pub lookups_succeeded: usize,
    pub lookup_errors: Vec<String>,
}

/// 조회형 항목(`오류`/`error` 키)의 실패 사유.
fn lookup_error(value: &Value) -> Option<String> {
    ["오류", "error"]
        .iter()
        .find_map(|key| value.get(*key))
        .map(|error| error.as_str().map_or_else(|| error.to_string(), str::to_string))
}

/// `extended_data()` 본체 — 페이지 조회만 `fetch` 로 받는다.
pub fn extended_data_with(keyword: &str, sample: &NaverSample, fetch: &mut Fetch<'_>) -> ExtendedOutcome {
    let frame = Frame::from_rows(&analytics_rows(keyword, &sample.rows));
    let mut values = Map::new();
    let mut lookup_errors = Vec::new();
    let mut lookups_succeeded = 0;
    let mut record_lookup = |name: &str, value: &Value| match lookup_error(value) {
        Some(error) => lookup_errors.push(format!("{name}: {error}")),
        None => lookups_succeeded += 1,
    };

    let volume = entry(guard(|| Ok(search_volume(fetch, keyword))));
    record_lookup("검색량", &volume);
    values.insert("searchVolume".into(), volume);
    let categories = entry(guard(|| Ok(category_count(fetch, keyword))));
    record_lookup("카테고리 수", &categories);
    values.insert("categoryCount".into(), categories);
    values.insert("priceDistribution".into(), entry(guard(|| price_distribution(&frame))));
    values.insert("ratingStats".into(), entry(guard(|| rating_stats(&frame))));
    if sample.integrated_fallback {
        values.insert("shippingInfo".into(), json!({ "error": FALLBACK_SHIPPING_REASON }));
        values.insert("sellerStats".into(), json!({ "error": FALLBACK_SELLER_REASON }));
    } else {
        values.insert("shippingInfo".into(), entry(guard(|| shipping_info(&frame))));
        values.insert("sellerStats".into(), entry(guard(|| seller_stats(&frame))));
    }
    // 소비자(MultiSourceSourcing.tsx)는 배열만 읽으므로 실패 사유는 형제 키로 둔다.
    match guard(|| related_keywords(fetch, keyword)) {
        Ok(related) => {
            record_lookup("관련검색어", &Value::Null);
            values.insert("relatedKeywords".into(), json!(related));
        }
        Err(error) => {
            eprintln!("  ⚠️ 네이버 관련검색어 오류: {error}");
            record_lookup("관련검색어", &json!({ "error": error }));
            values.insert("relatedKeywords".into(), json!([]));
            values.insert("relatedKeywordsError".into(), json!(error));
        }
    }
    let mut overview = entry(guard(|| category_overview(&frame)));
    if sample.integrated_fallback
        && let Some(map) = overview.as_object_mut()
        && map.contains_key("셀러_수")
    {
        map.insert("셀러_수".into(), Value::Null);
        map.insert("셀러_수_오류".into(), json!(FALLBACK_SELLER_REASON));
    }
    values.insert("categoryOverview".into(), overview);
    ExtendedOutcome { analytics: values, lookups_succeeded, lookup_errors }
}

/// `ExtendedDataCrawler` 의 세션 요청 — 호출마다 헤더(무작위 UA + Referer)를 갱신한다.
fn fetch_with_session(session: &mut Session, request: &PageRequest) -> Result<String, String> {
    session.update_headers(&anti_block_headers(request.referer));
    let response = session.get(&request.url, None, 10)?;
    if request.raise_for_status {
        response.raise_for_status()?;
    }
    Ok(response.text())
}

/// runner.py `extended_data(keyword, naver_rows)`.
pub fn extended_data(keyword: &str, sample: &NaverSample) -> Result<ExtendedOutcome, String> {
    let mut session = Session::new()?;
    let mut fetch = |request: &PageRequest| fetch_with_session(&mut session, request);
    Ok(extended_data_with(keyword, sample, &mut fetch))
}
