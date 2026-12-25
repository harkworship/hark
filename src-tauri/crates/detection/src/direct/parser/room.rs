//! Words that only address the room: "church", "my people", "Pastor John".

use super::tokens::{among, is_filler, Kind, Token};

/// One word of address said right after a marker, as in "sorry church, 63".
/// Only the first one counts, so a longer remark is not swallowed.
pub(crate) const ADDRESS_WORDS: &[&str] = &[
    "o",
    "church",
    "guys",
    "sir",
    "ma",
    "ma'am",
    "madam",
    "everyone",
    "everybody",
    "friends",
    "brethren",
    "brothers",
    "sisters",
    "folks",
    "saints",
    "congregation",
    "people",
    "family",
    "mummy",
    "daddy",
    "oga",
];

/// Words of address only a preacher says between two verses or after a refusal, where a
/// name can't follow. "Pastor" is left out of [`ADDRESS_WORDS`], since "Pastor Mensah will
/// read" is a speaker.
const CALLS: &[&str] = &["pastor", "mama", "papa", "beloved"];

/// [`address_len`] when `wanted`, so the lookup is skipped otherwise.
pub(super) fn address_step(tokens: &[Token<'_>], at: usize, wanted: bool) -> usize {
    if wanted {
        address_len(tokens, at)
    } else {
        0
    }
}

/// How many tokens a word of address takes at `at`, or 0: "church", "Pastor", "my people",
/// "my dear brethren". "my" and "dear" count only before an address word, so "my text" is not.
pub(super) fn address_len(tokens: &[Token<'_>], at: usize) -> usize {
    // Numbers and marks are no address, so skip the word lists.
    if !tokens
        .get(at)
        .is_some_and(|token| matches!(token.kind, Kind::Word(_)))
    {
        return 0;
    }
    address_run(
        |offset| match tokens.get(at + offset).map(|token| token.kind) {
            Some(Kind::Word(word)) => Some(word),
            _ => None,
        },
    )
}

/// The one reader of an address, for tokens ([`address_len`]) and for clause words
/// ([`addressing`]): how many words from the first `word(0)` are one, or 0.
fn address_run<'a>(word: impl Fn(usize) -> Option<&'a str>) -> usize {
    let is = |at: usize, list: &[&str]| word(at).is_some_and(|word| among(word, list));
    let mut lead = 0;
    while is(lead, &["my", "dear", "our"]) && lead < 2 {
        lead += 1;
    }
    let Some(first) = word(lead) else { return 0 };
    // "brothers and sisters" and "ladies and gentlemen" are one address, not three words.
    let pair = |other: &[&str]| is(lead + 1, &["and"]) && is(lead + 2, other);
    let len = if among(first, &["ladies", "gentlemen"]) {
        if !pair(&["ladies", "gentlemen"]) {
            return 0;
        }
        lead + 3
    } else if among(first, ADDRESS_WORDS) || among(first, CALLS) {
        let kin = &["brothers", "brethren", "sisters"];
        lead + 1 + 2 * usize::from(among(first, kin) && pair(kin))
    } else {
        return 0;
    };
    // "my dear brothers and sisters in Christ" is still the address.
    let the = is(len + 1, &["the"]);
    if is(len, &["in"]) && (is(len + 1, &["christ", "jesus"]) || the && is(len + 2, &["lord"])) {
        return len + 2 + usize::from(the);
    }
    len
}

/// A word of address to the room: "church", "my people", "dear brother", "ladies".
pub(super) fn room(word: &str) -> bool {
    among(word, ADDRESS_WORDS)
        || among(
            word,
            &["my", "dear", "our", "brother", "sister", "beloved", "men"],
        )
        || among(word, &["ladies", "gentlemen"])
}

/// Titles that address the room alone ("Deacon,") or with a name ("Elder Mensah,"). They stay
/// out of [`ADDRESS_WORDS`], since "Elder Mensah will read" and a name after a song are no
/// address.
const TITLES: &[&str] = &["pastor", "elder", "deacon"];

/// Whether the words of a clause only address someone: "church", "my brothers and sisters",
/// "men of God", "brother Kwame", or a "no" or "oh" that starts what comes next.
pub(crate) fn addressing(words: &[&str]) -> bool {
    let titled =
        words.len() == 2 && (among(words[0], TITLES) || among(words[0], &["brother", "sister"]));
    if titled {
        return true;
    }
    // The same reader as [`address_len`] takes whole runs ("ladies and gentlemen", "my brothers
    // and sisters in Christ"); the words it leaves are read one by one.
    let mut at = 0;
    while at < words.len() {
        let word = words[at];
        let run = address_run(|offset| words.get(at + offset).copied());
        if run > 0 {
            at += run;
        } else if room(word)
            || is_filler(word)
            || among(word, &["and", "of", "god", "no", "oh"])
            || among(word, TITLES)
        {
            at += 1;
        } else {
            return false;
        }
    }
    !words.is_empty()
}
