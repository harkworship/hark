//! Timings against a real Bible database. Ignored by default, since CI has no
//! database. Run with a copy, never the app's own data folder:
//!
//! `HARK_BIBLE_DB=/path/to/hark.db cargo test -p hark-bible --release --test live_contention -- --ignored --nocapture`

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use hark_bible::BibleDb;

/// Removes the temp user database when the test ends, even if it panics.
/// Declared before the database, so it drops after it.
struct UserDb(PathBuf);

impl Drop for UserDb {
    fn drop(&mut self) {
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", self.0.display()));
        }
    }
}

fn open() -> Option<(UserDb, Arc<BibleDb>)> {
    let Some(bundled) = std::env::var_os("HARK_BIBLE_DB").map(PathBuf::from) else {
        println!("skipped: set HARK_BIBLE_DB to a copy of hark.db to run this test");
        return None;
    };
    let user = std::env::temp_dir().join(format!(
        "hark-contention-{}-{}.db",
        std::thread::current().name().unwrap_or("test").replace("::", "-"),
        std::process::id()
    ));
    let guard = UserDb(user.clone());
    let db = BibleDb::open_with_user_db(&bundled, &user).expect("open the Bible database");
    Some((guard, Arc::new(db)))
}

/// Searches whose phrase and AND tiers find little, so the OR tier runs.
const OPERATOR_SEARCHES: &[&str] = &[
    "the lord said unto moses",
    "people come know going",
    "faith hope love",
    "shepherd want",
    // An accent the index strips, and a word with no English verses.
    "shépherd handout",
    "dios lord",
];

#[test]
#[ignore = "needs HARK_BIBLE_DB"]
fn operator_search_times() {
    let Some((_user, db)) = open() else { return };
    for q in OPERATOR_SEARCHES {
        db.search_verses_bm25(q, 20).unwrap();
        let start = Instant::now();
        let hits = db.search_verses_bm25(q, 20).unwrap();
        println!("search {q:?}: {:?}, {} verses", start.elapsed(), hits.len());
    }
}

/// How long live detection's chapter read waits while operator searches run
/// on another thread.
#[test]
#[ignore = "needs HARK_BIBLE_DB"]
fn chapter_read_during_operator_search() {
    let Some((_user, db)) = open() else { return };
    let idle = {
        let start = Instant::now();
        db.get_chapter(1, 19, 119).unwrap();
        start.elapsed()
    };
    let searcher = std::thread::spawn({
        let db = Arc::clone(&db);
        move || {
            for _ in 0..5 {
                for q in OPERATOR_SEARCHES {
                    db.search_verses_bm25(q, 20).unwrap();
                }
            }
        }
    });
    let mut waits = Vec::new();
    while !searcher.is_finished() {
        let start = Instant::now();
        db.get_chapter(1, 43, 3).unwrap();
        waits.push(start.elapsed());
        std::thread::sleep(Duration::from_millis(7));
    }
    searcher.join().unwrap();
    waits.sort();
    let pct = |p: usize| waits[(waits.len() - 1) * p / 100];
    println!(
        "chapter read: idle {idle:?}; during search p50 {:?}, p95 {:?}, max {:?} over {} reads",
        pct(50),
        pct(95),
        pct(100),
        waits.len()
    );
    assert!(pct(95) <= Duration::from_millis(5), "chapter read p95 over 5 ms");
    assert!(pct(100) <= Duration::from_millis(50), "chapter read max over 50 ms");
}

/// What the finder runs for one typed query: the prefix word search and the
/// BM25 tiers, on two threads at once.
const FINDER_QUERIES: &[&str] = &[
    "the lord said unto moses",
    "people come know going",
    "god so loved the world",
    "earthquake heaven people",
    "i can do all things through christ which strengtheneth me",
    "dios lord",
    "lord",
    "love",
];

/// Chapter reads every 7 ms, live detection every 50 ms and song detection
/// every 100 ms while two finder searches run in a loop. A read should never
/// wait for a search. The limits are loose so a busy CI machine passes.
#[test]
#[ignore = "needs HARK_BIBLE_DB"]
fn live_reads_during_finder_searches() {
    let Some((_user, db)) = open() else { return };
    let finder = |bm25: bool| {
        let db = Arc::clone(&db);
        std::thread::spawn(move || {
            for _ in 0..3 {
                for q in FINDER_QUERIES {
                    if bm25 {
                        db.search_verses_bm25(q, 15).unwrap();
                    } else {
                        let words: Vec<String> =
                            q.split_whitespace().map(|w| format!("\"{w}\"")).collect();
                        db.search_verses(&format!("{}*", words.join(" ")), 1, 30).unwrap();
                    }
                }
            }
        })
    };
    let (a, b) = (finder(true), finder(false));
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let detector = |every_ms: u64, work: fn(&BibleDb)| {
        let (db, stop) = (Arc::clone(&db), Arc::clone(&stop));
        std::thread::spawn(move || {
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                work(&db);
                std::thread::sleep(Duration::from_millis(every_ms));
            }
        })
    };
    let live = detector(50, |db| {
        db.search_verses_bm25_live("for god so loved the world that he gave", 10).unwrap();
    });
    let songs = detector(100, |db| {
        db.search_songs("amazing grace how sweet the sound", None, 5).unwrap();
    });
    let mut waits = Vec::new();
    while !(a.is_finished() && b.is_finished()) {
        let start = Instant::now();
        db.get_chapter(1, 43, 3).unwrap();
        waits.push(start.elapsed());
        std::thread::sleep(Duration::from_millis(7));
    }
    a.join().unwrap();
    b.join().unwrap();
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    live.join().unwrap();
    songs.join().unwrap();
    waits.sort();
    let pct = |p: usize| waits[(waits.len() - 1) * p / 100];
    println!(
        "chapter read during two finder searches: p50 {:?}, p95 {:?}, max {:?} over {} reads",
        pct(50),
        pct(95),
        pct(100),
        waits.len()
    );
    assert!(pct(95) <= Duration::from_millis(5), "chapter read p95 over 5 ms");
    assert!(pct(100) <= Duration::from_millis(50), "chapter read max over 50 ms");
}
