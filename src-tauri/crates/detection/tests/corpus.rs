//! Labeled-corpus integration test for the direct detection path.
//!
//! Cases are streams of transcript fragments (matching real STT delivery)
//! with the exact emissions they must produce. Two hard gates:
//! - a negative case that emits anything fails the build (zero false positives)
//! - a positive case that misses or mislabels its reference fails the build
//!
//! Run with `-- --nocapture` to see the per-category results table.
//!
//! JSON schema per case: `name`, `category` ("positive/..." or "negative/..."),
//! `fragments` (the transcript stream, one string per STT fragment), and
//! `expect` — a list of `{ "after_fragment": <0-based fragment index that
//! produces the emission>, "ref": "Book C:V" or "Book C:V-V" }`. Negative
//! cases use `"expect": []`.

use std::collections::BTreeMap;
use std::path::Path;

use hark_detection::{Detection, DetectionMerger, DirectDetector};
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
    #[serde(rename = "ref")]
    reference: String,
}

fn format_ref(d: &Detection) -> String {
    let vr = &d.verse_ref;
    match vr.verse_end {
        Some(end) => format!("{} {}:{}-{}", vr.book_name, vr.chapter, vr.verse_start, end),
        None => format!("{} {}:{}", vr.book_name, vr.chapter, vr.verse_start),
    }
}

/// Replay a case through a fresh detector+merger; collect (`fragment_index`, ref).
fn run_case(case: &Case) -> Vec<(usize, String)> {
    let mut detector = DirectDetector::new();
    // Cooldown only affects `auto_queued`; emission presence is unaffected.
    // A shared merger across fragments within one case is intentional.
    let mut merger = DetectionMerger::new();
    let mut emissions = Vec::new();
    for (i, fragment) in case.fragments.iter().enumerate() {
        let detections = detector.detect(fragment);
        for merged in merger.merge(detections, vec![]) {
            emissions.push((i, format_ref(&merged.detection)));
        }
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
    let mut failures: Vec<String> = Vec::new();
    let mut tally: BTreeMap<String, (u32, u32)> = BTreeMap::new(); // (pass, fail)

    for file in ["positives.json", "negatives.json"] {
        for case in load(file).cases {
            let got = run_case(&case);
            let want: Vec<(usize, String)> = case
                .expect
                .iter()
                .map(|e| (e.after_fragment, e.reference.clone()))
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

    println!("\n=== corpus results by category ===");
    for (cat, (pass, fail)) in &tally {
        println!("{cat:<40} pass {pass:>3}  fail {fail:>3}");
    }

    assert!(
        failures.is_empty(),
        "\n{} corpus failure(s):\n\n{}",
        failures.len(),
        failures.join("\n\n")
    );
}
