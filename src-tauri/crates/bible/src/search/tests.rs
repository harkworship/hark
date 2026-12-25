use super::*;

#[test]
fn significant_word_count_filters_stop_words() {
    // "for", "so" and "the" are stop words, leaving God, loved, world.
    assert_eq!(significant_word_count("for God so loved the world"), 3);
    // A contraction is never searched, so it doesn't count either.
    assert_eq!(significant_word_count("it's the Lord's"), 1);
}

#[test]
fn distinct_significant_word_count_ignores_repeats() {
    let said = "God is good all the time, and all the time God is good.";
    assert_eq!(significant_word_count(said), 6);
    assert_eq!(distinct_significant_word_count(said), 3);
}

#[test]
fn significant_word_count_long_quote() {
    let q = "be doers of the word and not hearers only deceiving your own selves";
    assert!(
        significant_word_count(q) >= 6,
        "got {}",
        significant_word_count(q)
    );
}

#[test]
fn phrase_query_wraps_input() {
    assert_eq!(
        build_phrase_query("Follow peace with all men"),
        "\"Follow peace with all men\""
    );
}

#[test]
fn phrase_query_strips_special_chars() {
    assert_eq!(
        build_phrase_query("God's love* NEAR/2"),
        "\"God's love NEAR2\""
    );
}

#[test]
fn phrase_query_empty() {
    assert_eq!(build_phrase_query(""), String::new());
}

#[test]
fn and_query_filters_stop_words() {
    assert_eq!(
        build_and_query("be doers of the word"),
        "\"doers\" \"word\""
    );
}

#[test]
fn and_query_filters_all_stop_words() {
    assert_eq!(build_and_query("I am a the"), String::new());
}

#[test]
fn and_query_keeps_significant_words() {
    assert_eq!(
        build_and_query("for God so loved the world"),
        "\"God\" \"loved\" \"world\""
    );
}

#[test]
fn and_query_quotes_words_so_syntax_cannot_break_it() {
    assert_eq!(build_and_query("and the land"), "\"land\"");
    // clean_word drops the operators and quotes, and quoting covers the rest.
    assert_eq!(
        build_and_query("NEAR/2 AND* \"fire\""),
        "\"NEAR2\" \"fire\""
    );
}

#[test]
fn and_query_drops_contractions_and_keeps_possessives() {
    assert_eq!(
        build_and_query("It's more blessed, don't you're we'll I'd to give"),
        "\"more\" \"blessed\" \"give\""
    );
    assert_eq!(
        build_and_query("God's word, the Lord's day"),
        "\"God's\" \"word\" \"Lord's\" \"day\""
    );
}

#[test]
fn contractions_follow_a_rule_and_possessives_stay() {
    let dropped = [
        "who's",
        "how's",
        "it's",
        "let's",
        "o'er",
        "ne'er",
        "'tis",
        "thou'rt",
        "don't",
        "where's",
        "why's",
        "nobody's",
        "everything's",
        "everybody's",
        "'twas",
    ];
    for word in dropped {
        assert!(is_contraction(word), "{word} should be dropped");
    }
    // A possessive of any other word, a plain word, a trailing apostrophe and
    // a French article before a long word all stay.
    let kept = [
        "lord's",
        "god's",
        "faith",
        "apostles'",
        "l'éternel",
        "'blessed",
        "'faith'",
    ];
    for word in kept {
        assert!(!is_contraction(word), "{word} should stay");
    }
    assert_eq!(
        build_and_query("Who's o'er the Lord's land, 'tis God's"),
        "\"Lord's\" \"land\" \"God's\""
    );
    assert_eq!(
        build_and_query("l'Éternel règne"),
        "\"l'Éternel\" \"règne\""
    );
}

#[test]
fn curly_apostrophes_clean_like_straight_ones() {
    assert_eq!(clean_word("don\u{2019}t"), "don't");
    assert_eq!(clean_word("\u{2018}God\u{2019}s"), "God's");
    // A quoted ‘cause’ is the word itself; other elisions keep their mark.
    assert_eq!(clean_word("\u{2018}cause\u{2019}"), "cause");
    assert_eq!(clean_word("'til'"), "'til");
    assert_eq!(clean_word("\u{2018}em\u{2019}"), "'em");
    assert_eq!(clean_word("\u{2018}cause"), "'cause");
    assert_eq!(build_phrase_query("God\u{2019}s love"), "\"God's love\"");
    assert_eq!(
        build_and_query("God\u{2019}s word, don\u{2019}t"),
        "\"God's\" \"word\""
    );
}

#[test]
fn quote_marks_read_like_the_plain_sentence() {
    let quote = |text: &str| format!("\u{2018}{text}\u{2019}");
    for plain in [
        "Blessed are the poor in spirit, for theirs is the kingdom",
        "The Lord is my shepherd",
        "It\u{2019}s more blessed to give than to receive",
        "I am",
        "It is finished",
        "I won't",
        "In the beginning God created the heaven and the earth",
    ] {
        for quoted in [
            quote(plain),
            format!("'{plain}'"),
            format!("Jesus said, '{plain}'"),
        ] {
            let said = format!("Jesus said, {plain}");
            let plain = if quoted.starts_with("Jesus") {
                said.as_str()
            } else {
                plain
            };
            assert_eq!(
                significant_word_count(&quoted),
                significant_word_count(plain)
            );
            assert_eq!(build_and_query(&quoted), build_and_query(plain), "{quoted}");
        }
    }
    assert_eq!(
        build_and_query("\u{2018}Blessed peacemakers\u{2019}"),
        "\"Blessed\" \"peacemakers\""
    );
    assert_eq!(build_and_query("'tis \u{2018}em blessed"), "\"blessed\"");
    assert_eq!(
        or_words("\u{2018}Blessed peacemakers\u{2019}"),
        ["blessed", "peacemakers"]
    );
    assert_eq!(or_words("'tis blessed"), ["blessed"]);
}

#[test]
fn and_query_caps_at_12_terms() {
    let long_input = "God love peace faith hope joy spirit truth grace mercy light salvation prayer worship glory kingdom";
    let result = build_and_query(long_input);
    let term_count = result.split_whitespace().count();
    assert!(term_count <= 12);
}

#[test]
fn or_words_drop_stop_words_and_split_apostrophes() {
    assert_eq!(
        or_words("It's a new creature Old things are passed away, old things"),
        ["new", "creature", "old", "things", "passed", "away"]
    );
}

#[test]
fn or_words_leave_out_negations_and_keep_the_word_part() {
    assert_eq!(
        or_words("don't didn't where's let's God's l'Éternel dell'anima o'er"),
        ["where", "let", "god", "eternel", "anima"]
    );
}

#[test]
fn spoken_elisions_read_like_the_sentence_without_them() {
    for (spoken, plain) in [
        (
            "'cause the Lord is my shepherd and my guide",
            "the Lord is my shepherd and my guide",
        ),
        (
            "'Til we all come in the unity of the faith",
            "we all come in the unity of the faith",
        ),
        ("‘bout the love of God", "the love of God"),
        ("'gainst the wiles of the devil", "the wiles of the devil"),
    ] {
        assert_eq!(build_and_query(spoken), build_and_query(plain), "{spoken}");
        assert_eq!(or_words(spoken), or_words(plain), "{spoken}");
        assert_eq!(
            significant_word_count(spoken),
            significant_word_count(plain),
            "{spoken}"
        );
    }
}

#[test]
fn dashes_split_words_as_the_index_does() {
    assert_eq!(
        build_and_query("Peres—your kingdom"),
        build_and_query("Peres your kingdom")
    );
    assert_eq!(or_words("bread–of life"), ["bread", "life"]);
    assert_eq!(significant_word_count("Peres—your kingdom"), 2);
    assert_eq!(build_phrase_query("bread—of life"), "\"bread of life\"");
}

#[test]
fn a_hyphen_inside_a_word_matches_the_split_and_joined_forms() {
    assert_eq!(
        build_and_query("long-suffering"),
        "((\"long\" AND \"suffering\") OR \"longsuffering\")"
    );
    assert_eq!(
        build_and_query("well-pleased Beth-lehem"),
        "((\"well\" AND \"pleased\") OR \"wellpleased\") AND \
             ((\"Beth\" AND \"lehem\") OR \"Bethlehem\")"
    );
    // Stop words in the parts are dropped, so an invented "out-give" still searches.
    assert_eq!(
        build_and_query("you can't out-give God"),
        "((\"give\") OR \"outgive\") AND \"God\""
    );
    assert_eq!(
        build_phrase_query("Esau sold his birth-right"),
        "\"Esau sold his birth right\" OR \"Esau sold his birthright\""
    );
    assert_eq!(
        build_phrase_query("I am thy fellow-servant."),
        "\"I am thy fellow servant\" OR \"I am thy fellowservant\""
    );
    assert_eq!(
        or_words("first-born of every creature"),
        ["first", "born", "firstborn", "every", "creature"]
    );
}

#[test]
fn a_dash_used_as_punctuation_still_splits() {
    assert_eq!(
        build_and_query("God - and only God"),
        build_and_query("God and only God")
    );
    assert_eq!(
        build_phrase_query("God - and only God"),
        "\"God and only God\""
    );
    assert_eq!(build_phrase_query("still—and know"), "\"still and know\"");
    assert_eq!(
        build_phrase_query("-still -and- know-"),
        "\"still and know\""
    );
}

#[test]
fn a_hyphenated_word_counts_once_toward_the_quote_gate() {
    assert_eq!(significant_word_count("long-suffering"), 1);
    let fruit = "the fruit of the Spirit is love joy peace long-suffering";
    assert_eq!(significant_word_count(fruit), 6);
    assert_eq!(significant_word_count("mother-in-law"), 1);
    // Six words only with the hyphen split, so it must not reach the 0.82 gate.
    assert_eq!(
        significant_word_count("grace peace mercy love well-pleased"),
        5
    );
}

#[test]
fn a_long_hyphenated_input_keeps_the_phrase_query_small() {
    let q = build_phrase_query("a-b c-d e-f g-h i-j k-l");
    assert!(q.matches(" OR ").count() < PHRASE_VARIANTS, "{q}");
}

#[test]
fn a_leading_elision_is_left_out_of_the_phrase() {
    assert_eq!(
        build_phrase_query("'Cause God so loved the world"),
        "\"God so loved the world\""
    );
    assert_eq!(
        build_phrase_query("\u{2018}til we all come"),
        "\"we all come\""
    );
    // Inside the phrase it is the real word and stays.
    assert_eq!(
        build_phrase_query("for this 'cause I bow"),
        "\"for this 'cause I bow\""
    );
}

#[test]
fn or_words_count_up_to_20() {
    let long_input = "god love peace faith hope joy spirit truth grace mercy light salvation \
                          prayer worship glory kingdom wisdom power heaven earth water bread";
    assert_eq!(or_words(long_input).len(), 20);
}

#[test]
fn or_words_fold_accents_and_case() {
    assert_eq!(or_words("Jésus ÉLISÉE señor"), ["jesus", "elisee", "senor"]);
    // No accent form, so the index keeps these as they are.
    assert_eq!(or_words("søren straße"), ["søren", "straße"]);
}

#[test]
fn or_words_empty_on_all_stop_words() {
    assert_eq!(or_words("I am a the is"), Vec::<String>::new());
}

fn counted(words: &[(i64, &str)]) -> Vec<(i64, String)> {
    words.iter().map(|(d, w)| (*d, (*w).to_string())).collect()
}

#[test]
fn rarest_words_keep_the_ten_rarest_of_twenty() {
    let all: Vec<(i64, String)> = (1..=20)
        .map(|n| (n * 100, format!("word{n}")))
        .rev()
        .collect();
    let rare = rarest_words(all);
    assert_eq!(rare.len(), 10);
    assert_eq!(rare[0].1, "word1");
    assert_eq!(rare[9].1, "word10");
}

#[test]
fn or_groups_put_the_rarest_words_first_within_the_budget() {
    let groups = or_groups(&rarest_words(counted(&[
        (47_242, "lord"),
        (413, "shepherd"),
        (0, "zzyzx"),
        (7_391, "unto"),
        (1_760, "faith"),
    ])));
    assert_eq!(
        groups,
        [r#""shepherd" OR "faith""#, r#""unto""#, r#""lord""#]
    );
}

#[test]
fn or_groups_give_a_common_word_its_own_query() {
    let groups = or_groups(&rarest_words(counted(&[
        (47_242, "lord"),
        (23_542, "said"),
    ])));
    assert_eq!(groups, [r#""said""#, r#""lord""#]);
    assert_eq!(
        or_groups(&rarest_words(counted(&[(0, "zzyzx")]))),
        Vec::<String>::new()
    );
}

#[test]
fn rarest_words_keep_a_word_with_letters_the_fold_leaves() {
    let rare = rarest_words(counted(&[(0, "shøpherd"), (872, "want")]));
    assert_eq!(or_groups(&rare), [r#""shøpherd" OR "want""#]);
}

#[test]
fn word_mask_counts_each_query_word_once_ignoring_case_and_accents() {
    let words = ["jesus".to_string(), "wept".to_string(), "world".to_string()];
    assert_eq!(word_mask("Jesus wept.", &words), 0b011);
    assert_eq!(word_mask("JÉSUS, Jesus' wept; the world", &words), 0b111);
    assert_eq!(word_mask("Jesusa wept", &words), 0b010);
}

#[test]
fn or_pairs_need_two_of_three_or_more_words() {
    assert_eq!(or_pairs(&counted(&[(10, "a"), (20, "b")])), "");
    assert_eq!(
        or_pairs(&counted(&[(10, "a"), (20, "b"), (30, "c")])),
        r#"("a" AND "b") OR ("a" AND "c") OR ("b" AND "c")"#
    );
    let many: Vec<(i64, String)> = (0..10).map(|n| (n + 1, format!("w{n}"))).collect();
    assert_eq!(or_pairs(&many).matches(" OR ").count() + 1, 10);
}

#[test]
fn or_pairs_leave_out_a_word_over_the_budget() {
    let pairs = or_pairs(&counted(&[
        (10, "a"),
        (20, "b"),
        (30, "c"),
        (28_000, "god"),
    ]));
    assert!(!pairs.contains("god"), "{pairs}");
    // Two words left, so no pair query at all.
    assert_eq!(
        or_pairs(&counted(&[(10, "a"), (20, "b"), (28_000, "c")])),
        ""
    );
}

#[test]
fn or_pairs_stop_when_the_words_together_are_too_common() {
    let pairs = or_pairs(&counted(&[
        (8_000, "a"),
        (9_000, "b"),
        (10_000, "c"),
        (11_000, "d"),
    ]));
    assert!(
        pairs.contains("\"c\"") && !pairs.contains("\"d\""),
        "{pairs}"
    );
}

#[test]
fn or_pairs_always_pair_the_three_rarest_under_the_word_limit() {
    // 9,000 + 12,000 + 15,000 is over the total cap, and all three still pair.
    let pairs = or_pairs(&counted(&[(9_000, "a"), (12_000, "b"), (15_000, "c")]));
    assert_eq!(pairs, r#"("a" AND "b") OR ("a" AND "c") OR ("b" AND "c")"#);
    // A fourth word that pushes the total over is left out. A third over the word
    // limit is left out, so two words remain and no pair query runs.
    let four = [(9_000, "a"), (12_000, "b"), (15_000, "c"), (16_000, "d")];
    let pairs = or_pairs(&counted(&four));
    assert!(
        pairs.contains("\"c\"") && !pairs.contains("\"d\""),
        "{pairs}"
    );
    assert_eq!(
        or_pairs(&counted(&[(9_000, "a"), (12_000, "b"), (20_001, "c")])),
        ""
    );
}

// ── Live search integration tests. These need a real FTS5 verse fixture. ──

mod live_search {
    use super::super::*;
    use crate::db::BibleDb;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    /// Tries to delete a temp DB file and its WAL and SHM sidecars on drop.
    /// Drop the `BibleDb` that holds the connection first.
    struct TempDb {
        path: PathBuf,
    }

    impl TempDb {
        fn new(tag: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let mut path = std::env::temp_dir();
            path.push(format!("hark-search-test-{tag}-{pid}-{n}.db"));
            let _ = std::fs::remove_file(&path);
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
            for ext in ["-wal", "-shm"] {
                let mut p = self.path.clone();
                p.set_file_name(format!(
                    "{}{ext}",
                    self.path.file_name().unwrap().to_string_lossy()
                ));
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    /// The smallest verse schema that `run_fts_query` needs. Verses join
    /// `verses_fts` by rowid, and translations supply the language filter.
    /// data/build-bible-db.ts builds the real DB. This fixture only has to
    /// match the query.
    const VERSE_DDL: &str = "
            CREATE TABLE translations (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                abbreviation TEXT NOT NULL,
                language TEXT NOT NULL
            );
            CREATE TABLE verses (
                id INTEGER PRIMARY KEY,
                translation_id INTEGER NOT NULL,
                book_number INTEGER NOT NULL,
                book_name TEXT NOT NULL,
                book_abbreviation TEXT NOT NULL,
                chapter INTEGER NOT NULL,
                verse INTEGER NOT NULL,
                text TEXT NOT NULL
            );
            CREATE VIRTUAL TABLE verses_fts USING fts5(text);
        ";

    fn seed_verse(
        conn: &Connection,
        id: i64,
        book_number: i32,
        book: &str,
        chapter: i32,
        verse: i32,
        text: &str,
    ) {
        seed_in(conn, 1, id, (book_number, book, chapter, verse), text);
    }

    /// Seed one verse row of the given translation.
    fn seed_in(
        conn: &Connection,
        translation_id: i64,
        id: i64,
        (book_number, book, chapter, verse): (i32, &str, i32, i32),
        text: &str,
    ) {
        conn.execute(
            "INSERT INTO verses (id, translation_id, book_number, book_name, \
                 book_abbreviation, chapter, verse, text) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![
                id,
                translation_id,
                book_number,
                book,
                book,
                chapter,
                verse,
                text
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO verses_fts (rowid, text) VALUES (?1, ?2)",
            rusqlite::params![id, text],
        )
        .unwrap();
    }

    fn fixture() -> (BibleDb, TempDb) {
        let tmp = TempDb::new("verses");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'King James Version', 'KJV', 'en')",
            [],
        )
        .unwrap();
        seed_verse(
            &conn,
            1,
            43,
            "John",
            3,
            16,
            "For God so loved the world, that he gave his only begotten Son, \
                 that whosoever believeth in him should not perish, but have everlasting life.",
        );
        seed_verse(
            &conn,
            2,
            59,
            "James",
            1,
            22,
            "But be ye doers of the word, and not hearers only, deceiving your own selves.",
        );
        seed_verse(
            &conn,
            3,
            19,
            "Psalms",
            23,
            1,
            "The LORD is my shepherd; I shall not want.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        (db, tmp)
    }

    #[test]
    fn search_verses_puts_the_best_match_first() {
        let tmp = TempDb::new("rank");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        // The weaker match goes in first, so table order alone would list it first.
        seed_verse(
            &conn,
            1,
            1,
            "Genesis",
            1,
            1,
            "And the earth was without form, and void; and darkness was upon the face \
                 of the deep, and the light of many days came after.",
        );
        seed_verse(
            &conn,
            2,
            1,
            "Genesis",
            1,
            3,
            "And God said, Let there be light: and there was light.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        let hits = db.search_verses("light", 1, 10).unwrap();
        let order: Vec<_> = hits.iter().map(|v| v.verse).collect();
        assert_eq!(order, vec![3, 1]);
    }

    #[test]
    fn or_tier_puts_a_verse_with_two_of_the_words_before_one_with_one() {
        let tmp = TempDb::new("pairs");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'King James Version', 'KJV', 'en')",
            [],
        )
        .unwrap();
        for (n, text) in [(1, "alpha one"), (2, "alpha two"), (3, "alpha three")] {
            seed_verse(&conn, i64::from(n), 1, "Genesis", 1, n, text);
        }
        seed_verse(&conn, 4, 1, "Genesis", 1, 4, "beta gamma");
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // "nomatch" keeps the AND tier empty, so the OR tier ranks everything.
        let hits = db
            .search_verses_bm25("alpha beta gamma nomatch", 2)
            .unwrap();
        assert_eq!(hits[0].verse, 4);
        assert_eq!(hits.len(), 2);
    }

    #[test]
    fn or_tier_counts_a_hyphenated_word_once() {
        let tmp = TempDb::new("hyphen-or");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'Test Version', 'TV', 'en')",
            [],
        )
        .unwrap();
        // The second verse spells the town "Beth-lehem", which would hold two of
        // the query's words if its parts were searched as well as "bethlehem".
        seed_verse(
            &conn,
            1,
            40,
            "Matthew",
            2,
            1,
            "Jesus was born in Bethlehem of Judea.",
        );
        seed_verse(
            &conn,
            2,
            13,
            "1 Chronicles",
            2,
            51,
            "The father of Beth-lehem.",
        );
        seed_verse(&conn, 3, 8, "Ruth", 1, 19, "They came to Bethlehem.");
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // "Judaea" is in no verse, so the AND tier is empty and the OR tier ranks.
        let hits = db
            .search_verses_bm25("born in Beth-lehem of Judaea", 3)
            .unwrap();
        assert_eq!(hits[0].book_name, "Matthew");
    }

    #[test]
    fn or_tier_keeps_a_part_also_said_on_its_own() {
        let tmp = TempDb::new("hyphen-alone");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'Test Version', 'TV', 'en')",
            [],
        )
        .unwrap();
        seed_verse(
            &conn,
            1,
            40,
            "Matthew",
            2,
            1,
            "Jesus was born in Bethlehem.",
        );
        seed_verse(
            &conn,
            2,
            6,
            "Joshua",
            15,
            9,
            "The border went to Beth on the hill.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // "beth" said alone is still searched, though "bethlehem" is indexed joined.
        for said in ["beth Beth-lehem nomatch", "Beth's Beth-lehem nomatch"] {
            let hits = db.search_verses_bm25(said, 3).unwrap();
            assert!(hits.iter().any(|hit| hit.book_name == "Joshua"), "{said}");
        }
    }

    #[test]
    fn search_verses_skips_ranking_a_lone_short_word() {
        assert!(!worth_ranking("\"the\"*"));
        assert!(!worth_ranking("\"sin\""));
        assert!(worth_ranking("\"light\"*"));
        assert!(worth_ranking("\"god\" \"so\"*"));
        let tmp = TempDb::new("short");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        seed_verse(&conn, 1, 1, "Genesis", 1, 1, "And the light of the day.");
        seed_verse(
            &conn,
            2,
            1,
            "Genesis",
            1,
            3,
            "Let there be light: and there was light.",
        );
        seed_verse(&conn, 3, 1, "Genesis", 1, 4, "And God saw the light.");
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // Ranked, verse 3 has "light" twice and comes first.
        let ranked: Vec<_> = db
            .search_verses("\"light\"*", 1, 10)
            .unwrap()
            .iter()
            .map(|v| v.verse)
            .collect();
        assert_eq!(ranked[0], 3);
        // A lone short word comes in table order, and still only up to the limit.
        let short: Vec<_> = db
            .search_verses("\"and\"*", 1, 2)
            .unwrap()
            .iter()
            .map(|v| v.verse)
            .collect();
        assert_eq!(short, vec![1, 3]);
    }

    #[test]
    fn phrase_tier_tags_verbatim_quote() {
        let (db, _tmp) = fixture();
        let results = db
            .search_verses_bm25_live(
                "For God so loved the world, that he gave his only begotten Son",
                10,
            )
            .unwrap();
        assert!(!results.is_empty());
        assert_eq!(results[0].tier, FtsTier::Phrase);
        assert_eq!(results[0].book_name, "John");
        assert_eq!((results[0].chapter, results[0].verse), (3, 16));
        assert!(
            results[0].rank < 0.0,
            "BM25 rank must be the raw negative score"
        );
    }

    #[test]
    fn live_search_gives_a_verse_once_however_many_translations_hold_it() {
        let tmp = TempDb::new("live-once");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        for id in 1..=3 {
            conn.execute(
                "INSERT INTO translations (id, name, abbreviation, language) VALUES (?1, ?2, ?2, 'en')",
                rusqlite::params![id, format!("T{id}")],
            )
            .unwrap();
            seed_in(&conn, id, id, (59, "James", 1, 22), "But be ye doers of the word");
        }
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        for (said, tier) in [("doers of the word", FtsTier::Phrase), ("the word doers", FtsTier::And)] {
            let found = db.search_verses_bm25_live(said, 10).unwrap();
            assert_eq!(found.len(), 1, "{said}");
            assert_eq!(found[0].tier, tier, "{said}");
        }
    }

    #[test]
    fn and_tier_for_out_of_order_words() {
        let (db, _tmp) = fixture();
        // With the word order broken, the phrase tier misses and the AND tier hits.
        let results = db.search_verses_bm25_live("the word doers be", 10).unwrap();
        assert!(!results.is_empty());
        assert_eq!(results[0].tier, FtsTier::And);
        assert_eq!(results[0].book_name, "James");
    }

    #[test]
    fn live_search_keeps_hits_when_words_have_apostrophes() {
        let tmp = TempDb::new("apostrophe");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'Test Version', 'TV', 'en')",
            [],
        )
        .unwrap();
        seed_verse(
            &conn,
            1,
            1,
            "Genesis",
            1,
            1,
            "God's people don't doubt his word.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // Whisper writes these apostrophes all the time. Unquoted, the AND
        // query was an FTS5 syntax error and the whole live search failed.
        let phrase = db
            .search_verses_bm25_live("God's people don't doubt", 10)
            .unwrap();
        assert_eq!(phrase[0].tier, FtsTier::Phrase);
        let and = db
            .search_verses_bm25_live("his word, don't doubt God's people", 10)
            .unwrap();
        assert_eq!(and[0].tier, FtsTier::And);
    }

    #[test]
    fn live_search_finds_verses_through_contractions_and_possessives() {
        let tmp = TempDb::new("contraction");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'Test Version', 'TV', 'en')",
            [],
        )
        .unwrap();
        seed_verse(
            &conn,
            1,
            44,
            "Acts",
            20,
            35,
            "It is more blessed to give than to receive.",
        );
        seed_verse(
            &conn,
            2,
            43,
            "John",
            14,
            2,
            "In my Father's house are many rooms.",
        );
        seed_verse(
            &conn,
            3,
            66,
            "Revelation",
            1,
            10,
            "I was in the Spirit on the Lord's day.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // The index holds "it s" for "it's", which no verse does, so the AND
        // tier can't require it.
        let top = |query: &str| {
            let rows = db.search_verses_bm25_live(query, 10).unwrap();
            (
                rows[0].book_name.clone(),
                rows[0].chapter,
                rows[0].verse,
                rows[0].tier,
            )
        };
        let acts = top("It's more blessed to give than to receive");
        assert_eq!(acts, ("Acts".to_string(), 20, 35, FtsTier::And));
        // "Father's" and "Lord's" are possessives, which verses do hold.
        assert_eq!(top("Our Father's house has many rooms").0, "John");
        assert_eq!(top("the Lord's day").0, "Revelation");
    }

    #[test]
    fn live_search_finds_verses_through_old_contractions() {
        let tmp = TempDb::new("old-contraction");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'Test Version', 'TV', 'en')",
            [],
        )
        .unwrap();
        seed_verse(
            &conn,
            1,
            19,
            "Psalms",
            118,
            23,
            "This is the Lord's doing; it is marvellous in our eyes.",
        );
        seed_verse(
            &conn,
            2,
            43,
            "John",
            1,
            1,
            "Peace falls over the mountains and valleys.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        let top = |query: &str| {
            let rows = db.search_verses_bm25_live(query, 10).unwrap();
            (rows[0].book_name.clone(), rows[0].tier)
        };
        let and = |book: &str| (book.to_string(), FtsTier::And);
        assert_eq!(
            top("marvellous in our eyes, 'tis the Lord's doing"),
            and("Psalms")
        );
        assert_eq!(
            top("mountains and valleys, peace falls o'er them"),
            and("John")
        );
    }

    #[test]
    fn live_search_finds_hyphenated_words_in_either_form() {
        let tmp = TempDb::new("hyphen");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'Test Version', 'TV', 'en')",
            [],
        )
        .unwrap();
        seed_verse(
            &conn,
            1,
            48,
            "Galatians",
            5,
            22,
            "But the fruit of the Spirit is love, joy, peace, longsuffering, gentleness.",
        );
        seed_verse(
            &conn,
            2,
            40,
            "Matthew",
            3,
            17,
            "This is my beloved Son, in whom I am well pleased.",
        );
        seed_verse(
            &conn,
            3,
            43,
            "John",
            3,
            16,
            "For God so loved the world, that he gave his only begotten Son.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        let top = |query: &str| {
            let rows = db.search_verses_bm25_live(query, 10).unwrap();
            (rows[0].book_name.clone(), rows[0].tier)
        };
        let phrase = |book: &str| (book.to_string(), FtsTier::Phrase);
        assert_eq!(
            top("the fruit of the Spirit is love joy peace long-suffering"),
            phrase("Galatians")
        );
        let and = ("Galatians".to_string(), FtsTier::And);
        assert_eq!(top("long-suffering, peace, love, joy"), and);
        assert_eq!(
            top("love, joy, peace, long-suffering, gentleness"),
            phrase("Galatians")
        );
        assert_eq!(
            top("This is my beloved Son, in whom I am well-pleased"),
            phrase("Matthew")
        );
        let finder = db.search_verses_bm25("long-suffering", 5).unwrap();
        assert_eq!(finder[0].book_name, "Galatians");
    }

    #[test]
    fn live_search_phrase_hit_for_a_leading_elision() {
        let (db, _tmp) = fixture();
        let rows = db
            .search_verses_bm25_live(
                "'Cause God so loved the world, that he gave his only begotten Son",
                10,
            )
            .unwrap();
        assert_eq!((rows[0].chapter, rows[0].verse), (3, 16));
        assert_eq!(rows[0].tier, FtsTier::Phrase);
    }

    #[test]
    fn live_search_excludes_or_tier() {
        let (db, _tmp) = fixture();
        // "shepherd" and "doers" never appear in the same verse, so phrase
        // and AND both miss and only OR would match. Live search must
        // return nothing.
        let live = db.search_verses_bm25_live("shepherd doers", 10).unwrap();
        assert!(live.is_empty(), "OR tier must not run in the live path");
        // Manual search, with all 3 tiers, still finds both verses.
        let manual = db.search_verses_bm25("shepherd doers", 10).unwrap();
        assert!(!manual.is_empty(), "manual search keeps the OR tier");
    }

    #[test]
    fn phrase_verses_lists_each_verse_holding_the_words_once() {
        let (db, tmp) = fixture();
        drop(db);
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(
            "INSERT INTO translations (id, name, abbreviation, language) VALUES \
                 (2, 'World English Bible', 'WEB', 'en'), (3, 'Louis Segond', 'LSG', 'fr');",
        )
        .unwrap();
        seed_in(
            &conn,
            2,
            10,
            (19, "Psalms", 23, 1),
            "The LORD is my shepherd; I shall lack nothing.",
        );
        seed_in(
            &conn,
            3,
            11,
            (43, "Jean", 1, 1),
            "The LORD is my shepherd in another tongue.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        // Two English translations hold it, and it is still one verse. The
        // French row is never searched.
        assert_eq!(
            db.phrase_verses("the Lord is my shepherd", 5).unwrap(),
            vec![(19, 23, 1)]
        );
        // A word in three verses, then cut at the limit.
        let mut all = db.phrase_verses("not", 5).unwrap();
        all.sort_unstable();
        assert_eq!(all, vec![(19, 23, 1), (43, 3, 16), (59, 1, 22)]);
        assert_eq!(db.phrase_verses("not", 2).unwrap().len(), 2);
        // Out of order, or nothing to search, matches nothing.
        assert_eq!(db.phrase_verses("shepherd my is", 5).unwrap(), []);
        assert_eq!(db.phrase_verses("", 5).unwrap(), []);
    }

    #[test]
    fn phrase_hit_not_duplicated_by_and_tier() {
        let (db, _tmp) = fixture();
        let results = db
            .search_verses_bm25_live(
                "But be ye doers of the word, and not hearers only, deceiving your own selves.",
                10,
            )
            .unwrap();
        let james: Vec<_> = results
            .iter()
            .filter(|r| r.book_number == 59 && r.chapter == 1 && r.verse == 22)
            .collect();
        assert_eq!(james.len(), 1, "one entry per verse");
        assert_eq!(james[0].tier, FtsTier::Phrase, "phrase tier dominates");
    }

    /// Real KJV verses: the ones a sermon paraphrase means, and others that
    /// share several of its words. The text is copied from the bundled database.
    const KJV: &[(i32, &str, i32, i32, &str)] = &[
        (
            9,
            "I Samuel",
            17,
            50,
            "So David prevailed over the Philistine with a sling and with a \
                stone, and smote the Philistine, and slew him; but there was no \
                sword in the hand of David.",
        ),
        (
            9,
            "I Samuel",
            17,
            49,
            "And David put his hand in his bag, and took thence a stone, and \
                slang it, and smote the Philistine in his forehead, that the \
                stone sunk into his forehead; and he fell upon his face to the \
                earth.",
        ),
        (
            9,
            "I Samuel",
            17,
            40,
            "And he took his staff in his hand, and chose him five smooth \
                stones out of the brook, and put them in a shepherd’s bag which \
                he had, even in a scrip; and his sling was in his hand: and he \
                drew near to the Philistine.",
        ),
        (
            9,
            "I Samuel",
            17,
            41,
            "And the Philistine came on and drew near unto David; and the man \
                that bare the shield went before him.",
        ),
        (
            9,
            "I Samuel",
            17,
            48,
            "And it came to pass, when the Philistine arose, and came and \
                drew nigh to meet David, that David hasted, and ran toward the \
                army to meet the Philistine.",
        ),
        (
            9,
            "I Samuel",
            17,
            23,
            "And as he talked with them, behold, there came up the champion, \
                the Philistine of Gath, Goliath by name, out of the armies of \
                the Philistines, and spake according to the same words: and \
                David heard them.",
        ),
        (
            9,
            "I Samuel",
            17,
            4,
            "And there went out a champion out of the camp of the \
                Philistines, named Goliath, of Gath, whose height was six cubits \
                and a span.",
        ),
        (
            9,
            "I Samuel",
            17,
            51,
            "Therefore David ran, and stood upon the Philistine, and took his \
                sword, and drew it out of the sheath thereof, and slew him, and \
                cut off his head therewith. And when the Philistines saw their \
                champion was dead, they fled.",
        ),
        (
            20,
            "Proverbs",
            26,
            8,
            "As he that bindeth a stone in a sling, so is he that giveth \
                honour to a fool.",
        ),
        (
            9,
            "I Samuel",
            21,
            9,
            "And the priest said, The sword of Goliath the Philistine, whom \
                thou slewest in the valley of Elah, behold, it is here wrapped \
                in a cloth behind the ephod: if thou wilt take that, take it: \
                for there is no other save that here. And David said, There is \
                none like that; give it me.",
        ),
        (
            41,
            "Mark",
            8,
            36,
            "For what shall it profit a man, if he shall gain the whole \
                world, and lose his own soul?",
        ),
        (
            40,
            "Matthew",
            16,
            26,
            "For what is a man profited, if he shall gain the whole world, \
                and lose his own soul? or what shall a man give in exchange for \
                his soul?",
        ),
        (
            43,
            "John",
            12,
            19,
            "The Pharisees therefore said among themselves, Perceive ye how \
                ye prevail nothing? behold, the world is gone after him.",
        ),
        (
            19,
            "Psalms",
            66,
            8,
            "O bless our God, ye people, and make the voice of his praise to \
                be heard:",
        ),
        (
            42,
            "Luke",
            19,
            4,
            "And he ran before, and climbed up into a sycomore tree to see \
                him: for he was to pass that way. ",
        ),
        (
            42,
            "Luke",
            19,
            5,
            "And when Jesus came to the place, he looked up, and saw him, and \
                said unto him, Zaccheus, make haste, and come down; for to day I \
                must abide at thy house.",
        ),
        (
            42,
            "Luke",
            19,
            6,
            "And he made haste, and came down, and received him joyfully.",
        ),
        (
            40,
            "Matthew",
            14,
            29,
            "And he said, Come. And when Peter was come down out of the ship, \
                he walked on the water, to go to Jesus.",
        ),
        (
            40,
            "Matthew",
            14,
            28,
            "And Peter answered him and said, Lord, if it be thou, bid me \
                come unto thee on the water.",
        ),
        (
            40,
            "Matthew",
            14,
            26,
            "And when the disciples saw him walking on the sea, they were \
                troubled, saying, It is a spirit; and they cried out for fear.",
        ),
        (
            43,
            "John",
            21,
            7,
            "Therefore that disciple whom Jesus loved saith unto Peter, It is \
                the Lord. Now when Simon Peter heard that it was the Lord, he \
                girt his fisher’s coat unto him, (for he was naked,) and did \
                cast himself into the sea.",
        ),
        (
            19,
            "Psalms",
            119,
            105,
            " Thy word is a lamp unto my feet, and a light unto my path.",
        ),
        (
            42,
            "Luke",
            11,
            34,
            "The light of the body is the eye: therefore when thine eye is \
                single, thy whole body also is full of light; but when thine eye \
                is evil, thy body also is full of darkness.",
        ),
        (
            18,
            "Job",
            12,
            5,
            "He that is ready to slip with his feet is as a lamp despised in \
                the thought of him that is at ease.",
        ),
        (
            19,
            "Psalms",
            119,
            101,
            "I have refrained my feet from every evil way, that I might keep \
                thy word.",
        ),
        (
            20,
            "Proverbs",
            6,
            23,
            "For the commandment is a lamp; and the law is light; and \
                reproofs of instruction are the way of life:",
        ),
        (
            40,
            "Matthew",
            11,
            28,
            "Come unto me, all ye that labour and are heavy laden, and I will \
                give you rest.",
        ),
        (
            18,
            "Job",
            3,
            17,
            "There the wicked cease from troubling; and there the weary be at \
                rest.",
        ),
        (
            23,
            "Isaiah",
            28,
            12,
            "To whom he said, This is the rest wherewith ye may cause the \
                weary to rest; and this is the refreshing: yet they would not \
                hear.",
        ),
    ];

    /// The OR tier ranks a verse holding more of the query's words first. Plain
    /// BM25 over every word lets a short verse win on two rare words, such as
    /// Proverbs 26:8 over 1 Samuel 17:50 for the sling. Each case gets its own
    /// database of the books it names, since BM25 depends on the whole corpus.
    #[test]
    fn or_tier_puts_the_verse_a_paraphrase_means_first() {
        // Query, expected (book, chapter, verse), and the books to seed.
        type Case = (&'static str, (i32, i32, i32), &'static [i32]);
        let cases: [Case; 6] = [
            (
                "david killed goliath with a sling and a stone",
                (9, 17, 50),
                &[9, 20],
            ),
            (
                "god's word is a lamp to my feet",
                (19, 119, 105),
                &[19, 18, 20, 42],
            ),
            (
                "what's the point of gaining the whole world and losing your soul",
                (41, 8, 36),
                &[41, 40, 43, 19, 42],
            ),
            ("peter walked on the water", (40, 14, 29), &[40, 43]),
            (
                "zacchaeus climbed up a tree to see jesus",
                (42, 19, 4),
                &[42, 40, 43],
            ),
            (
                "come to me all who are weary and i will give you rest",
                (40, 11, 28),
                &[40, 18, 23],
            ),
        ];
        for (query, expected, books) in cases {
            let tmp = TempDb::new("ranking");
            let conn = Connection::open(tmp.path()).unwrap();
            conn.execute_batch(VERSE_DDL).unwrap();
            conn.execute(
                "INSERT INTO translations (id, name, abbreviation, language) \
                     VALUES (1, 'King James Version', 'KJV', 'en')",
                [],
            )
            .unwrap();
            let rows = KJV.iter().filter(|v| books.contains(&v.0));
            for (id, (book_number, book, chapter, verse, text)) in (1..).zip(rows) {
                seed_verse(&conn, id, *book_number, book, *chapter, *verse, text);
            }
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            let hits = db.search_verses_bm25(query, 10).unwrap();
            let first = hits.first().map(|h| (h.book_number, h.chapter, h.verse));
            assert_eq!(first, Some(expected), "{query:?}");
        }
    }

    /// A query of common words, each in thousands of verses, splits into several
    /// single-word groups, so the pair query runs. Each group's top rows are
    /// short verses that hold one word, which would fill the pool and hide the
    /// verse that holds most of them. The pair query finds that verse first.
    /// The short verses stand in for the thousands the real Bible has.
    #[test]
    fn or_tier_pair_query_finds_the_verse_with_most_common_words() {
        const COMMON: [&str; 5] = ["people", "son", "king", "man", "land"];
        const SHORT_VERSES_PER_WORD: i32 = 2_000;
        let tmp = TempDb::new("pairs");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        conn.execute(
            "INSERT INTO translations (id, name, abbreviation, language) \
                 VALUES (1, 'King James Version', 'KJV', 'en')",
            [],
        )
        .unwrap();
        conn.execute_batch("BEGIN").unwrap();
        // Four of the five words. On the real Bible several verses in the pool
        // hold four, and BM25 orders those; here it is the only one.
        seed_verse(
            &conn,
            1,
            12,
            "II Kings",
            21,
            24,
            "And the people of the land slew all them that had conspired against \
                king Amon; and the people of the land made Josiah his son king in his \
                stead.",
        );
        // Three of them, and two of them.
        seed_verse(
            &conn,
            2,
            12,
            "II Kings",
            11,
            14,
            "And when she looked, behold, the king stood by a pillar, as the manner \
                was, and the princes and the trumpeters by the king, and all the people \
                of the land rejoiced, and blew with trumpets: and Athaliah rent her \
                clothes, and cried, Treason, Treason.",
        );
        seed_verse(
            &conn,
            3,
            12,
            "II Kings",
            11,
            12,
            "And he brought forth the king’s son, and put the crown upon him, and \
                gave him the testimony; and they made him king, and anointed him; and \
                they clapped their hands, and said, God save the king.",
        );
        let mut id = 4;
        for (w, word) in (1..).zip(COMMON) {
            for n in 1..=SHORT_VERSES_PER_WORD {
                let text = format!("Hear the {word}.");
                seed_verse(&conn, id, 99, "Short", w, n, &text);
                id += 1;
            }
        }
        conn.execute_batch("COMMIT").unwrap();
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        let hits = db.search_verses_bm25("the people, the king's son, the man in the land", 10);
        let first = hits
            .unwrap()
            .first()
            .map(|h| (h.book_number, h.chapter, h.verse));
        assert_eq!(first, Some((12, 21, 24)));
    }

    /// A verse holds a word if any of its rows the word search returned does, in
    /// any translation, since a query may be worded like another translation. A
    /// row outside those top rows isn't counted. Here no single row of Matthew 11:28
    /// holds more than one query word, but its ESV, NIV and NLT rows hold all
    /// three together. Genesis 49:15 in the NASB holds two in one row, and would
    /// win if each row were counted alone.
    #[test]
    fn or_tier_counts_words_across_a_verses_translations() {
        let tmp = TempDb::new("translations");
        let conn = Connection::open(tmp.path()).unwrap();
        conn.execute_batch(VERSE_DDL).unwrap();
        for (id, abbreviation) in [(2, "NIV"), (3, "ESV"), (4, "NASB"), (6, "NLT")] {
            conn.execute(
                "INSERT INTO translations (id, name, abbreviation, language) \
                     VALUES (?1, ?2, ?2, 'en')",
                rusqlite::params![id, abbreviation],
            )
            .unwrap();
        }
        let matthew = (40, "Matthew", 11, 28);
        seed_in(
            &conn,
            3,
            1,
            matthew,
            "Come to me, all who labor and are heavy laden, and I will give you rest.",
        );
        seed_in(
            &conn,
            2,
            2,
            matthew,
            "“Come to me, all you who are weary and burdened, and I will give you rest.",
        );
        seed_in(
            &conn,
            6,
            3,
            matthew,
            "Then Jesus said, “Come to me, all of you who are weary and carry heavy \
                burdens, and I will give you rest.",
        );
        seed_in(
            &conn,
            4,
            4,
            (1, "Genesis", 49, 15),
            "When he saw that a resting place was good And that the land was pleasant, \
                He bowed his shoulder to carry burdens, And became a slave at forced labor.",
        );
        drop(conn);
        let db = BibleDb::open(tmp.path()).unwrap();
        let hits = db.search_verses_bm25("labor burdened burdens", 10).unwrap();
        let first = hits.first().map(|h| (h.book_number, h.chapter, h.verse));
        assert_eq!(first, Some((40, 11, 28)));
    }
}
