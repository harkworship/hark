use std::collections::HashSet;
use std::sync::LazyLock;

use rusqlite::{Connection, OptionalExtension};

use crate::db::BibleDb;
use crate::error::BibleError;
use crate::models::{Book, Verse};

/// A verse with its BM25 relevance rank from FTS5 full-text search.
/// There is one entry per verse reference, deduplicated across translations.
pub struct Bm25Result {
    /// BM25 rank. It is negative, and lower means more relevant.
    pub rank: f64,
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse: i32,
}

/// Which FTS5 tier produced a live-path result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FtsTier {
    /// Exact phrase match. The sentence contains the verse text word for word.
    Phrase,
    /// Every significant word is present, ignoring stop words.
    And,
}

/// An FTS5 result for live detection. It carries its tier and the raw BM25
/// rank so the caller can compute a real confidence instead of guessing one
/// from the result's position.
pub struct TieredBm25Result {
    pub tier: FtsTier,
    /// Raw BM25 rank. It is negative, and lower means more relevant.
    pub rank: f64,
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse: i32,
}

// ── Stop words ──────────────────────────────────────────────────────

/// Common English stop words that match nearly every Bible verse.
/// Leaving them out keeps AND queries at about 5-20ms instead of 200-1300ms.
const STOP_WORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for",
    "of", "with", "by", "from", "is", "it", "not", "be", "are", "was",
    "were", "been", "has", "have", "had", "do", "does", "did", "will",
    "would", "shall", "should", "may", "might", "can", "could", "that",
    "this", "these", "those", "he", "she", "we", "they", "you", "i",
    "me", "him", "her", "us", "them", "my", "his", "its", "our", "your",
    "their", "so", "if", "as", "no", "up", "all", "am", "about", "into",
    "when", "what", "which", "who", "whom", "how", "than", "then", "now",
    "just", "also", "very", "like", "even", "out", "there", "here",
];

static STOP_WORD_SET: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    STOP_WORDS.iter().copied().collect()
});

fn is_stop_word(word: &str) -> bool {
    STOP_WORD_SET.contains(word.to_lowercase().as_str())
}

/// Count the significant words. A significant word isn't a stop word and has
/// at least 2 chars after cleaning. Live detection uses the count to decide
/// whether a phrase match is long enough to be a real quote.
pub fn significant_word_count(text: &str) -> usize {
    text.split_whitespace()
        .map(clean_word)
        .filter(|w| w.len() >= 2 && !is_stop_word(w))
        .count()
}

// ── FTS5 query builders ─────────────────────────────────────────────

/// Clean the input by stripping chars that aren't alphanumeric or apostrophes.
fn clean_word(w: &str) -> String {
    w.chars()
        .filter(|c| c.is_alphanumeric() || *c == '\'')
        .collect()
}

/// Exact phrase match. Wraps the whole input in double quotes.
/// `"Follow peace with all men"` matches only verses containing that exact sequence.
fn build_phrase_query(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace() || *c == '\'')
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    format!("\"{trimmed}\"")
}

/// AND query without stop words, so every significant word must be present.
/// `"be doers of the word"` becomes `"doers" "word"`, which finds James 1:22.
/// Each word is quoted so FTS5 never reads user text as syntax, as it did with
/// the apostrophe in `o'er`. Capped at 12 terms so long text doesn't produce
/// slow queries.
fn build_and_query(input: &str) -> String {
    let tokens: Vec<String> = input
        .split_whitespace()
        .map(clean_word)
        .filter(|w| w.len() >= 2 && !is_stop_word(w))
        .take(12)
        .map(|w| format!("\"{w}\""))
        .collect();
    tokens.join(" ")
}

/// Most verse matches the OR tier may rank. Ranking costs about 4 ms per
/// thousand matches on a fast server, so this keeps the tier near 30 ms there.
/// Without it, "the Lord said unto" ranks about 80,000 matches and takes a
/// quarter of a second on the same server.
const OR_MATCH_BUDGET: i64 = 8_000;

/// Words the OR tier counts, and how many of the rarest it then searches.
/// Counting is one index lookup each, so a long sentence still costs little.
const OR_WORDS_COUNTED: usize = 20;
const OR_WORDS_USED: usize = 10;

/// Rows the OR tier takes from each group, per verse wanted. A verse matches
/// in each English translation, so this many rows leave enough different
/// verses to score and still stop after the first group. A deeper pool also
/// lets a verse that holds more of the words rise out of it.
const OR_ROWS_PER_VERSE: usize = 8;

/// Lowercase a word and drop accents the way the FTS index does (its
/// `unicode61` tokenizer), so "Jésus" is looked up as "jesus". It covers the
/// Latin letters the tokenizer folds. Letters that have no accent form, such
/// as "ø" or "ß", stay as they are, as they do in the index.
fn fold_word(word: &str) -> String {
    const BASES: &[(char, &str)] = &[
        ('a', "àáâãäåāăą"),
        ('c', "çćĉċč"),
        ('d', "ď"),
        ('e', "èéêëēĕėęě"),
        ('g', "ĝğġģ"),
        ('h', "ĥ"),
        ('i', "ìíîïĩīĭį"),
        ('j', "ĵ"),
        ('k', "ķ"),
        ('l', "ĺļľ"),
        ('n', "ñńņň"),
        ('o', "òóôõöōŏő"),
        ('r', "ŕŗř"),
        ('s', "śŝşš"),
        ('t', "ţť"),
        ('u', "ùúûüũūŭůűų"),
        ('w', "ŵ"),
        ('y', "ýÿŷ"),
        ('z', "źżž"),
    ];
    word.chars()
        .flat_map(char::to_lowercase)
        // Combining accents, such as the dot a lowercased "İ" leaves behind.
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .map(|c| {
            if c.is_ascii() {
                return c;
            }
            BASES.iter().find(|(_, accented)| accented.contains(c)).map_or(c, |(base, _)| *base)
        })
        .collect()
}

/// The OR tier's candidate words: no stop words, at least 3 chars, accents
/// folded, at most [`OR_WORDS_COUNTED`]. The tokenizer splits on apostrophes,
/// so "It's" counts as "It".
fn or_words(input: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for w in input.split_whitespace().map(clean_word) {
        let w = fold_word(w.split('\'').next().unwrap_or_default());
        if w.len() >= 3 && !is_stop_word(&w) && !words.contains(&w) {
            words.push(w);
        }
    }
    words.truncate(OR_WORDS_COUNTED);
    words
}

/// The words worth searching, rarest first and at most [`OR_WORDS_USED`].
///
/// An ASCII word in no verse can't match and is left out. A word with other
/// letters stays: the fold covers the Latin accents, but the index may still
/// count a spelling this lookup doesn't try.
fn rarest_words(mut counted: Vec<(i64, String)>) -> Vec<(i64, String)> {
    counted.retain(|(docs, word)| *docs > 0 || !word.is_ascii());
    counted.sort_unstable();
    counted.truncate(OR_WORDS_USED);
    counted
}

/// OR queries from the rarest words, each matching at most [`OR_MATCH_BUDGET`]
/// verses, as `"creature" OR "passed"`. A word over the budget gets a query
/// of its own, so a search of common words still finds something. The search
/// runs them in order until it has enough English verses, since the counts
/// include every language.
fn or_groups(rare: &[(i64, String)]) -> Vec<String> {
    let mut groups: Vec<Vec<&str>> = Vec::new();
    let mut total = 0;
    for (docs, word) in rare {
        match groups.last_mut() {
            Some(group) if total + docs <= OR_MATCH_BUDGET => {
                total += docs;
                group.push(word);
            }
            _ => {
                total = *docs;
                groups.push(vec![word]);
            }
        }
    }
    groups
        .into_iter()
        .map(|g| g.iter().map(|w| format!("\"{w}\"")).collect::<Vec<_>>().join(" OR "))
        .collect()
}

/// What the OR tier searches for: the queries, rarest words first, and the
/// words themselves, so the results can be scored by how many each verse has.
struct OrPlan {
    groups: Vec<String>,
    words: Vec<String>,
}

/// Build the OR plan, counting each word's verses from the FTS index. Each
/// count is one index lookup of a few milliseconds at most.
fn build_or_plan(conn: &Connection, input: &str) -> Result<OrPlan, BibleError> {
    let words = or_words(input);
    if words.is_empty() {
        return Ok(OrPlan { groups: Vec::new(), words });
    }
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS temp.verses_vocab \
         USING fts5vocab(main, verses_fts, row);",
    )?;
    let mut stmt = conn.prepare_cached("SELECT doc FROM temp.verses_vocab WHERE term = ?1")?;
    let mut counted = Vec::with_capacity(words.len());
    for word in words {
        let docs: Option<i64> = stmt.query_row([&word], |row| row.get(0)).optional()?;
        counted.push((docs.unwrap_or(0), word));
    }
    let rare = rarest_words(counted);
    Ok(OrPlan {
        groups: or_groups(&rare),
        words: rare.into_iter().map(|(_, word)| word).collect(),
    })
}

/// How many of `words` the verse text holds. It splits and folds the text the
/// way the index does, so "Jesus'" and "JESUS" both hold "jesus".
fn words_held(text: &str, words: &[String]) -> usize {
    let folded = fold_word(text);
    let held: HashSet<&str> =
        folded.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    words.iter().filter(|w| held.contains(w.as_str())).count()
}

// ── SQL runner ──────────────────────────────────────────────────────

/// Run a BM25-ranked FTS5 query across all English translations. Each row
/// comes with the verse row's id, so the OR tier can fetch its text.
#[expect(
    clippy::cast_possible_wrap,
    reason = "limit is a small page-size value that fits in i64"
)]
fn run_fts_rows(
    conn: &Connection,
    fts_query: &str,
    limit: usize,
) -> Result<Vec<(i64, Bm25Result)>, BibleError> {
    if fts_query.is_empty() {
        return Ok(vec![]);
    }
    let mut stmt = conn.prepare_cached(
        "SELECT bm25(verses_fts) as rank, v.book_number, v.book_name, v.chapter, v.verse, v.id \
         FROM verses_fts fts \
         JOIN verses v ON v.rowid = fts.rowid \
         JOIN translations t ON v.translation_id = t.id \
         WHERE fts.text MATCH ?1 AND t.language = 'en' \
         ORDER BY rank \
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(
        rusqlite::params![fts_query, limit as i64],
        |row: &rusqlite::Row| {
            Ok((
                row.get(5)?,
                Bm25Result {
                    rank: row.get(0)?,
                    book_number: row.get(1)?,
                    book_name: row.get(2)?,
                    chapter: row.get(3)?,
                    verse: row.get(4)?,
                },
            ))
        },
    )?;
    rows.collect::<Result<Vec<_>, _>>().map_err(BibleError::from)
}

fn run_fts_query(
    conn: &Connection,
    fts_query: &str,
    limit: usize,
) -> Result<Vec<Bm25Result>, BibleError> {
    Ok(run_fts_rows(conn, fts_query, limit)?.into_iter().map(|(_, r)| r).collect())
}

/// Deduplicate results by (`book_number`, chapter, verse) and keep the first one.
fn dedup_results(results: Vec<Bm25Result>, limit: usize) -> Vec<Bm25Result> {
    let mut seen = HashSet::new();
    results
        .into_iter()
        .filter(|r| seen.insert((r.book_number, r.chapter, r.verse)))
        .take(limit)
        .collect()
}

fn dedup_count(results: &[Bm25Result]) -> usize {
    let mut seen = HashSet::new();
    results
        .iter()
        .filter(|r| seen.insert((r.book_number, r.chapter, r.verse)))
        .count()
}

/// The OR tier. It takes a deep pool of rows from each group, rarest words
/// first, and stops once the pool and `earlier` results hold `limit` different
/// verses. Then it puts the verses that hold more of the query's words first,
/// so a verse with a rare word and a common one beats a verse with only the
/// rare word. Within the same count, the order is the groups' own: the rarer
/// words first, then BM25.
fn or_tier(
    conn: &Connection,
    query: &str,
    limit: usize,
    earlier: &[Bm25Result],
) -> Result<Vec<Bm25Result>, BibleError> {
    let plan = build_or_plan(conn, query)?;
    let mut seen: HashSet<(i32, i32, i32)> =
        earlier.iter().map(|r| (r.book_number, r.chapter, r.verse)).collect();
    let mut pool: Vec<(i64, Bm25Result)> = Vec::new();
    for or_q in &plan.groups {
        log::debug!("[FTS5-BM25] OR: {or_q:?}");
        for (id, r) in run_fts_rows(conn, or_q, limit * OR_ROWS_PER_VERSE)? {
            if seen.insert((r.book_number, r.chapter, r.verse)) {
                pool.push((id, r));
            }
        }
        if seen.len() >= limit {
            break;
        }
    }
    if plan.words.len() > 1 {
        let mut text = conn.prepare_cached("SELECT text FROM verses WHERE id = ?1")?;
        let mut scored = Vec::with_capacity(pool.len());
        for (id, r) in pool {
            let verse: String = text.query_row([id], |row| row.get(0))?;
            scored.push((std::cmp::Reverse(words_held(&verse, &plan.words)), r));
        }
        // The sort is stable, so equal counts keep the groups' order.
        scored.sort_by_key(|(held, _)| *held);
        return Ok(scored.into_iter().map(|(_, r)| r).collect());
    }
    Ok(pool.into_iter().map(|(_, r)| r).collect())
}

/// Whether an FTS query is worth ordering by BM25. Ranking scores every
/// match in every translation before the translation filter applies. A lone
/// word under four letters, such as `"the"*`, matches most of the Bible, so
/// ranking it costs a lot and tells little. Its hits come in table order.
fn worth_ranking(fts_query: &str) -> bool {
    let mut words = fts_query.split_whitespace();
    match (words.next(), words.next()) {
        (Some(word), None) => word.trim_matches(|c| c == '"' || c == '*').chars().count() >= 4,
        _ => true,
    }
}

// ── BibleDb methods ─────────────────────────────────────────────────

impl BibleDb {
    pub fn search_verses(
        &self,
        query: &str,
        translation_id: i64,
        limit: usize,
    ) -> Result<Vec<Verse>, BibleError> {
        let conn = self.conn();
        let order = if worth_ranking(query) { "ORDER BY fts.rank " } else { "" };
        let mut stmt = conn.prepare(&format!(
            "SELECT v.id, v.translation_id, v.book_number, v.book_name, v.book_abbreviation, v.chapter, v.verse, v.text \
             FROM verses_fts fts \
             JOIN verses v ON v.rowid = fts.rowid \
             WHERE fts.text MATCH ?1 AND v.translation_id = ?2 \
             {order}LIMIT ?3"
        ))?;
        #[expect(
            clippy::cast_possible_wrap,
            reason = "limit is a small page-size value that fits in i64"
        )]
        let limit_i64 = limit as i64;
        let rows = stmt.query_map(
            rusqlite::params![query, translation_id, limit_i64],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Search verses using FTS5 with BM25 ranking across all English translations.
    ///
    /// It tries three tiers in order and drops stop words for speed:
    /// 1. Phrase finds the exact substring, in about 5ms.
    /// 2. AND needs every significant word, in about 5-20ms.
    /// 3. OR takes the rarest significant words, [`OR_MATCH_BUDGET`] matches at a time.
    ///
    /// Results are deduplicated by verse reference across translations.
    pub fn search_verses_bm25(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<Bm25Result>, BibleError> {
        let conn = self.conn();
        let fetch_limit = limit * 4;

        // Tier 1, exact phrase match.
        let phrase = build_phrase_query(query);
        log::debug!("[FTS5-BM25] Phrase: {phrase:?}");
        let mut all_results = run_fts_query(&conn, &phrase, fetch_limit)?;

        // Tier 2, AND without stop words.
        if dedup_count(&all_results) < limit {
            let and_q = build_and_query(query);
            if !and_q.is_empty() {
                log::debug!("[FTS5-BM25] AND: {and_q:?}");
                all_results.extend(run_fts_query(&conn, &and_q, fetch_limit)?);
            }
        }

        // Tier 3, OR on the rarest significant words, a budget at a time.
        if dedup_count(&all_results) < limit {
            let found = or_tier(&conn, query, limit, &all_results)?;
            all_results.extend(found);
        }

        let results = dedup_results(all_results, limit);
        log::debug!("[FTS5-BM25] Found {} unique verses", results.len());
        Ok(results)
    }

    /// FTS5 search for live detection. It only uses the phrase and AND tiers.
    ///
    /// The OR tier matches nearly any sentence, so live detection leaves it
    /// out. Manual search still uses all three tiers through
    /// [`Self::search_verses_bm25`]. Each result carries its tier and the raw
    /// BM25 rank. A verse the phrase tier found is not reported again by the
    /// AND tier.
    pub fn search_verses_bm25_live(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<TieredBm25Result>, BibleError> {
        let conn = self.conn();
        let fetch_limit = limit * 4;
        let mut out: Vec<TieredBm25Result> = Vec::new();
        let mut seen: HashSet<(i32, i32, i32)> = HashSet::new();

        let phrase = build_phrase_query(query);
        for r in run_fts_query(&conn, &phrase, fetch_limit)? {
            if seen.insert((r.book_number, r.chapter, r.verse)) {
                out.push(TieredBm25Result {
                    tier: FtsTier::Phrase,
                    rank: r.rank,
                    book_number: r.book_number,
                    book_name: r.book_name,
                    chapter: r.chapter,
                    verse: r.verse,
                });
            }
        }

        if out.len() < limit {
            let and_q = build_and_query(query);
            if !and_q.is_empty() {
                for r in run_fts_query(&conn, &and_q, fetch_limit)? {
                    if seen.insert((r.book_number, r.chapter, r.verse)) {
                        out.push(TieredBm25Result {
                            tier: FtsTier::And,
                            rank: r.rank,
                            book_number: r.book_number,
                            book_name: r.book_name,
                            chapter: r.chapter,
                            verse: r.verse,
                        });
                    }
                }
            }
        }

        out.truncate(limit);
        Ok(out)
    }

    pub fn search_books(&self, query: &str) -> Result<Vec<Book>, BibleError> {
        let conn = self.conn();
        let pattern = format!("{query}%");
        let mut stmt = conn.prepare(
            "SELECT b.id, b.translation_id, b.book_number, b.name, b.abbreviation, b.testament, \
                    (SELECT COALESCE(MAX(v.chapter), 0) FROM verses v \
                     WHERE v.translation_id = b.translation_id AND v.book_number = b.book_number) \
             FROM books b \
             WHERE b.name LIKE ?1 OR b.abbreviation LIKE ?1 \
             ORDER BY b.book_number",
        )?;
        let rows = stmt.query_map(rusqlite::params![pattern], |row: &rusqlite::Row| {
            Ok(Book {
                id: row.get(0)?,
                translation_id: row.get(1)?,
                book_number: row.get(2)?,
                name: row.get(3)?,
                abbreviation: row.get(4)?,
                testament: row.get(5)?,
                chapters: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn significant_word_count_filters_stop_words() {
        // "for", "so" and "the" are stop words, leaving God, loved, world.
        assert_eq!(significant_word_count("for God so loved the world"), 3);
    }

    #[test]
    fn significant_word_count_long_quote() {
        let q = "be doers of the word and not hearers only deceiving your own selves";
        assert!(significant_word_count(q) >= 6, "got {}", significant_word_count(q));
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
        assert_eq!(build_and_query("o'er the land"), "\"o'er\" \"land\"");
        // clean_word drops the operators and quotes, and quoting covers the rest.
        assert_eq!(build_and_query("NEAR/2 AND* \"fire\""), "\"NEAR2\" \"fire\"");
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
        let all: Vec<(i64, String)> =
            (1..=20).map(|n| (n * 100, format!("word{n}"))).rev().collect();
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
        assert_eq!(groups, [r#""shepherd" OR "faith""#, r#""unto""#, r#""lord""#]);
    }

    #[test]
    fn or_groups_give_a_common_word_its_own_query() {
        let groups = or_groups(&rarest_words(counted(&[(47_242, "lord"), (23_542, "said")])));
        assert_eq!(groups, [r#""said""#, r#""lord""#]);
        assert_eq!(or_groups(&rarest_words(counted(&[(0, "zzyzx")]))), Vec::<String>::new());
    }

    #[test]
    fn rarest_words_keep_a_word_with_letters_the_fold_leaves() {
        let rare = rarest_words(counted(&[(0, "shøpherd"), (872, "want")]));
        assert_eq!(or_groups(&rare), [r#""shøpherd" OR "want""#]);
    }

    #[test]
    fn words_held_counts_each_query_word_once_ignoring_case_and_accents() {
        let words = ["jesus".to_string(), "wept".to_string(), "world".to_string()];
        assert_eq!(words_held("Jesus wept.", &words), 2);
        assert_eq!(words_held("JÉSUS, Jesus' wept; the world", &words), 3);
        assert_eq!(words_held("Jesusa wept", &words), 1);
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
            conn.execute(
                "INSERT INTO verses (id, translation_id, book_number, book_name, \
                 book_abbreviation, chapter, verse, text) \
                 VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![id, book_number, book, book, chapter, verse, text],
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
            seed_verse(&conn, 1, 43, "John", 3, 16,
                "For God so loved the world, that he gave his only begotten Son, \
                 that whosoever believeth in him should not perish, but have everlasting life.");
            seed_verse(&conn, 2, 59, "James", 1, 22,
                "But be ye doers of the word, and not hearers only, deceiving your own selves.");
            seed_verse(&conn, 3, 19, "Psalms", 23, 1,
                "The LORD is my shepherd; I shall not want.");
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
            seed_verse(&conn, 1, 1, "Genesis", 1, 1,
                "And the earth was without form, and void; and darkness was upon the face \
                 of the deep, and the light of many days came after.");
            seed_verse(&conn, 2, 1, "Genesis", 1, 3,
                "And God said, Let there be light: and there was light.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            let hits = db.search_verses("light", 1, 10).unwrap();
            let order: Vec<_> = hits.iter().map(|v| v.verse).collect();
            assert_eq!(order, vec![3, 1]);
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
            seed_verse(&conn, 2, 1, "Genesis", 1, 3, "Let there be light: and there was light.");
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
                .search_verses_bm25_live("For God so loved the world, that he gave his only begotten Son", 10)
                .unwrap();
            assert!(!results.is_empty());
            assert_eq!(results[0].tier, FtsTier::Phrase);
            assert_eq!(results[0].book_name, "John");
            assert_eq!((results[0].chapter, results[0].verse), (3, 16));
            assert!(results[0].rank < 0.0, "BM25 rank must be the raw negative score");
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
    }
}
