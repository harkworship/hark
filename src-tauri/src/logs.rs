//! What Hark writes to its log file.
//!
//! The log is what's left to look at after a service went wrong, so it keeps several
//! services' worth and never throws away the one in progress. The words of a sermon stay
//! out of it: log those at debug, which only `RUST_LOG` turns on.

use std::panic::PanicHookInfo;

use tauri::plugin::TauriPlugin;
use tauri::Runtime;
use tauri_plugin_log::log::LevelFilter;
use tauri_plugin_log::{Builder, RotationStrategy};

/// A long service writes well under this much.
const FILE_BYTES: u128 = 4_000_000;
/// Full files kept beside the one being written.
const OLD_FILES: usize = 3;

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    record_panics();
    let wanted = std::env::var("RUST_LOG").unwrap_or_default();
    builder(&wanted).build()
}

fn builder(wanted: &str) -> Builder {
    let builder = Builder::new()
        .max_file_size(FILE_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(OLD_FILES))
        .level(LevelFilter::Info)
        // ONNX Runtime logs about 170 lines per verse embedding at info.
        .level_for("ort", LevelFilter::Warn);
    levels(wanted).into_iter().fold(builder, |builder, (module, level)| match module {
        Some(module) => builder.level_for(module.to_owned(), level),
        None => builder.level(level),
    })
}

/// Reads `RUST_LOG`: a level for everything, `module=level` for one part, or several
/// with commas between them. What it can't read is left out.
fn levels(wanted: &str) -> Vec<(Option<&str>, LevelFilter)> {
    wanted
        .split(',')
        .filter_map(|part| {
            let (module, level) = part.split_once('=').map_or((None, part), |(module, level)| (Some(module.trim()), level));
            Some((module, level.trim().parse().ok()?))
        })
        .collect()
}

/// Puts a panic in the log. An installed Hark has no terminal to print it to.
fn record_panics() {
    let print = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic: &PanicHookInfo<'_>| {
        log::error!("[PANIC] {panic}");
        print(panic);
    }));
}

#[cfg(test)]
mod tests {
    use tauri_plugin_log::log::{Level, Log, Record};
    use tauri_plugin_log::{Target, TargetKind};

    use super::*;

    /// A logger writing to its own empty folder, and that folder.
    fn logger(test: &str, wanted: &str) -> (Box<dyn Log>, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("hark-logs-{test}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        let app = tauri::test::mock_app();
        let target = Target::new(TargetKind::Folder { path: dir.clone(), file_name: Some("Hark".into()) });
        let (_, _, logger) = builder(wanted).targets([target]).split(app.handle()).unwrap();
        (logger, dir)
    }

    fn write(logger: &dyn Log, module: &str, level: Level, line: &str) {
        logger.log(&Record::builder().target(module).level(level).args(format_args!("{line}")).build());
    }

    /// Everything in the folder's files, and how many there are.
    fn written(dir: &std::path::Path) -> (String, usize) {
        let files: Vec<_> = std::fs::read_dir(dir).unwrap().map(|file| file.unwrap().path()).collect();
        (files.iter().map(|file| std::fs::read_to_string(file).unwrap()).collect(), files.len())
    }

    #[test]
    fn the_start_of_a_service_is_still_in_the_log_at_its_end() {
        let (logger, dir) = logger("service", "");
        write(&*logger, "hark_lib", Level::Info, "the screen did not open");
        // About what two hours of listening writes.
        let line = "x".repeat(200);
        for _ in 0..15_000 {
            write(&*logger, "hark_lib", Level::Info, &line);
        }
        assert!(written(&dir).0.contains("the screen did not open"));
        drop(logger);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_log_shows_debug_lines_only_when_asked() {
        for (wanted, shown) in [
            ("", vec!["up"]),
            ("hark_stt=debug", vec!["up", "words"]),
            ("debug", vec!["up", "words", "match"]),
            ("nonsense, hark_stt = debug ,hark_lib=loud", vec!["up", "words"]),
            ("warn,hark_stt=debug", vec!["words"]),
        ] {
            let (logger, dir) = logger("levels", wanted);
            write(&*logger, "hark_lib", Level::Info, "up");
            write(&*logger, "hark_stt::whisper", Level::Debug, "words");
            write(&*logger, "hark_detection", Level::Debug, "match");
            let text = written(&dir).0;
            let found: Vec<_> = text.lines().filter_map(|line| line.rsplit(' ').next()).collect();
            assert_eq!(found, shown, "{wanted}");
            drop(logger);
            std::fs::remove_dir_all(&dir).ok();
        }
    }
}
