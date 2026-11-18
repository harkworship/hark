use std::collections::VecDeque;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use super::automaton::{BookMatch, BookMatcher};
use super::context::ReferenceContext;
use super::fuzzy;
use super::parser;
use crate::types::{Detection, DetectionSource, VerseRef};

/// Spoken phrases that switch translation, mapped to the translation abbreviation.
const TRANSLATION_COMMANDS: &[(&str, &str)] = &[
    // NIV
    ("give me niv", "NIV"),
    ("read in niv", "NIV"),
    ("switch to niv", "NIV"),
    ("in the niv", "NIV"),
    ("can i have it in niv", "NIV"),
    ("can i have that in niv", "NIV"),
    ("show me niv", "NIV"),
    ("new international version", "NIV"),
    ("in new international", "NIV"),
    // ESV
    ("give me esv", "ESV"),
    ("read in esv", "ESV"),
    ("switch to esv", "ESV"),
    ("in the esv", "ESV"),
    ("can i have it in esv", "ESV"),
    ("can i have that in esv", "ESV"),
    ("show me esv", "ESV"),
    ("english standard version", "ESV"),
    ("in english standard", "ESV"),
    // NASB
    ("give me nasb", "NASB"),
    ("read in nasb", "NASB"),
    ("switch to nasb", "NASB"),
    ("in the nasb", "NASB"),
    ("can i have it in nasb", "NASB"),
    ("can i have that in nasb", "NASB"),
    ("show me nasb", "NASB"),
    ("new american standard", "NASB"),
    ("in new american", "NASB"),
    // NKJV
    ("give me nkjv", "NKJV"),
    ("read in nkjv", "NKJV"),
    ("switch to nkjv", "NKJV"),
    ("in the nkjv", "NKJV"),
    ("can i have it in nkjv", "NKJV"),
    ("can i have that in nkjv", "NKJV"),
    ("show me nkjv", "NKJV"),
    ("new king james", "NKJV"),
    ("in new king james", "NKJV"),
    // NLT
    ("give me nlt", "NLT"),
    ("read in nlt", "NLT"),
    ("switch to nlt", "NLT"),
    ("in the nlt", "NLT"),
    ("can i have it in nlt", "NLT"),
    ("can i have that in nlt", "NLT"),
    ("show me nlt", "NLT"),
    ("new living translation", "NLT"),
    ("in new living", "NLT"),
    // KJV
    ("give me kjv", "KJV"),
    ("read in kjv", "KJV"),
    ("switch to kjv", "KJV"),
    ("in the kjv", "KJV"),
    ("can i have it in kjv", "KJV"),
    ("can i have that in kjv", "KJV"),
    ("show me kjv", "KJV"),
    ("king james version", "KJV"),
    ("king james", "KJV"),
    ("in king james", "KJV"),
    // AMP
    ("give me amp", "AMP"),
    ("give me amplified", "AMP"),
    ("read in amplified", "AMP"),
    ("switch to amplified", "AMP"),
    ("in the amplified", "AMP"),
    ("can i have it in amplified", "AMP"),
    ("can i have that in amplified", "AMP"),
    ("can i have it in amp", "AMP"),
    ("can i have that in amp", "AMP"),
    ("show me amplified", "AMP"),
    ("show me amp", "AMP"),
    ("amplified bible", "AMP"),
    ("amplified version", "AMP"),
    ("amplified translation", "AMP"),
    ("in amplified version", "AMP"),
    ("in amplified translation", "AMP"),
    // SpaRV (Spanish - Reina-Valera 1909)
    ("give me reina valera", "SpaRV"),
    ("read in reina valera", "SpaRV"),
    ("switch to reina valera", "SpaRV"),
    ("in reina valera", "SpaRV"),
    ("can i have it in reina valera", "SpaRV"),
    ("can i have that in reina valera", "SpaRV"),
    ("show me reina valera", "SpaRV"),
    ("give me spanish", "SpaRV"),
    ("read in spanish", "SpaRV"),
    ("switch to spanish", "SpaRV"),
    ("in spanish", "SpaRV"),
    ("can i have it in spanish", "SpaRV"),
    ("can i have that in spanish", "SpaRV"),
    ("spanish version", "SpaRV"),
    ("spanish translation", "SpaRV"),
    // FreJND (French - J.N. Darby)
    ("give me french", "FreJND"),
    ("read in french", "FreJND"),
    ("switch to french", "FreJND"),
    ("in french", "FreJND"),
    ("can i have it in french", "FreJND"),
    ("can i have that in french", "FreJND"),
    ("show me french", "FreJND"),
    ("french version", "FreJND"),
    ("french translation", "FreJND"),
    ("darby french", "FreJND"),
    // PorBLivre (Portuguese - Biblia Livre)
    ("give me portuguese", "PorBLivre"),
    ("read in portuguese", "PorBLivre"),
    ("switch to portuguese", "PorBLivre"),
    ("in portuguese", "PorBLivre"),
    ("can i have it in portuguese", "PorBLivre"),
    ("can i have that in portuguese", "PorBLivre"),
    ("show me portuguese", "PorBLivre"),
    ("portuguese version", "PorBLivre"),
    ("portuguese translation", "PorBLivre"),
    ("biblia livre", "PorBLivre"),
    // MSG (The Message)
    ("give me message", "MSG"),
    ("give me the message", "MSG"),
    ("read in message", "MSG"),
    ("read in the message", "MSG"),
    ("switch to message", "MSG"),
    ("switch to the message", "MSG"),
    ("in the message", "MSG"),
    ("can i have it in message", "MSG"),
    ("can i have that in message", "MSG"),
    ("can i have it in the message", "MSG"),
    ("can i have that in the message", "MSG"),
    ("show me message", "MSG"),
    ("show me the message", "MSG"),
    ("message version", "MSG"),
    ("message translation", "MSG"),
    ("message bible", "MSG"),
    // HCSB (Holman Christian Standard Bible). Must come before CSB, which is a substring.
    ("give me hcsb", "HCSB"),
    ("read in hcsb", "HCSB"),
    ("switch to hcsb", "HCSB"),
    ("in the hcsb", "HCSB"),
    ("can i have it in hcsb", "HCSB"),
    ("can i have that in hcsb", "HCSB"),
    ("show me hcsb", "HCSB"),
    ("holman christian standard", "HCSB"),
    ("holman christian", "HCSB"),
    ("in holman christian", "HCSB"),
    // CSB (Christian Standard Bible)
    ("give me csb", "CSB"),
    ("read in csb", "CSB"),
    ("switch to csb", "CSB"),
    ("in the csb", "CSB"),
    ("can i have it in csb", "CSB"),
    ("can i have that in csb", "CSB"),
    ("show me csb", "CSB"),
    ("christian standard bible", "CSB"),
    ("christian standard", "CSB"),
    ("in christian standard", "CSB"),
    // NRSV (New Revised Standard Version). Must come before RSV, which is a substring.
    ("give me nrsv", "NRSV"),
    ("read in nrsv", "NRSV"),
    ("switch to nrsv", "NRSV"),
    ("in the nrsv", "NRSV"),
    ("can i have it in nrsv", "NRSV"),
    ("can i have that in nrsv", "NRSV"),
    ("show me nrsv", "NRSV"),
    ("new revised standard version", "NRSV"),
    ("new revised standard", "NRSV"),
    ("in new revised standard", "NRSV"),
    // RSV (Revised Standard Version)
    ("give me rsv", "RSV"),
    ("read in rsv", "RSV"),
    ("switch to rsv", "RSV"),
    ("in the rsv", "RSV"),
    ("can i have it in rsv", "RSV"),
    ("can i have that in rsv", "RSV"),
    ("show me rsv", "RSV"),
    ("revised standard version", "RSV"),
    ("revised standard", "RSV"),
    ("in revised standard", "RSV"),
    // NET (New English Translation)
    ("give me net", "NET"),
    ("read in net", "NET"),
    ("switch to net", "NET"),
    ("in the net", "NET"),
    ("can i have it in net", "NET"),
    ("can i have that in net", "NET"),
    ("show me net", "NET"),
    ("new english translation", "NET"),
    ("in new english", "NET"),
    // CEV (Contemporary English Version)
    ("give me cev", "CEV"),
    ("read in cev", "CEV"),
    ("switch to cev", "CEV"),
    ("in the cev", "CEV"),
    ("can i have it in cev", "CEV"),
    ("can i have that in cev", "CEV"),
    ("show me cev", "CEV"),
    ("contemporary english", "CEV"),
    ("contemporary english version", "CEV"),
    ("in contemporary english", "CEV"),
    // GNT/GNB (Good News Translation / Good News Bible)
    ("give me gnt", "GNT"),
    ("give me gnb", "GNT"),
    ("read in gnt", "GNT"),
    ("read in gnb", "GNT"),
    ("switch to gnt", "GNT"),
    ("switch to gnb", "GNT"),
    ("in the gnt", "GNT"),
    ("in the gnb", "GNT"),
    ("can i have it in gnt", "GNT"),
    ("can i have that in gnt", "GNT"),
    ("show me gnt", "GNT"),
    ("show me gnb", "GNT"),
    ("good news", "GNT"),
    ("good news translation", "GNT"),
    ("good news bible", "GNT"),
    ("in good news", "GNT"),
];

/// Chapter count per book, indexed by `book_number` 1 to 66. Rejects
/// impossible references like "Mark 30:1", since Mark has 16 chapters.
const MAX_CHAPTERS: [i32; 67] = [
    0,  // index 0 unused
    50, // 1  Genesis
    40, // 2  Exodus
    27, // 3  Leviticus
    36, // 4  Numbers
    34, // 5  Deuteronomy
    24, // 6  Joshua
    21, // 7  Judges
    4,  // 8  Ruth
    31, // 9  1 Samuel
    24, // 10 2 Samuel
    22, // 11 1 Kings
    25, // 12 2 Kings
    29, // 13 1 Chronicles
    36, // 14 2 Chronicles
    10, // 15 Ezra
    13, // 16 Nehemiah
    10, // 17 Esther
    42, // 18 Job
    150,// 19 Psalms
    31, // 20 Proverbs
    12, // 21 Ecclesiastes
    8,  // 22 Song of Solomon
    66, // 23 Isaiah
    52, // 24 Jeremiah
    5,  // 25 Lamentations
    48, // 26 Ezekiel
    12, // 27 Daniel
    14, // 28 Hosea
    3,  // 29 Joel
    9,  // 30 Amos
    1,  // 31 Obadiah
    4,  // 32 Jonah
    7,  // 33 Micah
    3,  // 34 Nahum
    3,  // 35 Habakkuk
    3,  // 36 Zephaniah
    2,  // 37 Haggai
    14, // 38 Zechariah
    4,  // 39 Malachi
    28, // 40 Matthew
    16, // 41 Mark
    24, // 42 Luke
    21, // 43 John
    28, // 44 Acts
    16, // 45 Romans
    16, // 46 1 Corinthians
    13, // 47 2 Corinthians
    6,  // 48 Galatians
    6,  // 49 Ephesians
    4,  // 50 Philippians
    4,  // 51 Colossians
    5,  // 52 1 Thessalonians
    3,  // 53 2 Thessalonians
    6,  // 54 1 Timothy
    4,  // 55 2 Timothy
    3,  // 56 Titus
    1,  // 57 Philemon
    13, // 58 Hebrews
    5,  // 59 James
    5,  // 60 1 Peter
    3,  // 61 2 Peter
    5,  // 62 1 John
    1,  // 63 2 John
    1,  // 64 3 John
    1,  // 65 Jude
    22, // 66 Revelation
];

fn is_valid_reference(book_number: i32, chapter: i32) -> bool {
    if !(1..=66).contains(&book_number) {
        return false;
    }
    #[expect(clippy::cast_sign_loss, reason = "book_number validated to be 1..=66")]
    let max_ch = MAX_CHAPTERS[book_number as usize];
    chapter >= 1 && chapter <= max_ch
}

/// Upper bound on any verse number. Psalm 119 is the longest chapter at 176
/// verses. This is a coarse filter. Verse counts per chapter aren't checked.
const MAX_VERSE: i32 = 176;

/// Returns false if the verse number is impossible and the reference should
/// be dropped. A bad range end is cleared instead.
fn sanitize_verse_range(verse_ref: &mut VerseRef) -> bool {
    if verse_ref.verse_start > MAX_VERSE {
        return false;
    }
    if let Some(end) = verse_ref.verse_end {
        if end < verse_ref.verse_start || end > MAX_VERSE {
            verse_ref.verse_end = None;
        }
    }
    true
}

/// Scripture intro phrases strong enough to license an ambiguous book name
/// right after them, as in "turn to Acts" or "the book of Numbers". They are
/// stripped before parsing, and the text after each one is recorded.
const STRONG_CUE_PHRASES: &[&str] = &[
    "please open your bibles to",
    "let us turn to",
    "let's turn to",
    "turn to",
    "turn with me to",
    "go to the book of",
    "the book of",
    "book of",
    "if you turn to",
    "if you'll turn to",
    "we will be reading from",
    "the bible says in",
    "turn in your bibles to",
    "turn in your bible to",
];

/// Filler phrases stripped before parsing. They are too generic to license an
/// ambiguous book, since "reading from John" may mean a person.
const WEAK_FILLER_PHRASES: &[&str] = &[
    "we read in",
    "let's read",
    "reading from",
    "it says in",
    "as we see in",
    "as written in",
    "let's go to",
];

/// Find the ASCII `needle` in `haystack` at a word boundary, ignoring ASCII
/// case. A boundary is the start or end of the string or a non-alphanumeric
/// byte. This keeps "turn to" from matching inside "return to".
///
/// Returns the byte offset of the first match. The needle is ASCII, so the
/// offset and offset + `needle.len()` are always char boundaries and safe to
/// slice with. Offsets from a `to_lowercase()` copy are not, because some
/// chars change byte length when lowercased, like 'ẞ' to 'ß'.
///
/// The songs module uses this too, to find hymn words and singing cues.
pub(crate) fn find_ascii_ci_word(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return None;
    }
    let mut from = 0;
    while let Some(rel) = h[from..]
        .windows(n.len())
        .position(|w| w.eq_ignore_ascii_case(n))
    {
        let pos = from + rel;
        let end = pos + n.len();
        let pre_ok = pos == 0 || !h[pos - 1].is_ascii_alphanumeric();
        let post_ok = end >= h.len() || !h[end].is_ascii_alphanumeric();
        if pre_ok && post_ok {
            return Some(pos);
        }
        from = pos + 1;
    }
    None
}

/// Output of [`clean_transcript`]. Holds the stripped text and, for each strong
/// cue phrase, the up to three words that came right after it. A cue only
/// licenses a book name found there.
struct CleanedTranscript {
    text: String,
    /// Verbatim text after each strong cue. The caller compares it
    /// case-insensitively.
    cue_targets: Vec<String>,
}

/// Strip sermon intro phrases so they don't confuse the book matcher or the
/// parser.
///
/// Removes each phrase in [`STRONG_CUE_PHRASES`] and [`WEAK_FILLER_PHRASES`]
/// at word boundaries, ignoring case. "look at" is also removed when the next
/// word starts with an uppercase letter. Only strong phrases record a
/// `cue_target`, the three or so words after the phrase. Later, a book name
/// that is also a common English word may prime only if it starts one of
/// these snippets.
fn clean_transcript(text: &str) -> CleanedTranscript {
    let mut result = text.to_string();
    let mut cue_targets: Vec<String> = Vec::new();

    // Search `result` in place so offsets always refer to it. After each
    // removal, record the snippet that now starts at `pos`.
    for phrase in STRONG_CUE_PHRASES {
        while let Some(pos) = find_ascii_ci_word(&result, phrase) {
            result.replace_range(pos..pos + phrase.len(), "");
            // `pos` is still a char boundary because the removed range was
            // ASCII and the text after it is unchanged.
            let snippet: String = result[pos..]
                .split_whitespace()
                .take(3)
                .collect::<Vec<_>>()
                .join(" ");
            if !snippet.is_empty() {
                cue_targets.push(snippet);
            }
        }
    }

    // Weak fillers are removed but never license a book, so nothing is recorded.
    for phrase in WEAK_FILLER_PHRASES {
        while let Some(pos) = find_ascii_ci_word(&result, phrase) {
            result.replace_range(pos..pos + phrase.len(), "");
        }
    }

    // Strip "look at" only when the next word is capitalized and so might be a
    // book. It's a weak filler, because "look at John" may mean a person.
    let mut search_from = 0;
    while let Some(rel) = find_ascii_ci_word(&result[search_from..], "look at") {
        let pos = search_from + rel;
        let after_pos = pos + "look at".len();
        let trimmed = result[after_pos..].trim_start();
        if trimmed.chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
            result.replace_range(pos..after_pos, "");
            search_from = pos;
        } else {
            search_from = after_pos;
        }
    }

    // Collapse runs of spaces left by the removals.
    let mut prev_space = false;
    let collapsed: String = result
        .chars()
        .filter(|&c| {
            if c == ' ' {
                if prev_space {
                    return false;
                }
                prev_space = true;
            } else {
                prev_space = false;
            }
            true
        })
        .collect();

    CleanedTranscript {
        text: collapsed.trim().to_string(),
        cue_targets,
    }
}

/// How long an incomplete reference waits for its verse. Preachers often
/// pause between the book name and the chapter or verse.
const INCOMPLETE_REF_TIMEOUT_MS: u128 = 15_000;

/// How long a trailing spoken ordinal stays usable for a family name.
const PENDING_ORDINAL_TIMEOUT_MS: u128 = 10_000;

/// An incomplete reference waiting for verse completion.
#[derive(Debug, Clone)]
struct IncompleteRef {
    verse_ref: VerseRef,
    timestamp: Instant,
    /// True when the chapter is the default 1 rather than spoken. A bare
    /// number is then read as the chapter, not the verse.
    chapter_is_default: bool,
    /// Edit distance of the originating book match (0 = exact).
    fuzzy_distance: usize,
}

/// Phrases asking to go back to the previous verse.
const PREVIOUS_VERSE_PHRASES: &[&str] = &[
    "previous verse",
    "last verse",
    "that verse again",
    "go back to that verse",
    "back to that verse",
    "the same verse",
    "repeat that verse",
];

/// Finds spoken Bible references like "John 3:16" or "Psalm thirty two verse
/// one".
///
/// Book names come from an Aho-Corasick automaton with a fuzzy fallback. The
/// parser then reads the chapter and verse, and recent context fills in
/// partial references. A chapter-only reference such as "Genesis 3" isn't
/// emitted. It waits up to `INCOMPLETE_REF_TIMEOUT_MS` for a later fragment
/// like "verse 16" and is dropped if none comes.
pub struct DirectDetector {
    matcher: BookMatcher,
    context: ReferenceContext,
    /// A chapter-only reference waiting for its verse.
    incomplete: Option<IncompleteRef>,
    /// Recent verses for "previous verse" commands, newest first.
    recent_detections: VecDeque<VerseRef>,
    /// A spoken ordinal that ended the last fragment, as in "turn with me to
    /// second". A family name like "Corinthians" in the next fragment uses it.
    pending_ordinal: Option<(i32, Instant)>,
}

impl DirectDetector {
    pub fn new() -> Self {
        DirectDetector {
            matcher: BookMatcher::new(),
            context: ReferenceContext::new(),
            incomplete: None,
            recent_detections: VecDeque::with_capacity(5),
            pending_ordinal: None,
        }
    }

    /// Recent verses, newest first.
    pub fn recent_detections(&self) -> &VecDeque<VerseRef> {
        &self.recent_detections
    }

    /// Return the translation abbreviation, such as "NIV", if the transcript
    /// asks to switch translation.
    ///
    /// Matches full phrases like "new international version" and bare
    /// abbreviations like "NIV" as standalone words.
    pub fn detect_translation_command(&self, text: &str) -> Option<String> {
        let lower = text.to_lowercase();

        // Full phrases first, since they're more reliable.
        for (pattern, abbrev) in TRANSLATION_COMMANDS {
            if lower.contains(pattern) {
                log::info!("[DET-DIRECT] Translation command detected: {abbrev}");
                return Some(abbrev.to_string());
            }
        }

        let words: Vec<&str> = lower.split_whitespace()
            .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()))
            .collect();

        for word in &words {
            let matched = match *word {
                "niv" => Some("NIV"),
                "esv" => Some("ESV"),
                "nasb" => Some("NASB"),
                "nkjv" => Some("NKJV"),
                "nlt" => Some("NLT"),
                "kjv" => Some("KJV"),
                "amp" | "amplified" => Some("AMP"),
                "sparv" | "spanish" => Some("SpaRV"),
                "frejnd" | "french" => Some("FreJND"),
                "porblivre" | "portuguese" => Some("PorBLivre"),
                "msg" | "message" => Some("MSG"),
                "csb" => Some("CSB"),
                "hcsb" => Some("HCSB"),
                "rsv" => Some("RSV"),
                "nrsv" => Some("NRSV"),
                "net" => Some("NET"),
                "cev" => Some("CEV"),
                "gnt" | "gnb" => Some("GNT"),
                _ => None,
            };
            if let Some(abbrev) = matched {
                log::info!("[DET-DIRECT] Translation abbreviation detected: {abbrev}");
                return Some(abbrev.to_string());
            }
        }

        None
    }

    /// Detect Bible references in a transcript fragment.
    pub fn detect(&mut self, text: &str) -> Vec<Detection> {
        let cleaned = clean_transcript(text);
        let cue_targets = &cleaned.cue_targets;
        let text = &cleaned.text;

        let mut detections = Vec::new();

        if let Some(prev_detection) = self.check_previous_verse_command(text) {
            detections.push(prev_detection);
            return detections;
        }

        // Try to complete a pending incomplete reference, or expire it.
        if let Some(ref incomplete) = self.incomplete.clone() {
            let elapsed = incomplete.timestamp.elapsed().as_millis();
            if elapsed > INCOMPLETE_REF_TIMEOUT_MS {
                self.incomplete = None;
            } else if let Some(cont) =
                parser::try_extract_continuation(text, incomplete.chapter_is_default)
            {
                match cont {
                    parser::Continuation::ChapterAndVerse(ch, v) => {
                        let mut completed = incomplete.verse_ref.clone();
                        completed.chapter = ch;
                        completed.verse_start = v;
                        if is_valid_reference(completed.book_number, completed.chapter)
                            && sanitize_verse_range(&mut completed)
                        {
                            detections.push(self.make_direct_detection(
                                &completed,
                                compute_confidence(&completed, incomplete.fuzzy_distance),
                                text,
                                0,
                                text.len(),
                            ));
                            self.push_recent(&completed);
                            self.context.update(&completed);
                        }
                        self.incomplete = None;
                        // The pending ordinal belonged to this reference, not
                        // to a later family name.
                        self.pending_ordinal = None;
                        return detections;
                    }
                    parser::Continuation::VerseOnly(v) => {
                        let mut completed = incomplete.verse_ref.clone();
                        completed.verse_start = v;
                        if is_valid_reference(completed.book_number, completed.chapter)
                            && sanitize_verse_range(&mut completed)
                        {
                            detections.push(self.make_direct_detection(
                                &completed,
                                compute_confidence(&completed, incomplete.fuzzy_distance),
                                text,
                                0,
                                text.len(),
                            ));
                            self.push_recent(&completed);
                            self.context.update(&completed);
                        }
                        self.incomplete = None;
                        // The pending ordinal belonged to this reference, not
                        // to a later family name.
                        self.pending_ordinal = None;
                        return detections;
                    }
                    parser::Continuation::ChapterOnly(ch) => {
                        // Take the chapter, restart the timer, keep waiting.
                        let mut updated = incomplete.verse_ref.clone();
                        updated.chapter = ch;
                        self.incomplete = Some(IncompleteRef {
                            verse_ref: updated.clone(),
                            timestamp: Instant::now(),
                            chapter_is_default: false,
                            fuzzy_distance: incomplete.fuzzy_distance,
                        });
                        self.context.update(&updated);
                        // Fall through, since the text may also name a new book.
                    }
                }
            }
        }

        let book_matches = self.matcher.find_books(text);

        // Fall back to fuzzy matching when the automaton finds nothing.
        let fuzzy_matches: Vec<BookMatch>;
        let effective_matches: &[BookMatch] = if book_matches.is_empty() {
            fuzzy_matches = fuzzy::fuzzy_find_books(text, self.context.recent_book())
                .into_iter()
                .map(|fm| BookMatch {
                    book_number: fm.book_number,
                    book_name: fm.book_name,
                    start: fm.start,
                    end: fm.end,
                    distance: fm.distance,
                })
                .collect();
            &fuzzy_matches
        } else {
            &book_matches
        };

        // A bare family name like "Corinthians 5 17" resolves through a
        // pending ordinal or recent context. Otherwise it's dropped, because
        // guessing between numbered books is worse than showing nothing.
        let family_match: Vec<BookMatch>;
        let effective_matches: &[BookMatch] = if effective_matches.is_empty() {
            family_match = self.resolve_family_mention(text);
            &family_match
        } else {
            effective_matches
        };

        for book_match in effective_matches {
            if let Some(verse_ref) = parser::parse_reference(text, book_match) {
                let resolved = self.context.resolve(&verse_ref);

                if resolved.book_number == 0 || resolved.chapter == 0 {
                    self.context.update(&verse_ref);
                    continue;
                }

                if resolved.chapter > 0 && !is_valid_reference(resolved.book_number, resolved.chapter) {
                    continue;
                }

                let mut resolved = resolved;
                if !sanitize_verse_range(&mut resolved) {
                    continue;
                }

                // A strong cue licenses only the book right after it. Both
                // gates below use this.
                let matched_text = &text[book_match.start..book_match.end];
                let cue_licensed = cue_targets
                    .iter()
                    .any(|target| find_ascii_ci_word(target, matched_text) == Some(0));

                // Hold a chapter-only reference until the verse arrives.
                if resolved.verse_start == 0 {
                    let after_book = text[book_match.end..].trim();
                    // Lowercased and stripped of punctuation, so "Six," is "six".
                    let first_word_after = after_book
                        .split_whitespace()
                        .next()
                        .map(|w| {
                            w.trim_matches(|c: char| !c.is_ascii_alphanumeric())
                                .to_ascii_lowercase()
                        })
                        .unwrap_or_default();
                    let has_explicit_chapter =
                        after_book.starts_with(|c: char| c.is_ascii_digit())
                            || first_word_after == "chapter"
                            || parser::parse_spoken_number(&first_word_after).is_some();

                    // Book names that are common words, as in "random acts" or
                    // "the numbers", need an adjacent strong cue or a spoken
                    // chapter before they prime.
                    if !cue_licensed
                        && !has_explicit_chapter
                        && super::books::is_ambiguous_book(resolved.book_number)
                    {
                        continue;
                    }

                    self.incomplete = Some(IncompleteRef {
                        verse_ref: resolved.clone(),
                        timestamp: Instant::now(),
                        chapter_is_default: !has_explicit_chapter,
                        fuzzy_distance: book_match.distance,
                    });
                    self.context.update(&resolved);
                    continue;
                }

                // A fuzzy match to an ambiguous book with no cue is
                // conversation, even when numbers follow. "number one, two"
                // must not become Numbers 1:2.
                if book_match.distance > 0
                    && super::books::is_ambiguous_book(resolved.book_number)
                    && !cue_licensed
                {
                    continue;
                }

                self.incomplete = None;

                let confidence = compute_confidence(&resolved, book_match.distance);
                let snippet = extract_snippet(text, book_match.start, book_match.end);

                #[expect(clippy::cast_possible_truncation, reason = "timestamp millis won't exceed u64 for centuries")]
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;

                let detection = Detection {
                    verse_ref: resolved.clone(),
                    verse_id: None,
                    confidence,
                    source: DetectionSource::DirectReference,
                    transcript_snippet: snippet,
                    detected_at: now,
                    is_chapter_only: false,
                };

                self.push_recent(&resolved);

                detections.push(detection);
                self.context.update(&resolved);
                // The pending ordinal belonged to this reference.
                self.pending_ordinal = None;
            }
        }

        self.remember_trailing_ordinal(text);

        detections
    }

    /// If the cleaned text ends in "first", "second" or "third", remember it
    /// for a short time. A bare family name in the next fragment then resolves
    /// to the right book, as in "turn with me to second" then "Corinthians 5 17".
    ///
    /// Digits, "1st", and count words like "two" don't count. They show up in
    /// clock times ("at 2"), chapters ("Genesis 2") and lists ("point number
    /// two") far more often than as book ordinals.
    fn remember_trailing_ordinal(&mut self, text: &str) {
        let Some(last_word) = text.split_whitespace().last() else {
            return;
        };
        let ordinal = match last_word
            .trim_matches(|c: char| !c.is_ascii_alphanumeric())
            .to_ascii_lowercase()
            .as_str()
        {
            "first" => Some(1),
            "second" => Some(2),
            "third" => Some(3),
            _ => None,
        };
        if let Some(n) = ordinal {
            self.pending_ordinal = Some((n, Instant::now()));
        }
    }

    /// Find a bare family name and resolve it to one numbered book using a
    /// pending ordinal or recent context. Returns at most one match.
    fn resolve_family_mention(&mut self, text: &str) -> Vec<BookMatch> {
        for (family, members) in super::books::FAMILY_NAMES {
            let Some(pos) = find_ascii_ci_word(text, family) else {
                continue;
            };
            // "Peter denied him" is about a person. Require a digit, the word
            // "chapter", or a spoken number right after the family name.
            let after = text[pos + family.len()..].trim_start();
            let first_word_after = after
                .split_whitespace()
                .next()
                .map(|w| {
                    w.trim_matches(|c: char| !c.is_ascii_alphanumeric())
                        .to_ascii_lowercase()
                })
                .unwrap_or_default();
            let has_evidence = after.starts_with(|c: char| c.is_ascii_digit())
                || first_word_after == "chapter"
                || parser::parse_spoken_number(&first_word_after).is_some();
            if !has_evidence {
                continue; // keep pending_ordinal for a later fragment
            }
            let from_ordinal = self.pending_ordinal.and_then(|(n, at)| {
                if at.elapsed().as_millis() <= PENDING_ORDINAL_TIMEOUT_MS {
                    usize::try_from(n - 1).ok().and_then(|idx| members.get(idx).copied())
                } else {
                    None
                }
            });
            // Otherwise use a recent book from the same family.
            let book_number = from_ordinal.or_else(|| {
                self.context
                    .recent_book()
                    .filter(|recent| members.contains(recent))
            });
            let Some(book_number) = book_number else {
                continue;
            };
            self.pending_ordinal = None;
            let book_name = super::books::BOOKS
                .iter()
                .find(|b| b.number == book_number)
                .map(|b| b.name.to_string())
                .unwrap_or_default();
            return vec![BookMatch {
                book_number,
                book_name,
                start: pos,
                end: pos + family.len(),
                distance: 0,
            }];
        }
        Vec::new()
    }

    /// Re-emit the latest verse if the text asks for the previous one.
    fn check_previous_verse_command(&self, text: &str) -> Option<Detection> {
        let lower = text.to_lowercase();
        for phrase in PREVIOUS_VERSE_PHRASES {
            if lower.contains(phrase) {
                if let Some(prev_ref) = self.recent_detections.front() {
                    #[expect(clippy::cast_possible_truncation, reason = "timestamp millis won't exceed u64 for centuries")]
                    let now = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64;
                    return Some(Detection {
                        verse_ref: prev_ref.clone(),
                        verse_id: None,
                        confidence: 0.92,
                        source: DetectionSource::DirectReference,
                        transcript_snippet: text.to_string(),
                        detected_at: now,
                        is_chapter_only: false,
                    });
                }
            }
        }
        None
    }

    /// Keeps the 5 most recent verses.
    fn push_recent(&mut self, verse_ref: &VerseRef) {
        if let Some(front) = self.recent_detections.front() {
            if front.book_number == verse_ref.book_number
                && front.chapter == verse_ref.chapter
                && front.verse_start == verse_ref.verse_start
            {
                return;
            }
        }
        self.recent_detections.push_front(verse_ref.clone());
        if self.recent_detections.len() > 5 {
            self.recent_detections.pop_back();
        }
    }

    #[expect(clippy::unused_self, reason = "method kept on self for future extensibility")]
    fn make_direct_detection(
        &self,
        verse_ref: &VerseRef,
        confidence: f64,
        text: &str,
        start: usize,
        end: usize,
    ) -> Detection {
        let snippet = extract_snippet(text, start, end.min(text.len()));
        #[expect(clippy::cast_possible_truncation, reason = "timestamp millis won't exceed u64 for centuries")]
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        Detection {
            verse_ref: verse_ref.clone(),
            verse_id: None,
            confidence,
            source: DetectionSource::DirectReference,
            transcript_snippet: snippet,
            detected_at: now,
            is_chapter_only: false,
        }
    }
}

impl Default for DirectDetector {
    fn default() -> Self {
        Self::new()
    }
}


/// Confidence for a one-edit fuzzy book match like "Revelations". It is above
/// the 0.80 auto-queue threshold because one edit is nearly always a spoken
/// variant, and operators expect it to display on its own.
const CONFIDENCE_FUZZY_D1: f64 = 0.92;
/// Confidence for a two-edit fuzzy match. It can suggest but never auto-queues.
const CONFIDENCE_FUZZY_D2: f64 = 0.78;
/// Confidence for fuzzy matches of three or more edits.
const CONFIDENCE_FUZZY_D3_PLUS: f64 = 0.70;

/// Exact matches score 0.90 or more. Fuzzy matches score by edit distance, so
/// past one edit a guessed book can suggest but never auto-queue at 0.80.
///
/// A one-edit match at 0.92 ties a bare exact book name at 0.90 + 0.02. That
/// case is held as incomplete and never reaches the merger, so no emitted
/// exact match scores below a one-edit fuzzy match.
fn compute_confidence(original: &VerseRef, fuzzy_distance: usize) -> f64 {
    match fuzzy_distance {
        0 => {
            let mut confidence: f64 = 0.90;
            if original.chapter > 0 {
                confidence += 0.04;
            }
            if original.verse_start > 0 {
                confidence += 0.04;
            }
            if original.book_number > 0 {
                confidence += 0.02;
            }
            confidence.min(1.0_f64)
        }
        1 => CONFIDENCE_FUZZY_D1,
        2 => CONFIDENCE_FUZZY_D2,
        _ => CONFIDENCE_FUZZY_D3_PLUS,
    }
}

/// Snap a byte index down to the nearest UTF-8 char boundary at or below it.
fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    if index >= text.len() {
        return text.len();
    }
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// The text around a reference, widened to whole words.
fn extract_snippet(text: &str, start: usize, end: usize) -> String {
    // `start` and `end` are char boundaries, but 30 bytes either side may not
    // be. Snap the window so multibyte text can't panic.
    let snippet_start = floor_char_boundary(text, start.saturating_sub(30));
    let snippet_end = floor_char_boundary(text, end.saturating_add(30));

    let snippet_start = text[snippet_start..start]
        .rfind(' ')
        .map_or(snippet_start, |p| snippet_start + p + 1);

    let snippet_end = text[end..snippet_end]
        .find(' ')
        .map_or(snippet_end, |p| {
            // Stop one word past the reference.
            let after_space = end + p + 1;
            text[after_space..snippet_end]
                .find(' ')
                .map_or(snippet_end, |p2| after_space + p2)
        });

    text[snippet_start..snippet_end].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_basic_reference() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Jesus said in John 3:16 that God loved the world");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 16);
    }

    #[test]
    fn test_spoken_reference() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("David in Psalm thirty two verse one now says");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Psalms");
        assert_eq!(results[0].verse_ref.chapter, 32);
        assert_eq!(results[0].verse_ref.verse_start, 1);
    }

    #[test]
    fn test_verse_range() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Let's read Romans 8:28-30 together");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Romans");
        assert_eq!(results[0].verse_ref.chapter, 8);
        assert_eq!(results[0].verse_ref.verse_start, 28);
        assert_eq!(results[0].verse_ref.verse_end, Some(30));
    }

    #[test]
    fn test_numbered_book() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Paul wrote in 1 Corinthians 13:4 about love");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "1 Corinthians");
        assert_eq!(results[0].verse_ref.chapter, 13);
        assert_eq!(results[0].verse_ref.verse_start, 4);
    }

    #[test]
    fn test_chapter_only_held_as_incomplete() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3 is about the fall of man");
        assert!(results.is_empty()); // No emission
        assert!(detector.incomplete.is_some()); // Held for refinement
        let inc = detector.incomplete.as_ref().unwrap();
        assert_eq!(inc.verse_ref.book_name, "Genesis");
        assert_eq!(inc.verse_ref.chapter, 3);
    }

    #[test]
    fn test_chapter_only_no_duplicate_on_repeat() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_some());

        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_some());
    }

    #[test]
    fn test_incomplete_ref_completed_by_verse() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_some());

        let results = detector.detect("verse 15");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].verse_ref.book_name, "Genesis");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 15);
        assert!(!results[0].is_chapter_only);
        assert!(detector.incomplete.is_none());
    }

    #[test]
    fn test_new_book_supersedes_incomplete() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty()); // chapter-only, not emitted
        assert!(detector.incomplete.is_some());

        let results = detector.detect("let's look at John 1");
        assert!(results.is_empty()); // also chapter-only, not emitted
        let inc = detector.incomplete.as_ref().unwrap();
        assert_eq!(inc.verse_ref.book_name, "John");
    }

    #[test]
    fn test_abandoned_partial_no_stale_state() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty()); // chapter-only, not emitted
        assert!(detector.incomplete.is_some());

        // Backdate the pending reference past the timeout.
        detector.incomplete = Some(IncompleteRef {
            verse_ref: detector.incomplete.as_ref().unwrap().verse_ref.clone(),
            timestamp: Instant::now().checked_sub(std::time::Duration::from_secs(20)).unwrap(),
            chapter_is_default: detector.incomplete.as_ref().unwrap().chapter_is_default,
            fuzzy_distance: detector.incomplete.as_ref().unwrap().fuzzy_distance,
        });

        let results = detector.detect("something unrelated");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_none());
    }

    #[test]
    fn test_previous_verse_command() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("John 3:16");
        assert!(!results.is_empty());

        let results = detector.detect("can you show me the last verse");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 16);
    }

    #[test]
    fn test_previous_verse_no_history() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("go back to that verse");
        assert!(results.is_empty());
    }

    #[test]
    fn test_no_reference() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("The weather is nice today");
        assert!(results.is_empty());
    }

    #[test]
    fn test_spoken_chapter_verse_keywords() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Isaiah chapter fifty three verse five");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Isaiah");
        assert_eq!(results[0].verse_ref.chapter, 53);
        assert_eq!(results[0].verse_ref.verse_start, 5);
    }

    #[test]
    fn test_multiple_references() {
        let mut detector = DirectDetector::new();
        let results =
            detector.detect("Compare John 3:16 with Romans 5:8 for understanding God's love");
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[1].verse_ref.book_name, "Romans");
    }

    #[test]
    fn test_confidence_range() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("John 3:16");
        assert!(!results.is_empty());
        assert!(results[0].confidence >= 0.90);
        assert!(results[0].confidence <= 1.0);
    }

    #[test]
    fn test_detection_source() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("John 3:16");
        assert!(!results.is_empty());
        assert!(matches!(
            results[0].source,
            DetectionSource::DirectReference
        ));
    }

    #[test]
    fn test_clean_transcript() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Please open your bibles to Ephesians chapter 6 verse 10");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Ephesians");
    }

    #[test]
    fn test_clean_transcript_lets_turn_to() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Let's turn to Romans 8:28 and read together");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Romans");
        assert_eq!(results[0].verse_ref.chapter, 8);
        assert_eq!(results[0].verse_ref.verse_start, 28);
    }

    #[test]
    fn test_clean_transcript_the_bible_says_in() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("The bible says in John 3:16 that God loved the world");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
    }

    #[test]
    fn test_clean_transcript_look_at() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Now look at Genesis 1:1 for the beginning");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Genesis");
    }

    #[test]
    fn test_fuzzy_fallback_filipians() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Filipians chapter 4 verse 13");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Philippians");
        assert_eq!(results[0].verse_ref.chapter, 4);
        assert_eq!(results[0].verse_ref.verse_start, 13);
    }

    #[test]
    fn test_fuzzy_match_confidence_is_discounted() {
        let mut detector = DirectDetector::new();
        // "Filipians" is more than one edit away, so it stays below 0.80.
        let results = detector.detect("Filipians chapter 4 verse 13");
        assert!(!results.is_empty());
        assert!(
            results[0].confidence < 0.80,
            "fuzzy d>=2 must not reach auto-queue, got {}",
            results[0].confidence
        );
    }

    #[test]
    fn test_exact_match_confidence_unchanged() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("John 3:16");
        assert!(results[0].confidence >= 0.90);
    }

    // Translation commands

    #[test]
    fn test_translation_command_basic_niv() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("give me niv"), Some("NIV".to_string()));
        assert_eq!(detector.detect_translation_command("read in niv"), Some("NIV".to_string()));
        assert_eq!(detector.detect_translation_command("switch to niv"), Some("NIV".to_string()));
    }

    #[test]
    fn test_translation_command_natural_language() {
        let detector = DirectDetector::new();
        assert_eq!(
            detector.detect_translation_command("can i have it in amplified"),
            Some("AMP".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("can i have that in amplified version"),
            Some("AMP".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("can i have it in esv"),
            Some("ESV".to_string())
        );
    }

    #[test]
    fn test_translation_command_full_names() {
        let detector = DirectDetector::new();
        assert_eq!(
            detector.detect_translation_command("new international version"),
            Some("NIV".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("king james version"),
            Some("KJV".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("english standard version"),
            Some("ESV".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("amplified bible"),
            Some("AMP".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("new living translation"),
            Some("NLT".to_string())
        );
    }

    #[test]
    fn test_translation_command_bare_abbreviations() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("niv"), Some("NIV".to_string()));
        assert_eq!(detector.detect_translation_command("esv"), Some("ESV".to_string()));
        assert_eq!(detector.detect_translation_command("kjv"), Some("KJV".to_string()));
        assert_eq!(detector.detect_translation_command("amp"), Some("AMP".to_string()));
        assert_eq!(detector.detect_translation_command("nasb"), Some("NASB".to_string()));
        assert_eq!(detector.detect_translation_command("nkjv"), Some("NKJV".to_string()));
        assert_eq!(detector.detect_translation_command("nlt"), Some("NLT".to_string()));
    }

    #[test]
    fn test_translation_command_in_sentence() {
        let detector = DirectDetector::new();
        assert_eq!(
            detector.detect_translation_command("show me genesis 3:16 in the amplified"),
            Some("AMP".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("read john 3:16 in niv"),
            Some("NIV".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("i want to read that in the message"),
            Some("MSG".to_string())
        );
    }

    #[test]
    fn test_translation_command_message_bible() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("give me the message"), Some("MSG".to_string()));
        assert_eq!(detector.detect_translation_command("read in the message"), Some("MSG".to_string()));
        assert_eq!(detector.detect_translation_command("switch to message"), Some("MSG".to_string()));
        assert_eq!(detector.detect_translation_command("message version"), Some("MSG".to_string()));
        assert_eq!(detector.detect_translation_command("message bible"), Some("MSG".to_string()));
    }

    #[test]
    fn test_translation_command_csb_hcsb() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("give me csb"), Some("CSB".to_string()));
        assert_eq!(detector.detect_translation_command("christian standard bible"), Some("CSB".to_string()));
        assert_eq!(detector.detect_translation_command("give me hcsb"), Some("HCSB".to_string()));
        assert_eq!(detector.detect_translation_command("holman christian standard"), Some("HCSB".to_string()));
    }

    #[test]
    fn test_translation_command_revised_standard() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("give me rsv"), Some("RSV".to_string()));
        assert_eq!(detector.detect_translation_command("revised standard version"), Some("RSV".to_string()));
        assert_eq!(detector.detect_translation_command("give me nrsv"), Some("NRSV".to_string()));
        assert_eq!(detector.detect_translation_command("new revised standard"), Some("NRSV".to_string()));
    }

    #[test]
    fn test_translation_command_good_news() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("give me gnt"), Some("GNT".to_string()));
        assert_eq!(detector.detect_translation_command("give me gnb"), Some("GNT".to_string()));
        assert_eq!(detector.detect_translation_command("good news translation"), Some("GNT".to_string()));
        assert_eq!(detector.detect_translation_command("good news bible"), Some("GNT".to_string()));
    }

    #[test]
    fn test_translation_command_net_cev() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("give me net"), Some("NET".to_string()));
        assert_eq!(detector.detect_translation_command("new english translation"), Some("NET".to_string()));
        assert_eq!(detector.detect_translation_command("give me cev"), Some("CEV".to_string()));
        assert_eq!(detector.detect_translation_command("contemporary english version"), Some("CEV".to_string()));
    }

    #[test]
    fn test_translation_command_non_english() {
        let detector = DirectDetector::new();
        // Spanish
        assert_eq!(detector.detect_translation_command("give me spanish"), Some("SpaRV".to_string()));
        assert_eq!(detector.detect_translation_command("read in reina valera"), Some("SpaRV".to_string()));
        assert_eq!(detector.detect_translation_command("in spanish"), Some("SpaRV".to_string()));

        // French
        assert_eq!(detector.detect_translation_command("give me french"), Some("FreJND".to_string()));
        assert_eq!(detector.detect_translation_command("read in french"), Some("FreJND".to_string()));
        assert_eq!(detector.detect_translation_command("darby french"), Some("FreJND".to_string()));

        // Portuguese
        assert_eq!(detector.detect_translation_command("give me portuguese"), Some("PorBLivre".to_string()));
        assert_eq!(detector.detect_translation_command("biblia livre"), Some("PorBLivre".to_string()));
        assert_eq!(detector.detect_translation_command("in portuguese"), Some("PorBLivre".to_string()));
    }

    #[test]
    fn test_translation_command_case_insensitive() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("GIVE ME NIV"), Some("NIV".to_string()));
        assert_eq!(detector.detect_translation_command("Give Me Amplified"), Some("AMP".to_string()));
        assert_eq!(detector.detect_translation_command("CAN I HAVE IT IN ESV"), Some("ESV".to_string()));
    }

    #[test]
    fn test_translation_command_show_me_variations() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("show me niv"), Some("NIV".to_string()));
        assert_eq!(detector.detect_translation_command("show me amplified"), Some("AMP".to_string()));
        assert_eq!(detector.detect_translation_command("show me the message"), Some("MSG".to_string()));
    }

    #[test]
    fn test_translation_command_no_match() {
        let detector = DirectDetector::new();
        assert_eq!(detector.detect_translation_command("genesis 3 verse 16"), None);
        assert_eq!(detector.detect_translation_command("the weather is nice"), None);
        assert_eq!(detector.detect_translation_command("tell me about the bible"), None);
    }

    #[test]
    fn test_translation_command_partial_match() {
        let detector = DirectDetector::new();
        assert_eq!(
            detector.detect_translation_command("i would like to read that in amplified version please"),
            Some("AMP".to_string())
        );
        assert_eq!(
            detector.detect_translation_command("could you show me that verse in the niv translation"),
            Some("NIV".to_string())
        );
    }

    // References split across fragments

    #[test]
    fn test_cross_segment_acts_3_22() {
        // Taken from a real transcript.
        let mut detector = DirectDetector::new();

        // "Turn to" licenses the ambiguous "Acts".
        let results = detector.detect("God had put in his mouth. Turn to Acts");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_some());
        let inc = detector.incomplete.as_ref().unwrap();
        assert_eq!(inc.verse_ref.book_name, "Acts");
        assert!(inc.chapter_is_default);

        let results = detector.detect("chapter three, and I'm reading from verse");
        assert!(results.is_empty()); // still waiting for the verse
        assert!(detector.incomplete.is_some());
        let inc = detector.incomplete.as_ref().unwrap();
        assert_eq!(inc.verse_ref.chapter, 3);
        assert!(!inc.chapter_is_default);

        let results = detector.detect("22. Acts three, for Moses truly");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Acts");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 22);
    }

    #[test]
    fn test_cross_segment_chapter_and_verse_combined() {
        let mut detector = DirectDetector::new();

        let results = detector.detect("turn to Acts");
        assert!(results.is_empty());

        let results = detector.detect("chapter 3 verse 22");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "Acts");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 22);
    }

    #[test]
    fn test_bare_number_as_chapter_after_book_only() {
        let mut detector = DirectDetector::new();

        let results = detector.detect("turn to Acts");
        assert!(results.is_empty());
        assert!(detector.incomplete.as_ref().unwrap().chapter_is_default);

        let results = detector.detect("3");
        assert!(results.is_empty());
        let inc = detector.incomplete.as_ref().unwrap();
        assert_eq!(inc.verse_ref.chapter, 3);

        let results = detector.detect("22");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 22);
    }

    #[test]
    fn test_verse_keyword_anywhere_in_text() {
        let mut detector = DirectDetector::new();

        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());

        let results = detector.detect("and I'm reading from verse 15");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 15);
    }

    // Ambiguous book names need a cue

    #[test]
    fn test_bare_ambiguous_book_does_not_prime() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("these were truly random acts");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_none(), "bare 'acts' must not prime");
    }

    #[test]
    fn test_word_boundary_cue_matching() {
        let mut detector = DirectDetector::new();
        // "return to" must not match the cue "turn to".
        detector.detect("we must return to Job");
        assert!(detector.incomplete.is_none());
    }

    #[test]
    fn test_weak_phrase_does_not_license_ambiguous_book() {
        // In "look at John, our brother" John is a person. A later bare
        // "verse 5" must not become John 1:5 on the screen.
        let mut detector = DirectDetector::new();
        detector.detect("look at John");
        assert!(detector.incomplete.is_none(), "'look at' must not license");
        let results = detector.detect("verse 5");
        assert!(results.is_empty());
    }

    #[test]
    fn test_cue_only_licenses_adjacent_book() {
        // A strong cue far from the ambiguous word must not license it.
        let mut detector = DirectDetector::new();
        detector.detect("turn to the scriptures for these random acts");
        assert!(detector.incomplete.is_none(), "non-adjacent cue must not license");
    }

    #[test]
    fn test_strong_cue_adjacent_book_primes() {
        let mut detector = DirectDetector::new();
        detector.detect("turn to Acts");
        assert!(detector.incomplete.is_some(), "adjacent strong cue must license");
    }

    #[test]
    fn test_spoken_number_counts_as_explicit_chapter() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Numbers six");
        assert!(results.is_empty()); // chapter-only, held
        assert!(detector.incomplete.is_some(), "spoken chapter must license");
        let results = detector.detect("verse 24");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].verse_ref.book_name, "Numbers");
        assert_eq!(results[0].verse_ref.chapter, 6);
        assert_eq!(results[0].verse_ref.verse_start, 24);
    }

    // UTF-8 safety. Multilingual STT emits multibyte characters. A panic in
    // detect() poisons the shared detector mutex and stops live detection for
    // the rest of the session.

    #[test]
    fn test_multibyte_before_reference_no_panic() {
        // 15 two-byte chars put the snippet start, 30 bytes back, mid-char.
        let mut detector = DirectDetector::new();
        let prefix = "ñ".repeat(15);
        let results = detector.detect(&format!("{prefix} John 3:16"));
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 16);
    }

    #[test]
    fn test_multibyte_after_reference_no_panic() {
        // Multibyte chars put the snippet end, 30 bytes on, mid-char.
        let mut detector = DirectDetector::new();
        let suffix = "ñ".repeat(20);
        let results = detector.detect(&format!("John 3:16 x{suffix}"));
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 16);
    }

    #[test]
    fn test_lowercase_shrinking_chars_no_panic() {
        // 'ẞ' is 3 bytes and lowercases to the 2-byte 'ß', so offsets from a
        // lowercased copy don't line up with the original.
        let mut detector = DirectDetector::new();
        let results = detector.detect("ẞẞẞ John 3:16");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 16);
    }

    #[test]
    fn test_multibyte_filler_phrase_no_panic() {
        // Filler-phrase removal must not index the original string with
        // positions found in its lowercased copy.
        let mut detector = DirectDetector::new();
        let results = detector.detect("ẞẞẞ the bible says in John 3:16");
        assert!(!results.is_empty());
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 16);
    }

    #[test]
    fn test_d1_fuzzy_revelations_auto_queues() {
        // "Revelations" is one edit from "Revelation". It must score exactly
        // CONFIDENCE_FUZZY_D1, which is above the 0.80 auto-queue threshold.
        let mut detector = DirectDetector::new();
        let results = detector.detect("Revelations 21:1");
        assert!(!results.is_empty(), "expected a detection for Revelations 21:1");
        assert_eq!(results[0].verse_ref.book_name, "Revelation");
        assert_eq!(results[0].verse_ref.chapter, 21);
        assert_eq!(results[0].verse_ref.verse_start, 1);
        assert!(
            (results[0].confidence - CONFIDENCE_FUZZY_D1).abs() < f64::EPSILON,
            "d=1 must yield exactly {CONFIDENCE_FUZZY_D1}, got {}",
            results[0].confidence
        );
    }

    // Epistle families and ordinals

    #[test]
    fn test_family_resolves_from_context() {
        let mut detector = DirectDetector::new();
        detector.detect("second Corinthians chapter 5");
        let results = detector.detect("Corinthians 5 17");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].verse_ref.book_name, "2 Corinthians");
        assert_eq!((results[0].verse_ref.chapter, results[0].verse_ref.verse_start), (5, 17));
    }

    #[test]
    fn test_family_without_evidence_is_dropped() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Corinthians 5 17 is a favorite");
        assert!(results.is_empty());
    }

    #[test]
    fn test_ordinal_split_across_fragments() {
        let mut detector = DirectDetector::new();
        assert!(detector.detect("turn with me to second").is_empty());
        let results = detector.detect("Corinthians 5 17");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].verse_ref.book_name, "2 Corinthians");
    }

    #[test]
    fn test_trailing_digit_does_not_arm_ordinal() {
        let mut detector = DirectDetector::new();
        detector.detect("the meeting is at 2");
        assert!(detector.pending_ordinal.is_none());
    }

    #[test]
    fn test_bare_family_word_is_dropped_even_with_ordinal() {
        let mut detector = DirectDetector::new();
        detector.detect("turn with me to second");
        let results = detector.detect("Peter");
        assert!(results.is_empty());
        assert!(detector.incomplete.is_none(), "bare family word must not prime");
    }

    #[test]
    fn test_emitted_reference_consumes_pending_ordinal() {
        let mut detector = DirectDetector::new();
        detector.detect("turn with me to second");
        let results = detector.detect("John 3:16");
        assert_eq!(results.len(), 1);
        assert!(detector.pending_ordinal.is_none());
    }

    #[test]
    fn test_continuation_completion_consumes_pending_ordinal() {
        let mut detector = DirectDetector::new();
        detector.detect("turn with me to second"); // arms pending_ordinal = 2
        detector.detect("turn to John chapter 3"); // primes incomplete
        let results = detector.detect("verse 16"); // completes John 3:16
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].verse_ref.book_name, "John");
        assert!(
            detector.pending_ordinal.is_none(),
            "continuation emission must consume the pending ordinal"
        );
    }
}
