//! Spots hymn numbers and cued song titles for the app to resolve against its hymnals.

use std::sync::Arc;
use std::time::Instant;

use aho_corasick::AhoCorasick;

use crate::direct::detector::points_back;
use crate::direct::parser::{
    among as is_any, announces_later, ends_on_correction, explained_gap, negated, negates_after,
    puts_off, tokenize, with_carry, Carry, Kind, PutOff, Token, HOLD_LATE, HOLD_WINDOW,
};
use crate::hymnal_names::{hymnal_named, HymnalName};

mod calls;
mod codes;
mod counts;
mod cueless;
mod cues;
mod digits;
mod held_numbers;
mod held_titles;
mod hymn_word;
mod known_titles;
mod number_fixes;
mod numbers;
mod pending;
mod take_backs;
mod title_ends;
mod titles;
mod words;

pub use codes::plain_title;
pub use known_titles::TitleIndex;

use cueless::{
    announced_title, cueless_title, leads_in, one_sentence, title_before_order, title_then_call,
};
use cues::{
    cue_is_incomplete, cue_matcher, follows_time_word, gives_time, him_alone,
    homophone_is_licensed, names_a_hymn, names_no_song, names_no_song_part, names_singer,
    opens_call, said_alone, singer_in_clause, Cue, CUES, MAX_CUES, SHORT_NAMES, SINGERS,
    TITLE_ONLY_CUES,
};
use hymn_word::{hymn_word, number_after_singing, song_number};
use number_fixes::not_this_one_then;
use numbers::{connected_number, hymn_value, read_pending_number, tens_after};
use pending::{
    card, demote_first, into_card, open_and, releases_by_time, said, PendingHymn, PendingKind,
    PENDING_HYMN_TTL,
};
use take_backs::{ends_on_take_back, refuses, states_after_refusal};
use title_ends::{after_title_correction, strip_correction};
use titles::{
    cue_instead, described_title, read_title, tidy_titles, title_after_cue, title_queries,
    title_window,
};
use words::{
    has_pause_mark, last_words, pauses, sentence_tail_keep_comma, snippet_window, word_char, FILLER,
};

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
}

impl Default for SongSpotter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests;
