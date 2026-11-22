//! Timings against a real Bible database. Ignored by default, since CI has no
//! database. Run with a copy, never the app's own data folder:
//!
//! `HARK_BIBLE_DB=/path/to/hark.db cargo test -p hark-bible --release --test live_contention -- --ignored --nocapture`

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use hark_bible::BibleDb;

fn open() -> Option<(Arc<BibleDb>, PathBuf)> {
    let bundled = PathBuf::from(std::env::var_os("HARK_BIBLE_DB")?);
    let user = std::env::temp_dir().join(format!(
        "hark-contention-{}-{}.db",
        std::thread::current().name().unwrap_or("test").replace("::", "-"),
        std::process::id()
    ));
    let db = BibleDb::open_with_user_db(&bundled, &user).expect("open the Bible database");
    Some((Arc::new(db), user))
}

fn remove(user: &Path) {
    for ext in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{ext}", user.display()));
    }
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
    let Some((db, user)) = open() else { return };
    for q in OPERATOR_SEARCHES {
        db.search_verses_bm25(q, 20).unwrap();
        let start = Instant::now();
        let hits = db.search_verses_bm25(q, 20).unwrap();
        println!("search {q:?}: {:?}, {} verses", start.elapsed(), hits.len());
    }
    drop(db);
    remove(&user);
}

/// How long live detection's chapter read waits while operator searches run
/// on another thread.
#[test]
#[ignore = "needs HARK_BIBLE_DB"]
fn chapter_read_during_operator_search() {
    let Some((db, user)) = open() else { return };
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
    drop(db);
    remove(&user);
}
