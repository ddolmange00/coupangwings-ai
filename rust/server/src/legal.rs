//! 키워드 법무 차단 — lib/legalGate.ts judge(키워드만 넣는 경우) + lib/sourcingSeeds.ts keywordLegalBlock 이식(TS 가 정본).
//!
//! 규칙표는 TS readableDataPath("legal_gates.json") 와 같은 곳에서 읽는다: `<KAIBRA_DATA_DIR>/legal_gates.json` 이 있으면 그것,
//! 없으면 돌고 있는 Next 가 읽는 기본 자료(`<ROOT>/.next/standalone/defaults/legal_gates.json`).
//! 규칙표를 못 읽으면 TS 처럼 던진다(사유) — 법무 판정을 건너뛰고 통과시키지 않는다.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::curated::{CuratedMarket, under_path};

#[derive(Clone, Debug, Default, Deserialize)]
pub struct RuleMatch {
    #[serde(default)]
    pub keywords: Vec<String>,
    /// 부분일치 오탐 표현(legalGate.ts match.except) — 판정 전에 키워드에서 지운다
    #[serde(default)]
    pub except: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GateRule {
    pub id: String,
    pub level: String,
    pub label: String,
    pub action: String,
    #[serde(rename = "match", default)]
    pub matcher: RuleMatch,
    /// norm(keywords) — 읽을 때 한 번 만든다(빈 말은 뺀다 — TS 도 `k &&` 로 건너뛴다)
    #[serde(skip)]
    pub normalized: Vec<String>,
    /// norm(except) — 긴 것부터(legalGate.ts withoutExceptions 와 같은 순서)
    #[serde(skip)]
    pub except_normalized: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GateBook {
    pub rules: Vec<GateRule>,
}

/// 규칙표 파일 위치 — readableDataPath 규칙(사용자 파일이 있으면 그것)
pub fn gates_file(user: &Path, bundled: &Path) -> PathBuf {
    if user.exists() || !bundled.exists() {
        user.to_path_buf()
    } else {
        bundled.to_path_buf()
    }
}

/// 규칙표를 읽는다. 실패는 keywordLegalBlock 이 던지는 문장과 같게.
pub fn load_book(file: &Path) -> Result<GateBook, String> {
    let fail = |why: String| {
        format!(
            "합법성 규칙표를 읽지 못해 키워드를 거를 수 없습니다 — 합법성 기본 규칙표를 읽지 못했습니다 — 앱 설치 파일을 다시 확인하십시오 ({}: {why})",
            file.display()
        )
    };
    let raw = std::fs::read_to_string(file).map_err(|e| fail(e.to_string()))?;
    let mut book: GateBook = serde_json::from_str(&raw).map_err(|e| fail(e.to_string()))?;
    for rule in &mut book.rules {
        rule.normalized = rule
            .matcher
            .keywords
            .iter()
            .filter(|k| !k.is_empty())
            .map(|k| norm(k))
            .collect();
        let mut except: Vec<String> = rule.matcher.except.iter().map(|e| norm(e)).filter(|e| !e.is_empty()).collect();
        // 긴 것부터 — JS sort 는 안정 정렬이고 Rust sort_by 도 안정 정렬이라 같은 길이의 순서도 같다
        except.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()));
        rule.except_normalized = except;
    }
    Ok(book)
}

/// legalGate.ts withoutExceptions — 오탐 표현을 공백 하나로 바꾼다
pub fn without_exceptions(normalized: &str, except: &[String]) -> String {
    let mut out = normalized.to_string();
    for e in except {
        out = out.split(e.as_str()).collect::<Vec<_>>().join(" ");
    }
    out
}

/// legalGate.ts norm — 소문자 + 공백·`-_/()[]{}.,·` 제거
pub fn norm(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|&c| {
            !(crate::worker::is_js_space(c)
                || matches!(c, '-' | '_' | '/' | '(' | ')' | '[' | ']' | '{' | '}' | '.' | ',' | '·'))
        })
        .collect()
}

fn severity(level: &str) -> i32 {
    match level {
        "BLOCK" => 5,
        "GATE" => 4,
        "CERT" => 3,
        "AGE" => 2,
        "IP" => 1,
        _ => 0,
    }
}

/// judge({ keyword, categoryPath: [] }).hits — 심각도순(안정 정렬)
pub fn judge_keyword<'a>(book: &'a GateBook, keyword: &str) -> Vec<&'a GateRule> {
    let haystack = norm(&format!(" {keyword}"));
    let mut hits: Vec<&GateRule> = book
        .rules
        .iter()
        .filter(|r| {
            let text = without_exceptions(&haystack, &r.except_normalized);
            r.normalized.iter().any(|k| text.contains(k.as_str()))
        })
        .collect();
    hits.sort_by_key(|r| std::cmp::Reverse(severity(&r.level)));
    hits
}

/// 시장 단위로는 무시할 수 없는 규칙(sourcingSeeds.ts NEVER_IGNORED_RULES)
const NEVER_IGNORED_RULES: [&str; 1] = ["cert-electric"];

/// keywordLegalBlock — 막을 규칙이면 `"{label}: {action}"`(scoreKeywordSnapshot 이 적는 사유와 같은 모양), 없으면 None.
/// `markets` 는 CURATED_MARKETS 전부(켜짐과 무관 — TS 기본 인자와 같다).
pub fn keyword_legal_block(
    book: &GateBook,
    markets: &[CuratedMarket],
    keyword: &str,
    seed_path: Option<&str>,
) -> Option<String> {
    let market = seed_path.and_then(|p| {
        markets
            .iter()
            .find(|m| m.anchors.iter().any(|a| under_path(p, a)))
    });
    let ignored: Vec<&str> = market
        .map(|m| {
            m.ignore_rules
                .iter()
                .map(|r| r.rule_id.as_str())
                .filter(|id| !NEVER_IGNORED_RULES.contains(id))
                .collect()
        })
        .unwrap_or_default();
    judge_keyword(book, keyword)
        .into_iter()
        .find(|h| matches!(h.level.as_str(), "BLOCK" | "GATE" | "CERT") && !ignored.contains(&h.id.as_str()))
        .map(|h| format!("{}: {}", h.label, h.action))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(json: &str) -> GateBook {
        let dir = std::env::temp_dir().join(format!("ddolx-legal-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("legal_gates.json");
        std::fs::write(&file, json).unwrap();
        let b = load_book(&file).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        b
    }

    #[test]
    fn except_removes_false_positive_but_keeps_real_hits() {
        // legalGate.ts judge 와 같은 판정 — 오탐 표현만 지우고 진짜 단어는 남긴다
        let b = book(r#"{"rules":[{"id":"block-alcohol","level":"BLOCK","label":"주류","action":"불가","match":{"keywords":["소주","럼"],"except":["미끄럼","소주잔"]}}]}"#);
        assert!(judge_keyword(&b, "미끄럼방지 매트").is_empty());
        assert!(judge_keyword(&b, "소주잔 4P").is_empty());
        assert_eq!(judge_keyword(&b, "소주잔 소주 세트").len(), 1, "오탐 표현을 지운 뒤에도 진짜 단어가 있으면 걸린다");
        assert_eq!(judge_keyword(&b, "럼주").len(), 1);
    }
}
