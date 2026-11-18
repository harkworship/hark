//! Labeled-corpus integration test for the [`SongSpotter`] (hymn numbers and
//! cued song titles).
//!
//! Mirrors the verse `corpus.rs` runner exactly: each case is a stream of
//! transcript fragments (matching real STT delivery) replayed through a fresh
//! [`SongSpotter`], with the exact emissions it must produce. Two hard gates:
//! - a negative case that emits anything fails the build (zero false positives —
//!   false positives reach a congregation's screen)
//! - a positive case that misses or mislabels its query fails the build
//!
//! Run with `-- --nocapture` to see the per-category results table.
//!
//! JSON schema per case: `name`, `category` ("positive/..." or "negative/..."),
//! `fragments` (the transcript stream, one string per STT fragment), and
//! `expect` — a list of `{ "after_fragment": <0-based fragment index that
//! produces the emission>, "query": "hymn-number:250" | "title:How Great Thou
//! Art" }`. Negative cases use `"expect": []`.
//!
//! Query string encoding (see [`format_query`]):
//! - `SongQuery::HymnNumber { number, .. }` → `"hymn-number:{number}"`
//! - `SongQuery::Title(t)` → `"title:{t.text}"`

use std::collections::BTreeMap;
use std::path::Path;

use hark_detection::{SongQuery, SongSpotter};
use serde::Deserialize;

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
}

fn format_query(q: &SongQuery) -> String {
    match q {
        SongQuery::HymnNumber { number, .. } => format!("hymn-number:{number}"),
        SongQuery::Title(t) => format!("title:{}", t.text),
    }
}

/// Replay a case through a fresh spotter; collect (`fragment_index`, query).
fn run_case(case: &Case) -> Vec<(usize, String)> {
    let mut spotter = SongSpotter::new();
    let mut emissions = Vec::new();
    for (i, fragment) in case.fragments.iter().enumerate() {
        for q in spotter.spot(fragment) {
            emissions.push((i, format_query(&q)));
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
    let mut failures: Vec<String> = Vec::new();
    let mut tally: BTreeMap<String, (u32, u32)> = BTreeMap::new(); // (pass, fail)

    for file in ["positives.json", "negatives.json"] {
        for case in load(file).cases {
            let got = run_case(&case);
            let want: Vec<(usize, String)> = case
                .expect
                .iter()
                .map(|e| (e.after_fragment, e.query.clone()))
                .collect();
            let entry = tally.entry(case.category.clone()).or_default();
            if got == want {
                entry.0 += 1;
            } else {
                entry.1 += 1;
                failures.push(format!(
                    "[{}] {}\n  fragments: {:?}\n  expected:  {:?}\n  got:       {:?}",
                    case.category, case.name, case.fragments, want, got
                ));
            }
        }
    }

    println!("\n=== song corpus results by category ===");
    for (cat, (pass, fail)) in &tally {
        println!("{cat:<40} pass {pass:>3}  fail {fail:>3}");
    }

    assert!(
        failures.is_empty(),
        "\n{} song corpus failure(s):\n\n{}",
        failures.len(),
        failures.join("\n\n")
    );
}
