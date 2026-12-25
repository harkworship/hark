//! Full-pipeline accuracy and speed bench for the verse path.
//!
//! Loads the real `EmbeddingGemma` model and verse vectors the way `lib.rs`
//! does, then runs the quote queries and the direct corpora through the same
//! steps `run_semantic_detection` takes. Paths come from env vars:
//! `HARK_BENCH_MODEL_DIR`, `HARK_BENCH_EMBED_DIR`, `HARK_BENCH_DB`,
//! `HARK_BENCH_QUERIES`, `HARK_BENCH_CORPUS_DIR`. `HARK_BENCH_OUT` is an
//! optional path for a JSON summary.
//!
//! `BibleDb::open` switches the file to WAL, which writes to it, so the bench
//! opens a temporary copy of the database and deletes it at the end.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Instant;

use hark_bible::BibleDb;
use hark_detection::semantic::embedder::TextEmbedder;
use hark_detection::semantic::index::VectorIndex;
use hark_detection::semantic::profile::{find_model_file, EmbeddingProfile, IndexManifest};
use hark_detection::{
    hybrid, Acceleration, Detection, DetectionMerger, DirectDetector,
    FlatVectorIndex, MergedDetection, OnnxEmbedder, SemanticDetector, VerseRef,
};
use serde::Deserialize;
use serde_json::{json, Value};

type Want = [i32; 3];

struct Bench {
    meaning: SemanticDetector,
    db: BibleDb,
}

#[derive(Default)]
struct Stages {
    fts: Vec<f64>,
    vector: Vec<f64>,
    map: Vec<f64>,
    combine: Vec<f64>,
    merge: Vec<f64>,
    e2e: Vec<f64>,
}

struct Sem {
    combined: Vec<Detection>,
    merged: Vec<MergedDetection>,
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn env_path(name: &str) -> PathBuf {
    std::env::var_os(name).map_or_else(|| panic!("set {name}"), PathBuf::from)
}

fn pct(samples: &[f64], p: f64) -> f64 {
    if samples.is_empty() {
        return f64::NAN;
    }
    let mut s = samples.to_vec();
    s.sort_by(f64::total_cmp);
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "a place in a short list of timings"
    )]
    let i = ((p / 100.0 * s.len() as f64).ceil() as usize).max(1) - 1;
    s[i]
}

fn proc_kb(key: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with(key)).map(str::to_owned))
        .and_then(|l| l.split_whitespace().nth(1).and_then(|v| v.parse().ok()))
        .unwrap_or(0)
}

/// Same chain as `lib.rs`: profile, ONNX embedder on CPU, manifest check, vector index.
fn load_meaning(model_dir: &Path, embed_dir: &Path) -> (SemanticDetector, f64, f64) {
    let t = Instant::now();
    let model = find_model_file(model_dir).expect("no model file in HARK_BENCH_MODEL_DIR");
    let profile = EmbeddingProfile::load(model_dir).expect("profile");
    let embedder = OnnxEmbedder::load_with_acceleration(
        &model,
        &model_dir.join("tokenizer.json"),
        profile,
        Acceleration::Cpu,
    )
    .expect("load embedder");
    let model_ms = ms(t);
    let t = Instant::now();
    let (bin, ids) = (
        embed_dir.join("verses.bin"),
        embed_dir.join("verses-ids.bin"),
    );
    let dim = embedder.dimension();
    let manifest = IndexManifest::load(&bin).expect("manifest");
    assert!(
        manifest.profile.same_space(embedder.profile()) && manifest.dimension == dim,
        "vectors do not match the model"
    );
    let index = FlatVectorIndex::load(&bin, &ids, dim, manifest.format).expect("load index");
    println!(
        "model on {}, {} vectors, {dim} dims",
        embedder.device_label(),
        index.len()
    );
    let meaning = SemanticDetector::new(Box::new(embedder), Box::new(index));
    (meaning, model_ms, ms(t))
}

/// Drops verses the direct detector emitted recently (step 6).
fn drop_recent(combined: &mut Vec<Detection>, direct: &DirectDetector) {
    combined.retain(|d| {
        !direct.recent_detections().iter().any(|r| {
            r.book_number == d.verse_ref.book_number
                && r.chapter == d.verse_ref.chapter
                && r.verse_start == d.verse_ref.verse_start
        })
    });
}

/// Steps 1-7 of `run_semantic_detection`. `None` when step 1 skips the text.
fn semantic(
    b: &mut Bench,
    text: &str,
    direct: &DirectDetector,
    merger: &mut DetectionMerger,
    st: &mut Stages,
) -> Option<Sem> {
    let t0 = Instant::now();
    if hark_bible::significant_word_count(text) < 2 {
        return None;
    }
    let t = Instant::now();
    let fts = b.db.search_verses_bm25_live(text, 10).unwrap_or_default();
    st.fts.push(ms(t));
    let t = Instant::now();
    let raw = b.meaning.search(text).expect("search by meaning").detections;
    st.vector.push(ms(t));
    let t = Instant::now();
    let vector: Vec<Detection> = raw
        .into_iter()
        .filter_map(|mut d| {
            let v = b.db.get_verse_by_id(d.verse_id?).ok().flatten()?;
            d.verse_ref = VerseRef {
                book_number: v.book_number,
                book_name: v.book_name,
                chapter: v.chapter,
                verse_start: v.verse,
                verse_end: None,
            };
            Some(d)
        })
        .collect();
    st.map.push(ms(t));
    let t = Instant::now();
    #[expect(clippy::cast_possible_truncation, reason = "good for 584 million years")]
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut combined = hybrid::combine_semantic(text, &fts, vector, now_ms);
    st.combine.push(ms(t));
    drop_recent(&mut combined, direct);
    let t = Instant::now();
    let emitted = merger.merge(vec![], combined.clone());
    st.merge.push(ms(t));
    st.e2e.push(ms(t0));
    Some(Sem {
        combined,
        merged: emitted,
    })
}

fn fresh_merger() -> DetectionMerger {
    let mut m = DetectionMerger::new();
    m.set_cooldown_ms(0); // the default cooldown would clear auto_queued on later hits
    m
}

fn hit(d: &Detection, want: &[Want]) -> bool {
    let r = &d.verse_ref;
    !d.is_chapter_only
        && want.iter().any(|[bk, ch, v]| {
            r.book_number == *bk
                && r.chapter == *ch
                && (r.verse_start..=r.verse_end.unwrap_or(r.verse_start)).contains(v)
        })
}

fn wrong_auto(m: &[MergedDetection], want: &[Want]) -> bool {
    m.iter().any(|x| x.auto_queued && !hit(&x.detection, want))
}

fn label(d: &Detection) -> String {
    let r = &d.verse_ref;
    format!(
        "{} {}:{} ({:.2})",
        r.book_name, r.chapter, r.verse_start, d.confidence
    )
}

#[derive(Default)]
struct Tally {
    n: u32,
    sem_first: u32,
    sem_top5: u32,
    sem_wrong_auto: u32,
    dir_hit: u32,
    dir_wrong_auto: u32,
    both_first: u32,
    both_wrong_auto: u32,
}

fn quote_pass(
    b: &mut Bench,
    queries: &[(String, String, Vec<Want>)],
    st: &mut Stages,
    tally: Option<&mut BTreeMap<String, Tally>>,
    notes: &mut Vec<String>,
) {
    let mut tally = tally;
    for (cat, text, want) in queries {
        let mut direct = DirectDetector::new();
        let dets = direct.detect(text);
        let dir_merged = fresh_merger().merge(dets.clone(), vec![]);
        let sem = semantic(b, text, &DirectDetector::new(), &mut fresh_merger(), st);
        let Some(t) = tally.as_deref_mut() else {
            continue;
        };
        let (combined, merged) = sem.map_or((vec![], vec![]), |s| (s.combined, s.merged));
        // The app merges the direct hits first, then the semantic ones, on one
        // shared merger. Semantic drops what direct just emitted before that.
        let mut for_both = combined.clone();
        drop_recent(&mut for_both, &direct);
        let mut shared = fresh_merger();
        let mut both = shared.merge(dets, vec![]);
        both.extend(shared.merge(vec![], for_both));
        let e = t.entry(cat.clone()).or_default();
        e.n += 1;
        e.sem_first += u32::from(merged.first().is_some_and(|m| hit(&m.detection, want)));
        e.sem_top5 += u32::from(combined.iter().take(5).any(|d| hit(d, want)));
        e.sem_wrong_auto += u32::from(wrong_auto(&merged, want));
        e.dir_hit += u32::from(dir_merged.iter().any(|m| hit(&m.detection, want)));
        e.dir_wrong_auto += u32::from(wrong_auto(&dir_merged, want));
        e.both_first += u32::from(both.first().is_some_and(|m| hit(&m.detection, want)));
        e.both_wrong_auto += u32::from(wrong_auto(&both, want));
        for (path, list) in [
            ("semantic", &merged),
            ("direct", &dir_merged),
            ("both", &both),
        ] {
            for m in list
                .iter()
                .filter(|m| m.auto_queued && !hit(&m.detection, want))
            {
                notes.push(format!(
                    "WRONG AUTO [{path}] [{cat}] {text:?} -> {} (want {want:?})",
                    label(&m.detection)
                ));
            }
        }
    }
}

#[derive(Deserialize)]
struct CorpusFile {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    category: String,
    fragments: Vec<String>,
    expect: Vec<Expect>,
}

#[derive(Deserialize)]
struct Expect {
    after_fragment: usize,
    #[serde(rename = "ref")]
    reference: String,
    auto: Option<bool>,
}

fn format_ref(d: &Detection) -> String {
    let r = &d.verse_ref;
    match (d.is_chapter_only, r.verse_end) {
        (true, _) => format!("{} {}", r.book_name, r.chapter),
        (false, Some(end)) => format!("{} {}:{}-{}", r.book_name, r.chapter, r.verse_start, end),
        (false, None) => format!("{} {}:{}", r.book_name, r.chapter, r.verse_start),
    }
}

#[derive(Default)]
struct Corpus {
    cases: u32,
    passed: u32,
    found: u32,
    missed: u32,
    false_refs_neg: u32,
    extra_pos: u32,
    wrong_auto: u32,
    frag_ms: Vec<f64>,
}

fn direct_corpus(cases: &[Case], notes: &mut Vec<String>) -> Corpus {
    let mut c = Corpus::default();
    for case in cases {
        let (mut det, mut merger) = (DirectDetector::new(), fresh_merger());
        let mut got: Vec<(usize, String, bool)> = vec![];
        for (i, f) in case.fragments.iter().enumerate() {
            let t = Instant::now();
            let emitted = merger.merge(det.detect(f), vec![]);
            c.frag_ms.push(ms(t));
            got.extend(
                emitted
                    .iter()
                    .map(|m| (i, format_ref(&m.detection), m.auto_queued)),
            );
        }
        let mut used = vec![false; got.len()];
        let (mut ok, mut wrong_auto) = (true, 0);
        for e in &case.expect {
            let slot = got
                .iter()
                .enumerate()
                .position(|(k, g)| !used[k] && g.0 == e.after_fragment && g.1 == e.reference);
            if let Some(k) = slot {
                used[k] = true;
                c.found += 1;
                if e.auto.is_some_and(|w| w != got[k].2) {
                    ok = false;
                    wrong_auto += u32::from(got[k].2);
                }
            } else {
                c.missed += 1;
                ok = false;
            }
        }
        for g in got.iter().zip(&used).filter(|(_, u)| !**u).map(|(g, _)| g) {
            ok = false;
            wrong_auto += u32::from(g.2);
            if case.category.starts_with("negative/") {
                c.false_refs_neg += 1;
            } else {
                c.extra_pos += 1;
            }
            notes.push(format!(
                "DIRECT EXTRA [{}] {}: {} auto={}",
                case.category, case.name, g.1, g.2
            ));
        }
        c.wrong_auto += wrong_auto;
        c.cases += 1;
        c.passed += u32::from(ok);
        if !ok {
            notes.push(format!(
                "DIRECT FAIL [{}] {}: want {:?} got {:?}",
                case.category,
                case.name,
                case.expect
                    .iter()
                    .map(|e| (e.after_fragment, &e.reference))
                    .collect::<Vec<_>>(),
                got
            ));
        }
    }
    c
}

/// Every negative fragment through steps 1-7. Returns (fragments, skipped, cards, auto-queues).
fn negatives_semantic(
    b: &mut Bench,
    cases: &[Case],
    notes: &mut Vec<String>,
) -> (u32, u32, u32, u32) {
    let (mut frags, mut skipped, mut cards, mut autos) = (0, 0, 0, 0);
    let mut st = Stages::default();
    for case in cases.iter().filter(|c| c.category.starts_with("negative/")) {
        let (mut det, mut merger) = (DirectDetector::new(), fresh_merger());
        for f in &case.fragments {
            let d = det.detect(f);
            merger.merge(d, vec![]);
            frags += 1;
            let Some(s) = semantic(b, f, &det, &mut merger, &mut st) else {
                skipped += 1;
                continue;
            };
            if !s.merged.is_empty() {
                cards += 1;
                autos += u32::from(s.merged.iter().any(|m| m.auto_queued));
                notes.push(format!(
                    "NEG CARD [{}] {f:?} -> {}",
                    case.category,
                    s.merged
                        .iter()
                        .map(|m| format!(
                            "{}{}",
                            label(&m.detection),
                            if m.auto_queued { " AUTO" } else { "" }
                        ))
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        }
    }
    (frags, skipped, cards, autos)
}

/// The semantic path over every corpus fragment, in order, the way the app
/// sees a sermon: direct detector and merger per case, semantic after direct.
fn semantic_over_corpus(b: &mut Bench, cases: &[Case]) -> Stages {
    let mut st = Stages::default();
    for case in cases {
        let (mut det, mut merger) = (DirectDetector::new(), fresh_merger());
        for f in &case.fragments {
            merger.merge(det.detect(f), vec![]);
            semantic(b, f, &det, &mut merger, &mut st);
        }
    }
    st
}

fn stage_json(st: &Stages) -> Value {
    let one = |v: &[f64]| json!({ "n": v.len(), "p50_ms": pct(v, 50.0), "p95_ms": pct(v, 95.0) });
    json!({ "fts": one(&st.fts), "embed_vector": one(&st.vector), "id_map": one(&st.map), "combine": one(&st.combine), "merge": one(&st.merge), "end_to_end": one(&st.e2e) })
}

#[expect(clippy::too_many_lines, reason = "a straight run of load, passes and report")]
fn main() {
    let (model_dir, embed_dir) = (
        env_path("HARK_BENCH_MODEL_DIR"),
        env_path("HARK_BENCH_EMBED_DIR"),
    );
    let tmp_db = std::env::temp_dir().join(format!("hark-bench-{}.db", std::process::id()));
    std::fs::copy(env_path("HARK_BENCH_DB"), &tmp_db).expect("copy db");
    let db = BibleDb::open(&tmp_db).expect("open db copy");

    let (meaning, model_ms, index_ms) = load_meaning(&model_dir, &embed_dir);
    let (rss_load, hwm_load) = (proc_kb("VmRSS:"), proc_kb("VmHWM:"));
    let mut b = Bench { meaning, db };

    let raw: Vec<(String, String, Vec<Want>)> = serde_json::from_str(
        &std::fs::read_to_string(env_path("HARK_BENCH_QUERIES")).expect("queries"),
    )
    .expect("parse queries");
    let mut cases: Vec<Case> = vec![];
    let mut files: Vec<PathBuf> = std::fs::read_dir(env_path("HARK_BENCH_CORPUS_DIR"))
        .expect("corpus dir")
        .filter_map(|e| Some(e.ok()?.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    for f in &files {
        let file: CorpusFile =
            serde_json::from_str(&std::fs::read_to_string(f).expect("corpus file"))
                .expect("parse corpus");
        cases.extend(file.cases);
    }

    // Cold: the very first query, then warm-up, then three timed passes.
    let mut cold = Stages::default();
    quote_pass(&mut b, &raw[..1], &mut cold, None, &mut vec![]);
    quote_pass(
        &mut b,
        &raw[1..5],
        &mut Stages::default(),
        None,
        &mut vec![],
    );
    let (mut st, mut tally, mut notes) = (Stages::default(), BTreeMap::new(), vec![]);
    quote_pass(&mut b, &raw, &mut st, Some(&mut tally), &mut notes);
    quote_pass(&mut b, &raw, &mut st, None, &mut vec![]);
    quote_pass(&mut b, &raw, &mut st, None, &mut vec![]);

    let corpus = direct_corpus(&cases, &mut notes);
    let (neg_frags, neg_skipped, neg_cards, neg_autos) =
        negatives_semantic(&mut b, &cases, &mut notes);
    let corpus_sem = semantic_over_corpus(&mut b, &cases);
    let (rss_end, hwm_end) = (proc_kb("VmRSS:"), proc_kb("VmHWM:"));

    let mut o = String::new();
    let mut total = Tally::default();
    let _ = writeln!(
        o,
        "Merger cooldown is 0 ms here. The bench runs faster than real time, so the app's 2.5 s \
         cooldown would suppress hits across unrelated queries."
    );
    let _ = writeln!(
        o,
        "\n== Quote queries (steps 1-7 semantic | direct only | direct+semantic merged) =="
    );
    let _ = writeln!(
        o,
        "{:<12} {:>3} | {:>5} {:>5} {:>9} | {:>5} {:>9} | {:>5} {:>9}",
        "category", "n", "first", "top5", "wrongAuto", "dHit", "wrongAuto", "first", "wrongAuto"
    );
    let row = |name: &str, t: &Tally| {
        format!(
            "{name:<12} {:>3} | {:>5} {:>5} {:>9} | {:>5} {:>9} | {:>5} {:>9}",
            t.n,
            t.sem_first,
            t.sem_top5,
            t.sem_wrong_auto,
            t.dir_hit,
            t.dir_wrong_auto,
            t.both_first,
            t.both_wrong_auto
        )
    };
    for (cat, t) in &tally {
        let _ = writeln!(o, "{}", row(cat, t));
        total.n += t.n;
        total.sem_first += t.sem_first;
        total.sem_top5 += t.sem_top5;
        total.sem_wrong_auto += t.sem_wrong_auto;
        total.dir_hit += t.dir_hit;
        total.dir_wrong_auto += t.dir_wrong_auto;
        total.both_first += t.both_first;
        total.both_wrong_auto += t.both_wrong_auto;
    }
    let _ = writeln!(o, "{}", row("TOTAL", &total));
    let _ = writeln!(
        o,
        "\n== Direct corpora ({} cases from {} files) ==",
        corpus.cases,
        files.len()
    );
    let _ = writeln!(o, "cases passed {}/{}  found {}  missed {}  false refs on negatives {}  extra refs on positives {}  wrong auto-queues {}", corpus.passed, corpus.cases, corpus.found, corpus.missed, corpus.false_refs_neg, corpus.extra_pos, corpus.wrong_auto);
    let _ = writeln!(o, "\n== Negatives through semantic path ==");
    let _ = writeln!(o, "fragments {neg_frags}  skipped by step 1 {neg_skipped}  false cards {neg_cards}  of which auto-queued {neg_autos}");
    let _ = writeln!(
        o,
        "\n== Speed, ms (warm, {} quote queries, three passes; steps 1-7) ==",
        st.e2e.len()
    );
    let _ = writeln!(
        o,
        "{:<22} {:>9} {:>9} {:>9}",
        "stage", "p50", "p95", "cold(1st)"
    );
    let stage_rows: [(&str, &Vec<f64>, &Vec<f64>); 6] = [
        ("FTS", &st.fts, &cold.fts),
        ("embed+vector search", &st.vector, &cold.vector),
        ("id mapping", &st.map, &cold.map),
        ("combine", &st.combine, &cold.combine),
        ("merge", &st.merge, &cold.merge),
        ("end to end", &st.e2e, &cold.e2e),
    ];
    for (name, v, c) in stage_rows {
        let _ = writeln!(
            o,
            "{name:<22} {:>9.3} {:>9.3} {:>9.3}",
            pct(v, 50.0),
            pct(v, 95.0),
            c.first().copied().unwrap_or(f64::NAN)
        );
    }
    let _ = writeln!(
        o,
        "{:<22} {:>9.3} {:>9.3}   ({} corpus fragments past step 1; steps 1-7, not cold)",
        "semantic, corpus",
        pct(&corpus_sem.e2e, 50.0),
        pct(&corpus_sem.e2e, 95.0),
        corpus_sem.e2e.len()
    );
    let _ = writeln!(
        o,
        "{:<22} {:>9.4} {:>9.4}   ({} fragments)",
        "direct per fragment",
        pct(&corpus.frag_ms, 50.0),
        pct(&corpus.frag_ms, 95.0),
        corpus.frag_ms.len()
    );
    let _ = writeln!(
        o,
        "model load {model_ms:.0} ms, index load {index_ms:.0} ms"
    );
    let _ = writeln!(
        o,
        "RSS after load {} MB (HWM {} MB), RSS at end {} MB, peak HWM {} MB",
        rss_load / 1024,
        hwm_load / 1024,
        rss_end / 1024,
        hwm_end / 1024
    );
    let _ = writeln!(o, "\n== Notes ({}) ==", notes.len());
    for n in &notes {
        let _ = writeln!(o, "{n}");
    }
    print!("{o}");

    if let Some(path) = std::env::var_os("HARK_BENCH_OUT") {
        let cat = |t: &Tally| json!({ "n": t.n, "semantic_first": t.sem_first, "semantic_top5": t.sem_top5, "semantic_wrong_auto": t.sem_wrong_auto, "direct_hit": t.dir_hit, "direct_wrong_auto": t.dir_wrong_auto, "both_first": t.both_first, "both_wrong_auto": t.both_wrong_auto });
        let by_cat: BTreeMap<_, _> = tally.iter().map(|(k, t)| (k.clone(), cat(t))).collect();
        let summary = json!({
            "quotes": { "total": cat(&total), "by_category": by_cat },
            "corpus": { "cases": corpus.cases, "passed": corpus.passed, "found": corpus.found, "missed": corpus.missed, "false_refs_negatives": corpus.false_refs_neg, "extra_refs_positives": corpus.extra_pos, "wrong_auto": corpus.wrong_auto },
            "negatives_semantic": { "fragments": neg_frags, "skipped": neg_skipped, "cards": neg_cards, "auto_queued": neg_autos },
            "speed_ms": stage_json(&st),
            "semantic_corpus_ms": stage_json(&corpus_sem),
            "cold_first_query_ms": stage_json(&cold),
            "direct_fragment_ms": { "n": corpus.frag_ms.len(), "p50": pct(&corpus.frag_ms, 50.0), "p95": pct(&corpus.frag_ms, 95.0) },
            "load_ms": { "model": model_ms, "index": index_ms },
            "rss_mb": { "after_load": rss_load / 1024, "hwm_after_load": hwm_load / 1024, "end": rss_end / 1024, "peak": hwm_end / 1024 },
            "notes": notes,
        });
        std::fs::write(path, serde_json::to_string_pretty(&summary).expect("json"))
            .expect("write HARK_BENCH_OUT");
    }
    for ext in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{ext}", tmp_db.display()));
    }
}
