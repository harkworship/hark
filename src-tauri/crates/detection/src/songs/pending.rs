//! A call half heard: what it waits for, and when a quiet room lets it go.

use std::borrow::Cow;
use std::time::{Duration, Instant};

use super::words::snippet_window;
use super::{SongQuery, TitleCandidate};
use crate::direct::parser::{ends_on, lapsed, puts_off, tokenize, PutOff, HOLD_LATE, HOLD_WINDOW};

pub(super) const PENDING_HYMN_TTL: Duration = Duration::from_secs(20);

/// What an open number keeps in `lead` when its call was refused or put off.
pub(super) const PUT_OFF: &str = "!";

#[derive(Clone, Copy)]
pub(super) enum PendingKind {
    Number {
        allow_title: bool,
    },
    /// A hymn number that ended the fragment and could still grow, as "hymn
    /// four" can with "hundred and six" in the next one.
    Open(i32),
    /// A hymn number that ended on a correction word: the fix is in the next
    /// fragment ("hymn 245, sorry" then "254").
    Fixing(i32),
    /// A number said, then a comma and a few words: a card until the next fragment.
    Held(i32),
    Title {
        capital: bool,
        cued: bool,
    },
    /// A title said and then a comma, as in "let us sing Amazing Grace,". It is out as a card
    /// and `carry` keeps it. The next fragment says what became of it, as it does for a held
    /// hymn number: a refusal leaves the card, anything else releases the title once.
    Comma {
        capital: bool,
        cued: bool,
    },
    /// A title said, then a filler, hedge or word of address, and nothing else.
    /// The title is out as a card and `carry` keeps it. The next fragment says
    /// whether another title follows. If none does, the held one is released.
    Aside {
        capital: bool,
        cued: bool,
        hedged: bool,
    },
}

pub(super) struct PendingHymn {
    pub(super) armed_at: Instant,
    pub(super) snippet: String,
    pub(super) kind: PendingKind,
    /// Number words from the last fragment that may go on, as in "four" then
    /// "hundred and six".
    pub(super) carry: String,
    /// The sentence before a held number, read with what follows it when the hold ends. An
    /// open number puts [`PUT_OFF`] here when its call was refused or put off, so nothing
    /// releases it as a queue.
    pub(super) lead: String,
}

/// Whether a call waits on nothing more once the room has been quiet: "four hundred and" has
/// more to come however long it is, and a refusal, a correction or a "not" stays a card.
pub(super) fn releases_by_time(state: &PendingHymn) -> bool {
    let tail = state
        .snippet
        .split_once(state.carry.as_str())
        .map_or(",", |split| split.1);
    match state.kind {
        PendingKind::Open(_) => state.lead.is_empty() && !ends_on(&state.snippet, "and"),
        PendingKind::Held(_) => lapsed(&tokenize(&state.carry)),
        PendingKind::Title { .. } => !state.carry.is_empty(),
        PendingKind::Comma { .. } => lapsed(&tokenize(tail)),
        PendingKind::Aside { hedged, .. } => !hedged,
        PendingKind::Number { .. } | PendingKind::Fixing(_) => false,
    }
}

/// The hymn number a query is about, card or not.
pub(super) fn said(query: &SongQuery) -> Option<i32> {
    match query {
        SongQuery::HymnNumber { number, .. } | SongQuery::HymnCard { number, .. } => Some(*number),
        SongQuery::Title(_) | SongQuery::HymnCode { .. } => None,
    }
}

pub(super) fn card(number: i32, text: &str) -> SongQuery {
    SongQuery::HymnCard {
        number,
        snippet: snippet_window(text),
    }
}

/// The card shown while a written hundred waits to see if it grows.
pub(super) fn held_card(number: i32, snippet: &str) -> SongQuery {
    SongQuery::HymnCard {
        number,
        snippet: snippet.to_owned(),
    }
}

/// The first number in `found` as a card, so a call put off cannot queue.
pub(super) fn demote_first(mut found: Vec<SongQuery>) -> Vec<SongQuery> {
    if let Some(at) = found
        .iter()
        .position(|query| matches!(query, SongQuery::HymnNumber { .. }))
    {
        let query = found.remove(at);
        found.insert(at, into_card(query));
    }
    found
}

/// `query` as a card, for a call that came too late or too unsure to queue.
pub(super) fn into_card(query: SongQuery) -> SongQuery {
    match query {
        SongQuery::HymnNumber { number, snippet } => SongQuery::HymnCard { number, snippet },
        SongQuery::Title(title) => SongQuery::Title(TitleCandidate {
            cued: false,
            ..title
        }),
        SongQuery::HymnCode { code, snippet, .. } => SongQuery::HymnCode {
            code,
            snippet,
            sure: false,
        },
        card @ SongQuery::HymnCard { .. } => card,
    }
}

/// Whether a spelled number is left open on "and" ("four hundred and"), which is no 400 yet:
/// the next fragment finishes it, up to the same 20 s a pending number lasts.
pub(super) fn open_and(state: &PendingHymn) -> bool {
    matches!(state.kind, PendingKind::Open(_)) && ends_on(&state.snippet, "and")
}

impl PendingHymn {
    /// `text` with the words the last fragment left open in front.
    pub(super) fn joined<'t>(&self, text: &'t str) -> Cow<'t, str> {
        if self.carry.is_empty() {
            Cow::Borrowed(text)
        } else {
            Cow::Owned(format!("{} {text}", self.carry))
        }
    }

    /// How long the call waits for the next fragment. A cue still waiting for its number or
    /// title may outlast [`HOLD_WINDOW`], but what it completes then is a card.
    pub(super) fn lasts(&self) -> Duration {
        let waiting = matches!(self.kind, PendingKind::Number { .. })
            || open_and(self)
            || matches!(self.kind, PendingKind::Title { .. }) && self.carry.is_empty();
        if waiting {
            PENDING_HYMN_TTL
        } else if releases_by_time(self) {
            // A hold only the clock could release means speech went on, so the next fragment
            // decides it up to HOLD_LATE.
            HOLD_LATE
        } else {
            HOLD_WINDOW
        }
    }

    /// The call after a fragment that was only a filler: "Amazing Grace" then "um" then
    /// "Blessed Assurance" are two titles.
    pub(super) fn after_filler(self) -> Self {
        let kind = match self.kind {
            PendingKind::Title { capital, cued } | PendingKind::Comma { capital, cued }
                if !self.carry.is_empty() =>
            {
                PendingKind::Aside {
                    capital,
                    cued,
                    hedged: false,
                }
            }
            kind => kind,
        };
        Self { kind, ..self }
    }

    /// How `text` sets the call aside, as "hold on", "wait", "not yet" or "X instead" do.
    pub(super) fn set_aside_by(&self, text: &str) -> Option<PutOff> {
        let put_off = puts_off(&tokenize(text))?;
        let takes = match self.kind {
            PendingKind::Open(_) | PendingKind::Held(_) => true,
            // A title is also refused by "not that one, Blessed Assurance", which names the
            // right one, so only a wait or an instead takes it back here.
            PendingKind::Title { .. } | PendingKind::Comma { .. } | PendingKind::Aside { .. } => {
                matches!(put_off, PutOff::Wait | PutOff::Instead)
            }
            PendingKind::Number { .. } | PendingKind::Fixing(_) => false,
        };
        takes.then_some(put_off)
    }
}
