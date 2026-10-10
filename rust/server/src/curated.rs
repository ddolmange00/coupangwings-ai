//! 큐레이션 시장(defaults/curated_markets.json)과 켜진 시장(settings.json sourcingFocus).
//!
//! - 시장 파일은 lib/sourcingSeeds.ts CURATED_MARKETS 가 읽는 **같은 파일**이다. Next 는 standalone 폴더에서 돌므로
//!   (cwd = `.next/standalone`, scripts/prepare-standalone.mjs 가 defaults 를 복사) 여기서도 그 복사본을 읽는다 —
//!   지금 돌고 있는 Next 와 같은 목록을 보려는 것. 손으로 복제하지 않는다.
//! - 켜진 시장은 lib/settings.ts readSettings 의 규칙 그대로: `<KAIBRA_DATA_DIR>/settings.json`(dataPath), 파일·필드가 없으면
//!   전 시장, 배열이면 문자열만·JS trim·빈 값 제외·중복 제거. TS 는 파일이 깨져도 조용히 기본값을 쓰는데, 여기서는 같은 기본값을
//!   쓰되 그 사실을 `settings_reason` 으로 알린다(조용한 폴백 금지).
//! - 모르는 라벨은 버리지 않고 `unknown` 으로 돌려준다(resolveFocusMarkets).

use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use crate::worker::js_trim;

#[derive(Clone, Debug, Deserialize, PartialEq, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct PathReason {
    pub path: String,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RuleIgnore {
    pub rule_id: String,
    pub reason: String,
}

/// lib/sourcingSeeds.ts CuratedMarket
#[derive(Clone, Debug, Deserialize, PartialEq, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CuratedMarket {
    pub label: String,
    pub anchors: Vec<String>,
    pub exclude: Vec<PathReason>,
    pub ignore_rules: Vec<RuleIgnore>,
    pub keep: Vec<PathReason>,
    pub note: String,
}

/// 시장 파일을 읽는다. 없거나 형식이 다르면 사유.
pub fn load_markets(file: &Path) -> Result<Vec<CuratedMarket>, String> {
    let raw = std::fs::read_to_string(file).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            format!(
                "큐레이션 시장 파일이 없습니다 — {} (Next 재빌드 `npm run build:app` 이 defaults 를 복사한다)",
                file.display()
            )
        } else {
            format!("큐레이션 시장 파일 읽기 실패 — {}: {e}", file.display())
        }
    })?;
    let markets: Vec<CuratedMarket> = serde_json::from_str(&raw)
        .map_err(|e| format!("큐레이션 시장 파일 형식 오류 — {}: {e}", file.display()))?;
    if markets.is_empty() {
        return Err(format!("큐레이션 시장 파일이 비어 있습니다 — {}", file.display()));
    }
    Ok(markets)
}

#[derive(Debug, PartialEq)]
pub struct Focus {
    /// 켜진 라벨(정리된 순서). 모르는 라벨도 들어 있다
    pub labels: Vec<String>,
    /// 기본값(전 시장)으로 본 사유 — 파일이 없는 것은 사유가 아니다(신규 설치)
    pub settings_reason: Option<String>,
}

/// readSettings().sourcingFocus 와 같은 값.
pub fn read_focus(settings_file: &Path, markets: &[CuratedMarket]) -> Focus {
    let all = || markets.iter().map(|m| m.label.clone()).collect::<Vec<_>>();
    let fallback = |reason: String| Focus {
        labels: all(),
        settings_reason: Some(format!("{reason} — 기본값(전 시장 켜짐)으로 봤습니다")),
    };
    let raw = match std::fs::read_to_string(settings_file) {
        Ok(r) => r,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Focus {
                labels: all(),
                settings_reason: None,
            };
        }
        Err(e) => return fallback(format!("settings.json 읽기 실패({}): {e}", settings_file.display())),
    };
    let json: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(e) => return fallback(format!("settings.json 해석 실패({}): {e}", settings_file.display())),
    };
    if json.is_null() {
        return fallback("settings.json 이 null 입니다".to_string());
    }
    // 객체가 아니거나 sourcingFocus 가 배열이 아니면 필드 부재 = 전 시장(normalizedFocus).
    let Some(list) = json.get("sourcingFocus").and_then(Value::as_array) else {
        return Focus {
            labels: all(),
            settings_reason: None,
        };
    };
    let mut seen = HashSet::new();
    let labels = list
        .iter()
        .filter_map(Value::as_str)
        .map(|s| js_trim(s).to_string())
        .filter(|s| !s.is_empty())
        .filter(|s| seen.insert(s.clone()))
        .collect();
    Focus {
        labels,
        settings_reason: None,
    }
}

/// resolveFocusMarkets — (켜진 라벨 집합, 모르는 라벨)
pub fn resolve_focus(focus: &[String], markets: &[CuratedMarket]) -> (HashSet<String>, Vec<String>) {
    let mut wanted_order = Vec::new();
    let mut wanted = HashSet::new();
    for label in focus.iter().map(|l| js_trim(l).to_string()).filter(|l| !l.is_empty()) {
        if wanted.insert(label.clone()) {
            wanted_order.push(label);
        }
    }
    let known: HashSet<&str> = markets.iter().map(|m| m.label.as_str()).collect();
    let unknown = wanted_order
        .into_iter()
        .filter(|l| !known.contains(l.as_str()))
        .collect();
    (wanted, unknown)
}

/// underPath — 경로 자체이거나 그 조상 경로(" > " 구분)
pub fn under_path(path: &str, prefix: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with(" > "))
}

/// 경로 정리 — " > " 로 나눈 마디의 앞뒤 공백을 지우고 빈 마디를 뺀 뒤 " > " 로 잇는다(소속 경로 lineage path 와 같은 모양).
pub fn norm_path(path: &str) -> String {
    path.split('>')
        .map(js_trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" > ")
}

impl CuratedMarket {
    /// 시장 기준 분류(앵커) — 정리한 경로, 중복 없이 파일 순서
    pub fn anchor_paths(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        self.anchors
            .iter()
            .map(|a| norm_path(a))
            .filter(|a| !a.is_empty() && seen.insert(a.clone()))
            .collect()
    }

    /// 수동 제외 경로 — 그 아래 키워드는 이 시장이 아니다
    pub fn exclude_paths(&self) -> Vec<String> {
        self.exclude
            .iter()
            .map(|e| norm_path(&e.path))
            .filter(|p| !p.is_empty())
            .collect()
    }
}

/// 소속 경로가 시장인가 — 앵커와 같거나 그 아래이고 제외 아래가 아니다(keywords::CatPick::Paths 의 SQL 과 같은 규칙)
pub fn in_market(anchors: &[String], excludes: &[String], path: &str) -> bool {
    anchors.iter().any(|a| under_path(path, a)) && !excludes.iter().any(|e| under_path(path, e))
}
