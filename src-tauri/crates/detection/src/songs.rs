//! Spots hymn numbers and cued song titles for the app to resolve against its hymnals.

use std::sync::Arc;
use std::time::Instant;

use aho_corasick::AhoCorasick;

use crate::direct::parser::{
    among as is_any, ends_on_correction, puts_off, tokenize, with_carry, Carry, Kind, PutOff,
    Token, HOLD_LATE, HOLD_WINDOW,
};
use crate::hymnal_names::{hymnal_named, HymnalName};

mod beside_number;
mod calls;
mod codes;
mod counts;
mod cue_scan;
mod cueless;
mod cues;
mod digits;
mod held_numbers;
mod held_titles;
mod hymn_word;
mod known_titles;
mod misheard;
mod near;
mod number_fixes;
mod numbers;
mod pending;
mod read_title;
mod take_backs;
mod title_ends;
mod titles;
mod words;

pub use codes::plain_title;
pub use known_titles::TitleIndex;

use cue_scan::Named;
use cueless::{
    announced_title, cueless_title, leads_in, one_sentence, title_before_order, title_then_call,
};
use cues::cue_matcher;
use number_fixes::not_this_one_then;
use numbers::{connected_number, hymn_value};
use pending::{
    card, demote_first, into_card, releases_by_time, said, PendingHymn, PendingKind,
    PENDING_HYMN_TTL,
};
use take_backs::ends_on_take_back;
use title_ends::strip_correction;
use titles::{cue_instead, tidy_titles, title_queries};
use words::{has_pause_mark, pauses, snippet_window, FILLER};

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
    HymnCode {
        code: String,
        snippet: String,
        sure: bool,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct TitleCandidate {
    /// Cued words in their original casing.
    pub text: String,
    /// True when a singing cue came before it, so it may be queued. A card has it false.
    pub cued: bool,
    pub snippet: String,
    /// True when the whole fragment was the title with no cue at all ("Be Thou My Vision."),
    /// so only a title or first line said word for word may match it. Sent with one hymn
    /// number, it is the title said beside that number ("Hymn 14, Amazing Grace").
    pub whole: bool,
    /// True when it was said nearly right among other words, so it is listed with no card.
    pub listed: bool,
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
    /// Whether the call now held rests on a hymn word that was only guessed, so what answers
    /// it is a card.
    doubted: bool,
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
            doubted: false,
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
        let doubted = std::mem::take(&mut self.doubted);
        let Some(guess) = misheard::guess(text) else {
            let found = self.spot_said(text, now);
            if !doubted || misheard::names_a_hymn(text) {
                return found;
            }
            self.doubted = self.pending.is_some();
            return found.into_iter().map(into_card).collect();
        };
        let mut found = self.spot_said(&guess.text, now);
        // "Number one or seven." is a card for 107, and the call still waits: "107." said
        // plainly after it is sure.
        if let Some(query) = found.iter_mut().find(|query| guess.number.is_some() && said(query) == guess.number) {
            let snippet = snippet_window(text);
            let number = guess.number.unwrap_or_default();
            *query = SongQuery::HymnCard { number, snippet: snippet.clone() };
            self.last_number = Some((now, number, false));
            self.releasable = false;
            self.pending = Some(PendingHymn {
                armed_at: now,
                snippet,
                kind: PendingKind::Number { allow_title: false },
                carry: String::new(),
                lead: String::new(),
            });
        }
        if guess.hymn || doubted {
            self.doubted = self.pending.is_some();
            found = found.into_iter().map(into_card).collect();
        }
        found
    }

    /// [`Self::spot_at`] for the words as they are taken to have been said.
    fn spot_said(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        // A dash or an ellipsis is a pause, as a comma is: "Amazing Grace, - no, sorry -".
        let marked = has_pause_mark(text);
        let text = if marked { pauses(text) } else { text.into() };
        self.carry.advance(&text, now);
        // "Our Methodist hymnal." then "Hymn 820.": a hymn word still waiting on its number
        // brings the hymnal it named, as long as it waits.
        let waited = match &self.pending {
            Some(PendingHymn {
                kind: PendingKind::Number { .. },
                snippet,
                armed_at,
                ..
            }) if now.duration_since(*armed_at) < PENDING_HYMN_TTL => Some(snippet.clone()),
            _ => None,
        };
        let mut found = self.spot_again(&text, now);
        // A title the cues missed: only when nothing else was heard or is held, so a call
        // the cues read, or refused, keeps its own reading. A hymn word waiting on its number
        // is answered by a title instead: "Processional hymn, Lift High the Cross."
        let waits = matches!(
            self.pending,
            Some(PendingHymn {
                kind: PendingKind::Number { .. },
                ..
            })
        );
        if found.is_empty() && (self.pending.is_none() || waits) {
            found = self.known_titles(&text, false);
            // One only listed may be talk, so the number is still waited for.
            let answered = found
                .iter()
                .any(|query| !matches!(query, SongQuery::Title(title) if title.listed));
            if waits && answered {
                self.pending = None;
                self.releasable = false;
            }
        } else if self.guessed_titles(&found) {
            // The cues read a title the hymnals lack: "Let us sing King of My Life" for the
            // first line "King of my life, I crown thee now". What the hymnals hold is meant.
            let cued = found
                .iter()
                .any(|query| matches!(query, SongQuery::Title(title) if title.cued));
            let heard = self.known_titles(&text, cued);
            if !heard.is_empty() {
                found = heard;
            }
        } else {
            self.add_title_beside(&mut found, &text);
        }
        let filler = text
            .split(|ch: char| !ch.is_alphanumeric())
            .all(|word| word.is_empty() || is_any(word, FILLER));
        if !filler {
            found = self.hear_code(found, &text, waited.as_deref(), now);
        }
        self.last_text.clear();
        self.last_text.push_str(&text);
        let numbered = found.iter().any(|query| said(query).is_some());
        self.named = self.hymnal_for(&found, &text).or_else(|| {
            waited
                .filter(|_| numbered)
                .and_then(|line| hymnal_named(&line))
        });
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
    fn hear_code(
        &mut self,
        mut found: Vec<SongQuery>,
        text: &str,
        waited: Option<&str>,
        now: Instant,
    ) -> Vec<SongQuery> {
        let armed = self
            .supplement_at
            .take()
            .is_some_and(|at| now.duration_since(at) < PENDING_HYMN_TTL);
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
            SongQuery::HymnNumber { number, .. } | SongQuery::HymnCard { number, .. } => {
                *number != heard.number
            }
            SongQuery::Title(title) => {
                !title.text.contains(words) && !codes::is_supplement(&title.text)
            }
            SongQuery::HymnCode { .. } => true,
        });
        // A hymn word waiting for its number, or the same number held, is answered by the code.
        let answered = match self.pending.as_ref().map(|state| state.kind) {
            Some(PendingKind::Number { .. }) => true,
            Some(
                PendingKind::Open(number) | PendingKind::Fixing(number) | PendingKind::Held(number),
            ) => number == heard.number,
            _ => false,
        };
        if answered {
            self.pending = None;
            self.releasable = false;
        }
        found.push(SongQuery::HymnCode {
            code: heard.name,
            snippet: snippet_window(text),
            sure: heard.sure,
        });
        found
    }

    /// Whether all `found` holds is titles, none of them one the hymnals hold.
    fn guessed_titles(&self, found: &[SongQuery]) -> bool {
        let Some(index) = self.titles.as_deref() else {
            return false;
        };
        !found.is_empty()
            && found.iter().all(
                |query| matches!(query, SongQuery::Title(title) if !index.names_whole(&title.text)),
            )
    }

    /// The installed titles heard in `text`. `cued` is a call to sing the cues read, which
    /// makes a title sure but never a first line or a slip.
    fn known_titles(&self, text: &str, cued: bool) -> Vec<SongQuery> {
        let Some(index) = self.titles.as_deref() else {
            return Vec::new();
        };
        known_titles::heard_titles(index, text, &self.last_text)
            .into_iter()
            .map(|heard| {
                SongQuery::Title(TitleCandidate {
                    text: heard.title,
                    cued: heard.sure || cued && !heard.weak,
                    snippet: snippet_window(text),
                    whole: true,
                    listed: heard.listed,
                })
            })
            .collect()
    }

    /// Adds the installed title said beside the one hymn number in `found`. One the cues had
    /// already read stays in its place, as sure as it was.
    fn add_title_beside(&self, found: &mut Vec<SongQuery>, text: &str) {
        let Some(index) = self.titles.as_deref() else {
            return;
        };
        let mut numbers = found.iter().filter_map(said);
        let (Some(number), None) = (numbers.next(), numbers.next()) else {
            return;
        };
        let line = with_carry(text, self.carry.before());
        let Some(title) = beside_number::title_beside(index, &line, number) else {
            return;
        };
        let read = found.iter_mut().find_map(|query| match query {
            SongQuery::Title(read) if beside_number::same_words(&read.text, &title) => Some(read),
            _ => None,
        });
        if let Some(read) = read {
            read.text = title;
            read.whole = true;
            return;
        }
        found.push(SongQuery::Title(TitleCandidate {
            text: title,
            cued: false,
            snippet: snippet_window(text),
            whole: true,
            listed: false,
        }));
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
            if let SongQuery::HymnNumber { snippet, .. } | SongQuery::HymnCard { snippet, .. } =
                query
            {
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
        let Some((call, no)) = body
            .len()
            .checked_sub(2)
            .and_then(|at| body.split_at_checked(at))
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
        (
            self.pending,
            self.carry,
            self.correcting_at,
            self.last_number,
        ) = kept;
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
        let Some(state) = self.pending.as_ref() else {
            return Vec::new();
        };
        let age = now.duration_since(state.armed_at);
        if age < HOLD_WINDOW {
            return Vec::new();
        }
        let ready = releases_by_time(state);
        let Some(state) = self.pending.take_if(|_| ready) else {
            return Vec::new();
        };
        self.releasable = false;
        if age >= HOLD_LATE {
            return Vec::new();
        }
        let found = tidy_titles(match state.kind {
            PendingKind::Open(number) => self.grow_number(
                (number, state.armed_at),
                &state.carry,
                state.snippet,
                ".",
                now,
            ),
            PendingKind::Held(number) => {
                let held = (
                    number,
                    state.armed_at,
                    state.snippet,
                    (state.carry, state.lead),
                );
                self.after_held(held, ".", (now, true))
            }
            _ => self.finish(state, ".", now),
        });
        self.named = self.hymnal_for(&found, "");
        self.note_number(&found, now);
        self.releasable = self.pending.as_ref().is_some_and(releases_by_time);
        if self.doubted { found.into_iter().map(into_card).collect() } else { found }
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

    /// Reads one fragment: first what it does to the call before it, then what it names.
    fn spot_inner(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        if let Some(found) = self.taken_back_in_one_breath(text, now) {
            return found;
        }
        if let Some(fixed) = self.corrected_number(text, now) {
            return fixed;
        }
        if let Some(found) = self.after_late_number(text, now) {
            return found;
        }
        let age = |state: &PendingHymn| now.duration_since(state.armed_at);
        let pending = self
            .pending
            .take()
            .filter(|state| age(state) < state.lasts());
        if text
            .split(|ch: char| !ch.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .all(|word| is_any(word, FILLER))
        {
            self.pending = pending.map(PendingHymn::after_filler);
            return Vec::new();
        }
        // What the fragment says beside "hold on" or "instead" is read on its own.
        if let Some(put_off) = pending.as_ref().and_then(|state| state.set_aside_by(text)) {
            return self.set_aside(pending, put_off == PutOff::Instead, text, now);
        }
        match pending {
            Some(PendingHymn {
                kind: PendingKind::Open(number),
                carry,
                snippet,
                armed_at,
                lead,
            }) => {
                let found = self.grow_number((number, armed_at), &carry, snippet, text, now);
                // A number put off or refused grows into a card, never a queue.
                if lead.is_empty() {
                    found
                } else {
                    demote_first(found)
                }
            }
            Some(PendingHymn {
                kind: PendingKind::Fixing(number),
                snippet,
                carry,
                ..
            }) => self.after_correction(number, (snippet, carry), text, now),
            Some(PendingHymn {
                kind: PendingKind::Held(number),
                armed_at,
                snippet,
                carry,
                lead,
            }) => self.after_held(
                (number, armed_at, snippet, (carry, lead)),
                text,
                (now, false),
            ),
            pending => {
                let named = self.read_cues(text, now);
                self.answer(named, pending, text, now)
            }
        }
    }

    /// What a fragment gives once its cues are read: the numbers and titles they name, or else
    /// what the call held before it makes of the words.
    fn answer(
        &mut self,
        mut named: Named,
        pending: Option<PendingHymn>,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        if !named.numbers.is_empty() {
            return self.answer_numbers(named, text, now);
        }
        if !named.joined.is_empty() {
            return named
                .joined
                .into_iter()
                .map(|number| card(number, text))
                .collect();
        }
        let mut first = None;
        if pending.is_none() && named.titles.is_empty() {
            first = title_before_cue(&mut named, text);
        }
        let Named {
            titles,
            hold,
            carry,
            ..
        } = named;
        self.hold(hold, carry, text, now);
        if !titles.is_empty() {
            return title_queries(titles, text);
        }
        if let Some(title) = first {
            return vec![title];
        }
        let Some(state) = pending else {
            return if self.sent_number_within(HOLD_WINDOW, now) {
                // With no hymn word of its own, "and then 12" could be a time or a count.
                let tokens = tokenize(text);
                let number = connected_number(&tokens, text)
                    .or_else(|| Some(hymn_value(&tokens, not_this_one_then(&tokens)?)?.0));
                number
                    .map(|number| card(number, text))
                    .into_iter()
                    .collect()
            } else if hold.is_some() {
                Vec::new()
            } else {
                let led = self
                    .led_in
                    .is_some_and(|at| now.duration_since(at) < HOLD_LATE);
                cueless_title(text, led).into_iter().collect()
            };
        };
        let late = !releases_by_time(&state) && now.duration_since(state.armed_at) >= HOLD_WINDOW;
        // The "hymn" that ends "45, sorry, hymn" is the correction's, not a new call.
        let found = if hold.is_none() || ends_on_correction(text) {
            self.finish(state, text, now)
        } else {
            self.finish_under_new_cue(state, text)
        };
        found
            .into_iter()
            .map(|query| if late { into_card(query) } else { query })
            .collect()
    }

    /// The hymn numbers called for in `text`, with the titles and cards said beside them.
    fn answer_numbers(&mut self, mut named: Named, text: &str, now: Instant) -> Vec<SongQuery> {
        // "Let's sing hymn 2, maybe not" calls it off. "Hymn 72, hold on." puts it off: a card.
        if ends_on_take_back(text) {
            let tokens = tokenize(text);
            let tail = tokens
                .iter()
                .rposition(Token::is_number)
                .map_or(0, |at| at + 1);
            let off = puts_off(&tokens[tail..]) == Some(PutOff::Wait);
            return named
                .numbers
                .into_iter()
                .filter(|_| off)
                .map(|n| card(n, text))
                .collect();
        }
        // "To God Be The Glory, then hymn 63" calls for both.
        let mut found = title_queries(named.titles, text);
        // "Hymn 60 and hymn 63" names the second itself, and is no card.
        named
            .joined
            .retain(|number| !named.numbers.contains(number));
        found.extend(self.said_numbers(named.numbers, text, now));
        found.extend(named.joined.into_iter().map(|number| card(number, text)));
        found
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
        let cut = match tokens
            .iter()
            .find(|token| token.is_word("instead"))
            .filter(|_| instead)
        {
            Some(word)
                if tokens
                    .iter()
                    .rfind(spoken)
                    .is_some_and(|last| last.start == word.start) =>
            {
                &text[..word.start]
            }
            Some(word) => &text[word.end..],
            None => text,
        };
        let cut = if instead {
            cut.trim_matches(|ch: char| !ch.is_alphanumeric())
        } else {
            cut
        };
        let found = match self.take_back(&tokens, text, now) {
            Some(found) => found,
            None => self.spot_inner(text, now),
        };
        let Some(state) = pending.filter(|_| found.is_empty() && instead) else {
            return found;
        };
        let (PendingKind::Title { capital, .. }
        | PendingKind::Comma { capital, .. }
        | PendingKind::Aside { capital, .. }) = state.kind
        else {
            return found;
        };
        // "Sorry, It Is Well" and "Let's do It Is Well" lead in with words that are no title.
        let said = strip_correction(cut).map_or(cut, |(rest, _)| rest);
        let words = tokenize(said);
        let verb = |at: usize| {
            words
                .get(at)
                .is_some_and(|word| word.is_any(&["sing", "do", "play"]))
        };
        let call = match words.first() {
            Some(lets) if lets.is_any(&["let's", "let’s"]) && verb(1) => 2,
            Some(lets)
                if lets.is_word("let")
                    && words.get(1).is_some_and(|us| us.is_word("us"))
                    && verb(2) =>
            {
                3
            }
            _ => 0,
        };
        let said = words.get(call).map_or("", |word| &said[word.start..]);
        self.title_corrected(state, (said, false), capital, now)
    }
}

/// "It Is Well is our next song" and "Joy to the World, let us sing" name the title before its
/// cue, so nothing waits. [`title_then_call`] answers for itself, so its title is handed back.
fn title_before_cue(named: &mut Named, text: &str) -> Option<SongQuery> {
    if text.contains(" is ") || text.contains(" will be ") {
        let head = one_sentence(text)
            .and_then(|said| title_before_order(said, &said.to_ascii_lowercase()));
        named
            .titles
            .extend(head.map(|head| (head.to_owned(), true)));
    }
    if named.titles.is_empty() && named.hold.is_none() {
        named.titles.extend(announced_title(text));
    }
    let first = if named.titles.is_empty() {
        title_then_call(text)
    } else {
        None
    };
    if !named.titles.is_empty() || first.is_some() {
        named.hold = None;
    }
    first
}

impl Default for SongSpotter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests;
