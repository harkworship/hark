//! Whether the finder's meaning search puts the verse a sermon paraphrase means
//! first. Ignored by default, since CI has no database. Run with a copy, never
//! the app's own data folder:
//!
//! `HARK_BIBLE_DB=/path/to/hark.db cargo test -p hark-bible --release --test search_ranking -- --ignored --nocapture`

use std::path::PathBuf;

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

fn open() -> Option<(UserDb, BibleDb)> {
    let Some(bundled) = std::env::var_os("HARK_BIBLE_DB").map(PathBuf::from) else {
        println!("skipped: set HARK_BIBLE_DB to a copy of hark.db to run this test");
        return None;
    };
    let user = std::env::temp_dir().join(format!("hark-ranking-{}.db", std::process::id()));
    let guard = UserDb(user.clone());
    let db = BibleDb::open_with_user_db(&bundled, &user).expect("open the Bible database");
    Some((guard, db))
}

/// The finder's limit for a meaning search.
const LIMIT: usize = 15;

struct Case {
    query: &'static str,
    /// Book number, chapter, verse.
    verse: (i32, i32, i32),
    /// The best rank the case must reach: 1, or 3 where first is out of reach.
    within: usize,
}

const fn case(query: &'static str, verse: (i32, i32, i32), within: usize) -> Case {
    Case { query, verse, within }
}

const CASES: &[Case] = &[
    // Modern wording of a famous verse.
    // Top 3: 1 John 4:9 says almost the same and ranks first.
    case("god loved the world so much that he gave his only son", (43, 3, 16), 3),
    // Top 3: its KJV row with "unto" is not among the rows the word search returns, so it
    // counts two of "whatever", "unto" and "lord", ties with Judges 11:24 and Haggai 2:14,
    // and BM25 puts both above it. "do" is a stop word.
    case("whatever you do do it as unto the lord", (51, 3, 23), 3),
    case("love your enemies and pray for those who persecute you", (40, 5, 44), 1),
    // Top 3: the same limit. Matthew 11:28's rows with "labor" are not among the rows
    // returned, so it counts two words, ties with Genesis 49:15, and BM25 puts Genesis first.
    case("labor burdened burdens", (40, 11, 28), 3),
    case("those who wait on the lord will renew their strength like eagles", (23, 40, 31), 1),
    // A story in the preacher's words.
    // Top 3: Jeremiah 49:23 holds "calmed", "storm" and "sea" in one Amplified row, so it
    // ranks first, and Matthew 8:24 follows. See the ranking notes in the PR.
    case("jesus calmed the storm on the sea", (19, 107, 29), 3),
    case("david killed goliath with a sling and a stone", (9, 17, 50), 1),
    case("peter walked on the water to jesus", (40, 14, 29), 1),
    case("zacchaeus climbed up a tree to see jesus", (42, 19, 4), 1),
    case("the father ran to his son and hugged him and kissed him", (42, 15, 20), 1),
    // Contractions and "'s".
    case("what's the point of gaining the whole world and losing your soul", (41, 8, 36), 1),
    case("god's word is a lamp to my feet", (19, 119, 105), 1),
    case("the lord is my shepherd i won't want for anything", (19, 23, 1), 1),
    // A short recall of three words.
    case("love your enemies", (40, 5, 44), 1),
    case("all things work together", (45, 8, 28), 1),
    // A long quote with one word wrong ("daughter" for "Son").
    case(
        "for god so loved the world that he gave his only begotten daughter that \
         whosoever believeth in him should not perish but have everlasting life",
        (43, 3, 16),
        1,
    ),
];

#[test]
#[ignore = "needs HARK_BIBLE_DB"]
fn paraphrases_find_the_verse_they_mean() {
    let Some((_user, db)) = open() else { return };
    let mut misses = Vec::new();
    for c in CASES {
        let hits = db.search_verses_bm25(c.query, LIMIT).unwrap();
        let rank = hits.iter().position(|h| (h.book_number, h.chapter, h.verse) == c.verse);
        let shown = rank.map_or("not found".to_string(), |r| format!("rank {}", r + 1));
        println!("{:?}: {shown}, wanted within {}", c.query, c.within);
        if rank.is_none_or(|r| r >= c.within) {
            misses.push(c.query);
        }
    }
    assert!(misses.is_empty(), "verse not within its rank for: {misses:#?}");
}
