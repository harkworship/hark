#![allow(
    clippy::cast_precision_loss,
    clippy::map_unwrap_or,
    reason = "a report printout"
)]
//! Converts every .pptx in `$HARK_CORPUS` (default /tmp/harkpres-corpus) into
//! `$HARK_OUT` (default /tmp/hp-convert-out) the way the app does, and prints a
//! summary. Run it with `--release` for real timings.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use hark_pptx::{convert, embedded_fonts, ConvertOptions};
use serde_json::Value;

fn dir_bytes(p: &Path) -> u64 {
    std::fs::read_dir(p)
        .map(|d| {
            d.flatten()
                .filter_map(|e| e.metadata().ok())
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0)
}

fn main() {
    let corpus = PathBuf::from(
        std::env::var("HARK_CORPUS").unwrap_or_else(|_| "/tmp/harkpres-corpus".into()),
    );
    let out_root =
        PathBuf::from(std::env::var("HARK_OUT").unwrap_or_else(|_| "/tmp/hp-convert-out".into()));
    let mut files: Vec<PathBuf> = std::fs::read_dir(&corpus)
        .expect("corpus folder")
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("pptx"))
        })
        .collect();
    files.sort();
    for f in files {
        let name = f.file_name().unwrap().to_string_lossy().to_string();
        let stem = f.file_stem().unwrap().to_string_lossy().to_string();
        let dir = out_root.join(&stem);
        let _ = std::fs::remove_dir_all(&dir);
        let media = dir.join("deck-media");
        let bytes = std::fs::read(&f).expect("read");
        let t = Instant::now();
        let res = std::panic::catch_unwind(|| {
            convert(
                &bytes,
                &ConvertOptions {
                    source_name: &name,
                    media_dir: &media,
                    fonts_dir: None,
                    media_prefix: "deck-media",
                },
            )
        });
        let ms = t.elapsed().as_millis();
        let t = Instant::now();
        let faces = embedded_fonts(&bytes);
        let font_ms = t.elapsed().as_millis();
        println!("== {name}");
        let mut deck = match res {
            Ok(Ok(d)) => d,
            Ok(Err(e)) => {
                println!("   failed: {e}");
                continue;
            }
            Err(_) => {
                println!("   panicked");
                continue;
            }
        };
        // The app keeps the report out of the saved deck.
        let report = deck
            .as_object_mut()
            .and_then(|d| d.remove("report"))
            .unwrap_or_default();
        let json = serde_json::to_vec(&deck).unwrap();
        std::fs::write(dir.join("deck.json"), &json).unwrap();
        let slides = deck["slides"].as_array().unwrap();
        let mut by_type: BTreeMap<String, usize> = BTreeMap::new();
        for s in slides {
            for e in s["elements"].as_array().unwrap() {
                *by_type
                    .entry(e["type"].as_str().unwrap_or("?").to_string())
                    .or_default() += 1;
            }
        }
        let mut issues: BTreeMap<String, usize> = BTreeMap::new();
        for s in report["slides"].as_array().unwrap() {
            for i in s["issues"].as_array().unwrap() {
                *issues
                    .entry(i["code"].as_str().unwrap_or("?").to_string())
                    .or_default() += 1;
            }
        }
        let media_b = dir_bytes(&media);
        let media_n = std::fs::read_dir(&media).map_or(0, Iterator::count);
        let total = media_b + json.len() as u64;
        println!(
            "   slides {}  time {ms} ms  (debug build unless run with --release)",
            slides.len()
        );
        println!("   elements {by_type:?}");
        println!("   issues {issues:?}");
        println!(
            "   embedded font faces {} (read in {font_ms} ms)",
            faces.len()
        );
        println!(
            "   source {} B  media {media_n} files {media_b} B  json {} B  output {:.1}% of source",
            bytes.len(),
            json.len(),
            100.0 * total as f64 / bytes.len() as f64
        );
        let _: &Value = &deck;
    }
}
