use std::collections::VecDeque;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::automaton::{BookMatch, BookMatcher};
use super::books::{BOOKS, FAMILY_NAMES};
use super::parser::{
    self, Address, Also, Between, Carry, Kind, Talk, Token, HOLD_LATE, HOLD_WINDOW,
};
use super::verse_limits::verse_limit;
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

/// "Verse" near these is part of a song, a poem or a document.
const SONG_TALK: &[&str] = &[
    "hymn", "hymns", "song", "songs", "sing", "sang", "sung", "singing", "chorus", "stanza",
    "refrain", "poem", "report", "handbook", "choir", "musicians", "band", "organist", "pianist",
];

/// A song-talk word at `index`, or one of the phrases "worship team" and
/// "take it from" ("Choir, take it from verse two").
fn song_talk(tokens: &[Token<'_>], index: usize) -> bool {
    let token = &tokens[index];
    let word_at = |offset: usize, word: &str| {
        tokens.get(index + offset).is_some_and(|next| next.is_word(word))
    };
    // "Song of Solomon" and "Song of Songs" are books, not singing.
    let named = |at: usize| tokens.get(at).is_some_and(|name| name.is_any(&["solomon", "songs"]));
    let song_book = token.is_any(&["song", "songs"]) && word_at(1, "of") && named(index + 2)
        || token.is_word("songs")
            && index >= 2
            && tokens[index - 1].is_word("of")
            && tokens[index - 2].is_any(&["song", "songs"]);
    (token.is_any(SONG_TALK) && !song_book)
        || (token.is_word("worship") && word_at(1, "team"))
        || (token.is_word("take") && word_at(1, "it") && word_at(2, "from"))
}

/// "Let us stand" ends the reading, so a bare "verse 3" after it is no longer
/// the verse after the one read.
const STAND_TALK: &[&str] = &["stand", "standing"];

/// How far past the last verse a bare "verse N" can jump and still queue.
const MAX_STEP: i32 = 5;
/// Verses in Psalm 119. A range that ends past this is a misheard number.
const LONGEST_CHAPTER: i32 = 176;

/// "This verse" or "my favourite verse" talks about a verse, so it doesn't
/// wait for a number.
const VERSE_DETERMINERS: &[&str] = &[
    "this", "that", "the", "a", "each", "every", "same", "last", "next", "which", "what", "my",
    "your", "our", "his", "her", "their", "favourite", "favorite", "whole", "one",
];

const STRONG_CUE_PHRASES: &[&str] = &[
    "please open your bibles to",
    "let us turn to",
    "let's turn to",
    "turn to",
    "open to",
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
    "bibles to",
    "bible to",
    "read from",
    "reading from",
    "let's read",
    "our text is",
    "our scripture is",
    "reading is from",
    "the lesson is from",
    // Not bare "taken from": "the joy was taken from Mark" is talk.
    "is taken from",
    "writes in",
    "wrote in",
    "go to",
    "go with me to",
    "flip to",
    "flip over to",
    "turn over to",
    "find",
    "let us read",
    "let us take",
    "let's take",
    "turn go",
    "we are reading",
    "we're reading",
    "says in",
    "said in",
    "according to",
    "gospel of",
    "chapter",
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

#[derive(Clone, Copy)]
struct Book {
    number: i32,
    name: &'static str,
    edits: usize,
}

impl From<&BookMatch> for Book {
    fn from(found: &BookMatch) -> Self {
        Self {
            number: found.book_number,
            name: found.book_name,
            edits: found.distance,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Book,
    Chapter(i32),
    VerseValue(i32),
    Confirmed(i32),
}

impl Phase {
    fn chapter(self) -> Option<i32> {
        match self {
            Self::Book => None,
            Self::Chapter(chapter) | Self::VerseValue(chapter) | Self::Confirmed(chapter) => {
                Some(chapter)
            }
        }
    }
}

#[derive(Clone, Copy)]
#[allow(clippy::struct_excessive_bools)] // each flag is one plain fact about the last book
struct Anchor {
    book: Book,
    phase: Phase,
    at: Instant,
    /// The book was called for, as in "please turn to Isaiah", so a chapter
    /// in the next fragment shows as a card.
    called: bool,
    /// The book was a whole fragment with no cue, as in "John" then "3:16",
    /// so only a full chapter and verse can follow it.
    loose: bool,
    /// What came between this anchor and now, when no reference did.
    gap: Gap,
    /// A fragment of its own said "sorry" or "I mean", so the next number
    /// replaces the verse just read.
    fixing: bool,
    /// The verse was turned down or told of another time, so a fix to it is no call either.
    back: bool,
    /// The book came with no numbers, as in "The prophet Jeremiah." or "We are in Nehemiah
    /// this morning.", so only a fragment that opens on the chapter and gives a verse goes on
    /// from it: "Chapter 18, verse 4."
    strict: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Gap {
    Clear,
    /// A fragment with no reference.
    Talk,
    /// One of those was about standing, so the service moved on.
    Stood,
}

const PENDING_TIMEOUT: Duration = Duration::from_secs(15);
const CONFIRMED_TIMEOUT: Duration = Duration::from_secs(60);
const ORDINAL_TIMEOUT: Duration = Duration::from_secs(10);
const REPEAT_WINDOW: Duration = Duration::from_millis(2_500);
const CONFIDENCE_FUZZY_D1: f64 = 0.92;
/// Under the 0.80 the app needs to queue on its own, so the operator sees a
/// card and decides. Used where the words could mean something else.
const GUESS: f64 = 0.75;
/// A whole chapter asked for: "Let's read Psalm 23", "Turn to Romans 8", or the name alone as
/// its own sentence ("Psalm 23."). It is sure, so it goes on the schedule and starts reading
/// mode. A chapter named in passing ("as David says in Psalm 23") is a card at [`GUESS`].
const SURE_CHAPTER: f64 = 0.90;
/// How long a whole chapter waits for a verse before a quiet room lets it go: "Romans 8." then
/// "verse 28" sends only the verse. The app's tick waits for 2 s of quiet too, and the next
/// fragment settles it sooner.
const CHAPTER_WAIT: Duration = Duration::from_secs(2);
/// "Last week we looked at Romans 8:28" points back, so it's a card. "looked" and the like
/// only count after "we": a verse can say "saw" too.
const LOOKING_BACK: &[&str] = &["last", "past", "yesterday", "earlier", "ago"];
const WE_DID: &[&str] = &["looked", "studied", "preached", "covered", "sang"];
/// "Romans 8:28 is what we read last week" points back only when one of
/// these comes before the time words. The verse's own words don't count.
const PAST_TALK: &[&str] = &[
    "said", "read", "looked", "preached", "studied", "saw", "covered", "did", "was", "we", "sang",
    "sung", "led",
];
/// "last" before one of these dates talk: "last week", "last time".
pub(crate) const TIMES: &[&str] = &[
    "week", "month", "year", "night", "service", "time", "weekend", "sunday", "monday", "tuesday",
    "wednesday", "thursday", "friday", "saturday", "sabbath",
];
/// Books that are also first names. "John, 7:30 works for me" is a person
/// and a time, so a comma straight after the name leaves it a card.
const NAME_BOOKS: &[i32] = &[8, 15, 17, 18, 27, 29, 30, 40, 41, 42, 43, 59, 56, 65];
/// Prophets whose names children are given now: "Little Isaiah 3 is in the creche".
/// Loose talk after one is no chapter, as after the names above.
const GIVEN_NAMES: &[i32] = &[6, 23, 24, 32, 33, 39];
/// "Actually" corrects only when what comes before the next book is a way of
/// asking for it, as in "actually, let's go to". "Actually echoes" does not.
const ACTUALLY_LEADS: &[&str] = &[
    "let's", "let’s", "let", "us", "go", "to", "turn", "it's", "it’s", "its", "it", "is", "make",
    "read", "i", "meant", "mean", "want", "we", "the", "book", "of", "in", "are", "going", "will",
    "be",
];
/// "Pastor Mark 6:30" is a person and a time.
const PERSON_TITLES: &[&str] = &[
    "pastor", "pst", "brother", "bro", "sister", "sis", "deacon", "deaconess", "elder", "rev",
    "reverend", "father", "prophet", "prophetess", "bishop", "evangelist", "apostle", "dr", "mr",
    "mrs", "ms", "uncle", "auntie", "aunty", "minister",
];
const PREVIOUS_VERSE_PHRASES: &[&str] = &[
    "previous verse",
    "last verse",
    "that verse again",
    "go back to that verse",
    "back to that verse",
    "the same verse",
    "repeat that verse",
];

/// Ways to say the verse after the one just read. Closed: "next", "following" and "after".
const NEXT_VERSE_PHRASES: &[&str] =
    &["next verse", "following verse", "verse after that", "verse after it", "verse that follows"];

/// A verse waiting for the next fragment to refuse it: the sentence before it and what came
/// after it, so the release reads them as one fragment would.
struct HeldVerse {
    verse: Detection,
    at: Instant,
    before: String,
    /// The held fragment from the verse's sentence on, as it was said.
    line: String,
    tail: String,
    /// What was said after the held fragment while the hold stayed open.
    later: String,
    /// The held fragment ends on a number that the next book's name may own.
    ends_on_book: bool,
    /// What trails the verse is only a comma, a filler or an address, so a quiet room releases
    /// it, and the next fragment decides it up to [`HOLD_LATE`] when the room was not quiet.
    by_time: bool,
}

impl HeldVerse {
    /// How long the next fragment can still decide this hold. A hold that waits on more words
    /// ("not", "and", "sorry") is stale after [`HOLD_WINDOW`], as it was when a tick cleared it.
    fn window(&self) -> Duration {
        if self.by_time { HOLD_LATE } else { HOLD_WINDOW }
    }
}

/// A fragment read with the held verse's fragment in front of it.
struct Joined {
    text: String,
    verse: VerseRef,
    /// Where the held verse starts. What ends before it was sent with the held fragment.
    held_at: usize,
}

/// Finds Bible references and carries a recent book or chapter across fragments.
pub struct DirectDetector {
    matcher: &'static BookMatcher,
    anchor: Option<Anchor>,
    recent_detections: VecDeque<VerseRef>,
    /// An ordinal said last in a fragment, and whether it came with "epistle"
    /// or "letter" (or as 1ˢᵗ), so the book after it can only be an epistle.
    /// `None` for the last number of a verse list, which only joins a book
    /// that has no unnumbered form.
    pending_ordinal: Option<(i32, Instant, Option<bool>)>,
    /// When the last fragment with song talk arrived.
    song_talk_at: Option<Instant>,
    /// Token index of the first song-talk word in the fragment being read.
    first_song_talk: Option<usize>,
    /// When a fragment ended on a reading cue ("Our text is taken from"), so
    /// a book opening the next fragment counts as called for.
    cue_at: Option<Instant>,
    /// A verse said last in a fragment that ended on a filler or a hedge, when, and the words
    /// after it. It went out as a card, and comes back at full strength if the next fragment
    /// has no second verse and doesn't turn it down.
    held: Option<HeldVerse>,
    /// A whole chapter said with no verse yet, and when. The next fragment or a quiet room
    /// sends it, unless a verse in it comes first.
    pending_chapter: Option<(Detection, Instant)>,
    /// The last call named a whole chapter, not a verse of it.
    whole_chapter: bool,
    /// The sentence the last fragment left open, for "Last week we read" / "John 3:16".
    carry: Carry,
}

impl Default for DirectDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl DirectDetector {
    pub fn new() -> Self {
        Self {
            matcher: BookMatcher::shared(),
            anchor: None,
            recent_detections: VecDeque::with_capacity(5),
            pending_ordinal: None,
            song_talk_at: None,
            first_song_talk: None,
            cue_at: None,
            held: None,
            pending_chapter: None,
            whole_chapter: false,
            carry: Carry::default(),
        }
    }

    /// Recent verses, newest first.
    pub fn recent_detections(&self) -> &VecDeque<VerseRef> {
        &self.recent_detections
    }

    /// Whether the newest of [`Self::recent_detections`] is a whole chapter the last call sent,
    /// so its first verse was not asked for by number.
    pub fn named_whole_chapter(&self) -> bool {
        self.whole_chapter
    }

    /// Reading mode moved on to `chapter:verse` of `book`. The newest verse heard follows it
    /// within the book, so "the next verse" steps on from where the room is.
    pub fn follow_reading(&mut self, book: i32, chapter: i32, verse: i32) {
        if let Some(front) = self.recent_detections.front_mut().filter(|front| front.book_number == book) {
            front.chapter = chapter;
            front.verse_start = verse;
            front.verse_end = None;
        }
    }

    /// Return the translation abbreviation, such as "NIV", if the transcript
    /// asks to switch translation.
    ///
    /// Matches full phrases like "new international version" and bare
    /// abbreviations like "NIV" as standalone words.
    pub fn detect_translation_command(&self, text: &str) -> Option<String> {
        translation_command(text)
    }

    /// "Corinthians chapter 13" after Romans is another book, even though we
    /// can't tell which Corinthians, so Romans stops being the anchor.
    fn forget_other_family(&mut self, tokens: &[Token<'_>], text: &str) {
        if let Some(members) = family_mention(tokens, text) {
            if !self
                .anchor
                .is_some_and(|anchor| members.contains(&anchor.book.number))
            {
                self.anchor = None;
            }
        }
    }

    /// "In Romans, Paul says" names another book with no number after it. A
    /// later "verse 8" is about that book, so the old one stops being the
    /// anchor. Near misses and lowercase common words ("mark", "job") don't
    /// count, since they are more likely plain talk.
    fn forget_named_book(&mut self, found: &BookMatch, text: &str) {
        // "Mark will read for us" is a person, but "as in Luke" is the book.
        let book_like = !NAME_BOOKS.contains(&found.book_number)
            || text[..found.start]
                .split_whitespace()
                .next_back()
                .is_some_and(|word| {
                    ["in", "of", "to", "from"].iter().any(|prep| word.eq_ignore_ascii_case(prep))
                });
        let named = found.distance == 0
            && book_like
            && (!super::books::is_ambiguous_book(found.book_number)
                || text[found.start..].starts_with(char::is_uppercase));
        if named && self.anchor.is_some_and(|anchor| anchor.book.number != found.book_number) {
            self.anchor = None;
        }
    }

    /// Detect Bible references in a transcript fragment.
    pub fn detect(&mut self, text: &str) -> Vec<Detection> {
        self.detect_at(text, Instant::now())
    }

    /// [`Self::detect`] at a given time, so tests can step past the timeouts.
    pub fn detect_at(&mut self, text: &str, now: Instant) -> Vec<Detection> {
        self.whole_chapter = false;
        let waiting = self
            .pending_chapter
            .take()
            .filter(|(_, at)| now.duration_since(*at) < parser::HOLD_LATE);
        let mut results = self.read_fragment(text, now);
        if let Some(waiting) = waiting {
            self.settle_chapter(waiting, text, &mut results);
        }
        results
    }

    /// What a fragment does to a whole chapter said before it. A verse in that chapter, the
    /// chapter said again or another chapter of the book replaces it. "verse" with no number
    /// yet or an "um" keeps it waiting. Anything else sends it, ahead of what this fragment
    /// found, since it was said first.
    fn settle_chapter(
        &mut self,
        (chapter, at): (Detection, Instant),
        text: &str,
        results: &mut Vec<Detection>,
    ) {
        let (book, number) = (chapter.verse_ref.book_number, chapter.verse_ref.chapter);
        let same = |found: &Detection| {
            found.verse_ref.book_number == book && found.verse_ref.chapter == number
        };
        let newer = self.pending_chapter.as_ref().map(|(found, _)| found.verse_ref.book_number);
        let again = self.pending_chapter.as_ref().is_some_and(|(found, _)| same(found));
        if results.iter().any(same) || again {
            return;
        }
        let asking = self.anchor.is_some_and(|anchor| {
            anchor.book.number == book && anchor.phase == Phase::VerseValue(number)
        });
        let tokens = parser::tokenize(text);
        if newer.is_none() && (asking || tokens.iter().all(is_hesitation)) {
            self.pending_chapter = Some((chapter, at));
            return;
        }
        // "Turn to Psalm 23," then "not this one": a fragment that opens by taking something
        // back leaves the chapter a card.
        let next = tokens.get(1);
        let taken_back = parser::refusal_head(&tokens) > 0
            || tokens.first().is_some_and(|first| parser::leads_refusal(first, next))
            || parser::refusal_phrase_len(&tokens, 0) > 0
            || parser::correction_phrase_len(&tokens, 0) > 0;
        let mut chapter = chapter;
        // "Turn to Romans 5", then "I mean Romans 6": the newer chapter of the book is the one
        // meant, so the first goes out as a card.
        if taken_back || newer == Some(book) {
            chapter.confidence = chapter.confidence.min(GUESS);
        }
        let quiet = results.is_empty();
        results.insert(0, self.send_chapter(chapter, quiet));
    }

    /// A sure chapter is the newest reference when nothing came after it, so reading mode
    /// starts from its first verse.
    fn send_chapter(&mut self, chapter: Detection, newest: bool) -> Detection {
        if newest && chapter.confidence > GUESS {
            if self.recent_detections.len() == 5 {
                self.recent_detections.pop_back();
            }
            self.recent_detections.push_front(chapter.verse_ref.clone());
            self.whole_chapter = true;
        }
        chapter
    }

    #[allow(clippy::too_many_lines)] // one pass over the fragment keeps the cost flat
    fn read_fragment(&mut self, text: &str, now: Instant) -> Vec<Detection> {
        let fragment = text;
        // "Turn to John 3:16 and" held, then a verse number said after a pause: the end of the
        // range, so the joined line is read, but only ever as a card.
        let late_end = self.held.as_ref().is_some_and(|held| {
            let age = now.duration_since(held.at);
            (held.window()..HOLD_LATE).contains(&age)
                && text.trim_start().starts_with(|ch: char| ch.is_ascii_digit())
                && parser::ends_on(&held.tail, "and")
        });
        let earlier = self
            .held
            .take()
            .filter(|held| late_end || now.duration_since(held.at) < held.window());
        let joined = earlier
            .as_ref()
            .filter(|held| !self.opens_next_book(held, text))
            .map(|held| Self::joined_with(held, text));
        if let Some(joined) = &joined {
            // Read again with the fix, so the held verse is no repeat of itself.
            self.recent_detections.retain(|recent| *recent != joined.verse);
        }
        self.carry.advance(text, now);
        if joined.is_some() {
            // The joined line already starts with the held fragment and the sentence before it.
            self.carry.forget_before();
        }
        let text = joined.as_ref().map_or(text, |joined| joined.text.as_str());
        self.anchor = self.anchor.filter(|anchor| {
            let timeout = if matches!(anchor.phase, Phase::Confirmed(_)) {
                CONFIRMED_TIMEOUT
            } else {
                PENDING_TIMEOUT
            };
            now.duration_since(anchor.at) < timeout
        });
        let previous_ordinal = self
            .pending_ordinal
            .take()
            .filter(|&(_, at, _)| now.duration_since(at) < ORDINAL_TIMEOUT);
        let carried = self
            .cue_at
            .take()
            .is_some_and(|at| now.duration_since(at) < ORDINAL_TIMEOUT);
        let mut matches = self.matcher.find_books(text);
        let tokens = parser::tokenize(text);
        // "the first epistle of", "um", "John 4 8": a hesitation holds it.
        if !tokens.is_empty() && tokens.iter().all(is_hesitation) {
            self.pending_ordinal = previous_ordinal;
        }
        if let Some((ordinal, _, Some(letter))) = previous_ordinal {
            held_ordinal_john(&mut matches, &tokens, ordinal, letter);
        }
        spoken_epistles(&mut matches, &tokens, text);
        if matches.is_empty() {
            self.letter_continues_john(&tokens);
        }
        // "Romans 8:28", then "let us sing Amazing Grace", then "verse 3" is
        // the hymn's verse, so song talk ends the reference.
        self.first_song_talk = (0..tokens.len()).position(|index| song_talk(&tokens, index));
        let song_talk_start = (0..tokens.len())
            .rposition(|index| song_talk(&tokens, index))
            .map(|index| tokens[index].start);
        let confirmed = self
            .anchor
            .is_some_and(|anchor| matches!(anchor.phase, Phase::Confirmed(_)));
        if let Some(reference) = self.recent_detections.front().filter(|_| confirmed) {
            if matches.is_empty()
                && song_talk_start.is_none()
                && PREVIOUS_VERSE_PHRASES
                    .iter()
                    .any(|phrase| find_ascii_ci_word(text, phrase).is_some())
            {
                return vec![detection(reference.clone(), GUESS, text.to_owned(), false)];
            }
            // "Romans 12:1", then "now the next verse": the one after it, as a card.
            let next = reference.verse_end.unwrap_or(reference.verse_start) + 1;
            let stepped = matches.is_empty()
                && song_talk_start.is_none()
                && !tokens.iter().any(Token::is_number)
                && NEXT_VERSE_PHRASES.iter().any(|phrase| find_ascii_ci_word(text, phrase).is_some())
                && verse_limit(reference.book_number, reference.chapter).is_some_and(|top| next <= top);
            if stepped {
                let verse = VerseRef { verse_start: next, verse_end: None, ..reference.clone() };
                self.recent_detections.push_front(verse.clone());
                self.recent_detections.truncate(5);
                return vec![detection(verse, GUESS, text.to_owned(), false)];
            }
        }

        if song_talk_start.is_some() {
            self.anchor = None;
        }
        // Pidgin "na" is no book, so what it leads into is still the item before it.
        let before_books =
            prefix_before(&tokens, matches.iter().find(|found| !pidgin_na(text, found)));
        self.forget_other_family(before_books, text);
        let mut results = Vec::new();
        let mut accepted = self.continue_reference(before_books, text, now, &mut results);
        accepted |= self.named_references(&matches, &tokens, (text, carried), now, &mut results);

        if !accepted {
            let book = self.anchor.map(|anchor| anchor.book.number);
            if let Some(found) =
                family_match(&tokens, previous_ordinal.map(|(number, ..)| number), book)
                    .or_else(|| super::fuzzy::find_book(text, &tokens, book))
            {
                let cue = scripture_cue(&text[..found.start]);
                accepted = self.named_reference(
                    &found,
                    &tokens,
                    text.len(),
                    text,
                    cue,
                    now,
                    &mut results,
                );
            }
        }
        if !accepted {
            self.hold_ordinal(&tokens, text, previous_ordinal.is_some(), now);
            if let Some(anchor) = self.anchor.as_mut().filter(|_| !tokens.is_empty()) {
                let stood = tokens.iter().any(|token| token.is_any(STAND_TALK));
                anchor.gap = if stood { Gap::Stood } else { anchor.gap.max(Gap::Talk) };
            }
        }
        if song_talk_start > matches.last().map(|found| found.start) {
            self.anchor = None;
        }
        if (0..tokens.len())
            .any(|index| song_talk(&tokens, index) && !inside_a_match(&matches, &tokens[index]))
        {
            self.song_talk_at = Some(now);
        }
        self.cue_at = ends_on_cue(text, &tokens).then_some(now);
        // What holds the next fragment is what this one said, not the joined line: its tokens
        // are the last ones of the joined line, which ends with the fragment.
        let shift = text.len() - fragment.len();
        let own = tokens.partition_point(|token| token.start < shift);
        let said = (&tokens[own..], fragment);
        let after_fix = parser::fix_number(said.0).is_some()
            && earlier.as_ref().is_some_and(|held| parser::ends_on_correction(&held.tail));
        let held = earlier.as_ref().map(|held| &held.verse.verse_ref);
        let grabbed = self.hold_trailing(said, &mut results, (now, after_fix, held, shift));
        // The card for the held verse is already up. What the held fragment said before it went
        // out with that fragment, and the joined line alone decides whether the verse goes out
        // again at full strength.
        // "Romans 8:28, and" / "1" / "Corinthians 13:4": a lone 1, 2 or 3 after "and" may open
        // the next book, which the joined line cannot say.
        if earlier.as_ref().is_some_and(|held| parser::ends_on(&held.tail, "and")) {
            let word = fragment.trim_matches(|c: char| !c.is_alphanumeric());
            let spoken = parser::ordinal(word).filter(|n| (1..=3).contains(n));
            if let Some(number) = parser::only_number(said.0).filter(|n| (1..=3).contains(n)) {
                self.pending_ordinal = Some((number, now, None));
            } else if let Some(number) = spoken {
                self.pending_ordinal = Some((number, now, Some(false)));
            }
        }
        let linked = earlier.as_ref().is_some_and(|held| {
            parser::ends_on(&held.tail, "and") || parser::opens_with_connector(said.0)
        });
        let kept = earlier.and_then(|held| Self::still_open(held, said.0, fragment));
        // A refusal that closes the hold is no reason to send the verse it refused.
        let refused = joined.is_some()
            && (parser::ends_on_refusal(said.0) || parser::puts_off(said.0).is_some());
        if let Some(joined) = joined {
            // Results come in text order, so each one is looked for after the one before it.
            // A reference said again after the hold is then judged where it was said, not by
            // its first twin among the words that already went out.
            let mut from = 0;
            let mut sent = |found: &Detection| {
                let snippet = &found.transcript_snippet;
                let at = joined.text[from..].find(snippet).map(|at| at + from);
                let at = at.or_else(|| joined.text.find(snippet));
                if let Some(at) = at {
                    from = joined.text.ceil_char_boundary(at + 1);
                }
                at.is_some_and(|at| at + snippet.len() <= joined.held_at)
            };
            // The newest sure verse wins: a held one is dropped when this fragment names another,
            // unless an "and" joined them.
            let newer = !linked
                && results.iter().any(|found| {
                    let (new, held) = (&found.verse_ref, &joined.verse);
                    let other = (new.book_number, new.chapter) != (held.book_number, held.chapter);
                    !sent(found) && other && found.confidence > GUESS
                });
            let waits = kept.is_some() || refused || newer;
            // A verse put off is no repeat when it is said again.
            if refused {
                self.recent_detections.retain(|recent| *recent != joined.verse);
                self.anchor = None;
                self.carry.forget_open();
            }
            results.retain(|found| {
                !sent(found)
                    && (found.verse_ref != joined.verse || !waits && found.confidence > GUESS)
            });
        }
        if late_end {
            for found in &mut results {
                found.confidence = found.confidence.min(GUESS);
            }
        }
        self.held = grabbed.or(kept);
        results
    }

    /// Whether a verse is held that a quiet room releases, so a timer can skip the rest. One
    /// that waits on more words ("not", "sorry") is not. A trailing "and" is held like a comma.
    pub fn is_holding(&self) -> bool {
        self.pending_chapter.is_some() || self.held.as_ref().is_some_and(|held| held.by_time)
    }

    /// Releases a hold that no fragment followed: [`HOLD_WINDOW`] has passed since the verse
    /// went out as a card, and what trailed it was only a comma, a filler or an address, so the
    /// speaker was done. It goes out as the next plain fragment would send it. Anything that
    /// asks for more ("not", "sorry") stays the card it is. A verse said with a trailing "and"
    /// goes out as a comma would, and "Hymn 72," then "and" holds nothing. Called from a
    /// timer, so with nothing held it does no work.
    /// A whole chapter no verse followed goes out once [`CHAPTER_WAIT`] has passed.
    pub fn release_held(&mut self, now: Instant) -> Vec<Detection> {
        let due = |(_, at): &mut (Detection, Instant)| now.duration_since(*at) >= CHAPTER_WAIT;
        let chapter = self.pending_chapter.take_if(due).and_then(|(chapter, at)| {
            (now.duration_since(at) < parser::HOLD_LATE).then_some(chapter)
        });
        let mut released = self.release_verse(now);
        // No fragment came after a waiting chapter, so it is the newest thing said even when a
        // verse held from before it goes out with it.
        if let Some(chapter) = chapter {
            released.insert(0, self.send_chapter(chapter, true));
        }
        released
    }

    fn release_verse(&mut self, now: Instant) -> Vec<Detection> {
        let Some(age) = self.held.as_ref().map(|held| now.duration_since(held.at)) else {
            return Vec::new();
        };
        if age < HOLD_WINDOW {
            return Vec::new();
        }
        let held = self.held.take();
        let Some(mut held) = held.filter(|held| {
            age < HOLD_LATE && parser::verse_lapsed(&parser::tokenize(&held.tail))
        }) else {
            return Vec::new();
        };
        if points_back(&held.before, &held.tail, true) {
            held.verse.confidence = held.verse.confidence.min(GUESS);
        }
        vec![held.verse]
    }

    /// The held fragment goes in front of the next one, so it is read as one line would be:
    /// "John 3:16, I mean" / "3:17", "John 3:16," / "no, not 3:16, 3:17", "Romans 8:28," /
    /// "we are not reading it". That read alone decides the held verse.
    fn joined_with(held: &HeldVerse, text: &str) -> Joined {
        let before = held.before.trim();
        Joined {
            text: format!("{before} {}{} {text}", held.line, held.later),
            verse: held.verse.verse_ref.clone(),
            held_at: before.len() + 1,
        }
    }

    /// "Romans 12 1, 2" / "Corinthians 5 17" or "John 1 9": the 2 may be the next book's, which
    /// the pending ordinal decides when that fragment is read alone, so it is not joined.
    fn opens_next_book(&self, held: &HeldVerse, text: &str) -> bool {
        if !held.later.is_empty() || !held.ends_on_book {
            return false;
        }
        let tokens = parser::tokenize(text);
        let book = self.matcher.find_books(text).first().map(|found| found.start);
        let family = family_match(&tokens, Some(2), None).map(|found| found.start);
        book.or(family).is_some_and(|start| text[..start].trim().is_empty())
    }

    /// What a fragment that left the sentence open does to the hold it joined: a filler or
    /// "not", "and", "sorry" with no number yet keeps it for the next fragment. `None` once the
    /// joined line is complete.
    fn still_open(mut held: HeldVerse, tokens: &[Token<'_>], text: &str) -> Option<HeldVerse> {
        held.tail = format!("{} {text}", held.tail);
        let said = parser::tokenize(&held.tail);
        let open = parser::only_trailing_words(tokens) && !parser::ends_on_refusal(tokens)
            || !said.iter().any(parser::Token::is_number) && parser::unfinished(&said);
        // A put-off ends the hold: the verse said again after it is a new call.
        if !open || parser::puts_off(tokens) == Some(parser::PutOff::Wait) {
            return None;
        }
        held.later = format!("{} {}", held.later, parser::without_fillers(text));
        held.by_time = parser::verse_lapsed(&said);
        Some(held)
    }

    /// "John 3 16, uh," is held as a card: "3 17" may come next and say why. The next fragment
    /// is read on the joined line, within the hold's window only. A verse the joined line gives
    /// at more than a guess goes out at full strength, once. Older, it stays the card it is.
    /// Returns what this fragment itself leaves held.
    fn hold_trailing(
        &mut self,
        (tokens, text): (&[Token<'_>], &str),
        results: &mut [Detection],
        (now, after_fix, held, shift): (Instant, bool, Option<&VerseRef>, usize),
    ) -> Option<HeldVerse> {
        // A number said after a hymn word belongs to the hymn, not to this verse.
        let book_number = ends_on_book_number(tokens);
        // "sorry, 8" may go on ("38"), so it is a card and never queues. Said as "sorry," / "8"
        // it is the same fix, so a lone number after a held correction word counts too.
        let fixed = after_fix || parser::ends_on_fixed_number(tokens).is_some();
        let open = parser::trails_off(tokens) || fixed || book_number.is_some();
        // "the choir" ends a clause here, so the song talk in it is no sung call yet.
        let choir = |at: usize| at > 0 && at + 1 == tokens.len() && tokens[at - 1].is_word("the");
        if !(self.first_song_talk.is_none_or(choir) && open) {
            return None;
        }
        let last = results.iter_mut().rev().find(|found| !found.is_chapter_only)?;
        // A card is held only when a refusal or correction ends it: "not that one, sorry," goes
        // on with the verse that fixes it, as the same words said in one fragment would.
        if last.confidence <= GUESS && !parser::ends_on_marker_after_number(tokens) {
            return None;
        }
        // The held verse read again on the joined line was held with its own fragment already.
        let again = held == Some(&last.verse_ref) && !text.contains(&last.transcript_snippet);
        if again && !fixed && book_number.is_none() {
            return None;
        }
        let grabbed = (!fixed).then(|| {
            // The tokens are offset by `shift`, since they were read on the joined line.
            let number = tokens.iter().rposition(Token::is_number);
            let end = number.map_or(0, |at| tokens[at].end - shift);
            let tail = &tokens[number.map_or(0, |at| at + 1)..];
            let start = text.find(&last.transcript_snippet).unwrap_or(0);
            let before = parser::with_carry(&text[..start], self.carry.before());
            let line = tokens.partition_point(|token| token.start < shift + start);
            HeldVerse {
                verse: last.clone(),
                at: now,
                before: before.into_owned(),
                line: text[start..].to_owned(),
                tail: text[end..].to_owned(),
                later: String::new(),
                ends_on_book: ends_on_book_number(&tokens[line..]).is_some(),
                by_time: parser::verse_lapsed(tail),
            }
        });
        last.confidence = GUESS;
        // "Romans 12 1, 2" then "Corinthians 5 17": the 2 was the book's.
        if let Some(number) = book_number {
            self.pending_ordinal = Some((number, now, None));
        }
        grabbed
    }

    /// Forgets what a sermon left behind, so a hold never crosses sessions.
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// A book turned down by "not": what it read goes, and the items before it are cards.
    fn turn_down(
        &mut self,
        results: &mut Vec<Detection>,
        (first, start): (usize, usize),
        taken: bool,
    ) {
        for dropped in results.drain(start..) {
            self.recent_detections.retain(|verse| *verse != dropped.verse_ref);
        }
        if taken {
            self.anchor = None;
        }
        for earlier in &mut results[first..] {
            earlier.confidence = earlier.confidence.min(GUESS);
        }
    }

    /// Whether the name `found` just read the very verse of an item in `earlier`. A verse read
    /// again is not sent twice, so what it read is the last one remembered.
    fn read_again(&self, found: &BookMatch, earlier: &[Detection]) -> bool {
        self.recent_detections.front().is_some_and(|read| {
            read.book_number == found.book_number
                && earlier.iter().any(|was| was.verse_ref == *read)
        })
    }

    /// "John 3:16, not yet, now John 3:16": a verse put off is no repeat when said again.
    fn forget_put_off(
        &mut self,
        results: &[Detection],
        from: usize,
        tokens: &[Token<'_>],
        (past, found): (Option<&BookMatch>, &BookMatch),
    ) {
        let Some(prev) = past else { return };
        if parser::puts_off(token_span(tokens, prev.end, found.start)).is_some() {
            let put = &results[from..];
            self.recent_detections.retain(|verse| put.iter().all(|gone| gone.verse_ref != *verse));
        }
    }

    /// Reads each book mention with the words up to the next one. A second
    /// reference after "sorry" or "I mean" replaces the one before it.
    fn named_references(
        &mut self,
        matches: &[BookMatch],
        tokens: &[Token<'_>],
        (text, carried): (&str, bool),
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let mut accepted = false;
        let mut past: Option<&BookMatch> = None;
        let mut past_start = results.len();
        // Whether the last name was a book turned down ("not John but Romans 3:18").
        let mut refused = false;
        // "Turn to John 3:16, Romans 8:28 instead": the last name replaces the ones before it.
        let instead = ends_instead(tokens);
        for (index, found) in matches.iter().enumerate() {
            // Pidgin "na" is "it is", not Nahum: "no be 3:16, na 3:18".
            if pidgin_na(text, found) {
                continue;
            }
            let until = matches[index + 1..]
                .iter()
                .find(|next| !pidgin_na(text, next))
                .map_or(text.len(), |next| next.start);
            // Before the first name, what the carried book read is what the name may fix:
            // "Romans" / "8:28, no, Romans 8:38".
            let last = tokens.iter().rfind(|t| t.is_number() && t.end <= found.start);
            let from = past.map(|prev| prev.end).or(last.filter(|_| past_start > 0).map(|t| t.end));
            let fixed = std::mem::take(&mut refused)
                || instead && past.is_some()
                || from.is_some_and(|end| corrects(tokens, end, found.start));
            past_start = if fixed && past.is_none() { 0 } else { past_start };
            // A cue ending the last fragment calls for a book that opens this one.
            let opens = index == 0
                && carried
                && text[..found.start]
                    .chars()
                    .all(|ch| ch.is_whitespace() || ch.is_ascii_punctuation());
            // "the book of Psalms," then "Psalm 23": the book was called, so
            // the chapter that follows it is too.
            let called = index == 0
                && self.anchor.is_some_and(|anchor| {
                    anchor.called
                        && anchor.phase == Phase::Book
                        && anchor.book.number == found.book_number
                });
            let cue = opens
                || called
                || scripture_cue(&text[..found.start])
                || past.is_some_and(|prev| {
                    prev.book_number == found.book_number
                        && scripture_cue(&text[..prev.start])
                        && (fixed
                            || text[prev.end..found.start]
                                .chars()
                                .all(|ch| ch.is_whitespace() || ch.is_ascii_punctuation()))
                });
            let start = results.len();
            self.forget_put_off(results, past_start.min(start), tokens, (past, found));
            // A whole chapter this name reads waits outside `results`, so turning the name
            // down puts back the chapter that waited before it.
            let chapter_before = self.pending_chapter.clone();
            let taken = self.named_reference(found, tokens, until, text, cue, now, results);
            if !taken {
                self.forget_named_book(found, text);
            }
            accepted |= taken;
            // "Turn to John 3:16, no, not John, Romans 3:18": a book turned down takes the item
            // before it along, which the reference after it replaces. Said with its own number
            // ("no, not John 3:16 but John 3:18") it is turned down just the same. With nothing
            // to replace it, the item before is a card at most. A bare "not" before the very
            // verse said already turns it down too ("not John 3:16, Romans 5:8"), while one
            // before another verse only sets that one aside ("John 3:16, not John 3:17").
            let lead = last.map_or(0, |n| refusal_lead(token_span(tokens, n.end, found.start)));
            let again = || taken && self.read_again(found, &results[past_start..start]);
            if lead > 0 && start > past_start && (!taken || lead == 2 || again()) {
                self.turn_down(results, (past_start, start), taken);
                self.pending_chapter = chapter_before;
                // What it was turned down for comes right after it, in the same breath.
                let next = matches[index + 1..].iter().find(|next| !pidgin_na(text, next));
                if next.is_some_and(|next| said_on(token_span(tokens, found.end, next.start))) {
                    (refused, past) = (true, Some(found));
                }
                continue;
            }
            past_start = if results.len() > start && fixed {
                for dropped in results.drain(past_start..start) {
                    self.recent_detections.retain(|verse| *verse != dropped.verse_ref);
                }
                past_start
            } else if fixed {
                // "John 3 16, sorry, Romans" has not said what replaces it yet.
                for earlier in &mut results[past_start..start] {
                    earlier.confidence = earlier.confidence.min(GUESS);
                }
                start
            } else {
                // "John 3 16, um, John 3 17": nothing says why a second
                // reference follows, so the first is only a card.
                // A whole chapter read only waits, so it can be set aside too.
                let read = results.len() > start;
                let chapter_read = self.pending_chapter != chapter_before;
                if let Some(prev) = past.filter(|_| past_start < start && (read || chapter_read)) {
                    match parser::unexplained_gap(tokens, prev.end, found.start) {
                        // "Turn to John 3:16, not John 3:17": the second was set aside.
                        Some(Between::Refused)
                            if refusal_stands(
                                (text, &self.sentence_before(text, prev.start)),
                                tokens,
                                found.end,
                            ) =>
                        {
                            for dropped in results.drain(start..) {
                                self.recent_detections.retain(|verse| *verse != dropped.verse_ref);
                            }
                            self.pending_chapter = chapter_before;
                            self.anchor = None;
                        }
                        Some(between) if read => {
                            let hedged = between == Between::Hedged;
                            let upto = if hedged { results.len() } else { start };
                            for earlier in &mut results[past_start..upto] {
                                earlier.confidence = earlier.confidence.min(GUESS);
                            }
                        }
                        _ => {}
                    }
                }
                start
            };
            past = Some(found);
        }
        accepted
    }

    /// "Our text is First", with "Corinthians" still to come.
    fn hold_ordinal(&mut self, tokens: &[Token<'_>], text: &str, held: bool, now: Instant) {
        let Some(token) = tokens
            .iter()
            .rev()
            .find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
        else {
            return;
        };
        let before = text[..token.start].trim_end();
        if let Some(number) = parser::ordinal(&text[token.start..token.end]) {
            if before.is_empty()
                || scripture_cue(before)
                || (held
                    && (before.eq_ignore_ascii_case("actually make it")
                        || before.eq_ignore_ascii_case("i mean")))
            {
                self.pending_ordinal = Some((number, now, Some(false)));
            }
        }
        // "the first epistle of" then "John 1:9", or "1ˢᵗ" then "John 1:9".
        let end = tokens.iter().rposition(|token| !matches!(token.kind, Kind::Comma | Kind::Stop));
        if let Some(number) = end.and_then(|end| trailing_epistle(tokens, end + 1, text)) {
            self.pending_ordinal = Some((number, now, Some(true)));
        } else if end.is_some_and(|end| trailing_unnumbered(tokens, end + 1)) {
            // 0 holds "the letter of" with no number: it can't be the Gospel.
            self.pending_ordinal = Some((0, now, Some(true)));
        }
    }

    /// "in the Gospel of John chapter 3" then "and in his first letter chapter
    /// 4 verse 8": the chapter is in an epistle, not the Gospel. A letter with
    /// no number could be any of three, so the Gospel stops being the anchor.
    /// "In this letter, verse 4" after 1 Corinthians still means that letter.
    fn letter_continues_john(&mut self, tokens: &[Token<'_>]) {
        let Some(anchor) = self.anchor.as_mut() else {
            return;
        };
        let Some(at) = tokens.iter().position(letter_word) else {
            return;
        };
        let ordinal = at.checked_sub(1).and_then(|before| match tokens[before].kind {
            Kind::Ordinal(number) => Some(number),
            Kind::Word(word) => parser::ordinal(word),
            _ => None,
        });
        let epistle = ordinal
            .filter(|number| (1..=3).contains(number))
            .and_then(|number| BOOKS.iter().find(|book| book.number == 61 + number));
        // "Paul in his first letter" or "my first letter" is not John's letter.
        let first = at.saturating_sub(4);
        let owner = tokens[first..at.saturating_sub(usize::from(ordinal.is_some()))]
            .iter()
            .any(|token| !is_johns_letter_word(token));
        if owner && anchor.book.number == 43 {
            self.anchor = None;
            return;
        }
        match epistle {
            Some(info) if anchor.book.number == 43 => {
                anchor.book = Book { number: info.number, name: info.name, edits: 0 };
            }
            // "his first letter" after Romans is another book's letter.
            Some(_) => self.anchor = None,
            None if anchor.book.number == 43 => self.anchor = None,
            None => {}
        }
    }

    fn continue_reference(
        &mut self,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Some(anchor) = self.anchor else {
            return false;
        };
        let tokens = &tokens[..tokens
            .iter()
            .position(|token| token.kind == Kind::Stop)
            .map_or(tokens.len(), |stop| stop + 1)];
        // "verse 5 of Romans 8" or "verse 5 of the next chapter" is about
        // somewhere else, not the chapter we're in.
        if tokens
            .windows(2)
            .any(|pair| pair[0].is_number() && pair[1].is_word("of"))
        {
            return false;
        }
        let mut bare = false;
        // "to verse 4" after a verse widens it to a range. Read as a marker it
        // would queue verse 4 alone, so it never gets that far.
        let ranging = matches!(anchor.phase, Phase::Confirmed(_))
            && parser::range_lead(tokens).is_some();
        if ranging && (0..tokens.len()).any(|index| song_talk(tokens, index)) {
            return false;
        }
        let marker = tokens
            .iter()
            .take(10)
            .position(|token| parser::chapter_word(token) || parser::verse_word(token))
            .filter(|_| !ranging);
        let address = if let Some(index) = marker {
            if (0..tokens.len()).any(|index| song_talk(tokens, index))
                || parser::verse_talk(&tokens[index..])
            {
                return false;
            }
            let after_marker = &tokens[index..];
            if parser::verse_word(&after_marker[0])
                && after_marker[1..]
                    .iter()
                    .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop))
                && !tokens[0].is_number()
                && !index
                    .checked_sub(1)
                    .is_some_and(|before| tokens[before].is_any(VERSE_DETERMINERS))
            {
                if let Some(chapter) = anchor.phase.chapter() {
                    self.remember(anchor.book, Phase::VerseValue(chapter), now);
                    return true;
                }
            }
            // After "verse" the leading number is the verse, as in "John 3 verse" / "16 and
            // verse 18"; before a chapter it may be the chapter.
            let leads = tokens[0].is_number() && !matches!(anchor.phase, Phase::Confirmed(_));
            if leads && matches!(anchor.phase, Phase::VerseValue(_)) {
                parser::bare_verse(tokens, true)
            } else {
                let start = if leads { 0 } else { index };
                parser::parse_tail(&tokens[start..], anchor.book.number == 19)
            }
        } else {
            match anchor.phase {
                Phase::Book => parser::parse_tail(tokens, anchor.book.number == 19)
                    .filter(|address| !matches!(address, Address::Chapter { at_end: false, .. })),
                Phase::Chapter(_) => {
                    bare = true;
                    // "Romans 8" then "28 and we know that" runs on after the verse.
                    parser::bare_verse(tokens, false).or_else(|| {
                        tokens
                            .get(1)
                            .is_some_and(|next| next.is_word("and"))
                            .then(|| parser::bare_verse(tokens, true))
                            .flatten()
                    })
                }
                Phase::VerseValue(_) => parser::bare_verse(tokens, true),
                Phase::Confirmed(chapter) => {
                    return self.fix_verse(&anchor, chapter, tokens, text, now, results)
                        || self.extend_range(anchor.book, chapter, tokens, text, now, results)
                        || self.add_verse(&anchor, chapter, tokens, text, now, results);
                }
            }
        };
        let full = matches!(address, Some(Address::Verse { chapter: Some(_), .. }));
        if (anchor.loose || anchor.strict) && !full
            || anchor.strict && !tokens.first().is_some_and(parser::chapter_word)
        {
            return false;
        }
        let drifted = matches!(address, Some(Address::Verse { chapter: None, first, .. })
            if self.drifted_from(&anchor, first));
        let before = results.len();
        // "please turn to Isaiah" then "chapter 55" is said in full, but a
        // bare "55" could still be anything.
        let show_chapter = anchor.called && anchor.phase == Phase::Book && marker.is_some();
        // "we read Romans" then "8:28 last week" reads as the whole sentence does.
        let back = points_back(self.carry.before(), text, true);
        let offer = show_chapter.then_some(if back { GUESS } else { SURE_CHAPTER });
        let accepted = address.is_some_and(|address| {
            self.accept(anchor.book, address, text, now, offer, results)
        });
        let counted = marker.is_none()
            && anchor.phase == Phase::Book
            && parser::counts_plural(tokens);
        if bare || anchor.loose || drifted || counted || back {
            // A lone number after "John 3" is probably a verse, but it could
            // be anything, so it shows as a card and doesn't queue. So does
            // "3:16" after a bare "John", which could be a time.
            for found in &mut results[before..] {
                found.confidence = found.confidence.min(GUESS);
            }
        }
        accepted
    }

    /// A bare "verse N" after talk that named no reference only queues as a
    /// small step on from the last verse read. Anything else is a card.
    fn drifted_from(&self, anchor: &Anchor, number: i32) -> bool {
        match anchor.gap {
            Gap::Clear => return false,
            Gap::Stood => return true,
            Gap::Talk => {}
        }
        let Phase::Confirmed(chapter) = anchor.phase else {
            return matches!(anchor.phase, Phase::Chapter(_));
        };
        let last = self
            .recent_detections
            .front()
            .filter(|verse| verse.book_number == anchor.book.number && verse.chapter == chapter)
            .map(|verse| verse.verse_end.unwrap_or(verse.verse_start));
        !last.is_some_and(|last| number > last && number <= last + MAX_STEP)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "one call site in each of two loops; a struct would only rename them"
    )]
    #[allow(clippy::too_many_lines)] // one pass over the mention keeps the cost flat
    fn named_reference(
        &mut self,
        found: &BookMatch,
        tokens: &[Token<'_>],
        until: usize,
        text: &str,
        cue: bool,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let tail = token_span(tokens, found.end, until);
        // "Saint John's gospel chapter three verse sixteen": the book's own name for itself.
        let tail = match tail {
            [lead, rest @ ..]
                if lead.is_any(&["gospel", "letter", "epistle"])
                    && rest.first().is_some_and(parser::chapter_word)
                    && text[found.end..lead.start].starts_with(['\'', '\u{2019}']) =>
                rest,
            _ => tail,
        };
        let before = prefix_before(tokens, Some(found));
        let said_chapter = parser::chapter_before(before, text);
        let said_verse = parser::verse_before(before);
        // "Turn to Luke 15," then "I mean Luke 16.": the fix names the chapter that replaces it.
        let fixes = self.anchor.is_some_and(|anchor| {
            anchor.book.number == found.book_number && matches!(anchor.phase, Phase::Chapter(_))
        }) && corrects(tokens, 0, found.start);
        let cue = cue || fixes || said_chapter.is_some() || said_verse.is_some();
        // "John chapter three" says it's the book, not the man. It still
        // waits for a verse rather than showing the chapter.
        let licensed = cue
            || tail
                .iter()
                .find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
                .is_some_and(parser::chapter_word);
        if !licensed && name_or_age(&text[..found.start], found.book_number, tail) {
            let ends = tail.iter().all(|token| matches!(token.kind, Kind::Comma | Kind::Stop))
                && tail.iter().any(|token| token.kind == Kind::Stop);
            if ends && after_person_title(&text[..found.start]) {
                self.remember_name(Book::from(found), now);
            }
            return false;
        }
        let book = Book::from(found);
        let mention = &text[found.start..found.end];
        let abbreviated = !licensed && super::books::is_abbreviation(book.number, mention);
        let sung = self.song_talk_at.is_some_and(|at| now.duration_since(at) < ORDINAL_TIMEOUT)
            || self.first_song_talk.is_some_and(|first| first < before.len());
        let sentence_cap = sentence_capital(book.number, mention, &text[..found.start]);
        // "mic 1 2" is a microphone and "Dan 3 16" a phone extension, so a
        // short form with no cue is a card at most, and nothing in lowercase.
        if plain_word_is_talk(book.number, mention, (licensed, cue, sentence_cap), (tail, sung))
            || (abbreviated && mention.starts_with(char::is_lowercase))
        {
            return false;
        }
        // A sentence capital says nothing about the book, but "Numbers 6 24
        // says the Lord bless you" is real, so it's a card, not a drop.
        let common = match book.number {
            22 => mention.eq_ignore_ascii_case("song"),
            66 => mention.eq_ignore_ascii_case("revelation"),
            _ => super::books::is_ambiguous_book(book.number),
        };
        // A one-chapter book needs no chapter, so a near miss like "June 3"
        // would be a whole reference. Only take one after a cue.
        let single = verse_limit(book.number, 2).is_none();
        // "Mathew 6:33" is Whisper's spelling of the book when a verse follows, but only a card.
        let misheard = book.edits != 0 && common && !single && !licensed;
        let verse_follows = verse_said(tail) || pair_said(tail);
        if book.edits != 0 && (common || single) && !licensed && !(misheard && verse_follows) {
            return false;
        }
        let last = until == text.len();
        let (parsed, doubt) = parser::parse_book_tail_doubt(tail, book.number == 19, last)
            .map_or((None, false), |(address, doubt)| (Some(address), doubt));
        let address = match (parsed, said_chapter) {
            (Some(Address::Verse { chapter: None, first, end, also }), Some(number)) => {
                Address::Verse { chapter: Some(number), first, end, also }
            }
            (Some(Address::Book) | None, Some(number)) => Address::Chapter {
                number,
                awaiting_verse: false,
                at_end: true,
                paused: true,
                talk: Talk::No,
            },
            (Some(Address::Chapter { number, .. }), None) if said_verse.is_some() => {
                Address::Verse {
                    chapter: Some(number),
                    first: said_verse.unwrap_or_default(),
                    end: None,
                    also: Also::NONE,
                }
            }
            (Some(address), _) => address,
            (None, None) => {
                self.remember_name(book, now);
                return false;
            }
        };
        // "Romans 828" and "John 316": the transcriber ran the chapter and verse together.
        let run_together = match address {
            Address::Chapter { number, awaiting_verse: false, .. } => {
                split_digits(book.number, number, tail, text)
            }
            _ => None,
        };
        let address = run_together.map_or(address, |(chapter, first)| Address::Verse {
            chapter: Some(chapter),
            first,
            end: None,
            also: Also::NONE,
        });
        if !licensed && common {
            match address {
                // "John" on its own, then "3:16" in the next fragment.
                Address::Book
                    if text[..found.start].trim().is_empty()
                        && tail
                            .iter()
                            .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop)) =>
                {
                    self.remember(book, Phase::Book, now);
                    if let Some(anchor) = &mut self.anchor {
                        anchor.loose = true;
                    }
                    return false;
                }
                Address::Book => return false,
                Address::Verse { chapter: None, .. }
                    if self.chapter_of(book).is_none() => return false,
                _ => {}
            }
        }
        let show_chapter = (cue || written_ordinal(mention)) && found.distance == 0;
        let end = tail.last().map_or(found.end, |token| token.end).min(found.end + 65);
        let snippet = &text[found.start..floor_char_boundary(text, end)];
        // "Jude 3 weeks ago" is talk, and only the number says it's a verse,
        // so without a cue it's a card the operator chooses, never queued.
        let before = parser::with_carry(&text[..found.start], self.carry.before());
        let looking_back = points_back(&before, &text[found.end..], true);
        let other = looking_back
            || misheard
            || abbreviated
            || (sentence_cap && !licensed && !has_colon_form(tail))
            || (!licensed && name_talk(book.number, &text[..found.start], tail))
            || single && !cue && matches!(address, Address::Chapter { .. })
            || parser::counts_plural(tail)
            || run_together.is_some()
            // "John 3 16, 17 and 19" may be counting. A colon or "verses" says it's a list.
            || matches!(address, Address::Verse { end, also, .. }
                    if also.len() > 1 || end.is_some() && also.len() == 1)
                && !has_colon_form(tail)
                && !tail.iter().any(parser::verse_word)
            // "X, not Y" keeps X only as an order that Y ends, and never when Y is X.
            || parser::refused_number(tail, book.number == 19)
                .is_some_and(|(at, same)| same || !refusal_stands((text, &*before), tokens, at));
        // A fix said after it that can't be read: neither is sure.
        let guess = other || doubt;
        let called = show_chapter && address == Address::Book;
        // "Romans 9 wrestles with" opens the sentence, so the plural is a verb. Later in
        // one, as in "Paul wrote Romans 2 letters home", it counts.
        let alone = !last_sentence(&before).chars().any(char::is_alphanumeric);
        let address = match address {
            Address::Chapter { number, awaiting_verse, at_end, paused, talk: Talk::Loose }
                if !alone && parser::plural_after_number(tail) =>
            {
                Address::Chapter { number, awaiting_verse, at_end, paused, talk: Talk::No }
            }
            other => other,
        };
        let offer_chapter = match address {
            // A misheard name needs "chapter" or a call before the chapter is offered.
            Address::Chapter { at_end, paused, talk, .. } if found.distance == 0 || licensed => {
                let whole = ends_on_phrase(&before, WHOLE_CHAPTER);
                // "Pastor John, 5 minutes" and "Acts of kindness, 4 families": a name or a
                // word needs "chapter" or a cue before its number counts.
                let named = common || NAME_BOOKS.contains(&book.number);
                let called = self.anchor.is_some_and(|anchor| {
                    anchor.called && anchor.phase == Phase::Book && anchor.book.number == book.number
                });
                let ordered = reading_order(&before);
                // "Psalm 90, a prayer of Moses" names the chapter as surely as "Psalm 90." does,
                // and so does a short lead in before it: "Night watch, Psalm 134."
                let mut title = tail.iter().skip_while(|token| token.kind != Kind::Comma).skip(1);
                let titled = paused
                    && talk == Talk::Clear
                    && title.all(|token| token.kind != Kind::Comma);
                let heading = !named && short_lead(last_sentence(&before));
                // "Isaiah 40, thirty one verses." counts the verses about to be read.
                let counted = paused && verse_count(tail);
                let titled = titled || counted;
                let asked = whole
                    || (at_end || titled) && (alone || heading || called || ordered || counted);
                // With nothing asking for it, a word or a name needs its capital ("our job 1
                // is the children" is not Job), and "Song 5" is a song.
                let as_book = !named
                    || mention.starts_with(char::is_uppercase)
                        && !(book.number == 22 && mention.eq_ignore_ascii_case("song"));
                // "Job 38 is where God answers" talks about the chapter, so it's at most a card.
                // Loose talk after a word or a name needs "in" before it: "In John 17 Jesus
                // prays" but not "Mark 3 Sarah wants to know".
                let framed = before.trim_end().rsplit(' ').next().is_some_and(|word| {
                    word.eq_ignore_ascii_case("in")
                });
                let given = named || GIVEN_NAMES.contains(&book.number);
                let talked = !abbreviated
                    && as_book
                    && match talk {
                        Talk::No => false,
                        Talk::Loose => framed || !given,
                        Talk::Clear => true,
                    };
                // "Revelation 21." said as the whole fragment points at the chapter. A name
                // ("Daniel 2.") gets a card, and "Mark, 10." with its comma stays quiet.
                let bare = alone
                    && as_book
                    && last
                    && paused
                    && !abbreviated
                    && tail.first().is_some_and(Token::is_number)
                    && tail.iter().all(|token| token.is_number() || token.kind == Kind::Stop);
                let name = NAME_BOOKS.contains(&book.number) && !(licensed || whole || ordered);
                let open = licensed || whole || ordered || talked || bare;
                // A child's name opens the sentence ("Jonah 2 goals", "Little Isaiah 3 is in"),
                // where the book after a word in lowercase is said mid-sentence.
                let mid = before.trim_end().rsplit(' ').next().is_some_and(|word| {
                    word.starts_with(char::is_lowercase) && word.ends_with(char::is_alphabetic)
                });
                let loose_name = given && talk == Talk::Loose && !mid;
                (open || written_ordinal(mention) || !named && !abbreviated && !loose_name).then_some(
                    if asked && !guess && !((bare || titled) && name) && found.distance == 0 {
                        SURE_CHAPTER
                    } else {
                        GUESS
                    },
                )
            }
            _ => None,
        };
        let start = results.len();
        let accepted = self.accept(book, address, snippet, now, offer_chapter, results);
        if let Some(anchor) = &mut self.anchor {
            anchor.called |= called;
            // "last week we read from Romans" then "8:28": the numbers can only be a card.
            anchor.loose |= looking_back && address == Address::Book && accepted;
            anchor.back = looking_back;
        }
        let chapter = results.get(start).map(|found| found.verse_ref.chapter);
        for found in results[start..].iter_mut().filter(|_| guess) {
            found.confidence = found.confidence.min(GUESS);
        }
        // "Romans 8:28, um, verse 38": the first stays the card it is, and the verse said after
        // the pause is the one asked for, as it is when the fragments come apart.
        if doubt && !other {
            let second = chapter.zip(parser::verse_after_pause(tail, book.number == 19));
            if let Some((chapter, first)) = second {
                let chapter = Some(chapter);
                let address = Address::Verse { chapter, first, end: None, also: Also::NONE };
                self.accept(book, address, snippet, now, None, results);
            }
        }
        accepted
    }

    /// What was said before `start`, with the open sentence of the fragments before it.
    fn sentence_before(&self, text: &str, start: usize) -> String {
        parser::with_carry(&text[..start], self.carry.before()).into_owned()
    }

    /// "John 3:16", then "sorry" and "3:17" in later fragments: the number
    /// replaces the verse. The first one is already out, so this shows as a
    /// card, unless the fix ends on its number.
    fn fix_verse(
        &mut self,
        anchor: &Anchor,
        chapter: i32,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let marker = parser::after_correction(tokens);
        let rest = match marker {
            Some([]) => {
                if let Some(held) = self.anchor.as_mut() {
                    held.fixing = true;
                }
                return true;
            }
            Some(rest) => rest,
            None if anchor.fixing => parser::skip_its(tokens),
            None => tokens,
        };
        // "Not 3:16, 3:18" and "no be 3:16, na 3:18" turn the verse just read down and say the
        // right one. A refusal with nothing after it sends nothing.
        let last = self.recent_detections.front().filter(|v| v.book_number == anchor.book.number);
        let refused = last.and_then(|verse| {
            parser::after_refusal(rest, anchor.book.number == 19, (chapter, verse.verse_start))
        });
        if marker.is_none() && !anchor.fixing && refused.is_none() {
            return false;
        }
        let rest = refused.unwrap_or(rest);
        if refused.is_some() && rest.is_empty() {
            return true;
        }
        // "sorry, it's 11 30 already" says the time, not a verse.
        if parser::reads_as_time(rest, parser::says_its(tokens), Some(chapter)) {
            return true;
        }
        let address = match parser::parse_address(rest, anchor.book.number == 19) {
            Some(address @ Address::Verse { .. }) => Some(address),
            _ => parser::bare_verse(rest, false),
        };
        let Some(Address::Verse { chapter: said, first, end, .. }) = address else {
            return false;
        };
        // A bare pair after "it's" is a time, as in one fragment.
        if parser::says_its(tokens) && said.is_some_and(|said| said != chapter)
            && parser::bare_pair(rest)
        {
            return true;
        }
        let chapter = Some(said.unwrap_or(chapter));
        let address = Address::Verse { chapter, first, end, also: Also::NONE };
        let before = results.len();
        let accepted = self.accept(anchor.book, address, text, now, None, results);
        // A fix that ends on its number ("no, I mean 4 32") is a plain call, as
        // it is for hymns. "No, 17 people came" goes on after it, so it is a card, and so
        // is a fix to a verse turned down ("We won't read Romans 8:28," / "sorry, 8:29").
        let last = rest.iter().rev().find(|token| !parser::pause(token));
        let plain = (marker.is_some() || refused.is_some())
            && last.is_some_and(Token::is_number)
            && !anchor.back;
        for found in results[before..].iter_mut().filter(|_| !plain) {
            found.confidence = found.confidence.min(GUESS);
        }
        accepted
    }

    /// "John 3:16" then "and 17" in the next fragment is the next verse. It
    /// shows as a card, since "and 17 people" could follow.
    fn add_verse(
        &mut self,
        anchor: &Anchor,
        chapter: i32,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let [word, rest @ ..] = tokens else {
            return false;
        };
        let Some(last) = self
            .recent_detections
            .front()
            .filter(|verse| verse.book_number == anchor.book.number && verse.chapter == chapter)
            .map(|verse| verse.verse_end.unwrap_or(verse.verse_start))
        else {
            return false;
        };
        if !word.is_word("and") || anchor.gap != Gap::Clear {
            return false;
        }
        let Some(Address::Verse { first, end: None, .. }) =
            parser::bare_verse(rest, false).filter(|address| {
                !matches!(address, Address::Verse { also, .. } if !also.is_empty())
            })
        else {
            return false;
        };
        if first <= last || first > last + 10 {
            return false;
        }
        let address = Address::Verse { chapter: Some(chapter), first, end: None, also: Also::NONE };
        let before = results.len();
        let accepted = self.accept(anchor.book, address, text, now, None, results);
        for found in &mut results[before..] {
            found.confidence = found.confidence.min(GUESS);
        }
        accepted
    }

    /// "Romans 8:28" then "through 30" widens the last verse to a range. It
    /// shows as a card, since the first verse may already be on screen.
    fn extend_range(
        &mut self,
        book: Book,
        chapter: i32,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Some(last) = self
            .recent_detections
            .front()
            .filter(|verse| verse.book_number == book.number && verse.chapter == chapter)
        else {
            return false;
        };
        let first = last.verse_start;
        let Some((skip, said_verse)) = parser::range_lead(tokens) else {
            return false;
        };
        // After "verse" the number is plain talk's to lose, so it may run on.
        let Some(Address::Verse {
            first: end,
            end: None,
            also: Also::NONE,
            ..
        }) = parser::bare_verse(&tokens[skip..], said_verse)
        else {
            return false;
        };
        let limit = verse_limit(book.number, chapter).unwrap_or(0);
        if end <= last.verse_end.unwrap_or(first) || end > limit {
            return false;
        }
        let verse = reference(book, chapter, first, Some(end));
        self.remember(book, Phase::Confirmed(chapter), now);
        self.recent_detections.push_front(verse.clone());
        self.recent_detections.truncate(5);
        results.push(detection(verse, GUESS, text.to_owned(), false));
        true
    }

    /// Keeps a book said with no numbers for "Chapter 4, verse 6." said next. A chapter
    /// already open, or the same book asked for, is kept instead.
    fn remember_name(&mut self, book: Book, now: Instant) {
        if self.anchor.is_some_and(|anchor| {
            anchor.phase != Phase::Book || anchor.book.number == book.number
        }) {
            return;
        }
        self.remember(book, Phase::Book, now);
        if let Some(anchor) = &mut self.anchor {
            anchor.strict = true;
        }
    }

    fn chapter_of(&self, book: Book) -> Option<i32> {
        self.anchor
            .filter(|anchor| anchor.book.number == book.number)
            .and_then(|anchor| anchor.phase.chapter())
    }

    fn remember(&mut self, book: Book, phase: Phase, at: Instant) {
        self.anchor = Some(Anchor {
            book,
            phase,
            at,
            called: false,
            loose: false,
            gap: Gap::Clear,
            fixing: false,
            back: false,
            strict: false,
        });
    }

    fn accept(
        &mut self,
        book: Book,
        address: Address,
        text: &str,
        now: Instant,
        offer_chapter: Option<f64>,
        results: &mut Vec<Detection>,
    ) -> bool {
        match address {
            Address::Book => self.remember(book, Phase::Book, now),
            Address::Chapter {
                number,
                awaiting_verse,
                at_end,
                paused,
                talk,
            } => {
                if verse_limit(book.number, number).is_none() {
                    // "Jude 24" names a verse, since Jude has one chapter.
                    let single = verse_limit(book.number, 2).is_none();
                    return single
                        && !awaiting_verse
                        && self.accept(
                            book,
                            Address::Verse {
                                chapter: Some(1),
                                first: number,
                                end: None,
                                also: Also::NONE,
                            },
                            text,
                            now,
                            None,
                            results,
                        );
                }
                if !awaiting_verse
                    && self.anchor.is_some_and(|anchor| {
                        anchor.book.number == book.number
                            && anchor.phase == Phase::Confirmed(number)
                    })
                {
                    return true;
                }
                self.remember(
                    book,
                    if awaiting_verse {
                        Phase::VerseValue(number)
                    } else {
                        Phase::Chapter(number)
                    },
                    now,
                );
                let placed = (at_end || paused || talk != Talk::No) && !awaiting_verse;
                if let Some(confidence) = offer_chapter.filter(|_| placed) {
                    let chapter = reference(book, number, 1, None);
                    let found = detection(chapter, confidence, text.to_owned(), true);
                    self.pending_chapter = Some((found, now));
                }
            }
            Address::Verse {
                chapter,
                first,
                end,
                also,
            } => {
                // A verse said with no chapter is only safe to place in a
                // book that has one chapter. Elsewhere, wait for the chapter.
                let single = verse_limit(book.number, 2).is_none();
                let Some(chapter) = chapter
                    .or_else(|| self.chapter_of(book))
                    .or(single.then_some(1))
                else {
                    self.remember(book, Phase::Book, now);
                    return true;
                };
                let Some(limit) = verse_limit(book.number, chapter) else {
                    return false;
                };
                if !(1..=limit).contains(&first) {
                    return false;
                }
                // "Psalm 23 verses 1 to 10" asks for the rest of the psalm.
                let end = end
                    .filter(|&end| end <= LONGEST_CHAPTER)
                    .map(|end| end.min(limit))
                    .filter(|&end| end >= first);
                let verse = reference(book, chapter, first, end);
                let repeated = self.anchor.is_some_and(|anchor| {
                    anchor.phase == Phase::Confirmed(chapter)
                        && now.duration_since(anchor.at) < REPEAT_WINDOW
                        && self.recent_detections.front() == Some(&verse)
                });
                if !repeated {
                    self.emit(verse, book.edits, text, results);
                }
                // "and 6:23" moves on to that chapter, so a verse said next is read there.
                let mut last = chapter;
                for (said, verse) in also.iter() {
                    let other = said.unwrap_or(chapter);
                    let fits = verse_limit(book.number, other).is_some_and(|top| verse <= top);
                    if verse >= 1 && fits && (other, verse) != (chapter, first) {
                        self.emit(reference(book, other, verse, None), book.edits, text, results);
                        last = other;
                    }
                }
                self.remember(book, Phase::Confirmed(last), now);
            }
        }
        true
    }

    fn emit(&mut self, verse: VerseRef, edits: usize, text: &str, results: &mut Vec<Detection>) {
        if self.recent_detections.front() != Some(&verse) {
            if self.recent_detections.len() == 5 {
                self.recent_detections.pop_back();
            }
            self.recent_detections.push_front(verse.clone());
        }
        let confidence = match edits {
            0 => 1.0,
            1 => CONFIDENCE_FUZZY_D1,
            2 => 0.78,
            _ => 0.70,
        };
        results.push(detection(verse, confidence, text.to_owned(), false));
    }
}

/// The translation a phrase asks for ("in the NIV", "KJV"), if any.
pub(crate) fn translation_command(text: &str) -> Option<String> {
    let lower = text.to_lowercase();

    // Full phrases first, since they're more reliable.
    for (pattern, abbrev) in TRANSLATION_COMMANDS {
        if lower.contains(pattern) {
            log::info!("[DET-DIRECT] Translation command detected: {abbrev}");
            return Some(abbrev.to_string());
        }
    }

    let words = lower
        .split_whitespace()
        .map(|word| word.trim_matches(|ch: char| !ch.is_alphanumeric()));
    for word in words {
        let matched = match word {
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

/// The last number of "12 1, 2" when "Corinthians" (or "Corinth") may follow:
/// it could be the book's, so the range waits for the next fragment.
fn ends_on_book_number(tokens: &[Token<'_>]) -> Option<i32> {
    let starts_a_book = |token: &Token<'_>| {
        matches!(token.kind, Kind::Word(word) if word.len() >= 3
            && BOOKS.iter().any(|book| {
                book.name.starts_with(|ch: char| ch.is_ascii_digit())
                    && book.name[2..].to_ascii_lowercase().starts_with(&word.to_ascii_lowercase())
            }))
    };
    let end = tokens.len() - usize::from(tokens.last().is_some_and(starts_a_book));
    let [.., first, comma, last] = &tokens[..end] else {
        return None;
    };
    let number = parser::only_number(std::slice::from_ref(last))?;
    (first.is_number() && comma.kind == Kind::Comma && (1..=3).contains(&number)).then_some(number)
}

/// "song 3, verse 2" and "ushers numbers 1, 2 and 3" are talk. Said in
/// lowercase these words are the books only after a cue or in the
/// "Numbers 6:24" form, and never after singing. A sentence capital doesn't
/// count as a cue, but it isn't talk either: the caller makes it a card.
fn plain_word_is_talk(
    book: i32,
    mention: &str,
    (licensed, cue, sentence_cap): (bool, bool, bool),
    (tail, sung): (&[Token<'_>], bool),
) -> bool {
    let plain = match book {
        22 => mention.eq_ignore_ascii_case("song") || mention == "songs",
        4 => mention.eq_ignore_ascii_case("numbers") && mention.starts_with(char::is_lowercase),
        _ => false,
    };
    let no_cue = !(licensed || has_colon_form(tail) || sentence_cap);
    plain && (no_cue || (book == 22 && sung && !cue))
}

/// "Numbers" or a bare "Song" capitalised at the start of a sentence.
fn sentence_capital(book: i32, mention: &str, before: &str) -> bool {
    let named = match book {
        22 => mention.eq_ignore_ascii_case("song") || mention.eq_ignore_ascii_case("songs"),
        4 => mention.eq_ignore_ascii_case("numbers"),
        _ => false,
    };
    named
        && mention.starts_with(char::is_uppercase)
        && before
            .trim_end()
            .chars()
            .next_back()
            .is_none_or(|ch| matches!(ch, '.' | '?' | '!' | ':'))
}

/// A mention that starts with a digit ordinal, like "1st John".
fn written_ordinal(mention: &str) -> bool {
    mention.split([' ', '-']).next().is_some_and(|prefix| {
        prefix.as_bytes().first().is_some_and(u8::is_ascii_digit)
            && parser::ordinal(prefix).is_some()
    })
}

/// "John, 7:30 works for me" is a name, a comma and a time.
fn name_then_time(book: i32, tail: &[Token<'_>]) -> bool {
    NAME_BOOKS.contains(&book)
        && matches!(tail, [comma, next, ..] if comma.kind == Kind::Comma && next.is_number())
}

/// "Pastor Mark" is a person, and "Jude, 25 today" is an age.
fn name_or_age(before: &str, book: i32, tail: &[Token<'_>]) -> bool {
    after_person_title(before) || age_talk(book, tail)
}

/// "Happy birthday to Jude, 25 today" is an age, and "Jude 25 this year" a
/// span of time, not Jude 25.
fn age_talk(book: i32, tail: &[Token<'_>]) -> bool {
    if verse_limit(book, 2).is_some() {
        return false;
    }
    let mut words = tail.iter().skip_while(|token| token.kind == Kind::Comma);
    words.next().is_some_and(Token::is_number)
        && words.next().is_some_and(|word| {
            word.is_any(&["today", "year", "years", "old"]) || word.is_word("this")
                && words.next().is_some_and(|next| next.is_word("year"))
        })
}

/// "6:24" or "six colon twenty four" straight after the name.
fn has_colon_form(tail: &[Token<'_>]) -> bool {
    let mut words = tail.iter().skip_while(|token| token.kind == Kind::Comma);
    words.next().is_some_and(Token::is_number)
        && words.next().is_some_and(|token| token.kind == Kind::Colon || token.is_word("colon"))
}

/// "6:33" right after the name, with minutes no clock would give: "6:30" may be a time.
fn verse_said(tail: &[Token<'_>]) -> bool {
    matches!(tail, [chapter, colon, verse, ..]
        if chapter.is_number()
            && colon.kind == Kind::Colon
            && matches!(verse.kind, Kind::Number(minutes) if minutes % 5 != 0))
}

/// A count of verses ends the sentence: "Psalm 1, blessed is the man, six verses."
fn verse_count(tail: &[Token<'_>]) -> bool {
    let sentence = tail.iter().position(|token| token.kind == Kind::Stop).unwrap_or(tail.len());
    matches!(&tail[..sentence], [.., count, verses] if count.is_number() && verses.is_word("verses"))
}

/// A few words and a comma or colon before the book, as a heading: "Night watch,".
fn short_lead(sentence: &str) -> bool {
    let lead = sentence.trim_end();
    lead.ends_with([',', ':'])
        && lead.split_whitespace().count() <= 4
        && !lead.chars().any(|letter| letter.is_ascii_digit())
}

/// "Mathew 18 20." ends on two numbers, as a chapter and verse do, and is not a time.
fn pair_said(tail: &[Token<'_>]) -> bool {
    let comma = usize::from(tail.get(1).is_some_and(|token| token.kind == Kind::Comma));
    let (Some(Kind::Number(chapter)), Some(Kind::Number(verse))) =
        (tail.first().map(|token| token.kind), tail.get(1 + comma).map(|token| token.kind))
    else {
        return false;
    };
    tail.get(2 + comma).is_none_or(|token| token.kind == Kind::Stop)
        && !parser::clock_like(chapter, verse)
}

/// A first-name book that is a person: "John, 7:30 works for me" or "tell John".
fn name_talk(book: i32, before: &str, tail: &[Token<'_>]) -> bool {
    name_then_time(book, tail) || after_person_verb(book, before)
}

/// "Tell John nine thirty" names a person, so it is a card at most.
fn after_person_verb(book: i32, before: &str) -> bool {
    const VERBS: &[&str] = &[
        "tell", "told", "meet", "met", "ask", "asked", "call", "called", "see", "saw", "thank",
    ];
    NAME_BOOKS.contains(&book)
        && before
            .split_whitespace()
            .next_back()
            .is_some_and(|word| VERBS.iter().any(|verb| word.eq_ignore_ascii_case(verb)))
}

/// "Pastor Mark" is a person. "My brother, Romans 5 8" is an address, so a
/// comma after the title ends it.
fn after_person_title(before: &str) -> bool {
    before
        .split_whitespace()
        .next_back()
        .filter(|word| !word.ends_with([',', '.', ';']))
        .map(|word| word.trim_matches(|ch: char| !ch.is_alphanumeric()))
        .is_some_and(|word| PERSON_TITLES.iter().any(|title| word.eq_ignore_ascii_case(title)))
}

/// Words that say the next thing read out is scripture.
const READING_WORDS: &[&str] = &[
    "text", "reading", "read", "bible", "bibles", "scripture", "scriptures", "passage", "lesson",
    "turn", "open", "gospel",
];

/// The fragment ends on a cue like "turn with me to", so a book opening the
/// next one is called for. A bare "from" or "in" counts only in reading talk.
fn ends_on_cue(text: &str, tokens: &[Token<'_>]) -> bool {
    let Some(last) =
        tokens.iter().rev().find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
    else {
        return false;
    };
    let reading = || tokens.iter().any(|token| token.is_any(READING_WORDS));
    scripture_cue(text) || (last.is_any(&["from", "in", "to"]) && reading())
}

fn inside_a_match(matches: &[BookMatch], token: &Token<'_>) -> bool {
    matches.iter().any(|found| (found.start..found.end).contains(&token.start))
}

/// Whether the fragment ends on "instead", so the last name replaces the ones before it.
fn ends_instead(tokens: &[Token<'_>]) -> bool {
    tokens.last().is_some_and(|token| token.is_word("instead"))
        && parser::puts_off(tokens) == Some(parser::PutOff::Instead)
}

/// Whether `gap` between two names is a few words with no full stop.
fn said_on(gap: &[Token<'_>]) -> bool {
    gap.len() <= 4 && !gap.iter().any(|token| token.kind == Kind::Stop)
}

/// Whether Pidgin "na" stands for "it is": "na" is no Nahum, and Whisper capitalises it after a
/// full stop.
fn pidgin_na(text: &str, found: &BookMatch) -> bool {
    let name = &text[found.start..found.end];
    // "Turn to John 3:16. Nah, 3:18": "Nah" with a pause after it says no, and is no Nahum.
    // "Turn to Nah. 3:18" and "Read Nah 3:18" name the book: "nah" follows "to" or a call verb, or
    // the only thing after "Nah." is a chapter and verse.
    let book = || {
        text[..found.start].split_whitespace().next_back().is_some_and(|before| {
            before.eq_ignore_ascii_case("to")
                || parser::CALL_VERBS.iter().any(|verb| before.eq_ignore_ascii_case(verb))
        }) || text[found.end..].strip_prefix('.').is_some_and(|rest| {
            let rest = rest.trim();
            rest.contains(':') && rest.chars().all(|c| c.is_ascii_digit() || c == ':' || c == '-')
        })
    };
    name.eq_ignore_ascii_case("na")
        || name.eq_ignore_ascii_case("nah") && text[found.end..].starts_with([',', '.']) && !book()
}

/// Whether `gap`, said between an item's number and a book name, only turns that name down:
/// 1 for a bare "not", 2 when "no", "sorry" or Pidgin "no be" comes with it, else 0.
fn refusal_lead(gap: &[Token<'_>]) -> u8 {
    let words = || gap.iter().filter(|token| matches!(token.kind, Kind::Word(_)));
    let mut last = words().rev();
    let piece = last.next();
    let pidgin = piece.is_some_and(|token| token.is_word("be"))
        && last.next().is_some_and(|token| token.is_word("no"));
    let said = pidgin || piece.is_some_and(|token| token.is_word("not"));
    // "no" before "be" is the Pidgin refusal, so it only leads when no "be" follows it.
    let lead = |at: usize, token: &Token<'_>| {
        let next = words().nth(at + 1);
        token.is_word("not") || parser::leads_refusal(token, next) || pidgin && token.is_word("be")
            || pidgin && token.is_word("no")
    };
    if !said || !words().enumerate().all(|(at, token)| lead(at, token)) {
        return 0;
    }
    if pidgin || words().count() > 1 { 2 } else { 1 }
}

/// "sorry", "I mean" or "no," between two references takes back the first.
/// The longer phrases ("my bad", "pardon me") only count right before the
/// second reference, since "Read John 3:16. My bad, I skipped Romans 5:8"
/// is not a fix. Bare "meant" is talk here too.
fn corrects(tokens: &[Token<'_>], from: usize, to: usize) -> bool {
    let gap = token_span(tokens, from, to);
    // "John 3:16? No. John 3:17.": a lone "no" said before the next reference is the same fix as
    // "No, John 3:17".
    let mut words = gap.iter().filter(|t| matches!(t.kind, Kind::Word(_)));
    if words.next().is_some_and(|t| t.is_any(&["no", "nope"])) && words.next().is_none() {
        return true;
    }
    let mut index = 0;
    while index < gap.len() {
        let words = parser::correction_len(gap, index);
        if words == 0 {
            index += 1;
            continue;
        }
        let run = &gap[index..index + words];
        let tail = &gap[index + words..];
        // Pauses and "uh" are part of a marker run, so they say nothing here.
        let spoken = |token: &Token<'_>| {
            !matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash | Kind::Colon | Kind::Other)
                && !token
                    .is_any(&["oh", "uh", "um", "er", "ah", "hmm", "i'm", "it's", "it’s", "its"])
        };
        let plain = run.iter().enumerate().any(|(at, token)| {
            token.is_any(&["sorry", "rather", "correction"])
                || (token.is_word("mean") && at > 0 && run[at - 1].is_word("i"))
                || (token.is_any(&["no", "nah"])
                    && run.get(at + 1).is_some_and(|next| {
                        next.kind == Kind::Comma || next.is_word("wait")
                    }))
        });
        // Bare "meant" is talk, but the other words only count right before
        // the next reference, since "Read John 3:16. My bad, I skipped Romans
        // 5:8" is not a fix. "Pardon" is "pardon me" or a plea for quiet.
        let only_meant = run.iter().filter(|token| spoken(token)).all(|t| t.is_word("meant"));
        let phrase = !plain
            && !only_meant
            && tail.iter().all(|next| {
                !spoken(next)
                    || next.is_any(&["oh", "it's", "it’s", "its", "it", "is", "that", "was"])
            });
        if plain || phrase {
            return true;
        }
        // "Actually" corrects only when it leads straight to the next book.
        if run.iter().any(|token| token.is_word("actually"))
            && tail.iter().all(|next| !spoken(next) || next.is_any(ACTUALLY_LEADS))
        {
            return true;
        }
        index += words;
    }
    // "Actually" with no number after it is not a marker run, so look for it.
    gap.iter().enumerate().any(|(at, token)| {
        token.is_word("actually")
            && gap[at + 1..].iter().all(|next| {
                matches!(next.kind, Kind::Comma | Kind::Stop) || next.is_any(ACTUALLY_LEADS)
            })
    })
}

/// The words of the open sentence in `before`, last first, back to a present-time phrase that
/// starts a clause: "and today", "so this week", or one right after a number or a sentence
/// end. "Last week we read Romans 8 and today turn to John 3:16" is about today, but "Earlier
/// this week we read" and "like it was today, we read" are not.
pub(crate) fn since_now(before: &str) -> Vec<&str> {
    let raw: Vec<&str> = last_sentence(before).split_whitespace().rev().collect();
    let mut recent: Vec<&str> =
        raw.iter().map(|word| word.trim_matches(|ch: char| !ch.is_alphanumeric())).collect();
    let eq = |word: &str, options: &[&str]| options.iter().any(|o| word.eq_ignore_ascii_case(o));
    let now = (0..recent.len()).find(|&at| {
        let start = match recent[at] {
            word if eq(word, &["today", "tonight"]) => at,
            word if eq(word, &["morning", "evening", "week"])
                && recent.get(at + 1).is_some_and(|prev| eq(prev, &["this"])) => at + 1,
            _ => return false,
        };
        // "Last week, and today I want to say, we read" has more talk after it, so it is
        // still about the past. Only a phrase near the call, with no pause after it, ends it.
        let near = start <= 8 && !raw[..start].iter().any(|word| word.ends_with(','));
        near && recent.get(start + 1).is_none_or(|prev| {
            eq(prev, &["and", "but", "so"]) || prev.contains(|ch: char| ch.is_ascii_digit())
        })
    });
    recent.truncate(now.unwrap_or(recent.len()));
    recent
}

/// Whether the talk round a reference or hymn number is about another service: "Last week we
/// looked at" before it, "is what we read last week" or "we sang it last week" after it.
/// A past verb with no time word, like the verse's own "saw", says nothing. `before` has the
/// open sentence of the fragments before it in front,
/// and only the reference's own sentence after it counts.
pub(crate) fn past_talk(before: &str, after: &str, called: bool) -> bool {
    let is = |word: &str, options: &[&str]| options.iter().any(|o| word.eq_ignore_ascii_case(o));
    let recent = since_now(before);
    // "John 3:16 last week, today John 3:17": the "last" follows a number, so
    // it dates the verse before it and says nothing about this one.
    let looked_back = recent.iter().enumerate().any(|(index, word)| {
        let next = index.checked_sub(1).map(|next| recent[next]);
        (is(word, WE_DID) && recent.get(index + 1).is_some_and(|prev| is(prev, &["we"]))
            || is(word, LOOKING_BACK))
            && !recent
                .get(index + 1)
                .is_some_and(|prev| prev.contains(|ch: char| ch.is_ascii_digit()))
            // "Our last hymn" and "At last, John 3:16" are no dates.
            && (!is(word, &["last", "past"]) || next.is_some_and(|next| is(next, TIMES)))
    });
    // "In 2019 we read" and "when I first read" tell a story about another time. A year needs
    // someone doing something after it, so "In 2019" then "turn to John 3:16" is an order.
    let prev = |index: usize| recent.get(index + 1).copied().unwrap_or_default();
    let story = recent.iter().enumerate().any(|(index, word)| {
        let year = word.len() == 4 && word.parse::<u16>().is_ok_and(|y| (1900..2100).contains(&y));
        let subject = recent[..index].iter().any(|word| is(word, &["i", "we", "they"]));
        year && subject && is(prev(index), &["in", "since"])
            || index == 1 && is(word, &["first"]) && is(prev(index), &["i", "we"])
            || is(word, &["to"]) && is(prev(index), &["used"])
            || is(word, &["memorized", "memorised"]) && is(prev(index), &["i", "we", "they"])
            // "When I was 16 I read John 3:16": a story from before, said as the order is not.
            || is(word, &["was", "were"])
                && is(prev(index), &["i", "we"])
                && is(recent.get(index + 2).copied().unwrap_or_default(), &["when"])
            || is(word, &["when"]) && told_when(&recent[..index], &recent[index + 1..])
    });
    // Only the words next to the reference say anything about it.
    let after = &after[..floor_char_boundary(after, after.len().min(120))];
    // A call keeps to its own sentence: "Turn to John 3:16. Last week we talked about grace".
    // A bare item reads on: "Hymn 72. We sang it last week".
    let words_of = |text: &str| -> Vec<String> {
        let split = text.split(|ch: char| !ch.is_alphanumeric());
        split.filter(|word| !word.is_empty()).map(str::to_lowercase).collect()
    };
    let own = words_of(first_sentence(after));
    let reads = if called { own.clone() } else { words_of(after) };
    let dated_in = |words: &[String]| {
        words.windows(2).any(|pair| {
            pair[0] == "last" && is(&pair[1], TIMES)
                || pair[0] == "on" && is(&pair[1], &["sunday", "sabbath"])
        }) || words.iter().any(|word| is(word, &["yesterday", "earlier", "previously"]))
    };
    // "Jesus Christ the same yesterday" is the verse, not talk about a past service, so a
    // past verb has to come with it.
    let reads = &reads[..reads.len().min(16)];
    let said = recent.iter().copied().chain(reads.iter().map(String::as_str));
    // "I read John 3:16 for the first time" tells of a day gone by, unless it is meant ahead:
    // "we will read it for the first time", "I want to read it".
    let first_time = reads.windows(4).any(|run| {
        run[0] == "for" && run[1] == "the" && run[2] == "first" && run[3] == "time"
    }) && recent.iter().any(|word| is(word, &["i", "we"]))
        && !recent.iter().any(|word| {
            is(word, &["will", "shall", "going", "gonna", "let", "let's", "us", "to", "want"])
        });
    looked_back
        || story
        || first_time
        || dated_in(reads) && said.into_iter().any(|word| is(word, PAST_TALK))
        || !called && dated_in(&own)
}

/// Whether the words said after a "when" tell a story: "when Paul wrote", "when we read" after "I
/// remember". `after` is newest first, as is `before`, the words ahead of the "when". "When we
/// read John 3:16 we see love" is no story, and neither is "when you are tired".
fn told_when(after: &[&str], before: &[&str]) -> bool {
    let is = |word: &str, options: &[&str]| options.iter().any(|o| word.eq_ignore_ascii_case(o));
    let recalled = before.iter().take(3).any(|word| {
        is(word, &["remember", "remembered", "recall", "recalled", "day", "time"])
    });
    (0..after.len()).rev().take(6).any(|at| {
        let word = after[at];
        let carried = after.get(at + 1).is_some_and(|prev| is(prev, &["is", "are", "am", "be", "been"]));
        // Only a verb of reading or preaching: "when he said Romans 5:8" and "when Jesus saw the
        // multitudes" lead into a quote.
        !carried
            && (is(word, &["wrote", "preached", "quoted", "taught", "shared", "sang"])
                || recalled && (parser::past(word) || is(word, &["read"])))
    })
}

/// Whether [`past_talk`], or a negation that governs the reference, says it is not a call.
pub(crate) fn points_back(before: &str, after: &str, called: bool) -> bool {
    // "As we said last week, turn to John 3:16": the order after the comma is its own clause.
    let own = parser::order_after_comma(before);
    past_talk(own.as_deref().unwrap_or(before), after, called)
        || parser::negated(before)
        || parser::told_to_others(before)
        || parser::leaves_for_now(before, after)
        || parser::lists_what_is_done(before, after)
        || if called {
            // A verse can also be asked about, loved, or somebody else's to read.
            parser::negates_verse_after(after)
                || parser::asks_about(before, after)
                || parser::loved_before(before)
        } else {
            parser::negates_after(after)
        }
}

/// Whether `ch` at byte `at` ends a sentence. A full stop before a letter or digit ("10.30")
/// or after a title ("Dr.", "Prof.") ends nothing. A list, since "praise God." does end one.
fn ends_sentence(text: &str, at: usize, ch: char) -> bool {
    const TITLES: [&str; 18] = [
        "dr", "mr", "mrs", "ms", "rev", "st", "ps", "prof", "bro", "sis", "sr", "jr", "pst",
        "hon", "apst", "evang", "fr", "dcn",
    ];
    match ch {
        '!' | '?' => true,
        '.' => {
            let word = text[..at].rsplit(|c: char| !c.is_alphabetic()).next().unwrap_or_default();
            let title = TITLES.iter().any(|title| word.eq_ignore_ascii_case(title));
            !title && !text[at + 1..].starts_with(char::is_alphanumeric)
        }
        _ => false,
    }
}

/// The text after the last sentence end.
pub(crate) fn last_sentence(text: &str) -> &str {
    let end = text.char_indices().rev().find(|&(at, ch)| ends_sentence(text, at, ch));
    end.map_or(text, |(at, _)| &text[at + 1..])
}

/// The text up to the first sentence end.
pub(crate) fn first_sentence(text: &str) -> &str {
    let end = text.char_indices().find(|&(at, ch)| ends_sentence(text, at, ch));
    end.map_or(text, |(at, _)| &text[..at])
}

fn prefix_before<'text, 'tokens>(
    tokens: &'tokens [Token<'text>],
    first: Option<&BookMatch>,
) -> &'tokens [Token<'text>] {
    &tokens[..first.map_or(tokens.len(), |book| {
        tokens.partition_point(|token| token.end <= book.start)
    })]
}

fn token_span<'text, 'tokens>(
    tokens: &'tokens [Token<'text>],
    start: usize,
    end: usize,
) -> &'tokens [Token<'text>] {
    &tokens[tokens.partition_point(|token| token.start < start)
        ..tokens.partition_point(|token| token.start < end)]
}

fn scripture_cue(prefix: &str) -> bool {
    ends_on_phrase(prefix, STRONG_CUE_PHRASES)
}

/// Cues that quote a chapter rather than open it: "as David says in Psalm 23".
const CITING: &[&str] = &["says in", "said in", "writes in", "wrote in", "according to"];

/// "Let's read the whole of Psalm 91" asks for the chapter itself.
const WHOLE_CHAPTER: &[&str] = &["the whole of", "all of"];

/// Words that ask the room to open or read what comes next, unlike "the gospel of" or "says in",
/// which only name it.
const READING_ORDERS: &[&str] = &[
    "turn to", "turn with me to", "open to", "bibles to", "bible to", "go to", "go with me to",
    "flip to", "flip over to", "turn over to", "find", "read", "read from", "reading from",
    "let's read", "let us read", "let us take", "let's take", "we are reading", "we're reading",
    "our text is", "our scripture is", "reading is from", "the lesson is from", "is taken from",
    "we will be reading from", "go to the book of", "turn go", "open", "open up", "open up to",
];

/// A chapter that is no chapter of `book`, said as 3 or 4 digits, read as the chapter and verse
/// run together: "828" is 8:28 in Romans. Only when exactly one split is a real verse.
fn split_digits(book: i32, number: i32, tail: &[Token<'_>], text: &str) -> Option<(i32, i32)> {
    if verse_limit(book, number).is_some() {
        return None;
    }
    let token = tail.iter().find(|token| token.kind != Kind::Comma)?;
    let digits = text.get(token.start..token.end)?;
    let whole = token.kind == Kind::Number(number)
        && (3..=4).contains(&digits.len())
        && digits.bytes().all(|byte| byte.is_ascii_digit());
    if !whole {
        return None;
    }
    let mut readings = (1..digits.len()).filter_map(|at| {
        let (chapter, verse) = digits.split_at(at);
        let (chapter, verse) = (chapter.parse().ok()?, verse.parse().ok()?);
        let real = !digits[at..].starts_with('0')
            && verse >= 1
            && verse_limit(book, chapter).is_some_and(|top| verse <= top);
        real.then_some((chapter, verse))
    });
    let only = readings.next()?;
    readings.next().is_none().then_some(only)
}

/// Whether the sentence before a chapter asks the room to read it: "Let's read", "Turn with
/// me to", or "Our reading this morning is from". A quote ("as David says in") never does.
fn reading_order(before: &str) -> bool {
    if ends_on_phrase(before, CITING) {
        return false;
    }
    // "Open your Bibles to the book of James, chapter one" orders James as "to James" does.
    let low = before.to_ascii_lowercase();
    let before = ["the book of", "the letter of", "the epistle of", "the gospel of"]
        .into_iter()
        .find(|named| ends_on_phrase(&low, &[named]))
        .and_then(|named| before.get(..low.rfind(named)?))
        .unwrap_or(before);
    let tokens = parser::tokenize(before);
    let last = tokens.iter().rev().find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop));
    // "Our call to worship is Psalm 15" and "The gospel reading is Luke 15" name the reading.
    let announced = || {
        parser::tokenize(last_sentence(before)).iter().any(|token| token.is_any(ANNOUNCED))
    };
    ends_on_phrase(before, READING_ORDERS)
        || last.is_some_and(|last| last.is_any(&["from", "in", "to"]))
            && (tokens.iter().any(|token| token.is_any(READING_WORDS)) || announced())
        || last.is_some_and(|last| last.is_word("is")) && announced()
}

/// Words that name the reading of a service: "the epistle", "our call to worship".
const ANNOUNCED: &[&str] = &[
    "text", "reading", "scripture", "passage", "lesson", "gospel", "epistle", "worship",
];

/// Whether `prefix` ends on one of `phrases`, as whole words, ignoring case.
fn ends_on_phrase(prefix: &str, phrases: &[&str]) -> bool {
    let prefix = prefix.trim_end_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | ':' | '"' | '“' | '‘')
    });
    phrases.iter().any(|cue| {
        let Some(start) = prefix.len().checked_sub(cue.len()) else {
            return false;
        };
        prefix
            .get(start..)
            .is_some_and(|tail| tail.eq_ignore_ascii_case(cue))
            && !prefix[..start]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric)
    })
}

/// Whether "X, not Y" in an order keeps X: a reading cue right before X, no question, and
/// nothing after Y but a pause, an address or a closing. Elsewhere "not" may be a remark about
/// the two ("It was John 3:16, not John 3:17, that Luther loved"), so both stay cards.
fn refusal_stands(
    (text, before): (&str, &str),
    tokens: &[Token<'_>],
    second: usize,
) -> bool {
    const ASKING: &[&str] = &[
        "is", "was", "are", "were", "did", "does", "which", "what", "who", "why", "how", "where",
    ];
    // "Turn" / "to John 3:16" is the cue "turn to" said in two fragments.
    let before = before.split_whitespace().collect::<Vec<_>>().join(" ");
    let opening = last_sentence(&before).split_whitespace().next();
    let rest = &text[second..];
    let asked = rest.get(first_sentence(rest).len()..).is_some_and(|end| end.starts_with('?'));
    scripture_cue(&before)
        && !asked
        && !opening.is_some_and(|word| parser::among(word, ASKING))
        && parser::ends_clause_after(tokens, second)
}

/// The books a family name like "Corinthians" could be, when one is followed
/// by a number or "chapter".
fn family_mention(tokens: &[Token<'_>], text: &str) -> Option<&'static [i32]> {
    let family_of = |token: &Token<'_>| {
        FAMILY_NAMES
            .iter()
            .find(|(family, _)| token.is_word(family))
            .map(|&(_, members)| members)
    };
    let numbered = tokens.windows(2).find_map(|pair| {
        if !(pair[1].is_number() || parser::chapter_word(&pair[1])) {
            return None;
        }
        family_of(&pair[0])
    });
    // "Paul says to the Corinthians, love is patient" has no number, but a
    // capitalised family name is still the book and not the anchor.
    numbered.or_else(|| {
        tokens
            .iter()
            .filter(|token| text[token.start..].starts_with(char::is_uppercase))
            .find_map(family_of)
    })
}

/// A letter or epistle, as in "the first epistle of John".
fn letter_word(token: &Token<'_>) -> bool {
    token.is_any(&["epistle", "epistles", "letter", "letters"])
}

/// Words that can lead into "first letter" without naming another owner.
fn is_johns_letter_word(token: &Token<'_>) -> bool {
    !matches!(token.kind, Kind::Word(_))
        || token.is_any(&[
            "in", "his", "the", "this", "that", "a", "and", "also", "again", "then", "now", "so",
            "but", "of", "says", "said", "writes", "wrote", "tells", "john", "john's", "johns",
            "st", "saint", "apostle", "um", "uh", "er", "ah", "hmm", "to", "he", "who", "later",
            "next",
        ])
}

/// A filler word or a pause: nothing said that should drop a held ordinal.
fn is_hesitation(token: &Token<'_>) -> bool {
    token.is_any(&["um", "uh", "er", "ah", "erm", "hmm"])
        || matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash | Kind::Colon)
}

/// Words that can sit between "first epistle" and "John" without naming
/// anyone else: "of Saint John", "of the apostle John", "epistle general of John".
const BEFORE_JOHN: &[&str] =
    &["the", "of", "to", "st", "saint", "apostle", "general", "um", "uh", "er", "ah", "hmm"];

/// Where the run of `BEFORE_JOHN` words, commas, colons and dashes that ends at
/// `index` begins. A full stop only counts after "St".
fn skip_before_name(tokens: &[Token<'_>], index: usize) -> usize {
    let mut at = index;
    while at > 0 {
        let token = &tokens[at - 1];
        let abbreviated = token.kind == Kind::Stop
            && at > 1
            && tokens[at - 2].is_any(&["st"])
            && tokens[at - 1].start == tokens[at - 2].end;
        if token.is_any(BEFORE_JOHN)
            || matches!(token.kind, Kind::Comma | Kind::Colon | Kind::Dash)
            || abbreviated
        {
            at -= 1;
        } else {
            break;
        }
    }
    at
}

/// "first epistle of", "second letter to the" before the token at `index`:
/// the number the book carries. "The first letter, John 4 8" has no "of".
fn epistle_ordinal(tokens: &[Token<'_>], index: usize) -> Option<i32> {
    let at = skip_before_name(tokens, index);
    let at = at.checked_sub(1).filter(|&i| letter_word(&tokens[i]))?;
    // Two spaces of words, "of" and "the", are the usual; no words at all is
    // only a letter said right before the name, as in "first letter, John".
    match tokens.get(at.checked_sub(1)?)?.kind {
        Kind::Ordinal(number) => Some(number),
        Kind::Word(word) => parser::ordinal(word),
        _ => None,
    }
}

/// "1ˢᵗ John": the superscript letters make one token with the digit, which
/// reads as no ordinal, so the digit tells which epistle.
fn superscript_ordinal(tokens: &[Token<'_>], index: usize, text: &str) -> Option<i32> {
    let token = tokens.get(index.checked_sub(1)?)?;
    let word = &text[token.start..token.end];
    let (digit, tail) = word.split_at_checked(1)?;
    if !["ˢᵗ", "ⁿᵈ", "ʳᵈ"].contains(&tail) {
        return None;
    }
    digit.parse().ok().filter(|number| (1..=3).contains(number))
}

/// Spoken epistle names that the book list reads as the Gospel: "the first
/// epistle of John" and "1ˢᵗ John" are 1 John, not John. "The epistle of
/// John" with no number could be any of three, so it is dropped.
fn spoken_epistles(matches: &mut Vec<BookMatch>, tokens: &[Token<'_>], text: &str) {
    if !matches.iter().any(|found| found.book_number == 43) {
        return;
    }
    matches.retain_mut(|found| {
        if found.book_number != 43 {
            return true;
        }
        let index = tokens.partition_point(|token| token.start < found.start);
        let ordinal = epistle_ordinal(tokens, index)
            .or_else(|| superscript_ordinal(tokens, index, text))
            .filter(|number| (1..=3).contains(number));
        if let Some(number) = ordinal {
            if let Some(info) = BOOKS.iter().find(|book| book.number == 61 + number) {
                found.book_number = info.number;
                found.book_name = info.name;
            }
            return true;
        }
        // "The epistle of John" says no number, so it can't be the Gospel either.
        let at = skip_before_name(tokens, index);
        let named = at > 0
            && letter_word(&tokens[at - 1])
            && tokens[at..index].iter().any(|token| token.is_any(&["of", "to"]));
        !named
    });
}

/// The epistle number a fragment ends on, as in "the first epistle of",
/// "second letter to the" or "1ˢᵗ": `end` is the number of tokens counted.
fn trailing_epistle(tokens: &[Token<'_>], end: usize, text: &str) -> Option<i32> {
    let at = skip_before_name(tokens, end);
    if at < end && at > 0 && letter_word(&tokens[at - 1]) {
        let ordinal = at.checked_sub(2).and_then(|before| match tokens[before].kind {
            Kind::Ordinal(number) => Some(number),
            Kind::Word(word) => parser::ordinal(word),
            _ => None,
        });
        return ordinal.filter(|number| (1..=3).contains(number));
    }
    // "First epistle" with its "of" in the next fragment.
    if end > 1 && letter_word(&tokens[end - 1]) {
        return match tokens[end - 2].kind {
            Kind::Word(word) => parser::ordinal(word),
            Kind::Ordinal(number) => Some(number),
            _ => None,
        }
        .filter(|number| (1..=3).contains(number));
    }
    superscript_ordinal(tokens, end, text).filter(|_| end == 1)
}

/// A fragment ending on "the epistle of" or "in his letter", with no number.
/// "He wrote a letter" is left alone, since a letter on its own says little.
fn trailing_unnumbered(tokens: &[Token<'_>], end: usize) -> bool {
    if tokens[end..].iter().any(|token| token.kind == Kind::Stop) {
        return false;
    }
    let at = skip_before_name(tokens, end);
    let Some(word) = at.checked_sub(1).filter(|&i| letter_word(&tokens[i])) else {
        return false;
    };
    let ordinal = word.checked_sub(1).is_some_and(|i| match tokens[i].kind {
        Kind::Ordinal(_) => true,
        Kind::Word(word) => parser::ordinal(word).is_some(),
        _ => false,
    });
    let owned = word
        .checked_sub(1)
        .is_some_and(|i| tokens[i].is_any(&["his", "this", "that", "the", "their"]));
    !ordinal && (at < end || owned)
}

/// "Our text is First", then "John 1 9": the held ordinal makes the epistle,
/// since bare "John" would otherwise read as the gospel. Only when the chapter
/// said next exists in that epistle, so "Second" then "John 3:16" stays the
/// gospel (2 John has one chapter).
fn held_ordinal_john(
    matches: &mut Vec<BookMatch>,
    tokens: &[Token<'_>],
    ordinal: i32,
    letter: bool,
) {
    if !(0..=3).contains(&ordinal) {
        return;
    }
    let epistle = 61 + ordinal;
    // "the first epistle of" then "of John 4:8" carries its "of" over.
    let lead = tokens
        .iter()
        .enumerate()
        .take_while(|&(at, token)| {
            matches!(token.kind, Kind::Comma | Kind::Colon | Kind::Dash)
                || token.is_any(BEFORE_JOHN)
                || (token.kind == Kind::Stop && at > 0 && tokens[at - 1].is_word("st"))
        })
        .count();
    let Some(first) = tokens.get(lead).filter(|token| token.is_word("john")) else {
        return;
    };
    let chapter = match parser::parse_book_tail(&tokens[lead + 1..], false) {
        Some(Address::Verse { chapter: Some(chapter), .. }) => Some(chapter),
        Some(Address::Chapter { number, .. }) => Some(number),
        _ => None,
    };
    let Some(found) = matches
        .first_mut()
        .filter(|found| found.book_number == 43 && found.start == first.start)
    else {
        return;
    };
    // Said with "epistle", the book is no Gospel even when the chapter fits no epistle.
    if ordinal == 0 || chapter.is_none_or(|chapter| verse_limit(epistle, chapter).is_none()) {
        if letter {
            matches.remove(0);
        }
        return;
    }
    if let Some(info) = BOOKS.iter().find(|book| book.number == epistle) {
        found.book_number = epistle;
        found.book_name = info.name;
    }
}

fn family_match(
    tokens: &[Token<'_>],
    ordinal: Option<i32>,
    context: Option<i32>,
) -> Option<BookMatch> {
    if ordinal.is_none() && context.is_none() && !tokens.iter().any(letter_word) {
        return None;
    }
    if let Some(found) = possessive_letter(tokens) {
        return Some(found);
    }
    for (index, token) in tokens.iter().enumerate() {
        let Some((_, members)) = FAMILY_NAMES
            .iter()
            .find(|(family, _)| token.is_word(family))
        else {
            continue;
        };
        let Some(next) = tokens.get(index + 1) else {
            continue;
        };
        if !next.is_number() && !parser::chapter_word(next) {
            continue;
        }
        // "the second letter to the Corinthians" says its own number.
        let number = epistle_ordinal(tokens, index)
            .or(ordinal)
            .and_then(|value| usize::try_from(value - 1).ok())
            .and_then(|index| members.get(index).copied())
            .or_else(|| context.filter(|book| members.contains(book)))?;
        let info = BOOKS.iter().find(|book| book.number == number)?;
        return Some(BookMatch {
            book_number: number,
            book_name: info.name,
            start: token.start,
            end: token.end,
            distance: 0,
        });
    }
    None
}

/// "Peter's second letter 1:3": the letter is the book, so the match spans
/// "Peter's second letter" and the numbers follow it.
fn possessive_letter(tokens: &[Token<'_>]) -> Option<BookMatch> {
    tokens.windows(4).find_map(|run| {
        let Kind::Word(owner) = run[0].kind else {
            return None;
        };
        let base = owner.strip_suffix("'s").or_else(|| owner.strip_suffix("’s"))?;
        let first = if base.eq_ignore_ascii_case("peter") {
            60
        } else if base.eq_ignore_ascii_case("john") {
            62
        } else {
            return None;
        };
        let Kind::Word(spoken) = run[1].kind else {
            return None;
        };
        let number = parser::ordinal(spoken).filter(|&value| value <= 2 || first == 62)?;
        if !letter_word(&run[2]) || !(run[3].is_number() || parser::chapter_word(&run[3])) {
            return None;
        }
        let book = first + number - 1;
        let info = BOOKS.iter().find(|info| info.number == book)?;
        Some(BookMatch {
            book_number: book,
            book_name: info.name,
            start: run[0].start,
            end: run[2].end,
            distance: 0,
        })
    })
}

fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn reference(book: Book, chapter: i32, verse_start: i32, verse_end: Option<i32>) -> VerseRef {
    VerseRef {
        book_number: book.number,
        book_name: book.name.to_owned(),
        chapter,
        verse_start,
        verse_end,
    }
}

fn detection(
    verse_ref: VerseRef,
    confidence: f64,
    transcript_snippet: String,
    is_chapter_only: bool,
) -> Detection {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    Detection {
        verse_ref,
        verse_id: None,
        confidence,
        source: DetectionSource::DirectReference,
        transcript_snippet,
        detected_at: u64::try_from(millis).unwrap_or(u64::MAX),
        is_chapter_only,
    }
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
    fn spoken_corrections_preserve_the_uncorrected_part() {
        for (text, expected) in [
            ("Genesis verse five sorry chapter three", (3, 5)),
            ("Genesis verse five chapter three rather", (3, 5)),
            ("Genesis chapter three verse five I mean chapter four verse seven", (4, 7)),
        ] {
            let results = DirectDetector::new().detect(text);
            assert_eq!(results.len(), 1, "{text}");
            let verse = &results[0].verse_ref;
            assert_eq!((verse.chapter, verse.verse_start), expected, "{text}");
        }
    }

    #[test]
    fn a_chapter_correction_does_not_fabricate_a_verse() {
        let mut detector = DirectDetector::new();
        assert!(detector.detect("Romans chapter eight sorry chapter twelve").is_empty());
        let results = detector.detect("Verse two");
        assert_eq!(results.len(), 1);
        assert_eq!((results[0].verse_ref.chapter, results[0].verse_ref.verse_start), (12, 2));
    }

    #[test]
    fn test_chapter_only_held_as_incomplete() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3 is about the fall of man");
        assert!(results.is_empty()); // No emission
        assert!(detector.anchor.is_some()); // Held for refinement
        let inc = detector.anchor.as_ref().unwrap();
        assert_eq!(inc.book.name, "Genesis");
        assert_eq!(inc.phase.chapter(), Some(3));
    }

    #[test]
    fn test_chapter_only_no_duplicate_on_repeat() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());
        assert!(detector.anchor.is_some());

        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());
        assert!(detector.anchor.is_some());
    }

    #[test]
    fn test_incomplete_ref_completed_by_verse() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty());
        assert!(detector.anchor.is_some());

        let results = detector.detect("verse 15");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].verse_ref.book_name, "Genesis");
        assert_eq!(results[0].verse_ref.chapter, 3);
        assert_eq!(results[0].verse_ref.verse_start, 15);
        assert!(!results[0].is_chapter_only);
        assert_eq!(detector.anchor.unwrap().phase, Phase::Confirmed(3));
    }

    #[test]
    fn test_new_book_supersedes_incomplete() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty()); // chapter-only, not emitted
        assert!(detector.anchor.is_some());

        // "John 1" with no cue is a person as likely as a book, so it is not offered, and
        // Genesis 3, which no verse followed, goes out.
        let results = detector.detect("let's look at John 1");
        assert_eq!(results.len(), 1);
        assert!(results[0].is_chapter_only);
        assert_eq!(results[0].verse_ref.book_name, "Genesis");
        let inc = detector.anchor.as_ref().unwrap();
        assert_eq!(inc.book.name, "John");
    }

    #[test]
    fn test_abandoned_partial_no_stale_state() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Genesis 3");
        assert!(results.is_empty()); // chapter-only, not emitted
        assert!(detector.anchor.is_some());

        // Backdate the pending reference past the timeout.
        let long_ago = Instant::now().checked_sub(Duration::from_secs(20)).unwrap();
        detector.anchor.as_mut().unwrap().at = long_ago;
        detector.pending_chapter.as_mut().unwrap().1 = long_ago;

        let results = detector.detect("something unrelated");
        assert!(results.is_empty());
        assert!(detector.anchor.is_none());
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
        assert!(detector.anchor.is_some());
        let inc = detector.anchor.as_ref().unwrap();
        assert_eq!(inc.book.name, "Acts");
        assert_eq!(inc.phase, Phase::Book);

        let results = detector.detect("chapter three, and I'm reading from verse");
        assert!(results.is_empty()); // still waiting for the verse
        assert!(detector.anchor.is_some());
        let inc = detector.anchor.as_ref().unwrap();
        assert_eq!(inc.phase.chapter(), Some(3));
        assert_eq!(inc.phase, Phase::VerseValue(3));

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
        assert_eq!(detector.anchor.unwrap().phase, Phase::Book);

        let results = detector.detect("3");
        assert!(results.is_empty());
        let inc = detector.anchor.as_ref().unwrap();
        assert_eq!(inc.phase.chapter(), Some(3));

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
        assert!(detector.anchor.is_none(), "bare 'acts' must not prime");
    }

    #[test]
    fn test_word_boundary_cue_matching() {
        let mut detector = DirectDetector::new();
        // "return to" must not match the cue "turn to".
        detector.detect("we must return to Job");
        assert!(detector.anchor.is_none());
    }

    #[test]
    fn test_weak_phrase_does_not_license_ambiguous_book() {
        // In "look at John, our brother" John is a person. A later bare
        // "verse 5" must not become John 1:5 on the screen.
        let mut detector = DirectDetector::new();
        detector.detect("look at John");
        assert!(detector.anchor.is_none(), "'look at' must not license");
        let results = detector.detect("verse 5");
        assert!(results.is_empty());
    }

    #[test]
    fn test_cue_only_licenses_adjacent_book() {
        // A strong cue far from the ambiguous word must not license it.
        let mut detector = DirectDetector::new();
        detector.detect("turn to the scriptures for these random acts");
        assert!(detector.anchor.is_none(), "non-adjacent cue must not license");
    }

    #[test]
    fn test_strong_cue_adjacent_book_primes() {
        let mut detector = DirectDetector::new();
        detector.detect("turn to Acts");
        assert!(detector.anchor.is_some(), "adjacent strong cue must license");
    }

    #[test]
    fn test_spoken_number_counts_as_explicit_chapter() {
        let mut detector = DirectDetector::new();
        let results = detector.detect("Numbers six");
        assert!(results.is_empty()); // chapter-only, held
        assert!(detector.anchor.is_some(), "spoken chapter must license");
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
        assert!(detector.anchor.is_none(), "bare family word must not prime");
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

    /// Every fragment's detections as "Book C:V" strings with confidence.
    /// What each fragment sends. A whole chapter the last one left waiting goes out with it, as
    /// a quiet room after it would send it. Held verses wait longer, so they stay held.
    fn heard(fragments: &[&str]) -> Vec<Vec<(String, f64)>> {
        let mut detector = DirectDetector::new();
        let named = |found: Detection| {
            let verse = &found.verse_ref;
            let name = format!("{} {}:{}", verse.book_name, verse.chapter, verse.verse_start);
            (name, found.confidence)
        };
        let mut heard: Vec<Vec<_>> = fragments
            .iter()
            .map(|text| detector.detect(text).into_iter().map(named).collect())
            .collect();
        let quiet = detector.release_held(Instant::now() + CHAPTER_WAIT);
        if let Some(last) = heard.last_mut() {
            last.extend(quiet.into_iter().map(named));
        }
        heard
    }

    fn refs(fragments: &[&str]) -> Vec<Vec<String>> {
        heard(fragments)
            .into_iter()
            .map(|found| found.into_iter().map(|(name, _)| name).collect())
            .collect()
    }

    #[test]
    fn a_chapter_said_as_an_ordinal_places_the_verse() {
        assert_eq!(
            refs(&["so the eighth chapter of Romans, verse twenty-eight tells us"]),
            [["Romans 8:28"]]
        );
        assert_eq!(
            refs(&["the twenty-third chapter of Psalms verse one"]),
            [["Psalms 23:1"]]
        );
        assert_eq!(refs(&["in chapter 3 of John verse 16"]), [["John 3:16"]]);
        assert_eq!(refs(&["in verse 5 of Romans 8"]), [["Romans 8:5"]]);
    }

    #[test]
    fn a_verse_with_no_chapter_waits_for_one() {
        assert_eq!(refs(&["Romans verse 5"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["Psalm verse 5"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["Jude verse 24"]), [["Jude 1:24"]]);
    }

    #[test]
    fn a_number_after_a_one_chapter_book_is_the_verse() {
        for (said, verse) in [
            ("Jude 24", "Jude 1:24"),
            ("Obadiah 21", "Obadiah 1:21"),
            ("Philemon 25", "Philemon 1:25"),
        ] {
            assert_eq!(refs(&[said]), [[verse]], "{said}");
        }
        assert_eq!(refs(&["Jude 26"]), [Vec::<String>::new()]);
    }

    #[test]
    fn a_verse_of_somewhere_else_does_not_continue_the_last_chapter() {
        assert_eq!(
            refs(&["John 3:16", "in verse 5 of Romans 8"]),
            [vec!["John 3:16".to_owned()], vec!["Romans 8:5".to_owned()]]
        );
        assert_eq!(
            refs(&["John 3:16", "go to verse 5 of the next chapter"]),
            [vec!["John 3:16".to_owned()], vec![]]
        );
        assert_eq!(
            refs(&["John 3:16", "verse 5"]),
            [["John 3:16"], ["John 3:5"]]
        );
    }

    #[test]
    fn a_lone_number_after_a_chapter_is_a_card_not_a_queue() {
        let found = heard(&["turn to John 3", "12."]);
        assert_eq!(found[1].len(), 1);
        assert_eq!(found[1][0].0, "John 3:12");
        assert!(found[1][0].1 < 0.8, "{}", found[1][0].1);
        assert_eq!(
            refs(&["turn to Psalm 119 verse", "one of the things"]),
            [Vec::<String>::new(), vec![]]
        );
    }

    #[test]
    fn the_same_verse_needs_a_live_reference_and_no_new_book() {
        assert_eq!(
            refs(&["John 3:16", "Matthew 5:3 the same verse"]),
            [["John 3:16"], ["Matthew 5:3"]]
        );
        assert_eq!(refs(&["so that is the same verse people"]), [Vec::<String>::new()]);
        let found = heard(&["John 3:16", "go back to that verse"]);
        assert_eq!(found[1].len(), 1);
        assert!(found[1][0].1 < 0.8);
    }

    #[test]
    fn spoken_digits_after_a_chapter_read_as_one_verse() {
        assert_eq!(refs(&["Psalm 119 one oh five"]), [["Psalms 119:105"]]);
    }

    #[test]
    fn a_bible_or_reading_cue_shows_the_chapter() {
        for (said, chapter) in [
            ("turn your Bibles to Judges 6", "Judges 6:1"),
            ("open your Bibles to Luke chapter fifteen", "Luke 15:1"),
            ("the faith chapter, Hebrews 11", "Hebrews 11:1"),
        ] {
            assert_eq!(refs(&[said]), [[chapter]], "{said}");
        }
        // Whisper can split anywhere, so the cue still counts a fragment on, and the verse
        // that follows the chapter replaces it.
        assert_eq!(
            refs(&["let us read from John", "chapter three", "verse sixteen"]),
            [vec![], vec![], vec!["John 3:16".to_owned()]]
        );
        assert_eq!(refs(&["let us read from John", "chapter three"])[1], ["John 3:1"]);
    }

    #[test]
    fn a_near_miss_on_a_one_chapter_book_is_not_heard() {
        assert_eq!(refs(&["June 3 is my birthday"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["Judy 5 came along"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["in Judea 2 men"]), [Vec::<String>::new()]);
    }

    #[test]
    fn a_count_after_a_reference_is_not_a_verse() {
        assert_eq!(refs(&["Romans 8:28 and 3 more things"]), [["Romans 8:28"]]);
        assert_eq!(
            refs(&["Romans 8:28", "and 3 more"]),
            [vec!["Romans 8:28".to_owned()], vec![]]
        );
    }

    #[test]
    fn a_family_name_without_its_number_drops_the_old_book() {
        assert_eq!(
            refs(&["Romans 13:1", "Corinthians chapter 13", "verse 4"]),
            [vec!["Romans 13:1".to_owned()], vec![], vec![]]
        );
    }

    #[test]
    fn a_verse_of_a_song_is_not_a_bible_verse() {
        for line in ["we sang that chorus verse 2", "the second stanza verse 3"] {
            assert_eq!(
                refs(&["Romans 13:1", line]),
                [vec!["Romans 13:1".to_owned()], vec![]],
                "{line}"
            );
        }
        assert_eq!(
            refs(&["John 3", "and in this verse", "5 men went out"]),
            [Vec::<String>::new(), vec![], vec![]]
        );
    }

    #[test]
    fn hyphens_commas_and_compound_ordinals_still_place_the_reference() {
        assert_eq!(refs(&["1-Samuel 3:4"]), [["1 Samuel 3:4"]]);
        assert_eq!(refs(&["Ephesians six, ten to eighteen"]), [["Ephesians 6:10"]]);
        assert_eq!(refs(&["the twenty first chapter of John"]), [["John 21:1"]]);
        assert_eq!(
            refs(&["John chapter", "three, verse sixteen"]),
            [vec![], vec!["John 3:16".to_owned()]]
        );
        // No cue, so the chapter waits for a verse, and "one" is not it.
        assert_eq!(refs(&["Psalm 23, one of my favourites"]), [Vec::<String>::new()]);
    }

    #[test]
    fn a_reading_cue_shows_the_chapter_past_closing_words() {
        assert_eq!(refs(&["let's read Psalm ninety one together"]), [["Psalms 91:1"]]);
        assert_eq!(
            refs(&["we are reading Jonah chapter two this morning"]),
            [["Jonah 2:1"]]
        );
        // Its own sentence, so it is the text. Said in passing it is a card.
        let sure = [("Jonah 2:1".to_owned(), SURE_CHAPTER)];
        assert_eq!(heard(&["Jonah chapter two this morning"]), [sure]);
        let card = [("Jonah 2:1".to_owned(), GUESS)];
        assert_eq!(heard(&["we're in the middle of Jonah chapter two this morning"]), [card]);
    }

    #[test]
    fn a_bare_number_after_a_one_chapter_book_is_a_guess_unless_cued() {
        let said = heard(&["Jude 24 says it plainly"]);
        assert_eq!(said[0].len(), 1);
        assert!(said[0][0].1 <= GUESS, "{said:?}");
        let cued = heard(&["turn to Jude 24"]);
        assert!(cued[0][0].1 > GUESS, "{cued:?}");
        assert_eq!(refs(&["Jude 3 weeks ago we met"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["I find Mark 2 things here"]), [Vec::<String>::new()]);
    }

    #[test]
    fn a_count_after_a_reference_is_not_another_verse() {
        assert_eq!(
            refs(&["John 3:16 and 20 other places say it"]),
            [["John 3:16"]]
        );
    }

    #[test]
    fn a_dot_between_chapter_and_verse_reads_as_a_colon() {
        assert_eq!(refs(&["John 3.16"]), [["John 3:16"]]);
        assert_eq!(refs(&["it cost 3.50 in John's day"]), [Vec::<String>::new()]);
    }

    #[test]
    fn songs_of_solomon_names_the_book() {
        assert_eq!(refs(&["Songs of Solomon 2:4"]), [["Song of Solomon 2:4"]]);
    }

    #[test]
    fn a_numbered_book_split_after_a_reading_cue_joins_up() {
        assert_eq!(
            refs(&["our text is First", "Corinthians 13:4"]),
            [vec![], vec!["1 Corinthians 13:4"]]
        );
        assert_eq!(
            refs(&["Paul writes in Second", "Timothy 3:16"]),
            [vec![], vec!["2 Timothy 3:16"]]
        );
    }

    #[test]
    fn more_reading_cues_show_the_chapter() {
        assert_eq!(refs(&["go with me to Isaiah 55"]), [["Isaiah 55:1"]]);
        assert_eq!(refs(&["flip over to Romans chapter 8"]), [["Romans 8:1"]]);
        assert_eq!(
            refs(&["please turn to Isaiah", "chapter 55."]),
            [vec![], vec!["Isaiah 55:1"]]
        );
        // "find" alone with no chapter word still waits.
        assert_eq!(refs(&["I find Romans 8 helpful"]), [Vec::<String>::new()]);
    }

    #[test]
    fn a_run_of_numbers_or_a_head_count_is_not_a_verse() {
        assert_eq!(refs(&["Mark 3 4 5"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["Job 3 11 men"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["James 1 2 3 people"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["John 3 16"]), [["John 3:16"]]);
    }

    #[test]
    fn a_book_said_on_its_own_takes_only_a_full_reference_as_a_guess() {
        let found = heard(&["John", "3:16"]);
        assert_eq!(found[1].len(), 1);
        assert_eq!(found[1][0].0, "John 3:16");
        assert!(found[1][0].1 < 0.8, "{}", found[1][0].1);
        for next in ["3", "verse 16", "2 things"] {
            assert_eq!(refs(&["John", next]), [Vec::<String>::new(), vec![]], "{next}");
        }
        assert_eq!(refs(&["Thank you John", "3:16"]), [Vec::<String>::new(), vec![]]);
    }

    #[test]
    fn a_unit_after_a_bare_reference_is_a_count() {
        for said in [
            "Genesis 1 1 year",
            "John 3 1 time",
            "Psalm 23 1 day",
            "Genesis 1 1 person",
            "John 3 16 year olds",
            "Luke 2 10 cedis",
            "Matthew 5 20 pesewas",
            "Mark 3 4 o'clock",
            "Acts 2 4 of them",
        ] {
            assert_eq!(refs(&[said]), [Vec::<String>::new()], "{said}");
        }
    }

    #[test]
    fn talk_between_a_chapter_and_verse_breaks_the_reference() {
        for said in ["Psalm 23 we sang verse 3", "Matthew 5 and the next verse 3"] {
            assert!(heard(&[said])[0].iter().all(|(_, confidence)| *confidence < 0.8), "{said}");
        }
        assert_eq!(
            refs(&["Romans chapter 8, and I'm reading from verse 28"]),
            [["Romans 8:28"]]
        );
        assert_eq!(refs(&["John 3 16 is the verse"]), [["John 3:16"]]);
        assert_eq!(refs(&["jeremiah 29 v 11"]), [["Jeremiah 29:11"]]);
        assert_eq!(refs(&["john three colon sixteen"]), [["John 3:16"]]);
    }

    #[test]
    fn acts_of_the_apostles_and_down_to() {
        assert_eq!(refs(&["Acts of the Apostles 2:38"]), [["Acts 2:38"]]);
        assert_eq!(
            refs(&["Acts of the Apostles chapter 2 verse 38"]),
            [["Acts 2:38"]]
        );
        let found = DirectDetector::new().detect("Matthew 6 verse 9 down to 13");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].verse_ref.verse_end, Some(13));
    }

    #[test]
    fn a_reference_looked_back_on_is_a_card() {
        let found = heard(&["last week we looked at Romans 8:28"]);
        assert_eq!(found[0].len(), 1);
        assert!(found[0][0].1 <= GUESS, "{found:?}");
        assert!(heard(&["turn to Romans 8:28"])[0][0].1 >= 0.8);
        let found = heard(&["John 3:16 is what we said last week"]);
        assert!(found[0][0].1 <= GUESS, "{found:?}");
        assert!(heard(&["John 3:16 is the verse for this week"])[0][0].1 >= 0.8);
    }

    /// What the last fragment gave, as "Book C:V" with a flag when it queues.
    fn last_heard(fragments: &[&str]) -> Vec<String> {
        heard(fragments)
            .pop()
            .unwrap_or_default()
            .into_iter()
            .map(|(name, confidence)| {
                if confidence >= 0.8 { format!("{name} auto") } else { name }
            })
            .collect()
    }

    #[test]
    fn another_book_named_in_passing_drops_the_old_anchor() {
        for said in [
            &["John 3:16", "Paul wrote to the Romans about grace", "chapter 5 verse 8"][..],
            &["John 3:16", "In Romans, Paul says we are saved by grace", "verse 8"],
            &["John 3:16", "in the book of Acts the apostles prayed", "verse 8"],
            &["John 3:16", "Moses in Exodus led the people out", "chapter 14 verse 14"],
            &["Romans 8:28", "when you read Genesis you see", "chapter 1 verse 1"],
            &["Romans 8:28", "Jesus said in Matthew that we should not worry", "verse 34"],
            &["John 3:16", "the Psalmist in Psalms says", "verse 1"],
            &["John 3:16", "as in Luke, the prodigal son", "chapter 15 verse 11"],
            &["John 3:16", "David wrote many psalms", "verse 1"],
        ] {
            assert!(last_heard(said).is_empty(), "{said:?}");
        }
    }

    #[test]
    fn a_family_name_in_passing_drops_the_old_anchor() {
        let said = ["John 3:16", "Paul says to the Corinthians, love is patient", "verse 4"];
        assert!(last_heard(&said).is_empty());
        let said = ["John 3:16", "Paul says to the Corinthians", "chapter 13 verse 4"];
        assert!(last_heard(&said).is_empty());
    }

    #[test]
    fn the_anchor_still_works_when_no_other_book_is_named() {
        assert_eq!(last_heard(&["John 3:16", "verse 17"]), ["John 3:17 auto"]);
        assert_eq!(
            last_heard(&["John 3:16", "Jesus told Nicodemus", "chapter 4 verse 24"]),
            ["John 4:24 auto"]
        );
        assert_eq!(last_heard(&["John 3:16", "as in John, verse 17"]), ["John 3:17 auto"]);
        assert_eq!(last_heard(&["John", "3:16"]), ["John 3:16"]);
    }

    #[test]
    fn a_book_that_ends_the_fragment_still_becomes_the_pending_book() {
        assert_eq!(
            last_heard(&["as Paul told the Romans", "chapter 5 verse 8"]),
            ["Romans 5:8 auto"]
        );
        assert_eq!(
            last_heard(&["Romans 8:28", "and in Ephesians", "chapter 2 verse 8"]),
            ["Ephesians 2:8 auto"]
        );
    }

    #[test]
    fn a_short_form_with_no_cue_is_a_card_at_most() {
        assert_eq!(last_heard(&["Dan 3 16 is his phone extension"]), ["Daniel 3:16"]);
        assert_eq!(last_heard(&["Mr 3 16"]), ["Mark 3:16"]);
        assert_eq!(last_heard(&["Phil 2 5"]), ["Philippians 2:5"]);
        assert_eq!(last_heard(&["Daniel 3 16"]), ["Daniel 3:16 auto"]);
        assert_eq!(last_heard(&["turn to Dan 3:16"]), ["Daniel 3:16 auto"]);
    }

    #[test]
    fn a_lowercase_short_form_with_no_cue_gives_nothing() {
        assert!(last_heard(&["testing mic 1 2, 1 2"]).is_empty());
        assert!(last_heard(&["dan 3 16 is his phone extension"]).is_empty());
        assert!(last_heard(&["ps 2 more"]).is_empty());
    }

    #[test]
    fn a_time_after_the_reference_after_past_talk_is_a_card() {
        for said in [
            "we read John 3:16 last week",
            "we read John 3:16 yesterday",
            "we read John 3:16 on Sunday",
            "we read John 3:16 last Sunday",
            "we read John 3:16 last Sabbath",
            "we read John 3:16 on Sabbath",
        ] {
            assert_eq!(last_heard(&[said]), ["John 3:16"], "{said}");
        }
        assert_eq!(last_heard(&["Let us read John 3:16"]), ["John 3:16 auto"]);
    }

    #[test]
    fn a_time_after_one_reference_does_not_date_the_next() {
        let found = heard(&["we read John 3:16 last week, today John 3:17"]);
        assert!(found[0][0].1 <= GUESS, "{found:?}");
        assert!(found[0][1].1 >= 0.8, "{found:?}");
    }

    #[test]
    fn a_verse_after_song_talk_is_the_song_verse() {
        for song in [
            &["Romans 8:28", "Please stand and sing hymn 245", "verses 1 and 4"][..],
            &["Romans 8:28", "Let us sing Amazing Grace", "verse 3"],
            &["Romans 8:28", "Amen", "Let us sing", "verse 1"],
            &["Romans 8:28. Let us sing hymn 245", "verse 3"],
        ] {
            let found = refs(song);
            assert_eq!(found[0], ["Romans 8:28"], "{song:?}");
            assert!(found[1..].iter().all(Vec::is_empty), "{song:?}: {found:?}");
        }
        assert_eq!(refs(&["Romans 8:28", "verse 29"]), [["Romans 8:28"], ["Romans 8:29"]]);
    }

    #[test]
    fn a_person_or_a_time_is_not_a_verse() {
        for talk in [
            "Bible study with Pastor Mark 6:30 on Wednesday",
            "Join Pastor John 7:30 this evening",
            "Bro Mark 1:30",
            "Pastor Mark 4.5 million cedis",
            "Luke 3.30 on Friday",
            "Brother John 3 years ago",
        ] {
            assert!(refs(&[talk])[0].is_empty(), "{talk}");
        }
        assert_eq!(refs(&["Let's read Mark 6:30 this morning"]), [["Mark 6:30"]]);
        assert_eq!(refs(&["Pastor, turn to John 3:16"]), [["John 3:16"]]);
        assert_eq!(refs(&["Pastor John chapter 3 verse 16"]), [["John 3:16"]]);
    }

    #[test]
    fn a_held_reference_runs_out() {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        assert!(detector.detect_at("John 3", t0).is_empty());
        let late = t0 + PENDING_TIMEOUT + Duration::from_secs(1);
        assert!(detector.detect_at("verse 16", late).is_empty());
        let mut detector = DirectDetector::new();
        assert_eq!(detector.detect_at("Romans 8:28", t0).len(), 1);
        let soon = t0 + CONFIRMED_TIMEOUT - Duration::from_secs(1);
        assert_eq!(detector.detect_at("verse 29", soon).len(), 1);
        let late = soon + CONFIRMED_TIMEOUT + Duration::from_secs(1);
        assert!(detector.detect_at("verse 30", late).is_empty());
    }

    #[test]
    fn through_in_the_next_fragment_extends_the_last_verse() {
        let mut detector = DirectDetector::new();
        assert_eq!(detector.detect("Romans 8:28").len(), 1);
        let range = detector.detect("through 30");
        assert_eq!(range.len(), 1);
        let verse = &range[0].verse_ref;
        assert_eq!((verse.chapter, verse.verse_start, verse.verse_end), (8, 28, Some(30)));
        assert!(range[0].confidence < 0.8);
        for next in ["29", "to 30 people", "through 50"] {
            let mut detector = DirectDetector::new();
            detector.detect("Romans 8:28");
            assert!(detector.detect(next).is_empty(), "{next}");
        }
    }

    fn queued(fragments: &[&str]) -> Vec<Vec<String>> {
        heard(fragments)
            .into_iter()
            .map(|found| {
                found.into_iter().filter(|(_, score)| *score >= 0.8).map(|(name, _)| name).collect()
            })
            .collect()
    }

    #[test]
    fn song_in_lowercase_is_not_the_book() {
        for talk in [
            &["Let's sing song 3, verse 2"][..],
            &["the song 3 verse 2 is my favourite"],
            &["Let us sing", "song 2 verse 1"],
            &["Let us sing", "Song 2:4"],
            &["Let's sing Song 2:4"],
        ] {
            assert!(heard(talk).iter().all(Vec::is_empty), "{talk:?}");
        }
        for book in ["Song of Solomon 2:4", "Song of Songs 2:4", "turn to Song 2:4", "Song 2:4"] {
            assert_eq!(queued(&[book]), [["Song of Solomon 2:4"]], "{book}");
        }
    }

    #[test]
    fn numbers_as_a_count_is_not_the_book() {
        for talk in [
            "ushers numbers 1, 2 and 3 please come forward",
            "the winning numbers 7 12 and 20",
        ] {
            assert!(refs(&[talk])[0].is_empty(), "{talk}");
        }
        assert_eq!(queued(&["turn to Numbers 6:24"]), [["Numbers 6:24"]]);
        assert_eq!(queued(&["the numbers 6:24 blessing"]), [["Numbers 6:24"]]);
        assert_eq!(queued(&["turn to numbers 6 24"]), [["Numbers 6:24"]]);
    }

    #[test]
    fn a_name_then_a_comma_and_a_time_is_a_card() {
        for talk in ["John, 7:30 works for me", "Mark, 9:45 please", "Luke, 8:15 is fine"] {
            let found = heard(&[talk]);
            assert!(found[0].iter().all(|(_, score)| *score <= GUESS), "{talk}: {found:?}");
        }
        assert_eq!(queued(&["John 3:16"]), [["John 3:16"]]);
        assert_eq!(queued(&["John, chapter 3, verse 16"]), [["John 3:16"]]);
        assert_eq!(queued(&["turn to John, 3:16"]), [["John 3:16"]]);
        assert_eq!(queued(&["turn to Mark 9:45"]), [["Mark 9:45"]]);
    }

    #[test]
    fn a_corrected_reference_keeps_only_the_later_one() {
        for (talk, kept) in [
            ("Romans 8 28, sorry, Romans 8 38", "Romans 8:38"),
            ("John 3 16 no, I mean John 3 17", "John 3:17"),
            ("Psalm 23 1 rather Psalm 23 4", "Psalms 23:4"),
            ("John 3:16 correction Romans 8:28", "Romans 8:28"),
        ] {
            assert_eq!(refs(&[talk]), [[kept]], "{talk}");
        }
        assert_eq!(refs(&["Romans 8:28 and then Romans 8:38"]), [["Romans 8:28", "Romans 8:38"]]);
        let mut detector = DirectDetector::new();
        detector.detect("Romans 8 28, sorry, Romans 8 38");
        assert_eq!(detector.recent_detections().len(), 1);
    }

    #[test]
    fn the_verse_text_does_not_point_back() {
        let found = heard(&["Hebrews 13 8 Jesus Christ the same yesterday today and forever"]);
        assert!(found[0][0].1 >= 0.8, "{found:?}");
        let found = heard(&["Hebrews 13:8 is what we read last week"]);
        assert!(found[0][0].1 <= GUESS, "{found:?}");
        let found = heard(&["Romans 8:28, we looked at it yesterday"]);
        assert!(found[0][0].1 <= GUESS, "{found:?}");
        // A long fragment is only read near the reference, on a char boundary.
        let long = format!("Romans 8:28 {}", "é".repeat(2_000));
        assert!(heard(&[long.as_str()])[0][0].1 >= 0.8);
    }

    #[test]
    fn according_to_holds_the_book() {
        assert_eq!(
            refs(&[
                "Our text this morning is from the Gospel according to John",
                "chapter 15 verse 5",
            ]),
            [vec![], vec!["John 15:5".to_owned()]]
        );
        assert_eq!(
            refs(&["Our reading is from the gospel of Luke", "chapter 2 verse 10"]),
            [vec![], vec!["Luke 2:10".to_owned()]]
        );
        assert!(heard(&["according to John, he was late"])[0].is_empty());
        assert!(queued(&["according to Mark, the bus leaves early"])[0].is_empty());
    }

    #[test]
    fn a_sentence_capital_on_numbers_or_song_is_a_card() {
        for talk in [
            "Numbers 1, 2 and 3 please come forward",
            "Song 3, verse 2",
            "Amen. Numbers 1, 2 and 3 please come forward",
            "Thanks! Song 3, verse 2 is next",
        ] {
            let found = heard(&[talk]);
            assert!(found[0].iter().all(|(_, score)| *score <= GUESS), "{talk}: {found:?}");
        }
        let found = heard(&["Numbers 6 24 says the Lord bless you"]);
        assert_eq!(found[0].len(), 1, "{found:?}");
        assert!(found[0][0].1 <= GUESS, "{found:?}");
        assert!(heard(&["Let us sing", "Song 2 verse 1"]).iter().all(Vec::is_empty));
        assert_eq!(queued(&["Numbers 6:24 says the Lord bless you"]), [["Numbers 6:24"]]);
        assert_eq!(queued(&["Song of Solomon chapter 2 verse 4"]), [["Song of Solomon 2:4"]]);
        assert_eq!(queued(&["Moses wrote in Numbers 6 24"]), [["Numbers 6:24"]]);
        assert_eq!(queued(&["Moses counted in Numbers 6, 24"]), [["Numbers 6:24"]]);
    }

    #[test]
    fn a_later_sentence_does_not_rewrite_the_chapter() {
        for (talk, kept) in [
            ("John 3:16. What does it mean? Chapter 4 explains it", "John 3:16"),
            ("John 3:16, what does that mean? Chapter 1 says the Word", "John 3:16"),
            ("Romans 8:28. What does it mean? Verse 29 says", "Romans 8:28"),
        ] {
            assert_eq!(queued(&[talk]), [[kept]], "{talk}");
        }
    }

    #[test]
    fn first_then_john_across_fragments_is_the_epistle() {
        for talk in [
            &["Our text is First", "John 1 9"][..],
            &["Turn with me to First", "John chapter one verse nine"],
        ] {
            assert_eq!(queued(talk), [vec![], vec!["1 John 1:9".to_owned()]], "{talk:?}");
        }
        for (talk, kept) in [
            (&["Our text is Third", "John 1 4"], "3 John 1:4"),
            (&["Second", "John 1 6"], "2 John 1:6"),
            (&["Turn to First", "John 3:16"], "1 John 3:16"),
            (&["Second", "John 3:16"], "John 3:16"),
        ] {
            assert_eq!(queued(talk)[1], [kept], "{talk:?}");
        }
        assert_eq!(queued(&["Our text is First", "Corinthians 13 4"])[1], ["1 Corinthians 13:4"]);
        assert_eq!(queued(&["Turn to John 3:16"]), [["John 3:16"]]);
    }

    #[test]
    fn a_lone_number_correction_ends_a_fragment_as_a_card() {
        // "sorry, 17" and "sorry, 8" then "38" read the same, so the later verse waits.
        let found = heard(&["John 3:16, sorry, 17"]);
        assert!(found[0].iter().all(|(_, score)| *score < 0.8), "{found:?}");
    }

    #[test]
    fn a_bookless_correction_in_one_fragment_keeps_the_later_verse() {
        for (talk, kept) in [
            ("Romans 8:28, no, 8:38", "Romans 8:38"),
            ("Romans 8 28 no wait 8 38", "Romans 8:38"),
            ("John 3:16, sorry, 3:17", "John 3:17"),
        ] {
            assert_eq!(refs(&[talk]), [[kept]], "{talk}");
            assert_eq!(queued(&[talk]), [[kept]], "{talk}");
        }
    }

    #[test]
    fn a_correction_can_open_its_own_sentence() {
        for (talk, kept) in [
            ("John 3:16. Sorry, 3:17.", "John 3:17"),
            ("John 3:16. Sorry, I mean 3:17.", "John 3:17"),
            ("Psalm 23:4. No, I'm wrong", "Psalms 23:4"),
            ("John 3:16, no, the Lord says", "John 3:16"),
            ("John 3:16. What does it mean? Chapter 4 explains it", "John 3:16"),
        ] {
            assert_eq!(queued(&[talk]), [[kept]], "{talk}");
        }
    }

    #[test]
    fn talk_to_the_choir_does_not_continue_the_reference() {
        for talk in [
            &["John 3:16", "Choir, take it from verse two"][..],
            &["Romans 8:28", "Musicians, verse 3 please"],
        ] {
            assert!(heard(talk)[1].is_empty(), "{talk:?}");
        }
    }

    #[test]
    fn a_time_after_a_reference_is_a_card_at_most() {
        let found = heard(&["John 9:30 service is cancelled"]);
        assert!(found[0].iter().all(|(_, score)| *score <= GUESS), "{found:?}");
        let found = heard(&["Mark 6:30 pm tonight"]);
        assert!(found[0].iter().all(|(_, score)| *score <= GUESS), "{found:?}");
        assert_eq!(queued(&["John 9:30 says the man was born blind"]), [["John 9:30"]]);
    }

    #[test]
    fn a_range_said_with_through_to_verse_keeps_its_end() {
        let mut detector = DirectDetector::new();
        let found = detector.detect("in Matthew 28 from verse 18 through to verse 20");
        assert_eq!(found[0].verse_ref.verse_start, 18);
        assert_eq!(found[0].verse_ref.verse_end, Some(20));
    }

    #[test]
    fn and_a_count_of_something_is_not_a_second_verse() {
        for talk in ["Psalm 23:1 and 6 of the sheep were lost", "Psalm 23:1 and 6 of us"] {
            assert_eq!(queued(&[talk]), [["Psalms 23:1"]], "{talk}");
            assert_eq!(refs(&[talk]), [["Psalms 23:1"]], "{talk}");
        }
        assert_eq!(refs(&["John 3:16 and 18"]), [["John 3:16", "John 3:18"]]);
        let range = DirectDetector::new().detect("Romans 12:1 and 2");
        assert_eq!(range.len(), 1);
        assert_eq!(range[0].verse_ref.verse_end, Some(2));
    }

    #[test]
    fn verse_then_prose_does_not_queue_under_a_reference() {
        for next in ["verse 2 people were healed", "verse 3 again"] {
            assert_eq!(queued(&["Romans 8:28", next])[1], Vec::<String>::new(), "{next}");
            assert_eq!(refs(&["Romans 8:28", next])[1], Vec::<String>::new(), "{next}");
        }
        assert_eq!(queued(&["Romans 8:28", "verse 29"])[1], ["Romans 8:29"]);
        assert_eq!(queued(&["Romans 8:28", "verse 29 says"])[1], ["Romans 8:29"]);
        assert_eq!(queued(&["Romans 8:28", "and verse 31, if God be for us"])[1], ["Romans 8:31"]);
    }

    #[test]
    fn the_last_verse_in_song_talk_is_not_the_previous_verse() {
        let mut detector = DirectDetector::new();
        detector.detect("John 3:16");
        assert!(detector.detect("let's sing the last verse").is_empty());
        assert!(detector.anchor.is_none());
    }

    #[test]
    fn an_age_is_not_a_verse() {
        assert_eq!(refs(&["Happy birthday to Jude, 25 today"]), [Vec::<String>::new()]);
        assert_eq!(refs(&["Jude 24"]), [["Jude 1:24"]]);
        assert_eq!(queued(&["Turn to Jude 24"]), [["Jude 1:24"]]);
    }

    fn never_queues(said: &[&str]) -> bool {
        last_heard(said).iter().all(|name| !name.ends_with("auto"))
    }

    #[test]
    fn a_bare_verse_after_unrelated_talk_is_a_card_unless_it_steps_forward() {
        for said in [
            &["Romans 8:28", "let us stand", "verse three"][..],
            &["John 3:16", "amazing grace how sweet the sound", "verse two"],
            &["Psalm 23", "the Lord is my shepherd I shall not want", "verse two"],
            &["John 3:16", "we love that one", "verse 16"],
            &["John 3:16", "we love that one", "verse 30"],
            &["Psalm 23", "the Lord is my shepherd", "verse 1"],
        ] {
            assert!(never_queues(said), "{said:?}");
        }
        assert_eq!(
            last_heard(&["John 3:16", "amazing grace how sweet the sound", "verse two"]),
            ["John 3:2"]
        );
    }

    #[test]
    fn a_bare_verse_that_steps_forward_still_queues_after_the_verse_text() {
        let text = "For God so loved the world that he gave his only begotten Son";
        assert_eq!(last_heard(&["John 3:16", text, "verse 17"]), ["John 3:17 auto"]);
        assert_eq!(last_heard(&["John 3:16", text, "verse 21"]), ["John 3:21 auto"]);
        assert_eq!(last_heard(&["John 3:16", "verse 17"]), ["John 3:17 auto"]);
        assert_eq!(last_heard(&["Romans 8:28", "verse 29"]), ["Romans 8:29 auto"]);
        assert_eq!(last_heard(&["John 3:16", "verse 17", "verse 18"]), ["John 3:18 auto"]);
    }

    #[test]
    fn standing_talk_makes_a_bare_verse_a_card_even_when_it_steps_forward() {
        assert!(never_queues(&["Romans 8:28", "please stand with me", "verse 29"]));
        assert!(!never_queues(&["Romans 8:28", "verse 29"]));
    }

    #[test]
    fn a_second_correction_word_after_no_takes_back_the_first_reference() {
        for (said, want) in [
            ("John 3:16, no wait, John 3:17", "John 3:17"),
            ("John 3:16 no wait John 3:17", "John 3:17"),
            ("John 3:16, no, wait, John 3:17", "John 3:17"),
        ] {
            assert_eq!(refs(&[said]), [[want]], "{said}");
        }
        assert_eq!(refs(&["John 3:16 and no one else"]), [["John 3:16"]]);
    }

    #[test]
    fn a_bare_number_after_no_wait_replaces_the_verse_just_read() {
        assert_eq!(last_heard(&["John 3:16 no wait 3:17"]), ["John 3:17 auto"]);
        assert_eq!(last_heard(&["Romans 8 28 no wait 8 38"]), ["Romans 8:38 auto"]);
        assert_eq!(last_heard(&["John 3:16, no, wait, 3:17"]), ["John 3:17 auto"]);
    }

    #[test]
    fn a_time_after_a_name_book_with_no_colon_is_a_card_at_most() {
        for said in [
            "tell John nine thirty works for me",
            "meet Luke ten fifteen at the gate",
            "Mark 10 30 on Sunday",
            "we saw Mark 6 30",
            "please call Matthew 7 30",
        ] {
            assert!(never_queues(&[said]), "{said}");
        }
        assert_eq!(queued(&["Let us read John 9 30"]), [["John 9:30"]]);
    }

    #[test]
    fn at_last_and_last_of_all_do_not_point_back() {
        assert_eq!(queued(&["at last, John 3:16 says it all"]), [["John 3:16"]]);
        assert_eq!(queued(&["last of all, John 3:16 says it"]), [["John 3:16"]]);
        for said in ["last week John 3:16 said it", "last Sunday we read John 3:16"] {
            assert!(never_queues(&[said]), "{said}");
        }
        assert!(never_queues(&["last time, John 3:16 says it"]));
    }

    #[test]
    fn a_cue_ending_a_fragment_calls_for_the_book_that_opens_the_next() {
        let found = heard(&["Our text this morning is taken from", "Psalm 23"]);
        assert_eq!(found[1], [("Psalms 23:1".to_owned(), SURE_CHAPTER)]);
        assert_eq!(queued(&["Our reading is from", "John 3 16"])[1], ["John 3:16"]);
        assert_eq!(refs(&["turn with me to", "Psalm 23"])[1], ["Psalms 23:1"]);
        // No reading talk, or a cue gone stale, leaves only a card.
        for said in [
            &["She went home from", "Psalm 23"][..],
            &["Our reading is from", "let me tell you", "Psalm 23"],
        ] {
            assert!(queued(said).iter().all(Vec::is_empty), "{said:?}");
        }
    }

    #[test]
    fn a_verse_number_that_runs_on_after_a_chapter_is_a_card() {
        let found = heard(&["Romans 8", "28 and we know that all things"]);
        assert_eq!(found[1], [("Romans 8:28".to_owned(), GUESS)]);
        assert_eq!(refs(&["Romans 8", "28 people came"])[1], ["Romans 8:1"]);
    }

    #[test]
    fn and_a_verse_in_the_next_fragment_adds_the_verse_as_a_card() {
        let found = heard(&["John 3 16", "and 17"]);
        assert_eq!(found[1], [("John 3:17".to_owned(), GUESS)]);
        assert_eq!(queued(&["John 3:16 and 18"])[0], ["John 3:16", "John 3:18"]);
        for said in ["and 3 more things", "and 17 people", "and 5", "and then 17"] {
            assert!(refs(&["John 3:16", said])[1].is_empty(), "{said}");
        }
        assert!(refs(&["John 3:16", "let us stand", "and 17"])[2].is_empty());
    }

    #[test]
    fn a_marker_opening_the_next_fragment_queues_the_corrected_verse() {
        for (first, next, fixed) in [
            ("Ephesians 4 12", "no, I mean 4 32", "Ephesians 4:32"),
            ("Ephesians 4 12", "sorry, 4 32", "Ephesians 4:32"),
            ("Ephesians 4 12", "make that 4 32", "Ephesians 4:32"),
            ("Romans 8 28", "I mean 8 38", "Romans 8:38"),
            ("John 3:16", "pardon me, 3:17", "John 3:17"),
        ] {
            let found = heard(&[first, next]);
            assert_eq!(found[1], [(fixed.to_owned(), 1.0)], "{next}");
        }
        // A number with words after it may be a count, so it stays a card.
        let found = heard(&["John 3:16", "no, 17 people came"]);
        assert!(found[1].iter().all(|(_, score)| *score <= GUESS), "{found:?}");
    }

    #[test]
    fn a_chapter_talked_about_mid_sentence_is_a_card() {
        for (said, chapter) in [
            ("Genesis 3 is where sin comes into the story.", "Genesis 3:1"),
            ("Acts 2 shows us what happened at Pentecost.", "Acts 2:1"),
            ("Mark 4 has the parable of the sower.", "Mark 4:1"),
            ("Ruth 1 tells how Naomi lost everything.", "Ruth 1:1"),
            ("In John 17 Jesus prays for his disciples.", "John 17:1"),
            ("Hebrews 11 lists the heroes of faith.", "Hebrews 11:1"),
            ("James 2 talks about faith and works.", "James 2:1"),
            ("Think about what Paul says in Romans 12 about our bodies.", "Romans 12:1"),
            ("Na Matthew 6 we go read now.", "Matthew 6:1"),
            ("Daniel 3 is the story of the furnace.", "Daniel 3:1"),
            ("Na Luke 15 we dey read today.", "Luke 15:1"),
            ("In Mark 4 we see the sower.", "Mark 4:1"),
            ("James 5 speaks of patience.", "James 5:1"),
        ] {
            assert_eq!(heard(&[said])[0], [(chapter.to_owned(), GUESS)], "{said}");
        }
        // A number that counts, ranges or lists something after a name is no chapter.
        for said in [
            "Mark 2 things down before we go.",
            "Ruth 2 cars are blocking the gate.",
            "James 5 years ago was not a member here.",
            "John 3 o'clock is when we start.",
            "Numbers 12 to 20 please come forward.",
            "Numbers 5 and 6 on the form.",
            "Job 1 for the ushers is the car park.",
            "Mark 10 out of 10 for the choir.",
            "John 3 of you need to stay behind.",
            "James 6 feet tall, he can reach the light.",
            "Daniel 2 boxes are in the hall.",
            // A person, a job or a song, not a chapter.
            "Song 5 is the one we sing next.",
            "Our job 1 is the children.",
            "Mark 2 we said last week was full.",
            "James 1 he called yesterday.",
            "John 3 about the parking.",
            "Mark 3 Sarah wants to know.",
            "Mark 4 is of no use to us.",
        ] {
            assert!(refs(&[said])[0].is_empty(), "{said}");
        }
    }

    #[test]
    fn a_chapter_with_any_clause_after_it_is_a_card() {
        // A clean book name and a number that fits make a chapter whatever the clause says.
        for (said, chapter) in [
            ("Nahum 1 announces the fall of Nineveh.", "Nahum 1:1"),
            ("Zechariah 9 looks ahead to a king on a donkey.", "Zechariah 9:1"),
            ("Ezekiel 37 brings dry bones back to life.", "Ezekiel 37:1"),
            ("Lamentations 3 sounds like a man at the end of himself.", "Lamentations 3:1"),
            // A name or a word book needs "chapter", or a plain verb or a comma before its clause.
            ("James chapter 4 warns against boasting about tomorrow.", "James 4:1"),
            ("Acts chapter 12 is Peter's escape from prison.", "Acts 12:1"),
            ("Luke 24 has two friends walking to Emmaus.", "Luke 24:1"),
        ] {
            assert_eq!(heard(&[said])[0], [(chapter.to_owned(), GUESS)], "{said}");
        }
        for said in [
            "Mark 12 people signed up for the retreat.",
            "James, 3 more chairs please.",
            "Ruth 4 sandwiches went missing from the kitchen.",
            "Ezekiel 2 of them came late.",
            "Hosea 40 minutes is too long.",
            "John 3 is on the door tonight.",
        ] {
            assert!(refs(&[said])[0].is_empty(), "{said}");
        }
    }

    #[test]
    fn a_chapter_announced_with_a_few_words_after_it_is_sure() {
        for (said, chapter) in [
            ("Psalm 46, a song for the sons of Korah.", "Psalms 46:1"),
            ("Isaiah 55, an invitation to come and drink.", "Isaiah 55:1"),
            ("Psalm one hundred and three, all twenty two verses.", "Psalms 103:1"),
            ("Morning reading, Psalm 141.", "Psalms 141:1"),
            ("Revelation 22, the river of life.", "Revelation 22:1"),
            // A count of its verses says it is about to be read.
            ("Psalm 1, blessed is the man, six verses.", "Psalms 1:1"),
            ("Please rise for Isaiah chapter 40, thirty one verses.", "Isaiah 40:1"),
        ] {
            assert_eq!(heard(&[said])[0], [(chapter.to_owned(), SURE_CHAPTER)], "{said}");
        }
        // A name is still a card, and talk about a chapter is not the reading.
        for (said, chapter) in [
            ("Daniel 6, the lions' den.", "Daniel 6:1"),
            ("We loved Psalm 46, a song for the sons of Korah.", "Psalms 46:1"),
            ("Ezekiel 37 brings dry bones back to life.", "Ezekiel 37:1"),
            ("We covered Isaiah chapter 40, thirty one verses of comfort, last week.", "Isaiah 40:1"),
        ] {
            assert_eq!(heard(&[said])[0], [(chapter.to_owned(), GUESS)], "{said}");
        }
    }

    #[test]
    fn a_verse_after_a_comma_may_lead_a_sentence() {
        for (said, verse) in [
            ("Romans 5, 8 shows how God loves us.", "Romans 5:8"),
            ("Micah 6, 8 is what the Lord asks of us.", "Micah 6:8"),
        ] {
            assert_eq!(refs(&[said])[0], [verse.to_owned()], "{said}");
        }
        for said in ["Romans 5, 8 sandwiches are left.", "Micah 6, 8 people came."] {
            assert!(refs(&[said])[0].iter().all(|found| found.matches(':').count() == 1
                && !found.ends_with(":8")), "{said}");
        }
    }

    #[test]
    fn a_book_said_without_numbers_takes_the_chapter_said_next() {
        for (first, then, verse) in [
            ("The prophet Jonah.", "Chapter 2, verse 9.", "Jonah 2:9"),
            ("Our apostle John.", "Chapter 3, verse 16.", "John 3:16"),
            ("Haggai is short this morning.", "Chapter 1, verse 5.", "Haggai 1:5"),
        ] {
            assert_eq!(refs(&[first, then])[1], [verse.to_owned()], "{first} {then}");
        }
        for (first, then) in [
            ("Thank you, Mark.", "12 people stayed for lunch."),
            ("I spoke with Jonah.", "2 more chairs please."),
            ("Pastor Mark.", "Chapter 3 is about the budget."),
            ("Brother John.", "3:16 is when we start."),
            ("Acts of kindness matter.", "Chapter 2 of the handbook says so."),
        ] {
            assert!(refs(&[first, then]).iter().all(Vec::is_empty), "{first} {then}");
        }
        // A person named while a chapter is open leaves the chapter open.
        let found = refs(&["Romans 8:28.", "Thank you, Pastor Mark.", "And verse 29."]);
        assert_eq!(found[2], ["Romans 8:29"]);
    }

    #[test]
    fn the_next_verse_after_a_verse_is_the_one_after_it() {
        for (verse, then, next) in [
            ("Romans 12:1.", "Now the next verse.", "Romans 12:2"),
            ("John 1:1.", "And the verse after that.", "John 1:2"),
            ("Acts 2:38.", "Look at the following verse.", "Acts 2:39"),
            ("Mark 4:3-5.", "Then the next verse.", "Mark 4:6"),
        ] {
            assert_eq!(refs(&[verse, then])[1], [next.to_owned()], "{verse} {then}");
        }
        for (verse, then) in [
            ("Psalm 117:2.", "Now the next verse."),
            ("Romans 12:1.", "Let us sing the next verse."),
            ("Romans 12.", "Now the next verse."),
            ("Romans 12:1.", "The next verse, verse 9."),
        ] {
            assert!(!refs(&[verse, then])[1].iter().any(|found| found.ends_with(":2")
                || found.starts_with("Psalms")), "{verse} {then}");
        }
    }

    #[test]
    fn the_next_verse_follows_reading_mode() {
        let mut detector = DirectDetector::new();
        detector.detect("Romans 12:1.");
        // Reading mode followed the reader on to verse 3.
        detector.follow_reading(45, 12, 3);
        let found = detector.detect("Now the next verse.");
        let names: Vec<_> = found.iter().map(|d| (d.verse_ref.chapter, d.verse_ref.verse_start)).collect();
        assert_eq!(names, [(12, 4)]);
        // Reading in another book leaves the newest verse alone.
        detector.follow_reading(43, 3, 16);
        assert_eq!(detector.recent_detections().front().map(|v| v.verse_start), Some(4));
    }

    #[test]
    fn each_verse_said_again_in_a_list_is_heard() {
        assert_eq!(
            refs(&["Deuteronomy 6, verse 4, verse 5 and verse 9."])[0],
            ["Deuteronomy 6:4", "Deuteronomy 6:5", "Deuteronomy 6:9"]
        );
    }

    #[test]
    fn a_bare_chapter_said_alone_is_heard() {
        for (said, chapter, confidence) in [
            ("Revelation 21.", "Revelation 21:1", SURE_CHAPTER),
            ("Acts 4.", "Acts 4:1", SURE_CHAPTER),
            ("Judges seven.", "Judges 7:1", SURE_CHAPTER),
            ("Daniel 2.", "Daniel 2:1", GUESS),
            ("Mark 10.", "Mark 10:1", GUESS),
        ] {
            assert_eq!(heard(&[said])[0], [(chapter.to_owned(), confidence)], "{said}");
        }
        for said in ["Mark, 10.", "Number 6.", "Acts 4 people.", "Song 5.", "job 3."] {
            assert!(refs(&[said])[0].is_empty(), "{said}");
        }
    }

    #[test]
    fn a_misheard_gospel_name_with_a_verse_is_a_card() {
        for (said, verse) in [
            ("Mathew 6:33.", "Matthew 6:33"),
            ("Mathew 5:14 says we are the light.", "Matthew 5:14"),
            // The numbers apart, ending the sentence.
            ("Mathew 18 20.", "Matthew 18:20"),
            ("Matthews 11, 28.", "Matthew 11:28"),
            ("Mathew 7 7", "Matthew 7:7"),
        ] {
            assert_eq!(heard(&[said])[0], [(verse.to_owned(), GUESS)], "{said}");
        }
        // The same spelling is a person before a count, a time or a comma.
        for said in [
            "Mathew, 3 more chairs please.",
            "Mathew 6:30 at the gate.",
            "Mathew, 6:33.",
            "Mathew 5 minutes.",
            "Mathew 10 30.",
            "Mathews 2, 3 of them came.",
            "Mathew 3 4 chairs.",
            "Mathew 12 14 and Sarah.",
        ] {
            assert!(refs(&[said])[0].is_empty(), "{said}");
        }
    }

    #[test]
    fn a_service_reading_announced_by_name_is_a_sure_chapter() {
        for (said, chapter) in [
            ("The call to worship is from Psalm 100.", "Psalms 100:1"),
            ("Our responsive reading is Psalm 24.", "Psalms 24:1"),
            ("The Old Testament lesson is Isaiah 40.", "Isaiah 40:1"),
            ("Our epistle this morning is Colossians 3.", "Colossians 3:1"),
            ("The gospel reading is Luke 15.", "Luke 15:1"),
            ("Our text for today is John 15.", "John 15:1"),
            ("The New Testament reading is Acts 2.", "Acts 2:1"),
            ("Open Galatians 4.", "Galatians 4:1"),
        ] {
            assert_eq!(heard(&[said])[0], [(chapter.to_owned(), SURE_CHAPTER)], "{said}");
        }
        // Nothing names a reading before "is", so a name stays a name.
        for said in [
            "The man at the door is John, 15 minutes early.",
            "Our leader is Mark 2 days a week.",
        ] {
            assert!(refs(&[said])[0].is_empty(), "{said}");
        }
    }

    #[test]
    fn a_verse_to_start_from_after_the_chapter_is_the_verse() {
        for (said, verse) in [
            ("Ruth chapter 1, we start from verse 15.", "Ruth 1:15"),
            ("Acts chapter 9, we'll begin at verse 3.", "Acts 9:3"),
            ("Psalm 91, let us begin from verse 9.", "Psalms 91:9"),
        ] {
            assert_eq!(queued(&[said]), [[verse]], "{said}");
        }
        assert_eq!(refs(&["Lesson 4, we start from page 10."])[0], Vec::<String>::new());
    }

    #[test]
    fn a_chapter_corrected_to_another_of_its_book_stays_as_a_card() {
        for (first, next, old, fixed) in [
            ("Turn to Romans 5.", "I mean Romans 6.", "Romans 5:1", "Romans 6:1"),
            ("Open Galatians 4.", "Sorry, Galatians 5.", "Galatians 4:1", "Galatians 5:1"),
            ("Psalm 22.", "No, Psalm 23.", "Psalms 22:1", "Psalms 23:1"),
        ] {
            let found = heard(&[first, next]);
            assert_eq!(found[1][0], (old.to_owned(), GUESS), "{first} {next}");
            assert_eq!(found[1][1].0, fixed, "{first} {next}");
        }
        // Said again, the same chapter goes out once.
        assert_eq!(refs(&["Turn to Romans 5.", "Romans 5."])[1], ["Romans 5:1"]);
    }

    #[test]
    fn a_correction_in_a_later_fragment_replaces_the_verse_as_a_card() {
        for said in [
            &["John 3:16", "sorry", "3:17"][..],
            &["John 3:16", "no wait", "17"],
        ] {
            assert_eq!(heard(said).last().unwrap(), &[("John 3:17".to_owned(), GUESS)], "{said:?}");
        }
        for said in ["5 minutes", "17 people", "we love that"] {
            assert!(refs(&["John 3:16", "sorry", said])[2].is_empty(), "{said}");
        }
        assert!(refs(&["John 3:16", "sorry", "", "5 minutes"])[3].is_empty());
    }

    /// Every reference found per fragment, ranges as "Book C:V-V", with its score.
    fn spans(fragments: &[&str]) -> Vec<Vec<(String, f64)>> {
        let mut detector = DirectDetector::new();
        fragments
            .iter()
            .map(|text| {
                detector
                    .detect(text)
                    .into_iter()
                    .map(|found| {
                        let verse = &found.verse_ref;
                        let end = verse.verse_end.map(|end| format!("-{end}")).unwrap_or_default();
                        let name = format!(
                            "{} {}:{}{end}",
                            verse.book_name, verse.chapter, verse.verse_start
                        );
                        (name, found.confidence)
                    })
                    .collect()
            })
            .collect()
    }

    #[test]
    fn a_range_finished_in_the_next_fragment_with_verse_is_a_card_never_the_end_alone() {
        for (first, next, range) in [
            ("Psalm 91 verse 1", "to verse 4", "Psalms 91:1-4"),
            ("Psalm 91:1", "through verse 4", "Psalms 91:1-4"),
            ("John 3:16", "to verse 18", "John 3:16-18"),
            ("John 3:16", "down to verse 21", "John 3:16-21"),
            ("John 3:16", "up to verse 20", "John 3:16-20"),
            ("John 3:16", "on to verse 20", "John 3:16-20"),
            ("John 3:16", "till verse 20", "John 3:16-20"),
            ("John 3:16", "until verses 20", "John 3:16-20"),
            ("John 3:16", "through to verse 18", "John 3:16-18"),
            ("John 3:16", "till 18", "John 3:16-18"),
            ("John 3:16", "until 18", "John 3:16-18"),
            ("John 3:16", "down to 21", "John 3:16-21"),
            ("John 3:16", "up to 20", "John 3:16-20"),
            ("John 3:16", "on to 20", "John 3:16-20"),
            ("John 3:16", "through 18", "John 3:16-18"),
        ] {
            let found = spans(&[first, next]);
            assert_eq!(found[1], [(range.to_owned(), GUESS)], "{first} / {next}");
        }
    }

    #[test]
    fn a_verse_after_a_range_lead_that_cannot_be_a_range_queues_nothing() {
        for next in ["to verse 4", "to verse 16", "to verse 99", "to verse 20 and then we sing"] {
            let found = spans(&["John 3:16", next]);
            assert!(found[1].is_empty(), "{next}: {:?}", found[1]);
        }
        let found = spans(&["John 3:16", "to verse 18 let us sing"]);
        assert!(found[1].is_empty());
    }

    #[test]
    fn a_range_said_in_one_fragment_and_a_plain_next_verse_are_unchanged() {
        assert_eq!(spans(&["Psalm 91 verse 1 to verse 4"])[0], [("Psalms 91:1-4".to_owned(), 1.0)]);
        assert_eq!(spans(&["John 3:16 through verse 18"])[0], [("John 3:16-18".to_owned(), 1.0)]);
        assert_eq!(spans(&["John 3:16", "verse 17"])[1], [("John 3:17".to_owned(), 1.0)]);
        assert_eq!(
            spans(&["Romans 8:28", "let us stand", "verse three"])[2],
            [("Romans 8:3".to_owned(), GUESS)]
        );
        // A chapter after "to" is still a chapter.
        assert!(spans(&["John 3:16", "to chapter 5"])[1].iter().all(|(_, score)| *score < 0.8));
    }

    #[test]
    fn a_count_noun_after_book_chapter_verse_with_no_marker_is_a_card() {
        for said in [
            "Matthew 25 10 virgins",
            "In Matthew 25 5 talents were given",
            "Luke 17 10 lepers",
            "Mark 8 7 baskets",
            "Matthew 26 30 pieces of silver",
            "Matthew 14 5 loaves and 2 fishes",
            "Luke 15 4 sheep",
        ] {
            let found = heard(&[said]);
            assert_eq!(found[0].len(), 1, "{said}");
            assert_eq!(found[0][0].1, GUESS, "{said}");
        }
        // After "Matthew" in the last fragment the same count is still a card.
        let found = heard(&["turn to Matthew", "25 10 virgins"]);
        assert!(found[1].iter().all(|(_, score)| *score < 0.8), "{found:?}");
    }

    #[test]
    fn a_verse_with_a_verb_a_name_or_a_stop_after_it_still_queues() {
        for said in [
            "John 3 16 says",
            "Romans 8 28 tells us",
            "Psalm 23 1 reads",
            "John 3 16 teaches us",
            "John 3 16 Jesus said",
            "Genesis 1 1 In the beginning",
            "John 3:16 virgins",
            "Matthew 25 verse 10 virgins",
        ] {
            let found = heard(&[said]);
            assert!(found[0].iter().any(|(_, score)| *score >= 0.8), "{said}: {found:?}");
        }
    }

    #[test]
    fn more_reading_words_call_for_a_book_that_is_also_a_name() {
        for said in [
            &["The reading is from John", "chapter 3 verse 16"][..],
            &["Our first reading is from Acts", "2:38"],
            &["The scripture reading is from Acts", "chapter 2 verse 38"],
            &["Our scripture is Acts", "chapter 2 verse 38"],
            &["The lesson is from John", "chapter 3 verse 16"],
        ] {
            let last = heard(said).pop().unwrap();
            assert_eq!(last.len(), 1, "{said:?}");
            assert!(last[0].1 >= 0.8, "{said:?}");
        }
        let found =
            refs(&["The scripture reading is from Acts", "chapter two", "verse thirty-eight"]);
        assert_eq!(found[2], ["Acts 2:38"]);
        assert_eq!(refs(&["This is taken from Acts 2:38"])[0], ["Acts 2:38"]);
        // Without the cue the same words are talk.
        assert!(refs(&["John is from Ghana", "chapter 3 verse 16"])[0].is_empty());
        assert!(refs(&["Acts of kindness", "chapter 2 verse 38"])[0].is_empty());
    }

    #[test]
    fn a_book_called_with_its_plural_name_shows_the_chapter_said_next() {
        for said in [
            &["taken from the book of Psalms,", "Psalm 23"][..],
            &["Our text this morning is taken from the book of Psalms,", "Psalm 23"],
        ] {
            let found = heard(said);
            assert_eq!(found[1], [("Psalms 23:1".to_owned(), SURE_CHAPTER)], "{said:?}");
        }
        // Named alone, as its own sentence, the chapter is the text.
        assert_eq!(heard(&["Psalm 23"])[0], [("Psalms 23:1".to_owned(), SURE_CHAPTER)]);
    }

    #[test]
    fn actually_takes_back_the_reference_before_it_when_a_new_one_follows() {
        assert_eq!(
            queued(&["Let's turn to Romans 8:28. Actually, let's go to Romans 12:1"]),
            [["Romans 12:1"]]
        );
        assert_eq!(queued(&["Romans 8:28 actually, Romans 12:1"]), [["Romans 12:1"]]);
        // Said as plain talk, "actually" takes nothing back.
        assert_eq!(queued(&["Romans 8:28 actually says"]), [["Romans 8:28"]]);
        assert_eq!(queued(&["Romans 8:28 is actually our verse"]), [["Romans 8:28"]]);
        // Nothing says why a second reference follows, so the first is a card.
        assert_eq!(queued(&["Romans 8:28 actually echoes Genesis 50:20"]), [["Genesis 50:20"]]);
    }

    #[test]
    fn a_spoken_epistle_is_never_the_gospel() {
        for (said, book) in [
            ("The first epistle of John, chapter 1 verse 9", "1 John 1:9"),
            ("First letter of John 4:8", "1 John 4:8"),
            ("the first epistle of John chapter 4 verse 8", "1 John 4:8"),
            ("1st John 1:9", "1 John 1:9"),
            ("1ˢᵗ John 1:9", "1 John 1:9"),
            ("second letter to the Corinthians 5:17", "2 Corinthians 5:17"),
            ("Paul's first letter to Timothy 2:5", "1 Timothy 2:5"),
            ("Peter's second letter 1:3", "2 Peter 1:3"),
            ("the second epistle of Peter 1:3", "2 Peter 1:3"),
            ("the book of First Kings 3:5", "1 Kings 3:5"),
        ] {
            assert_eq!(queued(&[said]), [[book]], "{said}");
        }
        assert_eq!(queued(&["John 3:16"]), [["John 3:16"]]);
        assert_eq!(heard(&["the Gospel of John chapter 3"])[0][0].0, "John 3:1");
    }

    #[test]
    fn an_epistle_with_no_number_drops_john() {
        for said in ["the epistle of John 3:16", "the letter of John chapter 3 verse 16"] {
            assert!(heard(&[said])[0].is_empty(), "{said}");
        }
    }

    #[test]
    fn more_correction_phrases_replace_the_first_verse() {
        for said in [
            "John 3:16, pardon me, 3:17",
            "John 3:16, my bad, 3:17",
            "John 3:16, oh I'm wrong, it's 3:17",
            "John 3:16, let me correct myself, John 3:17",
        ] {
            assert_eq!(queued(&[said]), [["John 3:17"]], "{said}");
        }
    }

    #[test]
    fn the_phrase_in_the_next_fragment_corrects() {
        for next in ["pardon me, 3:17", "my bad, 3:17", "let me correct myself, 3:17"] {
            let found = heard(&["John 3:16", next]);
            assert_eq!(found[1], [("John 3:17".to_owned(), 1.0)], "{next}");
        }
    }

    #[test]
    fn a_phrase_far_from_the_second_reference_does_not_drop_the_first() {
        for said in [
            "John 3:16 is what Jesus meant when he said Romans 5:8",
            "Read John 3:16. My bad, I skipped Romans 5:8 too",
            "John 3:16, I am wrong about this, Romans 5:8 is clearer",
        ] {
            assert_eq!(queued(&[said]), [["John 3:16", "Romans 5:8"]], "{said}");
        }
        // What the detector read before the shared list still corrects anywhere.
        for said in ["John 3:16 sorry Romans 5:8", "John 3:16 I mean Romans 5:8"] {
            assert_eq!(queued(&[said]), [["Romans 5:8"]], "{said}");
        }
    }

    #[test]
    fn a_letter_word_right_before_john_does_not_drop_it() {
        assert_eq!(queued(&["In his letter John 3:16 is quoted"]), [["John 3:16"]]);
    }

    #[test]
    fn an_epistle_split_across_fragments_is_never_the_gospel() {
        for (first, next, book) in [
            ("the first epistle of", "John 1:9", "1 John 1:9"),
            ("the first letter of", "John chapter 4 verse 8", "1 John 4:8"),
            ("First epistle", "of John 4:8", "1 John 4:8"),
            ("first epistle of", "John 1:9", "1 John 1:9"),
            ("1ˢᵗ", "John 1:9", "1 John 1:9"),
            ("1st", "John 1:9", "1 John 1:9"),
            ("the second letter of", "John 1:5", "2 John 1:5"),
        ] {
            let found = queued(&[first, next]);
            assert_eq!(found[1], [book], "{first} / {next}");
            assert!(found[0].is_empty(), "{first}");
        }
        assert_eq!(queued(&["Let's read", "John 3:16"])[1], ["John 3:16"]);
    }

    #[test]
    fn his_first_letter_leaves_the_gospel() {
        let found = queued(&[
            "in the Gospel of John chapter 3",
            "and in his first letter chapter 4 verse 8",
        ]);
        assert_eq!(found[1], ["1 John 4:8"]);
        assert!(queued(&["in his first epistle, chapter 4 verse 8"])[0].is_empty());
        assert_eq!(queued(&["In his letter John 3:16"]), [["John 3:16"]]);
    }

    #[test]
    fn a_time_after_a_correction_is_not_a_verse() {
        for said in [
            "Luke 15:11, sorry, it's 11 30 already",
            "John 3:16, sorry, it's 9 30, we must close",
            "John 3:16, my bad, it's 9 30",
        ] {
            let found = queued(&[said]);
            assert!(found[0].len() == 1 && !found[0][0].ends_with(":30"), "{said}: {found:?}");
        }
        assert_eq!(queued(&["John 3:16, oh I'm wrong, it's 3:17"]), [["John 3:17"]]);
        let found = heard(&["Romans 8:28", "I'm wrong.", "It's 8:38"]);
        assert_eq!(found[2][0].0, "Romans 8:38");
    }

    #[test]
    fn pardon_only_corrects_right_before_the_next_reference() {
        assert_eq!(
            queued(&["John 3:16. Pardon me, I skipped Romans 5:8"]),
            [["John 3:16", "Romans 5:8"]]
        );
        assert_eq!(queued(&["John 3:16, my bad, that was John 3:17"]), [["John 3:17"]]);
        assert_eq!(queued(&["John 3:16, pardon me, that was John 3:17"]), [["John 3:17"]]);
    }

    #[test]
    fn a_bare_pair_after_its_is_a_time_but_after_i_mean_a_correction() {
        for said in [
            "John 3:16, sorry, it's 11 30 already",
            "John 3:16, sorry, it's 4 16",
            "John 3:16, it is 4 16",
        ] {
            assert_eq!(queued(&[said]), [["John 3:16"]], "{said}");
        }
        for said in [
            "John 3:16, sorry, I mean 4 16",
            "John 3:16, sorry, 4 16",
            "John 3:16, I meant 4 16",
            "John 3:16, sorry, it's 4:16",
        ] {
            assert_eq!(queued(&[said]), [["John 4:16"]], "{said}");
        }
    }

    #[test]
    fn an_unnumbered_letter_split_across_fragments_is_not_the_gospel() {
        for (first, next) in [
            ("the epistle of", "John 1:9"),
            ("The Letter of", "John 3:16"),
            ("in his epistle", "John 3:16"),
            ("his epistle,", "John 3:16"),
        ] {
            assert!(queued(&[first, next])[1].is_empty(), "{first} / {next}");
        }
        // One fragment says the same, and a plain letter or a full stop is no cue.
        assert!(queued(&["the epistle of John 1:9"])[0].is_empty());
        assert_eq!(queued(&["He wrote a letter", "John 3:16 says"])[1], ["John 3:16"]);
        assert_eq!(queued(&["the epistle.", "John 3:16"])[1], ["John 3:16"]);
    }

    /// Joins `first`, `mark` and `rest` four ways of punctuating, three ways of
    /// splitting fragments, as written and lower case. `check` gets the fragments.
    fn grid(first: &str, mark: &str, rest: &str, mut check: impl FnMut(&[&str], usize)) {
        for sep in [", ", ". ", " ", " - "] {
            for split in 0..3 {
                let text = match split {
                    0 => format!("{first}{sep}{mark}{sep}{rest}"),
                    1 => format!("{first} || {mark}{sep}{rest}"),
                    _ => format!("{first}{sep}{mark} || {rest}"),
                };
                for text in [text.clone(), text.to_lowercase()] {
                    let fragments: Vec<&str> = text.split(" || ").collect();
                    check(&fragments, split);
                }
            }
        }
    }

    fn all_queued(fragments: &[&str]) -> Vec<String> {
        queued(fragments).into_iter().flatten().collect()
    }

    #[test]
    fn grid_a_correction_queues_the_corrected_verse_or_nothing_new() {
        for (mark, _) in parser::marker_texts() {
            grid("John 3 16", &mark, "4 16", |fragments, _| {
                let got = all_queued(fragments);
                let ok = got.iter().all(|v| v == "John 3:16" || v == "John 4:16");
                assert!(ok, "{fragments:?}: {got:?}");
            });
            grid("John 3:16", &mark, "3:17", |fragments, _| {
                let got = all_queued(fragments);
                let ok = got.iter().all(|v| v == "John 3:16" || v == "John 3:17");
                assert!(ok, "{fragments:?}: {got:?}");
            });
        }
    }

    #[test]
    fn grid_e_a_time_after_a_marker_never_queues() {
        for (mark, _) in parser::marker_texts() {
            for rest in ["it's 3 30 already", "it's 3:30 now", "it's 12:15", "it's 10 to 12"] {
                grid("John 3 16", &mark, rest, |fragments, _| {
                    let got = all_queued(fragments);
                    assert!(got.iter().all(|v| v == "John 3:16"), "{fragments:?}: {got:?}");
                });
            }
        }
    }

    #[test]
    fn grid_f_words_between_a_letter_and_john_are_skipped() {
        let skips =
            ["St", "St.", "Saint", "the apostle", "general", ",", ":", "-", "um", "uh", "er"];
        for skip in skips {
            for lead in ["The first epistle of", "In the first letter", "the first letter of"] {
                let text = format!("{lead} {skip} John 4 8");
                for case in [text.clone(), text.to_lowercase()] {
                    let got = all_queued(&[&case]);
                    assert!(!got.iter().any(|v| v == "John 4:8"), "{case}: {got:?}");
                }
                let apart = [format!("{lead} {skip}"), "John 4 8".to_owned()];
                let got = all_queued(&[&apart[0], &apart[1]]);
                assert!(!got.iter().any(|v| v == "John 4:8"), "{apart:?}: {got:?}");
                let apart = [lead.to_owned(), format!("{skip} John 4 8")];
                let got = all_queued(&[&apart[0], &apart[1]]);
                assert!(!got.iter().any(|v| v == "John 4:8"), "{apart:?}: {got:?}");
            }
        }
    }

    #[test]
    fn a_letter_of_another_author_does_not_carry_to_john() {
        for owner in ["Paul's", "Peter's", "my", "Paul in his"] {
            let said = format!("In {owner} first letter");
            let got = queued(&["John 3:16", &said, "verse 4"]);
            assert!(got[2].is_empty(), "{owner}: {got:?}");
        }
    }

    #[test]
    fn grid_unknown_fillers_between_two_verses_leave_a_card() {
        for word in ["uh", "ehm", "eh", "honestly", "listen", "brethren", "church", "or"] {
            let said = format!("John 3 16, {word}, 3 17");
            let got = last_heard(&[&said]);
            assert!(!got.iter().any(|name| name.ends_with("auto")), "{said}: {got:?}");
        }
        for said in ["Romans 8 28 or 8 38", "Romans 8 28, maybe 38", "Romans 8 28, possibly"] {
            let got = last_heard(&[said]);
            assert!(!got.iter().any(|name| name.ends_with("auto")), "{said}: {got:?}");
        }
    }

    #[test]
    fn a_hedge_after_a_fixed_verse_keeps_it_a_card() {
        let got = last_heard(&["John 3 16, sorry, 3 17 maybe"]);
        assert!(!got.iter().any(|name| name.ends_with("auto")), "{got:?}");
    }

    #[test]
    fn make_that_and_sorry_church_pick_the_second_verse() {
        for said in ["John 3 16, make that 3 17", "John 3 16, sorry church, 3 17"] {
            assert_eq!(last_heard(&[said]), ["John 3:17 auto"], "{said}");
        }
    }

    #[test]
    fn a_fix_that_names_a_book_holds_the_first_verse_back() {
        let got = heard(&["John 3 16, sorry, Romans", "8 28"]);
        assert!(got[0].iter().all(|(_, score)| *score < 0.8), "{got:?}");
        let romans = got[1].iter().any(|(name, score)| name == "Romans 8:28" && *score >= 0.8);
        assert!(romans, "{got:?}");
    }

    #[test]
    fn plain_verse_calls_keep_their_queue() {
        assert_eq!(last_heard(&["Turn with me to John 3 16"]), ["John 3:16 auto"]);
        assert_eq!(last_heard(&["John 3 16 says"]), ["John 3:16 auto"]);
        assert_eq!(queued(&["John 3:16", "verse 17"])[1], ["John 3:17"]);
        assert!(queued(&["Psalm 91 verse 1", "to verse 4"])[1].is_empty());
    }

    #[test]
    fn a_plan_word_explains_a_second_verse_like_and_does() {
        for (said, first) in [
            ("John 3 16, then 17", "John 3:16"),
            ("Romans 8 28, then 8 29", "Romans 8:28"),
            ("Matthew 6 9 then 6 10", "Matthew 6:9"),
            ("Romans 8 28 followed by 8 29", "Romans 8:28"),
            ("John 3 16, and 3 17", "John 3:16"),
        ] {
            assert_eq!(last_heard(&[said]), [format!("{first} auto")], "{said}");
        }
    }

    #[test]
    fn plain_verse_calls_stay_queued_with_whatever_follows() {
        for (said, first) in [
            ("Turn with me to John 3 16", "John 3:16"),
            ("John 3 16 says", "John 3:16"),
            ("Open your Bibles to Romans 8 28", "Romans 8:28"),
            ("Psalm 23 1 to 6", "Psalms 23:1"),
            ("Romans 8 28 through 39", "Romans 8:28"),
            ("John 3 16 and 17", "John 3:16"),
            ("John 3 16, it's a famous verse", "John 3:16"),
            ("Genesis 1 1, in the beginning God created", "Genesis 1:1"),
            ("John chapter 3 verse 16", "John 3:16"),
            ("Acts 2 38, 2 people were baptised", "Acts 2:38"),
            ("Isaiah 53 5, 7 days later", "Isaiah 53:5"),
            ("John 3 16 at 10 30 we will pray", "John 3:16"),
            ("Matthew 5 3, the beatitudes, 12 of them", "Matthew 5:3"),
            ("John 3 16, please stand", "John 3:16"),
            ("John 3 16, Pastor Mensah will read", "John 3:16"),
            ("First Corinthians 13 4 to 7", "1 Corinthians 13:4"),
            ("John 3 16, page 245", "John 3:16"),
            ("John 3 16, the first and last verse", "John 3:16"),
            ("John 3 16, 3 stanzas", "John 3:16"),
            ("Look at Ephesians 2 8, 3 points", "Ephesians 2:8"),
            ("Romans 5 8, then we pray", "Romans 5:8"),
        ] {
            assert_eq!(last_heard(&[said]), [format!("{first} auto")], "{said}");
        }
        assert_eq!(
            last_heard(&["Read John 3 16, then Romans 5 8"]),
            ["John 3:16 auto", "Romans 5:8 auto"]
        );
        assert_eq!(
            last_heard(&["John 3 16, then Romans 5 8, then Psalm 23 1"]),
            ["John 3:16 auto", "Romans 5:8 auto", "Psalms 23:1 auto"]
        );
    }

    #[test]
    fn a_second_bare_reference_after_unlisted_words_is_only_a_card() {
        for between in ["my friend", "right here", "so quietly", "in the morning"] {
            let one = format!("Romans 8 28, {between}, 8 38");
            assert_eq!(all_queued(&[&one]), Vec::<String>::new(), "{one}");
        }
        for between in ["um", "church", "everyone"] {
            let first = format!("Romans 8 28, {between},");
            let split = [first.as_str(), "8 38"];
            assert!(!all_queued(&split).contains(&"Romans 8:28".to_string()), "{split:?}");
        }
    }

    #[test]
    fn a_second_reference_that_names_its_book_after_unlisted_words_is_a_card_too() {
        for between in ["my friend", "quietly", "right here"] {
            let one = format!("John 3 16, {between}, Romans 5 8");
            assert_eq!(all_queued(&[&one]), ["Romans 5:8"], "{one}");
        }
        assert_eq!(all_queued(&["John 3 16, my brother, Romans 5 8"]), ["Romans 5:8"]);
    }

    #[test]
    fn a_connector_keeps_both_references_queued() {
        for connector in ["and then", "then", "followed by", "after that", "next", "plus", "also"] {
            let named = format!("John 3 16, {connector} Romans 5 8");
            assert_eq!(all_queued(&[&named]), ["John 3:16", "Romans 5:8"], "{named}");
            let bare = format!("John 3 16, {connector} 17");
            assert!(all_queued(&[&bare]).contains(&"John 3:16".to_string()), "{bare}");
        }
        for connector in ["as well as", "plus"] {
            let named = format!("John 3 16 {connector} Romans 5 8");
            assert_eq!(all_queued(&[&named]), ["John 3:16", "Romans 5:8"], "{named}");
        }
        assert_eq!(
            all_queued(&["read Romans 8 28, then we sing 63"]),
            ["Romans 8:28"]
        );
    }

    #[test]
    fn a_range_or_repeat_keeps_the_reference_queued() {
        for text in ["John 3 16 to 18", "John 3 16 and 17", "John 3 16, 3 16"] {
            assert!(all_queued(&[text]).contains(&"John 3:16".to_string()), "{text}");
        }
    }

    #[test]
    fn verse_n_after_a_reference_is_a_second_item() {
        for between in ["my friend", "quietly", "church"] {
            let one = format!("Romans 8 28, {between}, verse 38");
            assert!(!all_queued(&[&one]).contains(&"Romans 8:28".to_string()), "{one}");
            let chapter = format!("Romans 8 28, {between}, chapter 5 verse 8");
            assert!(!all_queued(&[&chapter]).contains(&"Romans 8:28".to_string()), "{chapter}");
        }
        let split = ["Romans 8 28, church,", "verse 38"];
        assert!(!all_queued(&split).contains(&"Romans 8:28".to_string()));
        let split = ["Romans 8 28, church,", "chapter 5 verse 8"];
        assert!(!all_queued(&split).contains(&"Romans 8:28".to_string()));
        assert!(all_queued(&["Romans 8 28, then verse 38"]).contains(&"Romans 8:28".to_string()));
    }

    #[test]
    fn a_reference_ending_on_a_filler_waits_for_the_next_fragment() {
        for tail in ["um,", "uh,", "church,", "everyone,"] {
            let first = format!("Romans 8 28, {tail}");
            let none = heard(&[&first, "let us pray"]);
            assert!(none[0].iter().all(|(_, score)| *score < 0.8), "{first}");
            assert!(none[1].iter().any(|(name, score)| name == "Romans 8:28" && *score >= 0.8));
        }
        let second = heard(&["Romans 8 28, church,", "8 38"]);
        assert!(second.iter().flatten().all(|(name, score)| name != "Romans 8:28" || *score < 0.8));
    }

    fn steps(detector: &mut DirectDetector, steps: &[(&str, u64)]) -> Vec<Vec<(String, f64)>> {
        let start = Instant::now();
        steps
            .iter()
            .map(|(text, at)| {
                let now = start + Duration::from_secs(*at);
                let found = detector.detect_at(text, now);
                found
                    .into_iter()
                    .map(|found| (found.verse_ref.book_name, found.confidence))
                    .collect()
            })
            .collect()
    }

    fn full(found: &[(String, f64)], name: &str) -> bool {
        found.iter().any(|(said, score)| said.starts_with(name) && *score >= 0.8)
    }

    #[test]
    fn a_held_reference_is_decided_by_a_fragment_until_it_is_too_old() {
        for (second, at, queued) in [("let us pray", 4, true), ("let us pray", 9, true),
            ("let us pray", 11, true), ("let us pray", 18, true), ("let us pray", 25, false)]
        {
            let got = steps(&mut DirectDetector::new(), &[("Romans 8 28, um,", 0), (second, at)]);
            assert!(!full(&got[0], "Romans"), "{got:?}");
            assert_eq!(full(&got[1], "Romans"), queued, "{at}: {got:?}");
        }
    }

    fn after_silence(held: &[(&str, u64)], tick: u64) -> Vec<(String, f64)> {
        let mut detector = DirectDetector::new();
        steps(&mut detector, held);
        let now = Instant::now() + Duration::from_secs(tick);
        detector.release_held(now).into_iter()
            .map(|found| (found.verse_ref.book_name, found.confidence)).collect()
    }

    #[test]
    fn a_trailing_reference_is_released_when_time_passes_with_no_fragment() {
        for first in ["Turn to John 3 16, church", "Romans 8 28, um,", "John 3 16,"] {
            let book = if first.starts_with('R') { "Romans" } else { "John" };
            assert!(after_silence(&[(first, 0)], 5).is_empty(), "{first}");
            assert!(full(&after_silence(&[(first, 0)], 11), book), "{first}");
            assert!(full(&after_silence(&[(first, 0)], 18), book), "{first}");
            assert!(after_silence(&[(first, 0)], 25).is_empty(), "{first}");
            // The same detection the next plain fragment releases.
            let next = steps(&mut DirectDetector::new(), &[(first, 0), ("let us pray", 9)]);
            assert_eq!(after_silence(&[(first, 0)], 11), next[1], "{first}");
        }
    }

    #[test]
    fn a_reference_is_released_by_time_only_once() {
        let mut detector = DirectDetector::new();
        detector.detect_at("Turn to John 3 16, church", Instant::now());
        let at = |s| Instant::now() + Duration::from_secs(s);
        assert_eq!(detector.release_held(at(11)).len(), 1);
        assert!(detector.release_held(at(12)).is_empty());
        assert!(detector.detect("let us pray").is_empty());
    }

    #[test]
    fn a_split_no_not_one_quotes_the_verse_and_queues_like_the_joined_form() {
        let mut detector = DirectDetector::new();
        detector.detect("Turn to Romans 3:10, no,");
        let found = detector.detect("not one");
        assert!(found.iter().any(|d| d.verse_ref.book_name == "Romans" && d.confidence > GUESS));
        let today = DirectDetector::new().detect("Turn to Romans 3:10, no, not today");
        assert!(today.iter().all(|d| d.confidence <= GUESS));
    }

    #[test]
    fn a_reference_held_by_an_open_refusal_or_correction_is_not_released_by_time() {
        for first in ["John 3 16, not", "John 3 16, I mean", "Romans 8 28, sorry, Romans",
            "Turn to John 3 16, no,"]
        {
            for tick in [5, 11, 30] {
                let got = after_silence(&[(first, 0)], tick);
                assert!(!full(&got, "John") && !full(&got, "Romans"), "{first} {tick}: {got:?}");
            }
        }
    }

    #[test]
    fn a_hold_kept_alive_by_connectors_still_ends_a_window_after_it_began() {
        let held = [("Turn to John 3 16, and", 0), ("and", 6)];
        let mut plain = held.to_vec();
        plain.push(("let us pray", 9));
        assert!(full(&steps(&mut DirectDetector::new(), &plain)[2], "John"));
        plain[2] = ("let us pray", 12);
        let got = steps(&mut DirectDetector::new(), &plain);
        assert!(!full(&got[2], "John"), "{got:?}");
        // A bare "and" is still open when time passes, so it stays a card.
        assert!(after_silence(&held, 11).is_empty());
    }

    #[test]
    fn a_stale_hold_is_dropped_not_released_long_after_the_window() {
        assert!(after_silence(&[("Turn to John 3 16, church", 0)], 70).is_empty());
    }

    #[test]
    fn a_filler_keeps_the_hold_but_not_past_the_late_limit() {
        let got = steps(&mut DirectDetector::new(),
            &[("Romans 8 28, um,", 0), ("uh", 5), ("let us pray", 8)]);
        assert!(full(&got[2], "Romans"), "{got:?}");
        let got = steps(&mut DirectDetector::new(),
            &[("Romans 8 28, um,", 0), ("uh", 8), ("let us pray", 12)]);
        assert!(full(&got[2], "Romans"), "{got:?}");
        let got = steps(&mut DirectDetector::new(),
            &[("Romans 8 28, um,", 0), ("uh", 8), ("let us pray", 70)]);
        assert!(!full(&got[2], "Romans"), "{got:?}");
    }

    #[test]
    fn reset_drops_a_held_reference() {
        let mut detector = DirectDetector::new();
        detector.detect("Turn to John 3 16,");
        detector.reset();
        let next = detector.detect("let us pray");
        assert!(next.is_empty(), "{next:?}");
    }

    #[test]
    fn a_released_reference_is_never_held_again() {
        let got = steps(&mut DirectDetector::new(),
            &[("Turn to John 3 16,", 0), ("for 3 days,", 3), ("and so on", 5)]);
        assert!(full(&got[1], "John"), "{got:?}");
        assert!(got[2].is_empty(), "{got:?}");
        // A new reference in the releasing fragment is held on its own.
        let got = steps(&mut DirectDetector::new(),
            &[("Turn to John 3 16,", 0), ("and Romans 5 8,", 3), ("let us pray", 5)]);
        assert!(full(&got[1], "John") && !full(&got[1], "Romans"), "{got:?}");
        assert!(full(&got[2], "Romans"), "{got:?}");
    }

    #[test]
    fn a_connector_after_the_hold_releases_the_held_reference() {
        for next in ["and Romans 5 8", "and also Romans 5 8", "then 1 John 4 8", "and 17",
            "then hymn 120", "hymn 120"]
        {
            let got = steps(&mut DirectDetector::new(), &[("Read John 3 16,", 0), (next, 3)]);
            assert!(full(&got[1], "John"), "{next}: {got:?}");
        }
        // "Read John 3 16, 17" is the range, so the split reads the same.
        let got = steps(&mut DirectDetector::new(), &[("Read John 3 16,", 0), ("17", 3)]);
        assert!(full(&got[1], "John"), "{got:?}");
        // A verse from another chapter with no connector is the newest call, and it goes out
        // alone: the held John is already a card.
        let got = steps(&mut DirectDetector::new(), &[("Read John 3 16,", 0), ("Romans 5 8", 3)]);
        assert!(full(&got[1], "Romans") && !full(&got[1], "John"), "{got:?}");
        for next in ["maybe 17"] {
            let got = steps(&mut DirectDetector::new(), &[("Read John 3 16,", 0), (next, 3)]);
            assert!(!full(&got[1], "John"), "{next}: {got:?}");
        }
    }

    #[test]
    fn a_range_ending_on_a_book_number_is_only_a_card() {
        let found = DirectDetector::new().detect("Romans 12 1, 2");
        assert_eq!(found[0].verse_ref.verse_end, Some(2));
        assert!(found[0].confidence < 0.8);
    }

    #[test]
    fn a_list_counting_up_by_one_reads_as_a_range() {
        for (said, end) in [("John 3 16, 17 and 18", 18),
            ("Isaiah 40 3, 4 and 5", 5), ("John 3:16, 17", 17)]
        {
            let found = DirectDetector::new().detect(said);
            let verse = &found[0].verse_ref;
            assert!(found[0].confidence >= 0.8, "{said}: {found:?}");
            assert_eq!(verse.verse_end, Some(end), "{said}");
        }
        for said in ["Romans 12 1, 3", "John 3 16, 17 and 19", "Isaiah 40 3, 5 and 6"] {
            let found = DirectDetector::new().detect(said);
            assert!(found.iter().all(|found| found.confidence < 0.8), "{said}: {found:?}");
        }
    }

    #[test]
    fn a_long_aside_before_a_bare_second_reference_leaves_a_card() {
        for said in [
            "Romans 8 28, as it happens in my own life, 8 38",
            "Psalm 91 1, or so I was taught years ago, verse 2",
            "John 3 16, if I remember well, chapter 5 verse 8",
            "Genesis 1 1, if I recall, John 3 16",
        ] {
            let first = said.split(',').next().unwrap();
            assert!(!all_queued(&[said]).iter().any(|v| first.contains(&v[..3])), "{said}");
        }
        for said in ["John 3 16, we will read it 2 times", "Romans 8 28, see you at 7 30"] {
            assert_eq!(all_queued(&[said]).len(), 1, "{said}");
        }
    }

    #[test]
    fn a_comma_after_the_item_holds_it_whatever_the_words_are() {
        for (first, next) in [
            ("Psalm 91 1, ehm,", "verse 2"),
            ("Romans 8 28,", "maybe 8 38"),
            ("John 3 16, well now,", "17"),
        ] {
            let got = heard(&[first, next]);
            assert!(got[0].iter().all(|(_, score)| *score < 0.8), "{first}: {got:?}");
        }
        let plain = heard(&["Romans 8 28, ehm,", "let us pray"]);
        assert!(plain[1].iter().any(|(name, score)| name == "Romans 8:28" && *score >= 0.8));
        assert_eq!(last_heard(&["Romans 8 28"]), ["Romans 8:28 auto"]);
    }

    fn nothing_queued(fragments: &[&str]) {
        assert!(queued(fragments).iter().all(Vec::is_empty), "{fragments:?}");
    }

    #[test]
    fn a_time_said_as_a_correction_is_not_a_verse() {
        assert_eq!(queued(&["John 3 16", "sorry, it's 11 30"]), [vec!["John 3:16"], vec![]]);
        assert_eq!(queued(&["Romans 8 28", "sorry, it's 12 15"]), [vec!["Romans 8:28"], vec![]]);
        assert_eq!(queued(&["John 3 16", "sorry, it's 3 17"])[1], ["John 3:17"]);
    }

    #[test]
    fn a_correction_cut_in_two_does_not_queue_its_first_half() {
        for talk in [
            &["Romans 8 28", "sorry, 8", "38"][..],
            &["John 3 16", "no, 3", "17"],
            &["Romans 8 28, sorry, 8", "38"],
        ] {
            let found = queued(talk);
            assert!(found.iter().flatten().all(|name| name != "Romans 8:8"), "{talk:?}");
            assert!(found.iter().flatten().all(|name| name != "John 3:3"), "{talk:?}");
        }
        assert!(queued(&["Romans 8 28, sorry, 8", "38"])[0].is_empty());
    }

    #[test]
    fn a_whole_correction_still_queues() {
        assert_eq!(queued(&["Ephesians 4 12", "no, I mean 4 32"])[1], ["Ephesians 4:32"]);
    }

    #[test]
    fn a_lone_number_correction_never_queues_whatever_follows() {
        for talk in [
            &["Isaiah 53 5", "sorry, 6", "6, all we like sheep"][..],
            &["John 3 16", "sorry, 17", "17"],
            &["John 3 16", "sorry, 17", "16"],
            &["John 3 16", "sorry, 17", "let us pray"],
            &["Psalm 91 1", "sorry, 9", "1"],
            &["Romans 8 28, sorry, 8", "let me find it"],
            &["John 3 16, sorry, 3", "let me get there"],
            &["Mark 4 39", "sorry, 4", "let's sing hymn 4"],
            &["Romans 8 28", "sorry, 8", "people have joined us online, welcome"],
            &["Romans 8 28", "sorry, 8", "38"],
            &["Romans 8 28", "sorry, 8", "um, 38"],
        ] {
            let found = queued(talk);
            let verses = found[1..].iter().flatten().filter(|name| !name.starts_with("Hymn"));
            assert_eq!(verses.count(), 0, "{talk:?} {found:?}");
        }
        // It stays a card for its most likely reading.
        let found = heard(&["John 3 16", "sorry, 17"]);
        assert_eq!(found[1].len(), 1, "{found:?}");
        assert_eq!(found[1][0].0, "John 3:17");
        assert!(found[1][0].1 < 0.8);
    }

    #[test]
    fn a_range_ending_a_fragment_waits_for_a_book_number() {
        for (next, book) in [
            ("Corinthians 5 17", "2 Corinthians 5:17"),
            ("Chronicles 7 14", "2 Chronicles 7:14"),
        ] {
            let found = queued(&["Romans 12 1, 2", next]);
            assert!(found[0].is_empty(), "{next}");
            assert_eq!(found[1], [book], "{next}");
        }
        nothing_queued(&["Romans 12 1, 2 Corinth"]);
        assert_eq!(queued(&["Romans 12 1, 2", "let us pray"])[1], ["Romans 12:1"]);
    }

    #[test]
    fn a_range_waits_only_for_books_that_have_no_plain_form() {
        for next in ["John 1 9", "John chapter 1 verse 9"] {
            assert_eq!(queued(&["Romans 12 1, 2", next])[1], ["John 1:9"], "{next}");
        }
        for (next, book) in [
            ("Corinthians chapter 5 verse 17", "2 Corinthians 5:17"),
            ("Timothy 3 16", "2 Timothy 3:16"),
            ("Peter chapter 2 verse 9", "2 Peter 2:9"),
            ("Samuel 3 4", "2 Samuel 3:4"),
            ("Kings 3 4", "2 Kings 3:4"),
            ("Thessalonians 3 3", "2 Thessalonians 3:3"),
            ("Thessalonians chapter 3 verse 3", "2 Thessalonians 3:3"),
        ] {
            assert_eq!(queued(&["Romans 12 1, 2", next])[1], [book], "{next}");
        }
        // 2 Thessalonians has three chapters, so chapter 4 can't be its own.
        assert_eq!(queued(&["Romans 12 1, 2", "Thessalonians 4 16"])[1], Vec::<String>::new());
    }

    #[test]
    fn the_look_back_stops_at_the_end_of_a_sentence() {
        assert_eq!(queued(&["Last week was hard. Turn to Romans 8:28."]), [["Romans 8:28"]]);
        assert_eq!(
            queued(&["Jesus Christ the same yesterday, today and forever. Hebrews 13:8."]),
            [["Hebrews 13:8"]]
        );
        assert!(queued(&["Last week we read Romans 8:28"])[0].is_empty());
    }

    #[test]
    fn a_title_or_a_clock_dot_does_not_end_the_sentence_before_a_reference() {
        for said in [
            "Last Sunday, Dr. Owusu taught us John 3:16",
            "Last week Rev. Mensah read John 3:16",
            "Last week at 10.30 we read John 3:16",
            "Last Sunday St. Paul's choir read John 3:16",
        ] {
            assert!(queued(&[said])[0].is_empty(), "{said}");
            assert_eq!(heard(&[said])[0][0].0, "John 3:16", "{said}");
        }
    }

    #[test]
    fn a_real_full_stop_still_ends_the_sentence_before_a_reference() {
        for said in [
            "We read Romans 8:28 last week. Now John 3:16",
            "Last week was good. John 3:16",
        ] {
            let found = heard(&[said]);
            assert!(found[0].iter().any(|(n, s)| n == "John 3:16" && *s >= 0.8), "{said}");
        }
    }

    #[test]
    fn a_short_title_before_a_name_does_not_end_the_sentence() {
        for said in [
            "Last week Prof. Boateng read John 3:16",
            "Last week Bro. Kofi read John 3:16",
            "Last week Sis. Ama read John 3:16",
            "Last week Pst. Mensah read John 3:16",
            "Last week Sr. Efua read John 3:16",
            "Last week Apst. Mensah read John 3:16",
            "Last week Evang. Mensah read John 3:16",
            "Last week Dcn. Mensah read John 3:16",
        ] {
            assert!(queued(&[said])[0].is_empty(), "{said}");
        }
        // "God." is no title, so the past talk before it says nothing about the new verse.
        let said = "We studied this last week, praise God. Turn to Romans 8:28";
        assert!(!queued(&[said])[0].is_empty(), "{said}");
    }

    #[test]
    fn past_talk_in_the_previous_fragment_keeps_the_verse_a_card() {
        for said in [
            &["Last week we read", "John 3:16"][..],
            &["Last week we looked at", "John 3:16"],
            &["We looked at this last week", "John 3:16"],
            &["last Sunday we read from", "Romans 8:28"],
            &["Last Sunday at 9 am we read John 3:16"],
            &["Last week Mr. and Mrs. Boateng read John 3:16"],
        ] {
            assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
        }
    }

    #[test]
    fn a_past_sentence_split_at_every_word_never_queues() {
        let sentence = "Last week we read from John 3:16";
        let words: Vec<&str> = sentence.split(' ').collect();
        for i in 1..words.len() - 2 {
            let (a, b) = (words[..i].join(" "), words[i..].join(" "));
            assert!(queued(&[&a, &b]).last().unwrap().is_empty(), "{a} || {b}");
        }
    }

    #[test]
    fn a_plain_lead_in_in_the_previous_fragment_still_queues() {
        for said in [
            &["Let us turn to", "John 3:16"][..],
            &["Turn with me to", "Romans 8:28"],
            &["Please open your Bibles to", "John 3:16"],
            &["Last week was great. Turn with me to", "John 3:16"],
        ] {
            assert_eq!(queued(said).last().unwrap().len(), 1, "{said:?}");
        }
    }

    #[test]
    fn past_talk_is_forgotten_when_old_or_after_a_stop() {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        detector.detect_at("Last week we read", t0);
        let late = detector.detect_at("John 3:16", t0 + Duration::from_secs(12));
        assert!(late.iter().any(|d| d.confidence >= 0.8));
        let mut detector = DirectDetector::new();
        detector.detect_at("Last week we read", t0);
        let soon = detector.detect_at("John 3:16", t0 + Duration::from_secs(2));
        assert!(soon.iter().all(|d| d.confidence < 0.8));
        let mut detector = DirectDetector::new();
        detector.detect_at("Last week we read", t0);
        detector.reset();
        let after = detector.detect_at("John 3:16", t0 + Duration::from_secs(2));
        assert!(after.iter().any(|d| d.confidence >= 0.8));
    }

    #[test]
    fn a_time_of_day_before_a_past_sentence_does_not_release_the_verse() {
        for said in [
            &["Last Sunday 9:30 we read John 3:16"][..],
            &["Last week Easter 9:30 we read John 3:16"],
            &["Yesterday at Bible Study 6:30 we read John 3:16"],
            &["Last week Sunday 10:00 Pastor read Psalm 23:1"],
        ] {
            assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
        }
    }

    #[test]
    fn the_second_verse_of_a_past_list_is_a_card() {
        for said in [
            &["Last year in Matthew 5:3 and Matthew 5:4 we saw the beatitudes"][..],
            &["Last week we read Romans 8:28 and John 3:16"],
            &["Last week we read Romans 8:28 then John 3:16"],
            &["Last week we read Romans 8:28", "and John 3:16"],
            &["Last week we read Philippians 4:13 and Romans 8:28"],
        ] {
            assert!(queued(said).iter().all(Vec::is_empty), "{said:?}");
        }
    }

    #[test]
    fn a_word_for_now_ends_the_look_back() {
        for said in [
            &["We read John 3:16 last week. Today turn to Romans 8:28"][..],
            &["Last week we read Romans 8 and today turn to John 3:16"],
            &["Last week we read", "Romans 8 and today turn to John 3:16"],
            &["Last week we read Romans 8 and this morning turn to John 3:16"],
            &["Last week we read Romans 8 and tonight turn to John 3:16"],
            &["Last week we read", "Romans 8 and today", "turn to John 3:16"],
        ] {
            assert_eq!(queued(said).last().unwrap().len(), 1, "{said:?}");
        }
        assert!(queued(&["John 3:16 last week, today John 3:17"])[0].len() == 1);
    }

    #[test]
    fn a_lead_in_does_not_end_past_talk() {
        // A lead-in does not end past talk, only a time for now does. These are cards.
        for said in [
            &["We thank God for those who came last week", "please turn with me to John 3:16"][..],
            &["I didn't preach last week", "turn with me to John 3:16"],
            &["Last week I said", "turn to John 3:16"],
            &["last week the pastor told us to", "turn with me to john 3 16"],
            &["Last Sunday we were asked to", "open to Romans 8:28"],
            &["Last week, as we now know, we read John 3:16."],
            &["Last week we looked at, now where was it, Romans 8:28."],
            &["Last week we looked at now where was it Romans 8:28"],
            &["Last week we read", "now let me see", "John 3:16"],
            &["Last Sunday, and I remember it like it was today, we read John 3:16."],
            &["Last week we read, and I said it then as I say it now, John 3:16"],
            &["Earlier this week we read John 3:16."],
            &["Two weeks ago we read John 3:16."],
            &["This past week we read John 3:16 in Bible study."],
        ] {
            assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
        }
        assert_eq!(
            queued(&[
                "last week we talked about grace",
                "and this morning I want us to",
                "turn to John 3:16",
            ])
            .last()
            .map(Vec::len),
            Some(1)
        );
        for said in [
            &["Last week we read", "John 3:16"][..],
            &["Last week we read from", "Romans 8:28"],
            &["We thank God for those who came last week", "we read John 3:16"],
        ] {
            assert!(queued(said).last().unwrap().is_empty(), "{said:?}");
        }
    }

    #[test]
    fn this_week_turns_the_talk_to_now() {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        let mut last = Vec::new();
        for text in ["Last week we read", "John 3:16", "and this week", "John 3:17"] {
            last = detector.detect_at(text, t0);
        }
        assert!(last.iter().any(|d| d.confidence >= 0.8), "{last:?}");
    }

    #[test]
    fn past_talk_is_carried_while_fragments_follow_within_twelve_seconds() {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        let said = [
            "last week we read about grace",
            "and about love",
            "and about mercy",
            "and about peace",
            "and about hope",
            "and about joy",
            "turn with me to John 3:16",
        ];
        let mut last = Vec::new();
        for (at, text) in said.iter().enumerate() {
            last = detector.detect_at(text, t0 + Duration::from_secs(3 * at as u64));
        }
        // Fragments within 12 s of each other are one sentence: a card.
        assert!(last.iter().all(|d| d.confidence < 0.8));
        // A pause of 12 s or more ends the sentence.
        for (times, queued) in [([0, 3, 6], false), ([0, 8, 16], false), ([0, 13, 16], true)] {
            let mut detector = DirectDetector::new();
            let said = ["last week we read about grace", "and about love", "John 3:16"];
            for (text, at) in said.iter().zip(times) {
                last = detector.detect_at(text, t0 + Duration::from_secs(at));
            }
            assert_eq!(last.iter().any(|d| d.confidence >= 0.8), queued, "{times:?}: {last:?}");
        }
    }

    #[test]
    fn a_one_word_fragment_keeps_the_past_talk_before_it_and_its_age() {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        detector.detect_at("Last week we read", t0);
        detector.detect_at("um", t0 + Duration::from_secs(4));
        let soon = detector.detect_at("John 3:16", t0 + Duration::from_secs(6));
        assert!(soon.iter().all(|d| d.confidence < 0.8));
        let mut detector = DirectDetector::new();
        detector.detect_at("Last week we read", t0);
        detector.detect_at("um", t0 + Duration::from_secs(13));
        let late = detector.detect_at("John 3:16", t0 + Duration::from_secs(16));
        assert!(late.iter().any(|d| d.confidence >= 0.8));
    }

    fn queued_at(fragments: &[(&str, f64)]) -> Vec<String> {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        let mut last = Vec::new();
        for &(text, secs) in fragments {
            last = detector.detect_at(text, t0 + Duration::from_secs_f64(secs));
        }
        last.into_iter()
            .filter(|found| found.confidence >= 0.8)
            .map(|found| found.verse_ref.book_name)
            .collect()
    }

    #[test]
    fn a_call_split_after_past_talk_or_a_lead_in_is_a_card() {
        for said in [
            &[("Last week I said", 0.0), ("turn to John 3:16", 2.0)][..],
            &[("last week the pastor told us to", 0.0), ("turn with me to john 3 16", 2.0)],
            &[("Last Sunday we were asked to", 0.0), ("open to Romans 8:28", 2.0)],
            &[("last week we read from the gospel of", 0.0), ("John 3:16 where Jesus said", 10.2)],
            &[("last week we read from the gospel of", 0.0), ("John 3:16", 11.0)],
        ] {
            assert!(queued_at(said).is_empty(), "{said:?}");
        }
    }

    #[test]
    fn a_pause_of_thirteen_seconds_ends_the_open_sentence() {
        let said = [("Last week we read from the gospel of", 0.0), ("John 3:16 where Jesus", 13.0)];
        assert_eq!(queued_at(&said), ["John"]);
    }

    #[test]
    fn a_run_without_a_sentence_end_keeps_only_its_last_forty_words() {
        let t0 = Instant::now();
        let mut detector = DirectDetector::new();
        detector.detect_at("Last week we read", t0);
        for at in 1..=20 {
            detector.detect_at("and so on and so on", t0 + Duration::from_secs(at * 2));
        }
        let found = detector.detect_at("turn to John 3:16", t0 + Duration::from_secs(42));
        assert!(found.iter().any(|found| found.confidence >= 0.8), "{found:?}");
    }

    #[test]
    fn a_refusal_before_the_reference_makes_it_a_card() {
        for said in [
            "We won't read John 3:16 today.",
            "We're not going to turn to John 3:16 this morning.",
        ] {
            assert!(queued_at(&[(said, 0.0)]).is_empty(), "{said}");
        }
    }

    #[test]
    fn a_time_for_now_before_the_item_ends_past_talk_and_a_plain_call_queues() {
        for said in [
            &[("We read John 3:16 last week. Today turn to Romans 8:28", 0.0)][..],
            &[("Last week we read Romans 8 and today turn to John 3:16", 0.0)],
            &[("and today turn to John 3:16", 0.0)],
            &[("Turn with me to John 3:16.", 0.0)],
            &[("No matter what you're going through, turn with me to John 3:16", 0.0)],
            &[("Last week we studied Romans", 0.0), ("and this week", 2.0), ("John 3:17", 4.0)],
        ] {
            assert_eq!(queued_at(said).len(), 1, "{said:?}");
        }
    }

    #[test]
    fn a_time_after_the_numbers_dates_the_book_said_before_them() {
        for said in [
            &[("we read Romans", 0.0), ("8:28 last week", 2.0)][..],
            &[("Romans", 0.0), ("8:28 is what we read last week", 2.0)],
        ] {
            assert!(queued_at(said).is_empty(), "{said:?}");
        }
        assert_eq!(queued_at(&[("turn to Romans", 0.0), ("8:28", 2.0)]), ["Romans"]);
    }

    /// The best confidence heard across the fragments, 0 when nothing was.
    fn best(fragments: &[&str]) -> f64 {
        heard(fragments).iter().flatten().map(|(_, conf)| *conf).fold(0.0, f64::max)
    }

    #[test]
    fn a_negation_in_the_quote_does_not_stop_a_cited_verse() {
        for said in [
            "The Lord is my shepherd, I shall not want, Psalm 23:1",
            "Lean not unto thine own understanding, Proverbs 3:5",
            "Fear not, for I am with thee, Isaiah 41:10",
            "Be not afraid, Joshua 1:9",
            "Do not be anxious about anything, Philippians 4:6",
            "Don't be afraid, turn to Isaiah 41:10",
            "Never give up, turn to Philippians 4:13",
            "No matter what you're going through, turn with me to John 3:16",
            "Sorry I didn't tell you, turn with me to John 3:16",
            "Not by might, Zechariah 4:6",
            "Do not fear, for Isaiah 41:10 says be strong",
            "God did not send his Son to condemn the world, John 3:17",
            "There is therefore now no condemnation, Romans 8:1",
            "When Jesus saw the multitudes, Matthew 9:36",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}");
        }
        let opener =
            ["I don't know what you are going through this morning", "turn with me to Romans 8:28"];
        assert!(best(&opener) >= 0.8);
    }

    #[test]
    fn a_negation_that_governs_the_call_or_the_item_keeps_a_verse_a_card() {
        for said in [
            "Don't turn to John 3:16",
            "Let's not turn to John 3:16",
            "John 3:16 is not our text today",
            "Romans 8:28 isn't the verse I want",
            "We won't read John 3:16 today",
            "We're not going to turn to John 3:16",
            "I don't think we'll read John 3:16",
            "I'm not so sure we will read John 3:16",
            "Don't worry, we will read John 3:16",
            "We won't do John 3:16",
            "Last week, and today I want to say, we read John 3:16",
            "Last year, but today I remember, we read John 3:16",
            "Two weeks ago we read John 3:16",
            "Last Friday, as I was reading John 3:16, God spoke",
        ] {
            assert!(best(&[said]) < 0.8, "{said}");
        }
    }

    #[test]
    fn plain_calls_after_past_talk_still_queue() {
        for said in [
            "We read John 3:16 last week. Today turn to Romans 8:28",
            "Last week we read Romans 8 and today turn to John 3:16",
            "I don't think so, but turn to John 3:16",
            "I wasn't here last week, but today let us turn to John 3:16",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}");
        }
        assert!(best(&["I wasn't here", "let us turn to John 3:16"]) >= 0.8);
    }

    /// A card (found, not queued) for every fragment list.
    fn only_cards(said: &[&str]) -> bool {
        let found = heard(said);
        found.iter().flatten().any(|(_, conf)| *conf > 0.0) && best(said) < 0.8
    }

    #[test]
    fn a_subject_before_the_call_makes_a_hedged_call_a_card() {
        for said in [
            &["I don't think we read John 3:16 today"][..],
            &["I'm not sure we turn to John 3:16 today"],
            &["I don't know if we go to John 3:16 now"],
            &["I don't think", "we read John 3:16 today"],
            &["Nobody should read John 3:16 yet"],
            &["Nobody told me to read John 3:16"],
        ] {
            assert!(only_cards(said), "{said:?}");
        }
        for said in [
            "I'm not so sure we'll get to it, turn to John 3:16",
            "I don't think I can wait, so turn to John 3:16",
            "Please turn to John 3:16",
            "Let's read John 3:16",
            "Now we read John 3:16",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}");
        }
    }

    #[test]
    fn a_pidgin_no_before_a_call_verb_makes_a_card() {
        for said in [
            "Make we no read John 3:16 today",
            "Una no go open John 3:16 today",
            "I no go read John 3:16 today",
            "We no go read John 3:16 today",
            "E no be John 3:16 we go read",
            "Let's never ever again read John 3:16",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
        let found = queued(&["E no be John 3:16 we go read, na John 3:17"]);
        assert_eq!(found, [["John 3:17"]]);
        assert!(best(&["Make we read John 3:16 today"]) >= 0.8);
        assert!(best(&["Una go open John 3:16 today"]) >= 0.8);
    }

    #[test]
    fn a_subject_with_an_auxiliary_and_not_after_the_item_makes_a_card() {
        for said in [
            "John 3:16 we will not be reading",
            "John 3:16 we are not reading today",
            "John 3:16 we shall not read today",
            "John 3:16 we will not be reading this morning",
            "Esther 4:14 is a powerful verse but we'll come to it later",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
        for said in [
            "Psalm 23:1 I shall not want",
            "Hebrews 13:5 I will never leave thee",
            "Exodus 20:13 thou shalt not kill",
            "John 14:1 let not your heart be troubled",
            "Luke 1:37 nothing shall be impossible",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}");
        }
    }

    #[test]
    fn past_talk_in_the_next_sentence_does_not_stop_a_call() {
        for said in [
            "Turn with me to John 3:16. Last week we talked about grace",
            "Turn to John 3:16. Yesterday I was in Kumasi and we prayed",
            "Today's text is John 3:16. We sang about it last Sunday",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}");
        }
        assert!(only_cards(&["Last week we read John 3:16 and talked about grace"]));
    }

    #[test]
    fn a_fragment_break_is_a_pause_for_a_quote_then_cite() {
        let psalm = queued(&["The Lord is my shepherd, I shall not want", "Psalm 23:1"]);
        assert_eq!(psalm[1], ["Psalms 23:1"]);
        let proverb = queued(&["Lean not unto thine own understanding", "Proverbs 3:5"]);
        assert_eq!(proverb[1], ["Proverbs 3:5"]);
        assert_eq!(queued(&["Not John 3:16", "John 3:17"])[1], ["John 3:17"]);
        assert!(only_cards(&["We are not", "reading John 3:16"]));
        assert!(only_cards(&["We will not be", "reading John 3:16"]));
    }

    #[test]
    fn a_negation_or_deferral_after_a_comma_is_read_for_the_item_before_it() {
        for said in [
            "John 3:16, we are not reading it today",
            "John 3:16, we'll come to it later",
            "John 3:16, we will not read it now",
            "John 3:16, not yet",
            "John 3:16, which we are not going to read",
            "John 3:16, we no go read am",
            "John 3:16, we no dey sing am today",
            "John 3:16, we'll get to it next week",
            "Romans 8:28, we are not reading it today",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_quote_after_the_cite_still_queues_past_a_comma() {
        for (said, verse) in [
            ("Psalm 23:1, I shall not want", "Psalms 23:1"),
            ("Isaiah 41:10, fear not", "Isaiah 41:10"),
            ("Hebrews 13:5, I will never leave thee", "Hebrews 13:5"),
            ("Exodus 20:13, thou shalt not kill", "Exodus 20:13"),
            ("John 3:16, we love him because he first loved us", "John 3:16"),
            ("John 3:16, which says God so loved the world", "John 3:16"),
        ] {
            assert_eq!(queued(&[said])[0], [verse], "{said}");
        }
    }

    #[test]
    fn a_deferral_before_or_after_the_item_makes_it_a_card() {
        for said in [
            "John 3:16 we'll come to it later in the service",
            "We will read John 3:16 later",
            "We'll get to John 3:16 later in the service",
            "Not today, we read John 3:16 next week",
            "John 3:16 we will read next week",
            "We will read John 3:16 next Sunday",
            "Another time we will turn to John 3:16",
            "We will turn to John 3:16 some other time",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_deferral_that_is_about_something_else_leaves_the_call_queued() {
        for (said, verse) in [
            ("Later in life Paul wrote, turn to Philippians 4:13", "Philippians 4:13"),
            ("Turn to John 3:16, and later we will sing", "John 3:16"),
            ("Turn to John 3:16, and later we'll pray together", "John 3:16"),
            ("Turn to John 3:16 and later we will sing", "John 3:16"),
            ("Turn to John 3:16, then later we will pray", "John 3:16"),
        ] {
            assert_eq!(queued(&[said])[0], [verse], "{said}");
        }
    }

    #[test]
    fn a_call_with_any_word_before_it_in_its_clause_is_a_statement() {
        for said in [
            "I don't think the children read John 3:16 today",
            "I don't think the elders read John 3:16 today",
            "I don't think you all read John 3:16 today",
            "I don't think Brother Kofi read John 3:16 today",
            "I don't know when we read John 3:16",
            "I don't think Mama will read John 3:16 today",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn an_order_with_an_order_word_or_a_vocative_before_it_queues() {
        for (said, verse) in [
            ("Turn to John 3:16", "John 3:16"),
            ("Please stand and read John 3:16", "John 3:16"),
            ("Everybody read John 3:16", "John 3:16"),
            ("Don't be shy, everybody read John 3:16", "John 3:16"),
            ("Make we read John 3:16", "John 3:16"),
            ("Una open John 3:16", "John 3:16"),
            ("Brethren, turn to John 3:16", "John 3:16"),
            ("Church, we read John 3:16 now", "John 3:16"),
            ("Let us turn to John 3:16", "John 3:16"),
            ("Don't be afraid, turn to Isaiah 41:10", "Isaiah 41:10"),
        ] {
            assert_eq!(queued(&[said])[0], [verse], "{said}");
        }
    }

    #[test]
    fn a_pidgin_no_before_any_word_is_a_negation_for_verses() {
        for said in [
            "We no dey read John 3:16 today",
            "Mama no dey read John 3:16 again",
            "We no wan read John 3:16 today",
            "Una no need open John 3:16",
            "Daddy no wan read John 3:16 today",
            "The pastor no dey read John 3:16 today",
            "Make we no, uh, read John 3:16",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
        for (said, verse) in [
            ("Una dey read John 3:16", "John 3:16"),
            ("Make we read John 3:16 now", "John 3:16"),
            ("John 3:16, no, 3:17", "John 3:17"),
            ("No, turn to John 3:16", "John 3:16"),
        ] {
            assert_eq!(queued(&[said]).last().unwrap(), &[verse], "{said}");
        }
    }

    #[test]
    fn a_fragment_break_is_a_pause_for_the_subject_of_a_call() {
        for (first, next) in [
            ("Don't be shy", "we read John 3:16"),
            ("I don't have a Bible", "we read John 3:16 together"),
            ("It is not easy", "we turn to John 3:16"),
        ] {
            assert_eq!(queued(&[first, next])[1], ["John 3:16"], "{first} / {next}");
        }
        // Said as one sentence with no comma, the negation still governs the call.
        assert!(only_cards(&["Don't be shy we read John 3:16"]));
        assert!(only_cards(&["I don't think", "we read John 3:16 today"]));
        assert!(only_cards(&["We are not reading tonight", "turn to John 3:16"]));
    }

    #[test]
    fn past_talk_before_an_order_after_a_comma_does_not_hide_the_order() {
        for said in [
            "As we said last week, turn to John 3:16",
            "Last week was hard, turn to John 3:16",
            "Last week, turn to John 3:16",
            "We talked about this last week, so let us read John 3:16",
        ] {
            assert_eq!(queued(&[said])[0], ["John 3:16"], "{said}");
        }
        for said in [
            "Last week we read John 3:16",
            "We read John 3:16 last week",
            "He read John 3:16 to the crowd",
            "They read John 3:16 at the funeral",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_year_or_a_first_time_before_the_verse_tells_a_story() {
        for said in [
            "When I first read Romans 8:28 as a boy",
            "In 2019 we read John 3:16 at the convention",
            "Since 2019, uh, we read John 3:16 every year",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
        for said in [
            &["In 2019", "turn to John 3:16"][..],
            &["We are in 2026, turn to John 3:16"],
            &["I first want us to read John 3:16"],
        ] {
            assert_eq!(queued(said).concat(), ["John 3:16"], "{said:?}");
        }
    }

    #[test]
    fn a_statement_deferral_is_read_with_the_clock_driven() {
        let first = queued_at(&[("We will read", 0.0), ("John 3:16 later", 2.0)]);
        assert!(first.is_empty(), "{first:?}");
        let plain = queued_at(&[("Let us read", 0.0), ("John 3:16", 2.0)]);
        assert_eq!(plain, ["John"]);
    }

    #[test]
    fn an_order_in_the_next_fragment_queues_after_dont_be_afraid() {
        let said = &["Don't be afraid", "turn to Isaiah 41:10"];
        assert!(best(said) >= 0.8, "{:?}", heard(said));
    }

    #[test]
    fn an_order_after_a_comma_queues_after_no_worry() {
        let said = &["Chale, no worry, turn to Isaiah 41:10"];
        assert!(best(said) >= 0.8, "{:?}", heard(said));
    }

    #[test]
    fn an_order_after_a_comma_queues_after_no_condemnation() {
        let said = &["There is no condemnation, turn to Romans 8:1"];
        assert!(best(said) >= 0.8, "{:?}", heard(said));
    }

    #[test]
    fn an_order_after_a_filler_queues_after_not_much_time() {
        let said = &["We have not much time, uh, turn to John 3:16"];
        assert!(best(said) >= 0.8, "{:?}", heard(said));
    }

    #[test]
    fn a_subject_before_the_call_keeps_a_card_after_i_dont_think() {
        let said = &["I don't think", "the children read John 3:16 today"];
        assert!(only_cards(said), "{:?}", heard(said));
    }

    #[test]
    fn a_subject_before_the_call_keeps_a_card_after_not_today() {
        let said = &["Not today, we read John 3:16 next week"];
        assert!(only_cards(said), "{:?}", heard(said));
    }

    #[test]
    fn a_no_ending_a_fragment_joins_go_read_in_the_next() {
        let said = &["We no", "go read John 3:16 today"];
        assert!(only_cards(said), "{:?}", heard(said));
    }

    #[test]
    fn a_no_ending_a_fragment_joins_dey_read_in_the_next() {
        let said = &["Una no", "dey read John 3:16 today"];
        assert!(only_cards(said), "{:?}", heard(said));
    }

    #[test]
    fn a_held_verse_is_read_with_the_next_fragment_as_the_whole_is() {
        for said in [
            &["Romans 8:28,", "we read it last week"][..],
            &["Romans 8:28,", "we read it yesterday"],
            &["Romans 8:28,", "we studied it last week"],
            &["Romans 8:28,", "after the service"],
            &["Romans 8:28,", "later in the service"],
            &["Romans 8:28,", "we'll read it after the sermon"],
            &["Romans 8:28,", "it's not the verse I want"],
            &["Romans 8:28,", "it is not the verse I want"],
            &["John 3:16,", "it’s not my verse for today"],
        ] {
            assert!(only_cards(said), "{said:?}");
        }
        for said in [&["Romans 8:28,", "let us pray"][..], &["Romans 8:28,", "and we read it"]] {
            assert!(best(said) >= 0.8, "{said:?}");
        }
    }

    #[test]
    fn a_deferral_opener_after_a_vocative_or_a_filler_makes_the_order_a_card() {
        for said in [
            "Brothers and sisters, next Sunday, turn to John 3:16",
            "So, tomorrow, turn to John 3:16",
            "Church, not today, turn to John 3:16",
            "Later this evening, turn to John 3:16",
            "Tomorrow at the youth service, turn to Joshua 1:9",
            "On Sunday evening, turn to John 3:16",
            "In two weeks, turn to John 3:16",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
        for said in [
            "Not today, Satan, turn to Romans 8:37",
            "Please don't be late next Sunday, turn with me to Acts 2:1",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}");
        }
    }

    #[test]
    fn it_is_not_and_a_noun_after_a_verse_is_a_refusal_but_it_is_not_only_is_talk() {
        for said in [
            "Romans 8:28, it's not the verse I want",
            "Romans 8:28, it is not the verse I want",
            "Romans 8:28, it’s not for today",
            "John 3:16, it’s not my verse for today",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
        assert!(best(&["John 3:16, it's not only about love, it's about grace"]) >= 0.8);
    }

    #[test]
    fn words_after_a_reference_refuse_it_whatever_form_it_was_said_in() {
        let forms = [
            "John 3:16", "John 3 verse 16", "John chapter 3 verse 16", "John 3 v 16",
            "John three sixteen", "Romans 8:28 to 30", "John 3:16 and 17",
        ];
        for form in forms {
            for tail in [" is not our text today", ", not today", ", we are not reading it today"] {
                let said = format!("{form}{tail}");
                assert!(only_cards(&[&said]), "{said}");
            }
        }
        for said in [
            "We'll read John 3 verse 16 later",
            "We will read John three sixteen later",
            "Esther 4 verse 14 is a powerful verse but we'll come to it later",
            "Mark 4 verse 39 we'll come back to later",
            "After the sermon we'll read John 3:16.",
            "After the sermon we will read John three sixteen",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
        assert!(queued(&["Romans 8", "verse 28 is not our text today"])[1].is_empty());
    }

    #[test]
    fn a_cite_then_quote_queues_with_or_without_a_call() {
        for said in [
            "Zechariah 4:6, it is not by might, nor by power",
            "Turn to Zechariah 4:6, it's not by might",
            "Romans 9:16, it is not of him that willeth",
            "Ephesians 2:8, this is not of yourselves",
            "John 15:16, it's not you who chose me",
            "Romans 8:5, they that are after the flesh",
            "Turn to Romans 8:5, they that are after the flesh",
            "2 Corinthians 5:16, we know no man after the flesh",
            "Turn to John 2:19, in three days",
            "Turn with me to Romans 8:28, it is not a long verse",
            "Turn to Romans 8:28, this is not the end",
            "Turn to John 11:35, this is not a long verse",
            "John 3:16, e no easy o",
            "Turn to John three sixteen, it's not by might",
        ] {
            assert_eq!(queued(&[said])[0].len(), 1, "{said}");
        }
        for said in [
            "John 3:16, it's not our text today",
            "Turn to John 3:16, it is not the verse I want",
            "Turn to John 11:35, it is not the reading today",
            "John 3 verse 16, it's not our passage",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
    }

    #[test]
    fn a_deferral_before_the_item_survives_a_break() {
        for said in [
            &["Later we'll read", "John 3:16."][..],
            &["Next Sunday we will read", "John 3:16"],
            &["In two weeks we will read", "John 3:16"],
            &["Later we'll read", "John three sixteen"],
            &["John 3:16, not", "today"],
            &["John 3 verse 16, not", "today"],
        ] {
            assert!(only_cards(said), "{said:?}");
        }
    }

    #[test]
    fn a_calendar_day_or_an_event_defers_and_a_plain_lead_in_does_not() {
        for said in [
            "This Wednesday we will read John 3:16",
            "In a fortnight we'll turn to John 3:16",
            "On Christmas Eve we will read John 3:16",
            "We will read John three sixteen at Easter",
            "At the youth service we will read John 3:16",
            "During the carol service we'll read John 3:16",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
        for said in [
            "This morning, turn to John 3:16",
            "Now, turn to John 3:16",
            "At this time, turn to John 3:16",
            "Before we pray, turn to John 3:16",
            "Turn to John 3:16, in three days",
        ] {
            assert_eq!(queued(&[said])[0].len(), 1, "{said}");
        }
    }

    #[test]
    fn used_to_and_memorized_are_past_talk() {
        for said in [
            "My grandmother used to read Psalm 91:1 to us",
            "As a child I memorized John 3:16",
        ] {
            assert!(only_cards(&[said]), "{said}");
        }
    }

    #[test]
    fn an_order_given_to_somebody_else_is_a_card() {
        for said in [
            &["I told him to read Proverbs 31."][..],
            &["I told him to read John 3:16."],
            &["I told him", "to read Proverbs 31."],
            &["I told him to read", "Proverbs 31."],
            &["She asked me to read Psalm 91."],
            &["He told us to read Proverbs 31."],
            &["The doctor told her to read Psalm 91."],
            &["My pastor told me to read Psalm 91."],
            &["I always tell young men to read Proverbs 5."],
            &["I told my son, read Proverbs 31."],
            &["Then he said to them, turn to John 3:16."],
            &["The Lord said read Isaiah 40."],
            &["My mother made me read Psalm 119."],
            &["I had to read Leviticus 11."],
            &["I love to read Psalm 91."],
            &["She likes to read John 3:16."],
            &["She loves to read Psalm 91."],
            &["He enjoys reading Psalm 91."],
            &["We always read Psalm 91."],
            &["They usually turn to John 3:16."],
            &["Some people read Psalm 91."],
            &["You should read Proverbs 31."],
            &["Go home and read Proverbs 31."],
        ] {
            assert!(only_cards(said), "{said:?}: {:?}", heard(said));
        }
        for said in [
            "I want you to read Proverbs 31.",
            "I'm asking you to turn to Psalm 23.",
            "I told you to turn to Romans 8.",
            "The pastor asked us to turn to Psalm 23.",
            "I've been asked to read Psalm 23.",
            "I've asked Sister Ama to read Psalm 23.",
            "I will ask Elder Mensah to read Psalm 23.",
            "I asked everyone to open to Romans 8.",
            "I'd like to read Psalm 23.",
            "Let us always read Psalm 23.",
            "We will always read Psalm 23.",
            "We should read Psalm 23.",
            "Tell your neighbour to turn to John 3:16.",
            "As I told you, turn to John 3:16.",
            "I told him to wait. Turn to Proverbs 31.",
            "I told him to wait, turn to Proverbs 31.",
            "I told him no, so let us read Proverbs 31.",
            "I made a mistake, turn to John 3:16.",
            "I made a mistake go to John 3:16.",
            "God made me glad, turn to Psalm 23.",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn what_someone_does_every_day_is_a_card() {
        for said in [
            &["Every morning I read Psalm 91."][..],
            &["Every morning I read Psalm 91:1."],
            &["Every Sunday we read Psalm 23:1."],
            &["Every day, we read Psalm 23:4."],
            &["Each night I read John 3:16."],
            &["Every single day we read Psalm 23:1."],
            &["Every Sunday morning they read Psalm 23:1."],
            &["Every time we read John 3:16 we see love."],
            &["Every morning", "I read Psalm 91:1."],
            &["We read Psalm 23:1, we pray, we go home."],
        ] {
            assert!(only_cards(said), "{said:?}: {:?}", heard(said));
        }
        for said in [
            "Everybody read John 3:16.",
            "Every one of us, let us read John 3:16.",
            "Let all the people read John 3:16.",
            "We read John 3:16.",
            "This morning we read John 3:16.",
            "We thank God every day, and today we read John 3:16.",
            "God is good every time and now we read John 3:16.",
            "Every Sunday is a gift. We read John 3:16.",
            "Every eye closed, we read John 3:16.",
            "We read John 3:16, we see love.",
            "We read John 3:16, then we pray.",
            "Every day this week we will read Psalm 23:1.",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_whole_chapter_waits_for_its_verse() {
        // The verse said next replaces the chapter, so only the verse is heard.
        assert_eq!(queued(&["Turn to Hebrews 11.", "verse 6"]), [vec![], vec!["Hebrews 11:6"]]);
        // Said alone, the chapter comes out once the room is quiet, as a sure chapter.
        let found = heard(&["Turn to Hebrews 11."]);
        assert!(found[0].iter().any(|(name, conf)| name == "Hebrews 11:1" && *conf >= 0.8));
    }

    #[test]
    fn a_whole_chapter_is_told_apart_from_its_first_verse() {
        let mut detector = DirectDetector::new();
        detector.detect("Let us read Psalm 23.");
        detector.detect("The Lord is my shepherd, I shall not want.");
        assert!(detector.named_whole_chapter());
        detector.detect("He makes me lie down in green pastures.");
        assert!(!detector.named_whole_chapter());
        detector.detect("Turn to Psalm 23 verse 1.");
        assert!(!detector.named_whole_chapter());
        // Released by a quiet room.
        detector.detect("Let us read Psalm 91.");
        assert!(!detector.named_whole_chapter());
        assert_eq!(detector.release_held(Instant::now() + CHAPTER_WAIT).len(), 1);
        assert!(detector.named_whole_chapter());
        // Another call in the fragment that sends it is the newer one.
        detector.detect("Let us read Psalm 23.");
        detector.detect("Turn to John 3:16.");
        assert!(!detector.named_whole_chapter());
    }

    #[test]
    fn a_chapter_turned_down_does_not_come_out_later() {
        for said in [
            &["Turn to John 3:16, not Romans 8."][..],
            &["Turn to John 3:16, not Romans 8.", "He loved the world."],
        ] {
            let found = refs(said);
            assert!(found.iter().flatten().all(|name| !name.starts_with("Romans")), "{said:?}: {found:?}");
        }
    }

    #[test]
    fn three_chapters_in_a_row_are_only_a_card() {
        for said in [
            "Matthew 5, 6 and 7 is the sermon on the mount.",
            "Genesis 1, 2 and 3 tell us about creation and the fall.",
            "In John 14, 15 and 16 Jesus speaks about the Holy Spirit.",
            "Romans 9, 10, and 11 are about Israel.",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
        // A range, a gap and a colon are still sure.
        assert_eq!(last_heard(&["Turn to Matthew 5, 6 to 7."]), ["Matthew 5:6 auto"]);
        assert_eq!(last_heard(&["Turn to Matthew 5, 8 and 9."]), ["Matthew 5:8 auto"]);
        assert_eq!(last_heard(&["Turn to Matthew 5:6 and 7."]), ["Matthew 5:6 auto"]);
    }

    #[test]
    fn a_chapter_named_in_passing_is_a_card() {
        for said in [
            &["As James says in James 1, count it all joy"][..],
            &["Nehemiah 8, where the people stood, is on my heart"],
            &["Open to Mark 4,", "no, the chapter before"],
            // Someone wrote or sang the chapter.
            &["Isaiah wrote Isaiah 6 after the king died"],
            &["Miriam sang Exodus 15 by the sea"],
            &["Jeremiah wept, and he wrote Lamentations 3 in the ruins"],
            &["Solomon gives us Proverbs 3 as a guide"],
        ] {
            assert!(only_cards(said), "{said:?}: {:?}", heard(said));
        }
        // A count, a name book or no writer stays quiet.
        for said in [
            "David wrote Psalm 23 years ago",
            "Paul wrote Romans 2 letters home",
            "Sarah wrote Mark 3 notes after church",
            "Kofi sang Psalm 2 songs to us",
            "we visited Ephesus 2 days after",
            "Paul wrote Galatians 5 people came",
            // A child's name opening the sentence, with loose talk after it.
            "Young Jeremiah 4 is at the front desk.",
            "Micah 3 tries in the rugby match.",
        ] {
            assert!(heard(&[said]).iter().all(Vec::is_empty), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_person_or_a_word_before_a_number_is_not_a_chapter() {
        for said in [
            "Brother Mark, 10 minutes left.",
            "Ruth is 40 next month.",
            "Job number 2 is done.",
            "Daniel and his 3 sons are here.",
            "Numbers grew, 12 new members joined.",
            "Acts of mercy: 3 visits a week.",
            "Pastor John, 5 minutes",
        ] {
            assert!(heard(&[said]).iter().all(Vec::is_empty), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn every_verse_in_a_list_is_heard() {
        for (said, want) in [
            ("Hebrews 4:12 and 10:24", vec!["Hebrews 4:12", "Hebrews 10:24"]),
            ("Luke 6 verses 27, 31 and 35", vec!["Luke 6:27", "Luke 6:31", "Luke 6:35"]),
            ("Romans 5:1, 5 and 8", vec!["Romans 5:1", "Romans 5:5", "Romans 5:8"]),
            ("Psalm 46:1 and also verse 10", vec!["Psalms 46:1", "Psalms 46:10"]),
            // The chapter said again before each verse.
            ("Romans 8:1, 8:28 and 8:38", vec!["Romans 8:1", "Romans 8:28", "Romans 8:38"]),
            ("Matthew 5:3, 5:8, 5:9.", vec!["Matthew 5:3", "Matthew 5:8", "Matthew 5:9"]),
            ("Psalm 34:4, 34:8", vec!["Psalms 34:4", "Psalms 34:8"]),
            ("Romans 5:1, 5:8 and verse 10", vec!["Romans 5:1", "Romans 5:8", "Romans 5:10"]),
            ("Genesis 1:1 and one twenty seven", vec!["Genesis 1:1", "Genesis 1:27"]),
            ("James 1:2, chapter one verse twelve", vec!["James 1:2", "James 1:12"]),
            ("John 6:35, 8:12 and verse 32", vec!["John 6:35", "John 8:12", "John 8:32"]),
            // Another chapter after a range.
            (
                "Romans 8:1 to 4, and then chapter 12 verse 2",
                vec!["Romans 8:1", "Romans 12:2"],
            ),
            ("James 1:2 to 4, then 1:12", vec!["James 1:2", "James 1:12"]),
            ("Hebrews 11:1 and 2, also 12:2", vec!["Hebrews 11:1", "Hebrews 12:2"]),
            (
                "Ephesians 2:8 and 9 as well as chapter 4 verse 32",
                vec!["Ephesians 2:8", "Ephesians 4:32"],
            ),
            ("Psalm 103:1 down to 5, then 103:12", vec!["Psalms 103:1", "Psalms 103:12"]),
        ] {
            assert_eq!(queued(&[said]), [want], "{said}");
        }
        // A list with no colon and no "verses" may be counting, so it stays a card.
        assert!(only_cards(&["Luke 6 27, 31 and 35"]));
        // A time or a count after the verse is not another verse.
        for (said, want) in [
            ("Romans 8:28, 10:30 we pray", vec!["Romans 8:28"]),
            ("John 3:16 and 17, then 2 announcements", vec!["John 3:16"]),
            ("Mark 4:39, then 6:30 on Sunday", vec!["Mark 4:39"]),
            ("Luke 15:4 and then 3:00 lunch", vec!["Luke 15:4"]),
        ] {
            assert_eq!(refs(&[said]), [want], "{said}");
        }
    }

    #[test]
    fn digits_run_together_split_only_one_way() {
        // Romans has 16 chapters, so "1012" can only be 10:12.
        assert_eq!(refs(&["Romans 1012"]), [["Romans 10:12"]]);
        assert!(only_cards(&["Romans 1012"]));
        // "John 111" could be 1:11 or 11:1, so it says nothing.
        assert!(heard(&["John 111 tells"]).iter().all(Vec::is_empty));
        // A real chapter number is never split.
        assert_eq!(refs(&["Psalm 119"]).concat(), ["Psalms 119:1"]);
    }

    #[test]
    fn misheard_book_names_and_hundreds_are_read() {
        assert_eq!(queued(&["Ecclesiastics 3 verse 1"]), [["Ecclesiastes 3:1"]]);
        assert_eq!(queued(&["Song of Songs 8 verse 6"]), [["Song of Solomon 8:6"]]);
        assert_eq!(queued(&["Psalm one nineteen, verse eleven"]), [["Psalms 119:11"]]);
        // A plural dropped after an ordinal said as a word.
        for (said, want) in [
            ("First Thessalonian 5:18", "1 Thessalonians 5:18"),
            ("Second Timothy chapter 1 verse 7", "2 Timothy 1:7"),
            ("Second Corinthian four seven", "2 Corinthians 4:7"),
            ("third John verse 2", "3 John 1:2"),
        ] {
            assert_eq!(refs(&[said]).concat(), [want], "{said}");
        }
        // A misheard book with "chapter" or a call before it offers the chapter as a card.
        for said in [
            "Turn to Second Thessalonian chapter 3.",
            "Hebrew chapter 11.",
            "Please open to Ephesian 6.",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
        for said in [
            "the first Ephesian 2 converts were Jews",
            "a second Galatian church had 3 elders",
            "the first Hebrew 12 years old",
            "the Second Philippian 4 meeting",
        ] {
            assert!(heard(&[said]).iter().all(Vec::is_empty), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_book_named_in_full_is_ordered_as_its_name_is() {
        for said in [
            "Open your Bibles to the book of James, chapter one.",
            "Turn with me to the book of James, chapter one.",
            "Please turn to the Gospel of John, chapter three.",
        ] {
            assert!(best(&[said]) >= 0.8, "{said}: {:?}", heard(&[said]));
        }
        for said in [
            "The book of James, chapter one, is about faith.",
            "In the book of James, chapter one, we see patience.",
            "Last week we turned to the book of James, chapter one.",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
    }

    #[test]
    fn a_range_past_the_end_of_the_chapter_stops_there() {
        for (said, want) in [
            ("Read Psalm 23 verses 1 to 10.", "Psalms 23:1-6"),
            ("Psalm 23 verse 4 to 60.", "Psalms 23:4-6"),
            // No chapter has 300 verses, so that number was misheard.
            ("John 3 verse 16 to 300.", "John 3:16"),
        ] {
            assert_eq!(spans(&[said]).concat(), [(want.to_string(), 1.0)], "{said}");
        }
    }

    #[test]
    fn a_date_after_a_list_puts_all_of_it_off() {
        for said in [
            "We will be reading John 3:16 and Romans 8:28 next Sunday.",
            "Read John 3:16 and Romans 8:28 tomorrow.",
            "John 3:16 and Romans 8:28 on Sunday.",
            "John 3 16 is probably the most famous verse in America.",
        ] {
            assert!(only_cards(&[said]), "{said}: {:?}", heard(&[said]));
        }
        assert_eq!(queued(&["Turn to John 3:16 and Romans 8:28."]), [["John 3:16", "Romans 8:28"]]);
        assert_eq!(queued(&["Turn to John 3:16 and Romans 8:28 later."]), [["John 3:16"]]);
    }
}
