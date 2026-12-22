use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use rusqlite::{Connection, OptionalExtension};

use crate::db::{translation_schema, BibleDb};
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
    // A hyphenated word is one word, as on main, so a hyphen never adds to the
    // count that gates 0.82 quotes.
    terms(text).filter(|t| significant(&t.cleaned_joined())).count()
}

/// Count the different significant words, so "God is good, God is good" has 2.
pub fn distinct_significant_word_count(text: &str) -> usize {
    let words: HashSet<String> = terms(text)
        .map(|t| t.cleaned_joined().to_lowercase())
        .filter(|w| significant(w))
        .collect();
    words.len()
}

fn significant(w: &str) -> bool {
    w.len() >= 2 && !is_stop_word(w) && !is_contraction(w)
}

// ── FTS5 query builders ─────────────────────────────────────────────

/// A curly apostrophe, as a phone or word processor types it, becomes the
/// ASCII one the index and the rules below expect.
fn straight(c: char) -> char {
    if c == '\u{2019}' || c == '\u{2018}' { '\'' } else { c }
}

/// Elisions whose leading apostrophe belongs to the word. Each is dropped
/// like a contraction, since "'cause" required as "cause" misses the verse.
const ELISIONS: [&str; 10] =
    ["tis", "twas", "twere", "twill", "em", "neath", "cause", "til", "bout", "gainst"];

/// One spoken word. A hyphen between two letters, as in "long-suffering",
/// keeps its parts together: the Bibles index some such words as one token
/// ("longsuffering") and others as two ("well pleased"), so each tier tries both.
enum Term<'a> {
    Word(&'a str),
    Hyphenated(Vec<&'a str>),
}

impl Term<'_> {
    /// The cleaned parts of a hyphenated word, or the cleaned word.
    fn cleaned_parts(&self) -> Vec<String> {
        match self {
            Term::Word(w) => vec![clean_word(w)],
            Term::Hyphenated(parts) => {
                parts.iter().map(|p| clean_word(p)).filter(|p| !p.is_empty()).collect()
            }
        }
    }

    /// The word as one token, which is how "longsuffering" is indexed.
    fn cleaned_joined(&self) -> String {
        self.cleaned_parts().concat()
    }
}

/// Terms split on spaces and on em and en dashes, as the index's tokenizer
/// splits them, so "bread—of" is two words and not "breadof". A hyphen splits
/// too, unless it joins two letters inside a word. A dash set apart by spaces,
/// or at the edge of a word, is punctuation.
fn terms(text: &str) -> impl Iterator<Item = Term<'_>> {
    text.split(|c: char| c.is_whitespace() || matches!(c, '\u{2013}' | '\u{2014}'))
        .filter(|w| !w.is_empty())
        .flat_map(|token| {
            let parts: Vec<&str> = token.split('-').collect();
            let joins_letters = parts.windows(2).all(|p| {
                p[0].chars().last().is_some_and(char::is_alphabetic)
                    && p[1].chars().next().is_some_and(char::is_alphabetic)
            });
            if parts.len() > 1 && joins_letters {
                vec![Term::Hyphenated(parts)]
            } else {
                parts.into_iter().filter(|p| !p.is_empty()).map(Term::Word).collect()
            }
        })
}

/// Clean the input by stripping chars that aren't alphanumeric or apostrophes.
/// Quote marks around a word go too, so ‘It’s and spirit’ read as It's and
/// spirit; only an elision ('tis) keeps its leading apostrophe. A quoted
/// ‘cause’ is the real word, the one elision that is also one; ‘em’ stays elided.
fn clean_word(w: &str) -> String {
    let w: String = w.chars().map(straight).filter(|c| c.is_alphanumeric() || *c == '\'').collect();
    let inner = w.trim_matches('\'');
    let quoted_word = w.ends_with('\'') && inner.eq_ignore_ascii_case("cause");
    let elided = w.starts_with('\'') && !quoted_word;
    if elided && ELISIONS.contains(&inner.to_lowercase().as_str()) {
        format!("'{inner}")
    } else {
        inner.to_string()
    }
}

/// Most phrases a hyphenated input expands to. Each hyphenated word doubles
/// them, and past this the later ones keep only their split form.
const PHRASE_VARIANTS: usize = 8;

/// Exact phrase match. Wraps the whole input in double quotes.
/// `"Follow peace with all men"` matches only verses containing that exact sequence.
/// FTS5 can't put an OR inside a phrase, so a hyphenated word makes two phrases,
/// one with its parts apart and one with them joined, as `"a long suffering"
/// OR "a longsuffering"`. A spoken elision ('Cause) at the start is left out, as
/// in the other tiers; one inside the phrase stays, since "for this 'cause" is
/// the real word.
fn build_phrase_query(input: &str) -> String {
    let text = |w: &str| -> String {
        w.chars().map(straight).filter(|c| c.is_alphanumeric() || *c == '\'').collect()
    };
    let add = |v: &mut String, word: &str| {
        if !v.is_empty() {
            v.push(' ');
        }
        v.push_str(word);
    };
    let mut phrases = vec![String::new()];
    let mut started = false;
    for term in terms(input) {
        match term {
            Term::Word(w) => {
                let word = text(w);
                if word.is_empty() || (!started && clean_word(w).starts_with('\'')) {
                    continue;
                }
                for v in &mut phrases {
                    add(v, &word);
                }
            }
            Term::Hyphenated(parts) => {
                let parts: Vec<String> = parts.into_iter().map(text).collect();
                let (apart, joined) = (parts.join(" "), parts.concat());
                if phrases.len() * 2 <= PHRASE_VARIANTS {
                    phrases = phrases
                        .iter()
                        .flat_map(|v| [(v, &apart), (v, &joined)])
                        .map(|(v, w)| {
                            let mut v = v.clone();
                            add(&mut v, w);
                            v
                        })
                        .collect();
                } else {
                    for v in &mut phrases {
                        add(v, &apart);
                    }
                }
            }
        }
        started = true;
    }
    if !started {
        return String::new();
    }
    phrases.iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join(" OR ")
}

/// Whether a cleaned word is a spoken contraction such as "it's", "who's",
/// "don't", "o'er" or "'tis". The index holds "it s" for it, which almost no
/// verse does, so the AND tier can't require it. A word ending in 's is one
/// when its stem is a stop word, "let", "where", "why" or a pronoun such as
/// "nobody" or "everything"; any other 's word is a possessive ("God's") and
/// stays. A leading apostrophe marks an old elision ('tis, 'em), the only
/// words [`clean_word`] leaves one on. An inner apostrophe with at most 3
/// letters after it marks one. A long tail keeps "l'Éternel" and other
/// non-English forms, whose short part comes first.
fn is_contraction(word: &str) -> bool {
    let w = word.to_lowercase();
    if let Some(stem) = w.strip_suffix("'s") {
        let pronoun = ["body", "thing", "one"].iter().any(|end| {
            stem.strip_suffix(end).is_some_and(|p| ["every", "some", "no", "any"].contains(&p))
        });
        return pronoun || ["let", "where", "why"].contains(&stem) || is_stop_word(stem);
    }
    if let Some(rest) = w.strip_prefix('\'') {
        return ELISIONS.contains(&rest);
    }
    w.rsplit_once('\'').is_some_and(|(head, tail)| {
        !head.is_empty() && (1..=3).contains(&tail.chars().count())
    })
}

/// AND query without stop words, so every significant word must be present.
/// `"be doers of the word"` becomes `"doers" "word"`, which finds James 1:22.
/// Each word is quoted so FTS5 never reads user text as syntax, as it did with
/// the apostrophe in `o'er`. Contractions are left out: the phrase tier still
/// matches them, and here they are too common to narrow anything. Capped at 12
/// terms so long text doesn't produce slow queries.
fn build_and_query(input: &str) -> String {
    let tokens: Vec<String> = terms(input)
        .filter(|t| significant(&t.cleaned_joined()))
        .take(12)
        .filter_map(|t| match t {
            Term::Word(w) => Some(format!("\"{}\"", clean_word(w))),
            // The parts, as the index holds "well pleased", or the joined form,
            // as it holds "longsuffering". In parentheses for FTS5.
            Term::Hyphenated(_) => {
                let parts: Vec<String> = (t.cleaned_parts().into_iter())
                    .filter(|p| significant(p))
                    .map(|p| format!("\"{p}\""))
                    .collect();
                (!parts.is_empty())
                    .then(|| format!("(({}) OR \"{}\")", parts.join(" AND "), t.cleaned_joined()))
            }
        })
        .collect();
    // FTS5 reads a space before or after a parenthesis as a syntax error, so
    // a query with a group joins its terms with an explicit AND.
    tokens.join(if tokens.iter().any(|t| t.starts_with('(')) { " AND " } else { " " })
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

/// Lowercase a word and drop the accents English Bible users type, so "Jésus"
/// is looked up as "jesus", the way the FTS index (its `unicode61` tokenizer)
/// stores it. The table holds every accented letter in the shipped Bibles and
/// hymnals (checked against their text). A letter outside it, such as "ř" in a
/// user's hymnal, stays as it is, which only costs the planner a missed count.
fn fold_word(word: &str) -> String {
    const ACCENTED: [(char, &str); 8] = [
        ('a', "àáâãäå"),
        ('c', "ç"),
        ('e', "èéêë"),
        ('i', "ìíîï"),
        ('n', "ñ"),
        ('o', "òóôõö"),
        ('u', "ùúûü"),
        ('y', "ýÿ"),
    ];
    word.chars()
        .flat_map(char::to_lowercase)
        // Combining accents, such as the dot a lowercased "İ" leaves behind.
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .map(|c| {
            if c.is_ascii() {
                return c;
            }
            ACCENTED.iter().find(|(_, accented)| accented.contains(c)).map_or(c, |(base, _)| *base)
        })
        .collect()
}

/// The OR tier's candidate words: no stop words, at least 3 chars, accents
/// folded, at most [`OR_WORDS_COUNTED`]. The tokenizer splits on apostrophes.
/// A contraction keeps its first part ("where's" is "where"), except a negation,
/// whose "don" or "isn" no verse means. Any other word keeps its longest part:
/// "God's" is "god" and "l'Éternel" is "eternel".
fn or_words(input: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    // A hyphenated word searches its parts and the joined form, since either
    // may be what the index holds.
    let forms = terms(input).flat_map(|t| {
        let mut forms = t.cleaned_parts();
        if matches!(t, Term::Hyphenated(_)) {
            forms.push(t.cleaned_joined());
        }
        forms
    });
    for w in forms.filter(|w| !w.to_lowercase().ends_with("n't")) {
        let w = or_form(&w);
        if w.len() >= 3 && !is_stop_word(&w) && !found.contains(&w) {
            found.push(w);
        }
    }
    found.truncate(OR_WORDS_COUNTED);
    found
}

/// The part of a cleaned word the OR tier searches, accents folded.
fn or_form(w: &str) -> String {
    let part = if is_contraction(w) {
        w.split('\'').next()
    } else {
        w.split('\'').max_by_key(|part| part.chars().count())
    };
    fold_word(part.unwrap_or_default())
}

/// Each hyphenated word of the input as its joined form and its parts, in the
/// shape [`or_words`] searches them.
fn hyphenated(input: &str) -> impl Iterator<Item = (String, Vec<String>)> + '_ {
    terms(input).filter(|t| matches!(t, Term::Hyphenated(_))).map(|t| {
        let parts = t.cleaned_parts().iter().map(|p| fold_word(p)).collect();
        (fold_word(&t.cleaned_joined()), parts)
    })
}

/// The words worth searching, rarest first and at most [`OR_WORDS_USED`].
///
/// An ASCII word in no verse can't match and is left out. A word with other
/// letters stays: the fold covers the common accents, but the index may still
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

/// Words the pair query uses. Five words make 10 pairs. More cost more than
/// the few extra matches are worth.
const OR_PAIR_WORDS: usize = 5;

/// Most verses a word may be in and still be paired. Pairing two very common
/// words, such as "god" and "come", reads both long lists and is slow.
const OR_PAIR_MAX_DOCS: i64 = 20_000;

/// Most verses all the paired words may be in together. The query reads every
/// word's list, so five words just under [`OR_PAIR_MAX_DOCS`] took over 100 ms
/// while the usual pair search takes 15 to 30. It applies from the fourth word
/// on: the three rarest are always paired, or a query of common words such as
/// "people son king man land" would get no pair search at all.
const OR_PAIR_TOTAL_DOCS: i64 = 30_000;

/// Words paired whatever their total, if each is under [`OR_PAIR_MAX_DOCS`].
/// Three words under 20,000 cost about 50 ms at worst.
const OR_PAIR_MIN_WORDS: usize = 3;

/// A query for verses that hold at least two of the rarest words, as
/// `("a" AND "b") OR ("a" AND "c") OR ("b" AND "c")`. FTS5 ranks only what
/// each pair matches, so it costs far less than an OR of common words, and
/// every verse it finds holds two or more. Words are taken rarest first and
/// the first one over [`OR_PAIR_MAX_DOCS`], or a fourth or later one that would
/// push the total over [`OR_PAIR_TOTAL_DOCS`], ends the list. Empty under three
/// words, where the AND tier has already looked.
fn or_pairs(rare: &[(i64, String)]) -> String {
    let mut total = 0;
    let words: Vec<&String> = rare
        .iter()
        .take(OR_PAIR_WORDS)
        .enumerate()
        .take_while(|(i, (docs, _))| {
            total += docs;
            *docs <= OR_PAIR_MAX_DOCS && (*i < OR_PAIR_MIN_WORDS || total <= OR_PAIR_TOTAL_DOCS)
        })
        .map(|(_, (_, word))| word)
        .collect();
    if words.len() < 3 {
        return String::new();
    }
    let mut pairs = Vec::new();
    for (i, a) in words.iter().enumerate() {
        for b in &words[i + 1..] {
            pairs.push(format!("(\"{a}\" AND \"{b}\")"));
        }
    }
    pairs.join(" OR ")
}

/// What the OR tier searches for: the pair query and the single-word groups,
/// rarest words first, and the words themselves, so the results can be scored
/// by how many each verse has.
struct OrPlan {
    pairs: String,
    groups: Vec<String>,
    words: Vec<String>,
}

/// Build the OR plan, counting each word's verses from the FTS index. Each
/// count is one index lookup of a few milliseconds at most.
fn build_or_plan(conn: &Connection, input: &str) -> Result<OrPlan, BibleError> {
    let words = or_words(input);
    if words.is_empty() {
        return Ok(OrPlan { pairs: String::new(), groups: Vec::new(), words });
    }
    let mut stmt = conn.prepare_cached("SELECT doc FROM temp.verses_vocab WHERE term = ?1")?;
    let mut counted = Vec::with_capacity(words.len());
    for word in words {
        let docs: Option<i64> = stmt.query_row([&word], |row| row.get(0)).optional()?;
        counted.push((docs.unwrap_or(0), word));
    }
    // A hyphenated word the index holds joined ("bethlehem") needs only that
    // form. Its parts would count as extra held words in a verse that spells
    // it "Beth-lehem", and push verses that hold other query words down.
    // A part also said on its own ("beth Beth-lehem") stays.
    let docs_of = |w: &str| counted.iter().find(|(_, c)| c == w).map_or(0, |(d, _)| *d);
    let alone: Vec<String> = terms(input)
        .filter_map(|t| if let Term::Word(w) = t { Some(or_form(&clean_word(w))) } else { None })
        .collect();
    let drop: Vec<String> = hyphenated(input)
        .filter(|(joined, _)| docs_of(joined) > 0)
        .flat_map(|(_, parts)| parts)
        .filter(|part| !alone.contains(part))
        .collect();
    counted.retain(|(_, w)| !drop.contains(w));
    let rare = rarest_words(counted);
    let words: Vec<String> = rare.iter().map(|(_, word)| word.clone()).collect();
    let groups = or_groups(&rare);
    // With one group, the pair query would mostly re-rank verses that group's
    // top rows already hold. Word scores over 161 queries showed no loss
    // without it, and it saves a query.
    let pairs = if groups.len() > 1 { or_pairs(&rare) } else { String::new() };
    Ok(OrPlan { pairs, groups, words })
}

/// Which of `words` the verse text holds, one bit each. It splits and folds
/// the text the way the index does, so "Jesus'" and "JESUS" both hold "jesus".
fn word_mask(text: &str, words: &[String]) -> u16 {
    let folded = fold_word(text);
    let held: HashSet<&str> =
        folded.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    words
        .iter()
        .enumerate()
        .filter(|(_, w)| held.contains(w.as_str()))
        .fold(0, |mask, (i, _)| mask | 1 << i)
}

// ── SQL runner ──────────────────────────────────────────────────────

/// Run a BM25-ranked FTS5 query across all English translations. With
/// `with_text`, each row carries the verse text for the OR tier to score. Without
/// it the text is left out, which lets an index answer the query on its own.
#[expect(
    clippy::cast_possible_wrap,
    reason = "limit is a small page-size value that fits in i64"
)]
fn run_fts_rows(
    conn: &Connection,
    fts_query: &str,
    limit: usize,
    with_text: bool,
) -> Result<Vec<(String, Bm25Result)>, BibleError> {
    if fts_query.is_empty() {
        return Ok(vec![]);
    }
    let text = if with_text { "v.text" } else { "''" };
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT bm25(verses_fts) as rank, v.book_number, v.book_name, v.chapter, v.verse, {text} \
         FROM verses_fts fts \
         JOIN verses v ON v.rowid = fts.rowid \
         JOIN translations t ON v.translation_id = t.id \
         WHERE fts.text MATCH ?1 AND t.language = 'en' \
         ORDER BY rank \
         LIMIT ?2"
    ))?;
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
    Ok(run_fts_rows(conn, fts_query, limit, false)?.into_iter().map(|(_, r)| r).collect())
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

/// The OR tier. It first looks for verses that hold two or more of the
/// rarest words (a pair query), then for verses with any one of them, a
/// budget of matches at a time. Each takes a deep pool of rows and stops once
/// the pool and `earlier` results hold `limit` different verses. A verse holds
/// a word if any of its rows the queries returned does, in any English
/// translation, since the query may be worded like another translation. Rows
/// the queries didn't return don't count. Verses that hold more of the query's words
/// go first. Within the same count the order is the queries' own, so pairs
/// come before singles and BM25 breaks ties.
fn or_tier(
    conn: &Connection,
    query: &str,
    limit: usize,
    earlier: &[Bm25Result],
) -> Result<Vec<Bm25Result>, BibleError> {
    let plan = build_or_plan(conn, query)?;
    let mut seen: HashSet<(i32, i32, i32)> =
        earlier.iter().map(|r| (r.book_number, r.chapter, r.verse)).collect();
    // Pooled verses in first-found order, with the words they hold so far.
    let mut pool: Vec<(Bm25Result, u16)> = Vec::new();
    let mut at: HashMap<(i32, i32, i32), usize> = HashMap::new();
    let queries = Some(&plan.pairs).filter(|p| !p.is_empty()).into_iter().chain(&plan.groups);
    for or_q in queries {
        log::debug!("[FTS5-BM25] OR: {or_q:?}");
        for (text, r) in run_fts_rows(conn, or_q, limit * OR_ROWS_PER_VERSE, true)? {
            let key = (r.book_number, r.chapter, r.verse);
            let held = if plan.words.len() > 1 { word_mask(&text, &plan.words) } else { 0 };
            if let Some(&i) = at.get(&key) {
                pool[i].1 |= held;
            } else if seen.insert(key) {
                at.insert(key, pool.len());
                pool.push((r, held));
            }
        }
        if seen.len() >= limit {
            break;
        }
    }
    // The sort is stable, so equal counts keep the queries' order.
    pool.sort_by_key(|(_, held)| std::cmp::Reverse(held.count_ones()));
    Ok(pool.into_iter().map(|(r, _)| r).collect())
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
        let conn = self.long_conn();
        let order = if worth_ranking(query) { "ORDER BY fts.rank " } else { "" };
        let schema = translation_schema(translation_id);
        let mut stmt = conn.prepare(&format!(
            "SELECT v.id, v.translation_id, v.book_number, v.book_name, v.book_abbreviation, v.chapter, v.verse, v.text \
             FROM {schema}.verses_fts fts \
             JOIN {schema}.verses v ON v.rowid = fts.rowid \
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
        let conn = self.long_conn();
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
        let conn = self.live_conn();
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

    /// The verses that hold `text` word for word, as the phrase tier reads it,
    /// each once as (book, chapter, verse) and at most `limit` of them, in no set
    /// order. Nothing is ranked, so the query stops at the `limit`th verse.
    /// Early quote cards ask it whether the words heard so far fit one verse.
    #[expect(
        clippy::cast_possible_wrap,
        reason = "limit is a small count that fits in i64"
    )]
    pub fn phrase_verses(&self, text: &str, limit: usize) -> Result<Vec<(i32, i32, i32)>, BibleError> {
        let phrase = build_phrase_query(text);
        if phrase.is_empty() {
            return Ok(vec![]);
        }
        let conn = self.live_conn();
        let mut stmt = conn.prepare_cached(
            "SELECT DISTINCT v.book_number, v.chapter, v.verse \
             FROM verses_fts fts \
             JOIN verses v ON v.rowid = fts.rowid \
             JOIN translations t ON v.translation_id = t.id \
             WHERE fts.text MATCH ?1 AND t.language = 'en' \
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(rusqlite::params![phrase, limit as i64], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(BibleError::from)
    }

    pub fn search_books(&self, query: &str) -> Result<Vec<Book>, BibleError> {
        let conn = self.point_conn();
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
mod tests;
