//! (c) CLI 인자 해석 — runner.py argparse 와 같은 결과·같은 오류 문구·같은 종료 코드.
//! 오류 문구 기대값은 Python exe(crawler-dist/kaibra-crawler.exe)·runner.py 실행 출력에서 옮겼다.

use kaibra_crawler::browser::Engine;
use kaibra_crawler::cli::{CliArgs, DEFAULT_SOURCES, ParseOutcome, help, parse_args, usage};

const PROG: &str = "kaibra-crawler.exe";

fn parse(list: &[&str]) -> ParseOutcome {
    let args: Vec<String> = list.iter().map(|arg| (*arg).to_string()).collect();
    parse_args(PROG, &args)
}

fn run_args(list: &[&str]) -> CliArgs {
    match parse(list) {
        ParseOutcome::Run(args) => args,
        other => panic!("{list:?} → 실행 인자가 아님: {other:?}"),
    }
}

fn error_line(list: &[&str]) -> String {
    match parse(list) {
        ParseOutcome::Error(text) => text.trim_end().lines().last().unwrap_or_default().to_string(),
        other => panic!("{list:?} → 오류가 아님: {other:?}"),
    }
}

#[test]
fn bridge_argument_vector_parses() {
    // lib/crawlerBridge.ts execute() 가 만드는 인자 순서 그대로.
    let args = run_args(&[
        "--keyword",
        "수납함",
        "--overseas-keyword",
        "storage box",
        "--sources",
        "naver,coupang,1688,temu,aliexpress",
        "--max-pages",
        "1",
        "--max-items",
        "60",
        "--extended",
    ]);
    assert_eq!(
        args,
        CliArgs {
            keyword: "수납함".into(),
            overseas_keyword: "storage box".into(),
            sources: "naver,coupang,1688,temu,aliexpress".into(),
            max_pages: 1,
            max_items: 60,
            extended: true,
            engine: None,
        }
    );
}

#[test]
fn defaults_match_runner_py() {
    let args = run_args(&["--keyword", "수납함"]);
    assert_eq!(args.overseas_keyword, "");
    assert_eq!(args.sources, DEFAULT_SOURCES);
    assert_eq!(DEFAULT_SOURCES, "naver,coupang,1688,temu,aliexpress");
    assert_eq!((args.max_pages, args.max_items, args.extended), (1, 40, false));
    assert_eq!(args.engine, None);
}

#[test]
fn prefix_and_equals_forms() {
    let args = run_args(&["--key=첫값", "--keyword", "둘째값", "--over=", "--max-p=1_0", "--max-i", " 7 ", "--ext"]);
    assert_eq!(args.keyword, "둘째값");
    assert_eq!(args.overseas_keyword, "");
    assert_eq!(args.max_pages, 10);
    assert_eq!(args.max_items, 7);
    assert!(args.extended);
}

#[test]
fn dash_values_follow_argparse() {
    assert_eq!(run_args(&["--keyword", "-5"]).keyword, "-5");
    assert_eq!(run_args(&["--keyword", "-.5"]).keyword, "-.5");
    assert_eq!(run_args(&["--keyword", "- 할인 상품"]).keyword, "- 할인 상품");
    assert_eq!(run_args(&["--keyword", "수납함", "--overseas-keyword", ""]).overseas_keyword, "");
    assert_eq!(error_line(&["--keyword", "-abc"]), "kaibra-crawler.exe: error: argument --keyword: expected one argument");
}

#[test]
fn argparse_error_messages_match_python() {
    let cases: [(&[&str], &str); 9] = [
        (&["--sources", "naver"], "the following arguments are required: --keyword"),
        (&["--keyword", "a", "--max-pages", "x"], "argument --max-pages: invalid int value: 'x'"),
        (&["--keyword", "a", "--max-items", "1.5"], "argument --max-items: invalid int value: '1.5'"),
        (&["--keyword", "a", "--max"], "ambiguous option: --max could match --max-pages, --max-items"),
        (&["--key=a", "--src", "x"], "unrecognized arguments: --src x"),
        (&["--keyword", "a", "extra"], "unrecognized arguments: extra"),
        (&["--keyword", "a", "--extended=1"], "argument --extended: ignored explicit argument '1'"),
        (&["--keyword"], "argument --keyword: expected one argument"),
        (&["--keyword", "a", "--src-typo-free=x"], "unrecognized arguments: --src-typo-free=x"),
    ];
    for (args, message) in cases {
        assert_eq!(error_line(args), format!("{PROG}: error: {message}"), "{args:?}");
    }
}

#[test]
fn errors_start_with_argparse_usage() {
    let ParseOutcome::Error(text) = parse(&[]) else { panic!("오류여야 한다") };
    assert!(text.starts_with(&usage(PROG)));
    assert!(text.ends_with('\n'));
}

#[test]
fn usage_and_help_match_python_exe_output() {
    // --engine 은 Python 수집기에 없던 옵션이다 — 기대값은 Python 3.12.10 argparse 에 runner.py 옵션 +
    // add_argument("--engine", choices=["moli", "chrome"]) 을 넣어 낸 format_usage()/format_help() 출력.
    let expected_usage = "usage: kaibra-crawler.exe [-h] --keyword KEYWORD\n                          [--overseas-keyword OVERSEAS_KEYWORD]\n                          [--sources SOURCES] [--max-pages MAX_PAGES]\n                          [--max-items MAX_ITEMS] [--extended]\n                          [--engine {moli,chrome}]";
    assert_eq!(usage(PROG), expected_usage);
    let expected_help = format!(
        "{expected_usage}\n\noptions:\n  -h, --help            show this help message and exit\n  --keyword KEYWORD\n  --overseas-keyword OVERSEAS_KEYWORD\n  --sources SOURCES\n  --max-pages MAX_PAGES\n  --max-items MAX_ITEMS\n  --extended\n  --engine {{moli,chrome}}\n"
    );
    assert_eq!(help(PROG), expected_help);
    assert_eq!(parse(&["--keyword", "a", "-h"]), ParseOutcome::Help(expected_help));
}

#[test]
fn engine_option_follows_argparse_choices() {
    assert_eq!(run_args(&["--keyword", "a", "--engine", "chrome"]).engine, Some(Engine::Chrome));
    assert_eq!(run_args(&["--keyword", "a", "--eng=moli"]).engine, Some(Engine::Moli));
    assert_eq!(run_args(&["--keyword", "a", "--engine", "chrome", "--engine", "moli"]).engine, Some(Engine::Moli));
    // 기대 문구는 Python 3.12.10 argparse (choices=["moli", "chrome"]) 실행 출력.
    let cases: [(&[&str], &str); 4] = [
        (&["--keyword", "a", "--engine", "x"], "argument --engine: invalid choice: 'x' (choose from moli, chrome)"),
        (&["--keyword", "a", "--engine", "Moli"], "argument --engine: invalid choice: 'Moli' (choose from moli, chrome)"),
        (&["--keyword", "a", "--e", "moli"], "ambiguous option: --e could match --extended, --engine"),
        (&["--keyword", "a", "--engine"], "argument --engine: expected one argument"),
    ];
    for (args, message) in cases {
        assert_eq!(error_line(args), format!("{PROG}: error: {message}"), "{args:?}");
    }
}
