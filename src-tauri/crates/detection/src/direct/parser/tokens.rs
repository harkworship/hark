//! Cuts what was said into words, numbers and marks, and compares them.

use super::numbers::{ordinal, parse_spoken_number};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind<'text> {
    Word(&'text str),
    Number(i32),
    Ordinal(i32),
    Colon,
    Dash,
    Comma,
    Stop,
    Other,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Token<'text> {
    pub kind: Kind<'text>,
    pub start: usize,
    pub end: usize,
}

impl Token<'_> {
    pub(crate) fn is_word(&self, expected: &str) -> bool {
        matches!(self.kind, Kind::Word(word) if word.eq_ignore_ascii_case(expected))
    }

    pub(crate) fn is_any(&self, expected: &[&str]) -> bool {
        expected.iter().any(|word| self.is_word(word))
    }

    pub(crate) fn is_number(&self) -> bool {
        matches!(self.kind, Kind::Number(_))
            || matches!(self.kind, Kind::Word(word) if parse_spoken_number(word).is_some())
    }
}

pub(crate) fn tokenize(text: &str) -> Vec<Token<'_>> {
    lex(text).collect()
}

pub(super) fn lex(text: &str) -> impl Iterator<Item = Token<'_>> {
    let mut chars = text.char_indices().peekable();
    std::iter::from_fn(move || loop {
        let (start, first) = chars.next()?;
        let kind = match first {
            character if character.is_whitespace() => continue,
            character if character.is_alphanumeric() => {
                while chars.peek().copied().is_some_and(|(_, ch)| {
                    ch.is_alphanumeric()
                        || (matches!(ch, '\'' | '’')
                            && !character.is_ascii_digit()
                            && chars
                                .clone()
                                .nth(1)
                                .is_some_and(|(_, next)| next.is_alphabetic()))
                }) {
                    chars.next();
                }
                let end = chars.peek().map_or(text.len(), |&(pos, _)| pos);
                let word = &text[start..end];
                if let Ok(number) = word.parse::<i32>() {
                    Kind::Number(number)
                } else if character.is_ascii_digit() {
                    ordinal(word).map_or(Kind::Other, Kind::Ordinal)
                } else {
                    Kind::Word(word)
                }
            }
            ':' => Kind::Colon,
            '-' | '–' | '—' => Kind::Dash,
            ',' => Kind::Comma,
            // Whisper sometimes writes "John 3.16".
            '.' if text[..start].ends_with(|ch: char| ch.is_ascii_digit())
                && text[start + 1..].starts_with(|ch: char| ch.is_ascii_digit()) =>
            {
                Kind::Colon
            }
            '.' | '!' | '?' | ';' => Kind::Stop,
            '\'' | '"' | '‘' | '’' | '“' | '”' | '(' | ')' => continue,
            _ => Kind::Other,
        };
        let end = chars.peek().map_or(text.len(), |&(pos, _)| pos);
        return Some(Token { kind, start, end });
    })
}

/// Whether `token` is `word`, with a curly apostrophe read as a straight one.
pub(super) fn said(token: &Token<'_>, word: &str) -> bool {
    let Kind::Word(spoken) = token.kind else {
        return false;
    };
    // Only a curly apostrophe (three bytes) makes the spoken word longer than the plain one.
    if spoken.len() == word.len() {
        return spoken.eq_ignore_ascii_case(word);
    }
    spoken.len() > word.len()
        && spoken.len() <= word.len() + 4
        && spoken
            .chars()
            .map(|ch| {
                if ch == '’' {
                    '\''
                } else {
                    ch.to_ascii_lowercase()
                }
            })
            .eq(word.chars())
}

/// Whether `token` is a pause: a comma, full stop, dash, colon or stray mark.
pub(crate) fn pause(token: &Token<'_>) -> bool {
    matches!(
        token.kind,
        Kind::Comma | Kind::Stop | Kind::Dash | Kind::Colon | Kind::Other
    )
}

/// The words in `tokens`, lowercase, with curly apostrophes made straight.
pub(super) fn lower_words(tokens: &[Token<'_>]) -> Vec<String> {
    tokens
        .iter()
        .filter_map(|token| match token.kind {
            Kind::Word(word) => Some(
                word.chars()
                    .map(|ch| {
                        if ch == '\u{2019}' {
                            '\''
                        } else {
                            ch.to_ascii_lowercase()
                        }
                    })
                    .collect(),
            ),
            _ => None,
        })
        .collect()
}

/// `text` lowercased, with straight apostrophes.
pub(crate) fn lowered(text: &str) -> String {
    text.replace('\u{2019}', "'").to_lowercase()
}

/// Whether `word` is one of `list`, in any case.
pub(crate) fn among(word: &str, list: &[&str]) -> bool {
    list.iter().any(|item| item.eq_ignore_ascii_case(word))
}

pub(super) fn is_filler(word: &str) -> bool {
    among(word, &["um", "uh", "er", "ah", "erm", "hmm", "eh"])
}

/// `text` without its fillers, so "and" / "um" / "17" reads as "and 17" on the joined line.
pub(crate) fn without_fillers(text: &str) -> String {
    let word = |part: &&str| !is_filler(part.trim_matches(|ch: char| !ch.is_alphanumeric()));
    text.split_whitespace()
        .filter(word)
        .collect::<Vec<_>>()
        .join(" ")
}

/// The words of `tokens` up to an apostrophe, so "we're" is "we", and how many. `None` past
/// eight, which no unfinished clause is.
pub(super) fn heads<'a>(tokens: &[Token<'a>], out: &mut [&'a str; 8]) -> Option<usize> {
    let mut count = 0;
    for token in tokens {
        if let Kind::Word(word) = token.kind {
            *out.get_mut(count)? = word.split(['\'', '\u{2019}']).next().unwrap_or(word);
            count += 1;
        }
    }
    Some(count)
}

pub(super) trait TokenSlice<'text> {
    fn trim_start_matches(&self, predicate: impl Fn(&Token<'text>) -> bool) -> &[Token<'text>];
    fn strip_prefix_word(&self, word: &str) -> Option<&[Token<'text>]>;
}

impl<'text> TokenSlice<'text> for [Token<'text>] {
    fn trim_start_matches(&self, predicate: impl Fn(&Token<'text>) -> bool) -> &[Token<'text>] {
        &self[self.iter().take_while(|token| predicate(token)).count()..]
    }

    fn strip_prefix_word(&self, word: &str) -> Option<&[Token<'text>]> {
        self.split_first()
            .filter(|(first, _)| first.is_word(word))
            .map(|(_, rest)| rest)
    }
}
