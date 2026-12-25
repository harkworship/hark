//! Words that turn an item down: "no, not 3:16", "never mind", "not today".

use super::address::{address, chapter_word, verse_word, Address};
use super::corrections::{correction_phrase_len, CORRECTION_WORDS, MARKER_LEADS};
use super::holds::DETERMINERS;
use super::not_verses::quantity_word;
use super::numbers::consume_number_at;
use super::ranges::bare_verse;
use super::room::address_len;
use super::tokens::TokenSlice;
use super::tokens::{pause, said, Kind, Token};

/// Plain refusals that cancel an item and say no number, so what they follow can't be
/// trusted. These count wherever they sit in a run of markers. "wrong verse" is read as one only
/// here, since a number after it is the next verse's own. Verses, hymns and titles all read the
/// refusals through [`refusal_phrase_len`], so the lists can't drift apart.
pub(super) const REFUSALS_ANY: &[&[&str]] = &[
    &["scratch", "that"],
    &["not", "that", "one"],
    &["wrong", "one"],
    &["wrong", "verse"],
    &["no", "be", "dis", "one"],
    &["no", "be", "dat", "one"],
    &["no", "be", "this", "one"],
    &["no", "be", "that", "one"],
];

/// Refusals that count only when they end their clause (or a number follows, as a fix), so
/// "Read John 3:16. Never mind what they say." is no refusal. Pidgin and Ghanaian forms
/// are here too. Second thoughts a song alone takes back ("maybe later", "if time permits")
/// stay in the song list: after a verse "maybe" and "I think" are often an aside, and "later"
/// is already read as a deferral there.
const REFUSALS_CLAUSE: &[&[&str]] = &[
    &["actually", "no"],
    &["that's", "wrong"],
    &["that", "is", "wrong"],
    &["that", "was", "wrong"],
    &["that's", "not", "it"],
    &["that", "is", "not", "it"],
    &["that's", "not", "it", "at", "all"],
    &["that", "is", "not", "it", "at", "all"],
    &["forget", "it"],
    &["never", "mind"],
    &["cancel", "that"],
    &["forget", "that"],
    &["leave", "it"],
    &["leave", "that"],
    &["take", "it", "off"],
    &["take", "that", "off"],
    &["don't", "put", "it", "up"],
    &["do", "not", "put", "it", "up"],
    &["wrong", "scripture"],
    &["wrong", "chapter"],
    &["wrong", "hymn"],
    &["wrong", "number"],
    &["wrong", "song"],
    &["don't", "turn", "there"],
    &["do", "not", "turn", "there"],
    &["don't", "read", "it", "yet"],
    &["do", "not", "read", "it", "yet"],
    &["let's", "leave", "that", "for", "now"],
    &["let", "us", "leave", "that", "for", "now"],
    &["we'll", "come", "back", "to", "it"],
    &["we", "will", "come", "back", "to", "it"],
    &["no", "be", "am"],
    &["abeg", "leave", "am"],
    &["leave", "am"],
    &["nope"],
    &["maybe", "not"],
    &["perhaps", "not"],
    &["not", "now"],
    &["not", "just", "now"],
    &["but", "not", "now"],
    &["not", "today"],
    &["not", "yet"],
    &["or", "not"],
];

/// Whether `spoken` can start a refusal, so other words skip the phrase search. A curly
/// apostrophe is read as a straight one.
fn opens_refusal(spoken: &str) -> bool {
    // The first two letters of every refusal phrase, "th" only before an "a" (that, that's).
    const STARTS: [[u8; 2]; 13] = [
        *b"ac", *b"ab", *b"fo", *b"ne", *b"no", *b"ca", *b"wr", *b"we", *b"do", *b"le", *b"ma",
        *b"pe", *b"ta",
    ];
    // This runs for most words, so the first two letters rule most out before any copying.
    let bytes = spoken.as_bytes();
    if bytes.len() < 2 || bytes.len() > 10 {
        return false;
    }
    let (first, second) = (bytes[0] | 0x20, bytes[1] | 0x20);
    let possible = match (first, second) {
        (b't', b'h') => bytes.get(2).is_some_and(|third| third | 0x20 == b'a'),
        (b'b', b'u') | (b'o', b'r') | (b's', b'c') => true,
        pair => STARTS.contains(&[pair.0, pair.1]),
    };
    if !possible {
        return false;
    }
    let mut buf = [0u8; 10];
    let mut len = 0;
    for ch in spoken.chars() {
        let ch = if ch == '\u{2019}' {
            '\''
        } else {
            ch.to_ascii_lowercase()
        };
        if len == buf.len() || !ch.is_ascii() {
            return false;
        }
        buf[len] = ch as u8;
        len += 1;
    }
    matches!(
        &buf[..len],
        b"actually"
            | b"that's"
            | b"that"
            | b"forget"
            | b"never"
            | b"cancel"
            | b"wrong"
            | b"don't"
            | b"do"
            | b"let's"
            | b"let"
            | b"we'll"
            | b"we"
            | b"no"
            | b"abeg"
            | b"leave"
            | b"nope"
            | b"maybe"
            | b"perhaps"
            | b"not"
            | b"but"
            | b"or"
            | b"scratch"
            | b"take"
    )
}

pub(super) fn phrase_at(tokens: &[Token<'_>], index: usize, phrase: &[&str]) -> bool {
    tokens.get(index..index + phrase.len()).is_some_and(|run| {
        run.iter()
            .zip(phrase.iter())
            .all(|(token, word)| said(token, word))
    })
}

/// How many tokens the longest refusal at `index` takes, or 0, whatever follows it. The song
/// spotter takes a call back with this.
pub(crate) fn refusal_phrase_len(tokens: &[Token<'_>], index: usize) -> usize {
    let Some(first) = tokens.get(index) else {
        return 0;
    };
    let Kind::Word(spoken) = first.kind else {
        return 0;
    };
    if !opens_refusal(spoken) {
        return 0;
    }
    // Compare first letters before the words, so most phrases are skipped at once.
    let initial = spoken.as_bytes()[0].to_ascii_lowercase();
    REFUSALS_ANY
        .iter()
        .chain(REFUSALS_CLAUSE)
        .filter(|phrase| phrase[0].as_bytes()[0] == initial && phrase_at(tokens, index, phrase))
        .map(|phrase| phrase.len())
        .max()
        .unwrap_or(0)
}

/// Whether the tokens end on a refusal that closes its clause ("not today", "forget it"). It
/// says what became of the held item, so no fix is waited for. "not that one" asks for one.
pub(crate) fn ends_on_refusal(tokens: &[Token<'_>]) -> bool {
    (tokens.len().saturating_sub(5)..tokens.len()).any(|at| {
        let len = take_back_phrase_len(&tokens[at..]);
        len > 0 && at + len == tokens.len()
    })
}

/// How many tokens a refusal takes that a song alone reads as a take-back: the clause list,
/// without the four in [`REFUSALS_ANY`], which a song reads as a fix ("not that one, Blessed
/// Assurance") and not as a call off.
pub(crate) fn take_back_phrase_len(tokens: &[Token<'_>]) -> usize {
    let len = refusal_phrase_len(tokens, 0);
    if len == 0 {
        return 0;
    }
    let fix = REFUSALS_ANY
        .iter()
        .any(|phrase| phrase.len() == len && phrase_at(tokens, 0, phrase));
    // "wrong song, Blessed Assurance" says the right one next, so it fixes and calls nothing off.
    let fix = fix || tokens[0].is_word("wrong") && names_the_right(tokens, len);
    // "never mind the tune, just sing" is talk, not a refusal: it must close its clause.
    let closed = refusal_closes(tokens, len);
    if fix || !closed {
        0
    } else {
        len
    }
}

/// Whether what follows a "wrong ..." refusal at `after` names the right one, not a new clause or
/// an address: "wrong song, Blessed Assurance", "wrong number, hymn 64".
fn names_the_right(tokens: &[Token<'_>], after: usize) -> bool {
    let at = after
        + tokens[after..]
            .iter()
            .take_while(|t| t.kind == Kind::Comma)
            .count();
    tokens.get(at).is_some_and(|token| {
        matches!(token.kind, Kind::Word(_) | Kind::Number(_))
            && !starts_clause(tokens, at)
            && address_len(tokens, at) == 0
            && !token.is_any(MARKER_LEADS)
            && !token.is_any(CORRECTION_WORDS)
            && !token.is_any(DETERMINERS)
            && !token.is_any(&[
                "a", "an", "it", "you", "he", "she", "they", "so", "but", "and",
            ])
            && !token.is_any(&["then", "now", "today", "yet", "though", "please", "sorry"])
    })
}

/// Whether `words`, said whole, are a refusal, so no title can be one.
pub(crate) fn is_refusal_words(words: &[&str]) -> bool {
    REFUSALS_ANY.iter().chain(REFUSALS_CLAUSE).any(|phrase| {
        phrase.len() == words.len()
            && phrase
                .iter()
                .zip(words)
                .all(|(want, word)| want.eq_ignore_ascii_case(word))
    })
}

/// Every clause refusal as said aloud, for the grid tests.
#[cfg(test)]
pub(crate) fn refusal_texts() -> Vec<String> {
    REFUSALS_CLAUSE
        .iter()
        .map(|phrase| phrase.join(" "))
        .collect()
}

/// Whether a new clause of the speaker's own starts at `at`: "let's pray", "we will", "I
/// think", "make we pray". After a refusal with no pause it shows the refusal was said whole.
fn starts_clause(tokens: &[Token<'_>], at: usize) -> bool {
    let Some(Kind::Word(first)) = tokens.get(at).map(|token| token.kind) else {
        return false;
    };
    let first = first.to_ascii_lowercase().replace('\u{2019}', "'");
    let next = tokens.get(at + 1);
    match first.as_str() {
        "let's" | "lets" | "we" | "we'll" | "i" | "i'll" | "una" => true,
        "let" => next.is_some_and(|word| word.is_any(&["us", "me"])),
        "make" => next.is_some_and(|word| word.is_any(&["we", "una"])),
        _ => false,
    }
}

/// Whether the refusal that ends before `after` closes its clause. A pause right after it does,
/// whatever is said next ("never mind, let's pray"), and so does a new clause with no pause
/// ("forget it let's pray"). Otherwise only fillers, an address and more corrections may follow
/// before a full stop, the end or a number (a fix). A refusal that takes an object ("never mind
/// the noise", "forget it not") is talk and does not close.
pub(super) fn refusal_closes(tokens: &[Token<'_>], after: usize) -> bool {
    if tokens.get(after).is_none_or(pause) || starts_clause(tokens, after) {
        return true;
    }
    let mut index = after;
    while let Some(token) = tokens.get(index) {
        if token.kind == Kind::Stop {
            return true;
        }
        if pause(token)
            || token.is_any(MARKER_LEADS)
            || token.is_any(CORRECTION_WORDS)
            || token.is_any(&["please", "and", "now", "today", "then", "yet", "though"])
        {
            index += 1;
        } else if let address @ 1.. = address_len(tokens, index) {
            index += address;
        } else if token.is_number() || chapter_word(token) || verse_word(token) {
            return true;
        } else {
            let phrase = correction_phrase_len(tokens, index);
            if phrase == 0 {
                return false;
            }
            index += phrase;
        }
    }
    true
}

/// Whether a "not ..." refusal at `at` comes after spoken words that are no marker, address or
/// filler since `from`: "knowest not now". Right after the item it is an answer, further on
/// it is part of a sentence.
pub(super) fn talk_before_refusal(tokens: &[Token<'_>], from: usize, at: usize) -> bool {
    let opens = tokens[at].is_any(&["not", "but", "maybe", "perhaps", "or"]);
    if !opens || refusal_phrase_len(tokens, at) == 0 {
        return false;
    }
    let mut index = from;
    while index < at {
        let token = &tokens[index];
        let step = address_len(tokens, index);
        if step > 0 {
            index += step;
            continue;
        }
        let plain = pause(token)
            || token.is_any(MARKER_LEADS)
            || token.is_any(CORRECTION_WORDS)
            || token.is_any(&[
                "i", "no", "so", "am", "i'm", "please", "and", "now", "today",
            ])
            || token.is_any(&["then", "yet", "though"]);
        if !plain && correction_phrase_len(tokens, index) == 0 {
            return true;
        }
        index += 1;
    }
    false
}

/// Whether the marker run at `at` has a cancelling phrase in it.
pub(crate) fn cancels(tokens: &[Token<'_>], at: usize, run: usize) -> bool {
    (at..at + run).any(|index| refusal_phrase_len(tokens, index) > 0)
}

/// Words that only lead into a refusal: "no, wait, please, not 3:17". "no" before "be" is
/// Pidgin and the refusal itself, so it is no lead.
pub(crate) fn leads_refusal(token: &Token<'_>, next: Option<&Token<'_>>) -> bool {
    token.is_any(&["sorry", "wait", "actually", "abeg", "please", "nah"])
        || token.is_word("no") && !next.is_some_and(|next| next.is_word("be"))
}

/// How many tokens "not" or Pidgin "no be" takes at the start of `tokens`, or 0.
pub(crate) fn refusal_head(tokens: &[Token<'_>]) -> usize {
    match tokens {
        [not, ..] if not.is_word("not") => 1,
        [no, be, ..] if no.is_word("no") && be.is_word("be") => 2,
        _ => 0,
    }
}

/// The verse a "not" sets aside, read at the start of `denied`: its chapter if said, its number
/// and how many tokens it takes. A bare number counts ("not 16", "not sixteen"), but not a count
/// ("not 3 people") and not the quote "not one".
pub(super) fn set_aside(denied: &[Token<'_>], grouped: bool) -> Option<(Option<i32>, i32, usize)> {
    let full = address(denied, grouped).and_then(|(read, end)| match read {
        Address::Verse { chapter, first, .. } => Some((chapter, first, end)),
        _ => None,
    });
    let Some((bare, after)) = consume_number_at(denied, 0) else {
        return full;
    };
    // "not 3:16" and "not 3 16" name a chapter, but "not 16, 18" is a bare number and a pause.
    let joined = denied
        .get(after)
        .is_some_and(|next| next.kind != Kind::Comma);
    let count = denied.get(after).is_some_and(quantity_word);
    match full {
        Some(full) if full.2 > after && joined => Some(full),
        _ => (!count && !denied[0].is_word("one")).then_some((None, bare, after)),
    }
}

/// What is left of `tokens` after a refusal of the verse `verse` in `chapter`, as in "not 3:16,
/// 3:18" or "no be 3:16, na 3:18": the words after the verse set aside and the pauses and "but" or
/// "na" that lead into the right one. `None` when the tokens refuse no such verse.
pub(crate) fn after_refusal<'a, 'text>(
    tokens: &'a [Token<'text>],
    grouped: bool,
    (chapter, verse): (i32, i32),
) -> Option<&'a [Token<'text>]> {
    let head = refusal_head(tokens);
    if head == 0 {
        return None;
    }
    let (said, gone, after) = set_aside(&tokens[head..], grouped)?;
    (gone == verse && said.is_none_or(|said| said == chapter)).then(|| {
        tokens[head + after..]
            .trim_start_matches(|t: &Token<'_>| pause(t) || t.is_any(&["but", "na", "rather"]))
    })
}

/// How many tokens a "not" or "no be" takes when what follows it is the very verse `result`
/// names, or 0.
pub(super) fn denies_verse(
    tokens: &[Token<'_>],
    result: &Address,
    (chapter, grouped): (Option<i32>, bool),
) -> usize {
    let Address::Verse { first, .. } = result else {
        return 0;
    };
    let head = refusal_head(tokens);
    let said = (head > 0)
        .then(|| set_aside(&tokens[head..], grouped))
        .flatten();
    match said {
        Some((said, gone, _))
            if gone == *first && said.is_none_or(|said| Some(said) == chapter) =>
        {
            head
        }
        _ => 0,
    }
}

/// How many tokens at the start of `tokens` are commas and up to three words of address
/// ("church", "my brothers and sisters").
pub(super) fn called_run(tokens: &[Token<'_>]) -> usize {
    let (mut len, mut called) = (0, 0);
    while let Some(token) = tokens.get(len) {
        let step = if token.kind == Kind::Comma {
            1
        } else {
            address_len(tokens, len)
        };
        if step == 0 || called == 3 {
            break;
        }
        called += usize::from(token.kind != Kind::Comma);
        len += step;
    }
    len
}

/// For an address followed by "not" and a verse, as in "3:16, not 3:17": where the verse set
/// aside starts, and whether it is the first one itself, which takes it back.
pub(crate) fn refused_number(tail: &[Token<'_>], grouped: bool) -> Option<(usize, bool)> {
    let (Address::Verse { chapter, first, .. }, after) = address(tail, grouped)? else {
        return None;
    };
    let pauses = |t: &Token<'_>| matches!(t.kind, Kind::Comma | Kind::Dash);
    let rest = tail[after..].trim_start_matches(pauses);
    // "John 3:16, church, not 3:17": a word of address only leads into the refusal.
    let rest = rest[address_len(rest, 0)..].trim_start_matches(pauses);
    let denied = rest.strip_prefix_word("not")?;
    let set_aside = address(denied, grouped)
        .map(|(read, _)| read)
        .filter(|read| matches!(read, Address::Verse { .. }))
        .or_else(|| bare_verse(denied, false))?;
    let Address::Verse {
        chapter: said,
        first: gone,
        ..
    } = set_aside
    else {
        return None;
    };
    let same = gone == first && said.is_none_or(|said| Some(said) == chapter);
    // "John 3:16, not 3:16, 3:18" takes the verse back and then says the right one, as "no be
    // 3:16, na 3:18" does, so the one said last stands.
    let used = address(denied, grouped)
        .map(|(_, end)| end)
        .or_else(|| consume_number_at(denied, 0).map(|(_, end)| end));
    let said_after = used.is_some_and(|end| {
        let more = denied[end..].trim_start_matches(|t| matches!(t.kind, Kind::Comma));
        let more = more.strip_prefix_word("but").unwrap_or(more);
        more.len() < denied.len() - end && address(more, grouped).is_some()
    });
    if same && said_after {
        return None;
    }
    Some((denied.first()?.start, same))
}
