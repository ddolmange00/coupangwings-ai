//! runner.py 의 argparse 설정을 그대로 옮긴 인자 해석.
//!
//! `--keyword`(필수) `--overseas-keyword` `--sources` `--max-pages`(int) `--max-items`(int)
//! `--extended`(플래그) `--engine {moli,chrome}`(choices — Python 에는 없던 옵션, 문구는 Python 3.12
//! argparse 에 같은 옵션을 넣어 낸 출력) `-h/--help`. argparse 규칙: `--opt=value` 허용, 고유 접두어 약어 허용
//! (모호하면 오류), `-`로 시작하는 값은 음수 모양이거나 공백을 품을 때만 값으로 받는다,
//! 같은 옵션은 마지막 값, 오류는 usage + `prog: error: ...` 를 stderr 로 내고 종료 코드 2.

use crate::browser::{ENGINE_CHOICES, Engine};
use crate::pycompat::{py_int, py_repr_str};

pub const DEFAULT_SOURCES: &str = "naver,coupang,1688,temu,aliexpress";

#[derive(Debug, Clone, PartialEq)]
pub struct CliArgs {
    pub keyword: String,
    pub overseas_keyword: String,
    pub sources: String,
    pub max_pages: i64,
    pub max_items: i64,
    pub extended: bool,
    /// `--engine` — 없으면 None (환경변수·기본값은 [`crate::browser::resolve_engine`] 이 정한다).
    pub engine: Option<Engine>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ParseOutcome {
    Run(CliArgs),
    /// `-h/--help` — stdout 으로 내고 종료 코드 0.
    Help(String),
    /// 인자 오류 — stderr 로 내고 종료 코드 2.
    Error(String),
}

#[derive(Clone, Copy, PartialEq)]
enum ValueOpt {
    Keyword,
    OverseasKeyword,
    Sources,
    MaxPages,
    MaxItems,
    Engine,
}

#[derive(Clone, Copy, PartialEq)]
enum Opt {
    Help,
    Extended,
    Value(ValueOpt),
}

const OPTIONS: [(&str, Opt); 9] = [
    ("-h", Opt::Help),
    ("--help", Opt::Help),
    ("--keyword", Opt::Value(ValueOpt::Keyword)),
    ("--overseas-keyword", Opt::Value(ValueOpt::OverseasKeyword)),
    ("--sources", Opt::Value(ValueOpt::Sources)),
    ("--max-pages", Opt::Value(ValueOpt::MaxPages)),
    ("--max-items", Opt::Value(ValueOpt::MaxItems)),
    ("--extended", Opt::Extended),
    ("--engine", Opt::Value(ValueOpt::Engine)),
];

const USAGE_PARTS: [&str; 8] = [
    "[-h]",
    "--keyword KEYWORD",
    "[--overseas-keyword OVERSEAS_KEYWORD]",
    "[--sources SOURCES]",
    "[--max-pages MAX_PAGES]",
    "[--max-items MAX_ITEMS]",
    "[--extended]",
    "[--engine {moli,chrome}]",
];

/// argparse 의 usage 줄바꿈 (폭 78).
pub fn usage(prog: &str) -> String {
    const TEXT_WIDTH: usize = 78;
    let prefix = "usage: ";
    let single = format!("{prefix}{prog} {}", USAGE_PARTS.join(" "));
    if single.chars().count() <= TEXT_WIDTH {
        return single;
    }
    let indent = " ".repeat(prefix.len() + prog.chars().count() + 1);
    let mut lines: Vec<String> = Vec::new();
    let mut line: Vec<&str> = Vec::new();
    let mut line_len = prefix.len() - 1;
    for part in std::iter::once(prog).chain(USAGE_PARTS) {
        let part_len = part.chars().count();
        if line_len + 1 + part_len > TEXT_WIDTH && !line.is_empty() {
            lines.push(format!("{indent}{}", line.join(" ")));
            line.clear();
            line_len = indent.len() - 1;
        }
        line.push(part);
        line_len += part_len + 1;
    }
    if !line.is_empty() {
        lines.push(format!("{indent}{}", line.join(" ")));
    }
    let first = lines[0][indent.len()..].to_string();
    lines[0] = format!("{prefix}{first}");
    lines.join("\n")
}

pub fn help(prog: &str) -> String {
    format!(
        "{}\n\noptions:\n  -h, --help            show this help message and exit\n  --keyword KEYWORD\n  --overseas-keyword OVERSEAS_KEYWORD\n  --sources SOURCES\n  --max-pages MAX_PAGES\n  --max-items MAX_ITEMS\n  --extended\n  --engine {{moli,chrome}}\n",
        usage(prog)
    )
}

fn error(prog: &str, message: &str) -> ParseOutcome {
    ParseOutcome::Error(format!("{}\n{prog}: error: {message}\n", usage(prog)))
}

fn looks_negative_number(arg: &str) -> bool {
    let Some(rest) = arg.strip_prefix('-') else {
        return false;
    };
    let all_digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    all_digits(rest) || rest.split_once('.').is_some_and(|(whole, fraction)| {
        (whole.is_empty() || whole.bytes().all(|byte| byte.is_ascii_digit())) && all_digits(fraction)
    })
}

enum Classified {
    /// 값 인자 (옵션이 아님).
    Positional,
    /// 알려진 옵션 (옵션, 옵션 문자열, `=` 뒤 명시값).
    Known(Opt, &'static str, Option<String>),
    /// 모르는 옵션 모양 인자.
    Unknown,
    Ambiguous(String),
}

fn classify(arg: &str) -> Classified {
    if !arg.starts_with('-') || arg == "-" {
        return Classified::Positional;
    }
    if let Some((name, opt)) = OPTIONS.iter().find(|(name, _)| *name == arg) {
        return Classified::Known(*opt, name, None);
    }
    let (prefix, explicit) = match arg.split_once('=') {
        Some((prefix, value)) => (prefix, Some(value.to_string())),
        None => (arg, None),
    };
    if let Some((name, opt)) = OPTIONS.iter().find(|(name, _)| *name == prefix) {
        return Classified::Known(*opt, name, explicit);
    }
    if arg.starts_with("--") {
        let matches: Vec<&(&str, Opt)> = OPTIONS.iter().filter(|(name, _)| name.starts_with(prefix)).collect();
        match matches.as_slice() {
            [(name, opt)] => return Classified::Known(*opt, name, explicit),
            [] => {}
            many => {
                let names = many.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(", ");
                return Classified::Ambiguous(format!("ambiguous option: {prefix} could match {names}"));
            }
        }
    }
    if looks_negative_number(arg) || arg.contains(' ') {
        return Classified::Positional;
    }
    Classified::Unknown
}

fn int_value(prog: &str, option: &str, value: &str) -> Result<i64, ParseOutcome> {
    py_int(value).map_err(|_| error(prog, &format!("argument {option}: invalid int value: {}", py_repr_str(value))))
}

/// argparse `parse_args()`.
pub fn parse_args(prog: &str, args: &[String]) -> ParseOutcome {
    let mut parsed = CliArgs {
        keyword: String::new(),
        overseas_keyword: String::new(),
        sources: DEFAULT_SOURCES.to_string(),
        max_pages: 1,
        max_items: 40,
        extended: false,
        engine: None,
    };
    let mut keyword_seen = false;
    let mut unrecognized: Vec<&str> = Vec::new();
    let mut index = 0;
    let mut positional_only = false;
    while index < args.len() {
        let arg = args[index].as_str();
        index += 1;
        if positional_only {
            unrecognized.push(arg);
            continue;
        }
        if arg == "--" {
            positional_only = true;
            continue;
        }
        let (opt, name, explicit) = match classify(arg) {
            Classified::Positional | Classified::Unknown => {
                unrecognized.push(arg);
                continue;
            }
            Classified::Ambiguous(message) => return error(prog, &message),
            Classified::Known(opt, name, explicit) => (opt, name, explicit),
        };
        match opt {
            Opt::Help => {
                if let Some(value) = explicit {
                    return error(prog, &format!("argument -h/--help: ignored explicit argument {}", py_repr_str(&value)));
                }
                return ParseOutcome::Help(help(prog));
            }
            Opt::Extended => {
                if let Some(value) = explicit {
                    return error(prog, &format!("argument --extended: ignored explicit argument {}", py_repr_str(&value)));
                }
                parsed.extended = true;
            }
            Opt::Value(target) => {
                let value = match explicit {
                    Some(value) => value,
                    None => match args.get(index) {
                        Some(next) if matches!(classify(next), Classified::Positional) && next != "--" => {
                            index += 1;
                            next.clone()
                        }
                        _ => return error(prog, &format!("argument {name}: expected one argument")),
                    },
                };
                match target {
                    ValueOpt::Keyword => {
                        parsed.keyword = value;
                        keyword_seen = true;
                    }
                    ValueOpt::OverseasKeyword => parsed.overseas_keyword = value,
                    ValueOpt::Sources => parsed.sources = value,
                    ValueOpt::MaxPages => match int_value(prog, name, &value) {
                        Ok(number) => parsed.max_pages = number,
                        Err(outcome) => return outcome,
                    },
                    ValueOpt::MaxItems => match int_value(prog, name, &value) {
                        Ok(number) => parsed.max_items = number,
                        Err(outcome) => return outcome,
                    },
                    ValueOpt::Engine => match Engine::parse(&value) {
                        Some(engine) => parsed.engine = Some(engine),
                        None => {
                            let choices = ENGINE_CHOICES.join(", ");
                            let message = format!("argument {name}: invalid choice: {} (choose from {choices})", py_repr_str(&value));
                            return error(prog, &message);
                        }
                    },
                }
            }
        }
    }
    if !keyword_seen {
        return error(prog, "the following arguments are required: --keyword");
    }
    if !unrecognized.is_empty() {
        return error(prog, &format!("unrecognized arguments: {}", unrecognized.join(" ")));
    }
    ParseOutcome::Run(parsed)
}
