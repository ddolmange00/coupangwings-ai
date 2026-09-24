use std::io::Write;
use std::path::Path;
use std::process::ExitCode;

use kaibra_crawler::browser::{ENGINE_ENV, resolve_engine};
use kaibra_crawler::cli::{ParseOutcome, parse_args};
use kaibra_crawler::runner::{RunSettings, run};

fn main() -> ExitCode {
    let mut argv = std::env::args_os();
    // argparse 의 prog = os.path.basename(sys.argv[0])
    let prog = argv
        .next()
        .and_then(|first| Path::new(&first).file_name().map(|name| name.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "kaibra-crawler.exe".to_string());
    let args: Vec<String> = argv.map(|arg| arg.to_string_lossy().into_owned()).collect();

    let cli = match parse_args(&prog, &args) {
        ParseOutcome::Run(cli) => cli,
        ParseOutcome::Help(text) => {
            print!("{text}");
            return ExitCode::SUCCESS;
        }
        ParseOutcome::Error(text) => {
            eprint!("{text}");
            return ExitCode::from(2);
        }
    };

    let engine_env = std::env::var_os(ENGINE_ENV).map(|value| value.to_string_lossy().into_owned());
    let engine = match resolve_engine(cli.engine, engine_env.as_deref()) {
        Ok(engine) => engine,
        Err(message) => {
            eprintln!("{prog}: error: {message}");
            return ExitCode::from(2);
        }
    };

    let payload = run(&RunSettings::from_args(&cli, engine));
    let mut stdout = std::io::stdout().lock();
    let written = serde_json::to_writer(&mut stdout, &payload)
        .map_err(|error| error.to_string())
        .and_then(|()| stdout.write_all(b"\n").map_err(|error| error.to_string()))
        .and_then(|()| stdout.flush().map_err(|error| error.to_string()));
    match written {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("수집 결과 출력 실패: {error}");
            ExitCode::FAILURE
        }
    }
}
