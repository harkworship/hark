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
mod tests {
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
        assert_eq!(build_and_query("and the land"), "\"land\"");
        // clean_word drops the operators and quotes, and quoting covers the rest.
        assert_eq!(build_and_query("NEAR/2 AND* \"fire\""), "\"NEAR2\" \"fire\"");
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
            "who's", "how's", "it's", "let's", "o'er", "ne'er", "'tis", "thou'rt", "don't",
            "where's", "why's", "nobody's", "everything's", "everybody's", "'twas",
        ];
        for word in dropped {
            assert!(is_contraction(word), "{word} should be dropped");
        }
        // A possessive of any other word, a plain word, a trailing apostrophe and
        // a French article before a long word all stay.
        let kept = ["lord's", "god's", "faith", "apostles'", "l'éternel", "'blessed", "'faith'"];
        for word in kept {
            assert!(!is_contraction(word), "{word} should stay");
        }
        assert_eq!(
            build_and_query("Who's o'er the Lord's land, 'tis God's"),
            "\"Lord's\" \"land\" \"God's\""
        );
        assert_eq!(build_and_query("l'Éternel règne"), "\"l'Éternel\" \"règne\"");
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
        assert_eq!(build_and_query("God\u{2019}s word, don\u{2019}t"), "\"God's\" \"word\"");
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
            for quoted in [quote(plain), format!("'{plain}'"), format!("Jesus said, '{plain}'")] {
                let said = format!("Jesus said, {plain}");
                let plain = if quoted.starts_with("Jesus") { said.as_str() } else { plain };
                assert_eq!(significant_word_count(&quoted), significant_word_count(plain));
                assert_eq!(build_and_query(&quoted), build_and_query(plain), "{quoted}");
            }
        }
        assert_eq!(build_and_query("\u{2018}Blessed peacemakers\u{2019}"),
            "\"Blessed\" \"peacemakers\"");
        assert_eq!(build_and_query("'tis \u{2018}em blessed"), "\"blessed\"");
        assert_eq!(or_words("\u{2018}Blessed peacemakers\u{2019}"), ["blessed", "peacemakers"]);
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
            ("'cause the Lord is my shepherd and my guide", "the Lord is my shepherd and my guide"),
            ("'Til we all come in the unity of the faith", "we all come in the unity of the faith"),
            ("‘bout the love of God", "the love of God"),
            ("'gainst the wiles of the devil", "the wiles of the devil"),
        ] {
            assert_eq!(build_and_query(spoken), build_and_query(plain), "{spoken}");
            assert_eq!(or_words(spoken), or_words(plain), "{spoken}");
            assert_eq!(significant_word_count(spoken), significant_word_count(plain), "{spoken}");
        }
    }

    #[test]
    fn dashes_split_words_as_the_index_does() {
        assert_eq!(build_and_query("Peres—your kingdom"), build_and_query("Peres your kingdom"));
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
        assert_eq!(build_and_query("you can't out-give God"),
            "((\"give\") OR \"outgive\") AND \"God\"");
        assert_eq!(build_phrase_query("Esau sold his birth-right"),
            "\"Esau sold his birth right\" OR \"Esau sold his birthright\"");
        assert_eq!(build_phrase_query("I am thy fellow-servant."),
            "\"I am thy fellow servant\" OR \"I am thy fellowservant\"");
        assert_eq!(or_words("first-born of every creature"),
            ["first", "born", "firstborn", "every", "creature"]);
    }

    #[test]
    fn a_dash_used_as_punctuation_still_splits() {
        assert_eq!(build_and_query("God - and only God"), build_and_query("God and only God"));
        assert_eq!(build_phrase_query("God - and only God"), "\"God and only God\"");
        assert_eq!(build_phrase_query("still—and know"), "\"still and know\"");
        assert_eq!(build_phrase_query("-still -and- know-"), "\"still and know\"");
    }

    #[test]
    fn a_hyphenated_word_counts_once_toward_the_quote_gate() {
        assert_eq!(significant_word_count("long-suffering"), 1);
        let fruit = "the fruit of the Spirit is love joy peace long-suffering";
        assert_eq!(significant_word_count(fruit), 6);
        assert_eq!(significant_word_count("mother-in-law"), 1);
        // Six words only with the hyphen split, so it must not reach the 0.82 gate.
        assert_eq!(significant_word_count("grace peace mercy love well-pleased"), 5);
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
        assert_eq!(build_phrase_query("\u{2018}til we all come"), "\"we all come\"");
        // Inside the phrase it is the real word and stays.
        assert_eq!(build_phrase_query("for this 'cause I bow"), "\"for this 'cause I bow\"");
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
        let pairs = or_pairs(&counted(&[(10, "a"), (20, "b"), (30, "c"), (28_000, "god")]));
        assert!(!pairs.contains("god"), "{pairs}");
        // Two words left, so no pair query at all.
        assert_eq!(or_pairs(&counted(&[(10, "a"), (20, "b"), (28_000, "c")])), "");
    }

    #[test]
    fn or_pairs_stop_when_the_words_together_are_too_common() {
        let pairs = or_pairs(&counted(&[(8_000, "a"), (9_000, "b"), (10_000, "c"), (11_000, "d")]));
        assert!(pairs.contains("\"c\"") && !pairs.contains("\"d\""), "{pairs}");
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
        assert!(pairs.contains("\"c\"") && !pairs.contains("\"d\""), "{pairs}");
        assert_eq!(or_pairs(&counted(&[(9_000, "a"), (12_000, "b"), (20_001, "c")])), "");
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
                    id, translation_id, book_number, book, book, chapter, verse, text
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
            let hits = db.search_verses_bm25("alpha beta gamma nomatch", 2).unwrap();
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
            seed_verse(&conn, 1, 40, "Matthew", 2, 1, "Jesus was born in Bethlehem of Judea.");
            seed_verse(&conn, 2, 13, "1 Chronicles", 2, 51, "The father of Beth-lehem.");
            seed_verse(&conn, 3, 8, "Ruth", 1, 19, "They came to Bethlehem.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            // "Judaea" is in no verse, so the AND tier is empty and the OR tier ranks.
            let hits = db.search_verses_bm25("born in Beth-lehem of Judaea", 3).unwrap();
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
            seed_verse(&conn, 1, 40, "Matthew", 2, 1, "Jesus was born in Bethlehem.");
            seed_verse(&conn, 2, 6, "Joshua", 15, 9, "The border went to Beth on the hill.");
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
            seed_verse(&conn, 1, 1, "Genesis", 1, 1, "God's people don't doubt his word.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            // Whisper writes these apostrophes all the time. Unquoted, the AND
            // query was an FTS5 syntax error and the whole live search failed.
            let phrase = db.search_verses_bm25_live("God's people don't doubt", 10).unwrap();
            assert_eq!(phrase[0].tier, FtsTier::Phrase);
            let and = db.search_verses_bm25_live("his word, don't doubt God's people", 10).unwrap();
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
            seed_verse(&conn, 1, 44, "Acts", 20, 35,
                "It is more blessed to give than to receive.");
            seed_verse(&conn, 2, 43, "John", 14, 2, "In my Father's house are many rooms.");
            seed_verse(&conn, 3, 66, "Revelation", 1, 10, "I was in the Spirit on the Lord's day.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            // The index holds "it s" for "it's", which no verse does, so the AND
            // tier can't require it.
            let top = |query: &str| {
                let rows = db.search_verses_bm25_live(query, 10).unwrap();
                (rows[0].book_name.clone(), rows[0].chapter, rows[0].verse, rows[0].tier)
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
            seed_verse(&conn, 1, 19, "Psalms", 118, 23,
                "This is the Lord's doing; it is marvellous in our eyes.");
            seed_verse(&conn, 2, 43, "John", 1, 1, "Peace falls over the mountains and valleys.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            let top = |query: &str| {
                let rows = db.search_verses_bm25_live(query, 10).unwrap();
                (rows[0].book_name.clone(), rows[0].tier)
            };
            let and = |book: &str| (book.to_string(), FtsTier::And);
            assert_eq!(top("marvellous in our eyes, 'tis the Lord's doing"), and("Psalms"));
            assert_eq!(top("mountains and valleys, peace falls o'er them"), and("John"));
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
            seed_verse(&conn, 1, 48, "Galatians", 5, 22,
                "But the fruit of the Spirit is love, joy, peace, longsuffering, gentleness.");
            seed_verse(&conn, 2, 40, "Matthew", 3, 17,
                "This is my beloved Son, in whom I am well pleased.");
            seed_verse(&conn, 3, 43, "John", 3, 16,
                "For God so loved the world, that he gave his only begotten Son.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            let top = |query: &str| {
                let rows = db.search_verses_bm25_live(query, 10).unwrap();
                (rows[0].book_name.clone(), rows[0].tier)
            };
            let phrase = |book: &str| (book.to_string(), FtsTier::Phrase);
            assert_eq!(top("the fruit of the Spirit is love joy peace long-suffering"),
                phrase("Galatians"));
            let and = ("Galatians".to_string(), FtsTier::And);
            assert_eq!(top("long-suffering, peace, love, joy"), and);
            assert_eq!(top("love, joy, peace, long-suffering, gentleness"), phrase("Galatians"));
            assert_eq!(top("This is my beloved Son, in whom I am well-pleased"), phrase("Matthew"));
            let finder = db.search_verses_bm25("long-suffering", 5).unwrap();
            assert_eq!(finder[0].book_name, "Galatians");
        }

        #[test]
        fn live_search_phrase_hit_for_a_leading_elision() {
            let (db, _tmp) = fixture();
            let rows = db
                .search_verses_bm25_live(
                    "'Cause God so loved the world, that he gave his only begotten Son", 10)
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
            seed_in(&conn, 2, 10, (19, "Psalms", 23, 1), "The LORD is my shepherd; I shall lack nothing.");
            seed_in(&conn, 3, 11, (43, "Jean", 1, 1), "The LORD is my shepherd in another tongue.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            // Two English translations hold it, and it is still one verse. The
            // French row is never searched.
            assert_eq!(db.phrase_verses("the Lord is my shepherd", 5).unwrap(), vec![(19, 23, 1)]);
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
            (9, "I Samuel", 17, 50,
                "So David prevailed over the Philistine with a sling and with a \
                stone, and smote the Philistine, and slew him; but there was no \
                sword in the hand of David."),
            (9, "I Samuel", 17, 49,
                "And David put his hand in his bag, and took thence a stone, and \
                slang it, and smote the Philistine in his forehead, that the \
                stone sunk into his forehead; and he fell upon his face to the \
                earth."),
            (9, "I Samuel", 17, 40,
                "And he took his staff in his hand, and chose him five smooth \
                stones out of the brook, and put them in a shepherd’s bag which \
                he had, even in a scrip; and his sling was in his hand: and he \
                drew near to the Philistine."),
            (9, "I Samuel", 17, 41,
                "And the Philistine came on and drew near unto David; and the man \
                that bare the shield went before him."),
            (9, "I Samuel", 17, 48,
                "And it came to pass, when the Philistine arose, and came and \
                drew nigh to meet David, that David hasted, and ran toward the \
                army to meet the Philistine."),
            (9, "I Samuel", 17, 23,
                "And as he talked with them, behold, there came up the champion, \
                the Philistine of Gath, Goliath by name, out of the armies of \
                the Philistines, and spake according to the same words: and \
                David heard them."),
            (9, "I Samuel", 17, 4,
                "And there went out a champion out of the camp of the \
                Philistines, named Goliath, of Gath, whose height was six cubits \
                and a span."),
            (9, "I Samuel", 17, 51,
                "Therefore David ran, and stood upon the Philistine, and took his \
                sword, and drew it out of the sheath thereof, and slew him, and \
                cut off his head therewith. And when the Philistines saw their \
                champion was dead, they fled."),
            (20, "Proverbs", 26, 8,
                "As he that bindeth a stone in a sling, so is he that giveth \
                honour to a fool."),
            (9, "I Samuel", 21, 9,
                "And the priest said, The sword of Goliath the Philistine, whom \
                thou slewest in the valley of Elah, behold, it is here wrapped \
                in a cloth behind the ephod: if thou wilt take that, take it: \
                for there is no other save that here. And David said, There is \
                none like that; give it me."),
            (41, "Mark", 8, 36,
                "For what shall it profit a man, if he shall gain the whole \
                world, and lose his own soul?"),
            (40, "Matthew", 16, 26,
                "For what is a man profited, if he shall gain the whole world, \
                and lose his own soul? or what shall a man give in exchange for \
                his soul?"),
            (43, "John", 12, 19,
                "The Pharisees therefore said among themselves, Perceive ye how \
                ye prevail nothing? behold, the world is gone after him."),
            (19, "Psalms", 66, 8,
                "O bless our God, ye people, and make the voice of his praise to \
                be heard:"),
            (42, "Luke", 19, 4,
                "And he ran before, and climbed up into a sycomore tree to see \
                him: for he was to pass that way. "),
            (42, "Luke", 19, 5,
                "And when Jesus came to the place, he looked up, and saw him, and \
                said unto him, Zaccheus, make haste, and come down; for to day I \
                must abide at thy house."),
            (42, "Luke", 19, 6,
                "And he made haste, and came down, and received him joyfully."),
            (40, "Matthew", 14, 29,
                "And he said, Come. And when Peter was come down out of the ship, \
                he walked on the water, to go to Jesus."),
            (40, "Matthew", 14, 28,
                "And Peter answered him and said, Lord, if it be thou, bid me \
                come unto thee on the water."),
            (40, "Matthew", 14, 26,
                "And when the disciples saw him walking on the sea, they were \
                troubled, saying, It is a spirit; and they cried out for fear."),
            (43, "John", 21, 7,
                "Therefore that disciple whom Jesus loved saith unto Peter, It is \
                the Lord. Now when Simon Peter heard that it was the Lord, he \
                girt his fisher’s coat unto him, (for he was naked,) and did \
                cast himself into the sea."),
            (19, "Psalms", 119, 105,
                " Thy word is a lamp unto my feet, and a light unto my path."),
            (42, "Luke", 11, 34,
                "The light of the body is the eye: therefore when thine eye is \
                single, thy whole body also is full of light; but when thine eye \
                is evil, thy body also is full of darkness."),
            (18, "Job", 12, 5,
                "He that is ready to slip with his feet is as a lamp despised in \
                the thought of him that is at ease."),
            (19, "Psalms", 119, 101,
                "I have refrained my feet from every evil way, that I might keep \
                thy word."),
            (20, "Proverbs", 6, 23,
                "For the commandment is a lamp; and the law is light; and \
                reproofs of instruction are the way of life:"),
            (40, "Matthew", 11, 28,
                "Come unto me, all ye that labour and are heavy laden, and I will \
                give you rest."),
            (18, "Job", 3, 17,
                "There the wicked cease from troubling; and there the weary be at \
                rest."),
            (23, "Isaiah", 28, 12,
                "To whom he said, This is the rest wherewith ye may cause the \
                weary to rest; and this is the refreshing: yet they would not \
                hear."),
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
                ("david killed goliath with a sling and a stone", (9, 17, 50), &[9, 20]),
                ("god's word is a lamp to my feet", (19, 119, 105), &[19, 18, 20, 42]),
                (
                    "what's the point of gaining the whole world and losing your soul",
                    (41, 8, 36),
                    &[41, 40, 43, 19, 42],
                ),
                ("peter walked on the water", (40, 14, 29), &[40, 43]),
                ("zacchaeus climbed up a tree to see jesus", (42, 19, 4), &[42, 40, 43]),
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
            seed_verse(&conn, 1, 12, "II Kings", 21, 24,
                "And the people of the land slew all them that had conspired against \
                king Amon; and the people of the land made Josiah his son king in his \
                stead.");
            // Three of them, and two of them.
            seed_verse(&conn, 2, 12, "II Kings", 11, 14,
                "And when she looked, behold, the king stood by a pillar, as the manner \
                was, and the princes and the trumpeters by the king, and all the people \
                of the land rejoiced, and blew with trumpets: and Athaliah rent her \
                clothes, and cried, Treason, Treason.");
            seed_verse(&conn, 3, 12, "II Kings", 11, 12,
                "And he brought forth the king’s son, and put the crown upon him, and \
                gave him the testimony; and they made him king, and anointed him; and \
                they clapped their hands, and said, God save the king.");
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
            let first = hits.unwrap().first().map(|h| (h.book_number, h.chapter, h.verse));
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
            seed_in(&conn, 3, 1, matthew,
                "Come to me, all who labor and are heavy laden, and I will give you rest.");
            seed_in(&conn, 2, 2, matthew,
                "“Come to me, all you who are weary and burdened, and I will give you rest.");
            seed_in(&conn, 6, 3, matthew,
                "Then Jesus said, “Come to me, all of you who are weary and carry heavy \
                burdens, and I will give you rest.");
            seed_in(&conn, 4, 4, (1, "Genesis", 49, 15),
                "When he saw that a resting place was good And that the land was pleasant, \
                He bowed his shoulder to carry burdens, And became a slave at forced labor.");
            drop(conn);
            let db = BibleDb::open(tmp.path()).unwrap();
            let hits = db.search_verses_bm25("labor burdened burdens", 10).unwrap();
            let first = hits.first().map(|h| (h.book_number, h.chapter, h.verse));
            assert_eq!(first, Some((40, 11, 28)));
        }
    }
}
