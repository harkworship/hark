//! What is said between two references: whether the second corrects, refuses or joins the first.

use super::cues::scripture_cue;
use crate::direct::automaton::BookMatch;
use crate::direct::parser::{self, Kind, Token};
use crate::direct::sentences::{first_sentence, last_sentence, token_span};

/// "Actually" corrects only when what comes before the next book is a way of
/// asking for it, as in "actually, let's go to". "Actually echoes" does not.
const ACTUALLY_LEADS: &[&str] = &[
    "let's", "let’s", "let", "us", "go", "to", "turn", "it's", "it’s", "its", "it", "is", "make",
    "read", "i", "meant", "mean", "want", "we", "the", "book", "of", "in", "are", "going", "will",
    "be",
];

pub(super) fn inside_a_match(matches: &[BookMatch], token: &Token<'_>) -> bool {
    matches
        .iter()
        .any(|found| (found.start..found.end).contains(&token.start))
}

/// Whether the fragment ends on "instead", so the last name replaces the ones before it.
pub(super) fn ends_instead(tokens: &[Token<'_>]) -> bool {
    tokens.last().is_some_and(|token| token.is_word("instead"))
        && parser::puts_off(tokens) == Some(parser::PutOff::Instead)
}

/// Whether `gap` between two names is a few words with no full stop.
pub(super) fn said_on(gap: &[Token<'_>]) -> bool {
    gap.len() <= 4 && !gap.iter().any(|token| token.kind == Kind::Stop)
}

/// Whether Pidgin "na" stands for "it is": "na" is no Nahum, and Whisper capitalises it after a
/// full stop.
pub(super) fn pidgin_na(text: &str, found: &BookMatch) -> bool {
    let name = &text[found.start..found.end];
    // "Turn to John 3:16. Nah, 3:18": "Nah" with a pause after it says no, and is no Nahum.
    // "Turn to Nah. 3:18" and "Read Nah 3:18" name the book: "nah" follows "to" or a call verb, or
    // the only thing after "Nah." is a chapter and verse.
    let book = || {
        text[..found.start]
            .split_whitespace()
            .next_back()
            .is_some_and(|before| {
                before.eq_ignore_ascii_case("to")
                    || parser::CALL_VERBS
                        .iter()
                        .any(|verb| before.eq_ignore_ascii_case(verb))
            })
            || text[found.end..].strip_prefix('.').is_some_and(|rest| {
                let rest = rest.trim();
                rest.contains(':')
                    && rest
                        .chars()
                        .all(|c| c.is_ascii_digit() || c == ':' || c == '-')
            })
    };
    name.eq_ignore_ascii_case("na")
        || name.eq_ignore_ascii_case("nah") && text[found.end..].starts_with([',', '.']) && !book()
}

/// Whether `gap`, said between an item's number and a book name, only turns that name down:
/// 1 for a bare "not", 2 when "no", "sorry" or Pidgin "no be" comes with it, else 0.
pub(super) fn refusal_lead(gap: &[Token<'_>]) -> u8 {
    let words = || {
        gap.iter()
            .filter(|token| matches!(token.kind, Kind::Word(_)))
    };
    let mut last = words().rev();
    let piece = last.next();
    let pidgin = piece.is_some_and(|token| token.is_word("be"))
        && last.next().is_some_and(|token| token.is_word("no"));
    let said = pidgin || piece.is_some_and(|token| token.is_word("not"));
    // "no" before "be" is the Pidgin refusal, so it only leads when no "be" follows it.
    let lead = |at: usize, token: &Token<'_>| {
        let next = words().nth(at + 1);
        token.is_word("not")
            || parser::leads_refusal(token, next)
            || pidgin && token.is_word("be")
            || pidgin && token.is_word("no")
    };
    if !said || !words().enumerate().all(|(at, token)| lead(at, token)) {
        return 0;
    }
    if pidgin || words().count() > 1 {
        2
    } else {
        1
    }
}

/// "sorry", "I mean" or "no," between two references takes back the first.
/// The longer phrases ("my bad", "pardon me") only count right before the
/// second reference, since "Read John 3:16. My bad, I skipped Romans 5:8"
/// is not a fix. Bare "meant" is talk here too.
pub(super) fn corrects(tokens: &[Token<'_>], from: usize, to: usize) -> bool {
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
            !matches!(
                token.kind,
                Kind::Comma | Kind::Stop | Kind::Dash | Kind::Colon | Kind::Other
            ) && !token.is_any(&[
                "oh", "uh", "um", "er", "ah", "hmm", "i'm", "it's", "it’s", "its",
            ])
        };
        let plain = run.iter().enumerate().any(|(at, token)| {
            token.is_any(&["sorry", "rather", "correction"])
                || (token.is_word("mean") && at > 0 && run[at - 1].is_word("i"))
                || (token.is_any(&["no", "nah"])
                    && run
                        .get(at + 1)
                        .is_some_and(|next| next.kind == Kind::Comma || next.is_word("wait")))
        });
        // Bare "meant" is talk, but the other words only count right before
        // the next reference, since "Read John 3:16. My bad, I skipped Romans
        // 5:8" is not a fix. "Pardon" is "pardon me" or a plea for quiet.
        let only_meant = run
            .iter()
            .filter(|token| spoken(token))
            .all(|t| t.is_word("meant"));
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
            && tail
                .iter()
                .all(|next| !spoken(next) || next.is_any(ACTUALLY_LEADS))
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

/// Whether "X, not Y" in an order keeps X: a reading cue right before X, no question, and
/// nothing after Y but a pause, an address or a closing. Elsewhere "not" may be a remark about
/// the two ("It was John 3:16, not John 3:17, that Luther loved"), so both stay cards.
pub(super) fn refusal_stands(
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
    let asked = rest
        .get(first_sentence(rest).len()..)
        .is_some_and(|end| end.starts_with('?'));
    scripture_cue(&before)
        && !asked
        && !opening.is_some_and(|word| parser::among(word, ASKING))
        && parser::ends_clause_after(tokens, second)
}
