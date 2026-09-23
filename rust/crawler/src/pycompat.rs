//! Python 수집기(runner.py 등)가 기대던 표준 동작을 그대로 옮긴 도우미.
//!
//! `str.split()`·`str.strip()`의 공백 정의, `float()`/`int()` 변환 규칙, `repr(float)`,
//! 내장 `round()`(은행가 반올림)와 numpy `round`(10^d 곱→rint→나눗셈)를 구분해 둔다.
//! 수치 문자열은 ASCII 숫자만 인식한다(Python `\d`의 비ASCII 숫자는 대상 사이트에 나오지 않는다).

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

/// Python `str.isspace()`와 같은 공백 판정 (Unicode White_Space + U+001C~U+001F).
pub fn is_py_space(c: char) -> bool {
    c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c)
}

/// Python `s.strip()`.
pub fn py_strip(s: &str) -> &str {
    s.trim_matches(is_py_space)
}

/// Python `" ".join(s.split())`.
pub fn collapse_ws(s: &str) -> String {
    s.split(is_py_space)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Python 진리값 규칙 (`value or ""` 판정용).
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|parsed| parsed != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

/// Python `str(value)` — dict 값이 JSON 에서 왔으므로 JSON 타입별로 옮긴다.
pub fn py_str(value: &Value) -> String {
    match value {
        Value::Null => "None".to_string(),
        Value::Bool(true) => "True".to_string(),
        Value::Bool(false) => "False".to_string(),
        Value::Number(number) => {
            if let Some(int) = number.as_i64() {
                int.to_string()
            } else if let Some(uint) = number.as_u64() {
                uint.to_string()
            } else {
                number.as_f64().map_or_else(|| number.to_string(), py_float_repr)
            }
        }
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// runner.py `text()` — `" ".join(str(value or "").split())`.
pub fn text(value: &Value) -> String {
    if truthy(value) { collapse_ws(&py_str(value)) } else { String::new() }
}

static NUMBER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"-?[0-9,.]+").expect("NUMBER_RE"));

/// runner.py `number()` — 문자열이면 첫 숫자 덩어리를 `float()`로, 비유한값은 None.
pub fn number(value: &Value) -> Option<f64> {
    let parsed = match value {
        Value::Null => return None,
        Value::String(text) if text.is_empty() => return None,
        Value::Bool(flag) => {
            if *flag {
                1.0
            } else {
                0.0
            }
        }
        Value::Number(number) => number.as_f64()?,
        other => {
            let source = py_str(other);
            let found = NUMBER_RE.find(&source)?;
            found.as_str().replace(',', "").parse::<f64>().ok()?
        }
    };
    parsed.is_finite().then_some(parsed)
}

/// runner.py `integer()` — `round(number(value))` (은행가 반올림).
pub fn integer(value: &Value) -> Option<i64> {
    number(value).map(py_round_to_int)
}

/// Python 내장 `round(x)` → int (ties-to-even).
pub fn py_round_to_int(value: f64) -> i64 {
    value.round_ties_even() as i64
}

/// numpy `round(x, decimals)` — `rint(x * 10^d) / 10^d`.
pub fn np_round(value: f64, decimals: i32) -> f64 {
    let factor = 10f64.powi(decimals);
    (value * factor).round_ties_even() / factor
}

/// Python `int(float)` — 0 방향 절삭, NaN·무한은 ValueError/OverflowError 문구 그대로.
pub fn py_int_from_float(value: f64) -> Result<i64, String> {
    if value.is_nan() {
        return Err("cannot convert float NaN to integer".to_string());
    }
    if value.is_infinite() {
        return Err("cannot convert float infinity to integer".to_string());
    }
    Ok(value.trunc() as i64)
}

/// Python `repr(float)` — 최단 왕복 표기, 지수는 `e+16`/`e-05` 꼴.
pub fn py_float_repr(value: f64) -> String {
    if value.is_nan() {
        return "nan".to_string();
    }
    if value.is_infinite() {
        return if value > 0.0 { "inf" } else { "-inf" }.to_string();
    }
    let debug = format!("{value:?}");
    match debug.split_once('e') {
        Some((mantissa, exponent)) => {
            let (sign, digits) = match exponent.strip_prefix('-') {
                Some(rest) => ('-', rest),
                None => ('+', exponent),
            };
            format!("{mantissa}e{sign}{digits:0>2}")
        }
        None => debug,
    }
}

/// Python `repr(str)`의 단순형 — 오류 문구에 값을 인용할 때만 쓴다.
pub fn py_repr_str(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// Python `int(str)` (10진) — 앞뒤 공백·부호·숫자 사이 밑줄 허용.
pub fn py_int(value: &str) -> Result<i64, String> {
    let invalid = || format!("invalid literal for int() with base 10: {}", py_repr_str(value));
    let trimmed = py_strip(value);
    let (negative, body) = match trimmed.as_bytes().first() {
        Some(b'-') => (true, &trimmed[1..]),
        Some(b'+') => (false, &trimmed[1..]),
        _ => (false, trimmed),
    };
    let well_formed = !body.is_empty()
        && !body.starts_with('_')
        && !body.ends_with('_')
        && !body.contains("__")
        && body.chars().all(|c| c.is_ascii_digit() || c == '_');
    if !well_formed {
        return Err(invalid());
    }
    let digits: String = body.chars().filter(|c| *c != '_').collect();
    let parsed: i64 = digits.parse().map_err(|_| invalid())?;
    Ok(if negative { -parsed } else { parsed })
}

/// Python `int(value)` 을 JSON 값에 적용 (naver API `int(p.get("price", 0))`).
pub fn py_int_value(value: &Value) -> Result<i64, String> {
    match value {
        Value::Bool(flag) => Ok(i64::from(*flag)),
        Value::Number(number) => match number.as_i64() {
            Some(int) => Ok(int),
            None => number
                .as_f64()
                .map_or_else(|| Err(format!("int() 변환 불가: {number}")), py_int_from_float),
        },
        Value::String(text) => py_int(text),
        Value::Null => Err(
            "int() argument must be a string, a bytes-like object or a real number, not 'NoneType'"
                .to_string(),
        ),
        other => Err(format!(
            "int() argument must be a string, a bytes-like object or a real number, not {}",
            py_type_name(other)
        )),
    }
}

/// Python 타입 이름 (오류 문구용).
pub fn py_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "'NoneType'",
        Value::Bool(_) => "'bool'",
        Value::Number(number) if number.is_f64() => "'float'",
        Value::Number(_) => "'int'",
        Value::String(_) => "'str'",
        Value::Array(_) => "'list'",
        Value::Object(_) => "'dict'",
    }
}

/// Python `s[:n]` (코드 포인트 단위).
pub fn slice_chars(value: &str, count: usize) -> String {
    value.chars().take(count).collect()
}

/// Python `datetime.now(timezone.utc).isoformat()` — 마이크로초가 0이면 소수부를 생략한다.
pub fn utc_isoformat_now() -> String {
    utc_isoformat(chrono::Utc::now())
}

pub fn utc_isoformat(at: chrono::DateTime<chrono::Utc>) -> String {
    let micros = at.timestamp_subsec_micros();
    if micros == 0 {
        at.format("%Y-%m-%dT%H:%M:%S+00:00").to_string()
    } else {
        format!("{}.{micros:06}+00:00", at.format("%Y-%m-%dT%H:%M:%S"))
    }
}

/// Python `f"{n:,}"` (정수 천 단위 쉼표).
pub fn thousands(value: i64) -> String {
    let digits = value.unsigned_abs().to_string();
    let mut grouped = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    if value < 0 { format!("-{grouped}") } else { grouped }
}

/// Python `try: ... except Exception as error:` — Err 뿐 아니라 패닉도 오류 문구로 받는다.
pub fn guard<T>(work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)) {
        Ok(result) => result,
        Err(payload) => {
            let message = payload
                .downcast_ref::<&str>()
                .map(|text| (*text).to_string())
                .or_else(|| payload.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "알 수 없는 패닉".to_string());
            Err(format!("내부 오류(panic): {message}"))
        }
    }
}

/// 초 단위 경과 시간을 runner.py `round(elapsed * 1000)` 과 같게 ms 정수로.
pub fn elapsed_ms(started: std::time::Instant) -> i64 {
    py_round_to_int(started.elapsed().as_secs_f64() * 1000.0)
}
