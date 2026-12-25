//! Reads every cue in one fragment ("let us sing", "hymn", "our closing song is") and gathers
//! the numbers and titles they name.

use std::cell::OnceCell;
use std::time::{Duration, Instant};

use aho_corasick::Match;

use super::cues::{
    cue_is_incomplete, follows_time_word, gives_time, him_alone, homophone_is_licensed,
    names_a_hymn, names_no_song, names_no_song_part, names_singer, opens_call, said_alone,
    singer_in_clause, Cue, CUES, MAX_CUES, SHORT_NAMES, SINGERS, TITLE_ONLY_CUES,
};
use super::hymn_word::{hymn_word, number_after_singing, song_number};
use super::pending::PendingKind;
use super::read_title::read_title;
use super::take_backs::states_after_refusal;
use super::title_ends::after_title_correction;
use super::titles::{described_title, title_after_cue, title_window};
use super::words::{last_words, sentence_tail_keep_comma, word_char};
use super::{calls, SongSpotter};
use crate::direct::parser::{
    among as is_any, announces_later, explained_gap, negated, puts_off, tokenize, with_carry, Kind,
    PutOff, Token, HOLD_LATE, HOLD_WINDOW,
};

/// What the cues of one fragment name.
#[derive(Default)]
pub(super) struct Named {
    /// The numbers called for.
    pub(super) numbers: Vec<i32>,
    /// Numbers said beside a call, or in one too unsure to queue. Each is a card.
    pub(super) joined: Vec<i32>,
    /// The titles, each with whether it was called for.
    pub(super) titles: Vec<(String, bool)>,
    /// What a cue with nothing after it waits for in the next fragment,
    pub(super) hold: Option<PendingKind>,
    /// and the words of it already said.
    pub(super) carry: String,
}

impl Named {
    fn add_number(&mut self, number: i32, sure: bool) {
        if !self.numbers.contains(&number) && !self.joined.contains(&number) {
            let list = if sure {
                &mut self.numbers
            } else {
                &mut self.joined
            };
            list.push(number);
        }
    }

    /// Waits for `kind` with the words `carry` said so far, unless an earlier cue waits already.
    pub(super) fn wait_for(&mut self, kind: PendingKind, carry: &str) {
        if self.hold.is_none() {
            self.hold = Some(kind);
            carry.clone_into(&mut self.carry);
        }
    }
}

/// One cue and the words on each side of it.
struct HeardCue<'a> {
    cue: Cue,
    phrase: &'static str,
    start: usize,
    end: usize,
    before: &'a str,
    after: &'a str,
}

impl<'a> HeardCue<'a> {
    /// The cue `found` in `text`, unless it is part of a longer word or only tells the time.
    fn new(text: &'a str, found: &Match) -> Option<Self> {
        let (phrase, cue) = CUES[found.pattern().as_usize()];
        let (start, end) = (found.start(), found.end());
        let (before, after) = (&text[..start], &text[end..]);
        let within_word = before.chars().next_back().is_some_and(word_char)
            || after.chars().next().is_some_and(word_char);
        (!within_word && !follows_time_word(before)).then_some(Self {
            cue,
            phrase,
            start,
            end,
            before,
            after,
        })
    }

    /// "Give us this day" is a prayer and "the band will give us" talk: a singer must be
    /// asked straight out, as in "Choir, give us" or "Youth, please give us".
    fn asks_singer(&self) -> bool {
        let mut words = last_words(sentence_tail_keep_comma(self.before), 2);
        let last = words.next().unwrap_or("");
        is_any(last, SINGERS)
            || is_any(last, &["please", "now"]) && words.next().is_some_and(|w| is_any(w, SINGERS))
    }

    /// Whether the words around the cue make it talk, or leave it to a stronger cue.
    fn names_nothing(&self) -> bool {
        let Self {
            phrase,
            before,
            after,
            ..
        } = *self;
        match phrase {
            // "As we sing, think about his greatness" names no song.
            "as we sing" if after.starts_with(',') => return true,
            // "Next song is" is a cue of its own, and a stronger one than "next song".
            "next song" if after.split_whitespace().next() == Some("is") => return true,
            // "The band will give us Five minutes" gives time, not a song.
            "give us"
                if !self.asks_singer() && !names_singer(before) && !opens_call(before, after)
                    || gives_time(after) =>
            {
                return true
            }
            // "The youth will sing" names who sings. "She will sing" is talk about a person.
            "will sing" | "will render" | "will minister" if !names_singer(before) => return true,
            "to render" | "now render" if !singer_in_clause(before) => return true,
            _ => {}
        }
        // "Let's open with Prayer" and "give us the Announcements" name no song.
        (phrase.ends_with(" with") || TITLE_ONLY_CUES.contains(&phrase) || phrase == "give us")
            && names_no_song_part(after)
    }

    /// "The choir is going to render 3 songs" and "Kofi, give us 5 minutes" count: these cues
    /// only ever name a title.
    fn names_only_titles(&self) -> bool {
        TITLE_ONLY_CUES.contains(&self.phrase)
            || self.phrase == "give us" && !self.asks_singer()
            || self.phrase == "will sing"
                && !last_words(self.before, 1).any(|word| is_any(word, SINGERS))
    }
}

/// The fragment the cues are read in.
struct Line<'a> {
    spotter: &'a SongSpotter,
    text: &'a str,
    now: Instant,
    /// Split on first need, since most fragments hold no cue.
    tokens: OnceCell<Vec<Token<'a>>>,
}

impl<'a> Line<'a> {
    fn tokens(&self) -> &[Token<'a>] {
        self.tokens.get_or_init(|| tokenize(self.text))
    }

    /// The tokens before the cue ends, and those after it.
    fn split_at(&self, cue: &HeardCue) -> (&[Token<'a>], &[Token<'a>]) {
        let tokens = self.tokens();
        tokens.split_at(tokens.partition_point(|token| token.start < cue.end))
    }

    /// `text` with the sentence the last fragment left open in front of it.
    fn carried(&self, text: &'a str) -> std::borrow::Cow<'a, str> {
        with_carry(text, self.spotter.carry.before())
    }

    /// "Let us sing", "our closing song is" and the like: a number, a title, or a wait for one.
    /// `window` is as much of the words after the cue as is read for a title.
    fn singing(&self, cue: &HeardCue<'a>, window: &str, named: &mut Named) {
        let (capital, cued) = match cue.cue {
            Cue::Named { cued } => (true, cued),
            _ => (false, true),
        };
        let window = described_title(window).unwrap_or(window);
        // "Amazing Grace, sorry, Blessed Assurance" names the second.
        let (after, back, replaced) = after_title_correction(window);
        // "Amazing Grace, It Is Well instead": the title is said in place of this one.
        let swapped =
            puts_off(&tokenize(after)) == Some(PutOff::Instead) && after.contains([',', '.']);
        // "Amazing Grace, maybe not" takes it back: a card at most. So is a title said in
        // place of another.
        let cued = cued && !back && !replaced && !swapped && self.is_call(cue, after);
        let (said, tail) = self.split_at(cue);
        // "let us sing number 245" or "let us sing 245."
        let number = number_after_singing(tail, self.text).filter(|_| !cue.names_only_titles());
        if let Some(number) = number {
            let bare = matches!(tail[0].kind, Kind::Number(_));
            // "Song number 5" may be the fifth on the list.
            let listed = bare || tail[0].is_word("song");
            let card = listed && number < 10 || bare && self.is_second_number(said, named);
            named.add_number(number, !card);
        } else if let Some(title) = read_title(after, false, capital).filter(|_| {
            // A refusal after a call just made may take it back.
            let after_call = self.spotter.sent_number_within(HOLD_LATE, self.now);
            !states_after_refusal(self.tokens(), cue.start, after_call)
        }) {
            self.take_title(cue, title, after, (capital, cued), named);
        } else if !back && cue_is_incomplete(after) {
            // "Choir will sing" is matched before the "will sing" in it, so the first hold is the
            // one that says more.
            named
                .hold
                .get_or_insert(PendingKind::Title { capital, cued });
        }
    }

    /// Whether the cue asks the room to sing now, where a sermon only says the words.
    fn is_call(&self, cue: &HeardCue<'a>, after: &str) -> bool {
        // "I don't think we'll sing Amazing Grace" is no call. The cue's own words ("we'll
        // sing") are part of the call being read.
        let said = self.carried(&self.text[..cue.end]);
        // "Our marriage must begin with Trust and Obey", "In heaven we will sing" and
        // "Our hearts are lifted as we sing" are a sermon's words: a card.
        !negated(&said)
            && !announces_later(&said)
            && !calls::far_off(&said)
            && (!calls::LEADS.contains(&cue.phrase)
                || calls::leads_service(&self.carried(cue.before), cue.phrase))
            && (cue.phrase != "as we sing"
                || calls::asks_while_singing(&self.carried(cue.before), after))
    }

    /// Only a hymn word gives a second number its own cue, and "sing 2" may count verses:
    /// those are cards. "Let's sing 245" still queues.
    fn is_second_number(&self, said: &[Token], named: &Named) -> bool {
        match said.iter().rposition(Token::is_number) {
            Some(prev) => !named.numbers.is_empty() && explained_gap(&said[prev + 1..], false),
            None => {
                self.spotter.sent_number_within(HOLD_WINDOW, self.now) && explained_gap(said, false)
            }
        }
    }

    /// Keeps the title said after a cue, and the one "and then" joins to it.
    fn take_title(
        &self,
        cue: &HeardCue,
        title: String,
        after: &str,
        (capital, cued): (bool, bool),
        named: &mut Named,
    ) {
        let past = after.find(&title).map(|at| &after[at + title.len()..]);
        // "Amazing Grace and then Blessed Assurance" names two.
        let next = past
            .and_then(|rest| rest.trim_start().strip_prefix("and then "))
            .and_then(|rest| read_title(rest, false, capital));
        // "Let us sing Amazing Grace with our lives" is no call to sing it.
        let cued = cued
            && !names_no_song(&self.text[..cue.end], &title)
            && !calls::runs_on(past.unwrap_or_default());
        title_after_cue(title, after, (capital, cued), named);
        if let Some(next) = next.filter(|next| !named.titles.iter().any(|(t, _)| t == next)) {
            named.titles.push((next, false));
        }
    }

    /// "Hymn", a hymnal's name, or a word Whisper hears for them ("him", "PM").
    fn hymn(&self, cue: &HeardCue<'a>, named: &mut Named) {
        let HeardCue {
            phrase,
            before,
            after,
            ..
        } = *cue;
        let homophone = !matches!(cue.cue, Cue::Hymn);
        if homophone
            && !homophone_is_licensed(before, after, matches!(cue.cue, Cue::Pm))
            && !(phrase == "him" && him_alone(before, &self.text[cue.start..]))
        {
            return;
        }
        let (_, tail) = self.split_at(cue);
        // "The SDA 28 Fundamental Beliefs" and "Welcome to SDA 101" name a church
        // and a class. A hymnal's letters call a number only after a call, as in
        // "let us sing MHB 145" or "Our opening hymn is MHB 432", or as a clause
        // of their own: "MHB 527, let's stand."
        if SHORT_NAMES.contains(&phrase)
            && !homophone_is_licensed(before, after, false)
            && !names_a_hymn(before)
            && !said_alone(before, tail)
        {
            return;
        }
        let book = phrase.starts_with("hymnal") || phrase.starts_with("hymnbook");
        // "Put away your hymnals" holds the books, where "our Methodist hymnal" names one.
        let books = matches!(phrase, "hymnals" | "hymnbooks")
            || tail
                .first()
                .is_some_and(|token| token.is_any(&["book", "books"]));
        let before = self.carried(before);
        hymn_word(&before, (self.text, tail), (homophone, book, books), named);
    }
}

impl SongSpotter {
    /// Whether a hymn number went out less than `window` ago.
    pub(super) fn sent_number_within(&self, window: Duration, now: Instant) -> bool {
        self.last_number
            .is_some_and(|(then, ..)| now.duration_since(then) < window)
    }

    /// Everything the cues in `text` name. One pass over the cues, so the cost of a fragment
    /// stays flat however many it holds.
    pub(super) fn read_cues(&self, text: &str, now: Instant) -> Named {
        let line = Line {
            spotter: self,
            text,
            now,
            tokens: OnceCell::new(),
        };
        let mut named = Named::default();
        let mut read_whole = false;
        for found in self.matcher.find_overlapping_iter(text).take(MAX_CUES) {
            let Some(cue) = HeardCue::new(text, &found).filter(|cue| !cue.names_nothing()) else {
                continue;
            };
            match cue.cue {
                Cue::Singing | Cue::Named { .. } => {
                    // The first cue reads the whole fragment, so a long chain of corrections
                    // finds its last title. Later ones read a window, so many cues in one
                    // fragment stay linear.
                    let window = if read_whole {
                        title_window(cue.after)
                    } else {
                        cue.after
                    };
                    read_whole = true;
                    line.singing(&cue, window, &mut named);
                }
                Cue::Song => {
                    let (_, tail) = line.split_at(&cue);
                    if let Some((number, sure)) = song_number(cue.before, tail, text) {
                        named.add_number(number, sure);
                    }
                }
                Cue::Hymn | Cue::Homophone | Cue::Pm => line.hymn(&cue, &mut named),
            }
        }
        named
    }
}
