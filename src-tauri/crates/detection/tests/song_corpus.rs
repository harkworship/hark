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
//! cases use `"expect": []`.
//!
//! [`format_query`] writes Q as `"hymn-number:250"` for
//! `SongQuery::HymnNumber` and `"title:How Great Thou Art"` for
//! `SongQuery::Title`.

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

/// Feeds a case to a new spotter. Returns `(fragment_index, query)` pairs.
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
