//! The sentence earlier fragments left open.

use crate::direct::sentences::last_sentence;

/// How long a pause may be before the open sentence is forgotten. Whisper cuts a
/// fragment every 5.2 seconds of steady speech, so this is longer than two of them.
const CARRY_GAP: std::time::Duration = std::time::Duration::from_secs(12);

/// The most words of an open sentence kept, so a run with no stop stays cheap.
const CARRY_WORDS: usize = 40;

/// Marks where one fragment ended and the next began inside an open sentence. It counts as a
/// pause, like a comma. It is a whitespace char, so word readers skip it.
pub(super) const BREAK: char = '\u{2028}';

/// The sentence left open by the fragments before this one, so a break at any
/// pause doesn't hide "Last week we read" from the "John 3:16" after it.
#[derive(Default)]
pub(crate) struct Carry {
    open: String,
    before: String,
    at: Option<std::time::Instant>,
}

impl Carry {
    /// Moves to the next fragment at `now`. Read it with [`Self::before`].
    pub(crate) fn advance(&mut self, text: &str, now: std::time::Instant) {
        if self.at.is_none_or(|at| now.duration_since(at) >= CARRY_GAP) {
            self.open.clear();
        }
        self.at = Some(now);
        self.before.clone_from(&self.open);
        let tail = last_sentence(text);
        if tail.len() < text.len() {
            self.open.clear();
        }
        self.open.push(' ');
        if !self.open.trim().is_empty() {
            self.open.push(BREAK);
        }
        self.open.push_str(tail.trim());
        // Split on spaces only, so the fragment breaks stay in the open sentence.
        let words: Vec<&str> = self
            .open
            .split(' ')
            .filter(|word| !word.is_empty())
            .collect();
        self.open = words[words.len().saturating_sub(CARRY_WORDS)..].join(" ");
    }

    /// Drops the sentence the fragment continues, for a read that carries it itself.
    pub(crate) fn forget_before(&mut self) {
        self.before.clear();
    }

    /// Drops the open sentence, so a put-off ("not now,") is not read into the next fragment.
    pub(crate) fn forget_open(&mut self) {
        self.open.clear();
    }

    /// The open sentence the fragment being read continues.
    pub(crate) fn before(&self) -> &str {
        &self.before
    }
}

/// `before` with the sentence the fragments before it left open in front, unless it has a
/// sentence end of its own. Reading this reads a split sentence as it would read whole.
pub(crate) fn with_carry<'a>(before: &'a str, carry: &str) -> std::borrow::Cow<'a, str> {
    if carry.is_empty() || last_sentence(before).len() != before.len() {
        before.into()
    } else {
        format!("{carry} {BREAK}{before}").into()
    }
}
