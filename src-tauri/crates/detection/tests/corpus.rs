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
//! where N is the 0-based index of the fragment that should emit, and a range
//! is written `Book C:V-V`. Negative cases use `"expect": []`.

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

/// Feeds a case to a new detector and merger. Returns `(fragment_index, ref)`
/// pairs.
fn run_case(case: &Case) -> Vec<(usize, String)> {
    let mut detector = DirectDetector::new();
    // One merger per case on purpose. Its cooldown only changes
    // `auto_queued`, never whether something is emitted.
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
