//! Runs the labeled song corpus through [`SongSpotter`], covering hymn
//! numbers and cued song titles. It works the same way as `corpus.rs`.
//!
//! Each case is a list of transcript fragments, split the way STT delivers
//! them, plus the exact emissions expected. The test fails if a negative
//! case emits anything at all, because a false positive ends up on the
//! congregation's screen. It also fails if a positive case misses or
//! mislabels its query.
//!
//! Run with `-- --nocapture` to print results per category.
//!
//! Each case in the JSON has `name`, a `category` starting with `positive/`
//! or `negative/`, `fragments` with one string per STT fragment, and
//! `expect`. `expect` is a list of `{ "after_fragment": N, "query": Q }`
//! where N is the 0-based index of the fragment that should emit. Negative
//! cases use `"expect": []`. A title expectation may add `"cued": true` or
//! `false`, and then the case passes only when the title's cued flag matches.
//!
//! [`format_query`] writes Q as `"hymn-number:250"` for
//! `SongQuery::HymnNumber` and `"title:How Great Thou Art"` for
//! `SongQuery::Title`.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant};

use hark_detection::{SongQuery, SongSpotter};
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
    query: String,
    cued: Option<bool>,
}

/// The query as text, plus the cued flag when it is a title or whether a code is sure.
fn format_query(q: &SongQuery) -> (String, Option<bool>) {
    match q {
        SongQuery::HymnNumber { number, .. } => (format!("hymn-number:{number}"), None),
        SongQuery::HymnCard { number, .. } => (format!("hymn-card:{number}"), None),
        SongQuery::Title(t) => (format!("title:{}", t.text), Some(t.cued)),
        SongQuery::HymnCode { code, sure, .. } => (format!("hymn-code:{code}"), Some(*sure)),
    }
}

/// Feeds a case to a new spotter. Returns `(fragment_index, query, cued)`.
fn run_case(case: &Case, timings: &mut Vec<Duration>) -> Vec<(usize, String, Option<bool>)> {
    let mut spotter = SongSpotter::new();
    let mut emissions = Vec::new();
    for (i, fragment) in case.fragments.iter().enumerate() {
        let start = Instant::now();
        let queries = spotter.spot(fragment);
        timings.push(start.elapsed());
        for q in queries {
            let (text, cued) = format_query(&q);
            emissions.push((i, text, cued));
        }
    }
    emissions
}

fn load(file: &str) -> CorpusFile {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/song_corpus")
        .join(file);
    let data = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&data).unwrap_or_else(|e| panic!("parse {}: {e}", path.display()))
}

#[test]
fn song_corpus() {
    run_corpus(&["positives.json", "negatives.json"]);
}

#[test]
fn service_corpus() {
    run_corpus(&["service.json"]);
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
                emitted.iter().map(|(i, text, _)| (*i, text.clone())).collect();
            let cued_ok = case.expect.iter().zip(&emitted).all(|(want, (_, _, cued))| {
                want.cued.is_none() || want.cued == *cued
            });
            let want: Vec<(usize, String)> = case
                .expect
                .iter()
                .map(|e| (e.after_fragment, e.query.clone()))
                .collect();
            if case.category.starts_with("negative/") {
                false_positives += support::unexpected_emissions(&want, &got);
            }
            let entry = tally.entry(case.category.clone()).or_default();
            if got == want && cued_ok {
                entry.0 += 1;
            } else {
                entry.1 += 1;
                failures.push(format!(
                    "[{}] {}\n  fragments: {:?}\n  expected:  {:?}\n  got:       {:?}\n  \
                     cued: {:?}",
                    case.category,
                    case.name,
                    case.fragments,
                    want,
                    got,
                    emitted.iter().map(|e| e.2).collect::<Vec<_>>()
                ));
            }
        }
    }

    println!("\n=== song corpus {files:?} by category ===");
    for (cat, (pass, fail)) in &tally {
        println!("{cat:<40} pass {pass:>3}  fail {fail:>3}");
    }
    println!("false-positive emissions on negatives: {false_positives}");
    support::report_timings(timings);

    support::check_failures(&failures);
}
