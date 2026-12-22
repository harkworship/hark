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
                    from = at + joined.text[at..].chars().next().map_or(0, char::len_utf8);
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
            let opens = index == 0 && carried && wordless(&text[..found.start]);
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
                        && (fixed || wordless(&text[prev.end..found.start]))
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

/// Whether `text` holds only spaces and punctuation.
fn wordless(text: &str) -> bool {
    text.chars().all(|ch| ch.is_whitespace() || ch.is_ascii_punctuation())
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
mod tests;
