//! What the next fragment does to a title or a cue still held.

use std::time::Instant;

use super::cues::names_no_song;
use super::numbers::{number_after_call, open_number, read_pending_number, with_and_tens};
use super::pending::{held_card, PendingHymn, PendingKind};
use super::read_title::read_title;
use super::title_ends::{
    continues_title, hedges_title, skip_asides, strip_correction, NOT_GOING_ON,
};
use super::titles::{
    cut_short, ends_on_joining_word, runs_to_end, title_query, title_refused, EXCLAMATIONS,
    SENTENCE_STARTS,
};
use super::words::word_char;
use super::{SongQuery, SongSpotter};
use crate::direct::parser::{
    among as is_any, ends_on_correction, negated, negates_after, tokenize, trails_off, unfinished,
    Kind, Token,
};

impl SongSpotter {
    /// "MHB" then "145, let's sing.": the new cue arms a hold, but the number
    /// the last cue was waiting for has arrived.
    pub(super) fn finish_under_new_cue(
        &mut self,
        state: PendingHymn,
        text: &str,
    ) -> Vec<SongQuery> {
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
            let kind = PendingKind::Aside {
                capital,
                cued,
                hedged,
            };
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
        let kind = PendingKind::Title {
            capital,
            cued: cued && !hedged,
        };
        let held = PendingHymn {
            kind,
            carry: String::new(),
            snippet: snippet.clone(),
            ..state
        };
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
    pub(super) fn title_corrected(
        &mut self,
        state: PendingHymn,
        (rest, back): (&str, bool),
        capital: bool,
        now: Instant,
    ) -> Vec<SongQuery> {
        let word = rest.split_whitespace().next().unwrap_or("");
        let instead = word.eq_ignore_ascii_case("instead");
        let rest = if instead {
            rest[word.len()..].trim_start()
        } else {
            rest
        };
        // A refusal clause ("no, we are not singing that hymn today") names no song, and
        // "not this song, sorry" points at the held one.
        // "It Is Well" is a title, where a lowercase "it" points at the held one.
        let titled = word.starts_with(char::is_uppercase)
            && rest
                .split_whitespace()
                .nth(1)
                .is_some_and(|next| next.starts_with(char::is_uppercase));
        if back && !instead || negated(rest) || is_any(word, &["this", "that", "it"]) && !titled {
            return Vec::new();
        }
        let kind = PendingKind::Title {
            capital,
            cued: false,
        };
        let state = PendingHymn {
            kind,
            carry: String::new(),
            ..state
        };
        if rest.trim().is_empty() {
            // "my bad" then the title: wait for it, as a card.
            self.pending = Some(PendingHymn {
                armed_at: now,
                ..state
            });
            return Vec::new();
        }
        self.finish(state, rest, now)
    }

    /// Reads the number or title a cue in an earlier fragment was waiting for.
    pub(super) fn finish(
        &mut self,
        state: PendingHymn,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        match state.kind {
            PendingKind::Aside {
                capital,
                cued,
                hedged,
            } => self.after_aside(state, (capital, cued, hedged), text, now),
            PendingKind::Number { allow_title } => {
                self.finish_number(state, allow_title, text, now)
            }
            PendingKind::Title { capital, cued } | PendingKind::Comma { capital, cued } => {
                if state.carry.is_empty() {
                    self.finish_title(state, (capital, cued), text, now)
                } else {
                    self.after_title(state, (capital, cued), text, now)
                }
            }
            PendingKind::Open(_) | PendingKind::Fixing(_) | PendingKind::Held(_) => Vec::new(),
        }
    }

    /// The fragment after a cue that waits for its number. One with no number in it may name a
    /// title, if the cue allows one.
    fn finish_number(
        &mut self,
        state: PendingHymn,
        allow_title: bool,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        let said = state.joined(text);
        let tokens = tokenize(&said);
        // "hymn" then "number" then "forty five".
        let label = |token: &Token<'_>| token.is_any(&["number", "no"]) || token.kind == Kind::Stop;
        if tokens.iter().all(label) {
            self.pending = Some(PendingHymn {
                carry: String::new(),
                armed_at: now,
                ..state
            });
            return Vec::new();
        }
        if let Some(number) = read_pending_number(&tokens, &said) {
            return match open_number(number, &said) {
                Some(words) => self.hold_open_number(state, (number, words), now),
                None => self.take_number(state.snippet, number, (&said, &tokens), now),
            };
        }
        // "Take your hymn books." then "We are singing 357." calls the number in a sentence.
        if let Some(number) = number_after_call(&tokens, &said) {
            let snippet = state.snippet;
            return vec![SongQuery::HymnNumber { number, snippet }];
        }
        if allow_title {
            self.finish_title(state, (false, true), text, now)
        } else {
            Vec::new()
        }
    }

    /// Holds a number the next fragment could still grow: "four" then "hundred and six".
    fn hold_open_number(
        &mut self,
        state: PendingHymn,
        (number, words): (i32, String),
        now: Instant,
    ) -> Vec<SongQuery> {
        let early = words
            .starts_with('#')
            .then(|| held_card(number, &state.snippet));
        self.pending = Some(PendingHymn {
            kind: PendingKind::Open(number),
            armed_at: now,
            carry: words,
            ..state
        });
        early.into_iter().collect()
    }

    /// The number a cue was waiting for. "72 won't be sung today" takes it back, and "72,"
    /// waits for what the speaker says next, as "Hymn 72," does.
    fn take_number(
        &mut self,
        snippet: String,
        number: i32,
        (text, tokens): (&str, &[Token<'_>]),
        now: Instant,
    ) -> Vec<SongQuery> {
        let grows = tokens.iter().position(|t| t.kind == Kind::Number(number));
        let (number, counts) =
            grows.map_or((number, false), |at| with_and_tens(tokens, at, number));
        let fixing = ends_on_correction(text);
        let hedged = fixing || trails_off(tokens);
        if hedged {
            let at = tokens.iter().rposition(Token::is_number);
            self.pending = Some(PendingHymn {
                kind: if fixing {
                    PendingKind::Fixing(number)
                } else {
                    PendingKind::Held(number)
                },
                armed_at: now,
                snippet: snippet.clone(),
                carry: at.map_or("", |at| &text[tokens[at].end..]).to_string(),
                lead: String::new(),
            });
        }
        vec![if hedged || negates_after(text) || counts {
            SongQuery::HymnCard { number, snippet }
        } else {
            SongQuery::HymnNumber { number, snippet }
        }]
    }

    /// The fragment after a held title: a correction, more of the title, or talk that says the
    /// title was whole.
    fn after_title(
        &mut self,
        state: PendingHymn,
        (capital, cued): (bool, bool),
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        // "no, sorry, Blessed Assurance" takes the held title back.
        if let Some((rest, back)) = strip_correction(text) {
            return self.title_corrected(state, (rest, back), capital, now);
        }
        // A title that ended on a comma is whole: the words after it are not part of it.
        let goes_on = if matches!(state.kind, PendingKind::Comma { .. }) {
            Some(false)
        } else {
            continues_title(&state.carry, text)
        };
        match goes_on {
            Some(true) => self.finish_title(state, (capital, cued), text, now),
            Some(false) if !ends_on_joining_word(&state.carry) => {
                self.release_title(state, cued, text)
            }
            // Not sure, so the card stays a card.
            _ => Vec::new(),
        }
    }

    /// Releases a held title that was whole. "let us sing Amazing Grace" then "together." or
    /// "let us stand.": now it can queue, unless `text` refuses it.
    fn release_title(&mut self, state: PendingHymn, cued: bool, text: &str) -> Vec<SongQuery> {
        // The title ended on a pause, so the refusal reads as one after a comma.
        let held = state
            .snippet
            .split_once(state.carry.as_str())
            .map_or(",", |split| split.1);
        let said = format!("{held} {text}");
        // "Amazing Grace," / "not" / "today": the refusal is still being said.
        if unfinished(&tokenize(&said)) {
            let snippet = format!("{} {text}", state.snippet);
            self.pending = Some(PendingHymn { snippet, ..state });
            return Vec::new();
        }
        // "Hosanna" then "Loud Hosanna the little children sang" ends a one-word
        // title on a capital, which may be a lyric: it is not cued.
        let lyric = !state.carry.contains(' ') && text.starts_with(char::is_uppercase);
        let cued = cued && !hedges_title(text) && !lyric && !title_refused(&said);
        vec![title_query(state.carry, cued, state.snippet)]
    }

    /// Reads the title a cue was waiting for, or the rest of one that goes on.
    fn finish_title(
        &mut self,
        state: PendingHymn,
        (capital, cued): (bool, bool),
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        let said = state.joined(text);
        let Some(title) = read_title(&said, true, capital) else {
            return Vec::new();
        };
        let opening = if state.carry.is_empty() {
            Opening::of(&said)
        } else {
            Opening::Title
        };
        if opening == Opening::Talk || is_any(&title, EXCLAMATIONS) {
            return Vec::new();
        }
        let cued = cued && opening == Opening::Title && !names_no_song(&state.snippet, &title);
        let going_on = !state.carry.is_empty() && !matches!(state.kind, PendingKind::Number { .. });
        let cut = cut_short(&said, &title);
        let open = cut || !going_on && runs_to_end(&said, &title);
        // "Let's sing" then "Amazing Grace, not today": the carried title is read like a whole one.
        let after = said
            .find(title.as_str())
            .map_or("", |at| &said[at + title.len()..]);
        let (kind, snippet) = if open {
            (PendingKind::Title { capital, cued }, state.snippet.clone())
        } else if after.trim_end().ends_with(',') || unfinished(&tokenize(after)) {
            // After a comma the words that follow stay, so the next fragment reads them too.
            let snippet = format!("{title}{after}");
            (PendingKind::Comma { capital, cued }, snippet)
        } else {
            let cued = cued && !title_refused(after);
            return vec![title_query(title, cued, state.snippet)];
        };
        self.pending = Some(PendingHymn {
            kind,
            carry: title.clone(),
            armed_at: now,
            snippet,
            lead: String::new(),
        });
        if cut {
            return Vec::new();
        }
        vec![title_query(title, false, state.snippet)]
    }
}

/// What the first words after a call to sing say about the title read from them.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Opening {
    Title,
    /// The next sentence may have started, so the title stays a card.
    Unsure,
    /// The call is over.
    Talk,
}

impl Opening {
    fn of(text: &str) -> Self {
        let words: Vec<_> = text
            .split(|ch: char| !word_char(ch))
            .filter(|word| !word.is_empty())
            .collect();
        let Some((first, rest)) = words.split_first() else {
            return Self::Title;
        };
        // "let us sing" then "Amen." or "let us all stand": the call is over.
        // Praise words can still name a song, so they stay a card.
        if is_any(first, SENTENCE_STARTS) {
            return Self::Talk;
        }
        // "we will sing it" or "oh yes" is talk. "We Are Marching" has a capital on each word,
        // and a short "we will" after "on second thought" may open a title.
        // "It" points back at the song, so "We Shall Overcome" and "I need thee" stay titles.
        let lower = rest
            .first()
            .is_some_and(|word| word.starts_with(char::is_lowercase));
        let talk = lower
            && (rest.iter().any(|word| is_any(word, &["it"])) || *first == "oh" && rest.len() == 1);
        if talk && is_any(first, &["we", "we'll", "we’ll", "i", "you", "oh"]) {
            Self::Talk
        } else if is_any(first, NOT_GOING_ON) {
            Self::Unsure
        } else {
            Self::Title
        }
    }
}
