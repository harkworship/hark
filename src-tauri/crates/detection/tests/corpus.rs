//! Runs the labeled corpus through the direct detector.
//!
//! Each case is a list of transcript fragments, split the way STT delivers
//! them, plus the exact emissions expected. The test fails if a negative
//! case emits anything at all, or if a positive case misses or mislabels
//! its reference.
//!
//! Run with `-- --nocapture` to print results per category.
//!
//! Each case in the JSON has `name`, a `category` starting with `positive/`
//! or `negative/`, `fragments` with one string per STT fragment, and
//! `expect`. `expect` is a list of `{ "after_fragment": N, "ref": "Book C:V" }`
//! where N is the 0-based index of the fragment that should emit (the number of fragments
//! for what a quiet room sends after the last one), and a range
//! is written `Book C:V-V`. Negative cases use `"expect": []`. An expectation
//! may also carry `"auto": true` or `false`. When present, the case only
//! passes if the merged result's `auto_queued` matches.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant};

use hark_detection::{Detection, DetectionMerger, DirectDetector};
use serde::Deserialize;

mod support;

#[derive(Deserialize)]
struct CorpusFile {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    category: String,
    fragments: Vec<String>,
    expect: Vec<Expectation>,
}

#[derive(Deserialize)]
struct Expectation {
    after_fragment: usize,
    #[serde(rename = "ref")]
    reference: String,
    auto: Option<bool>,
}

fn format_ref(d: &Detection) -> String {
    let vr = &d.verse_ref;
    if d.is_chapter_only {
        return format!("{} {}", vr.book_name, vr.chapter);
    }
    match vr.verse_end {
        Some(end) => format!("{} {}:{}-{}", vr.book_name, vr.chapter, vr.verse_start, end),
        None => format!("{} {}:{}", vr.book_name, vr.chapter, vr.verse_start),
    }
}

/// Feeds a case to a new detector and merger. Returns `(fragment_index, ref,
/// auto_queued)` triples.
fn run_case(case: &Case, timings: &mut Vec<Duration>) -> Vec<(usize, String, bool)> {
    let mut detector = DirectDetector::new();
    let mut merger = DetectionMerger::new();
    // The default cooldown would clear `auto_queued` on a second hit in the
    // same case, so a later `"auto": true` could never be checked.
    merger.set_cooldown_ms(0);
    let mut emissions = Vec::new();
    for (i, fragment) in case.fragments.iter().enumerate() {
        let start = Instant::now();
        let merged = merger.merge(detector.detect(fragment), vec![]);
        timings.push(start.elapsed());
        for merged in merged {
            emissions.push((i, format_ref(&merged.detection), merged.auto_queued));
        }
    }
    // A quiet room after the last fragment sends a whole chapter no verse followed. Held
    // verses wait longer than this, so they stay held.
    let quiet = detector.release_held(Instant::now() + Duration::from_secs(2));
    for merged in merger.merge(quiet, vec![]) {
        emissions.push((case.fragments.len(), format_ref(&merged.detection), merged.auto_queued));
    }
    emissions
}

fn load(file: &str) -> CorpusFile {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/corpus")
        .join(file);
    let data = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&data).unwrap_or_else(|e| panic!("parse {}: {e}", path.display()))
}

#[test]
fn corpus() {
    run_corpus(&["positives.json", "negatives.json"]);
}

#[test]
fn sermon_corpus() {
    run_corpus(&["sermon.json"]);
}

fn run_corpus(files: &[&str]) {
    let mut failures: Vec<String> = Vec::new();
    let mut tally: BTreeMap<String, (u32, u32)> = BTreeMap::new(); // (pass, fail)
    let mut timings = Vec::new();
    let mut false_positives = 0;

    for file in files {
        for case in load(file).cases {
            let emitted = run_case(&case, &mut timings);
            let got: Vec<(usize, String)> =
                emitted.iter().map(|(i, name, _)| (*i, name.clone())).collect();
            let want: Vec<(usize, String)> = case
                .expect
                .iter()
                .map(|e| (e.after_fragment, e.reference.clone()))
                .collect();
            let auto_ok = case.expect.len() != emitted.len()
                || case
                    .expect
                    .iter()
                    .zip(&emitted)
                    .all(|(e, (_, _, auto))| !e.auto.is_some_and(|wanted| wanted != *auto));
            if case.category.starts_with("negative/") {
                false_positives += support::unexpected_emissions(&want, &got);
            }
            let entry = tally.entry(case.category.clone()).or_default();
            if got == want && auto_ok {
                entry.0 += 1;
            } else {
                entry.1 += 1;
                failures.push(format!(
                    "[{}] {}\n  fragments: {:?}\n  expected:  {:?} auto {:?}\n  got:       {:?}",
                    case.category,
                    case.name,
                    case.fragments,
                    want,
                    case.expect.iter().map(|e| e.auto).collect::<Vec<_>>(),
                    emitted
                ));
            }
        }
    }

    println!("\n=== reference corpus {files:?} by category ===");
    for (cat, (pass, fail)) in &tally {
        println!("{cat:<40} pass {pass:>3}  fail {fail:>3}");
    }
    println!("false-positive emissions on negatives: {false_positives}");
    support::report_timings(timings);

    support::check_failures(&failures);
}
