//! What the next fragment does to a title or a cue still held.

use std::time::Instant;

use super::cues::names_no_song;
use super::numbers::{number_after_call, open_number, read_pending_number, with_and_tens};
use super::pending::{held_card, PendingHymn, PendingKind};
use super::title_ends::{
    continues_title, hedges_title, skip_asides, strip_correction, NOT_GOING_ON,
};
use super::titles::{
    cut_short, ends_on_joining_word, read_title, runs_to_end, title_query, title_refused,
    EXCLAMATIONS, SENTENCE_STARTS,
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
    #[allow(clippy::too_many_lines)]
    pub(super) fn finish(
        &mut self,
        state: PendingHymn,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        if let PendingKind::Aside {
            capital,
            cued,
            hedged,
        } = state.kind
        {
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
                self.pending = Some(PendingHymn {
                    carry: String::new(),
                    armed_at: now,
                    ..state
                });
                return Vec::new();
            }
            if let Some(number) = read_pending_number(&tokens, text) {
                if let Some(words) = open_number(number, text) {
                    let early = words
                        .starts_with('#')
                        .then(|| held_card(number, &state.snippet));
                    let kind = PendingKind::Open(number);
                    self.pending = Some(PendingHymn {
                        kind,
                        armed_at: now,
                        carry: words,
                        ..state
                    });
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
                    let held = if fixing {
                        PendingKind::Fixing
                    } else {
                        PendingKind::Held
                    };
                    let (kind, snippet) = (held(number), snippet.clone());
                    let lead = String::new();
                    self.pending = Some(PendingHymn {
                        kind,
                        armed_at: now,
                        snippet,
                        carry,
                        lead,
                    });
                }
                if hedged || negates_after(text) || counts {
                    return vec![SongQuery::HymnCard { number, snippet }];
                }
                return vec![SongQuery::HymnNumber { number, snippet }];
            }
            // "Take your hymn books." then "We are singing 357." calls the number in a sentence.
            if let Some(number) = number_after_call(&tokens, text) {
                return vec![SongQuery::HymnNumber {
                    number,
                    snippet: state.snippet,
                }];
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
        let going_on =
            (comma || matches!(state.kind, PendingKind::Title { .. })) && !state.carry.is_empty();
        if going_on {
            // "no, sorry, Blessed Assurance" takes the held title back.
            if let Some((rest, back)) = strip_correction(text) {
                return self.title_corrected(state, (rest, back), capital, now);
            }
            // A title that ended on a comma is whole: the words after it are not part of it.
            match if comma {
                Some(false)
            } else {
                continues_title(&state.carry, text)
            } {
                Some(true) => {}
                // "let us sing Amazing Grace" then "together." or "let us
                // stand.": the title was whole, so now it can queue.
                Some(false) if !ends_on_joining_word(&state.carry) => {
                    // "Hosanna" then "Loud Hosanna the little children sang" ends a one-word
                    // title on a capital, which may be a lyric: it is not cued.
                    let lyric = !state.carry.contains(' ') && text.starts_with(char::is_uppercase);
                    // The title ended on a pause, so the refusal reads as one after a comma.
                    let held = state
                        .snippet
                        .split_once(state.carry.as_str())
                        .map_or(",", |s| s.1);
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
        let first = text
            .split(|ch: char| !word_char(ch))
            .find(|word| !word.is_empty());
        let first = first.filter(|_| state.carry.is_empty());
        // "we will sing it" or "oh yes" is talk. "We Are Marching" has a capital on each word,
        // and a short "we will" after "on second thought" may open a title.
        let split = text.split(|ch: char| !word_char(ch));
        let words: Vec<_> = split.filter(|word| !word.is_empty()).collect();
        // "It" points back at the song, so "We Shall Overcome" and "I need thee" stay titles.
        let lower = words
            .get(1)
            .is_some_and(|word| word.starts_with(char::is_lowercase));
        let talk = lower
            && (words[1..].iter().any(|word| is_any(word, &["it"]))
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
        let after = text
            .find(title.as_str())
            .map_or("", |at| &text[at + title.len()..]);
        let ends = after.trim_end().ends_with(',') || unfinished(&tokenize(after));
        let comma = !whole && ends;
        if whole || comma {
            // After a comma the words that follow stay, so the next fragment reads them too.
            let snippet = if comma {
                format!("{title}{after}")
            } else {
                state.snippet.clone()
            };
            let kind = if comma {
                PendingKind::Comma { capital, cued }
            } else {
                PendingKind::Title { capital, cued }
            };
            let (carry, lead) = (title.clone(), String::new());
            self.pending = Some(PendingHymn {
                kind,
                carry,
                armed_at: now,
                snippet,
                lead,
            });
            if cut {
                return Vec::new();
            }
            return vec![title_query(title, false, state.snippet)];
        }
        let cued = cued && !title_refused(after);
        vec![title_query(title, cued, state.snippet)]
    }
}
