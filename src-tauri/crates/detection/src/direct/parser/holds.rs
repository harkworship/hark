//! What a held item still waits for, and what the next fragment does to it.

use super::address::address;
use super::clauses::{modal, speaker, AUX};
use super::corrections::{ends_on_marker, marker_run};
use super::gaps::opens_with_connector;
use super::not_verses::LABELS;
use super::room::{addressing, room};
use super::tokens::{among, heads, is_filler, pause, Kind, Token};

/// How long a held item waits for the next fragment. Ten seconds is about the
/// longest a preacher pauses mid-call, short enough that the operator has not
/// moved on. Past it the card stands.
pub(crate) const HOLD_WINDOW: std::time::Duration = std::time::Duration::from_secs(10);

/// How long after it was armed a hold may still be released, by the next fragment or by silence.
/// Whisper's next fragment lands within about 13 s, and the tick releases at `HOLD_WINDOW`, so
/// 20 s only matters when speech ran on. Past it the operator may have taken something else, so
/// the card stands. A number held open on "and" uses the same limit.
pub(crate) const HOLD_LATE: std::time::Duration = std::time::Duration::from_secs(20);

/// What the fragment after a held item does to it: a filler keeps the hold, a
/// second item with no connector makes it a card, anything else releases it.
pub(crate) enum Held {
    Keep,
    Card,
    Release,
}

/// The one rule for a held verse, hymn number or title. `second` says the
/// fragment holds another item of the same kind.
pub(crate) fn after_hold(tokens: &[Token<'_>], second: bool) -> Held {
    if only_trailing_words(tokens) {
        Held::Keep
    } else if second && !opens_with_connector(tokens) {
        Held::Card
    } else {
        Held::Release
    }
}

/// Whether the reference starting at byte `from` ends its clause: only a pause, an address
/// ("church") or a closing ("please") follows it before the sentence ends.
pub(crate) fn ends_clause_after(tokens: &[Token<'_>], from: usize) -> bool {
    let Some(at) = tokens.iter().position(|token| token.start >= from) else {
        return false;
    };
    let Some((_, after)) = address(&tokens[at..], false) else {
        return false;
    };
    let rest = &tokens[at + after..];
    let stop = rest.iter().position(|token| token.kind == Kind::Stop);
    let tail = &rest[..stop.unwrap_or(rest.len())];
    let mut words = [""; 8];
    let Some(count) = heads(tail, &mut words) else {
        return false;
    };
    let words = &words[..count];
    let closing = |word: &str| among(word, &["please", "amen", "thanks", "thank", "you"]);
    tail.iter()
        .all(|token| matches!(token.kind, Kind::Word(_) | Kind::Comma | Kind::Dash))
        && (words.is_empty() || addressing(words) || words.iter().all(|&word| closing(word)))
}

/// Whether a fragment ends on a comma right after its last number and at most
/// three words, as in "John 3 16," or "John 3 16, ehm,", or on "not" or "and" there: "John
/// 3:16, not" / "today". The speaker is not done, so the item is held until the next fragment
/// says more. A fragment that ends on the item itself, with no comma, goes out at once.
pub(crate) fn trails_off(tokens: &[Token<'_>]) -> bool {
    let last = tokens.iter().rposition(Token::is_number);
    last.is_some_and(|last| {
        let tail = &tokens[last + 1..];
        let stopped = tail.iter().any(|token| token.kind == Kind::Stop);
        !stopped && ends_on_marker(tail, 0) || unfinished(tail)
    })
}

/// Whether what trails an item is only a comma, a filler or an address ("church", "my brothers
/// and sisters"), so that silence after it means the speaker was done. "not", "no", "and" or a
/// speaker word ask for more, and so does a correction, so those stay cards.
pub(crate) fn lapsed(tail: &[Token<'_>]) -> bool {
    let mut words = [""; 8];
    let plain = tail
        .iter()
        .all(|t| matches!(t.kind, Kind::Word(_) | Kind::Comma));
    let Some(count) = heads(tail, &mut words).filter(|_| plain) else {
        return false;
    };
    let words = &words[..count];
    let asks = words.iter().any(|&word| among(word, &["no", "oh"]))
        || words.first().is_some_and(|&word| among(word, &["and"]))
        || words
            .last()
            .is_some_and(|&word| among(word, &["and", "of"]));
    count == 0 || addressing(words) && !asks
}

/// [`lapsed`] for a verse, where a lone trailing "and" is only a speaker drifting off: "John 3:16
/// and" then silence is the plain verse. A hymn's "and" may be half a number, so it keeps [`lapsed`].
pub(crate) fn verse_lapsed(tail: &[Token<'_>]) -> bool {
    let mut words = tail.iter().filter(|t| matches!(t.kind, Kind::Word(_)));
    let alone = words.next().is_some_and(|word| word.is_word("and")) && words.next().is_none();
    alone
        && tail
            .iter()
            .all(|t| matches!(t.kind, Kind::Word(_) | Kind::Comma))
        || lapsed(tail)
}

pub(super) const DETERMINERS: &[&str] = &["the", "our", "this", "that", "these", "your"];

/// The one reader of what trails an item: whether `tail`, the tokens after it, is a short
/// clause the speaker has not finished, so the next fragment decides what became of the item.
/// It ends on a comma, on an address ("church", "Pastor Mensah",
/// "my people"), on a subject or opener ("we", "he", "you", "the choir", "let us", "it's"),
/// on a speaker and a helper verb ("we will"), on "not", "and" or "but" that opens a
/// clause or follows a speaker, a helper, an address or "but" ("brethren, not", "but not"), or
/// on "not" and a determiner ("not this", "not in this"). "fear not" is a quote. It allocates
/// nothing.
pub(crate) fn unfinished(tail: &[Token<'_>]) -> bool {
    let mut all = [""; 8];
    let Some(total) = heads(tail, &mut all) else {
        return false;
    };
    if tail.is_empty() || tail.iter().any(|token| token.kind == Kind::Stop) {
        return false;
    }
    let ends_on_comma = tail.last().is_some_and(|token| token.kind == Kind::Comma);
    // "Hymn 120 everybody" and "2 please" run on, so only a comma before them leaves it open.
    let started = tail.first().is_some_and(|token| token.kind == Kind::Comma);
    // An address before the last comma ("my brothers and sisters, we are") is read apart.
    let comma = tail
        .iter()
        .rposition(|t| t.kind == Kind::Comma)
        .filter(|&at| at + 1 < tail.len());
    let (tail, first) = match comma {
        Some(at) => {
            let before = tail[..at]
                .iter()
                .filter(|t| matches!(t.kind, Kind::Word(_)))
                .count();
            if addressing(&all[..before]) {
                (&tail[at + 1..], before)
            } else {
                (tail, 0)
            }
        }
        None => (tail, 0),
    };
    let words = &all[first..total];
    let word = |back: usize| words.len().checked_sub(back).map(|at| words[at]);
    let is = |back: usize, list: &[&str]| word(back).is_some_and(|w| among(w, list));
    // Whether a comma or the item itself comes `back` tokens before the end.
    let opens = |back: usize| {
        tail.iter()
            .rev()
            .nth(back)
            .is_none_or(|t| t.kind == Kind::Comma)
    };
    let helper = |w: &str| modal(w) || among(w, AUX) || w.eq_ignore_ascii_case("do");
    let open = match tail.last().filter(|token| token.kind != Kind::Comma) {
        None => true,
        Some(token) => {
            let raw = match token.kind {
                Kind::Word(raw) => raw,
                _ => "",
            };
            let last = words.last().copied().unwrap_or_default();
            if last.eq_ignore_ascii_case("of") {
                // "men of" / "God", but not "two verses of" / "63".
                word(2).is_some_and(room)
            } else if is(1, &["we", "i", "they", "una", "my", "oh"]) {
                true
            } else if is(1, &["he", "she"]) {
                started
            } else if is(1, &["it"]) {
                // "it's" starts a refusal ("it's not our text"), and so may "it", "you" or
                // "let" alone after a comma. "Please" ends an order, so it goes out.
                started && opens(1) || raw.contains(['\'', '\u{2019}'])
            } else if is(1, &["you", "let", "forget"]) {
                // "forget" alone starts a refusal ("forget it").
                started && opens(1)
            } else if is(1, &["not", "never", "and", "but"]) {
                opens(1)
                    || word(2).is_some_and(|w| {
                        speaker(w) || helper(w) || room(w) || w.eq_ignore_ascii_case("but")
                    })
            } else if is(1, DETERMINERS) || is(1, &["in", "at"]) {
                is(1, DETERMINERS) && opens(1) || is(2, &["not"]) || is(3, &["not"])
            } else {
                // "we will", the Pidgin "no be" that may go on to "today", "let us", and
                // "the choir" or an address.
                word(2).is_some_and(|w| {
                    (speaker(w) || started && among(w, &["it"])) && helper(last)
                        || among(w, &["no"]) && among(last, &["be"])
                }) || started && helper(last) && addressing(&words[..words.len() - 1])
                    || among(last, &["us"]) && is(2, &["let"])
                    || started && words.len() == 2 && opens(2) && is(2, DETERMINERS)
                    || started && addressing(words)
            }
        }
    };
    let short = words.len() <= 4 || ends_on_comma && addressing(&all[..total]);
    open && short
}

/// Whether the words after a held item end on `word` ("and" asks for what comes next, "not"
/// for what it is set against), with or without a comma or a filler ("um") after it.
pub(crate) fn ends_on(tail: &str, expected: &str) -> bool {
    let words = tail.split_whitespace().rev();
    let mut words = words.map(|part| part.trim_matches(|ch: char| !ch.is_alphanumeric()));
    words
        .find(|word| !word.is_empty() && !is_filler(word))
        .is_some_and(|word| word.eq_ignore_ascii_case(expected))
}

/// Whether a fragment is a number and no more, after up to two words: "17" or
/// "maybe 8 38". No verse is read from it, but it is probably a second one, so
/// the item held before it stays a card.
pub(crate) fn opens_with_number(tokens: &[Token<'_>]) -> bool {
    let mut rest = tokens
        .iter()
        .filter(|token| !pause(token))
        .skip_while(|t| !t.is_number());
    let mut lead = tokens
        .iter()
        .filter(|token| !pause(token))
        .take_while(|t| !t.is_number());
    // "then hymn 120" counts a hymn, not a second verse.
    lead.clone().count() <= 2
        && !lead.any(|token| token.is_any(LABELS))
        && rest.next().is_some()
        && rest.all(Token::is_number)
}

/// Whether a fragment is only fillers and self-corrections, no number and no more: "um", "I
/// mean". It says nothing of the item held before it, so the hold goes on. "Please stand" and
/// "amen" do say what became of it.
pub(crate) fn only_trailing_words(tokens: &[Token<'_>]) -> bool {
    let rest = &tokens[marker_run(tokens, 0)..];
    // "Hymn 72," / "church," / "we won't sing it": a name called out keeps the hold too.
    let mut words = [""; 8];
    rest.iter()
        .all(|token| matches!(token.kind, Kind::Word(_)) || pause(token))
        && !tokens.iter().any(Token::is_number)
        && heads(rest, &mut words).is_some_and(|n| n == 0 || addressing(&words[..n]))
}
