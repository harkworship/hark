//! Spots hymn numbers and cued song titles for the app to resolve against its hymnals.

use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use aho_corasick::AhoCorasick;

use crate::direct::automaton::BookMatcher;
use crate::direct::parser::{
    addressing, after_hold, among as is_any, cancels, clause, clause_words, consume_number_at,
    correction_phrase_len, defers, ends_on, ends_on_correction, explained_gap, grouped_hundreds,
    lapsed, leads_refusal, lowered, marker_run, marker_run_with, negated, negated_clause,
    announces_later, negates_after, timed, later_other_talk, opens_after_event, opens_deferred,
    opens_with_connector, opens_with_number, order_after_comma, parse_spoken_number,
    is_refusal_words, refusal_head, take_back_phrase_len, tokenize, trails_off, unfinished, with_carry, Bare,
    Carry, Held, Kind, PutOff, Token, ADDRESS_WORDS, puts_off,
    CORRECTION_WORDS, GAP_WORDS, HEDGES as TITLE_HEDGES, HOLD_LATE, HOLD_WINDOW,
};
use crate::direct::detector::{first_sentence, last_sentence, points_back};
use crate::hymnal_names::{hymnal_named, HymnalName};

mod calls;
mod codes;
mod known_titles;
pub use codes::plain_title;
pub use known_titles::TitleIndex;

/// A spoken reference to a hymn or song. The app layer resolves it against
/// the hymnal database.
#[derive(Debug, Clone, PartialEq)]
pub enum SongQuery {
    /// "hymn 250", "hymn number two hundred fifty", "our opening hymn is 86"
    HymnNumber { number: i32, snippet: String },
    /// A hymn number that may not be whole ("hymn 120, uh,") or may be about
    /// another service. It shows as a card and is never queued.
    HymnCard { number: i32, snippet: String },
    /// A candidate song title spoken after a singing cue.
    Title(TitleCandidate),
    /// A song in the Twi supplement called by its code, as "N31" or "NG3". The app finds the
    /// song whose title starts with the code. Unless `sure`, it shows as a card.
    HymnCode { code: String, snippet: String, sure: bool },
}

#[derive(Debug, Clone, PartialEq)]
pub struct TitleCandidate {
    /// Cued words in their original casing.
    pub text: String,
    /// True when a singing cue came before it, so it may be queued. A card has it false.
    pub cued: bool,
    pub snippet: String,
    /// True when the whole fragment was the title with no cue at all ("Be Thou My Vision."),
    /// so only a title or first line said word for word may match it.
    pub whole: bool,
}

#[derive(Clone, Copy)]
enum Cue {
    Hymn,
    Homophone,
    Pm,
    /// "Song number 145" in a clause of its own.
    Song,
    Singing,
    /// A weaker way into a song, as in "we'll close with" or "let's go into".
    /// It takes a title only when Whisper wrote it with a capital. When
    /// `cued` is false the title goes to the app as uncued, so it shows as a
    /// card and never queues itself: "going into Egypt" is a sermon.
    Named { cued: bool },
}

const CUES: &[(&str, Cue)] = &[
    ("hymn", Cue::Hymn),
    ("hymnal", Cue::Hymn),
    ("hymnals", Cue::Hymn),
    ("hymnbook", Cue::Hymn),
    ("hymnbooks", Cue::Hymn),
    // Hymnals named with no hymn word in them. Which one it is goes to the app through
    // `SongSpotter::named_hymnal`.
    ("mhb", Cue::Hymn),
    ("sda", Cue::Hymn),
    ("pcg", Cue::Hymn),
    ("nch", Cue::Hymn),
    // "PCG Twi 12": the church's Twi book named before its number.
    ("pcg twi", Cue::Hymn),
    ("sda twi", Cue::Hymn),
    ("sankey", Cue::Hymn),
    ("sacred songs and solos", Cue::Hymn),
    ("golden bells", Cue::Hymn),
    ("mission praise", Cue::Hymn),
    ("ancient and modern", Cue::Hymn),
    ("hymnary", Cue::Hymn),
    ("him", Cue::Homophone),
    ("hem", Cue::Homophone),
    ("human", Cue::Homophone),
    // "sing hymns number 44" is "hymn" heard with an s, so it needs a call as "him" does.
    ("hymns", Cue::Homophone),
    ("pm", Cue::Pm),
    ("song", Cue::Song),
    ("let's sing", Cue::Singing),
    ("let’s sing", Cue::Singing),
    ("let us sing", Cue::Singing),
    ("we'll sing", Cue::Singing),
    ("we’ll sing", Cue::Singing),
    ("we will sing", Cue::Singing),
    ("join me in singing", Cue::Singing),
    ("join us in singing", Cue::Singing),
    ("sing with me", Cue::Singing),
    ("stand and sing", Cue::Singing),
    ("our opening hymn", Cue::Singing),
    ("our closing hymn", Cue::Singing),
    ("the opening hymn", Cue::Singing),
    ("the closing hymn", Cue::Singing),
    ("as we sing", Cue::Singing),
    ("and sing", Cue::Singing),
    ("now sing", Cue::Singing),
    ("choir will sing", Cue::Singing),
    ("going to sing", Cue::Singing),
    ("gonna sing", Cue::Singing),
    ("next song is", Cue::Singing),
    ("last song is", Cue::Singing),
    ("next hymn is", Cue::Singing),
    ("hymn of the day is", Cue::Singing),
    ("song of the day is", Cue::Singing),
    ("us to sing", Cue::Singing),
    ("now we sing", Cue::Singing),
    ("now we'll sing", Cue::Singing),
    ("now we’ll sing", Cue::Singing),
    ("worship with", Cue::Named { cued: false }),
    ("close with", Cue::Named { cued: true }),
    ("take us into", Cue::Named { cued: true }),
    ("lead us in", Cue::Named { cued: true }),
    ("let's all sing", Cue::Singing),
    ("let’s all sing", Cue::Singing),
    ("let us all sing", Cue::Singing),
    ("closing song is", Cue::Singing),
    ("opening song is", Cue::Singing),
    ("song this morning is", Cue::Singing),
    ("hymn this morning is", Cue::Singing),
    ("ancient and modern", Cue::Hymn),
    ("the song is", Cue::Named { cued: false }),
    ("the song is called", Cue::Named { cued: false }),
    ("the hymn is called", Cue::Named { cued: false }),
    ("go into", Cue::Named { cued: false }),
    ("going into", Cue::Named { cued: false }),
    ("next song", Cue::Named { cued: false }),
    // "The youth will sing Because He Lives" names who sings, so only after one of SINGERS.
    ("will sing", Cue::Named { cued: true }),
    ("lift our voices with", Cue::Named { cued: true }),
    ("lift up our voices with", Cue::Named { cued: true }),
    ("raise our voices with", Cue::Named { cued: true }),
    // "Choir, give us Leaning on the Everlasting Arms". Only with a singer before it.
    ("give us", Cue::Named { cued: true }),
    // Pidgin: "make we sing" is "let us sing", "we go sing" is "we will sing".
    ("make we sing", Cue::Singing),
    ("make we all sing", Cue::Singing),
    ("we go sing", Cue::Singing),
    // "The men's fellowship will render Onward, Christian Soldiers". Only with a singer before.
    ("will render", Cue::Named { cued: true }),
    ("to render", Cue::Named { cued: true }),
    ("now render", Cue::Named { cued: true }),
    ("will minister", Cue::Named { cued: true }),
    ("special number is", Cue::Named { cued: true }),
    ("special number will be", Cue::Named { cued: true }),
    ("special song is", Cue::Named { cued: true }),
    ("special song will be", Cue::Named { cued: true }),
    ("special item is", Cue::Named { cued: true }),
    // "Let us praise God with To God Be the Glory", where "open with Psalm 23" reads.
    ("praise god with", Cue::Named { cued: true }),
    ("praise the lord with", Cue::Named { cued: true }),
    ("praise him with", Cue::Named { cued: true }),
    ("worship god with", Cue::Named { cued: true }),
    ("worship the lord with", Cue::Named { cued: true }),
    ("open with", Cue::Named { cued: true }),
    ("start with", Cue::Named { cued: true }),
    ("begin with", Cue::Named { cued: true }),
    ("end with", Cue::Named { cued: true }),
];

/// Who can be asked to "give us" a song.
const SINGERS: &[&str] = &[
    "choir", "youth", "singers", "team", "band", "group", "congregation", "children", "ladies",
    "men", "women", "brothers", "sisters", "quartet", "soloist", "fellowship", "guild",
    "ensemble", "duet", "trio", "chorale", "chorus",
];

/// Cues that only ever name a title, never a number.
const TITLE_ONLY_CUES: &[&str] = &[
    "will render", "to render", "now render", "will minister", "special number is",
    "special number will be", "special song is", "special song will be", "special item is",
    "praise god with", "praise the lord with", "praise him with", "worship god with",
    "worship the lord with", "open with", "start with", "begin with", "end with",
];

/// Titles a person who leads a song goes by: "Brother Kwame will sing", "Mama Esi, give us".
const SINGER_TITLES: &[&str] = &[
    "mama", "maame", "papa", "brother", "sister", "auntie", "aunty", "uncle", "pastor", "elder",
    "deacon", "deaconess", "mr", "mrs", "miss", "madam", "nana", "minister", "evangelist",
    "prophet", "prophetess", "bishop", "reverend", "rev", "dr", "mummy", "daddy", "guest",
    "leader", "family",
];

/// Capital words that are no person's name before "will sing": "She will sing", "God will".
const NOT_NAMES: &[&str] = &[
    "i", "he", "she", "we", "they", "you", "it", "who", "everyone", "everybody", "someone",
    "nobody", "all", "god", "jesus", "lord", "christ", "father", "spirit", "heaven", "angels",
    "saints", "the", "this", "that", "then", "now", "today", "tomorrow", "so", "and", "but",
    "also", "next", "here", "there", "what", "which", "one", "church",
];

/// What a service has that isn't a song, so "let's open with Prayer" names none.
const SERVICE_PARTS: &[&str] = &[
    "prayer", "prayers", "announcements", "offering", "offertory", "testimony", "testimonies",
    "scripture", "scriptures", "reading", "readings", "communion", "welcome", "greetings",
    "benediction", "sermon", "word", "lord's", "bible", "devotion", "silence", "meditation",
];

/// How a sentence that only greets or thanks opens: "Good Morning Church", "Thank You Jesus".
const GREETINGS: &[&str] = &[
    "good", "happy", "thank", "thanks", "welcome", "please", "amen", "hallelujah", "sorry",
    "excuse", "congratulations", "okay", "ok", "alright", "well", "yes", "no", "hello", "hi",
];

const PENDING_HYMN_TTL: Duration = Duration::from_secs(20);
/// Cue words read in one fragment. A spoken fragment has a handful, so this
/// only stops a pasted wall of text from costing more than a few milliseconds.
const MAX_CUES: usize = 64;
const TITLE_MAX_WORDS: usize = 8;
const PENDING_TITLE_MAX_WORDS: usize = 8;
const SNIPPET_MAX_CHARS: usize = 80;
const TITLE_LEADING_FILLER: &[&str] = &["is"];
const TITLE_TRAILING_FILLER: &[&str] = &[
    "together", "now", "today", "again", "please", "everyone", "this", "morning", "evening",
    "tonight", "church", "my", "brethren", "twice", "loud", "louder",
];
/// Parts of a song, as in "sing the first verse" or "the chorus again".
const SONG_PARTS: &[&str] = &["verse", "verses", "chorus", "stanza", "refrain", "bridge"];
const PENDING_FILLER: &[&str] = &["all", "let", "us", "let's", "let’s", "everyone", "is"];
/// What can follow a hymn number that stands on its own, as in "34, please"
/// or "45 in the red hymnal". "Three of us went" is not a hymn.
const AFTER_NUMBER: &[&str] = &[
    "please", "everyone", "together", "and", "in", "from", "on", "the", "our", "your", "let's",
    "let’s", "let", "we", "church", "brethren", "all", "instead",
];
/// "Sang" or "remember" just before a hymn word is another service, dated or not.
const SUNG: &[&str] = &[
    "sang", "sung", "had", "did", "was", "were", "remember", "practised", "practiced", "yesterday",
    "loved", "wrote",
];
/// Whether a number comes straight before the hymn word of the call at `call`, as "Three hymn 15"
/// heard for "Twi hymn 15". The word was misheard, so which hymnal is meant is in doubt.
fn misheard_hymnal(tokens: &[Token<'_>], call: Option<usize>) -> bool {
    let Some(call) = call else { return false };
    let hymn = |at: usize| tokens[at].is_any(&["hymn", "hymnal"]);
    let word = match call.checked_sub(1) {
        Some(at) if hymn(at) => at,
        Some(at) if at > 0 && tokens[at].is_word("number") && hymn(at - 1) => at - 1,
        _ => return false,
    };
    word.checked_sub(1).is_some_and(|at| tokens[at].is_number())
}

/// [`misheard_hymnal`] with the pause after the misheard word: "Three" or "Let us sing three",
/// then "hymn 15." A number with a word of its own ("Hymn 120", "Psalm 23") is another call, and
/// so is one with a stop after it.
fn misheard_before(before: &str, tokens: &[Token<'_>]) -> bool {
    if !tokens.first().is_some_and(|token| token.is_any(&["hymn", "hymnal"])) {
        return false;
    }
    match &tokenize(before)[..] {
        [number] => number.is_number(),
        [.., lead, number] => number.is_number() && lead.is_any(&["sing", "singing"]),
        [] => false,
    }
}

/// "Hymn 34 is one of my favourites" describes a hymn rather than calling it.
const TALK_AFTER_NUMBER: &[&str] = &["is", "was", "has", "had", "would", "were", "every"];
/// "That old hymn." talks about a hymn, so no number is coming.
const NOT_A_CALL: &[&str] = &[
    "a", "an", "that", "this", "old", "favourite", "favorite", "every", "each", "new", "same",
    "whole", "beautiful", "great",
];
/// Words that open the next sentence after a held call to sing, so what they
/// open is talk and not a title. Words like "we" or "turn" can start a song,
/// so those stay a card.
const SENTENCE_STARTS: &[&str] = &[
    "let", "let's", "let’s", "amen", "hallelujah", "halleluyah", "alleluia", "everyone",
    "everybody", "church", "please", "ushers", "okay", "alright",
];
/// "Praise the Lord" or "Thank you" after a held cue is an exclamation, not a song.
const EXCLAMATIONS: &[&str] = &[
    "praise the lord", "praise god", "praise him", "praise jesus", "thank you", "thanks",
];
/// Words a title can't end on, as in "Great Is" or "Rock of".
const JOINING_WORDS: &[&str] = &[
    "is", "of", "the", "and", "my", "thy", "to", "a", "in", "be", "o", "at", "with", "for", "your",
];
/// Words after "as" that start talk about the song, as in "Rock of Ages as
/// the offertory". "Just As I Am" goes on.
const AS_THE: &[&str] = &["the", "our", "a", "we"];
/// Words after a comma that start the next call, as in "Oceans, let us sing".
const AFTER_TITLE_COMMA: &[&str] = &[
    "let", "let's", "let’s", "everyone", "everybody", "church", "please", "all", "and",
];
/// Words that start the next sentence rather than the rest of a title.
const NOT_GOING_ON: &[&str] = &[
    "let", "let's", "let’s", "we", "we'll", "we’ll", "i", "you", "everyone", "everybody", "church",
    "now", "amen", "stand", "sit", "turn", "hallelujah", "halleluyah", "alleluia", "hosanna",
    "praise", "glory", "thank", "thanks", "come", "clap", "sing", "yes",
];
/// A title can't start with these. "Hymn number" after "let us sing" is a
/// number still coming, and "and then we pray" is the next sentence.
const NOT_TITLE_START: &[&str] = &[
    "hymn", "hymns", "hymnal", "hymnals", "mhb", "number", "no", "page", "and", "then", "so",
    "but", "about", "please", "can", "could", "would", "not", "pray", "kneel",
];
/// Lowercase function words that open talk, as in "after the announcements".
/// A capital straight after one can still start a title: "to God be the glory".
const LOWERCASE_TALK_OPENERS: &[&str] = &["to", "by", "after", "before", "in", "sung"];
/// Lowercase words that start talk rather than a title, as in "sing with all
/// your heart". In capitals they can start one.
const LOWERCASE_NOT_TITLE_START: &[&str] = &[
    "with", "something", "praises", "of", "for", "that", "again", "along", "unto", "as", "while",
    "first", "next", "later", "now", "together",
];
/// What can follow "it" in "let's sing it again", which is not a title.
const AFTER_IT: &[&str] = &["again", "one", "once", "more", "yet"];
/// Words that put a second guess after a number, as in "5, maybe 6".
const HEDGES: &[&str] = &["maybe", "or", "perhaps", "even", "to", "and"];
/// Words before "the hymn" that talk about it, as in "about the hymn". "For" is
/// talk too, unless a call word comes with it, as in "stand for the hymn".
const TALK_BEFORE: &[&str] = &["about", "thank", "thanks"];
/// Things a service leads into that aren't songs.
const NOT_TITLES: &[&str] = &[
    "a song", "a hymn", "a psalm", "to the Lord", "unto the Lord", "to God", "to him", "for us",
    "for you", "prayer", "a prayer", "worship", "it", "out loud", "along", "loud", "louder",
    "the hymn", "that hymn", "this hymn", "our hymn", "the song", "that song", "this song",
    "our song", "it with me", "it with us", "that",
];
/// "After the hymn 2 ushers" and "during the opening hymn" place a hymn in
/// time, so a number after it is a count.
const TIME_WORDS: &[&str] = &["after", "during", "before", "through", "throughout"];
const HYMN_WORDS: &[&str] =
    &["the", "this", "our", "opening", "closing", "next", "last", "first", "final"];
/// Words that can follow a hymn word that is still waiting for its number,
/// as in "the next hymn will be" or "turn to hymn". "The hymn writer said" is
/// talk about a hymn.
const CALL_TAIL: &[&str] = &[
    "is", "will", "be", "number", "no", "to", "at", "the", "your", "our", "please", "today",
    "this", "morning", "evening", "now", "everyone", "we", "are", "going", "sing", "let", "us",
    "let's", "let’s", "all", "and", "turn", "open", "in", "book", "books", "next", "for", "of",
    "from", "on", "page", "day", "ready", "out", "um", "uh", "er", "ah", "erm", "hmm",
];
/// Words that can follow a hymn number and end in "s" without being a count.
const NUMBER_TAIL: &[&str] = &[
    "verse", "verses", "stanza", "stanzas", "hymns", "times", "as", "when", "while", "everybody",
    "everyone", "all", "now", "then", "to", "for", "of", "at", "with", "will", "stand",
    "standing", "sing", "again", "book", "books", "hymnal", "hymnals", "number", "um", "uh",
];
/// Plural nouns that don't end in "s".
const IRREGULAR_PLURALS: &[&str] = &["people", "men", "women", "children"];
/// A call word before a hymn word means a number after it is a call.
const CALL_WORDS: &[&str] = &[
    "sing", "singing", "turn", "open", "take", "stand", "rise", "next", "opening", "closing",
];
/// Words Whisper writes for a pause. A fragment of only these keeps a hold.
const FILLER: &[&str] = &["um", "uh", "er", "ah", "erm", "hmm", "eh", "ehm"];
const QUANTITY_WORDS: &[&str] = &[
    "year", "years", "percent", "people", "person", "time", "times", "day", "days", "week",
    "weeks", "month", "months", "minute", "minutes", "hour", "hours", "dollar", "dollars",
    "member", "members", "verse", "verses", "stanzas", "second", "seconds", "copy", "copies", "am",
    "pm", "thousand", "million", "billion",
];

/// What an open number keeps in `lead` when its call was refused or put off.
const PUT_OFF: &str = "!";

#[derive(Clone, Copy)]
enum PendingKind {
    Number { allow_title: bool },
    /// A hymn number that ended the fragment and could still grow, as "hymn
    /// four" can with "hundred and six" in the next one.
    Open(i32),
    /// A hymn number that ended on a correction word: the fix is in the next
    /// fragment ("hymn 245, sorry" then "254").
    Fixing(i32),
    /// A number said, then a comma and a few words: a card until the next fragment.
    Held(i32),
    Title { capital: bool, cued: bool },
    /// A title said and then a comma, as in "let us sing Amazing Grace,". It is out as a card
    /// and `carry` keeps it. The next fragment says what became of it, as it does for a held
    /// hymn number: a refusal leaves the card, anything else releases the title once.
    Comma { capital: bool, cued: bool },
    /// A title said, then a filler, hedge or word of address, and nothing else.
    /// The title is out as a card and `carry` keeps it. The next fragment says
    /// whether another title follows. If none does, the held one is released.
    Aside { capital: bool, cued: bool, hedged: bool },
}

struct PendingHymn {
    armed_at: Instant,
    snippet: String,
    kind: PendingKind,
    /// Number words from the last fragment that may go on, as in "four" then
    /// "hundred and six".
    carry: String,
    /// The sentence before a held number, read with what follows it when the hold ends. An
    /// open number puts [`PUT_OFF`] here when its call was refused or put off, so nothing
    /// releases it as a queue.
    lead: String,
}

/// Whether a call waits on nothing more once the room has been quiet: "four hundred and" has
/// more to come however long it is, and a refusal, a correction or a "not" stays a card.
fn releases_by_time(state: &PendingHymn) -> bool {
    let tail = state.snippet.split_once(state.carry.as_str()).map_or(",", |split| split.1);
    match state.kind {
        PendingKind::Open(_) => state.lead.is_empty() && !ends_on(&state.snippet, "and"),
        PendingKind::Held(_) => lapsed(&tokenize(&state.carry)),
        PendingKind::Title { .. } => !state.carry.is_empty(),
        PendingKind::Comma { .. } => lapsed(&tokenize(tail)),
        PendingKind::Aside { hedged, .. } => !hedged,
        PendingKind::Number { .. } | PendingKind::Fixing(_) => false,
    }
}

/// Spots hymn numbers and cued title candidates across transcript fragments.
pub struct SongSpotter {
    matcher: &'static AhoCorasick,
    pending: Option<PendingHymn>,
    /// When a hymn number last went out, and which, so a correction can follow it.
    /// The last number sent, and whether it was queued (a card is no call to fix).
    last_number: Option<(Instant, i32, bool)>,
    /// The sentence the last fragment left open, so a call split at a pause keeps its words.
    carry: Carry,
    /// When a fragment that was only a correction word came, so the number
    /// in the next one is the fix.
    correcting_at: Option<Instant>,
    /// Whether the call held now is one a quiet room releases, kept so a timer asks cheaply.
    releasable: bool,
    /// The hymnal named with the numbers the last call gave, as in "MHB 432".
    named: Option<HymnalName>,
    /// When the last fragment called the room to worship ("Let's all stand."), so a title
    /// said alone in the next one may be in sentence case.
    led_in: Option<Instant>,
    /// The installed titles, so one said word for word is heard with no cue.
    titles: Option<Arc<TitleIndex>>,
    /// The fragment before, whose music talk counts for a title in this one.
    last_text: String,
    /// When a fragment named the Nkekaho with no number, so a number opening the next is a code.
    supplement_at: Option<Instant>,
}

impl SongSpotter {
    pub fn new() -> Self {
        Self {
            matcher: cue_matcher(),
            pending: None,
            last_number: None,
            carry: Carry::default(),
            correcting_at: None,
            releasable: false,
            named: None,
            led_in: None,
            titles: None,
            last_text: String::new(),
            supplement_at: None,
        }
    }

    /// Hears the installed titles said word for word, with or without a cue.
    pub fn set_titles(&mut self, titles: Arc<TitleIndex>) {
        self.titles = Some(titles);
    }

    /// An open number that nothing went on with in time was whole, but late: a card.
    /// The last of the tuple is whether a quiet room would have released it as it was.
    fn take_late_number(&mut self, now: Instant) -> Option<(i32, String, bool)> {
        let PendingHymn {
            kind: PendingKind::Open(number) | PendingKind::Fixing(number),
            armed_at,
            ..
        } = self.pending.as_ref().filter(|state| !open_and(state))?
        else {
            return None;
        };
        let number = *number;
        if !(HOLD_WINDOW..HOLD_LATE).contains(&now.duration_since(*armed_at)) {
            return None;
        }
        self.pending.take().map(|state| {
            // Only a round hundred said in digits is whole: "four hundred and" went on by its
            // own words, and the "#" in the carry says the digits were written.
            let quiet = state.lead.is_empty()
                && state.carry.starts_with('#')
                && releases_by_time(&state);
            (number, state.snippet, quiet)
        })
    }

    pub fn spot(&mut self, text: &str) -> Vec<SongQuery> {
        self.spot_at(text, Instant::now())
    }

    pub fn spot_at(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        // A dash or an ellipsis is a pause, as a comma is: "Amazing Grace, - no, sorry -".
        let marked = has_pause_mark(text);
        let text = if marked { pauses(text) } else { text.into() };
        self.carry.advance(&text, now);
        // "Our Methodist hymnal." then "Hymn 820.": a hymn word still waiting on its number
        // brings the hymnal it named, as long as it waits.
        let waited = match &self.pending {
            Some(PendingHymn { kind: PendingKind::Number { .. }, snippet, armed_at, .. })
                if now.duration_since(*armed_at) < PENDING_HYMN_TTL =>
            {
                Some(snippet.clone())
            }
            _ => None,
        };
        let mut found = self.spot_again(&text, now);
        // A title the cues missed: only when nothing else was heard or is held, so a call
        // the cues read, or refused, keeps its own reading. A hymn word waiting on its number
        // is answered by a title instead: "Processional hymn, Lift High the Cross."
        let waits = matches!(self.pending, Some(PendingHymn { kind: PendingKind::Number { .. }, .. }));
        if found.is_empty() && (self.pending.is_none() || waits) {
            found = self.known_titles(&text, false);
            if waits && !found.is_empty() {
                self.pending = None;
                self.releasable = false;
            }
        } else if self.guessed_titles(&found) {
            // The cues read a title the hymnals lack: "Let us sing King of My Life" for the
            // first line "King of my life, I crown thee now". What the hymnals hold is meant.
            let cued = found.iter().any(|query| matches!(query, SongQuery::Title(title) if title.cued));
            let heard = self.known_titles(&text, cued);
            if !heard.is_empty() {
                found = heard;
            }
        }
        let filler = text.split(|ch: char| !ch.is_alphanumeric()).all(|word| word.is_empty() || is_any(word, FILLER));
        if !filler {
            found = self.hear_code(found, &text, waited.as_deref(), now);
        }
        self.last_text.clear();
        self.last_text.push_str(&text);
        let numbered = found.iter().any(|query| said(query).is_some());
        self.named = self
            .hymnal_for(&found, &text)
            .or_else(|| waited.filter(|_| numbered).and_then(|line| hymnal_named(&line)));
        // A lead-in lasts one fragment. A pause word between keeps it.
        if leads_in(&text) {
            self.led_in = Some(now);
        } else if !filler {
            self.led_in = None;
        }
        found
    }

    /// Reads a Nkekaho code in `text` and puts it in `found` in place of the hymn number or
    /// title the other passes read from the same words. Most fragments hold no code shape,
    /// so this costs one byte scan.
    fn hear_code(&mut self, mut found: Vec<SongQuery>, text: &str, waited: Option<&str>, now: Instant) -> Vec<SongQuery> {
        let armed = self.supplement_at.take().is_some_and(|at| now.duration_since(at) < PENDING_HYMN_TTL);
        if !armed && !codes::might_hold(text) {
            return found;
        }
        let before = waited.unwrap_or(&self.last_text);
        let Some(heard) = codes::heard_code(text, before, armed) else {
            // "Let us sing from the Nkekaho." The number comes next, and the supplement is no title.
            if codes::names_supplement(text) {
                self.supplement_at = Some(now);
                found.retain(|query| !matches!(query, SongQuery::Title(title) if codes::is_supplement(&title.text)));
            }
            return found;
        };
        let words = &text[heard.said.clone()];
        found.retain(|query| match query {
            SongQuery::HymnNumber { number, .. } | SongQuery::HymnCard { number, .. } => *number != heard.number,
            SongQuery::Title(title) => !title.text.contains(words) && !codes::is_supplement(&title.text),
            SongQuery::HymnCode { .. } => true,
        });
        // A hymn word waiting for its number, or the same number held, is answered by the code.
        let answered = match self.pending.as_ref().map(|state| state.kind) {
            Some(PendingKind::Number { .. }) => true,
            Some(PendingKind::Open(number) | PendingKind::Fixing(number) | PendingKind::Held(number)) => {
                number == heard.number
            }
            _ => false,
        };
        if answered {
            self.pending = None;
            self.releasable = false;
        }
        found.push(SongQuery::HymnCode { code: heard.name, snippet: snippet_window(text), sure: heard.sure });
        found
    }

    /// Whether all `found` holds is titles, none of them one the hymnals hold.
    fn guessed_titles(&self, found: &[SongQuery]) -> bool {
        let Some(index) = self.titles.as_deref() else { return false };
        !found.is_empty()
            && found.iter().all(|query| matches!(query, SongQuery::Title(title) if !index.names_whole(&title.text)))
    }

    /// The installed titles heard in `text`. `cued` is a call to sing the cues read, which
    /// makes a title sure but never a first line or a slip.
    fn known_titles(&self, text: &str, cued: bool) -> Vec<SongQuery> {
        let Some(index) = self.titles.as_deref() else { return Vec::new() };
        known_titles::heard_titles(index, text, &self.last_text)
            .into_iter()
            .map(|heard| {
                SongQuery::Title(TitleCandidate {
                    text: heard.title,
                    cued: heard.sure || cued && !heard.weak,
                    snippet: snippet_window(text),
                    whole: true,
                })
            })
            .collect()
    }

    /// The hymnal the hymn numbers in the last [`Self::spot_at`] or [`Self::release_held`]
    /// were said with, as in "MHB 432" or "PCG hymn 46". `None` when no hymnal was named,
    /// so the number goes to the operator's own hymnal.
    pub fn named_hymnal(&self) -> Option<HymnalName> {
        self.named.clone()
    }

    /// The hymnal named in the sentence that gave `found` its numbers. The held call's own
    /// words count, as in "Methodist Hymn Book," then "number 1."
    fn hymnal_for(&self, found: &[SongQuery], text: &str) -> Option<HymnalName> {
        let mut line = String::new();
        for query in found {
            if let SongQuery::HymnNumber { snippet, .. } | SongQuery::HymnCard { snippet, .. } = query {
                line.push_str(snippet);
                line.push(' ');
            }
        }
        if line.is_empty() {
            return None;
        }
        line.push_str(&with_carry(text, self.carry.before()));
        hymnal_named(&line)
    }

    /// [`Self::spot_at`] for a fragment the carry has already moved past.
    fn spot_again(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        let found = tidy_titles(self.spot_inner(text, now));
        let found = cue_instead(found, text);
        self.note_number(&found, now);
        if found.is_empty() {
            self.note_refused_number(text, now);
        }
        self.releasable = self.pending.as_ref().is_some_and(releases_by_time);
        found
    }

    /// "Let us sing hymn 45, no" gives nothing, but the next fragment may name the right one
    /// ("not 45 but 46"), so the number refused is kept as if it had been sent.
    fn note_refused_number(&mut self, text: &str, now: Instant) {
        let body = text.trim_end_matches(|ch: char| !ch.is_alphanumeric());
        let Some((call, no)) = body.len().checked_sub(2).and_then(|at| body.split_at_checked(at))
        else {
            return;
        };
        if !no.eq_ignore_ascii_case("no") || call.ends_with(|ch: char| ch.is_alphanumeric()) {
            return;
        }
        let call = call.trim_end_matches([',', ' ']);
        // Read the call on the state a fresh spotter has, put aside for the moment, so no
        // second spotter is built for every fragment ending in "no".
        let kept = (
            self.pending.take(),
            std::mem::take(&mut self.carry),
            self.correcting_at.take(),
            self.last_number.take(),
        );
        let number = self.spot_inner(call, now).iter().find_map(said);
        (self.pending, self.carry, self.correcting_at, self.last_number) = kept;
        if let Some(number) = number {
            self.last_number = Some((now, number, true));
        }
    }

    fn note_number(&mut self, found: &[SongQuery], now: Instant) {
        if let Some(query) = found.iter().find(|query| said(query).is_some()) {
            let queued = matches!(query, SongQuery::HymnNumber { .. });
            self.last_number = said(query).map(|number| (now, number, queued));
        }
    }

    /// Whether a call is held that a quiet room releases, so a timer can skip the rest. A
    /// call that waits on more words ("four hundred and") or a refusal is not one.
    pub fn is_holding(&self) -> bool {
        self.releasable
    }

    /// Lets go of a call that no fragment followed up: once [`HOLD_WINDOW`] has passed since it
    /// was armed, what trailed it was only a comma, a filler or an address, and a title or
    /// number was waiting on nothing more, a full stop is read as the next fragment would be.
    /// A call still open on a refusal, a correction or a "not" stays the card it is. Called
    /// from a timer, so with nothing held it does no work.
    pub fn release_held(&mut self, now: Instant) -> Vec<SongQuery> {
        let Some(state) = self.pending.as_ref() else { return Vec::new() };
        let age = now.duration_since(state.armed_at);
        if age < HOLD_WINDOW {
            return Vec::new();
        }
        let ready = releases_by_time(state);
        let Some(state) = self.pending.take_if(|_| ready) else { return Vec::new() };
        self.releasable = false;
        if age >= HOLD_LATE {
            return Vec::new();
        }
        let found = tidy_titles(match state.kind {
            PendingKind::Open(number) => {
                self.grow_number((number, state.armed_at), &state.carry, state.snippet, ".", now)
            }
            PendingKind::Held(number) => {
                let held = (number, state.armed_at, state.snippet, (state.carry, state.lead));
                self.after_held(held, ".", (now, true))
            }
            _ => self.finish(state, ".", now),
        });
        self.named = self.hymnal_for(&found, "");
        self.note_number(&found, now);
        self.releasable = self.pending.as_ref().is_some_and(releases_by_time);
        found
    }

    /// "hymn 245" then "sorry, 254": the number just sent was wrong, and so
    /// was one still held open.
    fn corrected_number(&mut self, text: &str, now: Instant) -> Option<Vec<SongQuery>> {
        let fresh = |at: Instant| now.duration_since(at) < PENDING_HYMN_TTL;
        let waiting = self.correcting_at.take().is_some_and(fresh);
        let fixing = matches!(self.pending, Some(PendingHymn { kind: PendingKind::Fixing(_), .. }));
        let recent = self.last_number.filter(|&(at, ..)| fresh(at));
        let was_card = recent.is_some_and(|(.., queued)| !queued);
        let recent = recent.map(|(_, number, _)| number);
        let open = match self.pending {
            Some(PendingHymn {
                kind: PendingKind::Open(number)
                    | PendingKind::Fixing(number)
                    | PendingKind::Held(number),
                ..
            }) => Some(number),
            _ => None,
        };
        if !(recent.is_some() || open.is_some() || waiting) {
            return None;
        }
        let tokens = tokenize(text);
        let number = if waiting {
            number_after_fix(&tokens, text)
        } else {
            correction_number(text)
        };
        // "hymn 45," then "not 45": the call is refused, so it is never sent. The number said in
        // its place is read, and without one nothing goes out and the hold is gone.
        let number = match refusal_of(&tokens, text, open.or(recent), waiting) {
            Refusal::Instead(right) => Some(right),
            Refusal::Alone => {
                // A call said again after it was refused is a fresh one, no fix of the first.
                self.pending = None;
                self.last_number = None;
                return Some(Vec::new());
            }
            Refusal::No => number,
        };
        let Some(number) = number else {
            // "hymn 245" then "sorry" then "254".
            if only_a_correction(&tokens, waiting || fixing) {
                // "not yet" puts the call off with no fix to wait for: it said again is a fresh one.
                let wait = puts_off(&tokens) == Some(PutOff::Wait)
                    && !tokens.iter().any(|token| token.is_any(&["no", "nope", "sorry"]));
                self.correcting_at = (!wait).then_some(now);
                if wait {
                    (self.pending, self.last_number) = (None, None);
                    return Some(Vec::new());
                }
                // "Hymn 12," / "not that one," / "let me find it": the held call is read with
                // the words said in between.
                let held = self.pending.as_mut();
                if let Some(held) = held {
                    match held.kind {
                        PendingKind::Held(_) => held.carry = format!("{} {text}", held.carry),
                        // "Hymn 100" / "no": the call is refused, so a quiet room never queues it.
                        PendingKind::Open(_) => PUT_OFF.clone_into(&mut held.lead),
                        _ => {}
                    }
                }
                return Some(Vec::new());
            }
            return None;
        };
        // A held hymn is a card only for its comma, unless the words before it refused it.
        let refused_hold = matches!(&self.pending, Some(PendingHymn {
            kind: PendingKind::Held(_), snippet, ..
        }) if negated(snippet));
        self.pending = None;
        let was = open.or(recent);
        let fixed = fixed_query(number, was, text, snippet_window(text));
        // A fix to a card (a call that was negated, past or joined) is no call.
        let card = was_card && (open.is_none() || refused_hold);
        Some(vec![if card { into_card(fixed) } else { fixed }])
    }

    /// Keeps a half-heard call until the next fragment.
    fn hold(&mut self, kind: Option<PendingKind>, carry: String, text: &str, now: Instant) {
        self.pending = kind.map(|kind| PendingHymn {
            kind,
            armed_at: now,
            snippet: snippet_window(text),
            carry,
            lead: String::new(),
        });
    }

    #[allow(clippy::too_many_lines)] // one pass over the cues keeps the fragment cost flat
    fn spot_inner(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        // "Hymn 72, not this one, 7" in one breath reads as "Hymn 72," / "not this one, 7" does.
        if text.as_bytes().windows(4).any(|run| run.eq_ignore_ascii_case(b" one")) {
            let tokens = tokenize(text);
            let turned = (1..tokens.len()).find(|&at| tokens[at].is_word("not"));
            let found = turned
                .filter(|&at| {
                    // The number before the comma must follow a hymn word: "page 45, not".
                    let first = (0..at.saturating_sub(1))
                        .rev()
                        .take_while(|&i| tokens[i].is_number())
                        .last();
                    // "number" is a hymn word only after one or after "sing": not "page number 45".
                    let named = ["hymn", "hymns", "hymnal", "song"];
                    let hymn_word = |i: usize| {
                        tokens[i].is_any(&named)
                            || (tokens[i].is_word("number")
                                && i > 0
                                && tokens[i - 1].is_any(&["hymn", "hymnal", "song", "sing"]))
                    };
                    at > 0
                        && tokens[at - 1].kind == Kind::Comma
                        && first.is_some_and(|i| i > 0 && hymn_word(i - 1))
                })
                .and_then(|at| self.take_back(&tokens[at..], text, now));
            if let Some(found) = found {
                return found;
            }
        }
        if let Some(fixed) = self.corrected_number(text, now) {
            return fixed;
        }
        if let Some((number, snippet, quiet)) = self.take_late_number(now) {
            let late = snippet.clone();
            let found = self.with_number(number, snippet, text, now);
            // "Hymn number 100" then "and let us all stand" a while later: a quiet room would
            // have let 100 go as it was, and these words add no number to it.
            let tokens = tokenize(text);
            let adds = tens_after(number, text).is_some()
                || read_pending_number(&tokens, text).is_some();
            let refused = refuses("", text) || points_back("", text, false) || negates_after(text);
            if quiet && !adds && puts_off(&tokens).is_none() && !refused {
                return found;
            }
            return found
                .into_iter()
                .map(|query| match query {
                    SongQuery::HymnNumber { number: said, snippet }
                        if said == number && snippet == late =>
                        SongQuery::HymnCard { number, snippet },
                    other => other,
                })
                .collect();
        }
        // A cue still waiting for its number or title may outlast the hold window,
        // but what it completes then is a card.
        let pending = self.pending.take().filter(|state| {
            let waiting = matches!(state.kind, PendingKind::Number { .. }) || open_and(state)
                || matches!(state.kind, PendingKind::Title { .. }) && state.carry.is_empty();
            // A hold only the clock could release means speech went on, so the next fragment
            // decides it up to HOLD_LATE.
            let ttl = if waiting {
                PENDING_HYMN_TTL
            } else if releases_by_time(state) {
                HOLD_LATE
            } else {
                HOLD_WINDOW
            };
            now.duration_since(state.armed_at) < ttl
        });
        let late = pending
            .as_ref()
            .is_some_and(|s| !releases_by_time(s) && now.duration_since(s.armed_at) >= HOLD_WINDOW);
        if text
            .split(|ch: char| !ch.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .all(|word| is_any(word, FILLER))
        {
            // "Amazing Grace" then "um" then "Blessed Assurance" are two titles.
            self.pending = pending.map(|state| match state.kind {
                PendingKind::Title { capital, cued } | PendingKind::Comma { capital, cued }
                    if !state.carry.is_empty() =>
                    PendingHymn {
                    kind: PendingKind::Aside { capital, cued, hedged: false },
                    ..state
                },
                _ => state,
            });
            return Vec::new();
        }
        // "hold on", "wait", "not yet" or "X instead" after a held call: it is not sent, and what
        // else the fragment says is read on its own.
        if let Some(state) = pending.as_ref() {
            let put_off = puts_off(&tokenize(text));
            let fix = matches!(state.kind, PendingKind::Title { .. } | PendingKind::Comma { .. }
                | PendingKind::Aside { .. });
            // A title is also refused by "not that one, Blessed Assurance", which names the
            // right one, so only a wait or an instead takes it back here.
            let takes = match state.kind {
                PendingKind::Open(_) | PendingKind::Held(_) => put_off.is_some(),
                _ => fix && matches!(put_off, Some(PutOff::Wait | PutOff::Instead)),
            };
            if takes {
                return self.set_aside(pending, put_off == Some(PutOff::Instead), text, now);
            }
        }
        match pending {
            Some(PendingHymn { kind: PendingKind::Open(number), carry, snippet, armed_at, lead }) => {
                let found = self.grow_number((number, armed_at), &carry, snippet, text, now);
                // A number put off or refused grows into a card, never a queue.
                return if lead.is_empty() { found } else { demote_first(found) };
            }
            Some(PendingHymn { kind: PendingKind::Fixing(number), snippet, carry, .. }) =>
                return self.after_correction(number, (snippet, carry), text, now),
            Some(PendingHymn { kind: PendingKind::Held(number), armed_at, snippet, carry, lead }) =>
                return self.after_held(
                    (number, armed_at, snippet, (carry, lead)),
                    text,
                    (now, false),
                ),
            _ => {}
        }
        let mut numbers = Vec::new();
        let mut joined = Vec::new();
        let mut titles = Vec::new();
        let mut hold = None;
        let mut carry = String::new();
        let mut tokens = None;
        let mut full_scans = 0;

        for found in self.matcher.find_overlapping_iter(text).take(MAX_CUES) {
            let (start, end) = (found.start(), found.end());
            let before = &text[..start];
            let after = &text[end..];
            if before.chars().next_back().is_some_and(word_char)
                || after.chars().next().is_some_and(word_char)
                || follows_time_word(before)
            {
                continue;
            }
            // "As we sing, think about his greatness" names no song. "Next song is" is a
            // cue of its own, and a stronger one than "next song".
            let phrase = CUES[found.pattern().as_usize()].0;
            let is_next = || after.split_whitespace().next().is_some_and(|w| w == "is");
            // "Give us this day" is a prayer and "the band will give us" talk: a singer must be
            // asked straight out, as in "Choir, give us" or "Youth, please give us".
            let asks_singer = || {
                let mut words = last_words(sentence_tail_keep_comma(before), 2);
                let last = words.next().unwrap_or("");
                is_any(last, SINGERS)
                    || is_any(last, &["please", "now"]) && words.next().is_some_and(|w| is_any(w, SINGERS))
            };
            if phrase == "as we sing" && after.starts_with(',')
                || phrase == "next song" && is_next()
                || phrase == "give us" && !asks_singer() && !names_singer(before) && !opens_call(before, after)
                // "The youth will sing" names who sings. "She will sing" is talk about a person.
                || matches!(phrase, "will sing" | "will render" | "will minister") && !names_singer(before)
                || matches!(phrase, "to render" | "now render") && !singer_in_clause(before)
                // "The band will give us Five minutes" gives time, not a song.
                || phrase == "give us" && gives_time(after)
                // "Let's open with Prayer" and "give us the Announcements" name no song.
                || (phrase.ends_with(" with") || TITLE_ONLY_CUES.contains(&phrase) || phrase == "give us")
                    && names_no_song_part(after)
            {
                continue;
            }
            match CUES[found.pattern().as_usize()].1 {
                cue @ (Cue::Singing | Cue::Named { .. }) => {
                    // "The choir is going to render 3 songs" and "Kofi, give us 5 minutes" count:
                    // these cues only ever name a title.
                    let singer = || last_words(before, 1).any(|word| is_any(word, SINGERS));
                    let titles_only = TITLE_ONLY_CUES.contains(&phrase)
                        || phrase == "give us" && !asks_singer()
                        || phrase == "will sing" && !singer();
                    let (capital, cued) = match cue {
                        Cue::Named { cued } => (true, cued),
                        _ => (false, true),
                    };
                    let tokens = tokens.get_or_insert_with(|| tokenize(text));
                    let tail = &tokens[tokens.partition_point(|token| token.start < end)..];
                    // "Amazing Grace, sorry, Blessed Assurance" names the second.
                    // The first cue reads the whole fragment, so a long chain of
                    // corrections finds its last title. Later ones read a window,
                    // so many cues in one fragment stay linear.
                    let window = if full_scans == 0 { after } else { title_window(after) };
                    let window = described_title(window).unwrap_or(window);
                    full_scans += 1;
                    let (after, back, replaced) = after_title_correction(window);
                    // "Amazing Grace, maybe not" takes it back: a card at most. So
                    // is a title said in place of another.
                    // "I don't think we'll sing Amazing Grace" is no call either.
                    // The cue's own words ("we'll sing") are part of the call being read.
                    let said = || with_carry(&text[..end], self.carry.before());
                    // "Amazing Grace, It Is Well instead": the title is said in place of this one.
                    let swapped = puts_off(&tokenize(after)) == Some(PutOff::Instead)
                        && after.contains([',', '.']);
                    let cued = cued && !back && !replaced && !swapped;
                    let cued = cued && !negated(&said()) && !announces_later(&said());
                    // "Our marriage must begin with Trust and Obey", "In heaven we will sing" and
                    // "Our hearts are lifted as we sing" are a sermon's words: a card.
                    let cued = cued
                        && !calls::far_off(&said())
                        && (!calls::LEADS.contains(&phrase)
                            || calls::leads_service(&with_carry(before, self.carry.before()), phrase))
                        && (phrase != "as we sing" || {
                            calls::asks_while_singing(&with_carry(before, self.carry.before()), after)
                        });
                    // "let us sing number 245" or "let us sing 245."
                    if let Some(number) = number_after_singing(tail, text).filter(|_| !titles_only) {
                        // Only a hymn word gives a second number its own cue, and "sing 2"
                        // may count verses: those are cards. "Let's sing 245" still queues.
                        let at = tokens.len() - tail.len();
                        let second = match tokens[..at].iter().rposition(Token::is_number) {
                            Some(prev) => {
                                !numbers.is_empty() && explained_gap(&tokens[prev + 1..at], false)
                            }
                            None => self.last_number.is_some_and(|(then, ..)| {
                                now.duration_since(then) < HOLD_WINDOW
                            }) && explained_gap(&tokens[..at], false),
                        };
                        let bare = matches!(tail[0].kind, Kind::Number(_));
                        // "Song number 5" may be the fifth on the list.
                        let listed = bare || tail[0].is_word("song");
                        let card = listed && number < 10 || bare && second;
                        if !numbers.contains(&number) && !joined.contains(&number) {
                            if card { &mut joined } else { &mut numbers }.push(number);
                        }
                    } else if let Some(title) = read_title(after, false, capital).filter(|_| {
                        // A refusal after a call just made may take it back.
                        let after_call = self.pending.is_some()
                            || self.last_number.is_some_and(|(then, ..)| {
                                now.duration_since(then) < HOLD_LATE
                            });
                        !states_after_refusal(tokens, start, after_call)
                    }) {
                        // "Amazing Grace and then Blessed Assurance" names two.
                        let next = after.find(&title).map(|at| &after[at + title.len()..]);
                        let next = next
                            .and_then(|rest| rest.trim_start().strip_prefix("and then "))
                            .and_then(|rest| read_title(rest, false, capital));
                        // "Let us sing Amazing Grace with our lives" is no call to sing it.
                        let past = after.find(&title).map_or("", |at| &after[at + title.len()..]);
                        let cued = cued && !names_no_song(&text[..end], &title) && !calls::runs_on(past);
                        let (found, hold, carry) = (&mut titles, &mut hold, &mut carry);
                        title_after_cue(title, after, (capital, cued), found, hold, carry);
                        let new = next.filter(|next| !titles.iter().any(|(t, _)| t == next));
                        titles.extend(new.map(|next| (next, false)));
                    } else if !back
                        && cue_is_incomplete(after)
                        && (hold.is_none()
                            || !capital
                                && matches!(hold, Some(PendingKind::Title { capital: true, .. })))
                    {
                        hold = Some(PendingKind::Title { capital, cued });
                    }
                }
                Cue::Song => {
                    let tokens = tokens.get_or_insert_with(|| tokenize(text));
                    let tail = &tokens[tokens.partition_point(|token| token.start < end)..];
                    if let Some((number, sure)) = song_number(before, tail, text) {
                        if !numbers.contains(&number) && !joined.contains(&number) {
                            if sure { &mut numbers } else { &mut joined }.push(number);
                        }
                    }
                }
                cue => {
                    let homophone = !matches!(cue, Cue::Hymn);
                    if homophone
                        && !homophone_is_licensed(before, after, matches!(cue, Cue::Pm))
                        && !(phrase == "him" && him_alone(before, &text[start..]))
                    {
                        continue;
                    }
                    let tokens = tokens.get_or_insert_with(|| tokenize(text));
                    let tail = &tokens[tokens.partition_point(|token| token.start < end)..];
                    // "The SDA 28 Fundamental Beliefs" and "Welcome to SDA 101" name a church
                    // and a class. A hymnal's letters call a number only after a call, as in
                    // "let us sing MHB 145" or "Our opening hymn is MHB 432", or as a clause
                    // of their own: "MHB 527, let's stand."
                    if SHORT_NAMES.contains(&phrase)
                        && !homophone_is_licensed(before, after, false)
                        && !names_a_hymn(before)
                        && !said_alone(before, tail)
                    {
                        continue;
                    }
                    let waiting = (&mut hold, &mut carry);
                    let found = (&mut numbers, &mut joined);
                    let before = with_carry(before, self.carry.before());
                    let book = phrase.starts_with("hymnal") || phrase.starts_with("hymnbook");
                    // "Put away your hymnals" holds the books, where "our Methodist hymnal" names one.
                    let books = matches!(phrase, "hymnals" | "hymnbooks")
                        || tail.first().is_some_and(|token| token.is_any(&["book", "books"]));
                    hymn_word(&before, (text, tail), (homophone, book, books), found, waiting);
                }
            }
        }
        if !numbers.is_empty() {
            // "Let's sing hymn 2, maybe not" calls it off. "Hymn 72, hold on." puts it off: a card.
            if ends_on_take_back(text) {
                let tokens = tokenize(text);
                let tail = tokens.iter().rposition(Token::is_number).map_or(0, |at| at + 1);
                let off = puts_off(&tokens[tail..]) == Some(PutOff::Wait);
                return numbers.into_iter().filter(|_| off).map(|n| card(n, text)).collect();
            }
            // "To God Be The Glory, then hymn 63" calls for both.
            let mut found = title_queries(titles, text);
            // "Hymn 60 and hymn 63" names the second itself, and is no card.
            joined.retain(|number| !numbers.contains(number));
            found.extend(self.said_numbers(numbers, text, now));
            found.extend(joined.into_iter().map(|number| card(number, text)));
            return found;
        }
        if !joined.is_empty() {
            return joined.into_iter().map(|number| card(number, text)).collect();
        }
        // "It Is Well is our next song" and "Joy to the World, let us sing" name the title
        // before its cue, so nothing waits.
        let mut first = None;
        if pending.is_none() && titles.is_empty() {
            if text.contains(" is ") || text.contains(" will be ") {
                if let Some(head) = one_sentence(text).and_then(|said| title_before_order(said, &said.to_ascii_lowercase())) {
                    titles.push((head.to_owned(), true));
                }
            }
            if titles.is_empty() && hold.is_none() {
                titles.extend(announced_title(text));
            }
            if titles.is_empty() {
                first = title_then_call(text);
            }
            if !titles.is_empty() || first.is_some() {
                hold = None;
            }
        }
        let holding = hold.is_some();
        self.hold(hold, carry, text, now);
        if !titles.is_empty() {
            return title_queries(titles, text);
        }
        if let Some(title) = first {
            return vec![title];
        }
        let found = match pending {
            // The "hymn" that ends "45, sorry, hymn" is the correction's, not a new call.
            Some(state) if hold.is_none() || ends_on_correction(text) => {
                self.finish(state, text, now)
            }
            Some(state) => self.finish_under_new_cue(state, text),
            None if self.last_number.is_some_and(|(at, ..)| now.duration_since(at) < HOLD_WINDOW) =>
            {
                // With no hymn word of its own, "and then 12" could be a time or a count.
                let tokens = tokenize(text);
                let number = connected_number(&tokens, text)
                    .or_else(|| Some(hymn_value(&tokens, not_this_one_then(&tokens)?)?.0));
                number.map_or(Vec::new(), |number| vec![card(number, text)])
            }
            None if holding => Vec::new(),
            None => {
                let led = self.led_in.is_some_and(|at| now.duration_since(at) < HOLD_LATE);
                cueless_title(text, led).into_iter().collect()
            }
        };
        found.into_iter().map(|query| if late { into_card(query) } else { query }).collect()
    }

    /// A held call that the fragment after it set aside. It is dropped, never sent, and the
    /// fragment is read on its own, so what it names in place is a call of its own. A title said
    /// "instead" with no cue of its own is still the one meant, as a card.
    fn set_aside(
        &mut self,
        pending: Option<PendingHymn>,
        instead: bool,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        self.last_number = None;
        // "It Is Well instead" or "Instead, It Is Well": the word is no part of the title.
        let tokens = tokenize(text);
        let spoken = |token: &&Token<'_>| matches!(token.kind, Kind::Word(_));
        let cut = match tokens.iter().find(|token| token.is_word("instead")).filter(|_| instead) {
            Some(word) if tokens.iter().rfind(spoken).is_some_and(|last| last.start == word.start) =>
                &text[..word.start],
            Some(word) => &text[word.end..],
            None => text,
        };
        let cut = if instead { cut.trim_matches(|ch: char| !ch.is_alphanumeric()) } else { cut };
        let found = match self.take_back(&tokens, text, now) {
            Some(found) => found,
            None => self.spot_inner(text, now),
        };
        let Some(state) = pending.filter(|_| found.is_empty() && instead) else { return found };
        let (PendingKind::Title { capital, .. }
        | PendingKind::Comma { capital, .. }
        | PendingKind::Aside { capital, .. }) = state.kind
        else {
            return found;
        };
        // "Sorry, It Is Well" and "Let's do It Is Well" lead in with words that are no title.
        let said = strip_correction(cut).map_or(cut, |(rest, _)| rest);
        let words = tokenize(said);
        let verb = |at: usize| words.get(at).is_some_and(|word| word.is_any(&["sing", "do", "play"]));
        let call = match words.first() {
            Some(lets) if lets.is_any(&["let's", "let’s"]) && verb(1) => 2,
            Some(lets) if lets.is_word("let") && words.get(1).is_some_and(|us| us.is_word("us")) && verb(2) => 3,
            _ => 0,
        };
        let said = words.get(call).map_or("", |word| &said[word.start..]);
        self.title_corrected(state, (said, false), capital, now)
    }

    /// "Hymn 72," then "not this one, 73" takes 72 back and names 73. A bare single digit
    /// ("not this one, 7") is too short to trust, so it is only a card.
    fn take_back(
        &mut self,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
    ) -> Option<Vec<SongQuery>> {
        let at = not_this_one_then(tokens)?;
        let lone = (at == 4).then(|| hymn_value(tokens, at)).flatten().filter(|&(n, _)| n < 10);
        if let Some((number, _)) = lone {
            return Some(vec![card(number, text)]);
        }
        Some(self.spot_inner(&format!("hymn {}", &text[tokens[at].start..]), now))
    }

    /// The fragment after a held hymn number: a second number with nothing
    /// joining it leaves the first a card, anything else releases it once.
    /// What followed the number is read with this fragment, and the sentence before the
    /// number in front, as one fragment would be read.
    fn after_held(
        &mut self,
        (number, armed_at, snippet, (carry, lead)): (i32, Instant, String, (String, String)),
        text: &str,
        (now, silent): (Instant, bool),
    ) -> Vec<SongQuery> {
        if let Some(found) = digits_go_on(number, text, &snippet) {
            return found;
        }
        let tokens = tokenize(text);
        // "Hymn 300, and" then "20": the "and" that ended the held fragment opens this one.
        let linked = ends_on(&carry, "and");
        let joined = if linked { format!("and {text}") } else { text.to_owned() };
        // "Hymn 45, church" then "not today": the address keeps its comma before the refusal.
        let named = clause_words(carry.trim_start_matches([',', ' ']));
        // A name goes on ("Pastor" then "Mensah") and "no" belongs to the words after it.
        let goes_on = text.starts_with(char::is_uppercase) || named.last() == Some(&"no");
        let gap = if addressing(&named) && !carry.ends_with(',') && !goes_on { "," } else { "" };
        let carry = format!("{carry}{gap} {text}");
        // "and" or "and then" may lead to a second number. Anything else, "please stand" or
        // "amen", says what became of the hymn.
        let connector = linked || opens_with_connector(&tokens);
        let heard = tokenize(&carry);
        // "Hymn 12," then "not that one, let me find it" takes it back and names nothing.
        let start = heard.iter().position(|t| t.kind != Kind::Comma).unwrap_or(heard.len());
        let rest = &heard[start..];
        if let [not, that, one, ..] = rest {
            let plain = not.is_word("not") && that.is_any(&["that", "this"]) && one.is_word("one");
            if plain && (3..rest.len()).all(|at| hymn_value(rest, at).is_none()) {
                return Vec::new();
            }
        }
        if !silent && matches!(after_hold(&tokens, false), Held::Keep) {
            let kind = PendingKind::Held(number);
            self.pending = Some(PendingHymn { armed_at, snippet, kind, carry, lead });
            return Vec::new();
        }
        // "Hymn 72," then "not 72, 73" takes 72 back and names 73.
        if let Some(at) = retracts(&tokens, number) {
            let rest = tokens.get(at).map_or("", |token| &text[token.start..]);
            if rest.is_empty() {
                return Vec::new();
            }
            return self.spot_inner(&format!("hymn {rest}"), now);
        }
        // "Hymn 72, we will" / "not sing it today": the words so far still trail off.
        if !silent && !tokens.iter().any(Token::is_number) && unfinished(&heard) {
            let kind = PendingKind::Held(number);
            self.pending = Some(PendingHymn { armed_at, snippet, kind, carry, lead });
            return Vec::new();
        }
        // "Hymn 300," then "and 20" is 320, as in one fragment.
        if let Some((tens, and, after)) = tens_after(number, &joined) {
            let said = SongQuery::HymnNumber { number: number + tens, snippet };
            return vec![if and && !refuses(&lead, after) { said } else { into_card(said) }];
        }
        let mut found = self.spot_inner(text, now);
        // "Hymn 72, and" then "73" names a second one, as "hymn 72 and 73" does.
        if linked && opens_with_bare_number(&tokens) {
            found.extend(hymn_number_at(&tokens, text).map(|(said, _)| card(said, text)));
        }
        // "verse 3" is no second number, and "Romans 8 28" is another kind of item. The same
        // number said again is no second one.
        let again = hymn_number_at(&tokens, text).is_some_and(|(said, _)| said == number);
        let bare = opens_with_bare_number(&tokens) && !opens_with_reference(text) && !again;
        let open = matches!(&self.pending, Some(PendingHymn {
            kind: PendingKind::Open(other) | PendingKind::Fixing(other) | PendingKind::Held(other),
            ..
        }) if *other != number);
        let named = tokens.windows(2).any(|pair| {
            pair[0].is_word("number") && pair[1].is_number() && pair[1].kind != Kind::Number(number)
        });
        let other = found.iter().filter_map(said).any(|said| said != number);
        let titled = found.iter().any(|query| matches!(query, SongQuery::Title(t) if t.cued));
        let second = bare || open || named || other || titled;
        // "Hymn 72, we no" then "go sing am" says no across the break, and "we sang it last
        // week" tells of another time.
        // After a connector the joined line drops the held number ("hymn 60, um, and 63"), so
        // the connector rules above still decide it.
        let whole = silent || connector || self.joined_calls(text, &snippet, number, now);
        if whole && !refuses(&lead, &carry) && (!second || connector) {
            found.retain(|query| said(query) != Some(number));
            found.insert(0, SongQuery::HymnNumber { number, snippet });
        }
        found
    }

    /// Whether the held number and this fragment read as one fragment give it a full call.
    /// The held words come from the open sentence, or from the snippet after a long gap.
    fn joined_calls(&self, text: &str, snippet: &str, number: i32, now: Instant) -> bool {
        let mut line = with_carry(text, self.carry.before()).replace('\u{2028}', " ");
        if !line.contains(snippet) {
            // The open sentence was dropped after a long gap, so join the held words by hand.
            line = format!("{snippet} {text}");
        }
        // The comma ending this fragment holds what it names, not the number said before it.
        let line = line.trim_end_matches([',', ' ']);
        let found = SongSpotter::new().spot_inner(line, now);
        found.iter().any(|query| {
            matches!(query, SongQuery::HymnNumber { number: n, .. } if *n == number)
        })
    }

    /// Numbers heard in this fragment, unless one said last could still grow.
    fn said_numbers(&mut self, numbers: Vec<i32>, text: &str, now: Instant) -> Vec<SongQuery> {
        let snippet = snippet_window(text);
        if let [number] = numbers[..] {
            // "hymn 245, sorry" then "254": the fix comes in the next fragment. What
            // followed the number is kept, as "hymn 72, we no" may be Pidgin for won't.
            let held = if ends_on_correction(text) {
                let tokens = tokenize(text);
                let at = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let after = at.map_or("", |at| &text[tokens[at].end..]);
                Some((PendingKind::Fixing(number), after.to_string()))
            } else {
                open_number(number, text).map(|words| (PendingKind::Open(number), words))
            };
            if let Some((kind, carry)) = held {
                let tokens = tokenize(text);
                let call = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let put_off = matches!(kind, PendingKind::Open(_))
                    && self.refused(text, &tokens, call.or(tokens.iter().rposition(Token::is_number)));
                let lead = if put_off { PUT_OFF.to_owned() } else { String::new() };
                let written = carry.starts_with('#');
                let early = (written || put_off).then(|| held_card(number, &snippet));
                self.pending = Some(PendingHymn { kind, armed_at: now, snippet, carry, lead });
                return early.into_iter().collect();
            }
            // "Hymn 120, uh," may get a "121", and "hymn 72 we sang last week"
            // is about another service. Both show as cards.
            let tokens = tokenize(text);
            let at = tokens.iter().rposition(Token::is_number);
            // "hymn 300 and twenty" is 320 said in two steps, as it is split in two fragments.
            let own = tokens.iter().position(|t| t.kind == Kind::Number(number));
            let (number, counts) =
                own.map_or((number, false), |at| with_and_tens(&tokens, at, number));
            // "hymn 245, sorry, 25" may be 254 cut short, so a fix with fewer digits is a card.
            let fixed = fixed_number(&tokens, number);
            let cut = fixed.is_some_and(|(_, shorter)| shorter);
            let after = at.map_or("", |at| &text[tokens[at].end..]);
            // "Hymn 120," waits like "Romans 8:28," does: the next fragment may refuse it.
            let hedged = trails_off(&tokens);
            // A fix is read for the call before the number it replaces.
            let queued = tokens.iter().position(|t| t.kind == Kind::Number(number));
            let call = fixed.map(|(first, _)| first).or(queued).or(at);
            let refused = self.refused(text, &tokens, call)
                || misheard_hymnal(&tokens, call)
                || misheard_before(&self.last_text, &tokens);
            // A fix with fewer digits stays a card, so nothing is held to queue it.
            if hedged && !cut {
                let (kind, carry) = (PendingKind::Held(number), after.to_string());
                let snippet = snippet.clone();
                let lead = self.lead_of(text, &tokens, call);
                self.pending = Some(PendingHymn { kind, armed_at: now, snippet, carry, lead });
            }
            if hedged || cut || refused || counts {
                return vec![SongQuery::HymnCard { number, snippet }];
            }
            return vec![SongQuery::HymnNumber { number, snippet }];
        }
        // Each of several numbers is read for its own call: "not hymn 72. Let us sing hymn 73".
        let tokens = tokenize(text);
        numbers
            .into_iter()
            .map(|number| {
                let call = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let snippet = snippet.clone();
                if self.refused(text, &tokens, call) {
                    SongQuery::HymnCard { number, snippet }
                } else {
                    SongQuery::HymnNumber { number, snippet }
                }
            })
            .collect()
    }

    /// The sentence before the number at `call`, with the open sentence of the fragments
    /// before this one in front of it.
    fn lead_of(&self, text: &str, tokens: &[Token<'_>], call: Option<usize>) -> String {
        let lead = &text[..call.map_or(0, |at| tokens[at].start)];
        with_carry(lead, self.carry.before()).into_owned()
    }

    /// Whether the call round the number at `call` is no call to sing it: [`refuses`].
    fn refused(&self, text: &str, tokens: &[Token<'_>], call: Option<usize>) -> bool {
        let after = call.map_or("", |at| &text[tokens[at].end..]);
        refuses(&self.lead_of(text, tokens, call), after)
    }

    /// The fragment after an open number: "hundred and six" grows it, and
    /// anything else lets it go as it was, then is read on its own.
    fn grow_number(
        &mut self,
        (number, armed_at): (i32, Instant),
        words: &str,
        snippet: String,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        // "Hymn number" then "2" then "1 2": 212 a digit at a time, so the 2
        // was only its first digit.
        if let Some(found) = digits_go_on(number, text, &snippet) {
            return found;
        }
        let spoken = tokenize(text);
        // "Hymn 300" then "and" then "twenty": the "and" only joins, so the hold goes on.
        let bare_and = text.trim().trim_end_matches([',', '.']).eq_ignore_ascii_case("and");
        if number % 100 == 0 && bare_and {
            // It is now open on "and", like "three hundred and", with the same limit.
            let snippet = format!("{} and", snippet.trim_end());
            let carry = words.to_string();
            let kind = PendingKind::Open(number);
            let lead = String::new();
            self.pending = Some(PendingHymn { armed_at, snippet, kind, carry, lead });
            return Vec::new();
        }
        let joined = format!("{} {text}", words.trim_start_matches('#'));
        let joined_tokens = tokenize(&joined);
        if let Some((grown, end)) = hymn_number_at(&joined_tokens, &joined).filter(|&(grown, end)| {
            !words.is_empty() && grown != number && !counted(&joined_tokens, end)
        }) {
            // "four hundred and" then "six": the grown number can still grow.
            if let Some(words) = open_number(grown, text).filter(|words| !words.is_empty()) {
                self.pending = Some(PendingHymn {
                    kind: PendingKind::Open(grown),
                    armed_at: now,
                    snippet,
                    carry: words,
                    lead: String::new(),
                });
                return Vec::new();
            }
            let after = &joined[joined_tokens[end - 1].end..];
            let said = SongQuery::HymnNumber { number: grown, snippet };
            return vec![if points_back("", after, false) { into_card(said) } else { said }];
        }
        // "Hymn 300" then "and 20" is 320 as "and twenty" is, so digits and words agree.
        if let Some((tens, and, after)) = tens_after(number, text) {
            let said = SongQuery::HymnNumber { number: number + tens, snippet };
            return vec![if and && !refuses("", after) { said } else { into_card(said) }];
        }
        // "Hymn 30" then "4": the ones come after the tens.
        if number % 10 == 0 && number % 100 != 10 {
            if let Some(ones) = read_pending_number(&tokenize(text), text) {
                if (1..=9).contains(&ones) {
                    return vec![SongQuery::HymnNumber { number: number + ones, snippet }];
                }
            }
        }
        // "four hundred and" then "please stand": the number was never finished, so nothing
        // shows for it, as when its rest doesn't come in time.
        let unfinished = ends_on(&snippet, "and");
        let found = self.with_number(number, snippet, text, now);
        // "hymn 4" then "56" may be 456 cut in two, so the 4 is only a card. So is a number
        // the next fragment refuses or puts in the past: "Hymn 300" / "we won't sing it". A
        // fragment with a number of its own speaks of that one: "last week we sang hymn 301".
        let other = tokenize(text).windows(2).any(|pair| {
            let named = pair[0].is_any(&["hymn", "number", "song"]) && pair[1].is_number();
            named && pair[1].kind != Kind::Number(number)
        });
        let split = opens_with_bare_number(&spoken) && !opens_with_reference(text)
            || !other && points_back("", text, false);
        let card = |query: SongQuery| match query {
            SongQuery::HymnNumber { number: said, .. } if split && said == number => {
                into_card(query)
            }
            other => other,
        };
        let open = |query: &SongQuery| unfinished && matches!(query,
            SongQuery::HymnNumber { number: said, .. } | SongQuery::HymnCard { number: said, .. }
                if *said == number);
        found.into_iter().filter(|query| !open(query)).map(card).collect()
    }

    /// The fragment after a number that ended on a correction word: a number
    /// that stands alone takes its place, anything else lets it go as it was.
    fn after_correction(
        &mut self,
        number: i32,
        (snippet, carry): (String, String),
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        match number_after_fix(&tokenize(text), text) {
            Some(fixed) => {
                let snippet = snippet_window(&format!("{snippet} {}", text.trim()));
                vec![fixed_query(fixed, Some(number), text, snippet)]
            }
            // "Hymn 72, we no" then "go sing am" says no to it.
            None if negates_after(&format!("{carry} {text}")) => {
                self.with_number(number, snippet, text, now).into_iter().map(into_card).collect()
            }
            None => self.with_number(number, snippet, text, now),
        }
    }

    /// The number held open, then whatever `text` says on its own.
    fn with_number(
        &mut self,
        number: i32,
        snippet: String,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        // "hymn 2" then "Corinthians 5 17": the 2 was a book's number. A reference
        // that stands on its own ("hymn 5" then "John 3 16 says") leaves the hymn alone.
        let joined = format!("{number} {}", text.trim_start());
        if opens_with_reference(&joined) {
            return self.spot_again(text, now);
        }
        // "hymn 2" then "minutes long" counted something, so it was no hymn.
        // As in one fragment, a call word before the hymn word ("let's sing hymn 2",
        // "brothers and sisters") makes the number a call, so plurals don't count it.
        let called = snippet
            .split(|ch: char| !word_char(ch))
            .any(|word| is_any(word, CALL_WORDS));
        let count = counts_something(&tokenize(&joined), &joined, called);
        let again = |query: &SongQuery| {
            matches!(query, SongQuery::HymnNumber { number: said, .. } if *said == number)
        };
        let rest = self.spot_again(text, now).into_iter().filter(|query| !again(query));
        let rest: Vec<SongQuery> = rest.collect();
        // The newest sure call wins: a held number is dropped when this fragment names another,
        // unless an "and" joins them.
        let newer = rest.iter().any(|query| {
            let title = matches!(query, SongQuery::Title(title) if title.cued);
            title || matches!(query, SongQuery::HymnNumber { .. })
        }) && !opens_with_connector(&tokenize(text));
        let mut found = Vec::new();
        if !count && !opens_with_take_back(text) && !newer {
            found.push(SongQuery::HymnNumber { number, snippet });
        }
        found.extend(rest);
        found
    }

    /// "MHB" then "145, let's sing.": the new cue arms a hold, but the number
    /// the last cue was waiting for has arrived.
    fn finish_under_new_cue(&mut self, state: PendingHymn, text: &str) -> Vec<SongQuery> {
        let PendingKind::Number { .. } = state.kind else {
            return Vec::new();
        };
        let Some(number) = read_pending_number(&tokenize(text), text) else {
            return Vec::new();
        };
        self.pending = None;
        vec![SongQuery::HymnNumber {
            number,
            snippet: state.snippet,
        }]
    }

    /// The fragment after a title and an aside. Another title is its own item,
    /// and a card if a hedge came first. With none, the held title was whole.
    fn after_aside(
        &mut self,
        state: PendingHymn,
        (capital, cued, hedged): (bool, bool, bool),
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        let (rest, more, _) = skip_asides(text);
        let hedged = hedged || more;
        if rest.trim().is_empty() {
            let kind = PendingKind::Aside { capital, cued, hedged };
            self.pending = Some(PendingHymn { kind, ..state });
            return Vec::new();
        }
        let (carry, snippet) = (state.carry.clone(), state.snippet.clone());
        // A capitalised title is not followed by a second one in lowercase.
        let named = carry.starts_with(char::is_uppercase);
        if named && !hedged && rest.trim_start().starts_with(char::is_lowercase) {
            let cued = cued && !title_refused(text);
            self.pending = None;
            return vec![title_query(carry, cued, snippet)];
        }
        let kind = PendingKind::Title { capital, cued: cued && !hedged };
        let held = PendingHymn { kind, carry: String::new(), snippet: snippet.clone(), ..state };
        let found = self.finish(held, rest, now);
        // Without another title the held one was whole.
        if found.is_empty() && self.pending.is_none() {
            let cued = cued && !hedged && !title_refused(text);
            return vec![title_query(carry, cued, snippet)];
        }
        found
    }

    /// A held title and a correction said over it: "no, sorry, Blessed Assurance".
    /// The new title is a card, and words after a take-back name none.
    fn title_corrected(
        &mut self,
        state: PendingHymn,
        (rest, back): (&str, bool),
        capital: bool,
        now: Instant,
    ) -> Vec<SongQuery> {
        let word = rest.split_whitespace().next().unwrap_or("");
        let instead = word.eq_ignore_ascii_case("instead");
        let rest = if instead { rest[word.len()..].trim_start() } else { rest };
        // A refusal clause ("no, we are not singing that hymn today") names no song, and
        // "not this song, sorry" points at the held one.
        // "It Is Well" is a title, where a lowercase "it" points at the held one.
        let titled = word.starts_with(char::is_uppercase)
            && rest.split_whitespace().nth(1).is_some_and(|next| next.starts_with(char::is_uppercase));
        if back && !instead || negated(rest) || is_any(word, &["this", "that", "it"]) && !titled {
            return Vec::new();
        }
        let kind = PendingKind::Title { capital, cued: false };
        let state = PendingHymn { kind, carry: String::new(), ..state };
        if rest.trim().is_empty() {
            // "my bad" then the title: wait for it, as a card.
            self.pending = Some(PendingHymn { armed_at: now, ..state });
            return Vec::new();
        }
        self.finish(state, rest, now)
    }

    /// Reads the number or title a cue in an earlier fragment was waiting for.
    #[allow(clippy::too_many_lines)]
    fn finish(&mut self, state: PendingHymn, text: &str, now: Instant) -> Vec<SongQuery> {
        if let PendingKind::Aside { capital, cued, hedged } = state.kind {
            return self.after_aside(state, (capital, cued, hedged), text, now);
        }
        if let PendingKind::Number { .. } = state.kind {
            let joined;
            let text = if state.carry.is_empty() {
                text
            } else {
                joined = format!("{} {text}", state.carry);
                &joined
            };
            let tokens = tokenize(text);
            // "hymn" then "number" then "forty five".
            if tokens
                .iter()
                .all(|token| token.is_any(&["number", "no"]) || token.kind == Kind::Stop)
            {
                self.pending = Some(PendingHymn { carry: String::new(), armed_at: now, ..state });
                return Vec::new();
            }
            if let Some(number) = read_pending_number(&tokens, text) {
                if let Some(words) = open_number(number, text) {
                    let early = words.starts_with('#').then(|| held_card(number, &state.snippet));
                    let kind = PendingKind::Open(number);
                    self.pending = Some(PendingHymn { kind, armed_at: now, carry: words, ..state });
                    return early.into_iter().collect();
                }
                // "72 won't be sung today" takes it back.
                let snippet = state.snippet;
                let grows = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let (number, counts) =
                    grows.map_or((number, false), |at| with_and_tens(&tokens, at, number));
                // "Hymn" / "72," waits for what the speaker says next, as "Hymn 72," does.
                let fixing = ends_on_correction(text);
                let hedged = fixing || trails_off(&tokens);
                if hedged {
                    let at = tokens.iter().rposition(Token::is_number);
                    let carry = at.map_or("", |at| &text[tokens[at].end..]).to_string();
                    let held = if fixing { PendingKind::Fixing } else { PendingKind::Held };
                    let (kind, snippet) = (held(number), snippet.clone());
                    let lead = String::new();
                    self.pending = Some(PendingHymn { kind, armed_at: now, snippet, carry, lead });
                }
                if hedged || negates_after(text) || counts {
                    return vec![SongQuery::HymnCard { number, snippet }];
                }
                return vec![SongQuery::HymnNumber { number, snippet }];
            }
            // "Take your hymn books." then "We are singing 357." calls the number in a sentence.
            if let Some(number) = number_after_call(&tokens, text) {
                return vec![SongQuery::HymnNumber { number, snippet: state.snippet }];
            }
        }
        let title = match state.kind {
            PendingKind::Title { capital, cued } | PendingKind::Comma { capital, cued } => {
                Some((capital, cued))
            }
            PendingKind::Number { allow_title: true } => Some((false, true)),
            _ => None,
        };
        let Some((capital, cued)) = title else {
            return Vec::new();
        };
        let comma = matches!(state.kind, PendingKind::Comma { .. });
        let going_on = (comma || matches!(state.kind, PendingKind::Title { .. }))
            && !state.carry.is_empty();
        if going_on {
            // "no, sorry, Blessed Assurance" takes the held title back.
            if let Some((rest, back)) = strip_correction(text) {
                return self.title_corrected(state, (rest, back), capital, now);
            }
            // A title that ended on a comma is whole: the words after it are not part of it.
            match if comma { Some(false) } else { continues_title(&state.carry, text) } {
                Some(true) => {}
                // "let us sing Amazing Grace" then "together." or "let us
                // stand.": the title was whole, so now it can queue.
                Some(false) if !ends_on_joining_word(&state.carry) => {
                    // "Hosanna" then "Loud Hosanna the little children sang" ends a one-word
                    // title on a capital, which may be a lyric: it is not cued.
                    let lyric = !state.carry.contains(' ') && text.starts_with(char::is_uppercase);
                    // The title ended on a pause, so the refusal reads as one after a comma.
                    let held = state.snippet.split_once(state.carry.as_str()).map_or(",", |s| s.1);
                    let said = format!("{held} {text}");
                    // "Amazing Grace," / "not" / "today": the refusal is still being said.
                    if unfinished(&tokenize(&said)) {
                        let snippet = format!("{} {text}", state.snippet);
                        self.pending = Some(PendingHymn { snippet, ..state });
                        return Vec::new();
                    }
                    let refused = title_refused(&said);
                    let cued = cued && !hedges_title(text) && !lyric && !refused;
                    return vec![title_query(state.carry, cued, state.snippet)];
                }
                // Not sure, so the card stays a card.
                _ => return Vec::new(),
            }
        }
        let joined;
        let text = if state.carry.is_empty() {
            text
        } else {
            joined = format!("{} {text}", state.carry);
            &joined
        };
        let Some(title) = read_title(text, true, capital) else {
            return Vec::new();
        };
        // "let us sing" then "Amen." or "let us all stand": the call is over.
        // Praise words can still name a song, so they stay a card.
        let first = text.split(|ch: char| !word_char(ch)).find(|word| !word.is_empty());
        let first = first.filter(|_| state.carry.is_empty());
        // "we will sing it" or "oh yes" is talk. "We Are Marching" has a capital on each word,
        // and a short "we will" after "on second thought" may open a title.
        let split = text.split(|ch: char| !word_char(ch));
        let words: Vec<_> = split.filter(|word| !word.is_empty()).collect();
        // "It" points back at the song, so "We Shall Overcome" and "I need thee" stay titles.
        let lower = words.get(1).is_some_and(|word| word.starts_with(char::is_lowercase));
        let talk = lower && (words[1..].iter().any(|word| is_any(word, &["it"]))
            || first == Some("oh") && words.len() == 2);
        let (call_over, cued) = match first {
            Some(word) if is_any(word, SENTENCE_STARTS) => (true, cued),
            Some(word) if talk && is_any(word, &["we", "we'll", "we’ll", "i", "you", "oh"]) => {
                (true, cued)
            }
            Some(word) if is_any(word, NOT_GOING_ON) => (false, false),
            _ => (false, cued),
        };
        let cued = cued && !names_no_song(&state.snippet, &title);
        if call_over || is_any(&title, EXCLAMATIONS) {
            return Vec::new();
        }
        let cut = cut_short(text, &title);
        let whole = cut || (!going_on && runs_to_end(text, &title));
        // "Let's sing" then "Amazing Grace, not today": the carried title is read like a whole one.
        let after = text.find(title.as_str()).map_or("", |at| &text[at + title.len()..]);
        let ends = after.trim_end().ends_with(',') || unfinished(&tokenize(after));
        let comma = !whole && ends;
        if whole || comma {
            // After a comma the words that follow stay, so the next fragment reads them too.
            let snippet = if comma { format!("{title}{after}") } else { state.snippet.clone() };
            let kind = if comma {
                PendingKind::Comma { capital, cued }
            } else {
                PendingKind::Title { capital, cued }
            };
            let (carry, lead) = (title.clone(), String::new());
            self.pending = Some(PendingHymn { kind, carry, armed_at: now, snippet, lead });
            if cut {
                return Vec::new();
            }
            return vec![title_query(title, false, state.snippet)];
        }
        let cued = cued && !title_refused(after);
        vec![title_query(title, cued, state.snippet)]
    }
}

impl Default for SongSpotter {
    fn default() -> Self {
        Self::new()
    }
}

fn cue_matcher() -> &'static AhoCorasick {
    static MATCHER: OnceLock<AhoCorasick> = OnceLock::new();
    MATCHER.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(CUES.iter().map(|&(phrase, _)| phrase))
            .expect("fixed song cues fit the matcher")
    })
}

/// "Our last song is done, let us pray" names no song: after these two weak cues a title that
/// starts in lowercase is not cued. It is still looked up, uncued, since a transcript may write
/// "amazing grace" in lowercase, and talk like "done" rarely matches a song. `before` ends on
/// the cue.
fn names_no_song(before: &str, title: &str) -> bool {
    let before = before.trim_end().as_bytes();
    let ends_on_cue = |cue: &str| {
        let from = before.len().checked_sub(cue.len());
        from.is_some_and(|from| before[from..].eq_ignore_ascii_case(cue.as_bytes()))
    };
    let weak = ends_on_cue("next song is") || ends_on_cue("last song is");
    weak && title.starts_with(char::is_lowercase)
}

fn word_char(ch: char) -> bool {
    ch.is_alphanumeric() || matches!(ch, '\'' | '’')
}

/// A word said to the room. "O" is left out, since it opens a line of lyrics.
fn addresses(word: &str) -> bool {
    !word.eq_ignore_ascii_case("o") && is_any(word, ADDRESS_WORDS)
}

/// Whether the words round a hymn number are no call to sing it: a negation that governs it,
/// or talk about another service. A plain call is still one after past talk. Every hold reads
/// its release through this, with the number's lead and what followed it joined as one
/// sentence, so a split call is read as the whole one is.
fn refuses(before: &str, after: &str) -> bool {
    let (called, negated) = call_to_sing(before, after);
    negated || !called && points_back(before, after, called)
}

/// "Hymn 300" then "and 20": the tens a round hundred takes from the next fragment, whether
/// "and" joined them, and the words after them. A bare "20" may count something, so it is no
/// plain call.
fn tens_after(number: i32, text: &str) -> Option<(i32, bool, &str)> {
    if number % 100 != 0 || number < 100 {
        return None;
    }
    let rest = text.trim_start();
    let and = rest.get(..4).is_some_and(|head| head.eq_ignore_ascii_case("and "));
    let rest = if and { &rest[4..] } else { rest };
    let tokens = tokenize(rest);
    let (tens, end) = if and {
        hymn_number_at(&tokens, rest).filter(|&(_, end)| !counts_after_fix(&tokens, end))?
    } else {
        let tens = read_pending_number(&tokens, rest)?;
        (tens, hymn_number_at(&tokens, rest)?.1)
    };
    let after = &rest[tokens[end.checked_sub(1)?].end..];
    (1..100).contains(&tens).then_some((tens, and, after))
}

/// Whether the clause before a hymn number is a plain call to sing, and whether a negation
/// cancels it. `before` has the open sentence of the fragments before it in front, so a call
/// split at a pause reads as it would whole. Any negation in the clause cancels, since a
/// window of words let "I don't think the choir will sing hymn 72" through. Only "let's" or
/// "let us" right before the number wins over one ("Don't be shy let's sing hymn 72"). "I
/// can't wait to sing hymn 72" is a card too: a card is a one-press miss, a wrong queue is
/// not. `after` is the words after the number: "Hymn 72 won't be sung" is no call.
fn call_to_sing(before: &str, after: &str) -> (bool, bool) {
    const CALLS: [&[&str]; 5] =
        [&["let's"], &["let", "us"], &["we", "will"], &["we'll"], &["we", "shall"]];
    let lowered = lowered(before);
    // A comma after an earlier number ends its clause: "not hymn ten, it's hymn eleven".
    let done = lowered.rmatch_indices(',').find(|&(at, _)| {
        let word = lowered[..at].rsplit(' ').next().unwrap_or_default();
        lowered[..at].contains("hymn") && parse_spoken_number(word).is_some()
            || word.ends_with(|ch: char| ch.is_ascii_digit())
    });
    let clause = clause(&lowered[done.map_or(0, |(at, _)| at + 1)..]);
    let words = clause_words(clause);
    // The last whole word: "closing" and "singers" are no part of a call to sing, and
    // only "hymn" or "number" may sit between it and the number.
    let sing = words.iter().rposition(|&word| word == "sing" || word == "singing");
    let sing = sing.filter(|&at| words[at] == "sing");
    let sing = sing.filter(|&at| words[at + 1..].iter().all(|w| matches!(*w, "hymn" | "number")));
    let mut lead = sing.map_or(&words[..0], |at| &words[..at]);
    // "let's all sing" and "let us all stand and sing" are calls too.
    for skipped in [&["stand", "and"][..], &["all"]] {
        lead = lead.strip_suffix(skipped).unwrap_or(lead);
    }
    let call = CALLS.iter().find(|call| lead.ends_with(call));
    let negated = opens_deferred(&lowered)
        || opens_after_event(&lowered)
        || negated_clause(clause, false)
        || announces_later(&lowered);
    // "we will learn hymn 210" is practice, no call to sing it in this service.
    let rehearsal = words.iter().rposition(|word| {
        matches!(*word, "learn" | "practise" | "practice" | "rehearse")
    });
    // A hymn is learned in the service, so "learn" needs a practice or a time around it.
    let ahead = format!("{} {}", last_sentence(&lowered), first_sentence(&after.to_lowercase()));
    let sentence = clause_words(&ahead);
    let practice = sentence.iter().any(|word| {
        matches!(*word, "practice" | "practise" | "rehearsal" | "rehearsals" | "rehearse")
    });
    let rehearsing = rehearsal.is_some_and(|at| {
        (practice || timed(&sentence))
            && CALLS.iter().any(|call| words[..at].ends_with(call))
            && words[at + 1..].iter().all(|word| matches!(*word, "hymn" | "number"))
    });
    (call.is_some() && !negated, negated || rehearsing || negates_after(after))
}

fn last_words(before: &str, count: usize) -> impl Iterator<Item = &str> {
    before
        .split_whitespace()
        .rev()
        .take(count)
        .map(|word| word.trim_matches(|ch: char| !ch.is_ascii_alphanumeric()))
}

/// "twenty of us" or "twenty people" counts heads, so it's no part of a hymn
/// number said before it.
fn counted(tokens: &[Token<'_>], end: usize) -> bool {
    tokens.get(end).is_some_and(|token| token.is_any(&["of", "us", "them", "you"]))
        || counted_noun(tokens, end)
}

/// Whether "o'clock", "a.m." or "p.m." follows the number ending at `end`: a time, no hymn.
fn tells_time(tokens: &[Token<'_>], end: usize) -> bool {
    tokens.get(end).is_some_and(|token| token.is_any(&["o'clock", "o’clock", "oclock"]))
        || tokens.get(end).is_some_and(|token| token.is_any(&["a", "p"]))
            && tokens.get(end + 1).is_some_and(|token| token.kind == Kind::Stop)
            && tokens.get(end + 2).is_some_and(|token| token.is_any(&["m"]))
}

/// A noun after a number that makes it a count, with no "of" or "us" to read
/// as a hymn book or a congregation.
fn counted_noun(tokens: &[Token<'_>], end: usize) -> bool {
    tokens.get(end).is_some_and(|token| {
        token.is_any(&[
            "people", "persons", "men", "women", "children", "kids", "members", "souls", "years",
            "times", "others", "seconds", "minutes", "hours", "days", "weeks", "months",
        ])
    })
}

/// "people of God" and "men and women" after a number call the room to stand,
/// where "3 people" counts them.
fn calls_the_room(tokens: &[Token<'_>], at: usize) -> bool {
    let word = |offset: usize, options: &[&str]| {
        tokens.get(at + offset).is_some_and(|token| token.is_any(options))
    };
    word(0, &["people"]) && word(1, &["of"]) && word(2, &["god"])
        || word(0, &["men", "women", "boys", "girls"])
            && word(1, &["and"])
            && word(2, &["men", "women", "boys", "girls"])
}

/// A hymn number said last in a fragment with no full stop, that the next
/// fragment could make bigger: "hymn four" then "hundred and six", "two
/// hundred and" then "six", or "thirty" then "four". Gives it back in words
/// so the two can be joined. A stop ("Hymn 4."), anything after it, or saying
/// it twice ("hymn nine, hymn nine") says the number was whole.
fn open_number(number: i32, text: &str) -> Option<String> {
    const ONES: [&str; 9] =
        ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
    let mut words = text.split_whitespace().rev();
    let mut last = words.next()?;
    // "Hymn four hundred and." is no 400: the stop is the pause before the rest.
    if last.trim_end_matches(['.', ',']).eq_ignore_ascii_case("and") && number % 100 == 0 {
        last = words.next()?;
    }
    let said_twice = text
        .split(|ch: char| !ch.is_alphanumeric())
        .filter(|word| word.eq_ignore_ascii_case(last))
        .nth(1)
        .is_some();
    // "Hymn 5 stanza 2" ends on a digit that isn't the hymn number.
    let digits = last.chars().all(|ch| ch.is_ascii_digit()) && last.parse() == Ok(number);
    let said_last = digits
        || last.eq_ignore_ascii_case("hundred")
        || parse_spoken_number(last).is_some_and(|value| value == number || value == number % 100);
    if said_twice || !said_last {
        return None;
    }
    let index = |value: i32| usize::try_from(value - 1).ok().and_then(|at| ONES.get(at));
    match number {
        1..=9 => index(number).map(|word| (*word).to_owned()),
        // A "#" says the digits were written: "hymn 300" and "and twenty" is a card.
        100..=900 if number % 100 == 0 => index(number / 100)
            .map(|word| format!("{}{word} hundred", if digits { "#" } else { "" })),
        // "two fifty" with no stop was cut mid-speech, and "five" may follow.
        // Digits are whole: the transcriber already heard the number out.
        20..=990 if number % 10 == 0 && number % 100 != 10 && !digits => Some(String::new()),
        _ => None,
    }
}

/// A number in the fragment after a hymn cue. Unlike one in the same
/// sentence, it has to stand alone: "2 Corinthians" after "turn to the
/// hymnal" is a book.
fn read_pending_number(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let (number, end) = hymn_number_at(tokens, text)?;
    let alone = match tokens.get(end) {
        None => true,
        Some(token) => match token.kind {
            Kind::Stop => true,
            // "20, 30 years" and "5, maybe 6" are counts, not a hymn.
            Kind::Comma => !number_follows(&tokens[end + 1..]),
            // "72 Great is thy faithfulness" names the hymn it numbers. A few words with no
            // number or book in them are a title, where "72 people" or "2 things" count. The
            // number has to open the fragment: "then 2 ushers will collect" is not a hymn.
            Kind::Word(_) => {
                token.is_any(AFTER_NUMBER) && !text[token.start..].starts_with(char::is_uppercase)
                    || tokens.len() >= end + 3
                        && text.trim_start().starts_with(|ch: char| ch.is_ascii_digit())
                        && tokens[end..]
                            .iter()
                            .all(|t| matches!(t.kind, Kind::Word(_) | Kind::Stop))
                        && !counted(tokens, end)
                        && !token.is_any(QUANTITY_WORDS)
                        && !token.is_any(&["last", "o'clock", "oclock"])
                        && !names_a_book(text)
            }
            _ => false,
        },
    };
    alone.then_some(number)
}

/// The one number in `tokens` when it is called in a sentence of its own, as in "we are
/// singing 357", "let's go to 100" or "our first song is 300". Only a hymn word in the fragment
/// before makes this a hymn, and the number has to end its clause, so "we are singing in 5
/// minutes" and "share 2 things" stay talk.
fn number_after_call(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let at = tokens.iter().position(Token::is_number)?;
    let (number, end) = hymn_value(tokens, at)?;
    if tokens[end..].iter().any(Token::is_number) || !(1..=1500).contains(&number) {
        return None;
    }
    let before = &text[..tokens[at].start];
    let said = sentence_tail(before);
    if negated(said) || announces_later(text) {
        return None;
    }
    let mut words = last_words(said, 6);
    let last = words.next()?;
    // "Point number 1" and "Sabbath school lesson number 4" number something else.
    let labelled = last_words(last_sentence(before), 2).nth(1).is_some_and(|word| !is_any(word, NUMBER_LEADS));
    let called = is_any(last, &["sing", "singing"])
        || is_any(last, &["number", "no"]) && !labelled
        || turns_to(said)
        || is_any(last, &["is", "be"])
            && words.any(|word| is_any(word, &["song", "hymn", "one", "selection"]));
    if !called {
        return None;
    }
    // Ends its clause, or only says when or who: "357, please" or "108 this morning".
    let rest = &tokens[end..];
    let ends = match rest.first().map(|token| token.kind) {
        None | Some(Kind::Stop | Kind::Comma) => true,
        _ => {
            let words: Vec<_> = rest
                .iter()
                .take_while(|token| token.kind != Kind::Stop && token.kind != Kind::Comma)
                .collect();
            words.len() <= 3
                && words.iter().all(|token| {
                    token.is_any(&[
                        "this", "morning", "evening", "afternoon", "today", "tonight", "now",
                        "please", "together", "everyone", "everybody", "church", "brethren",
                    ])
                })
        }
    };
    ends.then_some(number)
}

/// Words that can come straight before "number" when it calls a hymn: "we are singing number
/// 45", "okay, number 45". Any other word says what is numbered: "point number 1".
const NUMBER_LEADS: &[&str] = &[
    "to", "at", "sing", "singing", "is", "be", "hymn", "song", "please", "now", "so", "okay",
    "ok", "and", "then", "with", "go", "turn",
];

/// "hymn 300 and twenty" is 320 said in two steps, so 300 alone is no hymn. `number` is the
/// round hundred at `at`. Gives the sum when "and" and a number under a hundred follow it, or
/// the hundred and true when they count something: "hymn 100 and 1 people came" is a card.
fn with_and_tens(tokens: &[Token<'_>], at: usize, number: i32) -> (i32, bool) {
    // "Hymn 300, and 20" says it with a comma, as Whisper does.
    let comma = tokens.get(at + 1).is_some_and(|t| t.kind == Kind::Comma)
        && tokens.get(at + 2).is_some_and(|t| t.is_any(&["and"]));
    let at = at + usize::from(comma);
    let tens = match (number % 100 == 0, tokens.get(at + 1), tokens.get(at + 2)) {
        (true, Some(and), Some(next)) if and.is_any(&["and"]) => match next.kind {
            Kind::Number(tens) => Some(tens),
            Kind::Word(word) => parse_spoken_number(word),
            _ => None,
        },
        _ => None,
    };
    match tens.filter(|tens| (1..100).contains(tens)) {
        Some(_) if counted_noun(tokens, at + 3) => (number, true),
        Some(tens) => (number + tens, false),
        None => (number, tokens.get(at + 2).is_some_and(Token::is_number) && number % 100 == 0),
    }
}

/// Whether a number comes next, or after a hedge like "maybe" or "or".
fn number_follows(tokens: &[Token<'_>]) -> bool {
    let skip = usize::from(tokens.first().is_some_and(|token| token.is_any(HEDGES)));
    consume_number_at(tokens, skip).is_some()
}

fn homophone_is_licensed(before: &str, after: &str, is_pm: bool) -> bool {
    let mut previous = last_words(before, 3);
    if !is_pm {
        // "Open your hymn books to him 54": the books say which "him" it is.
        let books = |word: &str| is_any(word, &["hymnal", "hymnals", "hymnbook", "hymnbooks"]);
        let mut near = last_words(sentence_tail(before), 5).peekable();
        while let Some(word) = near.next() {
            let hymn_book = is_any(word, &["book", "books"])
                && near.peek().is_some_and(|hymn| hymn.eq_ignore_ascii_case("hymn"));
            if books(word) || hymn_book {
                return true;
            }
        }
        // "Him number 72" opens its sentence, where "give him number 5" or "belongs to him
        // number one" goes to a person.
        let numbered = after.split_whitespace().next().is_some_and(|word| word.eq_ignore_ascii_case("number"));
        let opens = last_words(sentence_tail(before), 1)
            .next()
            .is_none_or(|word| is_any(word, &["open", "sing", "singing"]));
        if numbered && opens {
            return true;
        }
    }
    // "sing to him" is worship, not a hymn number.
    if !is_pm {
        let mut words = last_words(before, 2);
        if words.next().is_some_and(|word| is_any(word, &["to", "unto"]))
            && words.next().is_some_and(|word| is_any(word, &["sing", "singing"]))
        {
            return false;
        }
    }
    if is_pm
        && !previous
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("to"))
    {
        return false;
    }
    // "Turn with me to him 459": a few small words can stand between the turn and the "to".
    if !is_pm && turns_to(sentence_tail(before)) {
        return true;
    }
    // "Let us stand for him 225.": standing is a call too, but only with the number said
    // straight after and ending the sentence, as "stand for him one more time" and "rise
    // for him 1, 2, 3, rise!" are worship.
    let number_ends = || {
        let tokens = tokenize(after);
        hymn_value(&tokens, 0)
            .is_some_and(|(_, end)| tokens.get(end).is_none_or(|token| token.kind == Kind::Stop))
    };
    previous.any(|word| {
        is_any(word, &["open", "turn", "sing", "singing"])
            || is_any(word, &["stand", "rise"]) && !is_pm && number_ends()
    })
}

/// Hymnals named by their letters, which also name a church or a class.
const SHORT_NAMES: &[&str] = &["mhb", "sda", "pcg", "nch"];

/// A hymnal's letters as a clause of their own: "MHB 432.", "MHB 527, let's stand.", "So, SDA
/// number 28." or "MHB." then the number. The letters open their clause and the number ends it.
fn said_alone(before: &str, tail: &[Token]) -> bool {
    let lead = before.trim_end();
    let opens = lead.is_empty() || lead.ends_with(['.', '!', '?', ',', ':']);
    let ends = |end: usize| tail.get(end).is_none_or(|token| matches!(token.kind, Kind::Stop | Kind::Comma));
    let at = usize::from(tail.first().is_some_and(|token| token.is_any(&["number", "no"])));
    opens && (ends(0) || hymn_value(tail, at).is_some_and(|(_, end)| ends(end)))
}

/// Whether `before` ends on the hymn it is about to name: "Our opening hymn is" or "the closing
/// song". "The hymn writer was" goes on about something else.
fn names_a_hymn(before: &str) -> bool {
    let mut words = last_words(last_sentence(before), 5);
    let hymn = |word: &str| is_any(word, &["hymn", "song", "selection"]);
    words.next().is_some_and(|last| hymn(last) || is_any(last, &["is", "be"]) && words.any(hymn))
}

/// Whether `before` ends in a turn or open to, as in "turn with me to" or "let us all turn to".
fn turns_to(before: &str) -> bool {
    const BETWEEN: &[&str] =
        &["with", "me", "us", "all", "please", "kindly", "now", "again", "together", "quickly"];
    let mut words = last_words(before, 6);
    if !words.next().is_some_and(|word| word.eq_ignore_ascii_case("to")) {
        return false;
    }
    words
        .find(|word| !is_any(word, BETWEEN))
        .is_some_and(|word| is_any(word, &["turn", "open", "go", "flip"]))
}

/// The words of `before` after its last full stop or question mark.
fn sentence_tail_keep_comma(before: &str) -> &str {
    before.rfind(['.', '?', '!']).map_or(before, |at| &before[at + 1..])
}

/// The words of `before` after its last full stop, question mark or comma.
fn sentence_tail(before: &str) -> &str {
    before.rfind(['.', '?', '!', ',']).map_or(before, |at| &before[at + 1..])
}

/// What follows the Bible book `text` starts with, as in "2 Corinthians".
fn after_opening_book(text: &str) -> Option<&str> {
    // The longest name, "Acts of the Apostles", fits well inside this.
    let mut end = text.len().min(40);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let found = BookMatcher::shared().find_books(&text[..end]).into_iter().next()?;
    (found.start == 0).then(|| &text[found.end.min(end)..])
}

/// Whether `text` starts with a Bible book, as in "2 Corinthians".
fn names_a_book(text: &str) -> bool {
    after_opening_book(text).is_some()
}

/// Whether `text` sends people to a Bible book, as in "Turn to Isaiah" or "we're in
/// Proverbs". "Dare to Be a Daniel" names a book with no such word before it.
fn points_to_a_book(text: &str) -> bool {
    BookMatcher::shared().find_books(text).into_iter().any(|found| {
        let before = text[..found.start].split_whitespace().next_back().unwrap_or("");
        is_any(before, &["to", "in", "into", "from", "open", "turn"])
    })
}

/// Whether `text` opens with a Bible reference, as in "John 3 16". A book
/// name with no chapter after it ("Mark my words") is not one.
fn opens_with_reference(text: &str) -> bool {
    let after = after_opening_book(text.trim_start());
    after.and_then(|after| after.split_whitespace().next()).is_some_and(|word| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    })
}

/// The hymn number at the start of `tokens` and the index after it.
fn hymn_number_at(tokens: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    let (number, end) = hymn_number_from(tokens, text, 0)?;
    // "hymn 100, maybe" and "hymn 2, wait, no" call it off.
    (!hedge_follows(tokens, end)).then_some((number, end))
}

/// How many corrections in a row are followed, so repeated input stays linear.
const MAX_FIXES: usize = 3;

fn hymn_number_from(tokens: &[Token<'_>], text: &str, fixes: usize) -> Option<(i32, usize)> {
    match read_hymn_number(tokens, text, fixes) {
        Reading::Number(number, end) => Some((number, end)),
        Reading::Nothing | Reading::Doubt => None,
    }
}

/// What a read of a hymn number found. A doubt is a number said, then another
/// that nothing explains, so neither can be trusted.
enum Reading {
    Nothing,
    Doubt,
    Number(i32, usize),
}

fn read_hymn_number(tokens: &[Token<'_>], text: &str, fixes: usize) -> Reading {
    let mut start = 0;
    // "hymn books at number 77", "hymnals to number 34"
    // "Methodist Hymn Book, number 78" and "Hymn #245"
    let lead_word = |token: &Token<'_>| {
        token.is_any(&["books", "book", "to", "at"])
            || matches!(token.kind, Kind::Comma | Kind::Other)
    };
    while start < 3 && tokens.get(start).is_some_and(lead_word) {
        start += 1;
    }
    start = past_fillers(tokens, start);
    let lead = start;
    while start < lead + 3
        && tokens.get(start).is_some_and(|token| {
            token.is_any(&["number", "no", "is", "will", "be"])
                // "Open your hymnals to song number 145".
                || token.is_word("song")
                    && tokens.get(start + 1).is_some_and(|next| next.is_any(&["number", "no"]))
                || start > lead && matches!(token.kind, Kind::Colon | Kind::Other)
        })
    {
        let period_after_no = tokens[start].is_word("no")
            && tokens.get(start + 1).is_some_and(|token| token.kind == Kind::Stop);
        start += 1 + usize::from(period_after_no);
    }
    let start = past_fillers(tokens, start);
    let Some((value, end)) = hymn_value(tokens, start) else {
        return Reading::Nothing;
    };
    let end = past_repeat(tokens, end, value);
    // "Hymn number 3, 4." or "2, 1, 2, 3" is read a digit at a time, but not as any hymn.
    if value < 10 && digit_at(tokens, end + number_joint(tokens, end)).is_some() {
        return Reading::Nothing;
    }
    // "hymn 45, not 45 but 46" refuses the call, so 45 stands for nothing.
    let mark = marker_run(tokens, end);
    let at = end + mark + refusal_lead(&tokens[end + mark..]);
    if let Some((_, right)) = refused_fix(&tokens[at..], text).filter(|&(said, _)| said == value) {
        return right.map_or(Reading::Nothing, |(number, last)| Reading::Number(number, at + last));
    }
    // "hymn ten, no, eleven" and "hymn 245. Sorry, 254." say the last number.
    let run = mark;
    if run > 0 {
        let mut next = end + run;
        while tokens.get(next).is_some_and(|token| {
            token.kind == Kind::Comma
                || token.is_any(&["it's", "it’s", "it", "is", "hymn", "number"])
        }) {
            next += 1;
        }
        let again = if fixes < MAX_FIXES {
            read_hymn_number(&tokens[next..], text, fixes + 1)
        } else {
            Reading::Nothing
        };
        match again {
            // "sorry, 3 of us came late" and "sorry, 2 more announcements" count
            // something, so the first number stands.
            Reading::Number(number, last) if !counts_after_fix(&tokens[next..], last) => {
                return Reading::Number(number, next + last);
            }
            // A fix that can't be trusted takes the first number's call with it.
            Reading::Doubt => return Reading::Doubt,
            // "scratch that" with no number after it cancels the call.
            Reading::Nothing if cancels(tokens, end, run) => return Reading::Nothing,
            _ => {}
        }
    } else if later_numbers(tokens, text, end, value).1 || number_goes_on(tokens, end) {
        return Reading::Doubt;
    }
    // "hymn 145 verse 3" picks a verse, where "hymn 3 verses long" counts them.
    let picks_a_verse = tokens
        .get(end)
        .is_some_and(|token| token.is_any(&["verse", "verses", "stanza", "stanzas"]))
        && hymn_value(tokens, end + 1).is_some();
    if !picks_a_verse
        && tokens.get(end).is_some_and(|token| {
            token.is_number() || token.kind == Kind::Colon || token.is_any(QUANTITY_WORDS)
        })
    {
        return Reading::Nothing;
    }
    if (1..=999).contains(&value) && !tells_time(tokens, end) {
        Reading::Number(value, end)
    } else {
        Reading::Nothing
    }
}

/// Where a hymn number said again after a comma ends, digit by digit or whole: "hymn 145, one
/// four five", "hymn 60, six zero". Any other number leaves `end` as it is.
fn past_repeat(tokens: &[Token<'_>], end: usize, value: i32) -> usize {
    if value < 10 || tokens.get(end).is_none_or(|token| token.kind != Kind::Comma) {
        return end;
    }
    if let Some((_, after)) = hymn_value(tokens, end + 1).filter(|&(again, _)| again == value) {
        return after;
    }
    let (mut said, mut last) = (0, end);
    let mut at = end + 1;
    while let Some(digit) = digit_at(tokens, at).filter(|_| said <= value) {
        said = said * 10 + digit;
        last = at + 1;
        at = last + number_joint(tokens, last);
    }
    if said == value { last } else { end }
}

/// Words that say what the number after them is, so it is no second hymn.
const NUMBER_LABELS: &[&str] =
    &["verse", "verses", "stanza", "stanzas", "page", "pages", "not", "instead", "rather"];

/// The numbers said after the hymn number that ends at `end`: the hymns a
/// connector adds ("hymn 60 and 63", "hymn 60, then we sing 63"), and whether
/// a second number came that nothing explains ("hymn 60, uh, 63"), which
/// leaves the first doubtful. Two numbers in a row, as in "3 30", are a time.
fn later_numbers(tokens: &[Token<'_>], text: &str, end: usize, value: i32) -> (Vec<i32>, bool) {
    let mut found = Vec::new();
    let (mut from, mut last) = (end, value);
    while let Some(at) = (from..tokens.len().min(from + 8))
        .find(|&at| matches!(tokens[at].kind, Kind::Number(_)))
    {
        let gap = &tokens[from..at];
        let Some((next, after)) = hymn_value(tokens, at) else {
            break;
        };
        let new = next != last
            && (1..=999).contains(&next)
            && !counts_after_fix(&tokens[at..], after - at)
            && !names_a_book(&text[tokens[at].start..]);
        let said = gap.iter().filter(|token| matches!(token.kind, Kind::Word(_))).count();
        let explained = explained_gap(past_call_words(gap), false);
        if new && said > 0 && explained && !hedge_follows(tokens, after) {
            found.push(next);
            (from, last) = (after, next);
            continue;
        }
        let plain = gap.iter().all(|token| match token.kind {
            Kind::Comma => true,
            Kind::Word(_) => !token.is_any(NUMBER_LABELS) && !names_a_book(&text[token.start..]),
            _ => false,
        });
        let doubt = found.is_empty() && new && !explained && said <= 3 && plain;
        return (found, doubt && !gap.is_empty());
    }
    (found, false)
}

/// Words that put a number in front of them to count something, even with no
/// plural noun after: "2 more", "1 quick thing".
const COUNT_MODIFIERS: &[&str] = &[
    "more", "quick", "new", "extra", "other", "brief", "short", "little", "small", "big", "last",
    "final", "additional", "special",
];
/// Plurals said to the room, which a number can precede in a call.
const ROOM_PLURALS: &[&str] = &[
    "brothers", "sisters", "friends", "saints", "brethren", "folks", "everyone", "everybody",
    "church", "ladies", "gentlemen", "guys",
];

/// Whether the number ending at `end` in `tokens` counts something, so it is
/// no hymn number: "2 more announcements", "3 new members", "1 o'clock". Read
/// the same for a first number and for the number after a correction.
fn counts_after_fix(tokens: &[Token<'_>], end: usize) -> bool {
    if counted(tokens, end) {
        return true;
    }
    let Some(token) = tokens.get(end) else {
        return false;
    };
    let Kind::Word(word) = token.kind else {
        return matches!(token.kind, Kind::Number(_) | Kind::Colon);
    };
    // "hymn 60, sorry, 63 verse 3" picks a verse.
    if token.is_any(&["verse", "verses", "stanza", "stanzas"]) {
        return hymn_value(tokens, end + 1).is_none();
    }
    if token.is_any(QUANTITY_WORDS)
        || token.is_any(COUNT_MODIFIERS)
        || token.is_any(&["o'clock", "o’clock", "oclock"])
    {
        return true;
    }
    word.starts_with(char::is_lowercase)
        && !token.is_any(NUMBER_TAIL)
        && !token.is_any(ROOM_PLURALS)
        && !word.contains(['\'', '’'])
        && (is_any(word, IRREGULAR_PLURALS)
            || word.len() > 3 && word.ends_with('s') && !word.ends_with("ss"))
}

/// A one-digit number whose next fragment is only more digits, as in "hymn number five,"
/// then "six, two.": the digits are one number, or no hymn when they make none. Without a
/// stop after them, more digits may still come, so they are no hymn either.
fn digits_go_on(number: i32, text: &str, snippet: &str) -> Option<Vec<SongQuery>> {
    let spoken = tokenize(text);
    let digit = |token: &Token<'_>| single_digit(token) || token.is_any(ZERO_WORDS);
    if !(1..=9).contains(&number)
        || !spoken.iter().any(single_digit)
        || !spoken
            .iter()
            .all(|token| digit(token) || matches!(token.kind, Kind::Comma | Kind::Stop))
    {
        return None;
    }
    let joined = format!("{number}, {text}");
    let tokens = tokenize(&joined);
    let run = digit_run(&tokens, 0).filter(|&(_, end)| {
        end < tokens.len() && tokens[end..].iter().all(|token| token.kind == Kind::Stop)
    });
    let snippet = snippet.to_owned();
    let found = run.map(|(number, _)| SongQuery::HymnNumber { number, snippet });
    Some(found.into_iter().collect())
}

/// Past a filler and its commas at `at`, as in "hymn, uh, 45" or "hymn number, um, 256".
fn past_fillers(tokens: &[Token<'_>], at: usize) -> usize {
    const FILLERS: &[&str] = &["uh", "um", "er", "erm", "ah", "eh", "hmm"];
    let skip = |token: &Token<'_>| token.kind == Kind::Comma || token.is_any(FILLERS);
    let end = at + tokens[at.min(tokens.len())..].iter().take_while(|t| skip(t)).count();
    if tokens[at.min(end)..end].iter().any(|token| token.is_any(FILLERS)) {
        end
    } else {
        at
    }
}

/// One digit, as in "1" or "one", the way a number is read out a digit at a time.
fn single_digit(token: &Token<'_>) -> bool {
    !token.is_any(&ZERO_WORDS[3..]) && digit_value(token, None).is_some()
}

/// The digit at `at` in a number read out a digit at a time, with what follows it to say
/// whether an "oh" is a zero.
fn digit_at(tokens: &[Token<'_>], at: usize) -> Option<i32> {
    let next = tokens.get(at + 1 + number_joint(tokens, at + 1));
    digit_value(tokens.get(at)?, next)
}

/// Words for zero when a number is read out a digit at a time, as in "one oh five" or
/// "three nought nine". "oh" and "o" only count with a digit, another zero or the end of
/// the sentence after them, so "hymn 3, oh what a joy" keeps its cry.
const ZERO_WORDS: &[&str] = &["zero", "nought", "naught", "oh", "o"];

/// The value of a digit token, as in "3", "three" or "nought". `next` is the token after
/// it, which says whether an "oh" is a zero.
fn digit_value(token: &Token<'_>, next: Option<&Token<'_>>) -> Option<i32> {
    const WORDS: &[&str] =
        &["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
    match token.kind {
        // "0244" is a phone number, not a 2.
        Kind::Number(n @ 0..=9) if token.end - token.start == 1 => Some(n),
        Kind::Word(word) => {
            if token.is_any(&ZERO_WORDS[..3]) {
                return Some(0);
            }
            if token.is_any(ZERO_WORDS) {
                let ends = |next: &Token<'_>| next.kind == Kind::Stop || next.is_any(ZERO_WORDS);
                return next.is_none_or(|next| single_digit(next) || ends(next)).then_some(0);
            }
            let at = WORDS.iter().position(|w| w.eq_ignore_ascii_case(word))?;
            i32::try_from(at + 1).ok()
        }
        _ => None,
    }
}

/// How many tokens join two parts of one number at `at`: a comma, or a dash with no space
/// round it, as in "4-1-9" or "two-fifty".
fn number_joint(tokens: &[Token<'_>], at: usize) -> usize {
    let Some(token) = tokens.get(at) else {
        return 0;
    };
    let glued = token.kind == Kind::Dash
        && at > 0
        && tokens[at - 1].end == token.start
        && tokens.get(at + 1).is_some_and(|next| next.start == token.end);
    usize::from(token.kind == Kind::Comma || glued)
}

/// A number read out a digit at a time: "3, 3, 0", "4-1-9", "one oh five", or "two double
/// five" with a digit said twice. Exactly three digits, the first not zero, or "double"
/// and one digit. Four or more are a phone number or a count, so none.
fn digit_run(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let (mut value, mut count, mut end) = (0, 0, start);
    while count <= 3 {
        let at = if count == 0 { start } else { end + number_joint(tokens, end) };
        let times = match tokens.get(at) {
            Some(token) if token.is_word("double") => 2,
            Some(token) if token.is_word("triple") => 3,
            _ => 1,
        };
        let at = at + usize::from(times > 1);
        let Some(digit) = digit_at(tokens, at) else {
            break;
        };
        for _ in 0..times {
            value = value * 10 + digit;
        }
        count += times;
        end = at + 1;
    }
    // "Hymn double four." is 44, where "hymn double four" may go on as "double four five".
    let doubled = count == 2 && tokens[start].is_word("double") && end < tokens.len();
    (count == 3 && value >= 100 || doubled && value >= 10).then_some((value, end))
}

/// A hundred said with its tens in digits or after a pause: "4 hundred and 9", "four
/// hundred, eighty two" or "four hundred and... eighty two". After a bare comma the tens
/// have to be ten or more, so "a hundred, two of us" stays a hundred.
fn spoken_hundreds(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let said_hundred = |at: usize| tokens.get(at).is_some_and(|token| token.is_word("hundred"));
    let (hundreds, at) = match tokens.get(start)?.kind {
        Kind::Number(n @ 1..=9) if said_hundred(start + 1) => (n * 100, start + 2),
        _ => match consume_number_at(tokens, start)? {
            (value, end) if value % 100 == 0 && said_hundred(end - 1) => (value, end),
            _ => return None,
        },
    };
    let and = tokens.get(at).is_some_and(|token| token.is_word("and"));
    let mut next = at + usize::from(and);
    let mut paused = false;
    while tokens.get(next).is_some_and(|token| {
        token.kind == Kind::Comma && !paused || and && token.kind == Kind::Stop
    }) {
        paused = true;
        next += 1;
    }
    let tail = match tokens.get(next).map(|token| token.kind) {
        Some(Kind::Number(n)) if and && (1..100).contains(&n) => Some((n, next + 1)),
        Some(Kind::Word(_)) => consume_number_at(tokens, next).filter(|&(n, _)| n < 100),
        _ => None,
    };
    // "three hundred and 2 more announcements" counts the 2.
    match tail.filter(|&(_, end)| !counts_after_fix(tokens, end)) {
        Some((tens, end)) if and || tens >= 10 => Some((hundreds + tens, end)),
        _ => Some((hundreds, at)),
    }
}

/// Whether more of a number comes straight after the one read up to `end`, as in "hymn
/// two-forty-forty" or "hymn three, fifteen". What was meant is unclear, so the reading is
/// never trusted. A number that counts something is talk: "hymn 45, one of my favourites".
fn number_goes_on(tokens: &[Token<'_>], end: usize) -> bool {
    let joint = number_joint(tokens, end);
    let at = end + joint;
    let Some(next) = tokens.get(at) else {
        return false;
    };
    let more = match next.kind {
        // "1,000" is one number written with a comma.
        Kind::Number(_) if joint == 1 && next.start == tokens[end].end => return true,
        // Digits after a comma are read by `later_numbers`, and right after it by the caller.
        Kind::Number(_) => joint == 1 && tokens[end].kind == Kind::Dash,
        Kind::Word(_) => {
            next.is_number() || digit_at(tokens, at).is_some() || next.is_any(&["double", "triple"])
        }
        _ => false,
    };
    if !more {
        return false;
    }
    let after = hymn_value(tokens, at).map_or(at + 1, |(_, after)| after);
    !counts_after_fix(tokens, after) && !tokens.get(after).is_some_and(|token| token.is_word("of"))
}

/// A hymn number in the next fragment that corrects the one just sent, as in
/// "sorry, 254".
/// The number that stands alone after a correction, with "hymn" or "it's" before it.
fn number_after_fix(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    fix_number(tokens, text).map(|(number, _)| number)
}

/// `number_after_fix` with the token its number ends at.
fn fix_number(tokens: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    let lead = fix_lead(tokens);
    let rest = &tokens[lead..];
    if let Some((_, right)) = refused_fix(rest, text) {
        return right.map(|(number, end)| (number, lead + end));
    }
    plain_fix(rest, text).map(|(number, end)| (number, lead + end))
}

/// The number said alone at the start of `rest`, with the token it ends at.
fn plain_fix(rest: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    // "sorry, 3 of you came late" and "no, 2 more songs" count something.
    let (_, end) = hymn_number_at(rest, text)?;
    if counts_after_fix(rest, end) {
        return None;
    }
    Some((read_pending_number(rest, text)?, end))
}

/// What a fragment puts in the place of the hymn `was` it refuses ("no, not 45").
enum Refusal {
    /// It does not refuse that hymn.
    No,
    /// It refuses the hymn and names no other.
    Alone,
    Instead(i32),
}

fn refusal_of(tokens: &[Token<'_>], text: &str, was: Option<i32>, waiting: bool) -> Refusal {
    let named = marker_run_with(tokens, 0, Bare::Never);
    let at = if named > 0 { named } else { usize::from(waiting) * fix_lead(tokens) };
    let at = at + fix_lead(&tokens[at..]);
    let at = at + refusal_lead(&tokens[at..]);
    match refused_fix(&tokens[at..], text) {
        Some((said, right)) if Some(said) == was => {
            right.map_or(Refusal::Alone, |(number, _)| Refusal::Instead(number))
        }
        _ => Refusal::No,
    }
}

/// How many leading tokens of a fix are only a lead-in: commas, "it's", "hymn", "sorry".
fn fix_lead(tokens: &[Token<'_>]) -> usize {
    tokens
        .iter()
        .take(4)
        .take_while(|token| {
            token.kind == Kind::Comma
                || token.is_any(&["it's", "it’s", "it", "is", "hymn", "number"])
                || token.is_any(ADDRESS_WORDS)
        })
        .count()
}

/// How many tokens before a "not" only lead into the refusal: commas, "no", "wait".
fn refusal_lead(tokens: &[Token<'_>]) -> usize {
    tokens
        .iter()
        .enumerate()
        .take_while(|&(at, token)| {
            token.kind == Kind::Comma || leads_refusal(token, tokens.get(at + 1))
        })
        .count()
}

/// "not 45 but 46" or Pidgin "no be 45, na 46": the number refused, and the one said in its
/// place with where it ends, if any. A refused hymn is never sent, whatever follows.
fn refused_fix(tokens: &[Token<'_>], text: &str) -> Option<(i32, Option<(i32, usize)>)> {
    let head = refusal_head(tokens);
    if head == 0 {
        return None;
    }
    let (refused, end) = hymn_value(&tokens[head..], 0)?;
    let from = head + end;
    let skip = tokens[from..]
        .iter()
        .take_while(|token| token.kind == Kind::Comma || token.is_any(&["but", "na", "rather"]))
        .count();
    let from = from + skip;
    let from = from + fix_lead(&tokens[from..]);
    let right = plain_fix(&tokens[from..], text);
    Some((refused, right.map(|(number, end)| (number, from + end))))
}

/// A fragment that says nothing but a correction: "sorry", "no," or "I mean". A last "hymn"
/// still waits for its number, and after a correction already heard it is the whole fragment.
fn only_a_correction(tokens: &[Token<'_>], waiting: bool) -> bool {
    let label = tokens.last().is_some_and(|token| token.is_any(&["hymn", "number"]));
    let tokens = &tokens[..tokens.len() - usize::from(label)];
    let end = tokens
        .iter()
        .rposition(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
        .map_or(0, |last| last + 1);
    if end == 0 {
        return label && waiting;
    }
    marker_run_with(tokens, 0, Bare::AtEnd) >= tokens.len() || end == 1 && tokens[0].is_word("no")
}

fn correction_number(text: &str) -> Option<i32> {
    let tokens = tokenize(text);
    // Only runs just after a hymn number, so "no, 63" or "no wait, 63" is a fix there,
    // though a bare "no" could open any answer elsewhere.
    let named = marker_run_with(&tokens, 0, Bare::Never);
    let said = if named > 0 {
        named
    } else if tokens.first().is_some_and(|token| token.is_word("no"))
        && tokens.get(1).is_some_and(|next| next.is_word("wait") || next.kind == Kind::Comma)
    {
        2
    } else {
        return None;
    };
    number_after_fix(&tokens[said..], text)
}

/// The number at `start` however it is said: a digit at a time, a pair as in "two fifty"
/// (250), with "hundred" in it, or plain.
fn hymn_value(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    digit_run(tokens, start)
        .or_else(|| grouped_hundreds(tokens, start))
        .or_else(|| grouped_with_dash(tokens, start))
        .or_else(|| spoken_hundreds(tokens, start))
        .or_else(|| consume_number_at(tokens, start))
}

/// "two-fifty" or "three-sixty-five": a pair said as one word.
fn grouped_with_dash(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let hundreds = tokens
        .get(start)
        .and_then(|token| digit_value(token, None))
        .filter(|&n| n > 0)?;
    if !matches!(tokens[start].kind, Kind::Word(_))
        || tokens.get(start + 1)?.kind != Kind::Dash
        || number_joint(tokens, start + 1) == 0
    {
        return None;
    }
    let (tens, end) =
        consume_number_at(tokens, start + 2).filter(|&(n, _)| (10..100).contains(&n))?;
    Some((hundreds * 100 + tens, end))
}

fn cue_is_incomplete(text: &str) -> bool {
    text.trim_matches(|ch: char| ch.is_whitespace() || matches!(ch, '.' | ',' | ':' | '!' | '?'))
        .split_whitespace()
        .all(|word| is_any(word, TITLE_LEADING_FILLER))
}

/// The number after a connector that opens the fragment ("and then 121").
fn connected_number(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let at = tokens.iter().position(Token::is_number)?;
    explained_gap(&tokens[..at], false).then(|| read_pending_number(&tokens[at..], text))?
}

/// The first number a correction in the same fragment replaces with `fix`, as the token it
/// starts at, and whether `fix` has fewer digits ("hymn 245, sorry, 25").
fn fixed_number(tokens: &[Token<'_>], fix: i32) -> Option<(usize, bool)> {
    let digits = |number: i32| number.to_string().len();
    let marked = |&at: &usize| tokens[at - 1].is_number() && marker_run(tokens, at) > 0;
    (1..tokens.len()).filter(marked).find_map(|at| {
        let first = |start: &usize| hymn_value(tokens, *start).is_some_and(|(_, end)| end == at);
        let start = (at.saturating_sub(5)..at).find(first)?;
        Some((start, digits(hymn_value(tokens, start)?.0) > digits(fix)))
    })
}

/// A corrected number. One that ends the fragment and could still grow ("sorry, 2"
/// then "7") is a card, since the fix may be cut. So is one with fewer digits than
/// the number it fixes ("hymn 245", "sorry, 25"), which 254 may be cut short of.
fn fixed_query(number: i32, was: Option<i32>, text: &str, snippet: String) -> SongQuery {
    let digits = |number: i32| number.to_string().len();
    if was.is_some_and(|was| digits(was) > digits(number)) || open_number(number, text).is_some() {
        SongQuery::HymnCard { number, snippet }
    } else {
        SongQuery::HymnNumber { number, snippet }
    }
}

/// Whether a fragment opens with a number no label owns ("verse 3" is no hymn).
fn opens_with_bare_number(tokens: &[Token<'_>]) -> bool {
    opens_with_number(tokens) && !tokens.iter().any(|t| t.is_any(NUMBER_LABELS))
}

/// The hymn number a query is about, card or not.
fn said(query: &SongQuery) -> Option<i32> {
    match query {
        SongQuery::HymnNumber { number, .. } | SongQuery::HymnCard { number, .. } => Some(*number),
        SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
    }
}

fn card(number: i32, text: &str) -> SongQuery {
    SongQuery::HymnCard { number, snippet: snippet_window(text) }
}

/// The card shown while a written hundred waits to see if it grows.
fn held_card(number: i32, snippet: &str) -> SongQuery {
    SongQuery::HymnCard { number, snippet: snippet.to_owned() }
}

/// The first number in `found` as a card, so a call put off cannot queue.
fn demote_first(mut found: Vec<SongQuery>) -> Vec<SongQuery> {
    if let Some(at) = found.iter().position(|query| matches!(query, SongQuery::HymnNumber { .. })) {
        let query = found.remove(at);
        found.insert(at, into_card(query));
    }
    found
}

/// `query` as a card, for a call that came too late or too unsure to queue.
fn into_card(query: SongQuery) -> SongQuery {
    match query {
        SongQuery::HymnNumber { number, snippet } => SongQuery::HymnCard { number, snippet },
        SongQuery::Title(title) => SongQuery::Title(TitleCandidate { cued: false, ..title }),
        SongQuery::HymnCode { code, snippet, .. } => SongQuery::HymnCode { code, snippet, sure: false },
        card @ SongQuery::HymnCard { .. } => card,
    }
}

/// "Let's sing way maker instead" carries its own cue, so the title it names is cued.
fn cue_instead(found: Vec<SongQuery>, text: &str) -> Vec<SongQuery> {
    if !found.iter().any(|query| matches!(query, SongQuery::Title(_))) {
        return found;
    }
    let tokens = tokenize(text);
    if !sings(&tokens) || puts_off(&tokens) != Some(PutOff::Instead) {
        return found;
    }
    found
        .into_iter()
        .map(|query| match query {
            SongQuery::Title(title) => SongQuery::Title(TitleCandidate { cued: true, ..title }),
            other => other,
        })
        .collect()
}

/// Whether a fragment opens with its own call to sing: "let's sing", "we will sing",
/// "make we sing".
fn sings(tokens: &[Token<'_>]) -> bool {
    let mut words = tokens.iter().filter(|token| matches!(token.kind, Kind::Word(_)));
    let verb = |token: Option<&Token<'_>>| token.is_some_and(|word| word.is_word("sing"));
    match words.next() {
        Some(first) if first.is_any(&["let's", "let’s", "we'll", "we’ll"]) => verb(words.next()),
        Some(first) if first.is_any(&["let", "we", "make"]) => {
            words.next().is_some_and(|second| second.is_any(&["us", "will", "we"]))
                && verb(words.next())
        }
        _ => false,
    }
}

/// Words that put an item off or point at one without naming it: a title made only of them
/// ("instead", "one moment", "the next one") is no title.
const NO_TITLE: &[&str] = &[
    "instead", "one", "moment", "minute", "minutes", "second", "the", "a", "an", "next", "third",
    "first", "last", "another", "other", "this", "that", "verse", "hymn", "number", "song",
    "small", "time", "please", "na",
];

/// Cuts the call words ("we'll do", "make we sing", "na") off the front of a title, and drops
/// a title that only says put-off or pointing words.
fn tidy_titles(found: Vec<SongQuery>) -> Vec<SongQuery> {
    found
        .into_iter()
        .filter_map(|query| {
            let SongQuery::Title(mut title) = query else { return Some(query) };
            let words: Vec<&str> = title.text.split_whitespace().collect();
            let lead = |at: usize| {
                words.get(at).map(|w| w.to_lowercase().replace('’', "'")).unwrap_or_default()
            };
            // Only a real call goes: the lead words up to and including sing/do/play, or a
            // lone "na". Whatever follows the verb is the title, even "Let Us Love".
            let verb = (1..4.min(words.len())).find(|&at| {
                matches!(lead(at).as_str(), "sing" | "do" | "play")
                    && (0..at).all(|i| {
                        matches!(
                            lead(i).as_str(),
                            "we'll" | "make" | "let's" | "let" | "us" | "na" | "we"
                        )
                    })
            });
            let skipped = match verb {
                Some(at) if at + 1 < words.len() => at + 1,
                _ if lead(0) == "na" && words.len() > 1 => 1,
                _ => 0,
            };
            let rest = &words[skipped..];
            let plain = |word: &&str| word.to_lowercase().trim_matches(|c: char| !c.is_alphanumeric()).to_owned();
            // "Three hymn fifteen" and "three hymns" count hymns. They name none.
            let counts = rest.iter().any(|word| matches!(plain(word).as_str(), "hymn" | "hymns"));
            let junk = rest.iter().map(plain).all(|word| {
                NO_TITLE.contains(&word.as_str())
                    || counts && (word == "hymns" || parse_spoken_number(&word).is_some())
            });
            if junk {
                return None;
            }
            if skipped > 0 {
                title.text = rest.join(" ");
            }
            Some(SongQuery::Title(title))
        })
        .collect()
}

fn title_query(text: String, cued: bool, snippet: String) -> SongQuery {
    // "It Is Well instead": the word is no part of the title.
    let text = match text.rsplit_once(' ') {
        Some((title, last)) if last.eq_ignore_ascii_case("instead") => title.to_owned(),
        _ => text,
    };
    SongQuery::Title(TitleCandidate {
        text,
        cued,
        snippet,
        whole: false,
    })
}

#[allow(clippy::too_many_lines)] // one scan of the words decides where the title ends
fn read_title(text: &str, pending: bool, capital: bool) -> Option<String> {
    let text = after_cue(text)?;
    if let Some((opening, closing)) = [('‘', '’'), ('“', '”'), ('«', '»'), ('"', '"'), ('\'', '\'')]
        .into_iter()
        .find(|(opening, _)| text.starts_with(*opening))
    {
        // "'Tis So Sweet" opens with an apostrophe, not a quote.
        if let Some((quoted, _)) = text[opening.len_utf8()..].split_once(closing) {
            let mut words: Vec<&str> = quoted
                .split_whitespace()
                .take(PENDING_TITLE_MAX_WORDS + 1)
                .collect();
            if let Some(last) = words.last_mut() {
                *last = last.trim_end_matches(['.', ',', '!', '?', ';']);
            }
            return (words.len() <= PENDING_TITLE_MAX_WORDS)
                .then(|| checked_title(&words))
                .flatten();
        }
    }
    let mut words = Vec::new();
    let cap = if pending {
        PENDING_TITLE_MAX_WORDS + 1
    } else {
        TITLE_MAX_WORDS
    };
    let leading = if pending {
        PENDING_FILLER
    } else {
        TITLE_LEADING_FILLER
    };
    let mut raws = text.split_whitespace().peekable();
    let mut previous = "";
    let mut single_quoted = false;
    while let Some(raw) = raws.next() {
        // A quote with no partner: "let's sing “Amazing Grace" or «Amazing Grace».
        let raw = if words.is_empty() {
            let bare = raw.trim_start_matches(['“', '‘', '«', '"']);
            single_quoted = raw.starts_with('‘');
            if bare.is_empty() {
                continue;
            }
            bare
        } else {
            raw
        };
        // "Let us sing this, Blessed Assurance": "this," points at the title.
        if words.is_empty() && matches!(raw, "this," | "that," | "it," | "one,") {
            continue;
        }
        let word = raw.trim_end_matches(['.', ',', '!', '?', ';', '”', '»', '"']);
        let word = if single_quoted { word.trim_end_matches('’') } else { word };
        // "Let's sing it, Blessed Assurance" has no "it" in the title.
        if words.is_empty() && (is_any(word, FILLER) || word == "it" && raw.ends_with(',')) {
            continue;
        }
        // "Our closing hymn will be Amazing Grace", where "Be Thou My
        // Vision" keeps its "Be".
        if words.is_empty()
            && (is_any(word, &["will", "shall", "would"])
                || word.eq_ignore_ascii_case("be") && is_any(previous, &["will", "shall", "would"]))
        {
            previous = word;
            continue;
        }
        previous = word;
        let next = raws
            .peek()
            .map(|next| next.trim_end_matches(['.', ',', '!', '?', ';']));
        if !words.is_empty()
            && is_any(word, &["as"])
            && next.is_some_and(|next| is_any(next, AS_THE))
        {
            break;
        }
        // "Amazing Grace by John Newton" names the author, not more title.
        if words.len() > 1
            && is_any(word, &["by"])
            && next.is_some_and(|next| next.starts_with(char::is_uppercase))
        {
            break;
        }
        // "Amazing Grace — um" and "Amazing Grace and then Blessed Assurance"
        // end the title at the dash or the "and then".
        if !words.is_empty()
            && (word.chars().all(|ch| matches!(ch, '-' | '–' | '—'))
                || word == "then"
                || is_any(word, &["and"]) && next.is_some_and(|next| next == "then"))
        {
            break;
        }
        // "Great Is Thy Faithfulness O God my Father": a capital O after the
        // first words of a title opens the lyric line.
        if word == "O" && words.len() >= 3 {
            break;
        }
        if !(word.is_empty() || words.is_empty() && is_any(word, leading)) {
            words.push(word);
        }
        // "To God Be the Glory, great things He hath done" stops at the comma.
        let title_case = words.len() > 1 && words.iter().all(|word| capital_or_short(word));
        let comma_ends = raw.ends_with(',')
            && next.is_some_and(|next| {
                is_any(next, AFTER_TITLE_COMMA)
                    || title_case
                        && (words.len() >= 3
                            || !next.starts_with(char::is_uppercase)
                            || lyric_run(raws.clone()))
            });
        if words.len() == cap || (raw != word && !raw.ends_with(',')) || comma_ends {
            break;
        }
    }
    if words.is_empty() || cannot_start_title(&words, capital, capital_no_opens_title(text)) {
        return None;
    }
    if pending && words.len() > PENDING_TITLE_MAX_WORDS {
        return None;
    }
    // A capital keeps "Morning" in "Some Glad Morning", where "together" after a title is said
    // in lowercase.
    while words.last().is_some_and(|word| {
        is_any(word, TITLE_TRAILING_FILLER)
            && (!word.starts_with(char::is_uppercase) || addresses(word))
    }) {
        words.pop();
    }
    // "As Saints of Old for us": who it is sung for is no part of the title. "Abide with Me"
    // and "God Himself Is With Us" keep their "with".
    if let [_, _, .., to, whom] = words[..] {
        let lower = |word: &str| word.starts_with(char::is_lowercase);
        if lower(to) && lower(whom) && to == "for" && is_any(whom, &["us", "you", "me", "them", "all"]) {
            words.truncate(words.len() - 2);
        }
    }
    // "Amazing Grace with me" asks the room to join, where "Abide with me" and "Jesus Walk
    // With Me" keep theirs: only a lowercase "with" after a title in title case goes.
    if let [ref head @ .., "with", whom] = words[..] {
        let capitals = head.iter().filter(|word| word.starts_with(char::is_uppercase)).count();
        if capitals >= 2
            && head.iter().all(|word| capital_or_short(word))
            && matches!(whom, "me" | "us" | "everyone" | "everybody")
        {
            words.truncate(words.len() - 2);
        }
    }
    // "the second and third stanzas" is talk about the song, not a title.
    if words.iter().any(|word| song_part(word)) {
        return None;
    }
    // "Amazing Grace next week" names the song, and the time is not part of it.
    let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    // "Holds Tomorrow" is the end of a title, where "grace tomorrow" is a time said after one.
    let time = |at: &usize| !words[*at].starts_with(char::is_uppercase);
    if let Some(at) = defers(&lower).filter(|&at| at > 0).filter(time) {
        words.truncate(at);
        while words.last().is_some_and(|word| is_any(word, &["at", "in", "on", "for", "the"])) {
            words.pop();
        }
    }
    let title = checked_title(&words)?;
    (!is_any(&title, NOT_TITLES) && !is_singing_talk(&title)).then_some(title)
}

fn title_queries(titles: Vec<(String, bool)>, text: &str) -> Vec<SongQuery> {
    let snippet = snippet_window(text);
    titles.into_iter().map(|(title, cued)| title_query(title, cued, snippet.clone())).collect()
}

/// Whether a lowercase time phrase ("next week", "tomorrow") starts in the last word of a title
/// of `count` words, or right after it. A capitalised one is part of a title ("I Know Who
/// Holds Tomorrow"), and one further on is a lyric or talk ("I can face tomorrow").
fn time_follows(text: &str, count: usize) -> bool {
    let words = text.split(|ch: char| !word_char(ch));
    let raw: Vec<&str> = words.filter(|word| !word.is_empty()).collect();
    let lower: Vec<String> = raw.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    defers(&lower).is_some_and(|at| {
        (count.saturating_sub(1)..=count).contains(&at) && !raw[at].starts_with(char::is_uppercase)
    })
}

/// "verse", "chorus" or "stanzas": a part of a song.
fn song_part(word: &str) -> bool {
    let single = word.strip_suffix("es").or_else(|| word.strip_suffix('s'));
    is_any(word, SONG_PARTS) || single.is_some_and(|single| is_any(single, SONG_PARTS))
}

/// Whether what follows a title takes it back or puts it in the past: "Amazing Grace, we won't
/// sing it today". Said of a part of the song ("we're not singing the last verse"), a refusal
/// is not one of the song. A title is read here as a hymn number is, by [`points_back`]. Only
/// the refusal's own clause says which part: "we won't sing it, the choir does the verses" is
/// still a refusal.
fn title_refused(after: &str) -> bool {
    let clause = last_sentence(after).split(',').map(str::trim).find(|part| !part.is_empty());
    points_back("", after, false)
        && !clause.unwrap_or("").split(|ch: char| !word_char(ch)).any(song_part)
}

/// What follows a cue, with leading space and punctuation cut. A comma
/// straight after the cue, then a new sentence, as in "as we sing, let us
/// give our offering", leaves no title.
fn after_cue(text: &str) -> Option<&str> {
    let trimmed = text.trim_start_matches(|ch: char| ch.is_whitespace() || matches!(ch, ':' | ','));
    let new_sentence = text[..text.len() - trimmed.len()].contains(',')
        && trimmed
            .split(|ch: char| !word_char(ch))
            .find(|word| !word.is_empty())
            .is_some_and(|word| is_any(word, NOT_GOING_ON));
    (!new_sentence).then_some(trimmed)
}

/// "sing to God a new song" and "sing in the spirit" are talk. Capitals can
/// still name a hymn, as in "To God Be the Glory".
fn is_singing_talk(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    !title.starts_with(char::is_uppercase)
        && (lower.ends_with("a new song") || matches!(&*lower, "in the spirit" | "in tongues"))
}

/// The words up to the next punctuation read like lyrics, not a title: "Jesus
/// is mine" after "Blessed Assurance,", where "Thou Fount of Every Blessing"
/// after "Come," is still the title.
fn lyric_run<'a>(raws: impl Iterator<Item = &'a str>) -> bool {
    for raw in raws.take(PENDING_TITLE_MAX_WORDS) {
        let word = raw.trim_end_matches(['.', ',', '!', '?', ';']);
        if !capital_or_short(word) {
            return true;
        }
        if word != raw {
            return false;
        }
    }
    false
}

/// "No Longer Slaves" and "Not What My Hands Have Done": a capital "No" or "Not"
/// with a space after it and two more capitals opens a title. "No, How Great" and
/// "no sorry, X" are corrections.
fn capital_no_opens_title(text: &str) -> bool {
    let mut words = text.split_whitespace();
    words.next().is_some_and(|first| first == "No" || first == "Not")
        && words.take(2).filter(|word| word.starts_with(char::is_uppercase)).count() == 2
}

fn cannot_start_title(words: &[&str], capital: bool, no_title: bool) -> bool {
    // "10,000 Reasons" counts as capitalised by its second word.
    let lead = match words {
        [first, second, ..] if is_grouped_number(first) => second,
        [first, ..] => first,
        [] => return true,
    }
    .trim_start_matches(['\'', '’']);
    let lowercase = !lead.starts_with(char::is_uppercase);
    is_any(words[0], NOT_TITLE_START) && !no_title
        || (capital && lowercase)
        || (lowercase
            && (is_any(lead, LOWERCASE_NOT_TITLE_START)
                // "joyfully unto the Lord" is an adverb, where "holy" is a title.
                || lead.len() > 4 && lead.to_ascii_lowercase().ends_with("ly")
                || is_any(lead, LOWERCASE_TALK_OPENERS)
                    && !words.get(1).is_some_and(|word| word.starts_with(char::is_uppercase))
                || is_any(lead, &["from"]) && words.get(1).is_some_and(|w| is_any(w, &["our"]))
                || is_any(lead, &["like"]) && words.get(1).is_some_and(|w| is_any(w, &["we"]))
                || is_any(lead, &["it"])
                    && words.get(1).is_some_and(|word| is_any(word, AFTER_IT))))
        || words.iter().take(3).any(|word| is_any(word, &["page", "pages"]))
}

/// Words between who sings and the cue: "Papa Kofi, please give us", "Brother Yaw is going to
/// give us".
const BEFORE_CUE_HELPERS: &[&str] = &["please", "kindly", "now", "also", "is", "going", "to", "about", "gonna", "will", "shall"];

/// Whether the clause before a cue ends on who sings: a singer word ("the youth"), a title
/// ("Brother", "Sister,") or a name ("Brother Kwame", "Mama Esi,"), past any helper words.
fn names_singer(before: &str) -> bool {
    let clause = sentence_tail_keep_comma(before);
    let last = clause
        .split_whitespace()
        .rev()
        .map(|word| word.trim_end_matches(','))
        .find(|word| !word.is_empty() && !is_any(word, BEFORE_CUE_HELPERS));
    let Some(last) = last else {
        return false;
    };
    let name = last.starts_with(char::is_uppercase)
        && last.chars().all(char::is_alphabetic)
        && !is_any(last, NOT_NAMES);
    is_any(last, SINGERS) || is_any(last, SINGER_TITLES) || name
}

/// Whether a singer is named in the clause before "to render": "the youth choir is going to".
fn singer_in_clause(before: &str) -> bool {
    last_words(sentence_tail(before), 6).any(|word| is_any(word, SINGERS) || is_any(word, SINGER_TITLES))
}

/// "Give us Blessed Assurance." opening its sentence asks for a song, where "Give us Thy
/// peace" and "give us this day" pray.
fn opens_call(before: &str, after: &str) -> bool {
    let first = after.split_whitespace().next().unwrap_or("");
    sentence_tail_keep_comma(before).trim().is_empty()
        && first.starts_with(char::is_uppercase)
        && !is_any(first.trim_end_matches([',', '.']), &["thy", "thine", "your", "our", "this", "that", "us", "me"])
}

/// Whether "give us" asks for time: "Five minutes", "a moment", "One Second".
fn gives_time(after: &str) -> bool {
    const SPANS: &[&str] = &["minute", "minutes", "second", "seconds", "moment", "moments", "hour", "hours", "break", "chance"];
    after.split_whitespace().take(3).any(|word| is_any(word.trim_end_matches([',', '.']), SPANS))
}

/// What follows a few words about the song, as in "that old song, Softly and Tenderly" or
/// "the hymn of the month: Great Is Thy Faithfulness". The words have to name a song and the
/// title after them has to start with a capital, so "that old song, Brother Kwame" and "that
/// classic, you know the one" name no title.
fn described_title(after: &str) -> Option<&str> {
    const OPENS: &[&str] =
        &["that", "the", "our", "this", "my", "a", "an", "one", "another", "his", "her", "their"];
    const SONG_NOUNS: &[&str] = &[
        "song", "hymn", "chorus", "classic", "favourite", "favorite", "anthem", "tune",
        "selection", "number", "piece",
    ];
    let at = after.find([',', ':'])?;
    let words: Vec<&str> = after[..at].split_whitespace().collect();
    let plain = |word: &&str| word.chars().all(|ch| ch.is_lowercase() || ch == '\'' || ch == '-');
    if words.is_empty()
        || words.len() > 6
        || !is_any(words[0], OPENS)
        || !words.iter().all(plain)
        || !words.iter().any(|word| is_any(word, SONG_NOUNS))
    {
        return None;
    }
    let rest = &after[at + 1..];
    let first = rest.split(|ch: char| !(ch.is_alphanumeric() || ch == '\'')).find(|w| !w.is_empty())?;
    // "O" opens many titles, where "Brother" or "church" speaks to someone.
    let speaks_to = is_any(first, SINGER_TITLES)
        || is_any(first, SINGERS)
        || !first.eq_ignore_ascii_case("o") && is_any(first, ADDRESS_WORDS);
    (first.starts_with(char::is_uppercase) && !speaks_to && !names_no_song_part(rest)).then_some(rest)
}

/// Whether what follows "open with" or "praise God with" is a part of the service, a Bible
/// passage or a person, not a song: "Let's open with Prayer", "start with Psalm 23".
fn names_no_song_part(after: &str) -> bool {
    let rest = after.trim_start().trim_start_matches(['"', '“', '‘']);
    let rest = ["the ", "The ", "our ", "Our ", "a ", "A "]
        .iter()
        .find_map(|lead| rest.strip_prefix(lead))
        .unwrap_or(rest);
    let first = rest.split(|ch: char| !(ch.is_alphanumeric() || ch == '\'')).next().unwrap_or("");
    names_a_book(rest) || is_any(first, SERVICE_PARTS) || is_any(first, SINGER_TITLES)
}

/// Lowercase words longer than three letters that a title may hold: "Turn Your Eyes Upon".
const TITLE_SMALL_WORDS: &[&str] = &["with", "from", "upon", "unto", "into", "over", "thee", "thou", "than", "that", "through"];

/// Words a title in title case keeps lowercase: "Standing on the Promises".
const LOWER_IN_TITLES: &[&str] = &["a", "an", "the", "and", "or", "but", "nor", "of", "on", "in", "to", "at", "by", "for", "as"];

/// The words of `text` when it reads as a title: two to ten words, the first and every long
/// one capitalised, no digits.
fn title_words(text: &str) -> Option<Vec<&str>> {
    let words: Vec<&str> = text
        .split_whitespace()
        .map(|word| word.trim_matches(|ch: char| matches!(ch, ',' | '"' | '“' | '”' | '‘' | '’')))
        .filter(|word| !word.is_empty())
        .collect();
    let shaped = (2..=10).contains(&words.len())
        && words[0].starts_with(char::is_uppercase)
        && words.iter().all(|word| {
            word.chars().all(|ch| ch.is_alphabetic() || matches!(ch, '\'' | '’' | '-'))
                && (capital_or_short(word) || is_any(word, TITLE_SMALL_WORDS))
        });
    shaped.then_some(words)
}

/// Whether a short title-case line is someone spoken to, as in a prayer: "Almighty Father",
/// "Dear Lord", "Gracious God".
fn addresses_god(words: &[&str]) -> bool {
    const CALLED: &[&str] = &["father", "lord", "god", "jesus", "king", "saviour", "savior", "spirit", "christ"];
    const OPENS: &[&str] = &["dear", "o", "oh", "heavenly", "gracious", "almighty", "mighty", "lord", "father", "abba"];
    words.len() <= 3 && (is_any(words[0], OPENS) || words.len() == 2 && is_any(words[1], CALLED))
}

/// Endings that call the room to sing the title said before them: "Rock of Ages, let's
/// stand", "Shall We Gather at the River, all together".
const CALLS_AFTER_TITLE: &[&str] = &[
    ", let's stand", ", let us stand", ", let's all stand", ", let us all stand", ", let's rise",
    ", let us rise", ", let us all rise", ", please stand", ", please rise", ", all together",
    ", altogether", ", together", ", everybody", ", everyone", ", everybody sing",
    ", everyone sing", ", all of us", ", with me", ", let's sing", ", let us sing",
    ", let us all sing", ", let's all sing",
];

/// Where a service names a song by its place: "Before the sermon, Sweet Hour of Prayer".
const SERVICE_SLOTS: &[&str] = &["before", "after", "for", "during"];

/// A title said with no cue before it. A call after it ("Rock of Ages, let's stand", "It Is
/// Well is our next song") or a singer or a place in the service before it ("Children's choir,
/// Jesus Loves Me") makes it a call. A fragment that is all one title ("Be Thou My Vision.") is
/// only a guess: the app takes it when it is a title or first line word for word.
fn cueless_title(text: &str, led: bool) -> Option<SongQuery> {
    let title = title_shape(text, led)?;
    // "Wait upon the Lord." and "Instead, Hosanna." put a call off or swap it, read elsewhere.
    // "Will Your Anchor Hold." only ends on a wait word. Checked last: most talk never gets here.
    let tokens = tokenize(text);
    let opens_wait = tokens.iter().find(|token| matches!(token.kind, Kind::Word(_)))
        .is_some_and(|first| first.is_any(&["wait", "hold", "hang", "stop", "pause"]));
    match puts_off(&tokens) {
        Some(PutOff::Wait) if !opens_wait => Some(title),
        Some(_) => None,
        None => Some(title),
    }
}

/// Whether `text` calls the room to worship and nothing else, as in "Let's all stand.",
/// "Clap your hands, church." or "Everybody.", so a title may come next on its own.
fn leads_in(text: &str) -> bool {
    const TOGETHER: &[&str] = &["all", "together", "now", "come", "on", "let's", "let’s", "let", "us", "please", "again", "and"];
    const POSTURE: &[&str] = &[
        "stand", "rise", "clap", "lift", "raise", "kneel", "bow", "sing", "join", "dance", "wave",
    ];
    // "Let us stand for the reading of God's word" leads to scripture, "bow for prayer" to a prayer.
    const NOT_SONG: &[&str] =
        &["read", "reading", "word", "scripture", "bible", "gospel", "pray", "prayer", "praying"];
    if text.contains(['?', ':']) || text.contains(|ch: char| ch.is_ascii_digit()) {
        return false;
    }
    let words: Vec<&str> = text
        .split(|ch: char| !(ch.is_alphanumeric() || ch == '\'' || ch == '’'))
        .filter(|word| !word.is_empty())
        .collect();
    if words.is_empty() || words.len() > 8 || words.iter().any(|word| is_any(word, NOT_SONG)) {
        return false;
    }
    let spoken_to = |word: &&str| is_any(word, ADDRESS_WORDS) && !word.eq_ignore_ascii_case("o");
    let rest: Vec<&str> =
        words.iter().copied().skip_while(|word| is_any(word, TOGETHER) || spoken_to(word)).collect();
    let Some(&verb) = rest.first() else {
        // "Everybody." or "All together now." A preacher cries "Together, church!" mid-sermon.
        return !text.trim_end().ends_with('!');
    };
    let after = |set: &[&str]| rest[1..].iter().any(|word| is_any(word, set));
    // "Everyone, on your feet."
    let posture = words.windows(3).any(|run| {
        run[0].eq_ignore_ascii_case("on") && is_any(run[1], &["your", "our"]) && is_any(run[2], &["feet", "knees"])
    });
    posture
        || is_any(verb, POSTURE)
        || verb.eq_ignore_ascii_case("go") && after(&["down", "knees"])
        || verb.eq_ignore_ascii_case("get") && after(&["up"])
}

/// A sentence said alone that may be a title in sentence case, as Whisper writes one: "'Tis so
/// sweet to trust in Jesus." The words before it called the room to worship.
fn plain_title_words(sentence: &str) -> Option<Vec<&str>> {
    let words: Vec<&str> = sentence
        .split_whitespace()
        .map(|word| word.trim_end_matches([',', ';']))
        .collect();
    let word_like = |word: &&str| !word.is_empty() && word.chars().all(|ch| ch.is_alphabetic() || ch == '\'' || ch == '’');
    let first = words.first()?.trim_start_matches(['\'', '’']);
    ((2..=8).contains(&words.len()) && first.starts_with(char::is_uppercase) && words.iter().all(word_like))
        .then_some(words)
}

fn title_shape(text: &str, led: bool) -> Option<SongQuery> {
    let sentence = one_sentence(text)?;
    let snippet = || snippet_window(text);
    // ASCII only, so offsets in `lower` stay offsets in `sentence` ("ẞ" lowercases shorter).
    let lower = sentence.to_ascii_lowercase();
    if CALLS_AFTER_TITLE.iter().any(|call| lower.ends_with(call)) {
        return title_then_call(text);
    }
    // "The special number this morning is Lead Me to Calvary."
    if let Some(title) = title_after_order(sentence, &lower) {
        return Some(title_query(title, true, snippet()));
    }
    // "Children's choir, Jesus Loves Me." or "Before the sermon, Sweet Hour of Prayer."
    if let Some((label, rest)) = sentence.split_once(", ") {
        let label: Vec<&str> = label.split_whitespace().collect();
        let last = label.last().map_or("", |word| word.trim_matches(|ch: char| !ch.is_alphabetic()));
        let first = label.first().copied().unwrap_or("");
        let slot = is_any(first, SERVICE_SLOTS)
            && label.len() <= 4
            && label.iter().skip(1).all(|word| word.starts_with(char::is_lowercase));
        let singer = label.len() <= 4 && (is_any(last, SINGERS) || is_any(first, SINGER_TITLES));
        let words = title_words(rest).unwrap_or_default();
        let call = !words.is_empty()
            && (slot || singer)
            && !is_any(words[0], GREETINGS)
            && !names_no_song_part(rest)
            && !addresses_god(&words);
        if call {
            return Some(title_query(words.join(" "), true, snippet()));
        }
    }
    // "Be Thou My Vision." on its own, said as a whole sentence.
    if !text.trim_end().ends_with(['.', '!']) {
        return None;
    }
    // A title said alone reads in title case: after the first word, every word but the small
    // ones has a capital. "Cry out to the Son of David", "We'll end with the
    // Benediction" and "The Word was with God, and the Word was God" are talk. Right after a
    // call to worship ("Let's all stand."), sentence case is how Whisper writes a title.
    let (words, lower) = match title_words(sentence) {
        Some(words) => {
            let main: Vec<&&str> = words[1..]
                .iter()
                .filter(|word| !is_any(word, LOWER_IN_TITLES) && !is_any(word, TITLE_SMALL_WORDS))
                .collect();
            let lower = main.iter().filter(|word| !word.starts_with(char::is_uppercase)).count();
            (words, lower)
        }
        None => (if led { plain_title_words(sentence)? } else { return None }, 0),
    };
    let lower = if led { 0 } else { lower };
    let talk = lower > 0
        || is_any(words[0], GREETINGS)
        || is_any(words[0], SINGER_TITLES)
        || words.iter().any(|word| is_any(word, ADDRESS_WORDS) && !word.eq_ignore_ascii_case("o"))
        || addresses_god(&words)
        || names_a_book(sentence)
        || points_to_a_book(sentence)
        || is_any(&words.join(" "), EXCLAIMED);
    if talk {
        return None;
    }
    match title_query(sentence.to_owned(), false, snippet()) {
        SongQuery::Title(title) => Some(SongQuery::Title(TitleCandidate { whole: true, ..title })),
        other => Some(other),
    }
}

/// What a preacher calls out on its own, a song title or not: "Praise the Lord!" alone is
/// no call for the song.
const EXCLAIMED: &[&str] = &[
    "praise the lord", "praise god", "praise jesus", "praise him", "thank you jesus",
    "thank you lord", "glory to god", "glory be to god", "bless the lord", "jesus is lord",
    "god is good", "god is great", "god is love", "to god be the glory", "the lord is good",
    "he is lord", "he is risen", "jesus saves", "holy holy holy", "worthy is the lamb",
];

/// Words that say which song: "our next song", "the closing hymn".
const ORDER_WORDS: &[&str] = &["next", "closing", "opening", "first", "last", "final", "special", "theme", "response", "offertory"];
/// Words that say when: "our song this morning", "the special number for today".
const WHEN_WORDS: &[&str] = &["today", "for", "this", "the", "morning", "evening", "afternoon", "tonight", "now", "service", "sunday"];

/// The title after "Our next selection is" or "The special number this morning will be", with
/// `lower` the sentence in lowercase. A "number" or an "item" needs an order word, so "the
/// number is" stays a count.
fn title_after_order(sentence: &str, lower: &str) -> Option<String> {
    let (at, len) = lower.find(" is ").map(|at| (at, 4)).or_else(|| lower.find(" will be ").map(|at| (at, 9)))?;
    let head: Vec<&str> = lower[..at].split_whitespace().collect();
    let (lead, rest) = head.split_first()?;
    let noun = rest.iter().position(|word| is_any(word, &["song", "hymn", "selection", "number", "item", "piece"]))?;
    let ordered = rest[..noun].iter().all(|word| is_any(word, ORDER_WORDS));
    let plain = is_any(rest[noun], &["song", "hymn", "selection"]) || noun > 0;
    let fits = is_any(lead, &["our", "the"])
        && ordered
        && plain
        && rest[noun + 1..].len() <= 5
        && rest[noun + 1..].iter().all(|word| is_any(word, WHEN_WORDS));
    if !fits {
        return None;
    }
    let tail = &sentence[at + len..];
    let words = title_words(tail)?;
    let talk = is_any(words[0], GREETINGS) || names_no_song_part(tail) || addresses_god(&words);
    (!talk).then(|| words.join(" "))
}

/// A title said before a call to sing it: "Rock of Ages, let's stand", "Joy to the World, let
/// us sing". A head that opens or ends on who sings, as "Children of the Heavenly King" does,
/// may be the room spoken to ("Children of God, let's stand"), so only a title word for word
/// takes it, as a card.
fn title_then_call(text: &str) -> Option<SongQuery> {
    let sentence = one_sentence(text)?;
    let lower = sentence.to_ascii_lowercase();
    let cut = CALLS_AFTER_TITLE.iter().find_map(|call| lower.strip_suffix(call))?;
    let head = &sentence[..cut.len()];
    let words = title_words(head)?;
    let greets = is_any(words[0], GREETINGS)
        || words.iter().any(|word| is_any(word, ADDRESS_WORDS))
        || names_no_song_part(head)
        || addresses_god(&words);
    if greets {
        return None;
    }
    let spoken_to = [words[0], words[words.len() - 1]].iter().any(|word| is_any(word, SINGERS) || is_any(word, SINGER_TITLES));
    match title_query(words.join(" "), !spoken_to, snippet_window(text)) {
        SongQuery::Title(title) => Some(SongQuery::Title(TitleCandidate { whole: spoken_to, ..title })),
        other => Some(other),
    }
}

/// Verbs that announce a song, with the words they need before the title: "the choir will now
/// minister Balm in Gilead", "Youth, give us Stand Up for Jesus", "Sister Ama will take us
/// through What a Friend". `None` stands for a word that names God, as in "let's worship the
/// King with Crown Him".
const ANNOUNCING_VERBS: &[(&[&str], &[Option<&str>])] = &[
    (&["sing", "singing"], &[]),
    (&["minister", "ministering", "render", "rendering", "perform", "performing"], &[]),
    (&["present", "presenting"], &[]),
    (&["give", "giving"], &[Some("us")]),
    (&["lead", "leading"], &[Some("us"), Some("in")]),
    (&["take", "taking", "carry", "carrying"], &[Some("us"), Some("through")]),
    (&["usher", "ushering"], &[Some("us"), Some("in"), Some("with")]),
    (&["bless", "blessing"], &[Some("us"), Some("with")]),
    (
        &[
            "worship", "worshipping", "worshiping", "praise", "praising", "glorify", "glorifying",
            "magnify", "magnifying", "exalt", "exalting", "honour", "honouring", "honor",
            "honoring", "adore", "adoring", "extol", "extolling", "bless", "blessing",
        ],
        &[None, Some("with")],
    ),
];

/// How many words name God at `words[at..]`, as in "God", "the Lord" or "the King".
fn names_god_at(words: &[&str], at: usize) -> usize {
    let word = |i: usize| words.get(at + i).copied().unwrap_or("");
    let lead = usize::from(is_any(word(0), &["the", "our", "his"]));
    if is_any(word(lead), &["god", "lord", "king", "jesus", "christ", "him", "saviour", "savior"])
        || lead == 1 && word(1).eq_ignore_ascii_case("name")
    {
        return lead + 1;
    }
    0
}

/// Whether `words` say who the song is for or who sings it, so the verb after them calls a
/// song: "let's", "we'll be", "Children," or "the choir will".
fn opens_announcement(clause: &str, words: &[&str], ing: bool) -> bool {
    const SOON: &[&str] = &["now", "all", "please", "kindly", "together", "also", "again", "just", "then"];
    let mut words = words.to_vec();
    while words.last().is_some_and(|word| is_any(word, SOON)) {
        words.pop();
    }
    let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    let ends = |tail: &[&str]| lower.ends_with(tail);
    // "Children, sing" or "Mummies, please lead us in": a group spoken to.
    if clause.trim_end().ends_with(',') || lower.is_empty() {
        let head = clause.trim_end().trim_end_matches(',');
        let spoken: Vec<&str> = head.split_whitespace().collect();
        let groups = &["mummies", "mothers", "fathers", "daddies", "kids", "youths", "adults", "ladies"];
        return clause.trim_end().ends_with(',')
            && (1..=3).contains(&spoken.len())
            && spoken.last().is_some_and(|last| {
                let last = last.trim_matches(|ch: char| !ch.is_alphanumeric());
                !last.eq_ignore_ascii_case("o")
                    && (is_any(last, ADDRESS_WORDS) || is_any(last, SINGERS) || is_any(last, groups))
                    || names_singer(head)
            });
    }
    if !ing && (ends(&["let's"]) || ends(&["let’s"]) || ends(&["let", "us"])) {
        return true;
    }
    let will = if ing {
        ["we'll be", "we will be", "we shall be", "we are", "we're", "we’re", "we’ll be"]
            .iter()
            .any(|lead| ends(&lead.split(' ').collect::<Vec<_>>()))
    } else {
        ["we'll", "we’ll", "we will", "we shall", "we are going to", "we're going to"]
            .iter()
            .any(|lead| ends(&lead.split(' ').collect::<Vec<_>>()))
    };
    if will {
        return true;
    }
    // "The youth will", "Sister Ama is going to" or "the choir is" with an -ing verb.
    let modal: &[&[&str]] = if ing {
        &[&["is"], &["are"], &["will", "be"]]
    } else {
        &[&["will"], &["shall"], &["is", "going", "to"], &["are", "going", "to"], &["is", "about", "to"], &["are", "about", "to"]]
    };
    modal.iter().any(|modal| {
        ends(modal) && {
            let subject = &words[..words.len() - modal.len()];
            !subject.is_empty() && names_singer(&subject.join(" "))
        }
    })
}

/// A title called with a verb other than a cue, as in "the choir will now minister Balm in
/// Gilead", "Children, sing This Little Light of Mine" or "let us glorify God with Rock of
/// Ages". Who calls it has to be clear and the title has to start with a capital, so "the
/// elders will lead us in prayer" and "we praise God with the Holy Spirit" are talk.
fn announced_title(text: &str) -> Option<(String, bool)> {
    let sentence = one_sentence(text)?;
    let spans: Vec<(usize, &str)> = sentence
        .split_whitespace()
        .map(|word| (word.as_ptr() as usize - sentence.as_ptr() as usize, word))
        .collect();
    let words: Vec<&str> = spans
        .iter()
        .map(|(_, word)| word.trim_matches(|ch: char| !(ch.is_alphanumeric() || ch == '\'' || ch == '’')))
        .collect();
    for (verb, word) in words.iter().enumerate().take(12) {
        let Some((_, needs)) = ANNOUNCING_VERBS.iter().find(|(verbs, _)| is_any(word, verbs)) else {
            continue;
        };
        // The verb can't end a clause: "sing," leaves the title to another reader.
        if spans[verb].1.ends_with([',', ':']) {
            continue;
        }
        let mut at = verb + 1;
        let fits = needs.iter().all(|need| {
            if let Some(need) = need {
                at += 1;
                words.get(at - 1).is_some_and(|word| word.eq_ignore_ascii_case(need))
            } else {
                let god = names_god_at(&words, at);
                at += god;
                god > 0
            }
        });
        if !fits || at >= words.len() {
            continue;
        }
        let before = &sentence[..spans[verb].0];
        let ing = word.to_lowercase().ends_with("ing");
        let clause = sentence_tail_keep_comma(before);
        let said: Vec<&str> = clause.split_whitespace().collect();
        let tail_from = clause.rfind(',').map_or(0, |comma| comma + 1);
        let after_comma: Vec<&str> = clause[tail_from..].split_whitespace().collect();
        let opens = if after_comma.len() < said.len() && after_comma.iter().all(|word| {
            is_any(word, &["now", "all", "please", "kindly", "together", "also", "again", "just"])
        }) {
            // "Youth, please give us": the address is the whole clause before the comma.
            opens_announcement(&clause[..tail_from], &[], ing)
        } else {
            opens_announcement(clause, &said, ing)
        };
        if !opens {
            return None;
        }
        let rest = &sentence[spans[at].0..];
        let first = rest.trim_start_matches(['"', '“', '‘']);
        if !first.starts_with(char::is_uppercase) || names_no_song_part(rest) || gives_time(rest) {
            return None;
        }
        let title = read_title(rest, false, true)?;
        let cued = !negated(before) && !announces_later(text);
        return Some((title, cued));
    }
    None
}

/// The fragment when it is one plain sentence, with its full stop taken off.
fn one_sentence(text: &str) -> Option<&str> {
    let said = text.trim();
    // "Joy to the World!" may close on one "!".
    let said = said.strip_suffix('!').unwrap_or(said);
    if said.contains(['?', '!', ';', ':']) {
        return None;
    }
    let sentence = said.trim_end_matches(['.', '…']).trim_end();
    (!sentence.is_empty() && !sentence.contains('.')).then_some(sentence)
}

/// The words before "is our next song" or "will be the closing hymn" when they read as a
/// title, with `lower` the sentence in lowercase.
fn title_before_order<'a>(sentence: &'a str, lower: &str) -> Option<&'a str> {
    // "Great Is Thy Faithfulness will be the opening song" has an "is" of its own.
    let splits = lower.match_indices(" is ").map(|(at, _)| (at, 4))
        .chain(lower.match_indices(" will be ").map(|(at, _)| (at, 9)));
    let at = splits.filter(|&(at, len)| names_order(&lower[at + len..])).map(|(at, _)| at).min()?;
    let head = &sentence[..at];
    let words: Vec<&str> = head.split_whitespace().collect();
    let lead = words.first()?;
    // "It Is Well" and "What a Friend We Have in Jesus" open on a word talk opens on too:
    // said in title case they are titles, where "what we need" is talk.
    let titled = title_words(head).is_some();
    let talk = words.len() < 2
        || words.len() > TITLE_MAX_WORDS
        || head.contains(',') && !titled
        || head.bytes().any(|byte| byte.is_ascii_digit())
        || !titled && (is_any(lead, NOT_TITLE_START) || is_any(lead, NOT_NAMES))
        // "The Lord is our song" names no title.
        || words.iter().all(|word| is_any(word, NOT_NAMES))
        || is_any(lead, GREETINGS)
        || is_any(lead, &["my", "your", "his", "her", "their", "our", "a", "an"])
        || words.iter().any(|word| is_any(word, &["song", "songs", "hymn", "hymns"]))
        || names_no_song_part(head);
    (!talk).then_some(head)
}

/// Whether `order` (lowercase) is "our next song" or "the closing hymn for this morning".
fn names_order(order: &str) -> bool {
    let order: Vec<&str> = order.split_whitespace().collect();
    let Some(song) = order.iter().position(|word| is_any(word, &["song", "hymn"])) else {
        return false;
    };
    order.first().is_some_and(|first| is_any(first, &["our", "the"]))
        && (1..=3).contains(&song)
        && order[1..song].iter().all(|word| is_any(word, ORDER_WORDS))
        && order[song + 1..].iter().all(|word| is_any(word, WHEN_WORDS))
}

fn capital_or_short(word: &str) -> bool {
    word.len() <= 3 || word.starts_with(char::is_uppercase)
}

/// "sing Great Is" then "Thy Faithfulness": a title that stops on a joining
/// word with no closing punctuation waits a fragment for the rest.
fn cut_short(text: &str, title: &str) -> bool {
    text.trim_end().ends_with(char::is_alphanumeric) && ends_on_joining_word(title)
}

fn ends_on_joining_word(title: &str) -> bool {
    title
        .rsplit(' ')
        .next()
        .is_some_and(|word| is_any(word, JOINING_WORDS))
}

/// The title reaches the end of a fragment with no closing punctuation, so
/// the sentence, and maybe the title, goes on in the next one.
fn runs_to_end(text: &str, title: &str) -> bool {
    let text = text.trim_end();
    text.ends_with(char::is_alphanumeric)
        && text
            .rsplit(char::is_whitespace)
            .next()
            .zip(title.rsplit(' ').next())
            .is_some_and(|(said, last)| said.eq_ignore_ascii_case(last))
}

/// Keeps a title read after a cue. One that runs to the end of the fragment,
/// like "let us sing How Great", may go on with "Thou Art", so it can't queue
/// yet: it shows as a card and the cue waits for the rest.
fn title_after_cue(
    title: String,
    after: &str,
    (capital, cued): (bool, bool),
    titles: &mut Vec<(String, bool)>,
    hold: &mut Option<PendingKind>,
    carry: &mut String,
) {
    if titles.iter().any(|(known, _)| *known == title) {
        return;
    }
    // "Amazing Grace sorry" with the fix in the next fragment: drop the marker.
    if let Some(head) = without_trailing_marker(&title) {
        titles.push((head.to_owned(), false));
        if hold.is_none() {
            *hold = Some(PendingKind::Title { capital, cued: false });
            carry.clear();
        }
        return;
    }
    // "Amazing Grace, on second thought": another title may follow, so no queue.
    if ends_on_switch(after) {
        titles.push((title, false));
        if hold.is_none() {
            *hold = Some(PendingKind::Title { capital, cued: false });
            carry.clear();
        }
        return;
    }
    // "Amazing Grace, sorry": the fix is coming, so this one can't queue.
    if after.contains([',', '.', '!', '?', ';']) && ends_on_correction(after) {
        titles.push((title, false));
        if hold.is_none() {
            *hold = Some(PendingKind::Title { capital, cued });
            carry.clear();
        }
        return;
    }
    // "Amazing Grace, um,": another title may follow, so it is a card for now.
    if let Some(hedged) = after.find(title.as_str()).and_then(|at| {
        aside_after(&after[at + title.len()..])
    }) {
        titles.push((title.clone(), false));
        if hold.is_none() {
            *hold = Some(PendingKind::Aside { capital, cued, hedged });
            carry.clone_from(&title);
        }
        return;
    }
    // "Amazing Grace," waits like "Hymn 72," does: the next fragment may refuse it.
    let tail = after.find(title.as_str()).map_or("", |at| &after[at + title.len()..]);
    if hold.is_none() && (tail.trim_end().ends_with(',') || unfinished(&tokenize(tail))) {
        titles.push((title.clone(), false));
        *hold = Some(PendingKind::Comma { capital, cued });
        carry.clone_from(&title);
        return;
    }
    let cut = cut_short(after, &title);
    if (cut || runs_to_end(after, &title)) && hold.is_none() {
        *hold = Some(PendingKind::Title { capital, cued });
        carry.clone_from(&title);
        if !cut {
            titles.push((title, false));
        }
    } else {
        // "Amazing Grace, um, Blessed Assurance" may name either, so no queue.
        // A dash after it joins a second title the same way.
        let doubted = after.find(title.as_str()).is_some_and(|at| {
            let tail = &after[at + title.len()..];
            doubts_title(tail) || tail.trim_start().starts_with(['-', '–', '—'])
        });
        // A comma or a word of address inside it ("Amazing Grace, Ghana", "Amazing
        // Grace my friends Blessed Assurance") is a guess at where the title ends.
        let crossed = crosses_aside(after, &title);
        // "Amazing Grace, we won't sing it today" and "Amazing Grace, later" take it back.
        // Read only for a cued title, since an uncued one is a card either way.
        let refused = || {
            let from = after.find(title.as_str()).unwrap_or(0);
            title_refused(tail) || time_follows(&after[from..], title.split_whitespace().count())
        };
        let cued = cued && !doubted && !crossed && !refused();
        titles.push((title, cued));
    }
}

/// Whether the words of `title`, as said in `after`, have a comma before a short
/// tail or a word of address between them.
fn crosses_aside(after: &str, title: &str) -> bool {
    let strip = |raw: &str| raw.trim_matches(|ch: char| !word_char(ch)).to_owned();
    let count = title.split(' ').count();
    let first = title.split(' ').next().unwrap_or("");
    let raws = after.split_whitespace().skip_while(|raw| strip(raw) != first).take(count);
    // Up to two words after a comma read as a second title. A longer tail is a
    // subtitle: "Amazing Grace, My Chains Are Gone".
    raws.enumerate().any(|(at, raw)| {
        let inside = at + 1 < count;
        inside && (count - at - 1 <= 2 && raw.ends_with(',') || at > 0 && addresses(&strip(raw)))
    })
}

/// `rest` without the fillers, hedges and words of address it opens with, and
/// whether one of them hedges, and how many there were.
fn skip_asides(mut rest: &str) -> (&str, bool, usize) {
    let (mut hedged, mut count) = (false, 0);
    while let Some(word) = rest.split(|ch: char| !word_char(ch)).find(|word| !word.is_empty()) {
        if !(is_any(word, FILLER) || is_any(word, TITLE_HEDGES) || addresses(word)) {
            break;
        }
        hedged |= is_any(word, TITLE_HEDGES);
        count += 1;
        let at = rest.find(word).unwrap_or(0) + word.len();
        rest = rest[at..].trim_start_matches(|ch: char| !word_char(ch));
    }
    (rest, hedged, count)
}

/// Whether `rest`, said after a title, is only fillers, hedges and words of
/// address with at least one of them. Gives whether one of them hedges.
fn aside_after(rest: &str) -> Option<bool> {
    let (left, hedged, count) = skip_asides(rest);
    // "Amazing Grace, church." ends the sentence, so nothing is left to wait for.
    let closed = rest.trim_end().ends_with(['.', '!', '?']);
    (left.trim().is_empty() && count > 0 && (hedged || !closed || count > 1)).then_some(hedged)
}

/// Whether a fragment after a title opens with a hedge, or a filler and then
/// another title, so the title before it can't queue.
fn hedges_title(text: &str) -> bool {
    let first = text.split(|ch: char| !word_char(ch)).find(|word| !word.is_empty());
    first.is_some_and(|word| {
        is_any(word, TITLE_HEDGES)
            || (is_any(word, FILLER) || addresses(word)) && doubts_title(text)
    })
}

/// Whether what follows a title puts it in doubt: a hedge like "possibly", or
/// a second title with at most a few words between that explain nothing, as
/// in "Amazing Grace, um, Blessed Assurance". Capitals right after the title
/// are a name or the first line ("Pastor Mensah will lead", "O Lord My God"),
/// so only a gap before them casts doubt. A full stop ends the look.
fn doubts_title(rest: &str) -> bool {
    let mut others = 0;
    let mut gap: Vec<String> = Vec::new();
    let mut capitals = 0;
    let mut seen_capital = false;
    let mut words = rest.split_whitespace().take(6).peekable();
    while let Some(word) = words.next() {
        let bare = word.trim_matches(|ch: char| !word_char(ch));
        if !bare.is_empty() {
            if is_any(bare, TITLE_HEDGES) {
                return true;
            }
            // "by John Newton" names the author, where "by the way" is an aside.
            let author = is_any(bare, &["by"])
                && words.peek().is_some_and(|next| next.starts_with(char::is_uppercase));
            // "now Brother Kofi will lead" starts a new sentence, so no second
            // title. A word of address is an aside between two titles instead.
            if author
                || !addresses(bare)
                    && (is_any(bare, NOT_GOING_ON) || is_any(bare, SENTENCE_STARTS))
            {
                return false;
            }
            if bare.starts_with(char::is_uppercase) && !addresses(bare) {
                seen_capital = true;
                capitals += 1;
                if capitals == 2 && !gap.is_empty() {
                    return !explained_gap(&tokenize(&gap.join(" ")), false);
                }
            } else {
                capitals = 0;
                if !seen_capital {
                    gap.push(bare.to_lowercase());
                }
                others += 1;
                if others > 3 {
                    return false;
                }
            }
        }
        if word.ends_with(['.', '!', '?', ';']) {
            return false;
        }
    }
    false
}

/// Whether a fragment finishes the title `carry` left open at the end of the
/// last one: `Some(true)` for "Thou Art" after "How Great", `Some(false)` for
/// "together.", "let us pray", a line of lyrics or the title said again, and
/// `None` when it can't tell. After "Holy", a lowercase "holy holy" may be the
/// rest of the title or a lyric, so "Holy" mustn't queue on its own.
fn continues_title(carry: &str, text: &str) -> Option<bool> {
    let clause = text
        .split(['.', ',', '!', '?', ';'])
        .next()
        .unwrap_or_default();
    let words: Vec<&str> = clause
        .split_whitespace()
        .filter(|word| !is_any(word, FILLER))
        .collect();
    let Some(first) = words.first() else {
        return Some(false);
    };
    let capital = |word: &str| word.chars().next().is_some_and(char::is_uppercase);
    // "3 times" counts the title's verses, so the title was whole.
    if first.starts_with(|ch: char| ch.is_ascii_digit())
        || words.join(" ").eq_ignore_ascii_case(carry)
        || words.iter().all(|word| is_any(word, TITLE_TRAILING_FILLER))
        || is_any(first, NOT_TITLE_START)
        || is_any(first, NOT_GOING_ON)
        || is_any(first, SENTENCE_STARTS)
        || first.eq_ignore_ascii_case("instead")
    {
        return Some(false);
    }
    let open = ends_on_joining_word(carry);
    let carried = carry.split(' ').count();
    // "What A" can only go on, however long the rest: "Friend We Have In Jesus".
    if open && capital(carry) {
        return Some(true);
    }
    // A whole capitalised title then a line of lyrics: "How Great Thou Art"
    // then "O Lord my God, when I in awesome wonder".
    if capital(carry) && carried > 2 && starts_a_lyric_line(text) {
        return Some(false);
    }
    // Lowercase gives no clue where a title ends, so only a word or two can
    // finish one: "how great" then "thou art", not "how sweet the sound". A
    // single capitalised word, as in "Holy" then "Spirit You Are Welcome Here",
    // can take a whole title, but if it overflows, "Holy" can't be sure.
    let room = match (capital(carry), carried) {
        (false, _) => 2,
        (true, 1) => PENDING_TITLE_MAX_WORDS - 1,
        (true, _) => 4,
    };
    if words.len() > room {
        return if capital(carry) && carried == 1 { None } else { Some(false) };
    }
    if !capital(carry) || open {
        return Some(true);
    }
    if !capital(first) {
        return None;
    }
    // A title heard in capitals goes on in capitals: "We Have in Jesus", not
    // "Jesus is mine" or "Somebody shout Amen".
    Some(words.iter().all(|word| capital_or_short(word)))
}

/// Second thoughts and deferrals only a song takes back. The plain refusals ("actually no",
/// "maybe not", "never mind") live in the parser's list, which verses honour too. A bare "maybe"
/// or "I think" after a verse is often an aside, and "later" there is read as a deferral, so
/// these stay here. A new one is tested by the grid in the tests.
const TAKE_BACKS: &[&[&str]] = &[
    &["maybe", "later"],
    &["perhaps", "later"],
    &["maybe"],
    &["perhaps"],
    &["later"],
    &["i", "think"],
    &["if", "time", "permits"],
    &["if", "we", "have", "time"],
    &["if", "there's", "time"],
];

/// The words a take-back or switch can open with, to skip the phrase search
/// on every other word.
const HEDGE_FIRST: &[&str] = &[
    "maybe", "perhaps", "nope", "later", "or", "actually", "i", "if", "after", "not", "but", "on",
];

/// "Or maybe" and "on second thought" open another song.
const SWITCHES: &[&[&str]] = &[&["on", "second", "thought"], &["or", "maybe"], &["or", "perhaps"]];

/// What can trail a take-back without naming a song: "maybe not now, later".
const HEDGE_TAIL: &[&str] = &["now", "today", "later", "then", "yet", "though"];

/// Every take-back as said aloud, plus the bare "no", for the grid tests.
#[cfg(test)]
fn hedge_texts() -> Vec<String> {
    let mut all: Vec<String> = TAKE_BACKS.iter().map(|phrase| phrase.join(" ")).collect();
    all.extend(crate::direct::parser::refusal_texts());
    all.extend(["no".to_owned(), "on second thought".to_owned()]);
    all
}

/// The longest phrase that `tokens` opens with, so "not just now" wins over "not".
fn phrase_len(tokens: &[Token<'_>], phrases: &[&[&str]]) -> usize {
    phrases
        .iter()
        .filter(|phrase| {
            tokens
                .get(..phrase.len())
                .is_some_and(|run| run.iter().zip(phrase.iter()).all(|(t, word)| t.is_word(word)))
        })
        .map(|phrase| phrase.len())
        .max()
        .unwrap_or(0)
}

/// Whether `token` is a pause: a comma, full stop or dash.
fn is_pause(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash)
}

/// Whether a hedge follows `tokens[end]` after only pauses and fillers, so the
/// hymn number before it is called off: "hymn 100, maybe", "hymn 2, wait, no".
fn hedge_follows(tokens: &[Token<'_>], end: usize) -> bool {
    let rest = tokens.get(end..).unwrap_or_default();
    // "Actually no" is a hedge of its own, so look before skipping "actually".
    let plain = rest.iter().take_while(|t| is_pause(t) || t.is_any(FILLER)).count();
    if rest[plain..].first().is_some_and(|token| token.is_word("later"))
        && later_other_talk(&rest[plain..])
    {
        return false;
    }
    // "hold on" or "not yet" calls it off. A "wait" or "no" may lead into a fix ("hymn 2, no,
    // wait, 3"), which the rest of this reads.
    let leads = rest[plain..].first().is_some_and(|token| {
        token.is_any(&["wait", "no", "nope", "sorry", "actually", "oh", "okay", "ok"])
    });
    if hedge_len(&rest[plain..]) > 0 || !leads && puts_off(&rest[plain..]) == Some(PutOff::Wait) {
        return true;
    }
    let skip = rest
        .iter()
        .take_while(|token| {
            is_pause(token) || token.is_any(FILLER) || token.is_any(&["wait", "actually", "oh"])
        })
        .count();
    let rest = &rest[skip..];
    // A bare "no" that ends the thought; "no one came" is talk. After a pause it
    // is a hedge unless a number or another correction word follows.
    // A "no" and a comma that end the text go on ("hymn 23, no," / "sorry, 32"), so the call
    // is held as a card for the next fragment to decide.
    let open_no = rest.len() == 2 && rest[1].kind == Kind::Comma;
    let bare_no = rest.first().is_some_and(|token| token.is_word("no"))
        && !open_no
        && rest.get(1).is_none_or(is_pause)
        && {
            let next = 1 + rest[1..].iter().take_while(|t| is_pause(t)).count();
            rest.get(next).is_none_or(|token| {
                !token.is_any(&["wait", "actually", "oh"])
                    && !token.is_any(FILLER)
                    && hymn_value(rest, next).is_none()
            })
        };
    hedge_len(rest) > 0 || bare_no
}

/// How many tokens a hedge takes at the start of `tokens`, or 0.
fn hedge_len(tokens: &[Token<'_>]) -> usize {
    take_back_len(tokens).max(phrase_len(tokens, SWITCHES))
}

/// How many tokens a take-back takes at the start of `tokens`, or 0.
fn take_back_len(tokens: &[Token<'_>]) -> usize {
    phrase_len(tokens, TAKE_BACKS).max(take_back_phrase_len(tokens))
}

/// Whether the cue at byte `start` is part of a statement said after a refusal: "never mind, the
/// choir will sing first" names no song. An order right after it ("never mind, let's sing X",
/// "no be am, make we sing X") is a new call and still counts.
fn states_after_refusal(tokens: &[Token<'_>], start: usize, after_call: bool) -> bool {
    let cue = tokens.partition_point(|token| token.start < start);
    let refusal = (0..cue).rev().find_map(|at| {
        let len = take_back_phrase_len(&tokens[at..]);
        (len > 0 && at + len <= cue).then_some((at, at + len))
    });
    // A refusal in an earlier sentence is done with: "Never mind. Our next song is Amazing Grace."
    // One that opens the text with no call just made has none to take back:
    // "Forget it, the choir will sing Way Maker" says what is sung now.
    let Some((start, end)) = refusal else { return false };
    let opens = tokens[..start].iter().all(|token| {
        !matches!(token.kind, Kind::Word(_)) || token.is_any(FILLER) || token.is_any(ADDRESS_WORDS)
    });
    if opens && !after_call {
        return false;
    }
    let said = &tokens[end..cue];
    !said.iter().any(|token| token.kind == Kind::Stop)
        && said.iter().any(|token| {
            matches!(token.kind, Kind::Word(_))
                && !token.is_any(FILLER)
                && !token.is_any(ADDRESS_WORDS)
                && !token.is_any(&[
                    "make", "we", "una", "let", "let's", "us", "please", "abeg", "now", "so", "and",
                    "then", "okay", "ok",
                ])
        })
}

/// Whether a take-back that nothing but filler and more hedges follows ends
/// `text`, as in "let's sing hymn 2, maybe not". The call it follows is off.
fn ends_on_take_back(text: &str) -> bool {
    let tokens = tokenize(text);
    let filler = |token: &Token<'_>| is_pause(token) || token.is_any(HEDGE_TAIL);
    (0..tokens.len()).any(|at| {
        let back = take_back_len(&tokens[at..]);
        if back > 0 {
            let mut next = at + back;
            while next < tokens.len() {
                let more = take_back_len(&tokens[next..]);
                if more > 0 {
                    next += more;
                } else if filler(&tokens[next]) {
                    next += 1;
                } else {
                    return false;
                }
            }
            return true;
        }
        // "On second thought, no" says no after its pause.
        let switch = phrase_len(&tokens[at..], &SWITCHES[..1]);
        let rest = &tokens[at + switch..];
        let said = rest.iter().take_while(|token| token.kind == Kind::Comma).count();
        switch > 0
            && rest.get(said).is_some_and(|token| token.is_any(&["no", "not"]))
            && rest[said + 1..].iter().all(filler)
    })
}

/// Where the hymn number is in "not this one, 73", which takes the held call back and names
/// the right one. The number comes straight after the comma, as a digit or number word other
/// than "one", and ends the clause: "number 3 now" and "73 people came" name nothing.
fn not_this_one_then(tokens: &[Token<'_>]) -> Option<usize> {
    let [not, this, one, comma, ..] = tokens else { return None };
    let at = 4 + usize::from(tokens.get(4).is_some_and(|word| word.is_any(&["hymn", "number"])));
    // A lone 1 or "one" is "the one", not a hymn.
    let (_, end) = hymn_value(tokens, at).filter(|&(number, _)| number != 1)?;
    let closed = tokens[end..].iter().all(|token| {
        matches!(token.kind, Kind::Stop | Kind::Comma) || token.is_any(&["please"])
            || token.is_any(ADDRESS_WORDS)
    });
    let points = not.is_word("not") && this.is_any(&["this", "that"]) && one.is_word("one");
    (points && comma.kind == Kind::Comma && closed).then_some(at)
}

/// Whether a spelled number is left open on "and" ("four hundred and"), which is no 400 yet:
/// the next fragment finishes it, up to the same 20 s a pending number lasts.
fn open_and(state: &PendingHymn) -> bool {
    matches!(state.kind, PendingKind::Open(_)) && ends_on(&state.snippet, "and")
}

/// Whether `text` ends on "on second thought", so what it names is not final.
fn ends_on_switch(text: &str) -> bool {
    let tokens = tokenize(text);
    let end = tokens.iter().rposition(|t| !is_pause(t)).map_or(0, |last| last + 1);
    end >= 3 && phrase_len(&tokens[end - 3..end], &SWITCHES[..1]) == 3
}

/// `title` without a correction marker that ends it, or `None`.
fn without_trailing_marker(title: &str) -> Option<&str> {
    let tokens = tokenize(title);
    (1..tokens.len())
        .rev()
        .take(6)
        .find(|&at| {
            let run = marker_run_with(&tokens, at, Bare::AtEnd);
            run > 0 && at + run >= tokens.len()
        })
        .map(|at| title[..tokens[at].start].trim_end())
}

/// Whether `text` opens with a take-back, so a number held from the last
/// fragment was called off.
fn opens_with_take_back(text: &str) -> bool {
    let tokens = tokenize(text);
    let skip = tokens.iter().take_while(|token| is_pause(token)).count();
    hedge_len(&tokens[skip..]) > 0
}

/// `text` with the correction it opens with cut off ("no sorry, X" gives "X"), or
/// `None` when it doesn't open with one. "No" and "wait" only count when a pause or
/// another correction word follows, and "not" only before "that" or "this".
fn strip_correction(text: &str) -> Option<(&str, bool)> {
    let tokens = tokenize(text);
    let end = correction_end(&tokens)?;
    Some((tokens.get(end.taken).map_or("", |token| &text[token.start..]), end.took_back))
}

/// How many tokens of `tokens` a correction at its start takes, or `None`, and
/// whether it took the song back ("maybe not now").
fn correction_end(tokens: &[Token<'_>]) -> Option<CorrectionEnd> {
    let pause = |at: usize| tokens.get(at).is_none_or(is_pause);
    let is_next = |at: usize, words: &[&str]| tokens.get(at).is_some_and(|t| t.is_any(words));
    let mut at = 0;
    let mut said = false;
    let mut back = false;
    let mut switched = false;
    while let Some(token) = tokens.get(at) {
        let hedge = hedge_len(&tokens[at..]);
        back |= take_back_len(&tokens[at..]) > 0;
        switched |= phrase_len(&tokens[at..], SWITCHES) > 0 && token.is_word("on");
        let phrase = correction_phrase_len(tokens, at);
        // "hmm, maybe not": the pause is part of the hedge.
        let comma = usize::from(tokens.get(at + 1).is_some_and(|t| t.kind == Kind::Comma));
        let after_pause = token.is_any(FILLER)
            && tokens.get(at + 1 + comma..).is_some_and(|rest| hedge_len(rest) > 0);
        let run = marker_run(tokens, at);
        let take = if is_pause(token) {
            usize::from(said)
        } else if hedge > 0 {
            hedge
        } else if run > 0 {
            run
        } else if phrase > 0 {
            phrase
        } else if after_pause || token.is_any(CORRECTION_WORDS) {
            1
        } else if token.is_word("i") && is_next(at + 1, &["mean", "meant"]) {
            2
        } else if token.is_any(&["no", "wait", "actually"])
            && (said
                || pause(at + 1)
                || is_next(at + 1, &["no", "not", "wait", "actually"])
                || is_next(at + 1, CORRECTION_WORDS))
            || token.is_word("not") && (said || is_next(at + 1, &["that", "this"]))
        {
            1
        } else if said
            && token.is_any(&["that", "this"])
            && tokens.get(at + 1).is_some_and(|t| t.is_word("one"))
        {
            2
        // "my bad, it's Blessed Assurance": the "it's" is not part of the title.
        // A capital "It's" or "It Is" starts the title, as in "It Is Well".
        } else if said && token.is_any(&["it's", "it’s", "its"]) && lowercase(token) {
            1
        } else if said && token.is_word("it") && is_next(at + 1, &["is"]) && lowercase(token) {
            2
        } else {
            0
        };
        if take == 0 {
            break;
        }
        // "On second thought, no" takes the song back.
        back |= switched && token.is_any(&["no", "not"]);
        said = said || !is_pause(token);
        at += take;
    }
    // "Maybe not now, later" is all one take-back.
    if back
        && tokens[at..]
            .iter()
            .all(|token| is_pause(token) || token.is_any(HEDGE_TAIL))
    {
        at = tokens.len();
    }
    said.then_some(CorrectionEnd { taken: at, took_back: back })
}

/// Whether a word token is written in lower case.
fn lowercase(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(word) if word.starts_with(char::is_lowercase))
}

/// Where a correction at the start of some tokens ends.
struct CorrectionEnd {
    taken: usize,
    /// A take-back was said, so words after it name no song on their own.
    took_back: bool,
}

/// What follows a title and a spoken correction, as in "Amazing Grace, sorry,
/// Blessed Assurance": the new title replaces the old one. Each correction is
/// read from the tokens already made, so a long chain costs one pass. The flag
/// is true when a take-back ("maybe not") ends it, and then the text is only
/// what came before the take-back.
fn after_title_correction(after: &str) -> (&str, bool, bool) {
    let tokens = tokenize(after);
    let mut from = 0;
    let mut at = 1;
    // Where the words before `at` end, past the pauses that lead into it.
    let before = |at: usize| {
        let mut end = at;
        while end > 0 && is_pause(&tokens[end - 1]) {
            end -= 1;
        }
        tokens.get(end).map_or(after.len(), |token| token.start)
    };
    while at < tokens.len() {
        // "maybe not" and "on second thought" need no comma before them, when
        // said in lower case: "Amazing Grace maybe", where "Maybe" can be a title.
        let loose = tokens[at].is_any(HEDGE_FIRST)
            && (hedge_len(&tokens[at..]) > 0
                && after[tokens[at].start..].starts_with(char::is_lowercase)
                || phrase_len(&tokens[at..], &SWITCHES[..1]) > 0);
        if loose || is_pause(&tokens[at - 1]) {
            if let Some(end) = correction_end(&tokens[at..]) {
                let next = at + end.taken;
                // Words after a take-back name no song on their own.
                if end.took_back {
                    let start =
                        tokens.get(from).filter(|_| from > 0).map_or(0, |token| token.start);
                    return (&after[start..before(at).max(start)], true, false);
                }
                // A correction with nothing after it leaves the title alone.
                if next < tokens.len() {
                    from = next;
                    at = next + 1;
                    continue;
                }
            }
        }
        at += 1;
    }
    let rest = tokens.get(from).filter(|_| from > 0).map_or(after, |token| &after[token.start..]);
    (rest, false, from > 0)
}

/// How much of the text after a cue is read for a title and what follows it. A
/// title is a few words, so the rest of a long fragment never changes the answer.
fn title_window(after: &str) -> &str {
    const WINDOW: usize = 320;
    if after.len() <= WINDOW {
        return after;
    }
    let mut end = WINDOW;
    while !after.is_char_boundary(end) {
        end -= 1;
    }
    let lead = after.len() - after.trim_start().len();
    let cut = after[lead..end].rfind(char::is_whitespace).map_or(end, |at| lead + at);
    &after[..cut]
}

/// A fragment that opens a line of lyrics rather than the rest of a title: a
/// comma with more after it, or longer than a title can be.
fn starts_a_lyric_line(text: &str) -> bool {
    text.split_once(',').is_some_and(|(_, rest)| !rest.trim().is_empty())
        || text.split_whitespace().count() > TITLE_MAX_WORDS
}

/// "10,000": digits grouped by commas name a title, where "3" or "45" is a
/// count or a hymn number.
fn is_grouped_number(word: &str) -> bool {
    let mut groups = word.split(',');
    groups.next().is_some_and(|head| {
        (1..=3).contains(&head.len()) && head.bytes().all(|byte| byte.is_ascii_digit())
    }) && word.contains(',')
        && groups.all(|group| group.len() == 3 && group.bytes().all(|byte| byte.is_ascii_digit()))
}

fn checked_title(words: &[&str]) -> Option<String> {
    let lead = usize::from(words.len() > 1 && is_grouped_number(words[0]));
    if words[lead..]
        .iter()
        .any(|word| word.bytes().any(|byte| byte.is_ascii_digit()))
        || words.iter().all(|word| parse_spoken_number(word).is_some())
    {
        return None;
    }
    if is_refusal_words(words) {
        return None;
    }
    let title = words.join(" ");
    (title.chars().take(4).count() == 4).then_some(title)
}

/// Whether a lowercase plural noun comes at `end`, as in "3 deacons".
fn plural_after(tokens: &[Token<'_>], end: usize, text: &str) -> bool {
    tokens.get(end).is_some_and(|token| match token.kind {
        Kind::Word(word) => {
            text[token.start..].starts_with(char::is_lowercase)
                && !token.is_any(NUMBER_TAIL)
                // "let's" and "that's" are not plurals.
                && !word.contains(['\'', '’'])
                && (is_any(word, IRREGULAR_PLURALS)
                    || word.len() > 3 && word.ends_with('s') && !word.ends_with("ss"))
        }
        _ => false,
    })
}

/// Whether the held number, one token at the start of `tokens`, counts
/// something: "2 minutes long", "2 times" or "3 people". A hymn number
/// released by the next fragment gets the same check as one said in one,
/// where a plural noun only counts when the number was not called.
fn counts_something(tokens: &[Token<'_>], text: &str, called: bool) -> bool {
    // "2 verses of" counts, whatever was said before.
    let of_verses = tokens.get(1).is_some_and(|token| {
        token.is_any(&["verse", "verses", "stanza", "stanzas", "chorus", "choruses"])
    }) && tokens.get(2).is_some_and(|token| token.is_word("of"));
    // "children, please rise" after a call is the congregation being addressed.
    let address = called && tokens.get(2).is_some_and(|token| token.kind == Kind::Comma);
    // "9 of 10" counts a series, where "9 of the Sankey" names a hymn book.
    let of_a_number = tokens.get(1).is_some_and(|token| token.is_word("of"))
        && tokens.get(2).is_some_and(Token::is_number);
    of_a_number
        || of_verses
        || tells_time(tokens, 1)
        || !calls_the_room(tokens, 1)
        && (!address && counted_noun(tokens, 1) || !called && plural_after(tokens, 1, text))
}

/// The hymn number right after a cue. "Turn to him 2 things" is a sermon, so
/// after a word that only sounds like "hymn" the number has to stand alone.
fn number_after_cue(tail: &[Token], text: &str, homophone: bool, called: bool) -> Option<i32> {
    if homophone {
        return read_pending_number(tail, text);
    }
    let (number, end) = hymn_number_at(tail, text)?;
    let talk = tail.get(end).is_some_and(|token| token.is_any(TALK_AFTER_NUMBER));
    // "open your hymnals to 2 Corinthians" is a book.
    let book = tail[..end].last().is_some_and(|token| names_a_book(&text[token.start..]));
    // "the hymn 3 deacons will come" counts people, where a call word before
    // the hymn word makes it a call.
    let count = !called && plural_after(tail, end, text);
    (!talk && !book && !count).then_some(number)
}

/// A hymn word with `before` in front of it: a number now, a hold for one
/// in the next fragment, or nothing.
fn hymn_word(
    before: &str,
    (text, tail): (&str, &[Token]),
    (homophone, book, books): (bool, bool, bool),
    (numbers, joined): (&mut Vec<i32>, &mut Vec<i32>),
    (hold, carry): (&mut Option<PendingKind>, &mut String),
) {
    // "last week we sang hymn 220" is about another service, and
    // "my favourite hymn is 245" talks about one.
    let favourite = |word: &str| is_any(word, &["favourite", "favorite"]);
    // Only the clause the hymn word is in: "it was time, sing hymn 72" is a call.
    let order = order_after_comma(before);
    let said = order.as_deref().unwrap_or_else(|| last_sentence(before));
    if last_words(said, 4).any(|word| is_any(word, SUNG)) || last_words(before, 1).any(favourite)
    {
        return;
    }
    // "not hymn ten, it's hymn eleven" takes the number back, and so does a hymn
    // said "instead of" or "rather than" another.
    let mut last = last_words(before, 2);
    let (now, earlier) = (last.next().unwrap_or_default(), last.next().unwrap_or_default());
    if now.eq_ignore_ascii_case("not")
        || now.eq_ignore_ascii_case("of") && earlier.eq_ignore_ascii_case("instead")
        || now.eq_ignore_ascii_case("than") && earlier.eq_ignore_ascii_case("rather")
    {
        return;
    }
    let called = last_words(before, 6).any(|word| is_any(word, CALL_WORDS));
    if let Some(number) = number_after_cue(tail, text, homophone, called) {
        let end = hymn_number_at(tail, text).map(|(_, end)| end);
        // "Hymn 72, not 72, 73" takes 72 back and names 73.
        let number = end
            .and_then(|end| hymn_value(&tail[end..], retracts(&tail[end..], number)?))
            .map_or(number, |(other, _)| other);
        let end = end.unwrap_or(0);
        // "Hymn 45 verse 3 says it so well" quotes the hymn. A card keeps it one press away.
        if opens_in_hymn(before) || quotes_a_verse(&tail[end..]) && (!called || only_supposed(before)) {
            joined.push(number);
            return;
        }
        // "hymn 120, let me check, hymn 121": the first was only a thought.
        if !homophone && !numbers.is_empty() && !numbers.contains(&number) && unconnected(before) {
            numbers.clear();
            joined.clear();
        }
        if !numbers.contains(&number) {
            numbers.push(number);
        }
        if !homophone {
            let mut later = later_numbers(tail, text, end, number).0;
            // "Hymn 300, and 20" is the one number 320, so 20 is no second hymn.
            let sum = end.checked_sub(1).map_or(number, |at| with_and_tens(tail, at, number).0);
            later.retain(|&other| other != sum - number);
            joined.extend(later);
        }
    } else if let Some((number, page)) = number_before_hymn_books(before, tail, book)
        .or_else(|| Some((number_after_frame(tail, text, called).filter(|_| !homophone)?, false)))
    {
        // "Hymn 12 on page 250 in your hymnals" already has its number.
        let known = page && !(numbers.is_empty() && joined.is_empty());
        let found = if page { joined } else { numbers };
        if !known && !found.contains(&number) {
            found.push(number);
        }
    } else if let Some((number, _)) = hymn_number_from(tail, text, 0).filter(|&(_, end)| {
        // "Hymn 72, hold on." is put off: a card, where a take-back shows nothing.
        hedge_follows(tail, end) && puts_off(&tail[end..]) == Some(PutOff::Wait)
    }) {
        joined.push(number);
    } else if !hymn_is_talked_of(before)
        && !call_to_sing(before, "").1
        && !points_back(before, "", true)
        && !talks_about(before, called)
        && calls_for_number(tail)
        && (!books || opens_the_books(before))
    {
        // "that old hymn." waits for nothing.
        *hold = Some(hymn_hold(before, hold.as_ref()));
        carry.clear();
    }
}

/// Whether the words after a hymn number tell what it or one of its verses says: "verse 3
/// says" or ", it says". "Hymn 200, the one that says" names the hymn and quotes nothing.
fn quotes_a_verse(after: &[Token<'_>]) -> bool {
    const SAYS: &[&str] = &["says", "said", "tells", "talks", "speaks", "reminds"];
    let mut at = after.iter().take_while(|token| token.kind == Kind::Comma).count();
    let is = |at: usize, words: &[&str]| after.get(at).is_some_and(|token| token.is_any(words));
    let verse = is(at, &["verse", "stanza"]) && after.get(at + 1).is_some_and(Token::is_number);
    if verse {
        at += 2;
        if is(at, SAYS) || is(at, &["is", "was", "has"]) {
            return true;
        }
        at += usize::from(after.get(at).is_some_and(|token| token.kind == Kind::Comma));
    }
    at += usize::from(is(at, &["and", "where", "as"]));
    if is(at, &["the"]) {
        at += 1;
        is(at, &["writer", "author", "hymn", "hymnist", "songwriter", "composer", "poet"])
            && is(at + 1, SAYS)
    } else {
        is(at, &["it", "he", "she", "they"]) && (is(at + 1, SAYS) || is(at + 1, &["say"]))
    }
}

/// Whether `before` opens its sentence with "in", so "In hymn 200 the writer says" is talk.
fn opens_in_hymn(before: &str) -> bool {
    let mut words = last_words(last_sentence(before), 4);
    words.next().is_some_and(|word| is_any(word, &["in"]))
        && words.all(|word| word.is_empty() || is_any(word, &["and", "now", "as", "like", "but", "so"]))
}

/// Whether "if you turn to" or "when you open to" ends `before`, which asks nobody to turn.
fn only_supposed(before: &str) -> bool {
    let said = last_sentence(before).to_ascii_lowercase();
    said.contains("if you ") || said.contains("when you ")
}

/// "Song number 145." or "Song 145." in a clause of its own, as a call names a hymn by its
/// number. The flag says the room was called too, as in "Take your song books, song number
/// 145." or "Song number 145, let's stand." With no call, or under 10, the number may be a place
/// on a list, so it is a card.
fn song_number(before: &str, tail: &[Token<'_>], text: &str) -> Option<(i32, bool)> {
    const LEADS: &[&str] = &[
        "please", "now", "okay", "ok", "alright", "and", "so", "then", "let", "let's", "let’s",
        "us", "we", "we'll", "we’ll", "will", "to", "do", "have", "with", "all", "everybody",
        "everyone", "church",
    ];
    const ENDS: &[&str] = &["please", "now", "today", "tonight", "together", "everyone", "everybody"];
    let labelled = tail.first()?.is_any(&["number", "no"]);
    if !labelled && !tail[0].is_number() {
        return None;
    }
    let (number, end) = hymn_number_at(tail, text)?;
    let clause = before.rsplit(['.', '?', '!', ',', ';', ':']).next().unwrap_or_default();
    let plain = clause.split_whitespace().all(|word| is_any(word, LEADS) || is_any(word, CALL_WORDS));
    let rest = &tail[end..];
    let stops = |token: &Token<'_>| matches!(token.kind, Kind::Stop | Kind::Comma);
    let ends = rest.iter().take_while(|token| !stops(token)).all(|token| token.is_any(ENDS))
        || rest.first().is_some_and(|token| leads_in(&text[token.start..]));
    let listed = rest.first().is_some_and(|token| token.kind == Kind::Comma) && number_follows(&rest[1..]);
    if !plain || !ends || listed || !labelled && number < 10 {
        return None;
    }
    let after = rest.iter().find(|token| stops(token)).map_or("", |stop| &text[stop.start + 1..]);
    let after = after.split(['.', '?', '!']).next().unwrap_or_default();
    let called = last_words(before, 6).any(|word| is_any(word, CALL_WORDS)) || leads_in(after);
    Some((number, called && number >= 10))
}

/// Where "not 72," ends at the start of `tail`, when it takes back the hymn `number`.
fn retracts(tail: &[Token<'_>], number: i32) -> Option<usize> {
    let skip = |from: usize| {
        let said = tail[from..].iter();
        from + said.take_while(|t| t.kind == Kind::Comma || t.is_word("number")).count()
    };
    let at = skip(0);
    if !tail.get(at)?.is_word("not") {
        return None;
    }
    let (said, after) = hymn_value(tail, at + 1)?;
    (said == number).then(|| skip(after))
}

/// The words between two numbers without the ones that finish the first call, so "hymn 300
/// first and then hymn 301" and "hymn 300 please and hymn 301" call for both.
fn past_call_words<'a, 'b>(gap: &'a [Token<'b>]) -> &'a [Token<'b>] {
    let call = |token: &&Token<'_>| {
        token.kind == Kind::Comma || token.is_any(&["first", "now", "please", "today", "tonight"])
    };
    &gap[gap.iter().take_while(call).count()..]
}

/// Whether `before` ends on a hymn number and then a few words that only
/// aside, as in "hymn 120, let me check,". A connector or a full stop does not
/// count: those say how two calls join, or that the first was complete.
fn unconnected(before: &str) -> bool {
    let tokens = tokenize(before);
    let Some(last) = tokens.iter().rposition(|token| matches!(token.kind, Kind::Number(_))) else {
        return false;
    };
    let gap = past_call_words(&tokens[last + 1..]);
    let words = gap.iter().filter(|token| matches!(token.kind, Kind::Word(_))).count();
    (1..=GAP_WORDS).contains(&words)
        && !gap.iter().any(|token| token.kind == Kind::Stop)
        && !explained_gap(gap, false)
}

/// Whether "thank God for the hymn" or "about the hymn" ends `before`.
fn talks_about(before: &str, called: bool) -> bool {
    last_words(before, 4)
        .find(|word| !is_any(word, HYMN_WORDS))
        .is_some_and(|word| is_any(word, TALK_BEFORE) || is_any(word, &["for"]) && !called)
}

/// "Number 12 in your hymn books" or "turn to 530 in the Ga hymnal": the number comes
/// first and the hymn word after it. `tail` holds at most "books", or the end of the clause
/// when the hymn word is itself a book (`book`), as in "in your hymnals." A name of up to
/// two words may stand before the hymn word. The flag says the number was a page's, which is
/// rarely the hymn's own number, so it can only be a card.
fn number_before_hymn_books(before: &str, tail: &[Token], book: bool) -> Option<(i32, bool)> {
    let ends = match tail.first() {
        None => book,
        Some(token) if token.is_any(&["book", "books"]) => true,
        Some(token) => book && (matches!(token.kind, Kind::Stop | Kind::Comma) || token.is_word("please")),
    };
    if !ends {
        return None;
    }
    let words: Vec<&str> = last_words(before, 7).collect();
    let your = words.iter().take(3).position(|word| is_any(word, &["your", "our", "the", "my"]))?;
    let name = words[..your].iter().all(|word| word.chars().all(char::is_alphabetic));
    let (within, said, lead) = (words.get(your + 1)?, words.get(your + 2)?, words.get(your + 3)?);
    let number = said
        .parse::<i32>()
        .ok()
        .or_else(|| parse_spoken_number(said))
        .filter(|number| (1..=999).contains(number))?;
    // "Turn to 530 in your hymnals", where "from 3 to 40 in our hymn books" counts.
    let turned = is_any(lead, &["to"])
        && words.get(your + 4).is_some_and(|word| is_any(word, &["turn", "go", "open", "flip"]));
    (name
        && is_any(within, &["in", "from"])
        && (is_any(lead, &["number", "no", "page", "hymn", "song"]) || turned))
        .then(|| (number, is_any(lead, &["page"])))
}

/// Words that make "hymn ... is 12" talk about something other than which hymn it is:
/// "the hymn we sang is 300 years old", "the hymn writer is 80".
const NOT_A_FRAME: &[&str] = &[
    "we", "i", "you", "he", "she", "they", "it", "that", "which", "who", "writer", "writers",
    "author", "composer", "practice", "rehearsal", "book", "books", "sheet", "sheets", "board",
    "list", "count", "number", "numbers", "sang", "sung",
];

/// "Our hymn of praise is 12" or "the hymn for the offertory will be 340": a short "of" or
/// "for" phrase, or a time of day, between the hymn word and "is" or "will be" its number.
fn number_after_frame(tail: &[Token], text: &str, called: bool) -> Option<i32> {
    if !tail.first()?.is_any(&["of", "for", "this", "today", "tonight"]) {
        return None;
    }
    let at = tail.iter().take(6).position(|token| token.is_any(&["is", "will"]))?;
    let plain = tail[..at]
        .iter()
        .all(|token| matches!(token.kind, Kind::Word(_)) && !token.is_any(NOT_A_FRAME));
    plain.then(|| number_after_cue(&tail[at..], text, false, called)).flatten()
}

/// "Him 300." said on its own is "hymn 300": it opens its sentence and the number ends it,
/// where "give him 300" and "Him 3 times" don't. A call to the room may follow a comma, as in
/// "Him 17, all stand."
fn him_alone(before: &str, from: &str) -> bool {
    let said = from.get(3..).unwrap_or_default().trim();
    let number = match said.split_once(',') {
        Some((number, rest)) if leads_in(rest) => number.trim(),
        _ => said.trim_end_matches(['.', '!']),
    };
    from.starts_with('H')
        && sentence_tail_keep_comma(before).trim().is_empty()
        && (number.parse::<i32>().is_ok_and(|n| (1..=999).contains(&n))
            || parse_spoken_number(number).is_some())
}

/// Whether "after the hymn" or "during the opening hymn" ends `before`.
fn follows_time_word(before: &str) -> bool {
    last_words(before, 4)
        .find(|word| !is_any(word, HYMN_WORDS))
        .is_some_and(|word| is_any(word, TIME_WORDS))
}

/// Whether a hymn word after `before` is talk, as in "that old hymn". "Take a hymnal" asks for
/// one, so it still waits for the number.
fn hymn_is_talked_of(before: &str) -> bool {
    let mut words = last_words(before, 3);
    let last = words.next().unwrap_or("");
    is_any(last, NOT_A_CALL)
        && !(is_any(last, &["a", "an"])
            && words.any(|word| is_any(word, &["take", "grab", "get", "pick", "bring"])))
}

/// Whether the hymn books said after `before` are being opened, so a number is coming: "Take
/// your hymn books" or "Hymnals, please". "Put away your hymn books" and "thank you for
/// holding your hymnals" call for none.
fn opens_the_books(before: &str) -> bool {
    const OPENS: &[&str] = &[
        "take", "open", "turn", "get", "grab", "pick", "bring", "find", "reach", "use", "sing",
        "singing", "let's", "let", "go",
    ];
    let said = last_sentence(before);
    let mut words = last_words(said, 6).filter(|word| !word.is_empty()).peekable();
    words.peek().is_none() || words.any(|word| is_any(word, OPENS))
}

/// Whether what follows a hymn word is only a call that still wants its
/// number, up to the next stop.
fn calls_for_number(tail: &[Token]) -> bool {
    tail.iter()
        .take_while(|token| {
            !matches!(token.kind, Kind::Stop | Kind::Comma | Kind::Colon | Kind::Dash)
        })
        .all(|token| token.kind == Kind::Other || token.is_any(CALL_TAIL))
}

/// The hymn word waits for a number. After "our opening hymn is" a title
/// can still come, so the title stays allowed.
fn hymn_hold(before: &str, hold: Option<&PendingKind>) -> PendingKind {
    let allow_title = matches!(hold, Some(PendingKind::Title { .. }))
        || before
            .split_whitespace()
            .rev()
            .take(6)
            .any(|word| is_any(word, &["take", "open", "turn", "sing", "singing"]));
    PendingKind::Number { allow_title }
}

/// A number straight after a call to sing, as in "let us sing number 245" or "let us sing
/// song number 245".
/// A bare one must stand alone, so "let's sing 2 songs" and "let's sing
/// 10,000 Reasons" aren't hymns.
fn number_after_singing(tail: &[Token], text: &str) -> Option<i32> {
    match tail.first()?.kind {
        Kind::Word(_) if tail[0].is_any(&["number", "no"]) => {
            number_after_cue(tail, text, false, true)
        }
        Kind::Word(_) if tail[0].is_word("song") && tail.get(1)?.is_any(&["number", "no"]) => {
            number_after_cue(&tail[1..], text, false, true)
        }
        Kind::Number(_)
            if !text[tail[0].start..].split_whitespace().next().is_some_and(is_grouped_number) =>
        {
            read_pending_number(tail, text)
        }
        _ => None,
    }
}

/// Whether `text` has a dash, an ellipsis or a spaced hyphen, in one pass.
fn has_pause_mark(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.iter().enumerate().any(|(at, &byte)| match byte {
        // The three marks all start with this byte.
        0xE2 => text[at..].starts_with(['—', '–', '…']),
        b'-' => at > 0 && bytes[at - 1] == b' ' && bytes.get(at + 1) == Some(&b' '),
        b'.' => bytes[at + 1..].starts_with(b".."),
        _ => false,
    })
}

/// Dashes and ellipses read as commas. A hyphen inside a word, and a full stop that ends a
/// sentence, stay as they are.
fn pauses(text: &str) -> std::borrow::Cow<'_, str> {
    let spaced = text.replace(" - ", ", ").replace("...", ",");
    let mut marked = spaced.replace(['—', '–', '…'], ",");
    while marked.contains(", ,") || marked.contains(" ,") {
        marked = marked.replace(", ,", ",").replace(" ,", ",");
    }
    if marked == text { text.into() } else { marked.into() }
}

fn snippet_window(text: &str) -> String {
    let text = text.trim();
    let end = text
        .char_indices()
        .nth(SNIPPET_MAX_CHARS)
        .map_or(text.len(), |(index, _)| index);
    text[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Spots one fragment with a fresh spotter.
    fn spot(text: &str) -> Vec<SongQuery> {
        SongSpotter::new().spot(text)
    }

    #[test]
    fn multibyte_cue_does_not_panic_and_captures() {
        // ASCII-anchored offsets must keep slicing valid past multibyte text.
        let out = spot("ñññ let's sing Amazing Grace.");
        assert_eq!(
            out,
            vec![SongQuery::Title(TitleCandidate {
                text: "Amazing Grace".to_string(),
                cued: true,
                snippet: "ñññ let's sing Amazing Grace.".to_string(),
                whole: false,
            })]
        );
    }

    #[test]
    fn a_letter_that_lowercases_to_another_length_does_not_panic() {
        // "ẞ" lowercases to the shorter "ß", so an offset found in a lowercased copy lands one
        // byte early in the sentence, here inside the "é".
        for text in [
            "ẞ Great Is Thy Faithfulnessé will be the opening song.",
            "ẞ Rock of Agesé is our opening song.",
            "ẞ Rock of Agesé, let's sing.",
        ] {
            let _ = spot(text);
        }
    }

    #[test]
    fn suppression_number_wins_over_title() {
        // "our opening hymn" is a cue and "hymn ... 86" is a number. Only the
        // number should come out, not a junk "is 86" title.
        let out = spot("our opening hymn is 86");
        assert_eq!(out.len(), 1);
        let SongQuery::HymnNumber { number, .. } = &out[0] else {
            panic!("expected HymnNumber, got {:?}", out[0]);
        };
        assert_eq!(*number, 86);
        assert!(
            !out.iter().any(|q| matches!(q, SongQuery::Title(_))),
            "no title candidate may survive when a number is present"
        );
    }

    fn numbers(text: &str) -> Vec<i32> {
        numbers_after(&mut SongSpotter::new(), text)
    }

    #[test]
    fn a_spoken_pair_after_a_hymn_word_is_one_number() {
        assert_eq!(numbers("hymn two fifty."), [250]);
        assert_eq!(numbers("we will sing MHB two thirty."), [230]);
        assert_eq!(numbers("hymn one oh five"), [105]);
        assert_eq!(numbers("hymn two fifty people"), Vec::<i32>::new());
    }

    #[test]
    fn hymnals_hymn_books_and_mhb_cue_a_number() {
        assert_eq!(numbers("turn in your hymnals to number 34"), [34]);
        assert_eq!(numbers("please open your hymn books at number seventy-seven"), [77]);
        assert_eq!(numbers("we shall sing MHB 145 together"), [145]);
    }

    fn run(steps: &[(&str, u64)]) -> Vec<Vec<SongQuery>> {
        let (mut spotter, start) = (SongSpotter::new(), Instant::now());
        steps
            .iter()
            .map(|(text, at)| spotter.spot_at(text, start + Duration::from_secs(*at)))
            .collect()
    }

    fn kinds(found: &[SongQuery]) -> Vec<(i32, bool)> {
        found
            .iter()
            .filter_map(|query| match query {
                SongQuery::HymnNumber { number, .. } => Some((*number, true)),
                SongQuery::HymnCard { number, .. } => Some((*number, false)),
                SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
            })
            .collect()
    }

    #[test]
    fn a_hedged_number_is_a_card_until_the_next_fragment_decides() {
        let got = run(&[("Hymn 120, uh,", 0), ("let us pray", 4)]);
        assert_eq!(kinds(&got[0]), [(120, false)]);
        assert_eq!(kinds(&got[1]), [(120, true)]);
        // A second number says the first was a slip, so it stays a card.
        let got = run(&[("Hymn 120, uh,", 0), ("121", 3)]);
        assert_eq!(kinds(&got[0]), [(120, false)]);
        assert!(!kinds(&got[1]).contains(&(120, true)), "{got:?}");
        // A connector keeps both.
        let got = run(&[("Hymn 120, uh,", 0), ("then hymn 121", 3)]);
        assert!(kinds(&got[1]).contains(&(120, true)), "{got:?}");
        assert!(kinds(&got[1]).contains(&(121, true)), "{got:?}");
        // A bare number with a comma and no word after it waits too, like a verse does.
        assert_eq!(kinds(&run(&[("Hymn 120,", 0)])[0]), [(120, false)]);
    }

    #[test]
    fn a_no_across_the_break_keeps_a_held_number_a_card() {
        for later in ["go sing am", "dey sing am today"] {
            let got = run(&[("Hymn 72, we no", 0), (later, 3)]);
            assert!(!kinds(&got.concat()).contains(&(72, true)), "{later}: {got:?}");
        }
        let got = run(&[("Hymn 72, uh,", 0), ("let us stand", 3)]);
        assert_eq!(kinds(&got[1]), [(72, true)], "{got:?}");
    }

    fn after_quiet(held: &[(&str, u64)], tick: u64) -> Vec<SongQuery> {
        let (mut spotter, start) = (SongSpotter::new(), Instant::now());
        for (text, at) in held {
            spotter.spot_at(text, start + Duration::from_secs(*at));
        }
        spotter.release_held(start + Duration::from_secs(tick))
    }

    #[test]
    fn a_held_number_is_released_when_time_passes_with_no_fragment() {
        for said in ["Hymn 450, church", "Hymn number four hundred and fifty", "Hymn 300",
            "Let us sing hymn 4, brothers and sisters"]
        {
            let next = run(&[(said, 0), ("let us pray", 9)]);
            assert!(after_quiet(&[(said, 0)], 5).is_empty(), "{said}");
            let late = after_quiet(&[(said, 0)], 11);
            assert_eq!(kinds(&late).iter().filter(|(_, auto)| *auto).count(), 1, "{said}");
            assert_eq!(late, next[1], "{said}");
            assert_eq!(after_quiet(&[(said, 0)], 18), late, "{said}");
            assert!(after_quiet(&[(said, 0)], 25).is_empty(), "{said}");
        }
    }

    #[test]
    fn a_held_title_is_released_when_time_passes_with_no_fragment() {
        let late = after_quiet(&[("Let's sing Amazing Grace, brothers and sisters", 0)], 11);
        assert!(late.iter().any(|q| matches!(q, SongQuery::Title(t) if t.cued)), "{late:?}");
        let said = [("Let's sing Amazing Grace, brothers and sisters", 0)];
        assert!(after_quiet(&said, 5).is_empty());
    }

    #[test]
    fn a_hymn_held_by_an_open_refusal_or_correction_is_not_released_by_time() {
        for said in ["Hymn 45, not", "Hymn 45, sorry, hymn", "Hymn 45, I mean", "Hymn 45, no,"] {
            for tick in [5, 11, 30] {
                let got = after_quiet(&[(said, 0)], tick);
                assert!(!kinds(&got).iter().any(|(_, auto)| *auto), "{said} {tick}: {got:?}");
            }
        }
    }

    #[test]
    fn a_held_hymn_is_released_by_time_once_and_not_after_a_long_gap() {
        let (mut spotter, start) = (SongSpotter::new(), Instant::now());
        spotter.spot_at("Hymn 450, church", start);
        assert_eq!(spotter.release_held(start + Duration::from_secs(11)).len(), 1);
        assert!(spotter.release_held(start + Duration::from_secs(12)).is_empty());
        assert!(after_quiet(&[("Hymn 450, church", 0)], 25).is_empty());
    }

    #[test]
    fn a_hymn_held_by_repeated_connectors_ends_a_window_after_it_began() {
        let auto = |at| kinds(&run(&[("Hymn 300, and", 0), ("and", 6), ("let us pray", at)])[2]);
        assert!(auto(9).contains(&(300, true)));
        assert!(!auto(12).contains(&(300, true)), "{:?}", auto(12));
        // A bare "and" is still open when time passes, so it stays a card.
        assert!(after_quiet(&[("Hymn 300, and", 0), ("and", 6)], 11).is_empty());
    }

    #[test]
    fn a_next_fragment_decides_a_held_number_until_it_is_too_old() {
        for (at, queued) in [(9, true), (11, true), (18, true), (25, false)] {
            let got = run(&[("Hymn 120, uh,", 0), ("let us pray", at)]);
            assert_eq!(kinds(&got[1]).contains(&(120, true)), queued, "{at}: {got:?}");
        }
    }

    #[test]
    fn a_hymn_number_in_the_past_tense_is_a_card() {
        for said in ["Hymn 72 we sang last week was beautiful", "Hymn 72 we sung last Sunday"] {
            assert_eq!(kinds(&run(&[(said, 0)])[0]), [(72, false)], "{said}");
        }
        assert!(!kinds(&run(&[("Hymn 72 was sung last Sunday", 0)])[0]).contains(&(72, true)));
        assert_eq!(kinds(&run(&[("Hymn 72 let us sing it", 0)])[0]), [(72, true)]);
    }

    #[test]
    fn titles_do_not_run_across_a_break() {
        let titles = |text: &str| -> Vec<(String, bool)> {
            spot(text)
                .into_iter()
                .filter_map(|query| match query {
                    SongQuery::Title(title) => Some((title.text, title.cued)),
                    _ => None,
                })
                .collect()
        };
        assert_eq!(
            titles("Let's sing Amazing Grace and then Blessed Assurance"),
            [("Amazing Grace".into(), true), ("Blessed Assurance".into(), false)]
        );
        for said in ["Let's sing Amazing Grace my friends Blessed Assurance.",
            "Let's sing Amazing Grace, Blessed Assurance.", "Let's sing Amazing Grace - um,",
            "Let's sing Amazing Grace — um,",
            "Let's sing Amazing Grace brethren How Great Thou Art"]
        {
            let got = titles(said);
            assert!(got.iter().all(|(_, cued)| !cued), "{said}: {got:?}");
        }
        let saints = titles("Let us sing For All the Saints.");
        assert_eq!(saints, [("For All the Saints".into(), true)]);
    }

    #[test]
    fn a_hymn_sung_last_week_is_not_cued() {
        assert_eq!(numbers("last week we sang hymn 220"), Vec::<i32>::new());
    }

    #[test]
    fn sing_to_him_with_a_number_is_not_a_hymn() {
        assert_eq!(numbers("let's sing to him 5"), Vec::<i32>::new());
    }

    #[test]
    fn a_number_split_across_fragments_waits_for_the_rest() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(s.spot_at("let us sing hymn", t0), vec![]);
        assert_eq!(s.spot_at("four", t0 + Duration::from_secs(2)), vec![]);
        assert_eq!(
            s.spot_at("hundred and six", t0 + Duration::from_secs(4)),
            vec![SongQuery::HymnNumber {
                number: 406,
                snippet: "let us sing hymn".to_string(),
            }]
        );
        let mut s = SongSpotter::new();
        s.spot_at("let us sing hymn", t0);
        s.spot_at("four", t0 + Duration::from_secs(2));
        assert_eq!(
            s.spot_at("and then we stand", t0 + Duration::from_secs(4)),
            vec![SongQuery::HymnNumber {
                number: 4,
                snippet: "let us sing hymn".to_string(),
            }]
        );
    }

    #[test]
    fn a_book_after_a_hymnal_cue_is_not_a_number_or_title() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("let's turn to the hymnal", t0);
        assert_eq!(s.spot_at("2 Corinthians 5:17", t0 + Duration::from_secs(1)), vec![]);
        let mut s = SongSpotter::new();
        s.spot_at("open your hymnal", t0);
        assert_eq!(s.spot_at("and then we pray", t0 + Duration::from_secs(1)), vec![]);
    }

    #[test]
    fn hymn_words_after_a_singing_cue_are_not_a_title() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(s.spot_at("let us sing hymn number", t0), vec![]);
        assert_eq!(
            s.spot_at("145", t0 + Duration::from_secs(1)),
            vec![SongQuery::HymnNumber {
                number: 145,
                snippet: "let us sing hymn number".to_string(),
            }]
        );
    }

    #[test]
    fn a_pause_keeps_a_title_hold() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please stand and sing", t0);
        assert_eq!(s.spot_at("um", t0 + Duration::from_secs(1)), vec![]);
        assert_eq!(
            s.spot_at("It is well with my soul.", t0 + Duration::from_secs(2)),
            vec![title_query(
                "It is well with my soul".to_string(),
                true,
                "please stand and sing".to_string()
            )]
        );
    }

    fn title(text: &str) -> Option<String> {
        spot(text).into_iter().find_map(|query| match query {
            SongQuery::Title(title) => Some(title.text),
            SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => None,
        })
    }

    #[test]
    fn common_ways_into_a_song_cue_its_title() {
        for (said, expected) in [
            ("our next song is How Great Thou Art", "How Great Thou Art"),
            ("we'll close with Blessed Assurance", "Blessed Assurance"),
            ("let us rise and sing Great Is Thy Faithfulness", "Great Is Thy Faithfulness"),
            ("the choir will now sing Nothing But the Blood", "Nothing But the Blood"),
            ("we're going to sing Way Maker this morning", "Way Maker"),
            ("let us sing What a Friend We Have in Jesus", "What a Friend We Have in Jesus"),
        ] {
            assert_eq!(title(said).as_deref(), Some(expected), "{said}");
        }
        assert_eq!(title("our hymn of the day is Abide with Me"), Some("Abide with Me".into()));
        assert_eq!(title("and we will sing the first verse"), None);
        assert_eq!(title("let's sing the chorus again"), None);
        assert_eq!(title("worship team, lead us in worship"), None);
        assert_eq!(title("we'll close with prayer"), None);
    }

    #[test]
    fn punctuation_stops_title_window() {
        let out = spot("let's sing Amazing Grace. Then we pray");
        assert_eq!(
            out,
            vec![SongQuery::Title(TitleCandidate {
                text: "Amazing Grace".to_string(),
                cued: true,
                snippet: "let's sing Amazing Grace. Then we pray".to_string(),
                whole: false,
            })]
        );
    }

    #[test]
    fn eight_word_cap_on_title() {
        // No stop punctuation or trailing stopword in the first eight words.
        let out = spot("let's sing the old rugged cross of calvary mountain high above the town");
        let SongQuery::Title(t) = &out[0] else {
            panic!("expected Title, got {:?}", out[0]);
        };
        assert_eq!(t.text, "the old rugged cross of calvary mountain high");
    }

    #[test]
    fn snippet_is_char_boundary_safe_when_capped() {
        // A long multibyte fragment must not panic when the snippet is capped.
        let long = format!("let's sing {}", "é".repeat(200));
        let out = SongSpotter::new().spot(&long);
        // The title is one long word of "é" characters, which passes.
        assert!(matches!(out.first(), Some(SongQuery::Title(_))));
        if let Some(SongQuery::Title(t)) = out.first() {
            assert!(t.snippet.chars().count() <= SNIPPET_MAX_CHARS);
        }
    }

    #[test]
    fn overlapping_cues_do_not_double_emit() {
        // "we stand and sing" and "stand and sing" both match; one title only.
        let out = spot("we stand and sing Holy Holy Holy.");
        assert_eq!(
            out,
            vec![SongQuery::Title(TitleCandidate {
                text: "Holy Holy Holy".to_string(),
                cued: true,
                snippet: "we stand and sing Holy Holy Holy.".to_string(),
                whole: false,
            })]
        );
    }

    /// The cues read a title the hymnals lack, so the installed title or first line in the
    /// same words is meant. A call to sing makes the title sure, never a first line or a slip.
    #[test]
    fn an_installed_title_takes_the_place_of_a_title_the_hymnals_lack() {
        let index = Arc::new(
            TitleIndex::new(["Lead Me to Calvary", "Lead Them, My God, to Thee", "Hover O'er Me, Holy Spirit"])
                .with_first_lines(["King of my life, I crown thee now,"]),
        );
        let heard = |fragments: &[&str]| {
            let mut s = SongSpotter::new();
            s.set_titles(index.clone());
            let t0 = Instant::now();
            let mut out = Vec::new();
            for (at, text) in fragments.iter().enumerate() {
                out = s.spot_at(text, t0 + Duration::from_secs(2 * at as u64));
            }
            out.iter()
                .map(|q| match q {
                    SongQuery::Title(t) => format!("{}{}", t.text, if t.cued { "" } else { "?" }),
                    other => format!("{other:?}"),
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(heard(&["Let us sing King Of My Life, I Crown Thee Now."]), ["King of my life, I crown thee now?"]);
        assert_eq!(heard(&["let us sing king of my life, i crown thee now."]), ["King of my life, I crown thee now?"]);
        assert_eq!(heard(&["Our closing hymn is Lead them, my", "God, to thee."]), ["Lead Them, My God, to Thee"]);
        assert_eq!(heard(&["Let us sing Hover Over Me, Holy Spirit."]), ["Hover O'er Me, Holy Spirit?"]);
        assert_eq!(heard(&["Hover over", "me, Holy Spirit."]), ["Hover O'er Me, Holy Spirit?"]);
    }

    #[test]
    fn an_installed_title_is_heard_with_no_cue_and_answers_a_waiting_hymn_word() {
        let titles = [
            "Lift High the Cross",
            "Blessed Assurance",
            "It Is Well With My Soul",
        ];
        let index = Arc::new(TitleIndex::new(titles));
        let heard = |fragments: &[&str]| {
            let mut s = SongSpotter::new();
            s.set_titles(index.clone());
            let t0 = Instant::now();
            let mut out = Vec::new();
            for (at, text) in fragments.iter().enumerate() {
                out = s.spot_at(text, t0 + Duration::from_secs(2 * at as u64));
            }
            (
                out.iter()
                    .map(|q| match q {
                        SongQuery::Title(t) => {
                            format!("{}{}", t.text, if t.cued { "" } else { "?" })
                        }
                        other => format!("{other:?}"),
                    })
                    .collect::<Vec<_>>(),
                s.pending.is_some(),
            )
        };
        assert_eq!(
            heard(&["Processional hymn, Lift High the Cross."]),
            (vec!["Lift High the Cross".into()], false)
        );
        assert_eq!(
            heard(&["The choir will now sing.", "Blessed Assurance."]),
            (vec!["Blessed Assurance".into()], false)
        );
        // Part of a longer name, talk about the past or a question: nothing.
        assert_eq!(
            heard(&["Then Blessed Assurance Comes Home, a novel."]).0,
            Vec::<String>::new()
        );
        assert_eq!(
            heard(&["We sang It Is Well With My Soul at her funeral."]).0,
            Vec::<String>::new()
        );
        assert_eq!(
            heard(&["Can it be well with my soul tonight?"]).0,
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_hymnal_named_alone_goes_with_the_number_next() {
        let key = |s: &SongSpotter| s.named_hymnal().map(|named| named.key.into_owned());
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(s.spot_at("Our Methodist hymnal.", t0), vec![]);
        let out = s.spot_at("Hymn 820.", t0 + Duration::from_secs(2));
        assert!(
            matches!(out[..], [SongQuery::HymnNumber { number: 820, .. }]),
            "{out:?}"
        );
        assert_eq!(key(&s).as_deref(), Some("mhb"));
        // A hymnal named this time wins, and the one named before lasts one call.
        s.spot_at("Our Methodist hymnal.", t0 + Duration::from_secs(4));
        s.spot_at("Sankey hymn 12.", t0 + Duration::from_secs(6));
        assert_eq!(key(&s).as_deref(), Some("sankey"));
        s.spot_at("Hymn 13.", t0 + Duration::from_secs(8));
        assert_eq!(key(&s), None);
        // Long after, the hymn word no longer waits, and its hymnal goes with it.
        s.spot_at("Our Methodist hymnal.", t0 + Duration::from_secs(10));
        s.spot_at("Hymn 14.", t0 + Duration::from_secs(40));
        assert_eq!(key(&s), None);
    }

    #[test]
    fn a_church_twi_book_named_before_its_number_cues_it() {
        for (text, want) in [("PCG Twi 12, let us sing.", "pcg-twi"), ("SDA Twi 41.", "sda-twi")] {
            let mut s = SongSpotter::new();
            let out = s.spot(text);
            assert!(matches!(out[..], [SongQuery::HymnNumber { .. }]), "{text}: {out:?}");
            assert_eq!(s.named_hymnal().map(|named| named.key.into_owned()).as_deref(), Some(want), "{text}");
        }
    }

    #[test]
    fn hymnal_word_also_triggers_number() {
        let out = spot("from the hymnal 415");
        assert_eq!(out.len(), 1);
        assert!(matches!(out[0], SongQuery::HymnNumber { number: 415, .. }));
    }

    #[test]
    fn a_hymnal_named_by_its_letters_cues_the_number() {
        let key = |s: &SongSpotter| s.named_hymnal().map(|named| named.key.into_owned());
        for (text, number, hymnal) in [
            ("Turn to NCH 45.", 45, "nch"),
            ("Ancient and Modern 165.", 165, "ancient-and-modern"),
        ] {
            let mut s = SongSpotter::new();
            assert_eq!(numbers_after(&mut s, text), [number], "{text}");
            assert_eq!(key(&s).as_deref(), Some(hymnal), "{text}");
        }
    }

    // Holding a hymn word across fragments.

    #[test]
    fn pending_hold_completes_on_next_fragment() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("please open to hymn", t0);
        assert_eq!(f0, vec![], "no number yet");
        assert!(s.pending.is_some(), "pending should be armed");
        let f1 = s.spot_at("43", t0 + Duration::from_secs(2));
        assert_eq!(
            f1,
            vec![SongQuery::HymnNumber {
                number: 43,
                snippet: "please open to hymn".to_string(),
            }]
        );
        assert!(s.pending.is_none(), "pending should be disarmed after completion");
    }

    #[test]
    fn pending_hold_with_spoken_number() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("our opening hymn is", t0);
        assert_eq!(f0, vec![]);
        let f1 = s.spot_at("number two hundred and fifty.", t0 + Duration::from_secs(3));
        assert_eq!(
            f1,
            vec![SongQuery::HymnNumber {
                number: 250,
                snippet: "our opening hymn is".to_string(),
            }]
        );
    }

    #[test]
    fn pending_hold_ttl_expiry_fires_nothing() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please open to hymn", t0);
        assert!(s.pending.is_some());
        let expired = t0 + PENDING_HYMN_TTL + Duration::from_secs(1);
        let result = s.spot_at("43", expired);
        assert_eq!(result, vec![], "TTL expired, so no hymn number is emitted");
        assert!(s.pending.is_none());
    }

    #[test]
    fn pending_hold_within_ttl_fires() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please open to hymn", t0);
        // 19 seconds is inside the 20 second TTL, but past the hold window, so a card.
        let result = s.spot_at("43", t0 + Duration::from_secs(19));
        assert_eq!(
            result,
            vec![SongQuery::HymnCard {
                number: 43,
                snippet: "please open to hymn".to_string(),
            }]
        );
    }

    #[test]
    fn pending_hold_disarmed_by_unit_noun() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please turn to the hymn", t0);
        assert!(s.pending.is_some());
        let result = s.spot_at("43 people came forward", t0 + Duration::from_secs(1));
        assert_eq!(result, vec![], "unit noun must reject completion");
        assert!(s.pending.is_none(), "disarmed after failed completion");
    }

    #[test]
    fn pending_hold_not_armed_without_hymn_word() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("open the door", t0);
        assert!(s.pending.is_none(), "no hymn word, so pending must not arm");
        let result = s.spot_at("43", t0 + Duration::from_secs(1));
        assert_eq!(result, vec![], "no pending hold, so a bare number is ignored");
    }

    #[test]
    fn pending_hold_rearmed_on_new_hymn_word() {
        // A second hymn word with no number re-arms the hold with a new
        // timestamp, so the snippet comes from the second fragment.
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("open to hymn", t0);
        s.spot_at("now the next hymn", t0 + Duration::from_secs(1));
        assert!(s.pending.is_some());
        let result = s.spot_at("86", t0 + Duration::from_secs(2));
        assert_eq!(
            result[0],
            SongQuery::HymnNumber {
                number: 86,
                snippet: "now the next hymn".to_string(),
            }
        );
    }

    // "him" and "hem" after a cue verb.

    #[test]
    fn open_to_him_is_licensed() {
        let out = spot("let us open to him 51");
        assert_eq!(
            out,
            vec![SongQuery::HymnNumber {
                number: 51,
                snippet: "let us open to him 51".to_string(),
            }]
        );
    }

    #[test]
    fn turn_to_hem_is_licensed() {
        let out = spot("turn to hem 21");
        assert_eq!(
            out,
            vec![SongQuery::HymnNumber {
                number: 21,
                snippet: "turn to hem 21".to_string(),
            }]
        );
    }

    #[test]
    fn sing_him_is_licensed() {
        let out = spot("let us sing him 40.");
        assert_eq!(
            out,
            vec![SongQuery::HymnNumber {
                number: 40,
                snippet: "let us sing him 40.".to_string(),
            }]
        );
    }

    #[test]
    fn unlicensed_him_with_unit_noun_rejected() {
        // No cue verb, and "times" is a unit noun.
        let out = spot("I said to him 50 times");
        assert_eq!(out, vec![], "unlicensed him + unit noun must produce nothing");
    }

    #[test]
    fn unlicensed_him_with_number_rejected() {
        let out = spot("I gave it to him 20 dollars");
        assert_eq!(out, vec![]);
    }

    #[test]
    fn him_without_cue_verb_in_window_rejected() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("she walked up to him", t0);
        assert_eq!(f0, vec![]);
        assert!(s.pending.is_none(), "unlicensed him must not arm pending");
        let f1 = s.spot_at("40", t0 + Duration::from_secs(1));
        assert_eq!(f1, vec![]);
    }

    #[test]
    fn sing_to_him_a_new_song_no_number() {
        // "sing" licenses "him", but no number follows.
        let out = spot("sing to him a new song");
        assert_eq!(out, vec![]);
    }

    #[test]
    fn cue_licensed_him_then_pending_number() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("open to him", t0);
        assert_eq!(f0, vec![]);
        assert!(s.pending.is_some(), "licensed him must arm pending");
        let f1 = s.spot_at("51", t0 + Duration::from_secs(2));
        assert_eq!(
            f1,
            vec![SongQuery::HymnNumber {
                number: 51,
                snippet: "open to him".to_string(),
            }]
        );
    }

    fn titles(fragments: &[&str]) -> Vec<String> {
        let mut spotter = SongSpotter::new();
        fragments
            .iter()
            .flat_map(|text| spotter.spot(text))
            .filter_map(|query| match query {
                SongQuery::Title(title) => Some(title.text),
                SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => None,
            })
            .collect()
    }

    #[test]
    fn talk_about_a_hymn_is_not_a_call_for_one() {
        let mut s = SongSpotter::new();
        assert_eq!(s.spot("I love that old hymn."), vec![]);
        assert_eq!(s.spot("Three of us went"), vec![]);
        assert_eq!(numbers("turn to him 2 things"), Vec::<i32>::new());
        assert_eq!(numbers("last Sunday we had hymn 45 and it was wonderful"), Vec::<i32>::new());
        assert_eq!(numbers("I was reading hymn 88 in my devotion yesterday"), Vec::<i32>::new());
    }

    #[test]
    fn a_named_cue_needs_a_capital_unless_a_stronger_cue_overlaps() {
        assert_eq!(titles(&["let's go into Oceans"]), ["Oceans"]);
        assert_eq!(titles(&["we're going into the details now"]), Vec::<String>::new());
        assert_eq!(titles(&["the next song", "how great thou art"]), Vec::<String>::new());
        assert_eq!(
            titles(&["our next song is", "how great thou art"]),
            ["how great thou art"]
        );
    }

    fn cued(fragments: &[&str]) -> Vec<(String, bool)> {
        let mut spotter = SongSpotter::new();
        fragments
            .iter()
            .flat_map(|text| spotter.spot(text))
            .filter_map(|query| match query {
                SongQuery::Title(title) => Some((title.text, title.cued)),
                SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => None,
            })
            .collect()
    }

    #[test]
    fn only_a_call_to_sing_can_queue_a_title() {
        assert_eq!(cued(&["we'll close with Amazing Grace."]), [("Amazing Grace".into(), true)]);
        assert_eq!(cued(&["lead us in Blessed Assurance."]), [("Blessed Assurance".into(), true)]);
        assert_eq!(cued(&["we worship with Oceans."]), [("Oceans".into(), false)]);
        assert_eq!(cued(&["the song is Way Maker."]), [("Way Maker".into(), false)]);
        assert_eq!(titles(&["Israel went into Egypt"]), Vec::<String>::new());
    }

    #[test]
    fn more_calls_to_sing() {
        assert_eq!(titles(&["let's all sing Holy Holy Holy"]), ["Holy Holy Holy"]);
        assert_eq!(titles(&["our closing song is", "Be Thou My Vision"]), ["Be Thou My Vision"]);
        assert_eq!(numbers("Ancient and Modern 165"), [165]);
    }

    #[test]
    fn a_title_split_after_a_joining_word_waits_for_the_rest() {
        assert_eq!(
            titles(&["let us all sing", "Great is", "Thy faithfulness"]),
            ["Great is Thy faithfulness"]
        );
        assert_eq!(
            titles(&["let us sing Great Is", "Thy Faithfulness"]),
            ["Great Is Thy Faithfulness"]
        );
        assert_eq!(titles(&["let us sing Rock of Ages."]), ["Rock of Ages"]);
    }

    #[test]
    fn a_title_stops_where_talk_about_it_starts() {
        assert_eq!(titles(&["We'll sing Rock of Ages as the offertory."]), ["Rock of Ages"]);
        assert_eq!(titles(&["let's sing Just As I Am"]), ["Just As I Am"]);
        assert_eq!(titles(&["now we go into Oceans, let us sing"]), ["Oceans"]);
        assert_eq!(titles(&["let us sing", "Amazing Grace together"]), ["Amazing Grace"]);
    }

    #[test]
    fn grouped_digits_can_start_a_title() {
        assert_eq!(titles(&["take us into 10,000 Reasons"]), ["10,000 Reasons"]);
        assert_eq!(titles(&["let's sing 3 Reasons"]), Vec::<String>::new());
    }

    #[test]
    fn a_title_left_open_queues_only_once_the_next_fragment_shows_it_was_whole() {
        let card = |title: &str| (title.to_string(), false);
        let queue = |title: &str| (title.to_string(), true);
        assert_eq!(
            cued(&["let us sing How Great", "Thou Art"]),
            [card("How Great"), queue("How Great Thou Art")]
        );
        assert_eq!(
            cued(&["let's sing Amazing Grace", "together."]),
            [card("Amazing Grace"), queue("Amazing Grace")]
        );
        assert_eq!(
            cued(&["let's sing Amazing Grace", "let us stand"]),
            [card("Amazing Grace"), queue("Amazing Grace")]
        );
        assert_eq!(
            cued(&["let's sing Amazing Grace", "amazing grace how sweet the sound"]),
            [card("Amazing Grace"), queue("Amazing Grace")]
        );
        assert_eq!(
            cued(&["our next song is Blessed", "Assurance"]),
            [card("Blessed"), queue("Blessed Assurance")]
        );
        assert_eq!(cued(&["Our next song is Amazing Grace."]), [queue("Amazing Grace")]);
        // "It yet" is no title: "yet" ends a sentence like "again" does.
        assert!(cued(&["We'll sing it yet again"]).is_empty());
        for talk in ["Somebody shout Amen", "Jesus is mine, oh what a foretaste"] {
            assert_eq!(
                cued(&["let's sing Amazing Grace", talk]),
                [card("Amazing Grace"), queue("Amazing Grace")],
                "{talk}"
            );
        }
        // Lowercase after a capitalised title could be either, so it stays a
        // card: "Holy" must not queue when "holy holy" was the rest of it.
        for next in ["holy holy", "lord god almighty", "all of us together"] {
            assert_eq!(cued(&["let us sing Holy", next]), [card("Holy")], "{next}");
        }
        assert_eq!(
            cued(&["we will sing", "Silent Night", "Silent Night"]),
            [card("Silent Night"), queue("Silent Night")]
        );
        assert_eq!(
            cued(&["let us sing how great", "thou art"]),
            [card("how great"), queue("how great thou art")]
        );
        assert_eq!(
            cued(&["let us sing amazing grace", "how sweet the sound"]),
            [card("amazing grace"), queue("amazing grace")]
        );
    }

    fn numbers_by_fragment(fragments: &[&str]) -> Vec<(usize, i32)> {
        let mut spotter = SongSpotter::new();
        let mut found = Vec::new();
        for (at, text) in fragments.iter().enumerate() {
            for query in spotter.spot(text) {
                if let SongQuery::HymnNumber { number, .. } = query {
                    found.push((at, number));
                }
            }
        }
        found
    }

    #[test]
    fn a_hymn_number_said_last_waits_to_see_if_it_grows() {
        assert_eq!(numbers_by_fragment(&["hymn 4", "hundred and six"]), [(1, 406)]);
        assert_eq!(numbers_by_fragment(&["Hymn number", "two hundred", "and six"]), [(2, 206)]);
        assert_eq!(numbers_by_fragment(&["hymn number four", "please stand"]), [(1, 4)]);
        assert_eq!(numbers_by_fragment(&["Hymn 4.", "please stand"]), [(0, 4)]);
        assert_eq!(numbers_by_fragment(&["hymn 45", "please stand"]), [(0, 45)]);
        assert_eq!(numbers_by_fragment(&["hymn", "number", "forty five"]), [(2, 45)]);
        let mut s = SongSpotter::new();
        assert_eq!(s.spot("hymn 4"), vec![]);
        // A new sure call is the newest, so the 4 still held is dropped.
        let next = s.spot("let us sing Amazing Grace.");
        assert!(matches!(next.as_slice(), [SongQuery::Title(title)] if title.cued), "{next:?}");
        let mut s = SongSpotter::new();
        assert_eq!(s.spot("hymn 4"), vec![]);
        let next = s.spot("and let us sing Amazing Grace.");
        assert!(
            matches!(
                next.as_slice(),
                [SongQuery::HymnNumber { number: 4, .. }, SongQuery::Title(_)]
            ),
            "{next:?}"
        );
        assert_eq!(numbers_by_fragment(&["hymn number nine, hymn number nine"]), [(0, 9)]);
        // Spoken tens wait for ones: "Hymn thirty" then "four", or "two
        // hundred and twenty" then "five". Digits are already whole.
        assert_eq!(numbers_by_fragment(&["Hymn thirty", "four"]), [(1, 34)]);
        assert_eq!(numbers_by_fragment(&["Hymn two hundred and twenty", "five"]), [(1, 225)]);
        assert_eq!(numbers_by_fragment(&["Hymn one hundred and", "twenty five"]), [(1, 125)]);
        assert_eq!(numbers_by_fragment(&["Hymn thirty", "let us stand"]), [(1, 30)]);
        assert_eq!(numbers_by_fragment(&["Hymn thirty."]), [(0, 30)]);
        assert_eq!(numbers_by_fragment(&["Hymn 30", "4"]), [(0, 30)]);
        // An open number is decided at full strength only inside the hold window.
        // After it, up to twenty seconds, it is a card. Past that, nothing.
        let at = |secs: u64| Instant::now() + Duration::from_secs(secs);
        for (secs, card) in [(5, false), (12, true), (18, true)] {
            let mut s = SongSpotter::new();
            let t0 = Instant::now();
            assert_eq!(s.spot_at("hymn 4", t0), vec![]);
            let said = s.spot_at("so brothers and sisters", t0 + Duration::from_secs(secs));
            let snippet = "hymn 4".to_string();
            let want = if card {
                SongQuery::HymnCard { number: 4, snippet }
            } else {
                SongQuery::HymnNumber { number: 4, snippet }
            };
            assert_eq!(said, [want], "{secs}s");
        }
        for (first, next, number) in [("Hymn thirty", "four", 34),
            ("Hymn two hundred and twenty", "five", 225), ("Hymn thirty", "let us stand", 30)]
        {
            let mut s = SongSpotter::new();
            let t0 = Instant::now();
            assert_eq!(s.spot_at(first, t0), vec![]);
            let said = s.spot_at(next, t0 + Duration::from_secs(9));
            assert!(matches!(&said[..], [SongQuery::HymnNumber { number: n, .. }] if *n == number));
        }
        assert!(matches!(
            SongSpotter::new().spot_at("Hymn thirty.", Instant::now())[..],
            [SongQuery::HymnNumber { number: 30, .. }]
        ));
        let mut s = SongSpotter::new();
        let t0 = at(0);
        assert_eq!(s.spot_at("hymn 4", t0), vec![]);
        let stale = t0 + HOLD_LATE + Duration::from_secs(1);
        assert_eq!(s.spot_at("so brothers and sisters", stale), vec![]);
    }

    #[test]
    fn a_title_ends_at_a_comma_before_talk_and_can_open_with_an_apostrophe() {
        assert_eq!(
            titles(&["Let us sing To God Be The Glory, great things He hath done"]),
            ["To God Be The Glory"]
        );
        assert_eq!(titles(&["let us sing 'Tis So Sweet."]), ["'Tis So Sweet"]);
    }

    #[test]
    fn talk_after_a_call_to_sing_is_not_a_title() {
        assert_eq!(titles(&["Please turn in your hymnals", "Let us pray"]), Vec::<String>::new());
        assert_eq!(titles(&["Please stand and sing", "with all your heart"]), Vec::<String>::new());
        assert_eq!(titles(&["Please open your hymn books", "to page ten"]), Vec::<String>::new());
        assert_eq!(titles(&["The closing hymn is not Amazing Grace."]), Vec::<String>::new());
        assert_eq!(titles(&["Our closing hymn will be Amazing Grace."]), ["Amazing Grace"]);
        assert_eq!(titles(&["our closing hymn is Be Thou My Vision."]), ["Be Thou My Vision"]);
        assert_eq!(titles(&["let us sing it is well with my soul."]), ["it is well with my soul"]);
        let talks = ["Hymn 78. We will sing it twice.", "let us sing that song.", "sing the hymn."];
        for talk in talks {
            assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
        }
        // An interjection after a title is the next thing said, not more title.
        for next in ["Hallelujah!", "Praise the Lord", "3 times"] {
            assert_eq!(
                cued(&["Let us sing Way Maker", next]),
                [("Way Maker".into(), false), ("Way Maker".into(), true)],
                "{next}"
            );
        }
    }

    #[test]
    fn a_hymn_word_waits_for_a_number_or_a_title() {
        assert_eq!(numbers_by_fragment(&["Let us sing the hymn", "245."]), [(1, 245)]);
        assert_eq!(titles(&["Our opening hymn is", "Great Is Thy Faithfulness."]),
            ["Great Is Thy Faithfulness"]);
        for said in ["Methodist Hymn Book, number 78.", "Hymn #78.", "Hymn number: 78.",
            "Let us sing number 78.", "Let us sing 78.", "Our closing hymn will be 78."]
        {
            assert_eq!(numbers_by_fragment(&[said]), [(0, 78)], "{said}");
        }
        for talk in ["My favourite hymn is 245.", "hymn number one million.", "sing 2 songs."] {
            assert_eq!(numbers_by_fragment(&[talk]), [], "{talk}");
        }
        assert_eq!(titles(&["let's sing 10,000 Reasons."]), ["10,000 Reasons"]);
    }

    #[test]
    fn a_service_word_after_a_call_to_sing_is_not_a_title() {
        for said in ["let us sing a psalm.", "mark is going to sing for us.", "let us sing to God."]
        {
            assert_eq!(titles(&[said]), Vec::<String>::new(), "{said}");
        }
    }

    #[test]
    fn a_hymn_number_can_name_the_verse_to_start_on() {
        assert_eq!(numbers("hymn 145 verse 3"), [145]);
        assert_eq!(numbers("hymn 145 verses 1 to 3"), [145]);
        assert_eq!(numbers("this hymn 4 verses long"), Vec::<i32>::new());
        assert_eq!(numbers("hymn 3 verses"), Vec::<i32>::new());
    }

    #[test]
    fn a_hymn_number_said_in_passing_is_not_a_call() {
        assert_eq!(numbers("hymn 34 is one of my favourites"), Vec::<i32>::new());
        assert_eq!(numbers("I read hymn 7 every morning"), Vec::<i32>::new());
        assert_eq!(numbers("I remember hymn 12 from childhood"), Vec::<i32>::new());
        assert_eq!(numbers("open your hymnals to 2 Corinthians"), Vec::<i32>::new());
        assert_eq!(numbers("open your hymnals to 2 please"), [2]);
    }

    #[test]
    fn a_hymnals_letters_in_talk_call_no_number() {
        for text in [
            "The SDA 28 Fundamental Beliefs.",
            "The PCG 195 anniversary.",
            "Welcome to SDA 101.",
            "I have been SDA 30 years.",
            "Our NCH 2024 conference.",
            "The hymn writer was SDA 30 years.",
            "Welcome to SDA 101, everyone.",
        ] {
            assert_eq!(numbers(text), Vec::<i32>::new(), "{text}");
        }
        assert_eq!(numbers("MHB 432."), [432]);
        assert_eq!(numbers("So, SDA number 28."), [28]);
        assert_eq!(numbers("Our opening hymn is MHB 432."), [432]);
        assert_eq!(numbers("MHB 527, let's stand."), [527]);
    }

    #[test]
    fn hymn_books_put_away_wait_for_no_number() {
        for (lead, next) in [
            ("Put away your hymn books.", "Point number 1."),
            ("Put away your hymn books.", "My first point, number 1, is faith."),
            ("Thank you for holding your hymn books.", "Sabbath school lesson number 4."),
            ("Take your hymn books.", "Point number 1."),
        ] {
            let out = run(&[(lead, 0), (next, 2)]);
            assert!(out.iter().all(Vec::is_empty), "{lead} | {next}: {out:?}");
        }
        let out = run(&[("Take your hymn books.", 0), ("We are singing number 357.", 2)]);
        assert!(matches!(out[1][..], [SongQuery::HymnNumber { number: 357, .. }]), "{out:?}");
    }

    #[test]
    fn a_new_cue_does_not_drop_a_number_already_coming() {
        let mut s = SongSpotter::new();
        assert_eq!(s.spot("MHB"), vec![]);
        assert!(matches!(
            s.spot("145, let's sing.").as_slice(),
            [SongQuery::HymnNumber { number: 145, .. }]
        ));
    }

    #[test]
    fn a_hymn_placed_in_time_is_not_a_call() {
        for said in [
            "after the hymn 2 ushers will collect the offering",
            "During the hymn 3 deacons will come forward",
            "Before the closing hymn 2 announcements",
            "through the opening hymn 4 children will sing",
            "after the hymn we will pray",
        ] {
            assert_eq!(spot(said), vec![], "{said}");
        }
        let mut s = SongSpotter::new();
        s.spot("after the hymn");
        assert_eq!(s.spot("45"), vec![]);
        assert_eq!(numbers("let us sing hymn 245"), [245]);
    }

    #[test]
    fn a_noun_after_a_hymn_number_makes_it_a_count() {
        assert_eq!(numbers("hymn 2 ushers will collect"), Vec::<i32>::new());
        assert_eq!(numbers("hymn 3 deacons"), Vec::<i32>::new());
        assert_eq!(numbers("hymn 245 in your hymn books"), [245]);
        assert_eq!(numbers("hymn 145 verse 3"), [145]);
        assert_eq!(numbers("hymn 45 please stand"), [45]);
        assert_eq!(numbers("hymn 245, let us stand"), [245]);
        assert_eq!(numbers("Let us sing hymn 86 when you're ready"), [86]);
        assert_eq!(numbers("Hymn 120 everybody"), [120]);
        assert_eq!(numbers("Hymn 5 stanza 2"), [5]);
        assert_eq!(numbers("the hymn 3 deacons will come forward"), Vec::<i32>::new());
        assert_eq!(numbers("the hymn 3 people will come forward"), Vec::<i32>::new());
    }

    #[test]
    fn a_hymn_word_followed_by_talk_holds_nothing() {
        let mut s = SongSpotter::new();
        assert_eq!(s.spot("the hymn writer said"), vec![]);
        assert!(s.pending.is_none());
        assert_eq!(s.spot("45, that is how old he was"), vec![]);
        for held in [
            "our opening hymn is",
            "hymn number",
            "the next hymn will be",
            "turn to hymn",
        ] {
            let mut s = SongSpotter::new();
            s.spot(held);
            assert!(s.pending.is_some(), "{held}");
            assert_eq!(numbers_after(&mut s, "45"), [45], "{held}");
        }
        let mut s = SongSpotter::new();
        s.spot("the hymn was written in 1779");
        assert!(s.pending.is_none());
    }

    fn numbers_after(spotter: &mut SongSpotter, text: &str) -> Vec<i32> {
        spotter
            .spot(text)
            .into_iter()
            .filter_map(|query| match query {
                SongQuery::HymnNumber { number, .. } => Some(number),
                SongQuery::HymnCard { .. } | SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
            })
            .collect()
    }

    fn cued_title(text: &str) -> Option<(String, bool)> {
        spot(text).into_iter().find_map(|query| match query {
            SongQuery::Title(title) => Some((title.text, title.cued)),
            SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => None,
        })
    }

    #[test]
    fn quotes_stay_off_the_edges_of_a_title() {
        assert_eq!(title("let’s sing “Amazing Grace"), Some("Amazing Grace".into()));
        assert_eq!(title("let’s sing “Amazing Grace.”"), Some("Amazing Grace".into()));
        assert_eq!(title("let’s sing “Amazing Grace” today"), Some("Amazing Grace".into()));
        let guillemets = cued_title("let us sing «Amazing Grace»");
        assert_eq!(guillemets, Some(("Amazing Grace".into(), true)));
        assert_eq!(title("let us sing «Amazing Grace"), Some("Amazing Grace".into()));
        assert_eq!(title("let us sing \"Amazing Grace"), Some("Amazing Grace".into()));
        assert_eq!(title("let us sing ‘Amazing Grace’."), Some("Amazing Grace".into()));
        assert_eq!(title("let us sing 'Tis So Sweet."), Some("'Tis So Sweet".into()));
        assert_eq!(title("let us sing “” ““"), None);
    }

    #[test]
    fn common_singing_phrases_are_not_titles() {
        for said in [
            "Let us sing praises to our God",
            "let's sing it one more time",
            "let's sing it again",
            "We will sing of your love forever",
            "dance and sing for joy",
            "Let's sing that again",
            "let's sing that",
            "let's sing it",
            "let's sing along",
            "let us sing unto the Lord",
        ] {
            assert_eq!(spot(said), vec![], "{said}");
        }
        let saints = cued_title("Let us sing For All the Saints.");
        assert_eq!(saints, Some(("For All the Saints".into(), true)));
        assert_eq!(title("let us sing It Is Well."), Some("It Is Well".into()));
    }

    #[test]
    fn talk_about_a_hymn_and_counts_after_it_hold_no_number() {
        for (talk, count) in [
            ("We thank God for the hymn", "20, 30 years I have known it"),
            ("Thank you choir for the hymn", "20, 30 years ago"),
            ("I want to talk about the hymn", "5, the number of grace"),
            ("Let me tell you about the hymn", "5, maybe 6 verses long"),
            ("Choir please lead the hymn", "2, 3 times"),
        ] {
            assert_eq!(numbers_by_fragment(&[talk, count]), [], "{talk} | {count}");
        }
        assert_eq!(numbers_by_fragment(&["Let us sing hymn", "20"]), [(1, 20)]);
        assert_eq!(numbers_by_fragment(&["Turn to hymn", "245, let us stand"]), [(1, 245)]);
        assert_eq!(numbers_by_fragment(&["hymn number", "ninety", "nine"]), [(2, 99)]);
        assert_eq!(numbers_by_fragment(&["Please stand for the hymn", "245."]), [(1, 245)]);
    }

    #[test]
    fn a_one_word_title_cut_at_a_fragment_break_waits_for_the_rest() {
        let card = |title: &str| (title.to_string(), false);
        let queue = |title: &str| (title.to_string(), true);
        assert_eq!(
            cued(&["Let's sing Holy", "Spirit You Are Welcome Here"]),
            [card("Holy"), queue("Holy Spirit You Are Welcome Here")]
        );
        assert_eq!(
            cued(&["Let's sing Holy", "Spirit You Are Welcome Here In This Place Now"]),
            [card("Holy")]
        );
    }

    #[test]
    fn a_title_cut_on_a_joining_word_joins_whatever_length_follows() {
        let card = |title: &str| (title.to_string(), false);
        let queue = |title: &str| (title.to_string(), true);
        assert_eq!(
            cued(&["Let us sing What A", "Friend We Have In Jesus"]),
            [queue("What A Friend We Have In Jesus")]
        );
        assert_eq!(
            cued(&["The song is Great Is", "Thy Faithfulness O God My Father"]),
            [card("Great Is Thy Faithfulness")]
        );
        assert_eq!(
            cued(&["Let us sing Great Is", "Thy Faithfulness O God My Father"]),
            [queue("Great Is Thy Faithfulness")]
        );
        assert_eq!(cued(&["Great Is", "Thy Faithfulness O God My Father"]), []);
    }

    #[test]
    fn lyrics_after_a_title_are_not_glued_onto_it() {
        let card = |title: &str| (title.to_string(), false);
        let queue = |title: &str| (title.to_string(), true);
        assert_eq!(
            cued(&["Let's sing How Great Thou Art", "O Lord my God, when I in awesome wonder"]),
            [card("How Great Thou Art"), queue("How Great Thou Art")]
        );
        assert_eq!(
            cued(&["Let's sing", "Blessed Assurance, Jesus is mine"]),
            [queue("Blessed Assurance")]
        );
        assert_eq!(
            cued(&["Let's sing", "How Great Thou Art", "O Lord my God, when I in awesome wonder"]),
            [card("How Great Thou Art"), queue("How Great Thou Art")]
        );
        assert_eq!(titles(&["Let's sing Holy, Holy, Holy! Lord God Almighty"]), ["Holy Holy Holy"]);
        assert_eq!(
            titles(&["Let's sing Come, Thou Fount of Every Blessing."]),
            ["Come Thou Fount of Every Blessing"]
        );
    }

    #[test]
    fn a_hymn_number_with_the_hymn_word_after_it_or_among_verses_is_a_call() {
        assert_eq!(numbers("We'll sing the first and last verses of hymn 100."), [100]);
        assert_eq!(numbers("Number 12 in your hymn books"), [12]);
        assert_eq!(numbers("Turn to number 102 in your hymn books."), [102]);
        assert_eq!(numbers("Ten people in your hymn books"), Vec::<i32>::new());
    }

    #[test]
    fn a_count_in_the_next_fragment_does_not_grow_a_held_hymn_number() {
        for (first, second) in [
            ("Let us sing hymn 4", "twenty of us came forward"),
            ("Hymn 4", "twenty of us"),
        ] {
            let mut spotter = SongSpotter::new();
            let mut found = spotter.spot(first);
            found.extend(spotter.spot(second));
            assert!(
                found.iter().all(|query| !matches!(
                    query, SongQuery::HymnNumber { number, .. } if *number != 4
                )),
                "{first} | {second}: {found:?}"
            );
        }
        let numbers = |fragments: &[&str]| {
            let mut spotter = SongSpotter::new();
            fragments
                .iter()
                .flat_map(|text| spotter.spot(text))
                .filter_map(|query| match query {
                    SongQuery::HymnNumber { number, .. } => Some(number),
                    SongQuery::HymnCard { .. } | SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(numbers(&["hymn four", "hundred and six"]), [406]);
        assert_eq!(numbers(&["hymn number", "ninety", "nine"]), [99]);
        assert_eq!(numbers(&["hymn number two hundred", "and fifty"]), [250]);
    }

    #[test]
    fn the_song_is_called_gives_a_card() {
        assert_eq!(
            cued(&["The song is called", "Blessed Assurance"]),
            [("Blessed Assurance".into(), false)]
        );
        assert_eq!(
            cued(&["The hymn is called", "Blessed Assurance"]),
            [("Blessed Assurance".into(), false)]
        );
    }

    /// Spots fragments split on `||`, two seconds apart, and gives each query
    /// as "hymn 4", "title X" or "card X" (a title that can't queue).
    fn spotted(fragments: &str) -> Vec<String> {
        let mut spotter = SongSpotter::new();
        let t0 = Instant::now();
        let mut out = Vec::new();
        for (at, fragment) in fragments.split(" || ").enumerate() {
            let now = t0 + Duration::from_secs(2 * at as u64);
            for query in spotter.spot_at(fragment, now) {
                out.push(match query {
                    SongQuery::HymnNumber { number, .. } => format!("hymn {number}"),
                    SongQuery::HymnCard { number, .. } => format!("card hymn {number}"),
                    SongQuery::Title(t) if t.cued => format!("title {}", t.text),
                    SongQuery::Title(t) => format!("card {}", t.text),
                    SongQuery::HymnCode { code, .. } => format!("code {code}"),
                });
            }
        }
        out
    }

    /// A number said straight before the hymn word is a misheard word, as "Three hymn 15" for
    /// "Twi hymn 15", so the hymnal is in doubt and the number is only a card.
    #[test]
    fn a_number_straight_before_the_hymn_word_is_a_card() {
        for text in ["Three hymn 15.", "three hymn 15", "Three Hymn 15.", "Three hymn number 15.", "Three hymn fifteen."] {
            assert_eq!(spotted(text), ["card hymn 15"], "{text}");
        }
        // The pause may fall after the misheard word. A stop makes it a word of its own.
        for text in ["Three || hymn 15.", "Let us sing three || hymn fifteen."] {
            assert_eq!(spotted(text), ["card hymn 15"], "{text}");
        }
        for text in ["Three. || Hymn 15.", "Turn to Psalm 23 || hymn 15.", "Verse three || hymn 15."] {
            assert_eq!(spotted(text), ["hymn 15"], "{text}");
        }
        assert_eq!(spotted("Let us sing three hymn fifteen."), ["card hymn 15"], "and no title");
        assert_eq!(spotted("Let us sing three hymns."), Vec::<String>::new());
        for text in ["Hymn 15.", "Verse three, hymn 15.", "Let us sing hymn 15."] {
            assert_eq!(spotted(text), ["hymn 15"], "{text}");
        }
    }

    #[test]
    fn praise_words_after_a_held_sing_cue_are_not_a_cued_title() {
        for fragments in [
            "Let us sing hymn || Amen.",
            "Let us stand and sing || Hallelujah!",
            "let us sing || praise the Lord, church",
            "let's sing || Amen",
            "We will sing hymn || let us all stand",
            "Let us sing in the spirit || Hallelujah",
        ] {
            let found = spotted(fragments);
            assert!(
                !found.iter().any(|query| query.starts_with("title")),
                "{fragments}: {found:?}"
            );
        }
    }

    #[test]
    fn a_title_after_a_held_sing_cue_still_queues_or_cards() {
        assert_eq!(spotted("We'll close with || The Doxology"), ["card The Doxology"]);
        assert_eq!(spotted("next song is || 10,000 Reasons"), ["card 10,000 Reasons"]);
        assert_eq!(
            spotted("Let's sing How Great || Is Our God").last().map(String::as_str),
            Some("title How Great Is Our God")
        );
        assert!(spotted("the choir will now sing || Blessed Assurance")
            .iter()
            .all(|query| query.ends_with("Blessed Assurance")));
    }

    #[test]
    fn a_hymn_number_before_a_bible_book_is_a_chapter() {
        assert_eq!(spotted("hymn 2 || Corinthians 5 17"), Vec::<String>::new());
        assert_eq!(spotted("let us sing hymn four || Amen."), ["hymn 4"]);
        assert_eq!(spotted("let us sing hymn four || Mark my words"), ["hymn 4"]);
    }

    #[test]
    fn singing_talk_is_not_a_title() {
        for text in [
            "as we sing, let us give our offering",
            "as we sing || ushers please come forward",
            "Let us sing in the spirit",
            "Let us sing to God a new song.",
            "Let us sing unto the Lord a new song",
            "Let us sing with joy || because God is good",
        ] {
            assert_eq!(spotted(text), Vec::<String>::new(), "{text}");
        }
    }

    #[test]
    fn the_choir_will_sing_a_title() {
        let found = spotted("the choir will sing Blessed Assurance");
        assert!(!found.is_empty());
        assert!(found.iter().all(|query| query.ends_with("Blessed Assurance")));
    }

    #[test]
    fn leading_spaces_and_multibyte_text_after_a_held_number_do_not_panic() {
        let mut spotter = SongSpotter::new();
        let t0 = Instant::now();
        spotter.spot_at("hymn 2", t0);
        let later = t0 + Duration::from_secs(1);
        let tail = "é".repeat(34);
        assert_eq!(spotter.spot_at(&format!("   John 3 16 {tail}"), later), vec![]);
    }

    #[test]
    fn real_titles_after_a_cue_still_give_a_title_or_card() {
        for fragments in [
            "let us sing to God be the glory",
            "let us sing In Christ Alone",
            "let us sing To God Be the Glory",
            "as we sing amazing grace",
            "let us sing || I Surrender All",
            "let us sing || Turn Your Eyes Upon Jesus",
            "let us sing || Now Thank We All Our God",
            "we will sing || We Have An Anchor",
            "let us sing || Stand Up Stand Up For Jesus",
        ] {
            let found = spotted(fragments);
            assert!(
                found.iter().any(|query| query.starts_with("title") || query.starts_with("card")),
                "{fragments}: {found:?}"
            );
        }
    }

    #[test]
    fn fixed_probes_still_give_no_cued_title() {
        for fragments in [
            "Let us sing hymn || Amen.",
            "Let us stand and sing || Hallelujah!",
            "let us sing || praise the Lord, church",
            "let's sing || Amen",
            "We will sing hymn || let us all stand",
            "Let us sing in the spirit || Hallelujah",
            "as we sing, let us give our offering",
            "as we sing || ushers please come forward",
            "Let us sing to God a new song.",
            "Let us sing unto the Lord a new song",
        ] {
            let found = spotted(fragments);
            assert!(
                !found.iter().any(|query| query.starts_with("title")),
                "{fragments}: {found:?}"
            );
        }
    }

    #[test]
    fn a_hymn_number_said_again_after_a_correction_is_the_one_that_counts() {
        for (said, expected) in [
            ("hymn ten, no, eleven", "hymn 11"),
            ("not hymn ten, it's hymn eleven", "hymn 11"),
            ("hymn 245, I mean 254", "hymn 254"),
            ("Hymn 245. Sorry, 254.", "hymn 254"),
            ("let's sing hymn 45, no wait, 54", "hymn 54"),
            ("hymn 245, rather 254", "hymn 254"),
            ("hymn 245, I meant 254", "hymn 254"),
            ("hymn 245, pardon, 254", "hymn 254"),
            ("hymn 245, correction, 254", "hymn 254"),
            ("hymn 245, I mean hymn 254", "hymn 254"),
        ] {
            assert_eq!(spotted(said), [expected], "{said}");
        }
    }

    #[test]
    fn a_correction_word_with_no_number_after_it_keeps_the_hymn() {
        for said in [
            "let us sing hymn 245. Sorry about that, the mic.",
            "let us sing hymn 245, sorry, 3 verses only",
            "hymn 245, I mean 2 people",
        ] {
            assert_eq!(spotted(said), ["hymn 245"], "{said}");
        }
        assert_eq!(spotted("hymn 245, I mean 254"), ["hymn 254"]);
        assert_eq!(spotted("Hymn 245. Sorry, 254."), ["hymn 254"]);
    }

    #[test]
    fn a_correction_word_ending_a_fragment_holds_the_number_for_the_fix() {
        assert_eq!(spotted("hymn 245, sorry || 254"), ["hymn 254"]);
        assert_eq!(spotted("hymn ten, no, wait || 12"), ["hymn 12"]);
        assert_eq!(spotted("hymn 245, I mean || hymn 254."), ["hymn 254"]);
        assert_eq!(spotted("hymn 245, no wait. || 254"), ["hymn 254"]);
        assert_eq!(spotted("hymn 245, sorry || amen"), ["hymn 245"]);
        assert_eq!(spotted("hymn 245, sorry || 2 people came"), ["hymn 245"]);
        assert_eq!(spotted("hymn 2, sorry || Corinthians 5 17"), Vec::<String>::new());
    }

    #[test]
    fn a_hymn_held_for_a_correction_is_a_card_when_the_next_fragment_comes_late() {
        let mut spotter = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(spotter.spot_at("hymn 245, sorry", t0), vec![]);
        let found = spotter.spot_at("amen", t0 + Duration::from_secs(15));
        assert!(matches!(&found[..], [SongQuery::HymnCard { number: 245, .. }]));
    }

    #[test]
    fn corrections_that_only_look_like_one_do_not_hold_a_number() {
        assert_eq!(spotted("let us sing hymn 245. Sorry about that, the mic."), ["hymn 245"]);
        assert_eq!(spotted("hymn 245, I mean 2 people"), ["hymn 245"]);
        assert_eq!(spotted("Hymn 245. Sorry, 254."), ["hymn 254"]);
        assert_eq!(spotted("let us sing hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
        assert_eq!(spotted("hymn 45 not 46"), ["hymn 45"]);
    }

    #[test]
    fn a_correction_in_the_next_fragment_gives_the_corrected_hymn() {
        assert_eq!(spotted("hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
        assert_eq!(spotted("hymn 245 || I mean 254."), ["hymn 245", "hymn 254"]);
        // A fix that could go on ("thirty" then "four") is a card, not a hymn number.
        assert_eq!(spotted("hymn twenty || sorry, thirty"), ["card hymn 30"]);
    }

    #[test]
    fn a_correction_with_no_hymn_before_it_gives_nothing() {
        assert_eq!(spotted("sorry, 254"), Vec::<String>::new());
        // A "no," right after a number that went out takes it back.
        assert_eq!(spotted("hymn 245 || no, 254"), ["hymn 245", "hymn 254"]);
    }

    #[test]
    fn talk_after_a_hymn_number_is_not_a_correction() {
        assert_eq!(spotted("hymn 245 and no more"), ["hymn 245"]);
        assert_eq!(spotted("hymn 45, not 46 people"), ["hymn 45"]);
        assert_eq!(spotted("hymn 3, no one came"), ["hymn 3"]);
        assert_eq!(spotted("hymn 245 || sorry, 3 people"), ["hymn 245"]);
    }

    #[test]
    fn a_held_hymn_number_is_kept_when_the_next_reference_stands_alone() {
        assert_eq!(spotted("let us sing hymn 5 || John 3 16 says"), ["hymn 5"]);
        assert_eq!(spotted("hymn 2 || Corinthians 5 17"), Vec::<String>::new());
        assert_eq!(spotted("let us sing hymn four || Amen."), ["hymn 4"]);
    }

    #[test]
    fn a_song_part_anywhere_in_the_words_is_not_a_title() {
        for text in [
            "let's sing verse two again",
            "let us sing the last verse",
            "let us sing the chorus again",
            "let us sing the bridge",
            "let us sing stanza three",
            "let us sing the refrain",
        ] {
            assert_eq!(spotted(text), Vec::<String>::new(), "{text}");
        }
    }

    #[test]
    fn an_adverb_or_our_hearts_after_a_call_to_sing_is_not_a_title() {
        for text in [
            "let us sing joyfully unto the Lord",
            "let us sing from our hearts",
            "let us sing like we mean it",
        ] {
            assert_eq!(spotted(text), Vec::<String>::new(), "{text}");
        }
    }

    #[test]
    fn lowercase_titles_that_look_like_talk_still_give_a_title_or_card() {
        for text in [
            "let us sing from the inside out",
            "let us sing in Christ alone",
            "let us sing to God be the glory",
            "let us sing like a river glorious",
            "let us sing joyful joyful we adore thee",
            "let us sing holy holy holy",
        ] {
            let found = spotted(text);
            assert!(
                found.iter().any(|query| query.starts_with("title") || query.starts_with("card")),
                "{text}: {found:?}"
            );
        }
    }

    #[test]
    fn a_correction_after_a_held_title_does_not_queue_the_title() {
        for fragments in [
            "let us sing Amazing Grace || no sorry, Blessed Assurance",
            "Let's sing How Great Thou Art || actually, no, Blessed Assurance",
            "Let us sing Holy Holy Holy || no no not that one",
            "Let's sing How Great Thou Art || wait, wait",
            "Let us sing || Amazing Grace || no, How Great Thou Art",
            "Let's sing Amazing Grace || not that one, Blessed Assurance",
            "Let us sing Amazing Grace, sorry, Blessed Assurance",
            "Let us sing Amazing Grace || Sorry",
        ] {
            let found = spotted(fragments);
            assert!(
                !found.iter().any(|query| query.starts_with("title")),
                "{fragments}: {found:?}"
            );
        }
    }

    #[test]
    fn the_title_after_a_correction_is_the_one_heard() {
        assert_eq!(
            spotted("let us sing Amazing Grace || no sorry, Blessed Assurance"),
            ["card Amazing Grace", "card Blessed Assurance"]
        );
        assert_eq!(
            spotted("Let us sing Amazing Grace, sorry, Blessed Assurance"),
            ["card Blessed Assurance"]
        );
        assert_eq!(
            spotted("Let us sing Holy Holy Holy || no no not that one"),
            ["card Holy Holy Holy"]
        );
    }

    #[test]
    fn a_title_that_goes_on_after_a_cut_still_joins() {
        assert_eq!(
            spotted("Let's sing How Great || Thou Art").last().map(String::as_str),
            Some("title How Great Thou Art")
        );
        assert_eq!(
            spotted("Let us sing || Amazing Grace || let us stand").last().map(String::as_str),
            Some("title Amazing Grace")
        );
    }

    #[test]
    fn a_hymn_number_can_grow_more_than_once() {
        assert_eq!(spotted("hymn four || hundred and || six"), ["hymn 406"]);
        assert_eq!(spotted("hymn four || hundred || and six"), ["hymn 406"]);
        assert_eq!(spotted("we will sing hymn 2 || hundred and || six"), ["hymn 206"]);
        assert_eq!(spotted("hymn || number || 3 || hundred and || twelve"), ["hymn 312"]);
    }

    #[test]
    fn a_number_that_stops_growing_goes_out_once_and_late_is_a_card() {
        assert_eq!(spotted("hymn four || hundred and || amen"), ["hymn 400"]);
        let mut spotter = SongSpotter::new();
        let t0 = Instant::now();
        assert_eq!(spotter.spot_at("hymn four", t0), vec![]);
        assert_eq!(spotter.spot_at("hundred and", t0 + Duration::from_secs(2)), vec![]);
        let late = spotter.spot_at("amen", t0 + Duration::from_secs(15));
        assert!(matches!(&late[..], [SongQuery::HymnCard { number: 400, .. }]));
    }

    #[test]
    fn a_bare_no_or_a_lone_correction_word_makes_the_next_number_a_fix() {
        assert_eq!(spotted("hymn 245 no 254"), ["hymn 254"]);
        assert_eq!(spotted("hymn 245 || no || 254"), ["hymn 245", "hymn 254"]);
        assert_eq!(spotted("Hymn 245 || Sorry || 254"), ["hymn 245", "hymn 254"]);
        assert_eq!(spotted("hymn 245 || no || 3 people"), ["hymn 245"]);
    }

    #[test]
    fn a_no_that_is_not_a_correction_changes_nothing() {
        assert_eq!(spotted("hymn 45 not 46"), ["hymn 45"]);
        assert_eq!(spotted("hymn 245, no, 3 verses only"), ["hymn 245"]);
        assert_eq!(spotted("number 5 no problem"), Vec::<String>::new());
        assert_eq!(spotted("hymn 245 no problem"), ["hymn 245"]);
    }

    #[test]
    fn lowercase_function_word_phrases_are_not_titles() {
        for fragments in [
            "Let us all rise and sing to the glory of God",
            "Let us sing || to the glory of God || in this place",
            "the closing hymn will be sung by the choir",
            "Let us sing hymn || after the announcements",
        ] {
            assert_eq!(spotted(fragments), Vec::<String>::new(), "{fragments}");
        }
    }

    #[test]
    fn a_capital_after_a_function_word_can_still_open_a_title() {
        for fragments in [
            "let us sing to God be the glory",
            "let us sing in Christ alone",
            "let us sing from the inside out",
            "let us sing || To God Be the Glory",
        ] {
            let found = spotted(fragments);
            assert!(!found.is_empty(), "{fragments}");
        }
    }

    #[test]
    fn a_title_followed_by_a_correction_word_never_queues() {
        for fragments in [
            "Let us sing Amazing Grace, sorry",
            "Let us sing Amazing Grace, sorry, || let us stand",
            "Let us sing Amazing Grace, sorry || Blessed Assurance",
            "Let us sing Amazing Grace, I mean || Blessed Assurance",
        ] {
            let found = spotted(fragments);
            assert!(
                !found.iter().any(|query| query == "title Amazing Grace"),
                "{fragments}: {found:?}"
            );
        }
        assert_eq!(spotted("Let us sing Amazing Grace, sorry"), ["card Amazing Grace"]);
        let fix = spotted("Let us sing Amazing Grace, sorry || Blessed Assurance");
        assert_eq!(fix, ["card Amazing Grace", "card Blessed Assurance"]);
    }

    #[test]
    fn a_whole_title_before_a_full_stop_still_queues() {
        assert_eq!(spotted("Let us sing Amazing Grace. || Please stand."), ["title Amazing Grace"]);
    }

    /// What `text` gives, in short: "sure 145", "card 145" or "title".
    fn numbers_in(text: &str) -> Vec<String> {
        spot(text)
            .into_iter()
            .map(|query| match query {
                SongQuery::HymnNumber { number, .. } => format!("sure {number}"),
                SongQuery::HymnCard { number, .. } => format!("card {number}"),
                _ => "other".to_string(),
            })
            .collect()
    }

    #[test]
    fn a_song_number_said_on_its_own_is_heard() {
        for (text, want) in [
            ("Please take your song books, song number 145.", "sure 145"),
            ("Please, song number 145, let's stand.", "sure 145"),
            ("Now song number 210, everybody.", "sure 210"),
            ("Turn to song number 145.", "sure 145"),
            ("Let's take song number 145.", "sure 145"),
            ("Our next song is song number 145.", "sure 145"),
            // With no call, or under ten, it may be a place on a list.
            ("Song number 145.", "card 145"),
            ("Song number one hundred and forty five.", "card 145"),
            ("Song 145.", "card 145"),
            ("Song number 5.", "card 5"),
            ("Let us sing song number 5.", "card 5"),
            ("Next Sunday, song number 145.", "card 145"),
        ] {
            assert_eq!(numbers_in(text), [want], "{text}");
        }
        for text in [
            "Song number 12 on the list is my favourite.",
            "Song number 3 was too loud.",
            "We have done song number 12 already.",
            "The song number 145 people came forward.",
            "My song number 20 on the album.",
            "We sang song number 145 last week.",
            "Song 2 verse 3 says I am sick of love.",
            "Song of Solomon chapter 2.",
            "Song 12, 14 and 20 were nice.",
            "That song has 12 verses.",
            "Song 2.",
        ] {
            assert_eq!(numbers_in(text), [""; 0], "{text}");
        }
    }

    #[test]
    fn a_hymn_quoted_and_not_called_is_a_card() {
        for (text, want) in [
            ("If you look at hymn 200, it says when peace like a river.", "card 200"),
            ("If you turn to hymn 200, it says when peace like a river.", "card 200"),
            ("Hymn 200, the writer says when peace like a river.", "card 200"),
            ("Hymn 200 verse 2, it says, though Satan should buffet.", "card 200"),
            ("In hymn 200, Horatio Spafford says when peace like a river.", "card 200"),
            ("Turn to hymn 200, it says when peace like a river.", "sure 200"),
            ("Hymn 200, the one that says when peace like a river.", "sure 200"),
            ("Let us sing hymn 200, it is well with my soul.", "sure 200"),
            ("Join me in hymn 200.", "sure 200"),
        ] {
            assert_eq!(numbers_in(text), [want], "{text}");
        }
    }

    #[test]
    fn a_sentence_that_sends_people_to_a_book_or_quotes_a_verse_is_no_title() {
        for said in [
            "Turn to Isaiah.",
            "We're in Isaiah.",
            "Go to Proverbs.",
            "Open to Second Corinthians.",
            "The Word was with God, and the Word was God.",
        ] {
            assert_eq!(spotted(said), Vec::<String>::new(), "{said}");
        }
        for (said, title) in [
            ("Dare to Be a Daniel.", "Dare to Be a Daniel"),
            ("Abide with Me.", "Abide with Me"),
            ("Be Thou My Vision.", "Be Thou My Vision"),
        ] {
            assert_eq!(spotted(said), [format!("card {title}")], "{said}");
        }
    }

    #[test]
    fn a_capital_no_or_not_can_open_a_title() {
        for (said, title) in [
            ("Let us sing No Longer Slaves || let us stand", "No Longer Slaves"),
            (
                "Let us sing Not What My Hands Have Done || let us stand",
                "Not What My Hands Have Done",
            ),
        ] {
            assert_eq!(spotted(said).last(), Some(&format!("title {title}")), "{said}");
        }
    }

    #[test]
    fn no_and_not_as_corrections_do_not_open_a_title() {
        for said in [
            "Let us sing || no sorry, Blessed Assurance",
            "Let us sing || No, How Great Thou Art",
            "Let us sing || not that one",
            "Let us sing || Not that one, Blessed Assurance",
        ] {
            let found = spotted(said);
            assert!(!found.iter().any(|query| query.contains("No ")), "{said}: {found:?}");
            assert!(!found.iter().any(|query| query.starts_with("title")), "{said}: {found:?}");
        }
    }

    #[test]
    fn digit_by_digit_speech_is_never_read_as_its_first_digit() {
        // Three digits read out one at a time are the number. Two, or four, are too unsure.
        for (said, want) in [
            ("Hymn number 2, 1, 2.", vec![212]),
            ("Hymn number three, three, zero.", vec![330]),
            ("Hymn 4 0 6, let us stand", vec![406]),
            ("Hymn number 3, 4.", vec![]),
            ("Hymn number 2, 1, 2, 3.", vec![]),
            ("Hymn number 0, 1, 2.", vec![]),
        ] {
            assert_eq!(numbers(said), want, "{said}");
        }
        let mut spotter = SongSpotter::new();
        let mut found = Vec::new();
        for text in ["Hymn number...", "2", "1 2"] {
            found.extend(numbers_after(&mut spotter, text));
        }
        assert!(found.iter().all(|number| *number != 2), "{found:?}");
        assert_eq!(numbers("Hymn number 212"), [212]);
    }

    #[test]
    fn digits_read_out_across_fragments_are_one_number() {
        let said = |fragments: &[&str]| {
            let mut spotter = SongSpotter::new();
            let found: Vec<i32> =
                fragments.iter().flat_map(|text| numbers_after(&mut spotter, text)).collect();
            found
        };
        assert_eq!(said(&["Hymn number five,", "six, two."]), [562]);
        assert_eq!(said(&["Hymn number 2,", "1, 2."]), [212]);
        assert_eq!(said(&["Hymn number...", "2", "1 2."]), [212]);
        assert_eq!(said(&["Hymn, uh,", "45."]), [45]);
        for fragments in [
            &["Hymn number...", "2", "1 2"][..],
            &["Hymn number five,", "six, two, three."],
            &["Hymn 5,", "2, 3 verses only."],
            &["Hymn number 2,", "1, 2, go!"],
            &["Hymn double four", "five."],
        ] {
            assert_eq!(said(fragments), Vec::<i32>::new(), "{fragments:?}");
        }
    }

    #[test]
    fn a_hymn_number_is_read_however_its_digits_are_said() {
        for (said, want) in [
            ("Hymn three, nought, nine.", 309),
            ("Hymn five nought two.", 502),
            ("Hymn six o five.", 605),
            ("Hymn one-oh-one.", 101),
            ("Hymn 4-1-9.", 419),
            ("Hymn 6, 2, 1, let us stand.", 621),
            ("Hymn two double five.", 255),
            ("Hymn number double one four.", 114),
            ("Hymn two-fifty.", 250),
            ("Hymn three-sixty-five, please.", 365),
            ("Hymn 4 hundred and 9.", 409),
            ("Hymn four hundred, eighty two.", 482),
            ("Hymn one, oh, oh.", 100),
            ("Hymn five double oh.", 500),
            ("Hymn double four.", 44),
            ("Hymn, uh, 45.", 45),
            ("Hymn number, um, two, five, six.", 256),
            // Said again after a comma, digit by digit or whole.
            ("Hymn 60, six zero.", 60),
            ("Hymn number 145, one four five.", 145),
            ("Let us sing hymn 145, one four five, please.", 145),
            ("Hymn 245, two hundred and forty five.", 245),
        ] {
            assert_eq!(numbers(said), [want], "{said}");
        }
    }

    #[test]
    fn hymns_with_a_number_after_a_call_is_one_hymn() {
        assert_eq!(numbers("We will sing hymns number 44."), [44]);
        assert_eq!(numbers("Let us turn to hymns 312."), [312]);
        for said in [
            "We sang hymns 2 times this morning.",
            "Hymns 1 to 50 are about worship.",
            "The choir knows 300 hymns.",
            "We sing hymns, 3 of them every week.",
        ] {
            assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
        }
    }

    #[test]
    fn a_number_that_goes_on_past_its_reading_is_never_sure() {
        for said in [
            "Hymn three, nought, nought, nine.",
            "Hymn one two three four.",
            "Hymn 6-2-1-4.",
            "Hymn three, fifteen.",
            "Hymn two-forty-forty.",
            "Hymn 1,000.",
            "Hymn one oh",
            "Hymn double oh.",
        ] {
            assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
        }
        // A number after the comma that counts something, or a cry, is talk about the hymn.
        assert_eq!(numbers("Hymn 45, one of my favourites."), [45]);
        assert_eq!(numbers("Hymn 3, oh what a joy."), [3]);
    }

    #[test]
    fn him_with_a_number_said_straight_after_a_call_to_stand_is_a_hymn() {
        assert_eq!(numbers("Let us stand for him two, two, five."), [225]);
        assert_eq!(numbers("Let's all rise for him 503."), [503]);
        for said in [
            "Let us stand for him two minutes in silence.",
            "Stand for him, 1, 2, 3!",
            "Let us sing to him, 1, 2, 3, go!",
            "Let us kneel before him 5 minutes.",
            "Rise for him, a hundred people stood.",
            "Let us stand for him one more time.",
            "Rise for him 1, 2, 3, rise!",
            "We stand for him 7 days a week.",
        ] {
            assert_eq!(numbers(said), Vec::<i32>::new(), "{said}");
        }
    }

    #[test]
    fn a_title_cannot_start_with_as_or_while() {
        for said in [
            "Let us sing as the ushers come forward",
            "Let us sing while the children go out",
        ] {
            assert_eq!(titles(&[said]), Vec::<String>::new(), "{said}");
        }
    }

    #[test]
    fn talk_after_a_title_never_joins_it() {
        // "with" and "of" start talk as often as they finish a title, and a joined
        // title loses the library match the real one would get.
        for (said, title) in [
            (["Let us sing Great Is Thy Faithfulness", "of the Lord"], "Great Is Thy Faithfulness"),
            (["Let us sing How Great Thou Art", "with all our hearts"], "How Great Thou Art"),
        ] {
            let found = cued(&said);
            assert!(found.iter().all(|(text, _)| text == title), "{said:?}: {found:?}");
        }
    }

    #[test]
    fn thank_you_after_a_call_to_sing_is_not_a_title() {
        assert_eq!(titles(&["Let's sing", "Thank you"]), Vec::<String>::new());
        assert_eq!(titles(&["Let's sing", "Thanks"]), Vec::<String>::new());
    }

    #[test]
    fn a_held_hymn_number_that_turns_out_to_be_a_count_is_dropped() {
        for said in [
            ["Our next hymn is 2", "minutes long"],
            ["Let's sing hymn 2", "times"],
            ["Let us sing hymn 3", "people should come and lead"],
        ] {
            assert_eq!(numbers_by_fragment(&said), [], "{said:?}");
        }
        assert_eq!(numbers_by_fragment(&["Let's sing hymn 2", "Amazing Grace"]), [(1, 2)]);
        assert_eq!(numbers_by_fragment(&["Let's sing hymn 2", "and then"]), [(1, 2)]);
        assert_eq!(numbers_by_fragment(&["Let's sing hymn 2", "verses 1 and 3"]), [(1, 2)]);
        // A called number is not a count just because a plural follows it.
        for said in [
            ["Let's sing hymn 2", "brothers and sisters, please stand"],
            ["Let's sing hymn two", "brothers and sisters"],
            ["Our next hymn is 2", "friends"],
            ["Let's sing hymn 2", "children, please rise"],
        ] {
            assert_eq!(numbers_by_fragment(&said), [(1, 2)], "{said:?}");
        }
        assert_eq!(numbers_by_fragment(&["Let's sing hymn 2 children please rise"]), [(0, 2)]);
    }

    #[test]
    fn a_hedge_after_a_call_to_sing_takes_the_title_back() {
        for hedge in [
            "hmm, maybe not",
            "maybe not",
            "perhaps not",
            "on second thought",
            "or maybe",
            "Actually no",
            "oh wait",
            "no, sorry, not that one",
        ] {
            let found = cued(&["Let's sing Amazing Grace", hedge]);
            assert!(found.iter().all(|(_, cued)| !cued), "{hedge}: {found:?}");
        }
        assert_eq!(
            cued(&["Let's sing Amazing Grace", "Amazing grace how sweet the sound"]),
            [("Amazing Grace".into(), false), ("Amazing Grace".into(), true)]
        );
    }

    #[test]
    fn a_long_chain_of_title_corrections_reads_the_last_title() {
        let chain =
            format!("Let's sing Amazing Grace{}", ", sorry, Blessed Assurance".repeat(5000));
        assert_eq!(titles(&[&chain]), ["Blessed Assurance"]);
        let short = "Let's sing Amazing Grace, sorry, Way Maker, sorry, Blessed Assurance";
        assert_eq!(titles(&[short]), ["Blessed Assurance"]);
    }

    /// Every hymn number the spotter emits over the fragments, in order.
    fn hymns(fragments: &[&str]) -> Vec<i32> {
        let mut spotter = SongSpotter::new();
        fragments.iter().flat_map(|text| numbers_after(&mut spotter, text)).collect()
    }

    #[test]
    fn a_correction_phrase_replaces_a_hymn_number() {
        for said in [
            "hymn 245, my bad, 254",
            "hymn 245, pardon me, 254",
            "Let us sing hymn 245, let me correct myself, 254",
            "Let us sing hymn 245, I'm wrong, it's 254",
        ] {
            assert_eq!(hymns(&[said]), [254], "{said}");
        }
        // A one-digit fix could go on ("hymn 3" then "5"), so it is a card, not a queue.
        assert_eq!(hymns(&["Let's sing hymn 2", "my bad, hymn 3"]), Vec::<i32>::new());
        // The first number was already out, so the fix arrives as the second.
        assert_eq!(hymns(&["Let's sing hymn 245", "pardon me, 254"]), [245, 254]);
    }

    #[test]
    fn a_correction_phrase_replaces_a_title_without_junk() {
        for phrase in ["my bad", "I'm wrong", "pardon me", "let me correct myself", "sorry"] {
            let said = format!("let us sing Amazing Grace, {phrase}, Blessed Assurance");
            assert_eq!(cued(&[&said]), [("Blessed Assurance".into(), false)], "{said}");
        }
        let said = "let us sing Amazing Grace, I'm wrong, it's Blessed Assurance";
        assert_eq!(cued(&[said]), [("Blessed Assurance".into(), false)]);
        let across = cued(&["let us sing Amazing Grace", "my bad", "Blessed Assurance"]);
        assert!(across.iter().all(|(text, cued)| text != "Amazing Grace" || !cued), "{across:?}");
    }

    #[test]
    fn a_trailing_hedge_takes_a_title_back() {
        for tail in [
            ", maybe not",
            ", perhaps not",
            ", on second thought, no",
            ", on second thought no",
            ". Maybe not.",
        ] {
            let said = format!("Let's sing Amazing Grace{tail}");
            let found = cued(&[&said]);
            assert!(found.iter().all(|(_, cued)| !cued), "{said}: {found:?}");
        }
        for next in ["not now", "not today", "maybe later", "maybe not now, later"] {
            let found = cued(&["Let's sing Amazing Grace", next]);
            assert!(found.iter().all(|(_, cued)| !cued), "{next}: {found:?}");
            assert!(found.iter().all(|(text, _)| text == "Amazing Grace"), "{next}: {found:?}");
        }
    }

    #[test]
    fn a_trailing_hedge_takes_a_hymn_number_back() {
        for said in [
            "Let's sing hymn 2, maybe not",
            "Let's sing hymn 2, perhaps not",
            "Let's sing hymn 2, on second thought, no",
        ] {
            assert_eq!(hymns(&[said]), Vec::<i32>::new(), "{said}");
        }
    }

    #[test]
    fn a_held_hymn_number_survives_a_hymn_book_or_a_stand_up() {
        for (call, next) in [
            ("Let's sing hymn number 4", "of the Methodist hymn book"),
            ("let us sing hymn 7", "of our hymnal"),
            ("let's sing hymn two hundred", "of the SDA hymnal"),
            ("Our closing hymn is 9", "of the Sankey"),
            ("Let us sing hymn 9", "you may remain seated"),
            ("Let us sing hymn 9", "people of God, stand"),
            ("Let us sing hymn 9", "men and women stand"),
        ] {
            assert_eq!(hymns(&[call, next]).len(), 1, "{call} / {next}");
        }
        for (call, next) in [
            ("Our next hymn is 2", "minutes long"),
            ("Let's sing hymn 2", "times"),
            ("Let us sing hymn 3", "people should come and lead"),
        ] {
            assert!(hymns(&[call, next]).is_empty(), "{call} / {next}");
        }
    }

    #[test]
    fn words_after_a_hedge_make_no_title() {
        for next in ["maybe later we will", "maybe not now, we will", "not today we will"] {
            let found = cued(&["Let's sing Amazing Grace", next]);
            assert_eq!(found, [("Amazing Grace".into(), false)], "{next}");
        }
        let found = cued(&["Let's sing Amazing Grace", "maybe later, instead Blessed Assurance"]);
        assert_eq!(found.last(), Some(&("Blessed Assurance".into(), false)));
        let found = cued(&["Let's sing Amazing Grace. Not now. Let's sing Blessed Assurance."]);
        assert!(found.iter().all(|(text, _)| !text.starts_with("Let's")), "{found:?}");
    }

    #[test]
    fn a_title_said_in_place_of_another_is_a_card_in_every_form() {
        let one = cued(&["Let's sing Amazing Grace. My bad. Blessed Assurance."]);
        assert_eq!(one, [("Blessed Assurance".into(), false)]);
        let comma = cued(&["Let's sing Amazing Grace, my bad, Blessed Assurance"]);
        assert_eq!(comma, one);
        let split = cued(&["Let's sing Amazing Grace", "my bad", "Blessed Assurance"]);
        assert_eq!(split.last(), Some(&("Blessed Assurance".into(), false)));
        assert!(split.iter().all(|(_, cued)| !cued), "{split:?}");
    }

    /// Joins `first`, `mark` and `rest` the four ways a speaker punctuates, split
    /// the three ways a recogniser breaks fragments, in both cases. Calls `check`
    /// with the fragments as `||` text and the split (0 same, 1 before, 2 after).
    fn grid(first: &str, mark: &str, rest: &str, mut check: impl FnMut(&str, usize)) {
        for sep in [", ", ". ", " ", " - "] {
            for split in 0..3 {
                let text = match split {
                    0 => format!("{first}{sep}{mark}{sep}{rest}"),
                    1 => format!("{first} || {mark}{sep}{rest}"),
                    _ => format!("{first}{sep}{mark} || {rest}"),
                };
                check(&text, split);
                check(&text.to_lowercase(), split);
            }
        }
    }

    fn markers() -> Vec<(String, bool)> {
        crate::direct::parser::marker_texts()
    }

    #[test]
    fn grid_a_corrected_hymn_number_never_queues_the_first() {
        for (mark, _) in markers() {
            grid("Let us sing hymn 245", &mark, "254", |text, split| {
                let found = spotted(text);
                // Split before the marker, the first number is already out.
                if split != 1 {
                    assert!(!found.contains(&"hymn 245".to_owned()), "{text}: {found:?}");
                }
                let known = found.iter().all(|q| q == "hymn 254" || q == "hymn 245");
                assert!(known, "{text}: {found:?}");
            });
        }
    }

    #[test]
    fn grid_a_marker_closing_a_hymn_call_holds_the_number() {
        for (mark, _) in markers() {
            for text in [
                format!("Let us sing hymn 245, {mark}"),
                format!("Let us sing hymn 245. {mark}."),
                format!("let us sing hymn 245 - {mark}"),
            ] {
                let found = spotted(&text);
                assert!(found.is_empty(), "{text}: {found:?}");
            }
        }
    }

    #[test]
    fn grid_a_corrected_title_is_never_cued_as_the_first() {
        for (mark, _) in markers() {
            grid("Let's sing Amazing Grace", &mark, "Blessed Assurance", |text, split| {
                let found = spotted(text);
                if split != 1 {
                    let first = "title Amazing Grace".to_lowercase();
                    assert!(
                        found.iter().all(|q| q.to_lowercase() != first),
                        "{text}: {found:?}"
                    );
                }
                let cued = found.iter().filter(|q| q.starts_with("title"));
                let clean = cued.clone().all(|q| !q.to_lowercase().contains(&mark));
                assert!(clean, "{text}: {found:?}");
            });
        }
    }

    #[test]
    fn grid_c_a_hedge_makes_the_title_a_card() {
        for mark in hedge_texts() {
            grid("Let's sing Amazing Grace", &mark, "we will", |text, split| {
                // "no we will" with no pause is too close to "no one came" to hedge, and a
                // refusal only counts when it closes its clause.
                let loose = mark == "no" || crate::direct::parser::refusal_texts().contains(&mark);
                if loose && !text.contains([',', '.', '-']) {
                    return;
                }
                let found = spotted(text);
                if split != 1 {
                    assert!(found.iter().all(|q| !q.starts_with("title")), "{text}: {found:?}");
                }
                // A cue-less card or nothing; "no, we will" may read as a new title.
                assert!(found.iter().all(|q| !q.starts_with("title")), "{text}: {found:?}");
            });
        }
    }

    #[test]
    fn grid_c_a_hedge_drops_the_hymn_number() {
        for mark in hedge_texts() {
            grid("Let us sing hymn 245", &mark, "we will", |text, split| {
                // A refusal only counts when it closes its clause, so "that is wrong we will"
                // with no pause is talk.
                let loose = mark == "no" || crate::direct::parser::refusal_texts().contains(&mark);
                if loose && !text.contains([',', '.', '-']) {
                    return;
                }
                let found = spotted(text);
                if split != 1 {
                    assert!(!found.iter().any(|q| q.starts_with("hymn")), "{text}: {found:?}");
                }
            });
        }
    }

    #[test]
    fn grid_d_a_count_after_a_correction_is_not_a_hymn() {
        for (mark, _) in markers() {
            grid("Let us sing hymn 60", &mark, "3 of us came late", |text, _| {
                let found = spotted(text);
                assert!(!found.contains(&"hymn 3".to_owned()), "{text}: {found:?}");
            });
        }
    }

    #[test]
    fn grid_the_listed_markers_are_not_empty() {
        assert!(markers().len() > 20);
        assert!(hedge_texts().len() > 20);
    }

    #[test]
    fn grid_count_phrasings_after_a_correction_keep_the_first_number() {
        let nouns = [
            "announcements", "members", "things", "songs", "verses", "minutes", "people",
            "visitors", "items", "deacons", "guests", "prayers", "requests", "events",
            "children",
        ];
        for number in ["2", "3", "5"] {
            for modifier in ["more", "quick", "new", "extra", ""] {
                for noun in nouns {
                    let said = format!("hymn 60, sorry, {number} {modifier} {noun}");
                    assert_eq!(spotted(&said), ["hymn 60"], "{said}");
                }
            }
        }
        assert_eq!(spotted("hymn 60, sorry, 1 o'clock"), ["hymn 60"]);
        assert_eq!(spotted("hymn 60, sorry, 2 announcements"), ["hymn 60"]);
    }

    #[test]
    fn grid_unknown_words_between_two_hymn_numbers_queue_neither() {
        for word in ["eh", "ehm", "honestly", "listen", "brethren", "or", "um", "uh"] {
            let said = format!("hymn 60, {word}, 63");
            let got = spotted(&said);
            assert!(!got.contains(&"hymn 60".to_string()), "{said}: {got:?}");
        }
        for word in ["o", "church", "guys", "everyone", "brethren"] {
            let said = format!("hymn 60, sorry {word}, 63");
            assert_eq!(spotted(&said), ["hymn 63"], "{said}");
        }
    }

    #[test]
    fn apologies_and_make_that_pick_the_new_hymn_number() {
        for said in [
            "hymn 60, make that 63",
            "hymn 60, my apologies, 63",
            "hymn 60, apologies, 63",
            "hymn 60, I made a mistake, 63",
            "hymn 60, I'm so sorry, 63",
        ] {
            assert_eq!(spotted(said), ["hymn 63"], "{said}");
        }
    }

    #[test]
    fn a_bare_no_in_the_next_fragment_fixes_the_hymn_number() {
        assert_eq!(spotted("hymn 60 || no, 63"), ["hymn 60", "hymn 63"]);
        assert_eq!(spotted("hymn 60, sorry || everyone, 63"), ["hymn 63"]);
    }

    #[test]
    fn grid_unknown_fillers_before_a_title_do_not_cue_it() {
        for word in ["um", "eh", "ehm", "honestly", "brethren", "possibly"] {
            let said = format!("let's sing Amazing Grace, {word}, Blessed Assurance");
            let got = cued(&[&said]);
            assert!(got.iter().all(|(_, cued)| !cued), "{said}: {got:?}");
        }
        let got = cued(&["let's sing Amazing Grace, possibly"]);
        assert!(got.iter().all(|(_, cued)| !cued), "{got:?}");
    }

    #[test]
    fn a_capital_it_is_stays_in_a_title_after_a_correction() {
        for (said, title) in [
            ("let's sing Amazing Grace, sorry, It Is Well", "It Is Well"),
            ("let's sing Amazing Grace, sorry, It Is Finished", "It Is Finished"),
            ("let's sing Amazing Grace, sorry, It's Your Blood", "It's Your Blood"),
            ("let's sing Amazing Grace, sorry church, Blessed Assurance", "Blessed Assurance"),
        ] {
            let got = cued(&[said]);
            assert!(got.iter().any(|(t, _)| t == title), "{said}: {got:?}");
            assert!(got.iter().all(|(t, _)| !t.starts_with("church")), "{said}: {got:?}");
        }
    }

    #[test]
    fn a_title_fix_across_fragments_is_not_cued_like_one_fragment() {
        let one = cued(&["let's sing Amazing Grace, no, Blessed Assurance"]);
        let two = cued(&["let's sing Amazing Grace, no", "Blessed Assurance"]);
        assert!(two.iter().all(|(_, cued)| !cued), "{two:?}");
        assert!(one.iter().all(|(_, cued)| !cued), "{one:?}");
    }

    #[test]
    fn plain_hymn_calls_still_queue() {
        assert_eq!(spotted("Let us sing hymn 245"), ["hymn 245"]);
        assert_eq!(spotted("hymn 245 || 245"), ["hymn 245"]);
        assert_eq!(cued(&["Let's sing Amazing Grace."]), [("Amazing Grace".to_string(), true)]);
    }

    #[test]
    fn a_plan_word_makes_a_second_hymn_number_a_card() {
        // Said in one fragment, the connector adds the second number as a card.
        for said in [
            "hymn 60 and 63",
            "hymn 60 then 63",
            "hymn 60, then 63",
            "hymn 60 and then 63",
            "hymn 60, after that 63",
            "hymn 60 followed by 63",
        ] {
            assert_eq!(spotted(said), ["hymn 60", "card hymn 63"], "{said}");
        }
        // The same connector opening the next fragment adds it too.
        for said in ["hymn 60 || then 63 || amen", "hymn 60 || followed by 63 || let us stand"] {
            assert_eq!(spotted(said), ["hymn 60", "card hymn 63"], "{said}");
        }
        assert_eq!(spotted("hymn 60 || then 63"), ["hymn 60", "card hymn 63"]);
        // A number alone in the next fragment has no cue, so it names nothing.
        assert_eq!(spotted("hymn 60 || 63"), ["hymn 60"]);
    }

    #[test]
    fn a_number_that_may_not_be_the_hymns_own_is_only_a_card() {
        for (said, want) in [
            ("Turn to page 250 in your hymnals.", "card hymn 250"),
            ("It is on page 250 in your hymn books.", "card hymn 250"),
            ("Let us sing song number 5.", "card hymn 5"),
            // The verse is quoted, not called.
            ("Hymn 45 verse 3 says it so well.", "card hymn 45"),
            ("Hymn 45, verse 3 is my favourite.", "card hymn 45"),
            ("Turn to number 250 in your hymnals.", "hymn 250"),
            ("Hymn 12 on page 250 in your hymnals.", "hymn 12"),
            ("Let us sing number 145.", "hymn 145"),
            ("We will sing song number 145 now.", "hymn 145"),
            ("Open your hymnals to song number 145.", "hymn 145"),
            ("Let us sing song number two hundred and. || six.", "hymn 206"),
            ("Let us sing hymn 45, verse 3 is the last.", "hymn 45"),
            ("Hymn 45 verse 3.", "hymn 45"),
        ] {
            assert_eq!(spotted(said), [want], "{said}");
        }
        for said in ["We will not sing song number 145.", "The choir sang song number 5."] {
            assert!(spotted(said).is_empty(), "{said}: {:?}", spotted(said));
        }
    }

    #[test]
    fn hymns_listed_for_another_day_are_only_cards() {
        for said in [
            "We will be singing hymn 300 and hymn 301 next Sunday.",
            "Hymn 300 and hymn 301 tomorrow.",
        ] {
            assert_eq!(spotted(said), ["card hymn 300", "card hymn 301"], "{said}");
        }
        assert_eq!(spotted("Let us sing hymn 300 and hymn 301."), ["hymn 300", "hymn 301"]);
    }

    #[test]
    fn a_count_of_stanzas_after_a_hymn_number_is_not_a_hymn() {
        for said in [
            "turn to hymn 245 in your hymnals, 3 stanzas",
            "hymn 245 in your hymnals, 4 verses",
            "hymnal number 245, 2 verses",
            "open your hymnals to number 245, 2 stanzas",
        ] {
            assert_eq!(spotted(said), ["hymn 245"], "{said}");
        }
        let got = spotted("page 245 in the hymnal, 3 stanzas only");
        assert!(!got.contains(&"hymn 3".to_string()), "{got:?}");
    }

    #[test]
    fn plain_hymn_calls_stay_queued_with_whatever_follows() {
        for (said, number) in [
            ("Let us sing hymn 60", 60),
            ("hymn 60, verse 3", 60),
            ("hymn 60, 3 verses only", 60),
            ("hymn 60, 3 stanzas", 60),
            ("hymn 245, Amazing Grace", 245),
            ("hymn number 60 || please stand", 60),
            ("hymn 60, please stand", 60),
            ("hymn 60, page 245", 60),
            ("hymn 60, the first and last stanza", 60),
            ("hymn 60, the first and last verse", 60),
            ("hymn 60, stanzas 1 and 3", 60),
            ("Our opening hymn is 25, please rise", 25),
            ("hymn 15, brothers and sisters, please stand", 15),
            ("hymn 60 || no, it's fine, sit down", 60),
            ("turn to hymn 245, 3 stanzas, then stand", 245),
            ("turn to hymn 245 in your hymnals, 3 stanzas", 245),
            ("hymn 245 in your hymnals, 4 verses", 245),
        ] {
            assert_eq!(spotted(said), [format!("hymn {number}")], "{said}");
        }
    }

    #[test]
    fn a_name_or_a_first_line_after_a_sung_title_keeps_the_cue() {
        for said in [
            "Let's sing Amazing Grace, Pastor Mensah will lead.",
            "Let's sing Amazing Grace, Brother Kofi will lead.",
            "Let's sing Amazing Grace, the choir will lead.",
            "Let's sing Amazing Grace, Sister Ama on the keys.",
            "Let's sing Amazing Grace, now Brother Kofi will lead.",
            "Let's sing Blessed Assurance, Deacon Yaw Boateng will pray after.",
            "Let's sing Great Is Thy Faithfulness, Elder Owusu Ansah on the piano.",
            "Let's sing Rock of Ages, Sister Adwoa Mensah leading.",
            "Let's sing Way Maker, Mrs Asante will lead.",
            "Let's sing How Great Thou Art, O Lord My God.",
        ] {
            let got = cued(&[said]);
            assert!(!got.is_empty() && got.iter().all(|(_, cued)| *cued), "{said}: {got:?}");
        }
    }

    #[test]
    fn a_filler_before_a_second_title_still_blocks_the_cue() {
        for said in [
            "Let's sing Amazing Grace, um, Blessed Assurance.",
            "Let's sing Amazing Grace, honestly, Blessed Assurance",
            "Let's sing Amazing Grace, possibly",
        ] {
            let got = cued(&[said]);
            assert!(got.iter().all(|(_, cued)| !cued), "{said}: {got:?}");
        }
        let got = cued(&["Let's sing Amazing Grace", "um, Blessed Assurance"]);
        assert!(got.iter().all(|(_, cued)| !cued), "{got:?}");
    }

    #[test]
    fn plain_title_calls_stay_cued() {
        for said in [
            "Let's sing Amazing Grace.",
            "Let's sing Amazing Grace together.",
            "Let's sing Amazing Grace, please stand.",
            "Let's sing Amazing Grace, God bless you.",
            "Let's sing Amazing Grace, then Blessed Assurance.",
            "Let's sing Amazing Grace, My Chains Are Gone.",
            "Let's sing It Is Well With My Soul.",
            "Let's sing Holy Holy Holy, Lord God Almighty.",
            "Let's sing Blessed Assurance, Jesus Is Mine.",
            "Let's sing How Great Thou Art, O Lord My God.",
            "Let's sing Amazing Grace, Pastor Mensah on the guitar.",
            "Let's sing Amazing Grace, Pastor Mensah will lead.",
            "Let's sing Amazing Grace, the choir will lead.",
            "Let's sing Amazing Grace, Sister Ama on the keys.",
            "Let's sing Great Is Thy Faithfulness, Elder Owusu Ansah on the piano.",
            "We'll close with Amazing Grace.",
        ] {
            let got = cued(&[said]);
            assert!(!got.is_empty() && got.iter().all(|(_, cued)| *cued), "{said}: {got:?}");
        }
        for fragments in [
            ["Let's sing Amazing Grace", "Brother Kofi will lead"],
            ["Let's sing How Great Thou Art", "O Lord My God"],
        ] {
            let got = cued(&fragments);
            assert!(got.last().is_some_and(|(_, cued)| *cued), "{fragments:?}: {got:?}");
        }
    }

    fn all_numbers(fragments: &[&str]) -> Vec<i32> {
        let mut spotter = SongSpotter::new();
        fragments
            .iter()
            .flat_map(|text| spotter.spot(text))
            .filter_map(|query| match query {
                SongQuery::HymnNumber { number, .. } => Some(number),
                SongQuery::HymnCard { .. } | SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
            })
            .collect()
    }

    #[test]
    fn a_connector_between_two_hymn_numbers_queues_only_the_first() {
        for connector in ["and", "then", "and then", "also", "followed by", "after that"] {
            let text = format!("hymn 60 {connector} 63");
            assert_eq!(all_numbers(&[&text]), [60], "{text}");
            let comma = format!("hymn 60, {connector} 63");
            assert_eq!(all_numbers(&[&comma]), [60], "{comma}");
        }
        assert_eq!(all_numbers(&["hymn 60 then 63 then 70"]), [60]);
        assert_eq!(all_numbers(&["hymn 245, all 4 stanzas"]), [245]);
    }

    #[test]
    fn a_second_number_after_unlisted_words_queues_neither_hymn() {
        for between in ["quietly", "my friend", "in the morning"] {
            let text = format!("hymn 60, {between}, 63");
            assert_eq!(all_numbers(&[&text]), Vec::<i32>::new(), "{text}");
        }
    }

    #[test]
    fn a_title_and_a_hymn_number_in_one_fragment_are_both_found() {
        let mut spotter = SongSpotter::new();
        let found = spotter.spot("Let us sing To God Be The Glory, then hymn 63");
        assert!(found.iter().any(|query| matches!(
            query,
            SongQuery::Title(title) if title.text == "To God Be The Glory" && title.cued
        )));
        assert!(found.iter().any(|query| matches!(
            query,
            SongQuery::HymnNumber { number: 63, .. }
        )));
    }

    #[test]
    fn a_composer_after_a_title_keeps_the_cue() {
        for text in [
            "Let us sing Amazing Grace by John Newton",
            "Let us sing Amazing Grace, by John Newton",
        ] {
            assert_eq!(cued(&[text]), [("Amazing Grace".into(), true)], "{text}");
        }
    }

    #[test]
    fn words_of_address_between_two_titles_leave_both_cards() {
        for between in ["my brother", "church", "everyone", "maybe"] {
            let text = format!("Let us sing Amazing Grace, {between}, Blessed Assurance");
            let got = cued(&[&text]);
            assert!(got.iter().all(|(_, cued)| !cued), "{text}: {got:?}");
        }
    }

    #[test]
    fn a_connector_between_two_titles_keeps_the_cue() {
        for connector in ["then", "and then", "followed by", "plus", "also", "next"] {
            let text = format!("Let us sing Amazing Grace, {connector} Blessed Assurance");
            let got = cued(&[&text]);
            assert!(got.first().is_some_and(|(_, cued)| *cued), "{text}: {got:?}");
        }
    }

    #[test]
    fn titles_do_not_glue_across_an_aside_fragment() {
        for aside in ["um", "uh", "er"] {
            let got = titles(&["Let us sing Amazing Grace", aside, "Blessed Assurance"]);
            assert_eq!(got, ["Amazing Grace", "Blessed Assurance"], "{aside}");
        }
        assert_eq!(
            titles(&["Let us sing Amazing Grace, Blessed Assurance"]),
            ["Amazing Grace Blessed Assurance"],
        );
    }

    #[test]
    fn a_title_held_behind_an_aside_is_released_when_nothing_follows() {
        let got = cued(&["Let us sing Amazing Grace, um,", "let us stand"]);
        assert_eq!(got.last(), Some(&("Amazing Grace".to_string(), true)));
    }

    #[test]
    fn a_second_hymn_with_its_own_word_after_an_aside_replaces_the_first() {
        for aside in ["let me check", "hold on a second", "no wait"] {
            let text = format!("hymn 120, {aside}, hymn 121");
            assert_eq!(all_numbers(&[&text]), [121], "{text}");
        }
        assert_eq!(all_numbers(&["hymn 120, then hymn 121"]), [120, 121]);
        for said in [
            "Let us sing hymn 300 first and then hymn 301.",
            "Hymn 300 please and hymn 301.",
            "Hymn 300 today, and hymn 301.",
            "Let us sing hymn 300 now then hymn 301.",
        ] {
            assert_eq!(all_numbers(&[said]), [300, 301], "{said}");
        }
    }

    fn shown_as_cards(fragments: &[&str], at: &[u64]) -> (Vec<i32>, Vec<i32>) {
        let mut spotter = SongSpotter::new();
        let t0 = Instant::now();
        let (mut queued, mut cards) = (Vec::new(), Vec::new());
        for (text, secs) in fragments.iter().zip(at) {
            for query in spotter.spot_at(text, t0 + Duration::from_secs(*secs)) {
                match query {
                    SongQuery::HymnNumber { number, .. } => queued.push(number),
                    SongQuery::HymnCard { number, .. } => cards.push(number),
                    SongQuery::Title(_) | SongQuery::HymnCode { .. } => {}
                }
            }
        }
        (queued, cards)
    }

    #[test]
    fn a_hymn_open_past_the_hold_window_is_a_card() {
        assert_eq!(shown_as_cards(&["please open to hymn", "43"], &[0, 19]), (vec![], vec![43]));
        assert_eq!(shown_as_cards(&["please open to hymn", "43"], &[0, 5]), (vec![43], vec![]));
    }

    #[test]
    fn a_held_title_is_cued_only_while_it_is_young_enough() {
        for (at, cued) in [(15, true), (70, false)] {
            let mut s = SongSpotter::new();
            let t0 = Instant::now();
            s.spot_at("let's sing Amazing Grace", t0);
            let late = s.spot_at("everyone stand.", t0 + Duration::from_secs(at));
            let any = late.iter().any(|query| matches!(query, SongQuery::Title(t) if t.cued));
            assert_eq!(any, cued, "{at}: {late:?}");
        }
    }

    #[test]
    fn a_held_hymn_stays_a_card_when_a_second_number_follows() {
        for talk in [
            &["hymn 5, uh,", "hymn 6"][..],
            &["Let us sing hymn 5, uh,", "number 6"],
            &["Let us sing hymn 5, uh,", "number 6, sorry"],
        ] {
            assert!(!all_numbers(talk).contains(&5), "{talk:?}");
        }
        assert_eq!(all_numbers(&["hymn 50, uh,", "Romans 8 28"]), [50]);
    }

    #[test]
    fn a_short_hymn_number_before_a_bare_number_is_a_card() {
        for talk in [&["hymn 4", "56"][..], &["hymn number 3", "15"], &["hymn 1", "23."]] {
            assert_eq!(all_numbers(talk), Vec::<i32>::new(), "{talk:?}");
        }
        assert_eq!(all_numbers(&["hymn 4.", "56"]), [4]);
        assert_eq!(all_numbers(&["hymn 4", "let us stand"]), [4]);
    }

    #[test]
    fn a_call_to_sing_now_beats_a_past_tense_tail() {
        assert_eq!(all_numbers(&["Let's sing hymn 72 that we sang last week"]), [72]);
        assert_eq!(all_numbers(&["Hymn 72 we sang last week"]), Vec::<i32>::new());
    }

    #[test]
    fn a_hymn_sung_every_week_is_a_card() {
        for (said, number) in [
            ("Every Sunday we sing hymn 5.", 5),
            ("Every morning I sing hymn 20.", 20),
            ("The choir, they sing hymn 20.", 20),
            ("We sing hymn 45, we pray, we go home.", 45),
            ("We sing hymn 1, hymn 2, we do praise and worship for one hour.", 2),
        ] {
            let found = spot(said);
            assert!(
                matches!(found[..], [SongQuery::HymnCard { number: n, .. }] if n == number),
                "{said}: {found:?}"
            );
        }
        for said in [
            "Now we sing hymn 20.",
            "This morning we sing hymn 20.",
            "Every one stand, we sing hymn 20.",
            "Let all the people sing hymn 20.",
            "We sing hymn 20, we stand to sing.",
            "We sing hymn 20, we do verses 1 and 3.",
        ] {
            assert_eq!(numbers(said), [20], "{said}");
        }
    }

    #[test]
    fn only_a_plain_call_to_sing_beats_a_past_tense_tail() {
        for talk in [
            "We didn't sing hymn 72 last week",
            "We couldn't sing hymn 72 last week",
            "I wanted us to sing hymn 72 last week but we didn't",
            "Remember when we would sing hymn 72 last year",
            "We will not sing hymn 72",
            "Don't sing hymn 72 yet",
            "Let's not sing hymn 72 today",
        ] {
            assert_eq!(all_numbers(&[talk]), Vec::<i32>::new(), "{talk}");
        }
        for talk in [
            "Let us sing hymn 72",
            "We'll sing hymn 72 as we did last week",
            "Today we shall sing hymn number 72, we sang it last week",
        ] {
            assert_eq!(all_numbers(&[talk]), [72], "{talk}");
        }
    }

    #[test]
    fn a_connected_number_is_a_card_and_the_first_still_queues() {
        for talk in [
            &["Hymn 120.", "and then 3", "of the elders will pray"][..],
            &["Let's sing hymn 120.", "and then 2", "ushers please come"],
            &["Hymn 120,", "and then 4", "of you will lead"],
        ] {
            assert_eq!(all_numbers(talk), [120], "{talk:?}");
        }
        assert_eq!(all_numbers(&["Hymn 120.", "and then 3", "let us stand"]), [120]);
        assert_eq!(all_numbers(&["Hymn 120.", "and then 3."]), [120]);
        assert_eq!(all_numbers(&["Hymn 120.", "and then 200"]), [120]);
        assert_eq!(spotted("Hymn 120. || and then 200"), ["hymn 120", "card hymn 200"]);
    }

    #[test]
    fn a_connector_releases_the_held_hymn_and_its_number_is_a_card() {
        let card = "card hymn 120";
        assert_eq!(spotted("Hymn 120, || and then 121"), [card, "hymn 120", "card hymn 121"]);
        let stand = spotted("Hymn 120, || and then 121 || let us stand");
        assert_eq!(stand, [card, "hymn 120", "card hymn 121"]);
        let hedged = spotted("hymn 60, um, || and 63 || amen");
        assert_eq!(hedged, ["card hymn 60", "hymn 60", "card hymn 63"]);
        // A connector with a hymn word of its own is a plain call.
        assert_eq!(spotted("Hymn 120, || and then hymn 121"), [card, "hymn 120", "hymn 121"]);
        assert_eq!(spotted("Let us sing hymn 120 and hymn 121"), ["hymn 120", "hymn 121"]);
        assert_eq!(all_numbers(&["Hymn 120,", "and then we will pray"]), [120]);
    }

    #[test]
    fn then_ends_a_title() {
        let said = "Let's sing How Great Thou Art then the offering";
        assert_eq!(titles(&[said]), ["How Great Thou Art"]);
    }

    #[test]
    fn sing_inside_another_word_does_not_make_a_call_or_a_negation() {
        for said in [
            "The choir is singing so we won't sing hymn 72",
            "Our singers won't sing hymn 72 today",
            "Since we're closing early we won't sing hymn 72",
        ] {
            assert_eq!(spotted(said), ["card hymn 72"], "{said}");
        }
        // A negation before "so" belongs to another clause.
        assert_eq!(spotted("We don't have much time, so our closing hymn is 72"), ["hymn 72"]);
        assert_eq!(spotted("Our closing hymn is 72"), ["hymn 72"]);
        assert_eq!(spotted("The singers will lead us, let's sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_negation_cancels_a_call_only_when_it_belongs_to_the_call() {
        for said in [
            "I don't know but let's sing hymn 72",
            "Don't be shy let's sing hymn 72",
            "If you don't have a hymnal let's sing hymn 72 from the screen",
            "Never mind let's sing hymn 72",
            "Isn't it wonderful let us sing hymn 72",
            "we won't skip it let's sing hymn 40",
        ] {
            assert!(spotted(said)[0].starts_with("hymn "), "{said}");
        }
        for said in [
            "We will not sing hymn 72",
            "Let's not sing hymn 72",
            "Don't sing hymn 72",
            "We won't sing hymn 72",
            "We never sing hymn 72",
            "I don't think we'll sing hymn 72",
            "We don't know if we will sing hymn 72",
        ] {
            assert!(!spotted(said).iter().any(|found| found.starts_with("hymn ")), "{said}");
        }
    }

    #[test]
    fn a_connected_number_is_a_card_whatever_its_digits_or_what_follows() {
        for number in ["1", "10", "12", "20", "40", "121", "200"] {
            let want = ["hymn 120".to_string(), format!("card hymn {number}")];
            let first = format!("and then {number}");
            for said in [
                format!("Hymn 120. || {first}"),
                format!("Hymn 120. || {first},"),
                format!("Hymn 120. || {first} || let us stand"),
                format!("Hymn 120. || {first} || um || amen"),
                format!("Hymn 120. || {first} || thank offerings from the youth"),
                format!("Hymn 120 and then {number}"),
                format!("Hymn 120 and then {number} || noon we close"),
            ] {
                assert_eq!(spotted(&said), want, "{said}");
            }
        }
    }

    #[test]
    fn a_connected_number_followed_by_talk_or_a_count_is_never_queued() {
        for next in [
            "minutes of prayer",
            "of the elders will pray",
            "days of fasting starts Monday",
            "more announcements",
            "more songs from the choir",
            "special numbers from the choir",
            "verses only",
            "noon we close",
        ] {
            for number in ["3", "12", "120"] {
                let said = format!("Hymn 120. || and then {number} || {next}");
                let found = spotted(&said);
                assert_eq!(found[0], "hymn 120", "{said}");
                assert!(!found[1..].iter().any(|f| f.starts_with("hymn ")), "{said}: {found:?}");
            }
        }
    }

    #[test]
    fn a_hymn_cue_after_a_connected_number_still_queues() {
        for next in ["amen", "let us stand", "please stand", "everyone please stand"] {
            let said = format!("Hymn 120. || and then 3 || {next}");
            assert_eq!(spotted(&said), ["hymn 120", "card hymn 3"], "{said}");
        }
        let cue = spotted("Hymn 120. || and then 3 || hymn 50");
        assert_eq!(cue.first().map(String::as_str), Some("hymn 120"));
        assert!(cue.contains(&"card hymn 3".to_string()), "{cue:?}");
        assert!(cue.contains(&"hymn 50".to_string()), "{cue:?}");
        assert_eq!(spotted("Hymn 120. || and then 3."), ["hymn 120", "card hymn 3"]);
    }

    #[test]
    fn a_hymn_correction_that_could_go_on_is_a_card() {
        for said in ["Hymn 72 || sorry, 2", "Hymn 72. || Sorry, 2", "hymn 72 || I mean 7"] {
            let found = spotted(said);
            assert!(!found[1..].iter().any(|f| f.starts_with("hymn ")), "{said}: {found:?}");
        }
        assert_eq!(spotted("hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
        assert_eq!(spotted("hymn 245, my bad, 254"), ["hymn 254"]);
    }

    #[test]
    fn a_time_phrase_after_the_hymn_sentence_does_not_make_it_past_talk() {
        assert_eq!(spotted("Hymn 72. Thank you to everyone who came last week"), ["hymn 72"]);
        assert_eq!(spotted("Hymn 72. We sang it last week."), ["card hymn 72"]);
        assert_eq!(spotted("Hymn 72, we sang it last week"), ["card hymn 72"]);
    }

    #[test]
    fn a_negation_before_the_number_makes_a_card_with_or_without_sing() {
        for said in [
            "We won't do hymn 72 today",
            "We'll skip hymn 72 today",
            "We will not use hymn 72 today",
            "We cannot sing hymn 72 today",
            "We can no longer sing hymn 72",
            "We no longer sing hymn 72",
            "We never do hymn 72 now",
        ] {
            assert_eq!(spotted(said), ["card hymn 72"], "{said}");
        }
        assert_eq!(spotted("hymn 45 not 46"), ["hymn 45"]);
        let two = spotted("let's sing hymn 72 and let's not sing hymn 73");
        assert_eq!(two, ["card hymn 73"]);
    }

    #[test]
    fn let_us_all_sing_is_a_call_even_after_a_negation() {
        for said in [
            "Let's all sing hymn 72",
            "Let us all sing hymn 72",
            "Let us all stand and sing hymn 72",
            "Don't be shy let's all sing hymn 72",
            "Isn't God good let us all stand and sing hymn 72",
            "Let's all sing hymn 72 that we sang last week",
        ] {
            assert_eq!(spotted(said), ["hymn 72"], "{said}");
        }
    }

    #[test]
    fn a_plain_single_call_is_unaffected_by_the_connector_rule() {
        assert_eq!(spotted("let us sing hymn 121"), ["hymn 121"]);
        assert_eq!(spotted("Let us sing hymn 120 and hymn 121"), ["hymn 120", "hymn 121"]);
        assert_eq!(spotted("hymn 120 || hymn 121"), ["hymn 120", "hymn 121"]);
    }

    #[test]
    fn a_correction_with_fewer_digits_that_ends_the_fragment_is_a_card() {
        assert_eq!(spotted("hymn 245, sorry, 25"), ["card hymn 25"]);
        assert_eq!(spotted("hymn 245 || sorry, 25"), ["hymn 245", "card hymn 25"]);
        assert_eq!(spotted("hymn 245 || sorry, 254"), ["hymn 245", "hymn 254"]);
        assert_eq!(spotted("hymn 245, sorry, 254"), ["hymn 254"]);
        assert_eq!(spotted("Hymn 72 || sorry, 27"), ["hymn 72", "hymn 27"]);
        assert_eq!(spotted("Hymn 72, sorry, 27"), ["hymn 27"]);
    }

    /// Every way to break `sentence` after a word, joined with " || ".
    fn splits(sentence: &str) -> Vec<String> {
        let words: Vec<&str> = sentence.split(' ').collect();
        (1..words.len())
            .map(|i| format!("{} || {}", words[..i].join(" "), words[i..].join(" ")))
            .collect()
    }

    fn queues_nothing(found: &[String]) -> bool {
        found.iter().all(|f| f.starts_with("card ") || f.starts_with("title "))
    }

    #[test]
    fn a_negated_call_in_the_previous_fragment_keeps_the_number_a_card() {
        for said in [
            "We won't sing || hymn 72",
            "we won't sing hymn || 72",
            "I don't think || we'll sing hymn 72",
            "We'll skip || hymn 72",
            "Last week we sang || hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
    }

    #[test]
    fn a_negated_sentence_split_at_every_word_never_queues() {
        for sentence in [
            "We won't sing hymn 72 today",
            "I don't think we'll sing hymn 72",
            "Last week we sang hymn 72",
            "We'll skip hymn 72 today",
        ] {
            for said in splits(sentence) {
                assert!(queues_nothing(&spotted(&said)), "{said}: {:?}", spotted(&said));
            }
        }
    }

    #[test]
    fn a_plain_call_split_at_every_word_still_queues_72() {
        let sentences = ["Let us sing hymn 72", "Our closing hymn is 72", "Please turn to hymn 72"];
        for sentence in sentences {
            for said in splits(sentence) {
                assert_eq!(spotted(&said), ["hymn 72"], "{said}");
            }
        }
    }

    #[test]
    fn the_previous_fragment_is_forgotten_when_old() {
        let t0 = Instant::now();
        let mut s = SongSpotter::new();
        s.spot_at("We won't sing", t0);
        let late = s.spot_at("Let us sing hymn 72", t0 + Duration::from_secs(12));
        assert_eq!(kinds(&late), [(72, true)]);
    }

    #[test]
    fn a_finished_sentence_does_not_carry_its_negation() {
        assert_eq!(spotted("We won't sing today. || Let us sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_second_number_after_a_connector_is_a_card_even_with_sing() {
        for said in [
            "we'll sing 2 || verses of hymn 63",
            "Hymn 120. || And then we'll sing 3 || of the choruses",
            "Hymn 120. || Then let's sing 4 || more songs",
            "Let's sing hymn 60 and then we'll sing 2 || verses of 63",
            "hymn 60 and then let's sing 2 || of the choir songs",
        ] {
            let found = spotted(said);
            // "hymn 63" has its own hymn word, so it may queue; a bare "63" may not.
            assert!(!found.contains(&"hymn 63".to_string()) || said.contains("hymn 63"), "{said}");
            let queued: Vec<_> = found.iter().filter(|f| f.starts_with("hymn ")).collect();
            for wrong in ["hymn 2", "hymn 3", "hymn 4"] {
                assert!(!queued.iter().any(|q| **q == wrong), "{said}: {found:?}");
            }
        }
    }

    #[test]
    fn hymn_60_and_sing_63_keeps_60_and_makes_63_a_card() {
        for said in ["hymn 60 and sing 63", "Let's sing hymn 60 and then sing 63"] {
            let found = spotted(said);
            assert!(found.contains(&"hymn 60".to_string()), "{said}: {found:?}");
            assert!(!found.contains(&"hymn 63".to_string()), "{said}: {found:?}");
        }
    }

    #[test]
    fn a_bare_number_after_sing_is_never_an_auto_queue_when_it_counts_verses() {
        assert!(!spotted("we'll sing 2 || verses of it").contains(&"hymn 2".to_string()));
    }

    #[test]
    fn a_correction_with_fewer_digits_is_a_card() {
        for said in [
            "hymn 245, sorry, twenty five",
            "hymn two forty five, sorry, twenty five",
            "hymn 245, sorry, 25, let us stand",
            "hymn 245, sorry, 25 verse 2",
            "Hymn 245 || sorry, 25 || let us stand",
        ] {
            assert!(!spotted(said).contains(&"hymn 25".to_string()), "{said}: {:?}", spotted(said));
        }
        assert_eq!(spotted("hymn 245, sorry, 254"), ["hymn 254"]);
    }

    #[test]
    fn a_correction_of_a_card_is_a_card() {
        let fixes =
            ["We won't sing hymn 72, sorry, 73", "We didn't sing hymn 72 last week || sorry, 73"];
        for said in fixes {
            assert!(!spotted(said).contains(&"hymn 73".to_string()), "{said}: {:?}", spotted(said));
        }
    }

    #[test]
    fn a_hymn_after_instead_of_rather_than_or_not_is_never_queued() {
        assert_eq!(spotted("let us sing hymn 73 instead of hymn 72"), ["hymn 73"]);
        assert_eq!(spotted("let us sing hymn 73 rather than hymn 72"), ["hymn 73"]);
        assert_eq!(spotted("let us sing hymn 73 not 72"), ["hymn 73"]);
        assert_eq!(spotted("let us sing hymn 73 not hymn 72"), ["hymn 73"]);
    }

    #[test]
    fn apostrophe_less_negations_and_later_negations_make_a_card() {
        for said in [
            "we wont sing hymn 72",
            "we dont sing hymn 72 today",
            "we cant sing hymn 72",
            "we didnt sing hymn 72",
            "we shouldnt sing hymn 72",
            "Hymn 72 won't be sung today",
            "We won't do hymn 72 today",
            "We cannot sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
        assert_eq!(spotted("we want to sing hymn 72"), ["hymn 72"]);
        assert_eq!(spotted("up front we will sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_negation_after_so_or_but_does_not_sink_a_plain_call() {
        for said in [
            "We have no choir today, so we will sing hymn 72",
            "We don't have much time, so our closing hymn is 72",
            "The choir won't be singing but we'll sing hymn 72",
        ] {
            assert_eq!(spotted(said), ["hymn 72"], "{said}");
        }
    }

    #[test]
    fn any_negation_in_the_clause_makes_the_number_a_card() {
        for said in [
            "I don't think the choir will sing hymn 72",
            "I don't think we have time to sing hymn 72",
            "We don't have enough time to sing hymn 72 today",
            "I don't know if the choir will sing hymn 72",
            "I wasn't sure that the choir would sing hymn 72",
            "We didn't get time last Sunday to sing hymn 72",
            "I don't think || the choir will sing hymn 72",
            "There's no better way to end than hymn 72",
            // Accepted: a card is one press, a wrong queue is not.
            "I can't wait to sing hymn 72",
            "Don't forget that we will sing hymn 72",
        ] {
            assert_eq!(spotted(said), ["card hymn 72"], "{said}");
        }
        assert_eq!(spotted("Don't be shy let's sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_negated_sentence_split_at_every_word_never_queues_whoever_sings() {
        for sentence in [
            "I don't think the choir will sing hymn 72",
            "I don't know if we will sing hymn 72",
            "I wasn't sure that we'll sing hymn 72",
        ] {
            for said in splits(sentence) {
                assert!(queues_nothing(&spotted(&said)), "{said}: {:?}", spotted(&said));
            }
        }
    }

    #[test]
    fn a_call_beats_finished_talk_in_the_fragment_before() {
        // A negation or past talk stays open until a sentence end, so a plain call is a card.
        for said in [
            "the choir couldn't make it || we will sing hymn 72",
            "I couldn't come last week || we will sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
        assert_eq!(spotted("the choir couldn't make it || let's sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_call_does_not_beat_a_negation_the_fragment_before_left_hanging() {
        for said in [
            "I don't think || we will sing hymn 72",
            "I don't know if || we'll sing hymn 72",
            "I'm not sure that || we will sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
    }

    #[test]
    fn a_call_in_the_fragment_before_counts_only_right_before_the_number() {
        for said in [
            "let us sing amazing grace || it reminds me of hymn 72 we sang last week",
            "Let us sing || Amazing Grace || hymn 72 we sang last week was lovely too",
            "Let us sing Amazing Grace || hymn 72 that we sang last week was lovely too",
        ] {
            assert!(!spotted(said).contains(&"hymn 72".to_string()), "{said}: {:?}", spotted(said));
        }
        assert_eq!(spotted("Let us sing || hymn 72 that we sang last week"), ["hymn 72"]);
        assert_eq!(spotted("Let us sing || hymn number 72"), ["hymn 72"]);
        assert_eq!(spotted("Let us sing hymn || 72"), ["hymn 72"]);
    }

    #[test]
    fn a_number_finishes_the_clause_it_was_said_in() {
        assert!(queues_nothing(&spotted("We will not sing hymn 72 || we will sing hymn 73")));
        assert_eq!(
            spotted("We won't sing hymn 72 || let us sing hymn 73"),
            ["card hymn 72", "hymn 73"]
        );
    }

    #[test]
    fn a_negation_is_carried_while_fragments_follow_within_twelve_seconds() {
        let t0 = Instant::now();
        for (times, queued) in [([0, 2, 4], false), ([0, 8, 16], false), ([0, 13, 16], true)] {
            let mut s = SongSpotter::new();
            s.spot_at("We won't sing", t0);
            s.spot_at("and the choir will lead us", t0 + Duration::from_secs(times[1]));
            let later = s.spot_at("with hymn 72", t0 + Duration::from_secs(times[2]));
            assert_eq!(kinds(&later), [(72, queued)], "{times:?}");
        }
    }

    #[test]
    fn a_negation_two_fragments_back_still_counts() {
        assert!(queues_nothing(&spotted("We didn't || get to sing || hymn 72")));
    }

    #[test]
    fn a_one_word_fragment_keeps_the_negation_before_it() {
        for said in [
            "We won't sing || um || hymn 72",
            "We won't sing || and || hymn 72",
            "I don't think || um || we'll sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
    }

    fn spotted_at(fragments: &[(&str, f64)]) -> Vec<String> {
        let mut spotter = SongSpotter::new();
        let t0 = Instant::now();
        let mut out = Vec::new();
        for &(text, secs) in fragments {
            for query in spotter.spot_at(text, t0 + Duration::from_secs_f64(secs)) {
                out.push(match query {
                    SongQuery::HymnNumber { number, .. } => format!("hymn {number}"),
                    SongQuery::HymnCard { number, .. } => format!("card hymn {number}"),
                    SongQuery::Title(t) if t.cued => format!("title {}", t.text),
                    SongQuery::Title(t) => format!("card {}", t.text),
                    SongQuery::HymnCode { code, .. } => format!("code {code}"),
                });
            }
        }
        out
    }

    #[test]
    fn a_hedge_before_a_call_split_at_a_pause_keeps_it_a_card() {
        for said in [
            "I don't really think || we'll sing hymn 72",
            "I really don't think personally || we will sing hymn 72",
            "I don't think that || given the time || we'll sing hymn 72",
            "I don't think, || we'll sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
    }

    #[test]
    fn a_comma_does_not_end_a_negation() {
        for said in [
            "I don't think, uh, we'll sing hymn 72.",
            "I don't think, honestly, the choir will sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
        }
    }

    #[test]
    fn a_negation_holds_across_a_pause_up_to_twelve_seconds() {
        let said = [("I don't think we have time to sing", 0.0), ("hymn 72", 10.5)];
        assert!(queues_nothing(&spotted_at(&said)), "{:?}", spotted_at(&said));
        let said = [("I don't think we have time to sing", 0.0), ("hymn 72", 13.0)];
        assert_eq!(spotted_at(&said), ["hymn 72"]);
    }

    #[test]
    fn a_title_after_a_negated_call_is_not_cued() {
        for said in [
            "I don't think we'll sing Amazing Grace.",
            "I don't think the choir will sing How Great Thou Art.",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
            assert!(spotted(said).iter().all(|found| found.starts_with("card ")), "{said}");
        }
    }

    #[test]
    fn a_call_the_choir_made_last_week_is_a_card() {
        assert_eq!(spotted("Last week the choir led us in hymn 72"), ["card hymn 72"]);
    }

    #[test]
    fn plain_calls_still_queue() {
        assert_eq!(spotted("Let us sing hymn 72."), ["hymn 72"]);
        assert_eq!(spotted("Our last hymn is 72"), ["hymn 72"]);
        assert_eq!(spotted("for our last hymn let us sing 72"), ["hymn 72"]);
        assert_eq!(spotted("Don't be shy let's sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_number_split_from_its_title_is_still_the_hymn() {
        for said in [
            "We will sing hymn || 72 Great is thy faithfulness.",
            "Hymn || 72 Great is thy faithfulness",
            "we will sing hymn || 72 great is thy faithfulness",
        ] {
            assert_eq!(spotted(said), ["hymn 72"], "{said}");
        }
        for said in [
            "We will sing hymn || 72 people came last week",
            "hymn || 2 things",
        ] {
            assert!(spotted(said).is_empty(), "{said}: {:?}", spotted(said));
        }
        // A number that does not open the fragment is no title for the hymn before it.
        let said = "Hymn 120. || then 2 ushers will collect the offering";
        assert_eq!(spotted(said), ["hymn 120"]);
    }

    #[test]
    fn talk_after_as_we_sing_is_no_title() {
        for said in [
            "Let us sing hymn 72. || And as we sing, ushers will come forward for the offering.",
            "As we sing, think about his greatness.",
        ] {
            assert!(spotted(said).iter().all(|found| !found.starts_with("title ")), "{said}");
        }
    }

    #[test]
    fn a_pronoun_before_a_comma_is_not_part_of_the_title() {
        assert_eq!(spotted("Let's sing it, Blessed Assurance."), ["title Blessed Assurance"]);
    }

    #[test]
    fn a_hymn_word_ending_past_talk_does_not_wait_for_its_number() {
        assert!(spotted("Last week the choir led us in hymn || 72").is_empty());
    }

    #[test]
    fn a_negation_that_does_not_govern_the_call_leaves_it_queued() {
        for said in [
            "Never mind, hymn 72",
            "Not 72, hymn 73",
            "Don't forget your envelopes as we sing hymn 72",
            "I don't think so, but we'll sing hymn 72",
            "I don't think so but we'll sing hymn 72",
            "Please stand and sing hymn 72",
            "I no go lie, we go sing hymn 72",
            "Let us sing hymn 72 and don't forget your envelopes",
        ] {
            let found = spotted(said);
            assert!(found.last().is_some_and(|f| f.starts_with("hymn ")), "{said}: {found:?}");
        }
    }

    #[test]
    fn a_negated_call_or_statement_with_a_negation_is_a_card() {
        for said in [
            "We are not singing hymn 72",
            "We will not sing hymn 72",
            "Let's not sing hymn 72",
            "Hymn 72 won't be sung today",
            "I'm not so sure we'll sing hymn 72",
            "It's not so easy to sing hymn 72",
            "We won't have so much time for hymn 72",
            "We have no choir today so we will sing hymn 72",
            "We don't have much time so our closing hymn is 72",
            "I don't think the hymn, uh, we'll sing hymn 72",
            "I'm not sure about the hymnal, uh, we'll sing hymn 72",
            "I don't think, uh, hymn 72 and hymn 73",
        ] {
            let found = spotted(said);
            assert!(!found.iter().any(|f| f.starts_with("hymn ")), "{said}: {found:?}");
        }
    }

    #[test]
    fn every_number_in_a_fragment_is_checked() {
        assert_eq!(
            spotted("We are not singing hymn 72. We will sing hymn 73."),
            ["card hymn 72", "hymn 73"]
        );
        assert!(!spotted("We will not sing hymn 72. Hymn 73 instead").contains(&"hymn 72".into()));
        assert!(!spotted("We won't sing hymn 72. Let us sing hymn 73").contains(&"hymn 72".into()));
        assert!(spotted("We won't sing hymn 72. Let us sing hymn 73").contains(&"hymn 73".into()));
        for said in [
            "Last week the choir led hymn 72 and hymn 73",
            "We won't sing || hymn 72 and hymn 73",
        ] {
            let found = spotted(said);
            assert!(!found.iter().any(|f| f.starts_with("hymn ")), "{said}: {found:?}");
        }
    }

    #[test]
    fn a_held_hymn_reads_what_comes_after_its_number() {
        for said in ["Hymn || 72 won't be sung today", "hymn || 72 is not for today"] {
            assert!(!spotted(said).iter().any(|f| f.starts_with("hymn ")), "{said}");
        }
        assert_eq!(
            spotted("Last week we sang hymn 105 and today we will sing hymn || 106").last(),
            Some(&"hymn 106".to_string())
        );
    }

    #[test]
    fn past_talk_reads_the_same_for_hymns_as_for_verses() {
        for said in [
            "Two weeks ago the choir led us in hymn 72",
            "Last week, and today I want to say, we sang hymn 72",
            "Hymn 72 last week",
        ] {
            let found = spotted(said);
            assert!(!found.iter().any(|f| f.starts_with("hymn ")), "{said}: {found:?}");
        }
        assert_eq!(spotted("We sang hymn 72 last week. Today let us sing hymn 73"), ["hymn 73"]);
    }

    #[test]
    fn a_title_from_a_carry_is_never_a_one_word_lyric() {
        for said in [
            "Let us sing Hosanna || Loud Hosanna the little children sang",
            "We will sing Amazing || Grace after the offering",
        ] {
            assert!(!spotted(said).iter().any(|f| f.starts_with("title ")), "{said}");
        }
        assert_eq!(
            spotted("Let us sing Amazing Grace || Okay, let us stand."),
            ["card Amazing Grace", "title Amazing Grace"]
        );
        assert_eq!(spotted("Let us sing this, Blessed Assurance."), ["title Blessed Assurance"]);
    }

    #[test]
    fn a_number_that_is_no_hymn_number_is_not_queued() {
        for said in [
            "We will sing hymn || 1 last time church",
            "We will sing hymn || 5 o'clock is closing time",
            "Our closing hymn is hymn 300 and twenty",
        ] {
            let found = spotted(said);
            let queued = |n: &str| found.contains(&format!("hymn {n}"));
            assert!(!(queued("1") || queued("5") || queued("300")), "{said}: {found:?}");
        }
    }

    #[test]
    fn a_hedged_or_negated_hymn_call_is_a_card() {
        for said in [
            "I don't think we sing hymn 72 today",
            "Make we no sing hymn 72",
            "Make we no sing hymn 72 today",
            "Let's never ever again sing hymn 72",
            "Hymn 72 we no go sing am",
            "Nobody should sing hymn 72",
            "No one should sing hymn 72",
            "None of us should sing hymn 72",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}: {:?}", spotted(said));
            assert!(!spotted(said).is_empty(), "{said}");
        }
        for said in [
            "Make we sing hymn 72",
            "Let's sing hymn 72",
            "We no dey sing hymn 72 again, sing hymn 73",
        ] {
            assert!(spotted(said).iter().any(|f| f.starts_with("hymn ")), "{said}");
        }
    }

    #[test]
    fn talk_before_the_comma_does_not_stop_a_hymn_call() {
        for said in [
            "The pastor said it was time, sing hymn 72",
            "I was told it was late, let us sing hymn 72",
        ] {
            assert_eq!(spotted(said), ["hymn 72"], "{said}");
        }
        assert!(queues_nothing(&spotted("We sang hymn 72 last week")));
    }

    #[test]
    fn a_hymn_hundred_at_the_end_of_a_fragment_waits_for_the_rest() {
        let found = spotted("Hymn 300 || and twenty");
        assert!(!found.contains(&"hymn 300".to_string()), "{found:?}");
        assert!(spotted("Hymn 100. || Amen").contains(&"hymn 100".to_string()));
    }

    #[test]
    fn a_number_before_oclock_or_a_clock_mark_is_not_a_hymn() {
        for said in [
            "Hymn 5 o'clock is closing time",
            "Hymn 5 || o'clock is closing time",
            "Hymn 5 o'clock",
            "Hymn 5 a.m.",
            "Hymn 5 p.m. is when we meet",
        ] {
            assert!(spotted(said).is_empty(), "{said}: {:?}", spotted(said));
        }
        assert_eq!(spotted("Let us sing hymn 12"), ["hymn 12"]);
    }

    #[test]
    fn a_negation_or_deferral_after_a_comma_makes_a_hymn_a_card() {
        for said in [
            "Hymn 72, we no go sing am",
            "Hymn 72, we are not singing it today",
            "Hymn 72, we will not sing it now",
            "Hymn 72, which we are not going to sing",
            "Hymn 72, we'll get to it next week",
            "Hymn 72, we no dey sing am today",
            "Hymn 72 next Sunday",
        ] {
            assert_eq!(spotted(said), ["card hymn 72"], "{said}");
        }
        for said in ["Hymn 72, we love this one", "Hymn 72, fear not", "Hymn 72, I shall not want"]
        {
            assert_eq!(spotted(said), ["hymn 72"], "{said}");
        }
    }

    #[test]
    fn a_hymn_call_follows_the_same_subject_and_pidgin_rules_as_a_verse() {
        for said in [
            "I don't think the children sing hymn 72 today",
            "I don't think you all sing hymn 72 today",
            "I'm not sure when we sing hymn 72",
            "We no dey sing hymn 72 today",
            "Mama no wan sing hymn 72",
            "We will sing hymn 72 next Sunday",
            "Not today, we sing hymn 72 next week",
        ] {
            assert_eq!(spotted(said), ["card hymn 72"], "{said}");
        }
        for said in [
            "Let us sing hymn 72",
            "Please stand and sing hymn 72",
            "Everybody sing hymn 72",
            "Don't be shy, everybody sing hymn 72",
            "Make we sing hymn 72",
            "Church, we sing hymn 72 now",
            "Una sing hymn 72",
        ] {
            assert_eq!(spotted(said), ["hymn 72"], "{said}");
        }
    }

    #[test]
    fn a_fragment_break_is_a_pause_for_the_subject_of_a_hymn_call() {
        assert_eq!(spotted("Don't be shy || we sing hymn 72"), ["hymn 72"]);
        assert_eq!(spotted("I don't have time || we sing hymn 72 now"), ["hymn 72"]);
        assert_eq!(spotted("Don't be shy we sing hymn 72"), ["card hymn 72"]);
        assert_eq!(spotted("I don't think || we sing hymn 72"), ["card hymn 72"]);
    }

    #[test]
    fn digits_and_words_agree_on_a_hundred_with_tens_after_it() {
        for fragments in [
            "Hymn three hundred || and twenty",
            "Hymn 300 || and twenty",
            "Let us sing hymn 300 || and twenty",
            "Let us sing hymn 300 || and 20",
            "Let us sing hymn 300 and twenty",
            "Our closing hymn is hymn 300 and twenty",
        ] {
            let found = spotted(fragments);
            assert!(found.contains(&"hymn 320".to_owned()), "{fragments}: {found:?}");
            assert!(!found.contains(&"hymn 300".to_owned()), "{fragments}: {found:?}");
        }
    }

    #[test]
    fn a_hymn_with_a_later_is_never_queued() {
        for said in [
            "Hymn 72, we'll come to it later",
            "We will sing hymn 72 later",
            "Hymn 72, not yet",
        ] {
            assert!(queues_nothing(&spotted(said)), "{said}");
        }
    }

    #[test]
    fn a_bare_tens_after_a_hundred_is_a_card_for_the_sum() {
        assert_eq!(spotted("Hymn 300 || 20"), ["card hymn 300", "card hymn 320"]);
        assert_eq!(spotted("Hymn 400 || and 5"), ["card hymn 400", "hymn 405"]);
    }

    #[test]
    fn a_verse_after_a_held_hundred_releases_it_once() {
        for fragments in ["Let us sing hymn 300 || Romans 8:28", "Hymn 300 || John 3:16"] {
            let found = spotted(fragments);
            assert_eq!(found.iter().filter(|f| *f == "hymn 300").count(), 1, "{found:?}");
        }
    }

    #[test]
    fn a_counted_noun_after_and_tens_leaves_the_hundred_a_card() {
        assert_eq!(spotted("Hymn 100 and 1 people came"), ["card hymn 100"]);
        assert_eq!(spotted("Hymn 100 and 20 people came"), ["card hymn 100"]);
    }

    #[test]
    fn a_hymn_in_past_talk_or_said_by_someone_else_is_not_a_call() {
        for said in [
            "Last week we sang hymn 72",
            "I remember hymn 12",
            "As we said last week, let us sing hymn 72",
        ] {
            let found = spotted(said);
            if said.starts_with("As we") {
                assert_eq!(found, ["hymn 72"], "{said}");
            } else {
                assert!(queues_nothing(&found), "{said}: {found:?}");
            }
        }
    }

    #[test]
    fn a_pidgin_no_before_a_sing_call_in_the_next_fragment_keeps_the_hymn_a_card() {
        let found = spotted("We no || sing hymn 72 today");
        assert!(queues_nothing(&found), "{found:?}");
        assert_eq!(spotted("Let us sing hymn 72"), ["hymn 72"]);
    }

    #[test]
    fn a_pidgin_no_before_a_comma_and_a_filler_keeps_the_hymn_a_card() {
        let found = spotted("Make we no, uh, sing hymn 72");
        assert!(queues_nothing(&found), "{found:?}");
        assert_eq!(spotted("Make we sing hymn 72"), ["hymn 72"]);
    }

    fn hymns_queued(fragments: &str) -> Vec<String> {
        spotted(fragments).into_iter().filter(|found| found.starts_with("hymn ")).collect()
    }

    #[test]
    fn a_deferral_or_refusal_after_a_held_hymn_is_read_as_one_fragment_reads_it() {
        for said in [
            "Hymn 72, || after the sermon",
            "Hymn 72, || we'll sing it after the sermon",
            "Hymn 72, || after the service",
            "Hymn 72, || later in the service",
            "Hymn 72, || it's not in the new hymnal",
            "Hymn 72, || e no dey for the book",
        ] {
            assert!(hymns_queued(said).is_empty(), "{said}: {:?}", spotted(said));
        }
        assert_eq!(spotted("Hymn 72, after the sermon"), ["card hymn 72"]);
        assert_eq!(spotted("Hymn 72, it is not in the new hymnal"), ["card hymn 72"]);
    }

    #[test]
    fn a_number_said_again_or_taken_back_in_the_next_fragment() {
        assert_eq!(hymns_queued("Hymn 72, || 72"), ["hymn 72"]);
        assert_eq!(hymns_queued("Hymn 72, || number 72"), ["hymn 72"]);
        assert_eq!(hymns_queued("Hymn 72, || not 72, 73"), ["hymn 73"]);
        assert_eq!(spotted("Hymn 72, not 72, 73"), ["hymn 73"]);
        assert_eq!(spotted("Hymn 72, not 72, number 73"), ["hymn 73"]);
    }

    #[test]
    fn a_round_hundred_with_and_tens_is_summed_with_or_without_a_comma() {
        for said in [
            "Hymn 300 || and 20",
            "Hymn 300, || and 20",
            "Hymn 300, and 20",
            "Let's sing hymn 300, and 20",
        ] {
            assert_eq!(spotted(said).last().map(String::as_str), Some("hymn 320"), "{said}");
            assert!(!spotted(said).iter().any(|found| found.contains(" 20")), "{said}");
        }
        for said in ["Hymn 300, || and 20 next week", "Hymn 300 || and 20 next week"] {
            assert!(hymns_queued(said).is_empty(), "{said}: {:?}", spotted(said));
            assert!(spotted(said).contains(&"card hymn 320".to_string()), "{said}");
        }
        assert_eq!(spotted("Hymn 100, verse 3"), ["hymn 100"]);
        assert_eq!(hymns_queued("Hymn 300 || and 2 more announcements"), ["hymn 300"]);
    }

    #[test]
    fn a_title_ending_on_a_comma_is_held_for_a_refusal_or_deferral() {
        for said in [
            "Let's sing Amazing Grace, we won't sing it today",
            "Let's sing Amazing Grace, || we won't sing it today",
            "Let's sing Amazing Grace, || later",
            "Let's sing Amazing Grace, || not now",
        ] {
            assert!(spotted(said).iter().all(|found| found.starts_with("card ")), "{said}");
        }
        for said in [
            "Let's sing Amazing Grace, || amen",
            "Let's sing Amazing Grace, church, || everybody stand",
            "Let's sing Abide With Me, || fast falls the eventide",
        ] {
            assert!(spotted(said).iter().any(|found| found.starts_with("title ")), "{said}");
            assert!(!spotted(said).iter().any(|found| found.contains("stand")), "{said}");
        }
    }

    #[test]
    fn a_time_word_inside_a_title_stays_in_it() {
        for title in [
            "I Know Who Holds Tomorrow",
            "Morning Has Broken",
            "Sweet Hour of Prayer",
            "Abide With Me",
            "Until Then",
            "Some Glad Morning",
        ] {
            assert_eq!(titles(&[&format!("Let's sing {title}")]), [title]);
        }
        assert_eq!(titles(&["Let's sing Amazing Grace after the sermon"]), ["Amazing Grace"]);
        assert_eq!(titles(&["Let's sing Amazing Grace next week"]), ["Amazing Grace"]);
        let named = titles(&["Let's sing Amazing Grace, Brethren, Blessed Assurance"]);
        assert_eq!(named, ["Amazing Grace"]);
    }

    #[test]
    fn a_lyric_or_a_refused_stanza_after_a_title_does_not_take_the_song_back() {
        assert_eq!(
            cued(&["Let's sing Because He Lives", "I can face tomorrow"]).last(),
            Some(&("Because He Lives".to_string(), true)),
        );
        assert_eq!(
            cued(&["Let's sing Blessed Assurance", "we're not singing the last verse"]).last(),
            Some(&("Blessed Assurance".to_string(), true)),
        );
        let found = cued(&["Let us sing Blessed Assurance and do not be late next week"]);
        assert!(found.iter().all(|(_, cued)| !cued), "{found:?}");
    }

    #[test]
    fn a_hymn_reads_the_words_after_it_as_a_verse_does() {
        for said in [
            "Hymn 72, it's not our hymn today",
            "Hymn 72 will not be sung",
            "Hymn 72, it's not in the new hymnal",
            "After the sermon we'll sing hymn 45.",
            "After the announcements we'll sing hymn 86",
            "On Easter Sunday we sing hymn 72",
        ] {
            assert_eq!(spotted(said).len(), 1, "{said}");
            assert!(spotted(said)[0].starts_with("card"), "{said}");
        }
        for (said, number) in [
            ("Let us sing hymn 72, it is not long", 72),
            ("Hymn 72, it's not a hard one", 72),
            ("Let us sing hymn 72, e no easy o", 72),
            ("Before we go, let's sing hymn 45", 45),
        ] {
            assert_eq!(spotted(said), [format!("hymn {number}")], "{said}");
        }
    }

    #[test]
    fn a_hymn_held_on_not_or_and_reads_the_next_fragment_as_one_would() {
        assert!(spotted("Hymn 72, not || 72, 73").iter().all(|found| found.starts_with("card")));
        assert!(spotted("Hymn 72, and || 73").contains(&"card hymn 73".to_owned()));
        assert!(spotted("Hymn 72, and || please stand.").contains(&"hymn 72".to_owned()));
        assert!(spotted("Hymn 72, they\u{2019}re not || singing it today")
            .iter()
            .all(|found| !found.starts_with("hymn")));
        assert!(spotted("Hymn 300, and || 20").contains(&"hymn 320".to_owned()));
        let both = spotted("Let us sing hymn 72, and || hymn 73");
        assert!(["hymn 72", "hymn 73"].iter().all(|said| both.contains(&said.to_string())));
    }

    #[test]
    fn a_title_that_ends_on_not_or_a_refusing_start_waits_for_the_next_fragment() {
        for (first, next) in [
            ("Let us sing Amazing Grace, not", "today"),
            ("Let us sing Amazing Grace, we\u{2019}re not", "singing it today"),
        ] {
            let got = cued(&[first, next]);
            assert!(got.iter().all(|(_, cued)| !cued), "{first}: {got:?}");
        }
    }

    #[test]
    fn a_refusal_clause_never_makes_a_title() {
        for second in [
            "actually we will not sing it, the choir will do the verses",
            "no, we are not singing that hymn today",
            "not this song, sorry",
        ] {
            let got = cued(&["Let's sing Amazing Grace", second]);
            let plain = got.iter().all(|(text, cued)| text == "Amazing Grace" && !cued);
            assert!(plain, "{second}: {got:?}");
        }
        let got = cued(&["Let's sing Amazing Grace", "we won't sing the last verse"]);
        assert!(got.iter().any(|(_, cued)| *cued), "{got:?}");
    }

    #[test]
    fn a_hymn_number_after_a_turn_to_him_with_me_is_a_hymn() {
        assert_eq!(numbers("Turn with me to him 459."), [459]);
        assert_eq!(numbers("Open with me to him 100."), [100]);
        assert_eq!(numbers("Let us all turn to him 300."), [300]);
        for talk in [
            "Turn to him in prayer for 2 minutes.",
            "Turn with me to him who loved us 2000 years ago.",
            "Open your heart to him 1 more time.",
            "Turn to him 7 days a week.",
            "Give him 5 cedis.",
        ] {
            assert_eq!(numbers(talk), Vec::<i32>::new(), "{talk}");
        }
    }

    #[test]
    fn a_number_called_in_the_fragment_after_a_hymn_book_is_a_hymn() {
        for (books, call, number) in [
            ("Brethren, kindly take your hymn book.", "We are singing 357.", 357),
            ("Please take your hymnals.", "We'll be singing 462.", 462),
            ("Brothers and sisters, reach for your hymn books.", "Let's go to 100.", 100),
            ("Kindly pick up the SDA hymnal.", "We are singing 108 this morning.", 108),
            ("Get your hymn books ready.", "Our first song is 300.", 300),
            ("Everybody take a hymnal.", "Turn to 250.", 250),
        ] {
            assert_eq!(numbers_by_fragment(&[books, call]), [(1, number)], "{books} / {call}");
        }
        for (books, talk) in [
            ("Take your hymn books.", "We have 3 visitors today."),
            ("Please take your hymnals.", "I want to share 2 things with you."),
            ("Take your hymnals.", "We are singing in 5 minutes."),
            ("Take your hymn books.", "Read with me John 3:16."),
            ("Open your hymnals.", "We are on page 12 of the bulletin."),
            ("My grandmother kept her hymn book for 40 years.", "She sang 3 songs every morning."),
        ] {
            assert_eq!(spotted(&format!("{books} || {talk}")), Vec::<String>::new(), "{books} / {talk}");
        }
    }

    #[test]
    fn a_title_announced_with_another_verb_than_sing_is_a_call() {
        for (said, title) in [
            ("The choir will now minister Balm in Gilead.", "Balm in Gilead"),
            ("Let's worship the King with Crown Him With Many Crowns.", "Crown Him With Many Crowns"),
            ("The praise team will now lead us in Great Is Thy Faithfulness.", "Great Is Thy Faithfulness"),
            ("The youth will bless us with Blessed Assurance.", "Blessed Assurance"),
            ("We'll be praising God with Rock of Ages this morning.", "Rock of Ages"),
            ("Sister Ama will take us through What a Friend We Have in Jesus.", "What a Friend We Have in Jesus"),
            ("The choir will usher us in with Standing on the Promises.", "Standing on the Promises"),
            ("Let us glorify God with Rock of Ages.", "Rock of Ages"),
        ] {
            assert_eq!(cued(&[said]), [(title.to_string(), true)], "{said}");
        }
        for talk in [
            "The Lord will bless us with peace in this new year.",
            "Let's worship the King with our whole heart.",
            "The elders will now lead us in prayer.",
            "The choir will minister to the sick after service.",
            "We praise God with the Holy Spirit in our midst.",
            "Pastor will take us through Romans this quarter.",
            "God has blessed us with Jesus Christ His Son.",
            "Moses will lead us into the Promised Land.",
        ] {
            assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
        }
    }

    #[test]
    fn a_group_spoken_to_before_the_call_is_a_singer() {
        for (said, title) in [
            ("Children, sing This Little Light of Mine.", "This Little Light of Mine"),
            ("Youth, give us Stand Up, Stand Up for Jesus.", "Stand Up Stand Up for Jesus"),
            ("Everybody, sing Amazing Grace.", "Amazing Grace"),
            ("Everybody, sing Amazing Grace with me.", "Amazing Grace"),
            ("Let's sing Blessed Assurance with us.", "Blessed Assurance"),
            ("Mummies, lead us in What a Friend We Have in Jesus.", "What a Friend We Have in Jesus"),
            ("Church, sing It Is Well With My Soul.", "It Is Well With My Soul"),
        ] {
            assert_eq!(cued(&[said]), [(title.to_string(), true)], "{said}");
        }
        for talk in [
            "Children, sing to the Lord a new song.",
            "Everybody, give us a clap offering.",
            "Youth, give us your attention for a moment.",
            "Church, sing it like you mean it.",
            "Mummies, lead us in the closing prayer.",
        ] {
            assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
        }
        for (said, title) in [("Let's sing Abide with me.", "Abide with me"), ("Let's sing Jesus Walk With Me.", "Jesus Walk With Me")] {
            assert_eq!(titles(&[said]), [title], "{said}");
        }
        assert_eq!(titles(&["Church, sing it with me."]), Vec::<String>::new());
    }

    #[test]
    fn a_few_words_about_the_song_can_stand_between_the_call_and_its_title() {
        for (said, title) in [
            ("Let's sing that old song, Softly and Tenderly.", "Softly and Tenderly"),
            ("Let's sing that old hymn, The Old Rugged Cross.", "The Old Rugged Cross"),
            ("We'll sing the hymn of the month, Great Is Thy Faithfulness.", "Great Is Thy Faithfulness"),
            ("Choir, give us that classic, Blessed Assurance.", "Blessed Assurance"),
            ("Let's sing our theme song, To God Be the Glory.", "To God Be the Glory"),
            ("Let us sing that beautiful hymn, It Is Well With My Soul.", "It Is Well With My Soul"),
        ] {
            assert_eq!(cued(&[said]), [(title.to_string(), true)], "{said}");
        }
        for talk in [
            "Let's sing that old song again.",
            "Let's sing that old song, Brother Kwame.",
            "Give us that classic, you know the one.",
            "Let's sing that song, Pastor Mensah, before you preach.",
        ] {
            assert_eq!(titles(&[talk]), Vec::<String>::new(), "{talk}");
        }
    }

    fn whole_titles(fragments: &[&str]) -> Vec<(String, bool, bool)> {
        let mut spotter = SongSpotter::new();
        fragments
            .iter()
            .flat_map(|text| spotter.spot(text))
            .filter_map(|query| match query {
                SongQuery::Title(title) => Some((title.text, title.cued, title.whole)),
                SongQuery::HymnNumber { .. } | SongQuery::HymnCard { .. } | SongQuery::HymnCode { .. } => None,
            })
            .collect()
    }

    #[test]
    fn a_title_said_alone_after_a_call_to_worship_is_a_guess() {
        for (lead, said, title) in [
            ("Everybody.", "'Tis so sweet to trust in Jesus.", "'Tis so sweet to trust in Jesus"),
            ("Clap your hands, church.", "Power in the blood.", "Power in the blood"),
            ("Let's go down on our knees.", "Fill my cup, Lord.", "Fill my cup, Lord"),
            ("Let's all stand.", "Great is thy faithfulness.", "Great is thy faithfulness"),
            ("Lift your voices, church.", "What a friend we have in Jesus.", "What a friend we have in Jesus"),
            ("All together now.", "Rock of ages.", "Rock of ages"),
            ("Everyone, on your feet.", "Standing on the promises.", "Standing on the promises"),
        ] {
            assert_eq!(whole_titles(&[lead, said]), [(title.to_string(), false, true)], "{lead} / {said}");
        }
        for talk in [
            &["The prophet wrote in Lamentations,", "Great is thy faithfulness."][..],
            &["How is your soul today?", "It is well."],
            &["When I was little my mother told me one thing.", "Jesus loves me."],
            &["Amazing grace!"],
            &["And the children sang,", "Jesus loves me."],
            &["Rock of ages."],
            &["Somebody say amen.", "Great is thy faithfulness."],
            &["Together, church!", "One thing alone may not look good."],
            &["Let us stand for the reading of God's word.", "The Lord is my shepherd."],
            &["Let's bow our heads for prayer.", "Lord, we thank you."],
            &["Let's all stand.", "We will read from Psalm 23."],
        ] {
            assert_eq!(titles(talk), Vec::<String>::new(), "{talk:?}");
        }
    }
}
