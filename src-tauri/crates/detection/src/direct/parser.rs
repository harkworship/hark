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

fn lex(text: &str) -> impl Iterator<Item = Token<'_>> {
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

pub(crate) fn ordinal(word: &str) -> Option<i32> {
    [
        (1, "first", "1st"),
        (2, "second", "2nd"),
        (3, "third", "3rd"),
    ]
    .into_iter()
    .find(|&(_, spoken, written)| {
        word.eq_ignore_ascii_case(spoken) || word.eq_ignore_ascii_case(written)
    })
    .map(|(value, _, _)| value)
}

/// "eighth", "twentieth" or "8th" as a number, for chapters said as
/// ordinals. `ordinal` above covers only the three that start book names.
fn chapter_ordinal(word: &str) -> Option<i32> {
    const ORDINALS: [&str; 19] = [
        "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth",
        "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth",
        "seventeenth", "eighteenth", "nineteenth",
    ];
    const TENS: [&str; 8] = [
        "twentieth", "thirtieth", "fortieth", "fiftieth", "sixtieth", "seventieth",
        "eightieth", "ninetieth",
    ];
    if let Some(digits) = ["st", "nd", "rd", "th"]
        .iter()
        .find_map(|suffix| word.strip_suffix(suffix))
        .filter(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return digits.parse().ok();
    }
    let position = |list: &[&str]| {
        list.iter()
            .position(|candidate| word.eq_ignore_ascii_case(candidate))
            .and_then(|index| i32::try_from(index).ok())
    };
    position(&ORDINALS)
        .map(|index| index + 1)
        .or_else(|| position(&TENS).map(|index| 20 + 10 * index))
}

/// The chapter in "the eighth chapter of" or "chapter eight of", when
/// `before` ends with one of them. `before` is every token ahead of a book
/// name, and `text` is what they were cut from.
pub(super) fn chapter_before(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let rest = before_of(tokens)?;
    let word = |token: &Token<'_>| &text[token.start..token.end];
    let tens = |token: &Token<'_>| {
        spoken(&[*token], 0).filter(|value| value % 10 == 0 && *value >= 20)
    };
    let sum = |before: &Token<'_>, unit: &Token<'_>| {
        let unit = chapter_ordinal(word(unit)).filter(|unit| *unit < 10);
        unit.zip(tens(before)).map(|(unit, tens)| tens + unit)
    };
    match rest {
        // "twenty-first chapter of" and "twenty first chapter of"
        [.., before, dash, unit, chapter]
            if chapter_word(chapter) && dash.kind == Kind::Dash && tens(before).is_some() =>
        {
            sum(before, unit)
        }
        [.., before, unit, chapter] if chapter_word(chapter) && tens(before).is_some() => {
            sum(before, unit)
        }
        [.., unit, chapter] if chapter_word(chapter) => chapter_ordinal(word(unit)),
        _ => number_after(rest, chapter_word, consume_number_at),
    }
}

/// The verse in "verse 5 of", when `before` ends with it. `before` is every
/// token ahead of a book name.
pub(super) fn verse_before(tokens: &[Token<'_>]) -> Option<i32> {
    number_after(before_of(tokens)?, verse_word, explicit_verse_number)
}

/// The tokens before a closing "of".
fn before_of<'a, 'b>(tokens: &'a [Token<'b>]) -> Option<&'a [Token<'b>]> {
    match tokens {
        [rest @ .., last] if last.is_word("of") => Some(rest),
        _ => None,
    }
}

/// The number a marker word ("chapter", "verse") in the last few tokens of `rest` takes, when
/// it ends `rest`.
fn number_after(
    rest: &[Token<'_>],
    is_marker: impl Fn(&Token<'_>) -> bool,
    read: impl Fn(&[Token<'_>], usize) -> Option<(i32, usize)>,
) -> Option<i32> {
    let at = rest.len().saturating_sub(4);
    let from = rest[at..].iter().rposition(is_marker)? + at;
    read(rest, from + 1).filter(|&(_, end)| end == rest.len()).map(|(number, _)| number)
}

pub fn parse_spoken_number(word: &str) -> Option<i32> {
    const SMALL: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: [&str; 8] = [
        "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
    ];
    if !(3..=9).contains(&word.len()) {
        return None;
    }
    if word.eq_ignore_ascii_case("hundred") {
        return Some(100);
    }
    if let Some(index) = SMALL
        .iter()
        .position(|candidate| word.eq_ignore_ascii_case(candidate))
    {
        return i32::try_from(index).ok();
    }
    let index = TENS
        .iter()
        .position(|candidate| word.eq_ignore_ascii_case(candidate))?;
    Some(20 + 10 * i32::try_from(index).ok()?)
}

fn spoken(tokens: &[Token<'_>], index: usize) -> Option<i32> {
    match tokens.get(index)?.kind {
        Kind::Word(word) => parse_spoken_number(word),
        _ => None,
    }
}

fn under_hundred(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let value = spoken(tokens, start)?;
    if (20..100).contains(&value) && value % 10 == 0 {
        let mut unit = start + 1;
        if let Some(dash) = tokens.get(unit) {
            if dash.kind == Kind::Dash
                && dash.start == tokens[start].end
                && tokens
                    .get(unit + 1)
                    .is_some_and(|next| next.start == dash.end)
            {
                unit += 1;
            }
        }
        if let Some(ones) = spoken(tokens, unit).filter(|value| (1..=9).contains(value)) {
            return Some((value + ones, unit + 1));
        }
    }
    Some((value, start + 1))
}

pub(crate) fn consume_number_at(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let token = tokens.get(start)?;
    if let Kind::Number(value) = token.kind {
        return Some((value, start + 1));
    }
    let hundred = if token.is_word("hundred") {
        Some((100, start + 1))
    } else if tokens
        .get(start + 1)
        .is_some_and(|next| next.is_word("hundred"))
    {
        let multiplier = if token.is_word("a") {
            Some(1)
        } else {
            spoken(tokens, start)
        };
        multiplier
            .filter(|value| (1..=9).contains(value))
            .map(|value| (value * 100, start + 2))
    } else {
        None
    };
    if let Some((value, end)) = hundred {
        let remainder =
            end + usize::from(tokens.get(end).is_some_and(|token| token.is_word("and")));
        return Some(
            under_hundred(tokens, remainder)
                .filter(|(number, _)| *number < 100)
                .map_or((value, end), |(number, end)| (value + number, end)),
        );
    }
    under_hundred(tokens, start)
}

pub(crate) fn number_prefix(text: &str) -> Option<(i32, &str)> {
    let mut head = [Token {
        kind: Kind::Other,
        start: 0,
        end: 0,
    }; 6];
    let count = head
        .iter_mut()
        .zip(lex(text))
        .map(|(slot, token)| *slot = token)
        .count();
    let (number, end) = consume_number_at(&head[..count], 0)?;
    Some((number, &text[head[end - 1].end..]))
}

pub(crate) fn grouped_hundreds(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let hundreds = spoken(tokens, start).filter(|value| (1..=9).contains(value))?;
    let (tail, end) = if tokens
        .get(start + 1)
        .is_some_and(|token| token.is_word("oh"))
    {
        (
            spoken(tokens, start + 2).filter(|value| (0..=9).contains(value))?,
            start + 3,
        )
    } else if let Some(tens) = spoken(tokens, start + 1).filter(|value| (0..=9).contains(value)) {
        (
            10 * tens + spoken(tokens, start + 2).filter(|value| (0..=9).contains(value))?,
            start + 3,
        )
    } else {
        let (value, end) = under_hundred(tokens, start + 1)?;
        if !(10..100).contains(&value) {
            return None;
        }
        (value, end)
    };
    Some((100 * hundreds + tail, end))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Address {
    Book,
    Chapter {
        number: i32,
        awaiting_verse: bool,
        at_end: bool,
        /// A comma or full stop came straight after the number: "Ezekiel 37, the valley".
        paused: bool,
        /// How plainly the words after the number talk about the chapter.
        talk: Talk,
    },
    Verse {
        chapter: Option<i32>,
        first: i32,
        end: Option<i32>,
        also: Also,
    },
}

/// How plainly the words after a chapter number talk about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Talk {
    /// Nothing says so, or they count something: "Ruth 2 cars are blocking".
    No,
    /// They could be about a person too: "John 3 about the parking", "Mark 3 Sarah wants".
    Loose,
    /// A verb and its object: "Job 38 is where God answers", "Acts 2 shows us".
    Clear,
}

/// The verses named after the first, in the order said: "verses 3, 5 and 9" or "3:23 and
/// 6:23". A chapter of `None` is the first verse's chapter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Also {
    verses: [(Option<i32>, i32); 4],
    len: u8,
}

impl Also {
    pub(super) const NONE: Self = Self { verses: [(None, 0); 4], len: 0 };

    fn push(&mut self, chapter: Option<i32>, verse: i32) -> bool {
        let Some(slot) = self.verses.get_mut(usize::from(self.len)) else { return false };
        *slot = (chapter, verse);
        self.len += 1;
        true
    }

    pub(super) fn is_empty(self) -> bool {
        self.len == 0
    }

    pub(super) fn len(self) -> usize {
        usize::from(self.len)
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = (Option<i32>, i32)> + '_ {
        self.verses[..usize::from(self.len)].iter().copied()
    }

    fn contains(self, chapter: Option<i32>, verse: i32) -> bool {
        self.iter().any(|(said, listed)| {
            listed == verse && (said.is_none() || chapter.is_none() || said == chapter)
        })
    }
}

pub(super) fn chapter_word(token: &Token<'_>) -> bool {
    token.is_word("chapter")
}

pub(super) fn verse_word(token: &Token<'_>) -> bool {
    token.is_any(&["verse", "verses"])
}

fn verse_separator(token: &Token<'_>) -> bool {
    verse_word(token) || token.is_any(&["versus", "v", "vs"])
}

/// Words that can sit between a chapter and "verse": "Romans 8, and from
/// verse 28". Anything else, as in "Psalm 23 we sang verse 3", is talk.
fn leads_to_verse(token: &Token<'_>) -> bool {
    token.kind == Kind::Comma
        || token.is_any(&[
            "and", "at", "from", "in", "the", "then", "beginning", "starting", "reading", "read",
            "look", "looking", "i'm", "i’m", "i", "am", "we", "we're", "we’re", "we'll", "we’ll",
            "will", "are", "uh", "um", "er", "ah", "start", "begin", "let's", "let’s", "let", "us",
            "shall",
        ])
}

/// How many tokens after a chapter lead to the word "verse": the words of `leads_to_verse`
/// and a word of address between, as in "Psalm 23, church, verse 4".
fn lead_len(rest: &[Token<'_>]) -> usize {
    let mut at = 0;
    while at < 8 {
        let Some(token) = rest.get(at) else { break };
        let step = if leads_to_verse(token) { 1 } else { address_len(rest, at) };
        if step == 0 {
            break;
        }
        at += step;
    }
    at
}

fn ignore_intro(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash | Kind::Other)
        || token.is_any(&["uh", "um", "er", "ah"])
}

/// Words after "9:30" that make it a time: "on Sunday", "service", "a.m.",
/// "this evening".
fn time_talk(tokens: &[Token<'_>], at: usize) -> bool {
    let Some(token) = tokens.get(at) else {
        return false;
    };
    let word_at = |offset: usize, word: &str| {
        tokens.get(at + offset).is_some_and(|next| next.is_word(word))
    };
    token.is_any(&[
        "on", "tonight", "tomorrow", "sharp", "o'clock", "o’clock", "prompt", "gmt", "monday",
        "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "service", "meeting",
        "am", "pm",
    ]) || (token.is_word("this") && word_at(1, "evening"))
        || (token.is_any(&["a", "p"])
            && tokens.get(at + 1).is_some_and(|stop| stop.kind == Kind::Stop)
            && word_at(2, "m"))
}

pub(super) fn quantity_word(token: &Token<'_>) -> bool {
    token.is_any(&[
        "am",
        "pm",
        "people",
        "men",
        "women",
        "brothers",
        "sisters",
        "souls",
        "members",
        "students",
        "families",
        "volunteers",
        "years",
        "days",
        "hours",
        "minutes",
        "seconds",
        "times",
        "things",
        "places",
        "other",
        "others",
        "more",
        "weeks",
        "months",
        "kids",
        "children",
        "dollars",
        "percent",
        // "Mark 4.5 million" is money.
        "thousand",
        "million",
        "billion",
        // "Genesis 1 1 year" and "Luke 2 10 cedis" count too.
        "year",
        "day",
        "hour",
        "minute",
        "week",
        "month",
        "time",
        "thing",
        "place",
        "person",
        "man",
        "woman",
        "child",
        "kid",
        "olds",
        "o'clock",
        "o’clock",
        "dollar",
        "cedi",
        "cedis",
        "pesewa",
        "pesewas",
        "naira",
        "kobo",
        "pound",
        "pounds",
        "pence",
        "mile",
        "miles",
        "tonight",
    ])
}

fn explicit_verse_number(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    grouped_hundreds(tokens, start).or_else(|| consume_number_at(tokens, start))
}

/// A filler or a word of address, which a speaker may drop between two verses.
fn soft_word(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(word)
        if is_filler(word) || among(word, ADDRESS_WORDS) || among(word, &["ehm", "beloved"]))
}

/// How many tokens from `at` are commas, fillers and words of address (up to three words), and
/// how many of them are words.
fn soft_run(tokens: &[Token<'_>], at: usize) -> (usize, usize) {
    let (mut len, mut words) = (0, 0);
    while let Some(token) = tokens.get(at + len) {
        if token.kind == Kind::Comma {
            len += 1;
            continue;
        }
        let step = if matches!(token.kind, Kind::Word(word)
            if is_filler(word) || among(word, &["ehm", "beloved"]))
        {
            1
        } else {
            address_len(tokens, at + len)
        };
        if step == 0 || words == 3 {
            break;
        }
        words += 1;
        len += step;
    }
    (len, words)
}

fn verse_range(tokens: &[Token<'_>], first: i32, after: usize, chapter: Option<i32>) -> Address {
    // "12 1, 2" and "16, 17 and 18" count up by one: a list read as a range.
    let (mut top, mut after) = (first, after);
    // "8:28, um, and verse 29" reads as "8:28, and verse 29": a filler or an address between
    // the verses is passed over, leaving the comma that ends the run.
    let (run, words) = soft_run(tokens, after);
    if words > 0 {
        after += run - usize::from(tokens[after + run - 1].kind == Kind::Comma);
    }
    // "8:28, church, 5:8" may be a correction, so a comma alone no longer lists a verse.
    let softened = words > 0;
    while tokens.get(after).is_some_and(|token| token.kind == Kind::Comma) {
        match explicit_verse_number(tokens, after + 1) {
            Some((next, end))
                if top.checked_add(1) == Some(next)
                    && !tokens.get(end).is_some_and(|tail| {
                        quantity_word(tail) || tail.is_word("of") || tail.kind == Kind::Colon
                    }) =>
            {
                (top, after) = (next, end);
            }
            _ => break,
        }
    }
    let listed = top != first;
    let mut end = listed.then_some(top);
    let (mut also, mut high, mut at) = comma_list(tokens, top, after);
    let mut closed = also.is_empty();
    // "John 1:1, 1:14" says the chapter again before each verse.
    let mut current = chapter;
    if let Some(now) = chapter.filter(|_| also.is_empty() && !softened) {
        let comma = |at: usize, now| {
            let comma = tokens.get(at).is_some_and(|token| token.kind == Kind::Comma);
            comma.then(|| listed_chapter(tokens, at + 1, now)).flatten()
        };
        let (now, last, after_last) = list_on(&mut also, now, at, comma);
        (current, high, at) = (Some(now), last.unwrap_or(high), after_last);
    }
    let separator = at
        + usize::from(
            tokens
                .get(at)
                .is_some_and(|token| token.kind == Kind::Comma),
        );
    if let Some(token) = tokens.get(separator) {
        // "Genesis 1:1, then chapter 2 verse 7" lists the next one too.
        let conjunction = token.is_word("and")
            || token.is_word("then") && tokens.get(separator + 1).is_some_and(chapter_word);
        // "to verse 18", "through to 20", "to the end of verse 18"
        let lead = (also.is_empty() && !conjunction)
            .then(|| range_lead(&tokens[separator..]))
            .flatten();
        if conjunction || also.is_empty() && token.kind == Kind::Dash || lead.is_some() {
            let mut next = separator + lead.map_or(1, |(skip, said)| skip - usize::from(said));
            // "and, 17": Whisper may put a comma after the "and".
            let commas = tokens[next..].iter().take_while(|t| t.kind == Kind::Comma).count();
            next += commas * usize::from(conjunction);
            // "and also verse 9"
            next += usize::from(conjunction && tokens.get(next).is_some_and(|t| t.is_word("also")));
            // "and, church, verse 17": an address after the "and" is passed over. "and um 17"
            // stays a card, since a filler there may be a number that has not come yet.
            if conjunction {
                let (run, words) = soft_run(tokens, next);
                let filler = tokens[next..next + run].iter().any(
                    |token| matches!(token.kind, Kind::Word(word) if is_filler(word)),
                );
                next += run * usize::from(words > 0 && !filler);
            }
            let said_verse = tokens.get(next).is_some_and(verse_separator);
            next += usize::from(said_verse);
            if let Some((other, verse, after_other)) = conjunction
                .then(|| chapter.and(other_chapter(tokens, next)))
                .flatten()
            {
                // "Romans 3:23 and 6:23" names a verse in another chapter.
                closed = also.push(Some(other), verse);
                (current, at) = (Some(other), after_other);
            } else if let Some((last, after_last)) = in_chapter(tokens, next, current) {
                let tail = tokens.get(after_last);
                // "John 3:16 and 3 more things" is prose. "and 18", "and 18
                // says" and "and verse 18" are verses. "and 2" after 16 is not a verse
                // after it: it may be "2 Corinthians".
                let ended = tail.is_none_or(|tail| matches!(tail.kind, Kind::Comma | Kind::Stop));
                let prose = conjunction
                    && !said_verse
                    && (last <= high || last > high.saturating_add(10) && !ended);
                // "and 6 of the sheep" counts, like "verse 5 of Romans" does.
                let counted = tail.is_some_and(|tail| {
                    quantity_word(tail) || tail.is_word("of") || tail.kind == Kind::Colon
                });
                if !prose && !counted {
                    if conjunction && (high.checked_add(1) != Some(last) || !also.is_empty()) {
                        // "16, 17 and 19" is a run and one more verse.
                        closed = also.push(current, last);
                    } else {
                        end = Some(last);
                    }
                    at = after_last;
                }
            }
        }
    }
    // "Hebrews 12:1 and 2, then chapter 13 verse 5" goes on to more verses.
    if let (true, Some(now)) = (closed, current) {
        list_on(&mut also, now, at, |at, now| joined(tokens, at, now, !softened));
    }
    if !closed {
        also = Also::NONE;
    }
    Address::Verse {
        chapter,
        first,
        end,
        also,
    }
}

/// "verses 3, 5 and 9": numbers after commas, rising from `top`, that an "and" and one more
/// number close. Gives the list, its highest verse and where it ends, or nothing.
fn comma_list(tokens: &[Token<'_>], top: i32, after: usize) -> (Also, i32, usize) {
    let mut also = Also::NONE;
    let (mut high, mut at) = (top, after);
    while tokens.get(at).is_some_and(|token| token.kind == Kind::Comma) {
        match explicit_verse_number(tokens, at + 1) {
            Some((next, after_next))
                if next > high
                    && tokens.get(after_next).is_some_and(|tail| {
                        tail.kind == Kind::Comma || tail.is_word("and")
                    })
                    && also.push(None, next) =>
            {
                (high, at) = (next, after_next);
            }
            _ => break,
        }
    }
    if also.is_empty() || closes_list(tokens, at) {
        (also, high, at)
    } else {
        (Also::NONE, top, after)
    }
}

/// Whether an "and" and a number close a list at `at`: "3, 5 and 9", "4, 5, and 7".
fn closes_list(tokens: &[Token<'_>], at: usize) -> bool {
    let at = at + usize::from(tokens.get(at).is_some_and(|token| token.kind == Kind::Comma));
    tokens.get(at).is_some_and(|token| token.is_word("and"))
        && tokens[at + 1..]
            .iter()
            .find(|token| !token.is_any(&["also", "verse", "verses"]))
            .is_some_and(Token::is_number)
}

/// "6:23" at `at`, a chapter and verse said with a colon and nothing after them that makes
/// them a time or a count.
fn other_chapter(tokens: &[Token<'_>], at: usize) -> Option<(i32, i32, usize)> {
    // "and chapter 53 verse 3" says it in words.
    let said = tokens.get(at).is_some_and(chapter_word);
    let (chapter, colon) = consume_number_at(tokens, at + usize::from(said))?;
    let comma = usize::from(said && tokens.get(colon)?.kind == Kind::Comma);
    let separator = tokens.get(colon + comma)?;
    let marked = if said { verse_word(separator) } else { separator.kind == Kind::Colon };
    if !marked {
        return None;
    }
    let (verse, after) = explicit_verse_number(tokens, colon + comma + 1)?;
    // "and 4:32 say the same" is a verse. "and 6:30 on Sunday" and "and 4:30 pm" are not.
    let counted = tokens.get(after).is_some_and(|tail| {
        quantity_word(tail) || tail.is_word("of") || tail.kind == Kind::Colon
    });
    (!counted && !time_talk(tokens, after)).then_some((chapter, verse, after))
}

/// Adds each verse `next` reads from `at` on, in chapter `now` or the one it names, until it
/// reads none or the list is full. Gives the last chapter, the last verse and where it ends.
fn list_on(
    also: &mut Also,
    mut now: i32,
    mut at: usize,
    next: impl Fn(usize, i32) -> Option<(i32, i32, usize)>,
) -> (i32, Option<i32>, usize) {
    let mut last = None;
    while let Some((chapter, verse, after)) = next(at, now) {
        if !also.push(Some(chapter), verse) {
            break;
        }
        (now, last, at) = (chapter, Some(verse), after);
    }
    (now, last, at)
}

/// `other_chapter` after a comma or a joiner, where "10:30" with no word for the chapter is
/// more likely a time, unless it stays in the chapter `now`.
fn listed_chapter(tokens: &[Token<'_>], at: usize, now: i32) -> Option<(i32, i32, usize)> {
    let said = tokens.get(at).is_some_and(chapter_word);
    other_chapter(tokens, at)
        .filter(|&(chapter, verse, _)| said || chapter == now || !clock_like(chapter, verse))
}

/// A verse number at `at`. "and one fourteen" after John 1:1 is 1:14, said the way a
/// chapter and verse are read out together.
fn in_chapter(tokens: &[Token<'_>], at: usize, now: Option<i32>) -> Option<(i32, usize)> {
    match grouped_hundreds(tokens, at) {
        Some((number, end)) if now == Some(number / 100) && number % 100 > 0 => {
            Some((number % 100, end))
        }
        _ => explicit_verse_number(tokens, at),
    }
}

/// One more verse after a joiner at `at`: ", 1:12", "then chapter 13 verse 5", "and then
/// 4:7", "also verse 9", "as well as 2:10". A bare number is not one: "then 2 notices".
/// A comma alone joins only a chapter and verse, and only when `comma` allows it.
fn joined(tokens: &[Token<'_>], at: usize, now: i32, comma: bool) -> Option<(i32, i32, usize)> {
    const JOINERS: &[&[&str]] =
        &[&["and", "then"], &["and", "also"], &["as", "well", "as"], &["and"], &["then"], &["also"]];
    let commas = tokens[at.min(tokens.len())..]
        .iter()
        .take_while(|token| token.kind == Kind::Comma)
        .count();
    let start = at + commas;
    let words = JOINERS
        .iter()
        .find(|phrase| {
            phrase.iter().enumerate().all(|(offset, word)| {
                tokens.get(start + offset).is_some_and(|token| token.is_word(word))
            })
        })
        .map_or(0, |phrase| phrase.len());
    if words == 0 && (commas == 0 || !comma) {
        return None;
    }
    let next = start + words;
    if !tokens.get(next).is_some_and(verse_word) {
        return listed_chapter(tokens, next, now);
    }
    let (verse, after) = explicit_verse_number(tokens, next + 1)?;
    // "verse 3, verse 8 and verse 12": a comma lists a verse said again only when the
    // list goes on, so "8:28, verse 29." stays a fix.
    if words == 0 && joined(tokens, after, now, comma).is_none() {
        return None;
    }
    let counted = tokens.get(after).is_some_and(|tail| {
        quantity_word(tail) || tail.is_word("of") || tail.kind == Kind::Colon
    });
    (!counted && verse > 0).then_some((now, verse, after))
}

fn chapter_number(tokens: &[Token<'_>], start: usize, grouped: bool) -> Option<(i32, usize)> {
    if grouped {
        if let Some((number, end)) = grouped_hundreds(tokens, start) {
            // "one nineteen, verse one oh five": a comma may come before the "verse".
            let next = end + usize::from(tokens.get(end).is_some_and(|t| t.kind == Kind::Comma));
            if number <= 150
                && (end == tokens.len() || tokens.get(next).is_some_and(verse_separator))
            {
                return Some((number, end));
            }
        }
    }
    consume_number_at(tokens, start)
}

/// Words that start a spoken self-correction. The song spotter reads the same list.
pub(crate) const CORRECTION_WORDS: &[&str] =
    &["sorry", "rather", "meant", "correction", "pardon", "oops", "apologies"];

/// Corrections said in more than one word. "pardon me" leaves a stray "me"
/// if only "pardon" is read, so these are matched whole.
const CORRECTION_PHRASES: &[&[&str]] = &[
    &["let", "me", "correct", "myself"],
    &["correct", "myself"],
    &["pardon", "me"],
    &["my", "bad"],
    &["my", "apologies"],
    &["make", "that"],
    &["i", "made", "a", "mistake"],
    &["i'm", "wrong"],
    &["i", "am", "wrong"],
    &["excuse", "me"],
    &["forgive", "me"],
    &["my", "mistake"],
    &["i", "beg", "your", "pardon"],
    &["beg", "your", "pardon"],
    &["or", "rather"],
    &["i", "mean"],
    &["i", "meant"],
    &["scratch", "that"],
    &["not", "that", "one"],
    &["wrong", "one"],
];

/// Plain refusals that cancel an item and say no number, so what they follow can't be
/// trusted. These count wherever they sit in a run of markers. "wrong verse" is read as one only
/// here, since a number after it is the next verse's own. Verses, hymns and titles all read the
/// refusals through [`refusal_phrase_len`], so the lists can't drift apart.
const REFUSALS_ANY: &[&[&str]] = &[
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
        let ch = if ch == '\u{2019}' { '\'' } else { ch.to_ascii_lowercase() };
        if len == buf.len() || !ch.is_ascii() {
            return false;
        }
        buf[len] = ch as u8;
        len += 1;
    }
    matches!(
        &buf[..len],
        b"actually" | b"that's" | b"that" | b"forget" | b"never" | b"cancel" | b"wrong"
            | b"don't" | b"do" | b"let's" | b"let" | b"we'll" | b"we" | b"no" | b"abeg"
            | b"leave" | b"nope" | b"maybe" | b"perhaps" | b"not" | b"but" | b"or" | b"scratch"
            | b"take"
    )
}

fn phrase_at(tokens: &[Token<'_>], index: usize, phrase: &[&str]) -> bool {
    tokens
        .get(index..index + phrase.len())
        .is_some_and(|run| run.iter().zip(phrase.iter()).all(|(token, word)| said(token, word)))
}

/// How many tokens the longest refusal at `index` takes, or 0, whatever follows it. The song
/// spotter takes a call back with this.
pub(crate) fn refusal_phrase_len(tokens: &[Token<'_>], index: usize) -> usize {
    let Some(first) = tokens.get(index) else { return 0 };
    let Kind::Word(spoken) = first.kind else { return 0 };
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

/// What a fragment says to the item held before it, when it is no more than that.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum PutOff {
    /// "wait", "hold on", "not yet", "later", "let's wait for the choir": not yet.
    Wait,
    /// "Romans 8:28 instead": something else is meant.
    Instead,
    /// A bare "no" or "not that one": the item is refused.
    No,
}

/// Reads a fragment said after a held verse, hymn or title as one that sets it aside. One reader
/// serves all three, so they agree on what "hold on" means. It only looks at how the fragment
/// opens, and for "instead" at how it ends or opens.
pub(crate) fn puts_off(tokens: &[Token<'_>]) -> Option<PutOff> {
    let words = |token: &Token<'_>| !matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash);
    let first = tokens.iter().position(words)?;
    let last = tokens.iter().rposition(words)?;
    // The words that lead into it are the ones a refusal or a correction leads with, a filler, or
    // an address: "Abeg wait", "Brethren, wait", "Ah, wait", "Pastor, wait".
    let mut lead = first;
    while let Some(token) = tokens.get(lead) {
        let run = address_len(tokens, lead);
        let lone = !token.is_word("wait") && leads_refusal(token, tokens.get(lead + 1));
        let filler = matches!(token.kind, Kind::Word(w) if is_filler(w))
            || token.is_any(&["oh", "okay", "ok", "nope", "lord"]);
        if run > 0 {
            lead += run;
        } else if !words(token) || lone || filler {
            lead += 1;
        } else {
            break;
        }
    }
    let said = &tokens[first..lead];
    let rest = &tokens[lead..];
    let Some(head) = rest.first() else {
        return said.iter().any(|token| token.is_any(&["no", "nope", "nah"])).then_some(PutOff::No);
    };
    // "Hosanna instead", "Instead, hymn 200", "Romans 8:28 instead" name another item, where
    // "God chose David instead" and "instead of fear" are the sermon. A lone "instead" holds.
    if head.is_word("instead") && !rest.get(1).is_some_and(|of| of.is_word("of"))
        || tokens[last].is_word("instead")
    {
        let item = || rest.iter().filter(|token| {
            matches!(token.kind, Kind::Word(_) | Kind::Number(_) | Kind::Ordinal(_))
                && !token.is_word("instead")
        });
        let small = |token: &Token<'_>| token.is_any(ITEM_WORDS);
        let capital = |token: &Token<'_>| {
            token.is_number()
                || matches!(token.kind, Kind::Word(w) if w.starts_with(char::is_uppercase))
        };
        if item().next().is_none() {
            return Some(PutOff::Instead);
        }
        if item().all(|token| small(token) || capital(token))
            && item().any(|token| capital(token) && !small(token))
        {
            return Some(PutOff::Instead);
        }
        // "We'll do hosanna instead" and "way maker instead" name an item in few words, where a
        // story ("God chose David instead", "he gave 1 son instead") tells of someone.
        let spoken: Vec<&str> = item().filter_map(|token| match token.kind {
            Kind::Word(word) => Some(word),
            _ => None,
        }).collect();
        let lowered: Vec<String> = spoken.iter().map(|word| word.to_lowercase()).collect();
        let lowered: Vec<&str> = lowered.iter().map(String::as_str).collect();
        let subject =
            head.is_any(&["i", "we", "we'll", "we’ll", "it", "this", "that", "one", "next", "make"])
                || head.is_word("instead")
                || small(head);
        // An all-capital title returned above, so "Instead, God made a way" is a sentence.
        let opens_capital = |word: &&str| word.starts_with(char::is_uppercase);
        let story = told_past(&lowered)
            || !subject && matches!(head.kind, Kind::Word(w) if w.starts_with(char::is_uppercase))
            || head.is_word("instead")
                && spoken.len() > 1
                && spoken.first().is_some_and(opens_capital);
        // Without a call or an item word to lead it, a bare lowercase name is a title or two
        // ("hosanna instead", "way maker instead"); "love your enemies instead" is the sermon.
        let bare = !subject && spoken.len() > 2;
        if rest.iter().filter(|token| matches!(token.kind, Kind::Word(_))).count() <= 6
            && !story
            && !bare
        {
            return Some(PutOff::Instead);
        }
    }
    // "Maybe later, instead Blessed Assurance": the item after "instead" is the one named.
    let instead = rest.iter().skip(1).position(|token| token.is_word("instead"));
    if let Some(at) = instead.map(|at| at + 2) {
        let named = rest[at..].iter().find(|t| matches!(t.kind, Kind::Word(_) | Kind::Number(_)));
        let capital = |t: &Token<'_>| {
            matches!(t.kind, Kind::Word(w) if w.starts_with(char::is_uppercase))
        };
        if named.is_some_and(|t| t.is_number() || capital(t)) {
            return Some(PutOff::Instead);
        }
    }
    let next = rest.get(1);
    let is = |token: Option<&Token<'_>>, words: &[&str]| token.is_some_and(|t| t.is_any(words));
    if waits(tokens) {
        return Some(PutOff::Wait);
    }
    if head.is_word("not") {
        if is(next, &["yet", "now", "today"]) {
            return Some(PutOff::Wait);
        }
        if is(next, &["that", "this"]) && is(rest.get(2), &["one"]) {
            return Some(PutOff::No);
        }
    }
    // "Later, we'll hear from the youth" is about the youth, and "later on we will pray" about
    // the prayer. Only a "later" about the item puts it off.
    let later = head.is_word("later") && !later_other_talk(rest);
    later.then_some(PutOff::Wait)
}

/// Small words that may stand in a title or around an item ("Hymn 45", "Let's sing It Is Well").
const ITEM_WORDS: &[&str] = &[
    "of", "the", "a", "and", "in", "to", "for", "hymn", "number", "verse", "chapter", "let",
    "let's", "let’s", "us", "sing", "do", "play",
];

/// Words that may stand before a put-off said at the head of a fragment.
const LEADS: &[&str] = &[
    "please", "kindly", "just", "okay", "ok", "so", "um", "uh", "oh", "and", "but", "now",
    "alright", "right", "church", "brethren", "let's", "let’s", "let", "us", "we'll",
    "we’ll", "ehen", "can", "could", "give", "me", "a", "one", "few", "small", "little", "some",
    "more", "wait", "hold", "on",
];

/// Words a "wait", "hold" or "hang" may be followed by when it asks for time.
const ASKS: &[&str] = &[
    "on", "upon", "for", "it", "that", "up", "tight", "off", "please", "a", "there",
    "everyone", "church", "till", "until", "small", "little", "bit", "first", "wait",
    "hold", "now", "here", "one", "and", "as", "make", "am", "ẹ", "ẹ́", "ẹ̀", "e", "o",
];

/// Who the booth takes a put-off from: "the pastor said wait" is an order, not a story.
const PASSES_ON: &[&str] = &[
    "pastor", "bishop", "reverend", "rev", "usher", "minister", "elder", "deacon", "daddy",
    "mummy", "mommy", "leader", "director", "producer",
];

/// Words that make a trailing "yet" part of the sermon: "your time is not yet".
const SERMON_YET: &[&str] = &[
    "god", "lord", "jesus", "christ", "he", "him", "his", "she", "her", "they", "them", "their",
    "you", "your", "thy", "thee", "thou",
];

/// Words that may stand around "patient" when it asks for time: "please be patient, church".
const PATIENT_OK: &[&str] = &[
    "please", "be", "just", "church", "everyone", "brethren", "saints", "family", "friends",
    "people", "o", "a", "little", "bit", "now", "kindly", "exercise", "have", "some", "more",
];

/// Whether the fragment puts the held item off: any wait word (or "come back", "bear
/// with", "first" by "let me", "small time") in its first eight words, with only the sermon let
/// through: "wait for the Lord", "hold on to", "stop and think", "25 minutes is all we have". A
/// wrong hold is a card, a missed one a wrong queue. A fragment that ends on a dangling "wait
/// for", "give" or "let me" holds too.
#[allow(clippy::too_many_lines)] // one scan of the first words decides the hold
fn waits(tokens: &[Token<'_>]) -> bool {
    let spoken = |token: &&Token<'_>| matches!(token.kind, Kind::Word(_));
    let mut at = [0; 8];
    let mut count = 0;
    for (index, _) in tokens.iter().enumerate().filter(|(_, token)| spoken(token)).take(8) {
        at[count] = index;
        count += 1;
    }
    let total = tokens.iter().filter(spoken).count();
    let word = |k: usize, words: &[&str]| k < count && tokens[at[k]].is_any(words);
    let number_before = |k: usize| at[k] > 0 && tokens[at[k] - 1].is_number();
    let has_number = tokens.iter().any(Token::is_number);
    // The end of the fragment: "give", "let me", or a lone "first" has more to come.
    let last = tokens.iter().rfind(spoken);
    let before = tokens.iter().rfind(|t| spoken(t) && last.is_some_and(|l| l.start != t.start));
    let ends = last.is_some_and(|last| {
        last.is_word("give") && tokens.iter().filter(spoken).all(|t| t.is_any(LEADS))
            || last.is_word("first")
                && (before.is_none() || total == 2 && before.is_some_and(|p| p.is_word("let")))
            || last.is_word("me") && before.is_some_and(|prior| prior.is_word("let"))
            || last.is_word("with") && before.is_some_and(|prior| prior.is_word("bear"))
    });
    if ends {
        return true;
    }
    let lead = |k: usize| {
        word(k, LEADS)
            || word(k, &["we"]) && word(k + 1, &["will"])
            || word(k, &["will"]) && k > 0 && word(k - 1, &["we"])
    };
    let first_free = (0..count).find(|&k| !lead(k)).unwrap_or(count);
    for k in 0..count {
        let this = &tokens[at[k]];
        let next = tokens.get(at[k] + 1);
        let held = if this.is_any(&["wait", "hold", "hang", "dúró", "duro"]) {
            // "We wait for the blessed hope" says what we do, and "to wait in Jerusalem",
            // "Hold your neighbour's hand" and "Hang your burdens" are not asking for time.
            let who = ["we", "they", "he", "she", "i", "you"];
            let narrates = k > 1
                && word(k - 1, &["said", "says"])
                && !word(k - 2, &["i", "we", "you"])
                && !word(k - 2, PASSES_ON);
            // "We must wait" asks the room for time; "you must wait for your season" preaches.
            let must = k > 1 && word(k - 1, &["must"]) && word(k - 2, &who[1..]);
            let says = narrates || must
                || k > 0
                    && word(k - 1, &["don't", "don’t", "never"])
                    && at[k - 1] + 1 == at[k]
                    && k + 1 < total
                || k > 0
                && word(k - 1, &who)
                && (k < 2
                    || !word(k - 2, &["could", "can", "shall", "should", "may", "make", "let",
                        "will", "would", "do", "did"]));
            let plain = next.is_none_or(|n| !matches!(n.kind, Kind::Word(_)));
            let horses = word(k + 1, &["your"]) && word(k + 2, &["horses"]);
            let up_your = word(k + 1, &["up"]) && word(k + 2, &["your"]);
            let asks = plain || horses || word(k + 1, ASKS) || word(k + 1, &["patiently", "fast"]);
            asks && !says && !up_your
        } else if this.is_word("stop") {
            // "Stop! God so loved the world", "stop and think", "stop worrying" are the sermon.
            let said = next.is_some_and(|mark| mark.kind == Kind::Stop)
                && tokens.get(at[k] + 2).is_some_and(|word| {
                    matches!(word.kind, Kind::Word(w)
                        if w.starts_with(char::is_uppercase) && !w.eq_ignore_ascii_case("stop"))
                });
            let gerund = next.is_some_and(|word| matches!(word.kind, Kind::Word(w)
                if w.len() > 4 && w.ends_with("ing")));
            let article = word(k + 1, &["the", "a", "your", "his", "her", "my", "our", "their"]);
            let and_think = word(k + 1, &["and"]) && word(k + 2, &["think"]);
            k <= first_free && !(said || gerund || article || and_think)
        } else if this.is_any(&["minute", "minutes", "moment", "second", "seconds", "sec"]) {
            // "in a moment", "the moment", "5 minutes from now", "2 minutes ago" are talk, and
            // "Second Timothy" is a book.
            let before = |words: &[&str]| k > 0 && word(k - 1, words);
            let talk = before(&["the", "this", "that", "every", "each", "last", "next"])
                || before(&["a"]) && k > 1 && word(k - 2, &["in", "for"])
                || word(k + 1, &["of", "in", "left", "by"])
                || before(&["by"])
                || number_before(k) && word(k + 1, &["ago", "from", "is", "are", "was"]);
            let book = this.is_word("second") && !before(&["a", "one", "just", "few"]);
            !(talk || book)
        } else if this.is_word("later") {
            let tail = k + 1 == total && total <= 5;
            tail || k <= first_free && !later_other_talk(&tokens[at[k]..])
        } else if this.is_word("yet") {
            // "Don't put it up yet" holds; "God is not finished with you yet" is the sermon.
            k + 1 == total && !(0..k).any(|j| word(j, SERMON_YET))
                || k > 0 && word(k - 1, &["not"])
        } else if this.is_any(&["patience", "patient"]) {
            // "Love is patient" is the sermon; "be patient, church" and "patient with me" ask.
            word(k + 1, &["with"]) && word(k + 2, &["me", "us"])
                || total == count && (0..count).all(|j| j == k || word(j, PATIENT_OK))
        } else if this.is_word("chill") {
            k <= first_free || k > 1 && word(k - 1, &["una", "we"]) && word(k - 2, &["make"])
        } else {
            this.is_any(&["pause", "easy"]) && total <= 3
                || this.is_word("slow") && word(k + 1, &["down"]) && total <= 3
        };
        if held {
            return true;
        }
    }
    // "come back", "bear with me", "small time", "let me first": more words for a hold.
    (0..count).any(|k| {
        let after_when = (0..k).any(|j| word(j, &["when", "once", "after", "until", "if"]));
        let opener = k == 0 && tokens.get(at[0] + 1).is_some_and(|t| t.kind == Kind::Comma);
        let back_to = word(k + 2, &["to"]) && word(k + 3, &["that", "it", "this"]);
        word(k, &["come"]) && word(k + 1, &["back"]) && !after_when && k <= first_free
            && (back_to || word(k + 2, &["later"]) || k + 2 == total)
            || word(k, &["not"]) && word(k + 1, &["so"]) && word(k + 2, &["fast"])
                && k <= first_free
            || word(k, &["bear"]) && word(k + 1, &["with"]) && word(k + 2, &["me", "us"])
            || word(k, &["time"]) && k + 1 == total
                && k > 0 && word(k - 1, &["small", "little", "some", "more"])
            || word(k, &["first"])
                && !has_number
                && !opener
                && (0..count).any(|j| {
                    word(j, &["let"]) && word(j + 1, &["me", "us", "the", "them"])
                        || word(j, &["let's", "let’s", "me", "us"])
                        || word(j, &["make"]) && (word(j + 1, &["we"]) || total <= 2)
                })
    })
}

/// Whether the tokens end on a refusal that closes its clause ("not today", "forget it"). It
/// says what became of the held item, so no fix is waited for. "not that one" asks for one.
pub(crate) fn ends_on_refusal(tokens: &[Token<'_>]) -> bool {
    (tokens.len().saturating_sub(5)..tokens.len())
        .any(|at| {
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
    let fix = REFUSALS_ANY.iter().any(|phrase| phrase.len() == len && phrase_at(tokens, 0, phrase));
    // "wrong song, Blessed Assurance" says the right one next, so it fixes and calls nothing off.
    let fix = fix || tokens[0].is_word("wrong") && names_the_right(tokens, len);
    // "never mind the tune, just sing" is talk, not a refusal: it must close its clause.
    let closed = refusal_closes(tokens, len);
    if fix || !closed { 0 } else { len }
}

/// Whether what follows a "wrong ..." refusal at `after` names the right one, not a new clause or
/// an address: "wrong song, Blessed Assurance", "wrong number, hymn 64".
fn names_the_right(tokens: &[Token<'_>], after: usize) -> bool {
    let at = after + tokens[after..].iter().take_while(|t| t.kind == Kind::Comma).count();
    tokens.get(at).is_some_and(|token| {
        matches!(token.kind, Kind::Word(_) | Kind::Number(_))
            && !starts_clause(tokens, at)
            && address_len(tokens, at) == 0
            && !token.is_any(MARKER_LEADS)
            && !token.is_any(CORRECTION_WORDS)
            && !token.is_any(DETERMINERS)
            && !token.is_any(&["a", "an", "it", "you", "he", "she", "they", "so", "but", "and"])
            && !token.is_any(&["then", "now", "today", "yet", "though", "please", "sorry"])
    })
}

/// Whether `words`, said whole, are a refusal, so no title can be one.
pub(crate) fn is_refusal_words(words: &[&str]) -> bool {
    REFUSALS_ANY.iter().chain(REFUSALS_CLAUSE).any(|phrase| {
        phrase.len() == words.len()
            && phrase.iter().zip(words).all(|(want, word)| want.eq_ignore_ascii_case(word))
    })
}

/// Every clause refusal as said aloud, for the grid tests.
#[cfg(test)]
pub(crate) fn refusal_texts() -> Vec<String> {
    REFUSALS_CLAUSE.iter().map(|phrase| phrase.join(" ")).collect()
}

/// Whether a new clause of the speaker's own starts at `at`: "let's pray", "we will", "I
/// think", "make we pray". After a refusal with no pause it shows the refusal was said whole.
fn starts_clause(tokens: &[Token<'_>], at: usize) -> bool {
    let Some(Kind::Word(first)) = tokens.get(at).map(|token| token.kind) else { return false };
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
fn refusal_closes(tokens: &[Token<'_>], after: usize) -> bool {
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

/// Words said before or between markers: "I'm sorry", "oh, sorry", "uh, my bad".
const MARKER_LEADS: &[&str] = &["i'm", "oh", "uh", "um", "er", "ah", "hmm", "na"];
/// One word of address said right after a marker, as in "sorry church, 63".
/// Only the first one counts, so a longer remark is not swallowed.
pub(crate) const ADDRESS_WORDS: &[&str] = &[
    "o", "church", "guys", "sir", "ma", "ma'am", "madam", "everyone", "everybody", "friends",
    "brethren", "brothers", "sisters", "folks", "saints", "congregation", "people", "family",
    "mummy", "daddy", "oga",
];
/// Words of address only a preacher says between two verses or after a refusal, where a
/// name can't follow. "Pastor" is left out of [`ADDRESS_WORDS`], since "Pastor Mensah will
/// read" is a speaker.
const CALLS: &[&str] = &["pastor", "mama", "papa", "beloved"];

/// [`address_len`] when `wanted`, so the lookup is skipped otherwise.
fn address_step(tokens: &[Token<'_>], at: usize, wanted: bool) -> usize {
    if wanted { address_len(tokens, at) } else { 0 }
}

/// How many tokens a word of address takes at `at`, or 0: "church", "Pastor", "my people",
/// "my dear brethren". "my" and "dear" count only before an address word, so "my text" is not.
fn address_len(tokens: &[Token<'_>], at: usize) -> usize {
    // Numbers and marks are no address, so skip the word lists.
    if !tokens.get(at).is_some_and(|token| matches!(token.kind, Kind::Word(_))) {
        return 0;
    }
    address_run(|offset| match tokens.get(at + offset).map(|token| token.kind) {
        Some(Kind::Word(word)) => Some(word),
        _ => None,
    })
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

/// Single words that mark a correction only when a number follows them.
const BARE_MARKERS: &[&str] = &["no", "wait", "actually"];

/// Every marker the reader knows, as said aloud, for the grid tests: a marker
/// added to the lists above is tested without touching the tests.
#[cfg(test)]
pub(crate) fn marker_texts() -> Vec<(String, bool)> {
    let named = CORRECTION_WORDS.iter().map(|word| ((*word).to_owned(), false));
    let phrases = CORRECTION_PHRASES.iter().map(|phrase| (phrase.join(" "), false));
    let bare = BARE_MARKERS.iter().map(|word| ((*word).to_owned(), true));
    named.chain(phrases).chain(bare).collect()
}

/// Whether `token` is `word`, with a curly apostrophe read as a straight one.
fn said(token: &Token<'_>, word: &str) -> bool {
    let Kind::Word(spoken) = token.kind else { return false };
    // Only a curly apostrophe (three bytes) makes the spoken word longer than the plain one.
    if spoken.len() == word.len() {
        return spoken.eq_ignore_ascii_case(word);
    }
    spoken.len() > word.len()
        && spoken.len() <= word.len() + 4
        && spoken
            .chars()
            .map(|ch| if ch == '’' { '\'' } else { ch.to_ascii_lowercase() })
            .eq(word.chars())
}

/// How many tokens a multi-word correction takes at `index`, or 0. The song
/// spotter matches with this too, so a phrase fixes a hymn as it fixes a verse.
pub(crate) fn correction_phrase_len(tokens: &[Token<'_>], index: usize) -> usize {
    // Numbers, marks and the end have no phrase, so skip the table.
    let Some(Kind::Word(spoken)) = tokens.get(index).map(|token| token.kind) else { return 0 };
    // This runs at most words, so compare first letters before the whole phrases.
    let initial = spoken.bytes().next().map_or(0, |byte| byte.to_ascii_lowercase());
    let plain = CORRECTION_PHRASES
        .iter()
        .chain(REFUSALS_ANY)
        .find(|phrase| phrase[0].as_bytes()[0] == initial && phrase_at(tokens, index, phrase))
        .map_or(0, |phrase| phrase.len());
    if plain > 0 {
        return plain;
    }
    let refusal = refusal_phrase_len(tokens, index);
    if refusal > 0 && refusal_closes(tokens, index + refusal) {
        refusal
    } else {
        0
    }
}

/// Whether `token` is a pause: a comma, full stop, dash, colon or stray mark.
pub(super) fn pause(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash | Kind::Colon | Kind::Other)
}

/// When a bare "no", "wait" or "actually" counts as a marker.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Bare {
    /// Never: only the named markers count.
    Never,
    /// When a number, or a chapter or verse word, follows.
    BeforeNumber,
    /// Also when the fragment ends there, so the number is still to come.
    AtEnd,
}

/// Whether a number, or a chapter or verse word, comes after `at`, past pauses
/// and fillers. With `open`, the end of the tokens counts: it may come next.
fn number_comes(tokens: &[Token<'_>], at: usize, open: bool) -> bool {
    let rest = &tokens[at.min(tokens.len())..];
    let Some(found) = rest
        .iter()
        .position(|token| {
            !pause(token) && !token.is_any(MARKER_LEADS) && !token.is_any(&["it's", "its"])
        })
    else {
        return open;
    };
    let token = &rest[found];
    // "no one came" is talk, where "no, one" is a number.
    let one_of_talk = token.is_word("one")
        && rest
            .get(found + 1)
            .is_some_and(|next| matches!(next.kind, Kind::Word(_)) && !next.is_number());
    !one_of_talk && (token.is_number() || chapter_word(token) || verse_word(token))
}

/// The one reader of self-corrections, for verses, hymn numbers and titles. A
/// run of markers starting at `at`: any lead ("I'm", "oh", "uh"), any marker
/// word or phrase, repeats ("sorry sorry") and the commas, stops, dashes and
/// colons around them. Gives the tokens it takes, trailing pauses included, or
/// 0. "No", "wait" and "actually" count only before a number. It reads left to
/// right once, so a long run of markers costs one pass.
pub(crate) fn marker_run(tokens: &[Token<'_>], at: usize) -> usize {
    marker_run_with(tokens, at, Bare::BeforeNumber)
}

pub(crate) fn marker_run_with(tokens: &[Token<'_>], at: usize, bare: Bare) -> usize {
    let mut index = at;
    let mut taken = 0;
    let mut addressed = false;
    while let Some(token) = tokens.get(index) {
        let phrase = correction_phrase_len(tokens, index);
        let step = if phrase > 0 {
            taken = index + phrase - at;
            phrase
        } else if token.is_any(CORRECTION_WORDS)
            || bare != Bare::Never
                && token.is_any(BARE_MARKERS)
                && number_comes(tokens, index + 1, bare == Bare::AtEnd)
        {
            taken = index + 1 - at;
            1
        } else if pause(token) {
            // Pauses after a marker belong to it.
            if taken > 0 && index == at + taken {
                taken += 1;
            }
            1
        } else if token.is_any(MARKER_LEADS) || said(token, "i'm") {
            // "oh" and "uh" after a marker belong to it.
            if taken > 0 && index == at + taken {
                taken += 1;
            }
            1
        } else if token.is_any(&["i", "no", "so"]) || token.is_word("am") {
            // "I am sorry", "no, sorry": only part of a run if a marker follows.
            1
        } else if let step @ 1.. = address_step(tokens, index, taken > 0 && index == at + taken
            && !addressed)
        {
            // "sorry church, 63" speaks to the room, then says the fix.
            addressed = true;
            taken += step;
            step
        } else {
            break;
        };
        index += step;
    }
    taken
}

/// Whether a "not ..." refusal at `at` comes after spoken words that are no marker, address or
/// filler since `from`: "knowest not now". Right after the item it is an answer, further on
/// it is part of a sentence.
fn talk_before_refusal(tokens: &[Token<'_>], from: usize, at: usize) -> bool {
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
            || token.is_any(&["i", "no", "so", "am", "i'm", "please", "and", "now", "today"])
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

/// How many tokens a spoken self-correction takes at `index`, or 0. "mean"
/// alone is not one ("what does it mean"), and "no" needs a comma or "wait".
/// A comma and "it's" after it belong to it: "my bad, it's 3:17".
pub(super) fn correction_len(tokens: &[Token<'_>], index: usize) -> usize {
    let token = &tokens[index];
    let i_mean = token.is_word("mean") && index > 0 && tokens[index - 1].is_word("i");
    let run = marker_run(tokens, index);
    let words = if run > 0 {
        run
    } else if i_mean {
        1
    } else if token.is_word("nah") && tokens.get(index + 1).is_some_and(|n| n.kind == Kind::Comma)
    {
        // "Nah, 3:18" says no as "no," does.
        1
    } else if token.is_word("no") {
        // "no. Not 3:16", "no - not 3:16", "no... not 3:16": a stop or a dash is a pause too,
        // when "not", "wait" or a number follows it.
        let rest = &tokens[index + 1..];
        let paused = rest.iter().take_while(|token| ignore_intro(token)).count();
        match rest.get(paused) {
            _ if rest.first().is_some_and(|next| next.kind == Kind::Comma) => {
                1 + 2 * usize::from(rest.get(1).is_some_and(|word| word.is_word("wait")))
            }
            Some(next) if paused == 0 && next.is_any(&["wait", "no"]) => 2,
            Some(next)
                if paused > 0
                    && (next.is_any(&["not", "wait"])
                        || next.is_number()
                        || chapter_word(next)
                        || verse_word(next)) =>
            {
                1 + paused
            }
            _ => 0,
        }
    } else {
        0
    };
    if words == 0 {
        return 0;
    }
    let mut next = index + words;
    if tokens.get(next).is_some_and(|token| token.kind == Kind::Comma) {
        next += 1;
    }
    // "No, no, not 3:16": a repeated "no" is part of the same correction.
    let mut words = words;
    while tokens.get(next).is_some_and(|word| word.is_word("no"))
        && tokens.get(next + 1).is_some_and(|word| word.kind == Kind::Comma)
    {
        next += 2;
        words = next - index;
    }
    match tokens.get(next) {
        Some(word) if said(word, "it's") || word.is_word("its") => next + 1 - index,
        Some(word)
            if word.is_word("it") && tokens.get(next + 1).is_some_and(|is| is.is_word("is")) =>
        {
            next + 2 - index
        }
        _ => words,
    }
}

/// What follows a correction that opens the fragment ("sorry", "I mean",
/// "no wait", "and no,"), or `None` when the fragment doesn't open with one. The rest
/// can be empty, as when "sorry" is a fragment of its own.
pub(super) fn after_correction<'a, 'text>(
    tokens: &'a [Token<'text>],
) -> Option<&'a [Token<'text>]> {
    let lead = tokens
        .iter()
        .take_while(|token| ignore_intro(token) || token.is_any(&["oh", "and", "but"]))
        .count();
    if lead >= tokens.len() {
        return None;
    }
    let words = correction_len(tokens, lead);
    (words > 0).then(|| tokens[lead + words..].trim_start_matches(ignore_intro))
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
fn set_aside(denied: &[Token<'_>], grouped: bool) -> Option<(Option<i32>, i32, usize)> {
    let full = address(denied, grouped).and_then(|(read, end)| match read {
        Address::Verse { chapter, first, .. } => Some((chapter, first, end)),
        _ => None,
    });
    let Some((bare, after)) = consume_number_at(denied, 0) else { return full };
    // "not 3:16" and "not 3 16" name a chapter, but "not 16, 18" is a bare number and a pause.
    let joined = denied.get(after).is_some_and(|next| next.kind != Kind::Comma);
    let count = denied.get(after).is_some_and(quantity_word);
    match full {
        Some(full) if full.2 > after && joined => Some(full),
        _ => (!count && !denied[0].is_word("one")).then_some((None, bare, after)),
    }
}

/// What is left of `tokens` after a refusal of the verse `verse` in `chapter`, as in "not 3:16,
/// 3:18" or "no be 3:16, na 3:18": the words after the verse set aside and the pauses and "but" or
/// "na" that lead into the right one. `None` when the tokens refuse no such verse.
pub(super) fn after_refusal<'a, 'text>(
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
fn denies_verse(
    tokens: &[Token<'_>],
    result: &Address,
    (chapter, grouped): (Option<i32>, bool),
) -> usize {
    let Address::Verse { first, .. } = result else { return 0 };
    let head = refusal_head(tokens);
    let said = (head > 0).then(|| set_aside(&tokens[head..], grouped)).flatten();
    match said {
        Some((said, gone, _))
            if gone == *first && said.is_none_or(|said| Some(said) == chapter) =>
        {
            head
        }
        _ => 0,
    }
}

/// `address` with any spoken fix after it applied, and whether a fix was said
/// that could not be read as one. That is a reason to doubt the address.
// One pass over the fixes, kept together so the doubt rules read in order.
#[allow(clippy::too_many_lines)]
fn corrected(
    tokens: &[Token<'_>],
    named: Address,
    search_from: usize,
    (grouped, last): (bool, bool),
) -> (Address, bool) {
    let mut doubt = false;
    // Whether a correction already gave the address a fix.
    let mut fixed = false;
    let mut chapter = match named {
        Address::Chapter { number, .. } => Some(number),
        Address::Verse { chapter, .. } => chapter,
        Address::Book => None,
    };
    let mut result = named;
    let limit = tokens.len().min(search_from.saturating_add(8));
    let mut index = search_from;
    // Where the last thing said about this address ended.
    let mut end_at = search_from;
    while index < limit {
        // A correction doesn't reach across sentences, unless the next
        // sentence opens with one: "John 3:16. Sorry, 3:17." Setting the same verse aside
        // opens one too: "John 3:16. Not 3:16. 3:18" and Pidgin "No be 3:16. Na 3:18".
        if tokens[index].kind == Kind::Stop {
            let next = index + 1;
            let opens = next < tokens.len()
                && (correction_len(tokens, next) > 0
                    || (tokens[next].is_word("i")
                        && tokens.get(next + 1).is_some_and(|word| word.is_word("mean")))
                    || denies_verse(&tokens[next..], &result, (chapter, grouped)) > 0);
            if !opens {
                break;
            }
            index = next;
            continue;
        }
        let words = correction_len(tokens, index);
        // "what I do thou knowest not now" is a quote: a "not now" that follows other talk is no
        // refusal of the item.
        let talk = words > 0 && talk_before_refusal(tokens, search_from, index);
        let words = if talk { 0 } else { words };
        // "John 3:16, not 3:16. 3:17": setting the same verse aside is a correction as well.
        let denied = if words == 0 {
            denies_verse(&tokens[index..], &result, (chapter, grouped))
        } else {
            0
        };
        if words == 0 && denied == 0 {
            index += 1;
            continue;
        }
        let cancelled = cancels(tokens, index, words);
        let from = index + words;
        index = from + denied;
        end_at = index;
        let mut suffix = tokens[from..].trim_start_matches(ignore_intro);
        // "no, not 3:16" takes a verse back, then says the right one. The verse said after "not"
        // or Pidgin "no be" is turned down whatever it is, so what is left of the first address
        // is a card unless the right one follows.
        let head = refusal_head(suffix);
        let set = (head > 0).then(|| set_aside(&suffix[head..], grouped)).flatten();
        let refused = set.is_some();
        if let Some((said, gone, after)) = set {
            let after = head + after;
            let same = matches!(result, Address::Verse { first, .. } if first == gone);
            let tail = &suffix[after..];
            // "no, not 3:17 but 3:18" and "no, not 3:16 but rather 3:18" turn the wrong one
            // down and say the right one, as Pidgin "no be 3:16, na 3:18" does.
            let tail = tail.trim_start_matches(|t: &Token<'_>| pause(t));
            let right = tail.split_first().filter(|(but, _)| but.is_any(&["but", "na"])).map(
                |(_, right)| {
                    let right = right.trim_start_matches(ignore_intro);
                    let right = right.strip_prefix_word("rather").unwrap_or(right);
                    right.trim_start_matches(ignore_intro)
                },
            );
            if let Some(right) = right {
                suffix = right;
            } else if same && said.is_none_or(|said| Some(said) == chapter) {
                // "no, not 3:16, 3:17" takes the verse back, then says the right one.
                suffix = tail.trim_start_matches(ignore_intro);
            }
        }
        let offset = tokens.len() - suffix.len();
        let read = address(suffix, grouped);
        let mut replaced_end = read.as_ref().map(|(_, after)| offset + after);
        let mut replacement = read.map(|(parsed, _)| parsed);
        // "John 3:16, sorry, 17" says only the verse.
        if matches!(result, Address::Verse { .. })
            && !suffix.first().is_some_and(chapter_word)
            && matches!(replacement, None | Some(Address::Chapter { .. }))
        {
            let bare = bare_verse(suffix, false);
            if bare.is_some() {
                replaced_end = consume_number_at(suffix, 0).map(|(_, after)| offset + after);
            }
            replacement = bare.or(replacement);
        }
        // "I mean 4, 5" and "I mean 10:30 is when we meet" are a count and a time, not a fix.
        if let Some(Address::Verse { chapter: Some(said), .. }) = replacement {
            let after = replaced_end.map_or(0, |end| end - offset);
            let stray = |token: &Token<'_>| {
                matches!(token.kind, Kind::Word(_))
                    && !token.is_any(&["and", "to", "through", "thru", "till", "until"])
            };
            let split = suffix.get(1).is_some_and(|token| token.kind == Kind::Comma)
                && suffix.get(2).is_some_and(Token::is_number);
            if suffix.first().is_some_and(Token::is_number)
                && Some(said) != chapter
                && (split || suffix.get(after).is_some_and(stray))
            {
                replacement = None;
            }
        }
        // "sorry, it's 11 30" says a time, not a chapter and verse: after
        // "it's" a bare pair of numbers can't move the chapter. "I mean 4 16"
        // is a plain correction and still can.
        let before = &tokens[..index];
        let its = match before {
            [.., it, is] if it.is_word("it") && is.is_word("is") => true,
            [.., its] => its.is_any(ITS),
            [] => false,
        };
        // A time said after a fix is no verse: "it's 11 30", "12:15", "3 30 already".
        let pair = reads_as_time(suffix, its, chapter);
        if pair {
            replacement = None;
        } else if let (Some(Address::Verse { chapter: Some(said), .. }), Some(now)) =
            (replacement, chapter)
        {
            if its && said != now && bare_pair(suffix) {
                replacement = None;
            }
        }
        // A fix that names nothing readable leaves the first address a guess.
        // "John 3:16, my bad" alone changes nothing, and a time or a count is
        // a remark about something else, so the verse stands.
        let counts = consume_number_at(suffix, 0)
            .is_some_and(|(_, end)| suffix.get(end).is_some_and(quantity_word));
        let numbered = suffix.first().is_some_and(Token::is_number);
        // Words that end the text after a correction and fix nothing ("I mean the one before
        // it", "I mean 3 people came") say the verse was not the one meant. "no, not one" is the
        // quote in Romans 3:10, "it's 9 30, we must close" is a remark, and "sorry about that"
        // after a fix is an apology. A book after them is read on its own.
        let quote = matches!(suffix, [not, one, ..] if not.is_word("not") && one.is_word("one"));
        // "sorry, my phone" is an apology and "no, no, that is right" keeps the verse, so only
        // "I mean" or a word that calls the verse wrong says it was not the one meant.
        let meant = tokens[from - words..from].iter().any(|t| t.is_word("mean"))
            || suffix.iter().any(|t| t.is_word("wrong") || t.is_word("incorrect"))
            || suffix.windows(2).any(|pair| pair[0].is_word("not") && pair[1].is_word("it"));
        let said_more = last
            && meant
            && !(fixed || quote || its)
            && suffix
                .iter()
                .take_while(|token| token.kind != Kind::Stop)
                .any(|token| matches!(token.kind, Kind::Word(word) if !is_filler(word)));
        fixed |= replacement.is_some();
        // A call off with nothing in its place doubts the verse whatever follows it: the "it is"
        // read after a fix ("sorry, it's 3:17") is talk after "forget it, it is not important".
        doubt |= replacement.is_none()
            && (refused || said_more || cancelled || !pair && !its && !counts && numbered);
        if replacement.is_some() {
            end_at = replaced_end.unwrap_or(end_at);
        } else if pair || its || counts {
            // A time or a count is the explanation for what follows.
            end_at = tokens.len();
        }
        match replacement {
            Some(Address::Verse {
                chapter: replacement,
                first,
                end,
                also,
            }) => {
                chapter = replacement.or(chapter);
                result = Address::Verse {
                    chapter,
                    first,
                    end,
                    also,
                };
            }
            Some(Address::Chapter { number, .. }) if suffix.first().is_some_and(chapter_word) => {
                chapter = Some(number);
                result = match result {
                    Address::Verse {
                        first, end, also, ..
                    } => Address::Verse {
                        chapter,
                        first,
                        end,
                        also,
                    },
                    _ => Address::Chapter {
                        number,
                        awaiting_verse: false,
                        at_end: true,
                        paused: true,
                        talk: Talk::No,
                    },
                };
            }
            _ => {}
        }
    }
    // A verse that something else follows and nothing explains is a guess.
    if let Address::Verse { chapter, first, end, also } = result {
        doubt |= unused_second(tokens, end_at, grouped, (chapter, first, end.unwrap_or(first)), also);
    }
    (result, doubt)
}

/// Words that hedge an address said just before them.
pub(crate) const HEDGES: &[&str] = &["maybe", "possibly", "perhaps", "or"];

/// Connectors that join one item to the next, longest first.
const CONNECTORS: &[&str] =
    &["and also", "and then", "as well as", "followed by", "after that", "and", "then", "next",
      "plus", "also", "with"];

/// Words that only call the next item, said after a connector.
const CALL_PHRASES: &[&str] = &[
    "we sing", "we'll sing", "we will sing", "let's sing", "let us sing", "sing", "we read",
    "turn to", "read", "hymn", "number", "verse", "chapter",
];

/// Words that lead into the end of a range, said before a number.
const RANGE_LEADS: &[&str] =
    &["through to", "up to", "down to", "on to", "to", "through", "thru", "till", "until"];

/// `words` without the leading phrase from `list`, if one starts it.
fn strip_phrase<'a>(words: &'a str, list: &[&str]) -> Option<&'a str> {
    list.iter().find_map(|phrase| {
        words.strip_prefix(phrase).filter(|rest| rest.is_empty() || rest.starts_with(' '))
    })
    .map(str::trim_start)
}

/// Whether the tokens between one item and the next say only how they join:
/// after dropping punctuation, a short connector and nothing else, or a
/// connector and then only call words. A range lead counts when `range` is
/// set, since a number follows. Anything else is a gap nothing explains, so
/// the first item can't be trusted: fillers, asides, hedges, corrections and
/// words that only look like a reason ("in fact", "of course").
pub(crate) fn explained_gap(gap: &[Token<'_>], range: bool) -> bool {
    let words = lower_words(gap).join(" ");
    if words.is_empty() {
        return range && gap.iter().any(|token| token.kind == Kind::Dash);
    }
    let words = words.as_str();
    if range && RANGE_LEADS.contains(&words) {
        return true;
    }
    let Some(mut rest) = strip_phrase(words, CONNECTORS) else {
        return false;
    };
    while !rest.is_empty() {
        if let Some(after) = strip_phrase(rest, CALL_PHRASES) {
            rest = after;
        } else {
            let (word, after) = rest.split_once(' ').unwrap_or((rest, ""));
            if !names_a_book_word(word) {
                return false;
            }
            rest = after;
        }
    }
    true
}

/// The words in `tokens`, lowercase, with curly apostrophes made straight.
fn lower_words(tokens: &[Token<'_>]) -> Vec<String> {
    tokens
        .iter()
        .filter_map(|token| match token.kind {
            Kind::Word(word) => Some(
                word.chars()
                    .map(|ch| if ch == '\u{2019}' { '\'' } else { ch.to_ascii_lowercase() })
                    .collect(),
            ),
            _ => None,
        })
        .collect()
}

/// Whether a fragment opens with a connector ("and also", "then"), which says
/// the item before it and the one after it were asked for together.
pub(crate) fn opens_with_connector(tokens: &[Token<'_>]) -> bool {
    let lead: Vec<String> = lower_words(tokens).into_iter().take(3).collect();
    strip_phrase(&lead.join(" "), CONNECTORS).is_some()
}

/// How long a held item waits for the next fragment. Ten seconds is about the
/// longest a preacher pauses mid-call, short enough that the operator has not
/// moved on. Past it the card stands.
pub(crate) const HOLD_WINDOW: std::time::Duration = std::time::Duration::from_secs(10);

/// How long after it was armed a hold may still be released, by the next fragment or by silence.
/// Whisper's next fragment lands within about 13 s, and the tick releases at `HOLD_WINDOW`, so
/// 20 s only matters when speech ran on. Past it the operator may have taken something else, so
/// the card stands. A number held open on "and" uses the same limit.
pub(crate) const HOLD_LATE: std::time::Duration = std::time::Duration::from_secs(20);

/// How long a pause may be before the open sentence is forgotten. Whisper cuts a
/// fragment every 5.2 seconds of steady speech, so this is longer than two of them.
const CARRY_GAP: std::time::Duration = std::time::Duration::from_secs(12);
/// The most words of an open sentence kept, so a run with no stop stays cheap.
const CARRY_WORDS: usize = 40;

/// Marks where one fragment ended and the next began inside an open sentence. It counts as a
/// pause, like a comma. It is a whitespace char, so word readers skip it.
const BREAK: char = '\u{2028}';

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
        let tail = super::detector::last_sentence(text);
        if tail.len() < text.len() {
            self.open.clear();
        }
        self.open.push(' ');
        if !self.open.trim().is_empty() {
            self.open.push(BREAK);
        }
        self.open.push_str(tail.trim());
        // Split on spaces only, so the fragment breaks stay in the open sentence.
        let words: Vec<&str> = self.open.split(' ').filter(|word| !word.is_empty()).collect();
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
    if carry.is_empty() || super::detector::last_sentence(before).len() != before.len() {
        before.into()
    } else {
        format!("{carry} {BREAK}{before}").into()
    }
}

/// "won't", or "wont" with the apostrophe left out.
pub(crate) fn says_no(word: &str) -> bool {
    const BARE: [&str; 11] = [
        "dont", "wont", "cant", "didnt", "isnt", "arent", "wasnt", "shouldnt", "wouldnt",
        "couldnt", "doesnt",
    ];
    word.ends_with("n't") || BARE.contains(&word)
}

/// `text` lowercased, with straight apostrophes.
pub(crate) fn lowered(text: &str) -> String {
    text.replace('\u{2019}', "'").to_lowercase()
}

/// Words that call for an item. A negation right before one says no to the call, as in
/// "don't turn to John 3:16" and "let's not sing hymn 72". One further back belongs to other
/// talk: "Don't be afraid, turn to Isaiah 41:10".
pub(super) const CALL_VERBS: &[&str] = &["sing", "read", "turn", "open", "go"];

/// Whether `word` is one of `list`, in any case.
pub(crate) fn among(word: &str, list: &[&str]) -> bool {
    list.iter().any(|item| item.eq_ignore_ascii_case(word))
}

/// A word that makes a call a statement: "we will sing", "I don't think we'll sing".
fn modal(word: &str) -> bool {
    let tail = |end: &str| {
        word.len().checked_sub(end.len()).and_then(|at| word.get(at..))
            .is_some_and(|tail| tail.eq_ignore_ascii_case(end))
    };
    tail("'ll")
        || tail("'d")
        || among(
            word,
            &["will", "shall", "would", "should", "could", "can", "may", "might", "must", "gonna"],
        )
}

/// The clause an item ends: after the last sentence end, "but", or a "so" that joins two
/// clauses (after a comma, as in ", so we'll sing"). "I don't think so, but" cuts at "but"
/// and "I'm not so sure" does not cut. Pass it [`lowered`] text.
pub(crate) fn clause(lowered: &str) -> &str {
    let sentence = super::detector::last_sentence(lowered);
    let (mut from, mut joins) = (0, true);
    for raw in sentence.split_whitespace() {
        let word = raw.trim_matches(|ch: char| !ch.is_alphanumeric());
        if word == "but" || word == "so" && joins {
            from = raw.as_ptr() as usize - sentence.as_ptr() as usize + raw.len();
        }
        joins = raw.ends_with(',');
    }
    &sentence[from..]
}

/// The words of `clause`. A comma does not end one, since Whisper puts a comma round every
/// "uh". A "no" before a comma that opens the clause or follows a number is a correction ("No,
/// turn to", "John 3 16 no, I mean 17"), so it is dropped. After other words it says no: "make
/// we no, uh, sing".
pub(crate) fn clause_words(clause: &str) -> Vec<&str> {
    clause_spans(clause).into_iter().map(|(_, word)| word).collect()
}

/// [`clause_words`] with the byte offset each word starts at, so a prefix is counted without
/// reading it again.
fn clause_spans(clause: &str) -> Vec<(usize, &str)> {
    let separator = |ch: char| !(ch.is_alphanumeric() || ch == '\'');
    let numbered = |word: &&str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let mut words: Vec<(usize, &str)> = Vec::new();
    let mut at = 0;
    let mut pieces = clause.split_inclusive(separator).peekable();
    while let Some(piece) = pieces.next() {
        let start = at;
        at += piece.len();
        let mut word = piece.trim_end_matches(separator);
        let correction =
            word == "no" && piece.ends_with(',') && words.last().is_none_or(|&(_, w)| numbered(&w));
        // "we're not" reads as "we are not", so the contraction hides no negation.
        let negates = pieces
            .peek()
            .is_some_and(|next| matches!(next.trim_end_matches(separator), "not" | "never"));
        let split = [("'re", "are"), ("'m", "am"), ("'s", "is"), ("'ll", "will")]
            .into_iter()
            .find(|&(tail, _)| negates && word != "let's" && word.ends_with(tail));
        let mut start_word = start;
        if let Some((tail, full)) = split {
            words.push((start, &word[..word.len() - tail.len()]));
            start_word += word.len() - tail.len();
            word = full;
        }
        if !(word.is_empty() || correction) {
            words.push((start_word, word));
        }
    }
    words
}

/// Where the last pause in `clause` ends, as (after a comma, after a comma or a fragment
/// break). A break is no pause when the first fragment ends in a negated call ("we are not
/// singing" / "hymn 72"). A comma beside "uh" or "um" is no pause. `spans` are the words of
/// `clause` from [`clause_spans`].
fn pauses(clause: &str, spans: &[(usize, &str)]) -> (usize, usize) {
    let filler = |word: Option<&str>| word.is_some_and(is_filler);
    let (mut comma, mut pause) = (None, None);
    let all: Vec<&str> = spans.iter().map(|s| s.1).collect();
    for (at, mark) in clause.rmatch_indices([',', BREAK]) {
        let head = spans.partition_point(|s| s.0 < at);
        let tail = spans.partition_point(|s| s.0 < at + mark.len());
        let (before, after) = (&all[..head], &all[tail..]);
        // "I shall not want" / "Psalm 23:1" is a pause. "Not" / "John 3:16", "we are not
        // singing" / "hymn 72" and "we will not be" / "reading John 3:16" are one sentence.
        let last = &before[before.len().saturating_sub(4)..];
        // A bare call opening the next fragment only joins talk that hangs on a verb ("We
        // don't want to" / "read"), not "Don't be afraid" / "turn to", which is two sentences.
        let bare = !last.iter().any(|w| calls(w))
            && after.first().is_some_and(|w| CALL_VERBS.contains(w));
        let called = last.iter().chain(after.first()).any(|w| calls(w)) && !bare;
        // Pidgin "We no" / "go read", "Una no" / "dey read", "We no dey" / "read".
        let verbish = |w: &&str| pidgin_verb(w) || CALL_VERBS.contains(w);
        let pidgin = last[last.len().saturating_sub(2)..].contains(&"no")
            && before.last().is_some_and(|w| *w == "no" || verbish(w))
            && after.first().is_some_and(verbish);
        let one_sentence = before.last().is_some_and(|w| says_no_in(&[w]) || hangs(w))
            || called && says_no_in(last)
            || pidgin;
        let split = mark == "," || !one_sentence;
        if split && !filler(before.last().copied()) && !filler(after.first().copied()) {
            pause.get_or_insert(at + mark.len());
            if mark == "," {
                comma = Some(at + mark.len());
                break;
            }
        }
    }
    (comma.unwrap_or(0), pause.unwrap_or(0))
}

/// A word that opens a thought: "I don't think" / "we read".
fn thinks(word: &str) -> bool {
    matches!(word, "think" | "know" | "sure" | "if" | "whether" | "believe")
}

/// A word that leaves a sentence open: "I don't think" / "we read", "We don't want to" / "read".
fn hangs(word: &str) -> bool {
    let said = ["that", "to", "we", "i", "you", "they", "una", "he", "she"];
    thinks(word) || said.contains(&word)
}

/// A Pidgin verb that a "no" goes with: "we no dey read", "una no fit sing".
fn pidgin_verb(word: &str) -> bool {
    matches!(word, "go" | "fit" | "dey" | "wan" | "need" | "be")
}

fn is_filler(word: &str) -> bool {
    among(word, &["um", "uh", "er", "ah", "erm", "hmm", "eh"])
}

/// `text` without its fillers, so "and" / "um" / "17" reads as "and 17" on the joined line.
pub(crate) fn without_fillers(text: &str) -> String {
    let word = |part: &&str| !is_filler(part.trim_matches(|ch: char| !ch.is_alphanumeric()));
    text.split_whitespace().filter(word).collect::<Vec<_>>().join(" ")
}

/// Whether a clause says no. A "no" says it unless it is a label ("hymn no 72"), "no matter",
/// or a correction before a comma. Any other word after it makes it one, as in Pidgin "we no
/// dey read" and "una no need open".
pub(crate) fn says_no_in(words: &[&str]) -> bool {
    words.iter().enumerate().any(|(at, &word)| {
        let next = words.get(at + 1);
        let label = |next: &&str| {
            *next == "matter"
                || next.starts_with(|ch: char| ch.is_ascii_digit())
                || parse_spoken_number(next).is_some_and(|_| *next != "one")
                || names_a_book_word(next)
        };
        matches!(word, "not" | "never" | "cannot" | "skip" | "nobody")
            || says_no(word)
            || word == "none" && next == Some(&"of")
            || word == "no" && next.is_some_and(|next| !label(next))
    })
}

/// Whether a call with `lead` before it is a statement: "we read", "the elders read", "I no go
/// read". It is when any word comes before it. An order has none, or an order word: "make we
/// sing", "let the choir sing", "please sing", "everybody sing". Says who, or `None` for an
/// order. A vocative before a comma is cut off before this ("Brethren, turn to").
fn subject<'a>(lead: &[&'a str]) -> Option<&'a str> {
    let gap = |word: &&str| {
        matches!(*word, "go" | "fit" | "no" | "never" | "just" | "also" | "all") || says_no(word)
    };
    let at = lead.iter().rposition(|word| !gap(word))?;
    let order = lead[at.saturating_sub(3)..=at].iter().any(|word| {
        matches!(
            *word,
            "let" | "let's" | "make" | "please" | "abeg" | "now" | "and" | "so" | "everybody"
                | "everyone" | "church" | "as" | "while" | "once"
        )
    });
    (!order).then_some(lead[at])
}

/// Whether the words say "later", "next week", "on Wednesday", "in two weeks", "after the
/// sermon" or "at the youth service": talk about another time. "Later in life Paul wrote, turn
/// to" is cut by its comma before this is read.
pub(crate) fn defers(words: &[&str]) -> Option<usize> {
    let day = |word: &&str| {
        matches!(*word, "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday")
            || matches!(*word, "saturday" | "sabbath")
    };
    // "in two weeks" but not "in those days", which tells of the past, nor "in three days", which
    // a verse says.
    let count = |word: &&str| {
        *word == "a" || word.parse::<u8>().is_ok() || parse_spoken_number(word).is_some()
    };
    words.iter().enumerate().position(|(at, &word)| match (word, words.get(at + 1)) {
        // "Later in the chapter Jesus says" is about the text, not the service.
        ("later", Some(&"in")) if matches!(words.get(at + 2..at + 4), Some(
            ["the", "chapter" | "verse" | "passage" | "book" | "psalm" | "gospel" | "letter"
                | "text" | "story" | "epistle" | "scripture"],
        )) => false,
        ("later" | "tomorrow" | "shortly", _)
        | ("another" | "other", Some(&"time"))
        | ("some", Some(&"other"))
        | ("not", Some(&"now" | &"today" | &"tonight"))
        | ("at" | "during", Some(&"bible"))
        // Pidgin "for house" is "at home".
        | ("for", Some(&"house")) => true,
        _ if feast_at(words, at) => true,
        // A service part named after "after the" is over before the item: "after the flesh"
        // is a verse.
        ("after", Some(_)) if service_part_after(&words[at + 1..], true) => true,
        // "at the close" and "at the end of the service" name a later part of it, and "during the
        // offering" a part that is not this one.
        ("at", Some(&"the")) if closes_service(&words[at + 2..]) => true,
        // "During the service, turn to" says now, so the whole service is no part. "During the
        // offering we will sing" is a plan for then, as "after the sermon we will" is.
        ("during", Some(_))
            if !matches!(words.get(at + 2), Some(&"service" | &"worship" | &"meeting"))
                && service_part_after(&words[at + 1..], true) =>
            true,
        // "These words might be preached to them the next sabbath" is Acts 13:42.
        ("next", Some(&"sabbath")) => at == 0 || words[at - 1] != "the",
        ("next", Some(time)) => super::detector::TIMES.contains(time),
        // "Not this morning" refuses an item as "not today" does.
        ("not", Some(&"this")) => words.get(at + 2).is_some_and(|time| {
            super::detector::TIMES.contains(time)
                || matches!(*time, "morning" | "evening" | "afternoon")
        }),
        // "This Sunday" and "this Sabbath" are today's, so only the other days are put off.
        ("on" | "this", Some(next)) => {
            day(next) && (word == "on" || !matches!(*next, "sunday" | "sabbath"))
        }
        // "After we pray we will read": a speaker with more talk after it. "After we read John
        // 3:16, let us pray" has none, so the item is up now.
        ("after", Some(&("we" | "i" | "they" | "una"))) => {
            words[at + 2..].iter().any(|word| modal(word) || speaker(word))
        }
        ("in", Some(next)) => {
            // "in a moment", "in a few minutes", "in a little while".
            let small = |word: &&str| matches!(*word, "few" | "couple" | "little" | "short");
            let skip = words[at + 2..].iter().take_while(|word| small(word)).count();
            let unit = words.get(at + 2 + skip);
            // "in a moment of weakness" is no time.
            let brief = (*next == "a" || small(next) || parse_spoken_number(next).is_some())
                && unit.is_some_and(|unit| {
                    matches!(unit.trim_end_matches('s'), "moment" | "minute" | "while" | "bit")
                })
                && words.get(at + 3 + skip) != Some(&"of");
            brief || count(next) && words.get(at + 2).is_some_and(|unit| {
                matches!(unit.trim_end_matches('s'), "week" | "month" | "year" | "fortnight")
            })
        }
        _ => false,
    })
}

/// "close" or "end of the service" after "at the": the end of the meeting, which is later. "At the
/// end of the age" is a verse's own words.
fn closes_service(words: &[&str]) -> bool {
    matches!(
        words,
        ["close" | "end"]
            | ["close" | "end", "of", "the" | "our", "service" | "worship" | "meeting" | "session"]
    )
}

/// Whether the words after "after", "when" or "once" name a part of the service the reading
/// waits on: "the sermon", "this song", "our short break", "offering". Without "the" or "this"
/// "reading" is no part, since "after reading it" is the reading itself. One reader for both
/// ends of a sentence. A past verb is talk about something else ("after the choir sang"), and so
/// is a clause of its own with a doer ("when the church gathers God is there"). `plan` lets a
/// doer follow: "after the sermon we will read it" is the plan the item waits on, where after an
/// item the same words are a plan of their own.
fn service_part_after(words: &[&str], plan: bool) -> bool {
    // "After that the youth will come" is after the item itself, which "that" points at.
    if matches!(words, ["this" | "that", "the" | "our" | "my" | "your" | "a", ..]) {
        return false;
    }
    let (named, words) = match words {
        ["the" | "our" | "my" | "your" | "this" | "that", rest @ ..] => (true, rest),
        _ => (false, words),
    };
    // One word may come between: "the special number", "the Bible reading".
    let at = words.iter().take(2).position(|noun| event(noun) && (named || *noun != "reading"));
    at.is_some_and(|at| {
        let rest = &words[at + 1..];
        !told_past(rest) && (plan || !rest.iter().any(|word| doer(word)))
    })
}

/// Whether `rest` has a past verb that no "has" or "is" carries: "sang", not "has finished".
fn told_past(rest: &[&str]) -> bool {
    rest.iter().enumerate().any(|(at, &word)| {
        past(word)
            && !(at > 0 && matches!(rest[at - 1], "has" | "have" | "had" | "is" | "are" | "been"))
    })
}

/// Who can do something in a clause of its own: "we", "he", "God".
fn doer(word: &str) -> bool {
    speaker(word) || matches!(word, "he" | "she" | "god")
}

/// A past verb: "prayed", "sang".
pub(crate) fn past(word: &str) -> bool {
    // Words that end in "-ed" and tell of nothing past: "Turn to John 3:16 after the sermon,
    // beloved".
    const NOT_PAST: &[&str] = &[
        "beloved", "indeed", "blessed", "sacred", "hundred", "wicked", "naked", "learned",
        "needed", "kindred", "crooked", "ragged", "rugged", "hatred",
    ];
    word.len() > 4 && word.ends_with("ed") && !NOT_PAST.contains(&word)
        || matches!(word, "sang" | "spoke" | "came" | "went" | "gave" | "took" | "ran" | "stood"
            | "knelt" | "left" | "saw" | "met" | "sat" | "told" | "said" | "was" | "were"
            | "wrote")
}

/// Whether `noun` is something the service waits on: "the choir", "the offering".
fn event(noun: &str) -> bool {
    EVENTS.contains(&noun) || SERVICE_PARTS.contains(&noun)
}

/// Whether a feast or a service follows the preposition at `at`, which puts the item off.
fn feast_at(words: &[&str], at: usize) -> bool {
    matches!(words[at], "in" | "on" | "at" | "for" | "during") && feast(&words[at + 1..])
}

/// Whether a feast or a service follows a preposition: "in December", "on Good Friday", "at the
/// carol service". "This Good Friday" is today's, so only "the" may come between.
fn feast(words: &[&str]) -> bool {
    let named = |words: &[&str]| match words {
        ["good", next, ..] => *next == "friday",
        [name, ..] => CALENDAR.contains(name),
        [] => false,
    };
    let service = |words: &[&str]| match words {
        [kind, "service", ..] => {
            matches!(*kind, "evening" | "afternoon" | "midweek" | "youth" | "carol")
        }
        _ => false,
    };
    named(words) || service(words.strip_prefix(&["the"]).unwrap_or(words))
}

/// Months and feasts: "in December", "on Christmas Eve", "at Easter". "May" is a modal.
const CALENDAR: &[&str] = &[
    "january", "february", "march", "april", "june", "july", "august", "september", "october",
    "november", "december", "christmas", "easter", "pentecost",
];

/// What a service has in it, said after "after the": "after the sermon".
const SERVICE_PARTS: &[&str] = &[
    "sermon", "service", "offering", "message", "prayer", "worship", "announcements", "reading",
    "communion", "lord's", "benediction",
];

/// Who or what an "after" or "when" can wait on, beside [`SERVICE_PARTS`]: "when the choir
/// finishes", "after this song". Only events: [`refuses`] reads the service parts as the item's
/// role too, and "not the song we planned" refuses nothing.
const EVENTS: &[&str] = &[
    "choir", "band", "ushers", "children", "youth", "singers", "dancers", "drama", "praise",
    "elders", "deacons", "church", "congregation", "meeting", "solo", "song", "number", "notices",
    "tithes", "hymn", "offertory", "break", "testimonies", "testimony", "altar", "dedication",
    "video",
];

/// Words that lead into a deferral: "at the evening service".
fn leads_in(before: &[&str]) -> bool {
    before.iter().all(|word| matches!(*word, "at" | "in" | "on" | "for" | "during" | "the" | "na"))
}

/// A word of address to the room: "church", "my people", "dear brother", "ladies".
fn room(word: &str) -> bool {
    among(word, ADDRESS_WORDS)
        || among(word, &["my", "dear", "our", "brother", "sister", "beloved", "men"])
        || among(word, &["ladies", "gentlemen"])
}

/// Titles that address the room alone ("Deacon,") or with a name ("Elder Mensah,"). They stay
/// out of [`ADDRESS_WORDS`], since "Elder Mensah will read" and a name after a song are no
/// address.
const TITLES: &[&str] = &["pastor", "elder", "deacon"];

/// Whether the words of a clause only address someone: "church", "my brothers and sisters",
/// "men of God", "brother Kwame", or a "no" or "oh" that starts what comes next.
pub(crate) fn addressing(words: &[&str]) -> bool {
    let titled = words.len() == 2
        && (among(words[0], TITLES) || among(words[0], &["brother", "sister"]));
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
        } else if room(word) || is_filler(word) || among(word, &["and", "of", "god", "no", "oh"])
            || among(word, TITLES)
        {
            at += 1;
        } else {
            return false;
        }
    }
    !words.is_empty()
}

/// Whether the sentence opens with a deferral and a pause: "Next Sunday, we'll read", "Later" /
/// "we'll read". It puts off everything after it, an order too. The deferral is a short clause
/// with no verb in it, after other such clauses ("Brothers and sisters, next Sunday, turn to"),
/// and a "not today" with a name after it ("Not today, Satan, turn to") is said to the name.
/// Pass [`lowered`] text.
pub(crate) fn opens_deferred(lowered: &str) -> bool {
    let sentence = super::detector::last_sentence(lowered);
    // "Church, not today" and "Not today, church" speak to the room. "Not today, Satan" tells
    // someone off and goes on.
    let bare = |words: &[&str]| {
        words.len() <= 6
            && !words.iter().any(|word| {
                modal(word) || speaker(word) || CALL_VERBS.contains(word) || AUX.contains(word)
                    || *word == "it" || *word == "do" || word.ends_with("n't")
            })
    };
    // A number before it names an item the deferral speaks of: "Romans 8:28, not today, turn
    // to Romans 8:38" puts off 8:28, not the order after it.
    let numbered = |word: &&str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let mut clauses = sentence.split([',', BREAK]).peekable();
    // A fragment break after a comma leaves an empty clause between the two.
    let mut heads = std::iter::from_fn(|| loop {
        let words = clause_words(clauses.next()?);
        if !words.is_empty() {
            // Whether the clause after it opens with an order: "In a moment, turn to". A
            // fragment break leaves an empty clause, which is skipped.
            clauses.peek()?;
            let next = clauses.clone().map(clause_words).find(|words| !words.is_empty());
            let order = next.and_then(|words| words.first().copied()).is_some_and(|word| {
                CALL_VERBS.contains(&word) || matches!(word, "let" | "let's")
            });
            return Some((words, order));
        }
    });
    // Read clause by clause, so most sentences stop at the first: one with a verb in it.
    while let Some((words, order)) = heads.next() {
        if !bare(&words) {
            return false;
        }
        if let Some(at) = defers(&words) {
            // "In a moment, turn to Psalm 51:1" puts the time before an order that is for now.
            // Only the short waits: "in two weeks, turn to" puts the order off.
            let brief = words[at + 1..].iter().any(|word| {
                matches!(word.trim_end_matches('s'), "moment" | "minute" | "while")
            });
            // "During the offering, let us sing" is for now, where "during the offering we will
            // sing" is a plan.
            if order && (words[at] == "in" && brief || words[at] == "during") {
                return false;
            }
            // "Later in life Paul wrote" tells a story: past three words the time phrase
            // needs a "the" or "next" to be a place in the calendar, as "tomorrow at the
            // youth service" is.
            let phrase = words.len() <= 3
                || words[1..].iter().any(|word| matches!(*word, "the" | "our" | "this" | "next"));
            let said_to_a_name = words.first() == Some(&"not")
                && heads.next().is_some_and(|(next, _)| bare(&next) && !addressing(&next));
            return phrase && !said_to_a_name;
        }
        if words.iter().any(numbered) {
            return false;
        }
    }
    false
}

/// Whether the negation in the clause before an item governs the call for it. The call is
/// the last of `CALL_VERBS` with a few words before the item. A statement call ("we will
/// sing", "we read", "going to turn to") is cancelled by any negation in the clause: "I don't
/// think we read John 3:16". An order ("turn to", "let's sing") and a bare item are not, since
/// they are said after other talk: "Don't be afraid, turn to Isaiah 41:10". Whether the call
/// is a statement is read from after the last pause. An order is cancelled by a negation just
/// before it or on it ("let's not", "make we no sing") or after it ("sing not hymn 72"), and
/// a bare item by one with no pause before it, as in "not hymn 72" and "I shall not want,
/// Psalm 23:1". A "no" before a comma or a number is a correction ("John 3 16 no, I mean 17").
/// A fragment break before a bare item is a pause only when `bare`: "Lean not" / "Proverbs 3:5"
/// quotes, where a hymn word ends its clause, so "we won't have" / "time for hymn" is one.
/// "Next week we read" with no pause before the call defers it. He, she or they before a call
/// is talk about someone else.
pub(crate) fn negated_clause(clause: &str, bare: bool) -> bool {
    // "Do not even sing" says the same without "even".
    let kept = |word: &&str| !matches!(*word, "ever" | "again" | "even") && !is_filler(word);
    let spans = clause_spans(clause);
    let (comma_at, pause_at) = pauses(clause, &spans);
    let spans: Vec<(usize, &str)> = spans.into_iter().filter(|(_, word)| kept(word)).collect();
    let words: Vec<&str> = spans.iter().map(|&(_, word)| word).collect();
    let count = |end: usize| spans.partition_point(|&(at, _)| at < end);
    let (comma, pause) = (count(comma_at), count(pause_at));
    let call = words.iter().rposition(|word| CALL_VERBS.contains(word));
    // A break after the call is no pause before it: "Later we'll read" / "John 3:16".
    let from = if call.is_some_and(|at| pause > at) { comma } else { pause };
    // "We go read am later, John 3:16": the deferral sits between the call and the pause.
    let put_off = call.is_some_and(|at| pause > at && defers(&words[at..pause]).is_some());
    if put_off || defers(&words[from..]).is_some() {
        return true;
    }
    let lead = call.map_or(&words[..0], |at| &words[comma.min(at)..at]);
    // A call that starts its clause, after a pause or a comma round "uh", is an order and the
    // talk before it is not about it: "Chale, no worry, turn to". A pronoun before it is a
    // subject cut by an "uh" ("we, uh, read").
    let last_comma = clause.rfind(',').map_or(0, |at| count(at + 1));
    let starts = call.filter(|&at| {
        at > 0 && at == pause.max(last_comma)
            && !(hangs(words[at - 1]) || pidgin_verb(words[at - 1]))
            && !words[..at].iter().any(|word| thinks(word))
    });
    let near = &lead[lead.len().saturating_sub(4)..];
    let statement = lead.last() == Some(&"to")
        || near.iter().any(|word| modal(word))
        || near.windows(2).any(|pair| pair == ["going", "to"]);
    if statement {
        // "Prayer meeting is at 6, and we will read": an announcement's time carries on.
        let announced = call.is_some_and(|at| timed(&words[..at]));
        return announced || says_no_in(&words);
    }
    if let Some(at) = starts {
        return says_no_in(&words[at - 1..]);
    }
    // A bare subject ("we read") only answers for the talk after the last pause, which a
    // fragment break is too: "Don't be shy" / "we read John 3:16".
    if let Some(who) = subject(lead) {
        return says_no_in(&words[from..]) || matches!(who, "he" | "she" | "they");
    }
    // "Tonight at 7, we will study Daniel 3:17": whatever the verb, the time carries on.
    if call.is_none() && future_at(&words).is_some_and(|at| timed(&words[..at])) {
        return true;
    }
    let Some(at) = call.filter(|&at| words.len() - at <= 6) else {
        // Before a bare verse a "no" is part of a quote ("there is no condemnation" / "verse 2")
        // unless a verb follows it: "e no be John 3:16".
        let tail = &words[if bare { pause } else { comma }..];
        let verb =
            |next: &&str| matches!(*next, "go" | "fit" | "be" | "one") || CALL_VERBS.contains(next);
        let quote = |at: usize| bare && tail[at] == "no" && !tail.get(at + 1).is_some_and(verb);
        let tail: Vec<&str> = (0..tail.len()).filter(|&at| !quote(at)).map(|at| tail[at]).collect();
        return says_no_in(&tail);
    };
    says_no_in(&words[(at + 1).saturating_sub(3)..=at]) || says_no_in(&words[at + 1..])
}

/// Whether the words before a statement call give a clock time ("at 6", "at five thirty") or a
/// weekday, so the call is part of an announcement. "At 2 Corinthians" and "at one more" are no
/// time, "Good Friday" is a feast, and a present-time word after the time ("today") says the
/// call is for now.
pub(crate) fn timed(words: &[&str]) -> bool {
    const BOOKS: &[&str] = &[
        "corinthians", "thessalonians", "timothy", "peter", "john", "kings", "samuel", "chronicles",
    ];
    let number = |word: &str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let clock = |at: usize| {
        words[at] == "at"
            && words.get(at + 1).is_some_and(|word| *word != "one" && number(word))
            && !words.get(at + 2).is_some_and(|book| BOOKS.contains(book))
    };
    let weekday = |at: usize| {
        matches!(
            words[at],
            "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday"
        ) && !at.checked_sub(1).is_some_and(|before| {
            matches!(words[before], "good" | "ash" | "holy" | "maundy")
        })
    };
    let Some(last) = (0..words.len()).rfind(|&at| clock(at) || weekday(at)) else {
        return false;
    };
    // "At 6 today" and "at 4 pm today" name a later event, so a present word only cancels when
    // something else comes between it and the time: "on Friday we fasted, and today we read".
    let mut end = last + 1;
    if clock(last) {
        end += 1;
        while words.get(end).is_some_and(|w| matches!(*w, "am" | "pm" | "o'clock" | "sharp")) {
            end += 1;
        }
    }
    let now = words[last..].windows(2).any(|pair| pair == ["this", "morning"])
        || (end + 1..words.len()).any(|at| matches!(words[at], "today" | "now"));
    !now
}

/// Where "we will", "we'll" or "we are going to" starts in the clause words.
fn future_at(words: &[&str]) -> Option<usize> {
    (0..words.len()).find(|&at| {
        words[at] == "we'll"
            || words[at..].starts_with(&["we", "will"])
            || words[at..].starts_with(&["we", "shall"])
            || words[at..].starts_with(&["we", "are", "going"])
            || words[at..].starts_with(&["we're", "going"])
            || matches!(words[at], "i'll")
            || words[at..].starts_with(&["i", "will"])
    })
}

/// "Tonight at 7, we will sing": a time before "we will" announces what follows, whatever it is.
pub(crate) fn announces_later(said: &str) -> bool {
    let low = lowered(said);
    let words = clause_words(super::detector::last_sentence(&low));
    future_at(&words).is_some_and(|at| timed(&words[..at]))
}

/// The order a comma starts at the end of `before`, in lowercase: "turn to" in "As we said last
/// week, turn to". It is its own clause, so talk before the comma is not about it.
pub(crate) fn order_after_comma(before: &str) -> Option<String> {
    let low = lowered(before);
    let sentence = super::detector::last_sentence(&low);
    let tail = &sentence[sentence.rfind(',')? + 1..];
    let words = clause_words(tail);
    let at = words.iter().rposition(|word| CALL_VERBS.contains(word))?;
    let lead = &words[..at];
    let statement = lead.last() == Some(&"to") || lead.iter().any(|word| modal(word));
    (!statement && subject(lead).is_none()).then(|| tail.to_string())
}

/// [`negated_clause`] for the clause `before` ends.
pub(crate) fn negated(before: &str) -> bool {
    let low = lowered(before);
    opens_deferred(&low) || opens_after_event(&low) || negated_clause(clause(&low), true)
}

/// Whether a leave or hold verb and "for now" put an item off: "Leave John 3:16 for now", "Let us
/// hold on to Psalm 23 for now", or, with the verb after the item, "Romans 8:28, make we leave
/// am for now". Pass the text before and after it.
pub(crate) fn leaves_for_now(before: &str, after: &str) -> bool {
    const VERBS: &[&str] = &["leave", "hold", "park", "drop", "shelve", "skip", "stop"];
    // Nearly every reference has no "for now" after it, so look before reading anything. A
    // plain "now" is no filter, since sermons are full of "know".
    if !after.as_bytes().windows(7).any(|run| run.eq_ignore_ascii_case(b"for now")) {
        return false;
    }
    let low = lowered(before);
    let words = clause_words(clause(&low));
    // The verb must take the item: "drop everything and read John 3:16 for now" is an order.
    let taken = words.iter().rev().take_while(|word| matches!(**word, "on" | "to" | "aside"));
    let verb = words
        .len()
        .checked_sub(taken.count() + 1)
        .is_some_and(|at| VERBS.contains(&words[at]));
    read_after(after, |words, _, _| {
        if words.starts_with(&["for", "now"]) {
            verb
        } else {
            words.windows(2).any(|pair| pair == ["for", "now"])
                && words.iter().any(|word| VERBS.contains(word))
        }
    })
}

const AUX: &[&str] =
    &["is", "was", "are", "am", "will", "would", "does", "did", "shall", "should"];

/// [`negates_after`], and the talk that makes a verse somebody else's or a favourite.
pub(crate) fn negates_verse_after(after: &str) -> bool {
    read_after(after, |words, comma, quoted| {
        defers_item(words, comma, quoted)
            || says_no_after(words, comma)
            || recalls_after(words)
            || bare_phrase(words, comma)
    }) || says_no_after_statement(after)
        || put_off_after(after)
}

/// Words after a verse that make it somebody else's reading or a favourite, not a call: "will be
/// read by sister Ama", "is my favourite verse". Songs keep their own reading of these.
fn recalls_after(words: &[&str]) -> bool {
    match words {
        ["will" | "shall", "be", done, rest @ ..] => {
            // "Isaiah 53:5 will be read now" is the order given in the passive.
            matches!(*done, "read" | "sung" | "recited" | "shared" | "taught" | "preached")
                && !rest.iter().take(4).any(|word| *word == "now")
        }
        ["is" | "was", rest @ ..] => {
            let near = &rest[..rest.len().min(4)];
            // "John 3:16 is probably the most famous verse in America" is a remark too.
            let most = near.iter().position(|word| *word == "most").is_some_and(|at| {
                matches!(rest.get(at + 2), Some(&("verse" | "scripture" | "passage" | "text")))
            });
            most || near.iter().any(|word| matches!(*word, "favourite" | "favorite"))
        }
        _ => false,
    }
}

/// Whether the open sentence before a verse asks about it: "Do you know John 3:16?", "Have you
/// read Romans 8:28?". Only a question that ends on the verse counts, and not an order put as
/// one ("Can you turn to", "Are you ready to turn to"). `after` is the text after the book.
pub(crate) fn asks_about(before: &str, after: &str) -> bool {
    // Most references have no question after them.
    if !after.contains('?') {
        return false;
    }
    let sentence = super::detector::first_sentence(after);
    if !after[sentence.len()..].starts_with('?') {
        return false;
    }
    // "What does John 3:16 say? Let us read it.": an order that follows the question and points
    // at the verse puts it up now, unless it is put off too.
    let rest = after[sentence.len() + 1..].trim_start();
    let order = super::detector::first_sentence(rest);
    let later = next_deferral(&rest[order.len()..]).is_some();
    let rest = lowered(order);
    let next = clause_words(&rest);
    let orders = matches!(
        next.as_slice(),
        ["let", "us" | "me", ..] | ["let's" | "make" | "read" | "turn" | "open", ..]
    );
    if orders && defers(&next).is_none() && !later {
        return false;
    }
    let low = lowered(super::detector::last_sentence(before));
    // "Church, do you know": the clause after the last comma is the question.
    let words = clause_words(low.rsplit(',').next().unwrap_or_default());
    let opens = match words.as_slice() {
        // "Who wrote", "Who can tell me what". A check-in ("Who has found") has its words below.
        // A bare "You know John 3:16?" asks as "Do you know" does, and so does "Wetin".
        ["who", _, ..]
        | ["how", "many", "of", "you", ..]
        | ["you", "know" | "knew" | "remember", ..]
        | ["wetin", ..] => true,
        // Pidgin "Una know", "Una don read".
        ["una", next, ..] => matches!(*next, "know" | "don" | "remember"),
        [first, ..] => matches!(
            *first,
            "do" | "did" | "does" | "have" | "has" | "had" | "remember" | "is" | "was" | "are"
                | "were" | "what"
        ),
        [] => false,
    };
    // "Who can tell me what John 3:16 says?" asks; "Can you turn to" and "Who can read" order.
    let tells = words.first() == Some(&"who")
        && words.iter().any(|word| {
            matches!(*word, "tell" | "say" | "recite" | "quote" | "explain" | "name" | "remember")
        });
    let order = words.iter().enumerate().any(|(at, word)| {
        let modal = matches!(*word, "can" | "could" | "will" | "would" | "shall" | "should");
        let said = matches!(
            *word,
            "ready" | "want" | "wants" | "like" | "mind" | "please" | "let" | "let's"
                // Check-ins: "Have you all found John 3:16?", "Is everyone at Romans 8:28?"
                | "found" | "find" | "got" | "get" | "at" | "there" | "on" | "with" | "all"
                | "everyone" | "everybody"
        );
        modal && !tells
            || said
            || *word == "to" && words.get(at + 1).is_some_and(|next| CALL_VERBS.contains(next))
    });
    opens && !order
}

/// Whether the last word before a verse says someone loved it: "My grandmother loved Psalm
/// 23:1". "God so loved the world" is the verse itself.
pub(crate) fn loved_before(before: &str) -> bool {
    let mut words = before.trim_end().rsplit(' ');
    let last = words.next().unwrap_or_default();
    ["loved", "liked", "cherished"].iter().any(|word| last.eq_ignore_ascii_case(word))
        && !words.next().is_some_and(|prev| prev.eq_ignore_ascii_case("so"))
}

/// Whether the order before a verse or hymn is one somebody else was given, or a habit: "I told
/// him to read", "He said read", "I had to read", "Go home and read". "The pastor asked us to turn
/// to" and "I've asked Sister Ama to read" are the service itself, so they stay orders.
pub(crate) fn told_to_others(before: &str) -> bool {
    const TOLD: &[&str] = &[
        "told", "asked", "advised", "urged", "begged", "encouraged", "instructed", "commanded",
        "reminded", "taught", "made",
    ];
    const TELL: &[&str] =
        &["tell", "tells", "ask", "asks", "advise", "advises", "encourage", "encourages", "urge"];
    const OFTEN: &[&str] =
        &["i", "we", "they", "he", "she", "always", "often", "usually", "would", "used", "people"];
    const LEADERS: &[&str] = &[
        "pastor", "reverend", "rev", "bishop", "prophet", "minister", "elder", "deacon", "apostle",
        "evangelist", "osofo", "papa", "daddy", "mc", "leader",
    ];
    const NAMED: &[&str] = &["brother", "bro", "sister", "sis", "auntie", "uncle", "mama"];
    // Said to the room, so the order is the room's.
    const ROOM: &[&str] = &[
        "you", "your", "everybody", "everyone", "all", "church", "congregation", "choir", "saints",
    ];
    // Another clause starts, with its own order: "I told him to wait and now let us turn to".
    const AFRESH: &[&str] = &["let", "let's", "please", "now", "so", "i", "we", "today"];
    const OTHERS: &[&str] = &["he", "she", "they", "god", "lord", "angel", "jesus"];
    let low = lowered(before);
    let clause = clause(&low);
    let words = clause_words(clause);
    // "He enjoys singing hymn 15".
    if words.windows(2).any(|pair| {
        matches!(pair[0], "likes" | "loves" | "enjoys" | "enjoyed" | "prefers")
            && matches!(pair[1], "singing" | "reading")
    }) {
        return true;
    }
    let Some(call) = words.iter().rposition(|word| CALL_VERBS.contains(word)) else {
        return false;
    };
    let (lead, verb) = (&words[..call], words[call]);
    let would = |at: usize| lead[at.saturating_sub(3)..at].iter().any(|word| modal(word));
    let to = lead.strip_suffix(&["to"]);
    match lead {
        [.., "had", "to"] | [.., "go", "home", "and"] | [.., "people" | "they" | "he" | "she"]
            // "Let all the people sing" asks the room.
            if matches!(verb, "read" | "sing") => return !lead.contains(&"let"),
        [.., who, "should" | "must"] if verb == "read" => return !matches!(*who, "we" | "i"),
        [.., "said", "to", "him" | "her" | "them"] | [.., "said", "to", "my", _] => return true,
        _ => {}
    }
    if let Some([.., "like" | "love" | "enjoy" | "prefer"]) = to {
        return !would(lead.len() - 2);
    }
    // "She likes to read" and "We always sing" are habits. "Let us always read" is an order.
    if let Some([.., "likes" | "loves" | "enjoys" | "prefers"]) = to {
        return true;
    }
    if let [.., who, "always" | "often" | "usually" | "sometimes"] = lead {
        return matches!(*who, "i" | "we" | "they" | "he" | "she" | "people");
    }
    if every_day(lead) {
        return true;
    }
    if let [.., who, "said" | "says"] = to.unwrap_or(lead) {
        return OTHERS.contains(who);
    }
    let Some(at) = lead.iter().rposition(|word| TOLD.contains(word) || TELL.contains(word)) else {
        return false;
    };
    let (who, told, rest) = (&lead[..at], lead[at], &lead[at + 1..]);
    let object = &rest[..rest.iter().position(|word| *word == "to").unwrap_or(rest.len())];
    // "I told him, read": the comma starts what was said, where the one in "I told him to wait,
    // turn to" starts another order.
    let quoted = object.len() == rest.len();
    let split = clause.rsplit_once(',').is_some_and(|(_, tail)| {
        clause_words(tail).iter().any(|word| CALL_VERBS.contains(word))
    });
    if object.is_empty()
        || object.iter().any(|word| ROOM.contains(word))
        || rest.iter().any(|word| AFRESH.contains(word))
        || split && !quoted
        // "He made me read", but "I made a mistake, turn to" and "God made me glad, turn to".
        || quoted && split == (told == "made")
        || told == "made" && !matches!(verb, "read" | "sing")
    {
        return false;
    }
    if TELL.contains(&told) {
        return who.last().is_some_and(|word| OFTEN.contains(word));
    }
    let named = |word: &&str| LEADERS.contains(word) || NAMED.contains(word);
    let leader = who.iter().any(|word| LEADERS.contains(word)) && !who.contains(&"my");
    let just = told == "asked"
        && (object.first().is_some_and(named)
            || who.iter().any(|word| matches!(*word, "have" | "has") || word.ends_with("'ve")));
    let to_us = leader && object.iter().any(|word| matches!(*word, "us" | "me"));
    !just && !to_us
}

/// Whether `lead`, the words before "read" or "sing", tells of a habit: "every morning I", "each
/// Sunday in our house we". "Every day, and today we" is about today, so only a word or three may
/// stand between, and none that joins on another clause.
fn every_day(lead: &[&str]) -> bool {
    const AFRESH: &[&str] = &["and", "but", "so", "now", "today", "tonight", "this", "then", "let"];
    let Some((who, rest)) = lead.split_last() else {
        return false;
    };
    let time = |word: &str| {
        super::detector::TIMES.contains(&word)
            || matches!(word, "day" | "morning" | "evening" | "afternoon" | "sabbath")
    };
    matches!(*who, "i" | "we" | "they" | "he" | "she" | "people")
        && (0..rest.len()).rev().take(6).any(|at| {
            let after = &rest[at + 1..];
            let after = after.strip_prefix(&["single"]).unwrap_or(after);
            matches!(rest[at], "every" | "each")
                && after.first().is_some_and(|word| time(word))
                && !after.iter().any(|word| AFRESH.contains(word))
        })
}

/// Whether an item sits in a list of what is done in a service: "We sing hymn 1, hymn 2, we pray,
/// we go home". Nobody is asked to open it now.
pub(crate) fn lists_what_is_done(before: &str, after: &str) -> bool {
    const DONE: &[&str] =
        &["pray", "preach", "worship", "praise", "dance", "clap", "close", "leave", "sleep", "eat"];
    // Nearly every item has no ", we" after it, so look there before reading anything. A verse
    // has its own numbers in front of the comma.
    let Some((item, next)) = after.split_once(',') else {
        return false;
    };
    let numbers = item.split(|ch: char| !ch.is_alphanumeric()).all(|word| {
        word.bytes().all(|byte| byte.is_ascii_digit())
            || matches!(word, "chapter" | "verse" | "verses" | "to" | "and")
            || parse_spoken_number(word).is_some()
    });
    let mut next = next.split_whitespace().map(|word| {
        word.trim_matches(|ch: char| !ch.is_alphanumeric()).to_lowercase()
    });
    if !numbers || !next.next().is_some_and(|who| matches!(who.as_str(), "i" | "we" | "they")) {
        return false;
    }
    let done = match (next.next().as_deref(), next.next().as_deref()) {
        (Some("go"), Some(place)) => place == "home",
        (Some("do"), Some(what)) => matches!(what, "praise" | "praises" | "worship" | "prayers"),
        (Some(verb), _) => DONE.contains(&verb),
        _ => false,
    };
    let low = lowered(before);
    done && matches!(clause_words(clause(&low))[..], ["i" | "we" | "they", "sing" | "read", ..])
}

/// Whether the clause after an item is only a time or place phrase with no verb, as in "tonight",
/// "this evening", "at the vigil" or "in the second service". It says when or where something is
/// meant, so the item is not an order yet. Present time ("today", "now"), a translation, and
/// where the item is to be found ("in your Bibles") leave it as it is. A verb, a speaker, a
/// number or a call makes it a clause of its own, which the other readers judge.
fn bare_phrase(words: &[&str], comma: bool) -> bool {
    const PLACE: &[&str] = &["in", "at", "on", "during"];
    const DETERMINERS: &[&str] = &["the", "a", "an", "this", "that", "these", "those", "our"];
    const NOW: &[&str] = &["today", "now", "morning", "moment", "present", "time"];
    // Where the item is found or shown, and the first words of a verse read straight after it.
    const FOUND: &[&str] = &[
        "your", "my", "bible", "bibles", "hymnal", "hymnals", "hymnbook", "songbook", "supplement",
        "book", "books", "page", "beginning", "screen", "screens", "slide", "slides", "projector",
        "testament", "spirit",
    ];
    // "in the name of Jesus" and "in the strength of the Lord" are the words of a prayer or verse.
    const VERBS: &[&str] = &["be", "been", "being", "have", "has", "had", "do", "it", "of"];
    // "for the Lord is good" is a verse, so a "for" phrase needs a time in it to be one.
    let when = |word: &str| {
        super::detector::TIMES.contains(&word)
            || matches!(word, "evening" | "afternoon" | "tonight" | "tomorrow")
    };
    // "Hymn 72," then "at 6 pm" puts it off, but "Let us sing hymn 210 at 5 pm" is a call.
    let number = |word: &str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let clock_tail =
        |word: &&str| matches!(*word, "am" | "pm" | "o'clock" | "sharp") || number(word);
    let clocked = comma
        && match words {
            ["at", "half", "past", hour] => number(hour),
            ["at", rest @ ..] => {
                let rest = rest.strip_prefix(&["the"]).unwrap_or(rest);
                let hour = rest.first().is_some_and(|hour| *hour != "one" && number(hour));
                let cut = rest.iter().position(|word| !clock_tail(word)).unwrap_or(rest.len());
                hour && match &rest[cut..] {
                    [] | ["tonight" | "tomorrow"] | ["this", "evening"] => true,
                    ["service" | "services" | "meeting"] => rest.len() > cut,
                    ["on", day] => when(day),
                    _ => false,
                }
            }
            _ => false,
        };
    if clocked {
        return true;
    }
    // "At our Bible study" is an event, where "in your Bible" is the book.
    let event = words.windows(2).any(|pair| {
        pair[0] == "bible" && matches!(pair[1], "study" | "studies" | "class" | "school")
    });
    let shaped = match words {
        ["tonight" | "tomorrow", ..] => true,
        ["this" | "next" | "every" | "each", time, ..] => when(time),
        ["for", det, ..] => DETERMINERS.contains(det) && words.iter().any(|word| when(word)),
        [place, det, _, ..] => {
            // "At our vigil" and "in our next service" are events; "in our hearts" is a verse.
            let ours = *det != "our"
                || matches!(*place, "at" | "during")
                || words
                    .iter()
                    .any(|word| matches!(*word, "next" | "coming" | "service" | "services"));
            PLACE.contains(place) && DETERMINERS.contains(det) && ours
        }
        _ => false,
    };
    shaped
        && words.len() <= 6
        && !words.iter().any(|word| {
            NOW.contains(word)
                || (FOUND.contains(word) && !(event && *word == "bible"))
                || VERBS.contains(word)
                || AUX.contains(word)
                || speaker(word)
                || modal(word)
                || calls(word)
                || word.contains(|ch: char| ch.is_ascii_digit())
        })
        && super::detector::translation_command(&words.join(" ")).is_none()
}

/// Whether the words right after an item say no to it: "isn't the verse I want", "is not our
/// text", "won't be sung", "we'll come to it later". Only the first two words count, so a quote
/// after the item ("John 14:1 says let not your heart be troubled") is no negation of it. A
/// comma right after the item is read past ("John 3:16, we are not reading it today"), but then
/// it takes a subject and a call, or "not yet": "Psalm 23:1, I shall not want" and "Isaiah
/// 41:10, fear not" are quotes.
pub(crate) fn negates_after(after: &str) -> bool {
    // A title shaped like a place ("At the Cross") reads as one too. Capitals can't tell it from
    // "at the Easter Vigil", and a card costs one key press where a wrong queue costs the room.
    read_after(after, |words, comma, quoted| {
        defers_item(words, comma, quoted)
            || says_no_after(words, comma)
            || bare_phrase(words, comma)
    }) || says_no_after_statement(after)
        || put_off_after(after)
}

/// Whether the words after an item, in the same fragment, are a put-off as the next fragment
/// would be: "John 3:16, wait.", "Hymn 45. Hold on." Only the first two sentences count.
fn put_off_after(after: &str) -> bool {
    const WAITS: &[&str] =
        &["wait", "hold", "hang", "stop", "later", "give", "bear", "pause", "easy", "chill", "not"];
    let low = lowered(after);
    let rest = skip_reference(low.trim_start());
    // `lowered` swaps ’ for ' and may change byte lengths, so find the tail by characters.
    let skipped = low.chars().count().saturating_sub(rest.chars().count());
    let start = after.char_indices().nth(skipped).map_or(after.len(), |(at, _)| at);
    let tail = &after[start..];
    // A fragment cut off on "no" waits for its fix, so only a closed one refuses. One that opens
    // on a wait word puts it off at once, closed or not.
    let closed = tail.trim_end().ends_with(['.', '!', '?']);
    let letters = |c: char| !c.is_alphabetic();
    let head = tail.trim_start_matches(letters).split(letters).next().unwrap_or_default();
    if !closed && !WAITS.iter().any(|wait| head.eq_ignore_ascii_case(wait)) {
        return false;
    }
    // A bare "wait" may lead into a fix, so an open one needs a second word ("hold on").
    let tokens = tokenize(tail);
    let mut words = tokens.iter().filter(|token| matches!(token.kind, Kind::Word(_)));
    let opens = words.clone().count() > 1 && words.next().is_some_and(|word| word.is_any(WAITS));
    let first = super::detector::first_sentence(tail).len();
    // A number after it names a fix ("no wait, 8 38").
    // "one moment" counts time and "not this one" points back, so their "one" names no item
    // ("2 minutes" may be a fix's number).
    let names = |(at, token): (usize, &Token<'_>)| {
        let one = tail[token.start..token.end].eq_ignore_ascii_case("one");
        let moment = tokens.get(at + 1).is_some_and(|next| next.is_word("moment"));
        let this = at > 0 && tokens[at - 1].is_any(&["this", "that"]);
        token.is_number() && !(one && (moment || this))
    };
    if tokens.iter().enumerate().any(names) {
        return false;
    }
    // Each of the first two sentences is read with the words after it, since "Stop! God so
    // loved the world" is the sermon and "Stop." alone is not.
    let second = tokens.partition_point(|token| token.start <= first);
    let off = |at: usize| match puts_off(&tokens[at..]) {
        Some(PutOff::Wait) => closed || opens,
        Some(PutOff::No) => closed,
        _ => false,
    };
    off(0) || off(second)
}

/// "John 3:16 is the verse everyone knows, but today we will not read it": a clause about the
/// item comes first, and the next one says no to it.
fn says_no_after_statement(after: &str) -> bool {
    let low = lowered(super::detector::first_sentence(after));
    let mut parts = skip_reference(low.trim_start()).split([',', ';']).map(clause_words);
    let about = parts.next().is_some_and(|words| matches!(words.first(), Some(&("is" | "was"))));
    let Some(next) = parts.next().filter(|_| about) else { return false };
    let skip = next.iter().take_while(|word| matches!(**word, "but" | "and" | "so")).count();
    let time = next[skip..].iter().take_while(|word| matches!(**word, "today" | "now")).count();
    says_no_after(&next[skip + time..], true)
}

/// Whether `word` is part of a reference: a number or a "chapter" or "verse" word.
fn reference_part(word: &str) -> bool {
    word.contains(|ch: char| ch.is_ascii_digit())
        || matches!(word, "chapter" | "verse" | "verses" | "v" | "vs")
        || parse_spoken_number(word).is_some()
}

/// `rest` past what is left of a reference: "3 verse 16", "300 and 20", "8:28 to 30".
fn skip_reference(mut rest: &str) -> &str {
    while let Some(end) = rest.find([' ', ',']) {
        let next = rest[end..].trim_start_matches(' ');
        let joins = matches!(&rest[..end], "and" | "to" | "through" | "thru" | "till" | "until")
            && next.split([' ', ',']).next().is_some_and(reference_part);
        if !(reference_part(&rest[..end]) || joins) {
            break;
        }
        rest = next;
    }
    rest
}

/// What follows the right number in ", no, not 3:17 but 3:18", with the wrong one and the "but"
/// (and a "rather") cut away.
fn after_fix(rest: &str) -> Option<&str> {
    let rest = rest.trim_start_matches([',', ' ']);
    let rest = rest.strip_prefix("no,").map_or(rest, str::trim_start);
    let (denied, right) = rest.strip_prefix("not ")?.split_once(" but ")?;
    let denied = denied.trim_end_matches([',', ' ']);
    let right = right.trim_start();
    denied
        .split(' ')
        .all(reference_part)
        .then(|| right.strip_prefix("rather ").unwrap_or(right))
}

/// Where the date starts in "and hymn 301 next Sunday": the other items of a list, with nothing
/// said about them, then a date that puts them off.
fn dated_list(words: &[&str]) -> Option<usize> {
    if words.first() != Some(&"and") {
        return None;
    }
    let end = words.iter().rposition(|word| reference_part(word))? + 1;
    let said = |word: &&str| speaker(word) || modal(word) || CALL_VERBS.contains(word);
    let dated = matches!(words.get(end), Some(&("next" | "tomorrow" | "on")))
        && defers(&words[end..]) == Some(0);
    (dated && end <= 8 && !words[..end].iter().any(said)).then_some(end)
}

/// Runs `read` on the words that follow an item, past the rest of its reference and a comma,
/// with whether that comma was there and whether the next clause goes on with a verse's own words
/// ([`quotes_on`]). A link word before the subject ("which we are not going to") is cut.
fn read_after<R>(after: &str, read: impl FnOnce(&[&str], bool, bool) -> R) -> R {
    let sentence = super::detector::first_sentence(after);
    // "Turn to John 3:16. But first, let us pray." goes on in the next sentence, which is read
    // as a clause after a comma when it opens that way.
    let after = match next_deferral(&after[sentence.len()..]) {
        Some(next) => lowered(&format!("{sentence}, {next}")),
        None => lowered(sentence),
    };
    // What is left of the reference comes first: "John 3 verse 16 is not our text", "Hymn 300
    // and 20 next week", "Romans 8:28 to 30", then maybe a comma.
    let mut rest = skip_reference(after.trim_start());
    // "John 3:16, no, not 3:17 but 3:18 next week": what the fix leaves is the item.
    if let Some(right) = after_fix(rest) {
        rest = skip_reference(right);
    }
    let comma = rest.starts_with(',');
    rest = rest.trim_start_matches([',', ' ']);
    // "Hymn 72, no, not today", "Hymn 72, uh, we won't" and "Hymn 72, my people, we won't": the
    // "no", "uh" or address only starts it.
    let mut parts = rest.split([',', ';']).map(str::trim);
    // "abeg" and "please" before a deferral ask for it, as an address does.
    let first = parts.by_ref().find(|part| {
        let words = clause_words(part);
        !addressing(&words) && !matches!(words.as_slice(), ["abeg" | "please"])
    });
    let first = first.unwrap_or_default();
    // Whether the next clause goes on with a verse's own words: "in a moment, in the twinkling
    // of an eye". Any other clause after a time phrase leaves the item put off.
    let quoted = parts.next().is_some_and(|part| quotes_on(&clause_words(part)));
    let words = clause_words(first);
    let mut words = words.as_slice();
    // "Hymn 72, and not today" refuses as "Hymn 72, not today" does, and so does "abeg no be".
    if let ["and" | "but", "not", ..] | ["abeg", "no", ..] = words {
        words = &words[1..];
    }
    // "Hymn 300 and hymn 301 next Sunday", "John 3:16 and Romans 8:28 tomorrow": the date after
    // the last item is for all of them. A plain "later" may be for that one alone.
    if let Some(end) = dated_list(words) {
        words = &words[end..];
    }
    // "John 3:16, and verse 17 we will read later": the next verse belongs to the item too.
    if words.first() == Some(&"and") && words.get(1).is_some_and(|word| reference_part(word)) {
        let skip = words[1..].iter().take_while(|word| reference_part(word)).count();
        words = &words[1 + skip..];
    }
    // "Romans 8:28, brothers and sisters we are not reading it": an address with no comma after
    // it comes before the subject.
    let said_to = (2..=3).find(|&at| {
        words.get(at).is_some_and(|word| speaker(word)) && addressing(&words[..at])
    });
    words = &words[said_to.unwrap_or(0)..];
    // "Hymn 72, which we are not singing": a link word before the subject.
    // A time word is no link: "later we will read it" puts the item off.
    let link = |word: &str| {
        !matches!(word, "after" | "when" | "once" | "before" | "later" | "shortly" | "tomorrow")
    };
    if words.get(1).is_some_and(|word| speaker(word)) && link(words[0]) {
        // "which we celebrate at Christmas" says where the item is from, not when it is read,
        // but "which we will read at Easter" puts it off.
        let relative = matches!(words[0], "which" | "that");
        words = &words[1..];
        let feast = (0..words.len()).position(|at| feast_at(words, at));
        let feast = feast.filter(|&at| relative && !words[..at].iter().any(|word| calls(word)));
        words = &words[..feast.unwrap_or(words.len())];
    }
    read(words, comma, quoted)
}

fn speaker(word: &str) -> bool {
    among(word, &["we", "they", "una", "i"])
}

/// Whether the clause that opens with "later" (the tokens start at it) names something else with
/// its own speaker, as in "Later, we'll hear from the youth" or "later on we will pray", and not
/// the item before it ("Later we'll sing it"). Verses, hymns and titles all read it this way.
pub(crate) fn later_other_talk(tokens: &[Token<'_>]) -> bool {
    let rest = tokens.get(1..).unwrap_or_default();
    let said = rest
        .iter()
        .take_while(|token| {
            matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash)
                || token.is_any(&["on", "today", "tonight"])
        })
        .count();
    let own = &rest[said..];
    own.first().is_some_and(|token| {
        token.is_any(&[
            "we", "we'll", "we’ll", "the", "i", "i'll", "i’ll", "you", "they", "una", "he", "she",
            "our", "my",
        ])
    }) && !own.iter().any(|token| {
        token.is_any(&["it", "that", "this", "them", "one", "hymn", "verse", "song"])
    })
}

/// The sentence after the one that ends at the start of `rest`, when it opens by putting the
/// reading off: "But first", "Before we do", "Before that", "When we come back", "Once we get
/// back", "Later", "Not now", "After the offering". Any other sentence says nothing about the
/// item before it.
fn next_deferral(rest: &str) -> Option<&str> {
    let rest = rest.trim_start_matches(|ch: char| !ch.is_alphanumeric());
    // Most sentences open another way, and one byte tells nearly all of them apart.
    let opener = rest.bytes().next().map(|byte| byte.to_ascii_lowercase());
    if !matches!(opener, Some(b'b' | b'w' | b'l' | b'n' | b'a' | b'o')) {
        return None;
    }
    let next = super::detector::first_sentence(rest);
    let low = lowered(next);
    let words = clause_words(low.split([',', ';']).next().unwrap_or_default());
    let opens = match words.as_slice() {
        // The words after "but first," are in the next clause.
        ["but", "first"] => first_puts_off(&clause_words(&low)[2..]),
        ["but", "first", rest @ ..] => first_puts_off(rest),
        ["later", ..] => defers(&words) == Some(0) && !later_other_talk(&tokenize(&low)),
        ["not", "now", ..] => true,
        ["when" | "once", "we", "come" | "get", "back", ..] => !returns_to_god(&words[2..]),
        ["before", who, ..] => *who == "that" || speaker(who),
        ["after", rest @ ..] => service_part_after(rest, true),
        _ => false,
    };
    opens.then_some(next)
}

/// Whether the clause after a time phrase carries on a verse: "in the twinkling of an eye" after
/// "in a moment". A clause that names a time or an event ("in the evening service") or any other
/// talk does not, so it is the narrowest shape: "in the ... of ..." with no time word in it.
fn quotes_on(words: &[&str]) -> bool {
    let timed = |word: &&str| {
        super::detector::TIMES.contains(word)
            || SERVICE_PARTS.contains(word)
            || matches!(*word, "morning" | "evening" | "afternoon" | "today" | "tomorrow")
    };
    words.starts_with(&["in", "the"]) && words.contains(&"of") && !words.iter().any(timed)
}

/// Where "after", "when", "once" or "as soon as" opens a clause about something that has to
/// happen first ("after we pray"), or names a part of the service ("when the choir finishes",
/// "after the choir"), and where "before we do" or "but first" says something comes before. The
/// reading waits on it. A clause with a call in it ("after we read it") is the reading itself,
/// a be or have verb ("after we were yet sinners") or a number is a quote, and a past verb
/// ("after we prayed for him") or a clause of its own after the event ("when the church gathers
/// God is there") is talk about something else.
fn event_at(words: &[&str]) -> Option<usize> {
    words.iter().enumerate().position(|(at, &word)| {
        let (word, tail) = match (word, &words[at + 1..]) {
            ("as", ["soon", "as", rest @ ..]) => ("once", rest),
            (word, tail) => (word, tail),
        };
        // "but first, let us pray" puts the item off whatever it goes on to say.
        if word == "first" {
            return at > 0 && words[at - 1] == "but" && first_puts_off(tail);
        }
        // "before we do", "but before we go into it" and "before that" say something comes
        // first, whatever the clause goes on to say. It opens the clause, or follows a link.
        if word == "before" {
            let opens = at == 0 || at == 1 && matches!(words[0], "but" | "and" | "so" | "now");
            let said = matches!(tail, ["that", ..]) || matches!(tail, [who, _, ..] if speaker(who));
            return opens && said;
        }
        // "when we come back" is later, whatever we will do then: "When we come back from lunch
        // we will read it".
        if matches!((word, tail), ("when" | "once", ["we", "come" | "get", "back", ..])) {
            return !returns_to_god(&tail[1..]);
        }
        // "When you get home" and "once we go home" are later, the service being over.
        if matches!((word, tail), ("when" | "once" | "after", ["we" | "you" | "they" | "i", "get" | "go", "home", ..])) {
            return true;
        }
        // "sing" calls a hymn, so after it a verse is put off: "after we sing". "go out" is
        // people leaving, no call.
        let plain = !tail.iter().enumerate().any(|(next, word)| {
            let leaving = *word == "go"
                && matches!(tail.get(next + 1), Some(&("out" | "home" | "away")));
            calls(word) && *word != "sing" && !leaving
                || word.contains(|ch: char| ch.is_ascii_digit())
                || part_word(word)
        });
        plain
            && match (word, tail) {
                ("after" | "when" | "once", [who, verb, rest @ ..]) if speaker(who) => {
                    let be = matches!(
                        *verb,
                        "is" | "are" | "am" | "were" | "be" | "been" | "have" | "had" | "has"
                            | "do" | "did" | "does"
                    );
                    // "once we are done praying" is the one be form that waits on something.
                    let done = matches!(*verb, "is" | "are" | "am")
                        && matches!(rest.first(), Some(&("done" | "through" | "finished")));
                    let rest = if done { &rest[1..] } else { rest };
                    (!be || done)
                        && !past(verb)
                        && !rest.iter().any(|word| past(word) || doer(word))
                }
                ("after" | "when" | "once", rest) => service_part_after(rest, false),
                _ => false,
            }
    })
}

/// Whether what follows "but first" puts the item off. "But first, notice the word so" is
/// still about the item, and "but first, let us pray" is not.
fn first_puts_off(tail: &[&str]) -> bool {
    !matches!(
        tail.first(),
        Some(&("notice" | "look" | "note" | "observe" | "see" | "consider" | "watch" | "mark"))
    )
}

/// "come back to the Lord", "get back to God" and "come back home" are a return of the heart or
/// of the prodigal, no wait for the service. `tail` starts at the verb.
fn returns_to_god(tail: &[&str]) -> bool {
    let [verb, "back", rest @ ..] = tail else { return false };
    match rest {
        ["home", ..] => *verb == "come",
        ["to", "the" | "our" | "my" | "your", who, ..] | ["to", who, ..] => {
            matches!(*who, "lord" | "god" | "father" | "him" | "jesus" | "christ" | "me")
        }
        _ => false,
    }
}

/// "verse" and "chapter" words, which say a verse number is coming.
fn part_word(word: &str) -> bool {
    matches!(word, "chapter" | "verse" | "verses")
}

/// "when we pray" and nothing else, followed by an order that is no plan of its own ("we will
/// read", "I'll"): the clause is a condition for the order, not a wait. Only a verb for what we
/// do again and again counts, so "when we leave" and "when we return" still put the order off.
fn bare_condition(head: &str, rest: &str) -> bool {
    let words = clause_words(head);
    let first = words.iter().position(|word| !is_filler(word) && *word != "so");
    let Some(first) = first else { return false };
    let [when, who, verb] = words[first..] else { return false };
    let next = clause_words(rest).first().copied();
    when == "when"
        && speaker(who)
        && matches!(
            verb,
            "pray" | "praise" | "worship" | "sing" | "give" | "fast" | "suffer" | "struggle"
                | "doubt" | "fear" | "fall" | "sin" | "fail" | "worry" | "grieve" | "mourn"
                | "forgive" | "obey" | "believe" | "trust" | "serve"
        )
        && next.is_some_and(|next| !speaker(next) && !modal(next))
}

/// Whether the sentence before an item opens with "after we pray," or "after the choir sings,":
/// what comes after the comma, an order too, waits on it. Pass [`lowered`] text.
pub(crate) fn opens_after_event(lowered: &str) -> bool {
    let sentence = super::detector::last_sentence(lowered);
    // With a comma the order is its own clause: "After we pray, turn to". Without one the
    // clause runs on into it: "When the choir finishes we will read".
    let (head, comma) = match sentence.split_once([',', BREAK]) {
        Some((head, rest)) => {
            // A fragment break after the comma is no clause of its own: "After we pray," then
            // "turn to" reads as "After we pray, turn to".
            let rest = rest.trim_start();
            // "After we pray, God answers, so turn to": a clause of its own comes before the order.
            if rest.contains([',', BREAK]) || bare_condition(head, rest) {
                return false;
            }
            (head, true)
        }
        None => (sentence, false),
    };
    let words = clause_words(head);
    let first = words.iter().position(|word| !is_filler(word) && *word != "so");
    first.is_some_and(|first| {
        let words = &words[first..];
        // "As soon as the choir is done" opens as "once" does.
        let soon = matches!(words, ["as", "soon", "as", ..]);
        if !soon && !matches!(words[0], "after" | "when" | "once") {
            return false;
        }
        if !comma {
            // The event ends where the next speaker or modal starts, after its own subject.
            let end = words.iter().skip(2).position(|word| {
                speaker(word) || modal(word) || calls(word) && *word != "sing"
            });
            // "When we sing hymn 72, all stand": the item is what the clause says we sing.
            if end.is_none() && words[0] == "when" && words.contains(&"sing") {
                return false;
            }
            return event_at(&words[..end.map_or(words.len(), |at| at + 2)]) == Some(0);
        }
        // "After we sing, turn to John 3:16" is the order itself, as "after we read it" is.
        // Coming back takes a few more words: "once we get back from the break".
        let coming_back = matches!(words, ["when" | "once", "we", "come" | "get", "back", ..]);
        event_at(words) == Some(0)
            && !words.contains(&"sing")
            && words.len() <= if coming_back { 8 } else { 6 } + if soon { 2 } else { 0 }
    })
}

/// "We will read John 3:16 later" and "John 3:16 we'll come to it later" defer the item, but
/// "Turn to John 3:16, and later we'll look at verse 17" defers the next one.
fn defers_item(words: &[&str], comma: bool, quoted: bool) -> bool {
    if event_at(words).is_some() {
        return true;
    }
    let Some(at) = defers(words) else { return false };
    let before = &words[..at];
    // "I can face tomorrow" is a lyric, so a bare "I" or "can" does not put the item off.
    // After a comma a modal alone is part of a quote: "which must shortly be done".
    let ours = before.iter().any(|word| {
        !comma && modal(word) && !matches!(*word, "can" | "could")
            || matches!(*word, "we" | "they" | "una" | "it")
    });
    let numbered = before.iter().any(|word| word.contains(|ch: char| ch.is_ascii_digit()));
    // After a comma the deferral opens a clause of its own: "John 3:16, next Sunday" or "later in
    // the service". With a speaker, a modal or a call after it, as in "Turn to John 3:16, later
    // we'll look at verse 17", it defers the next one.
    let tail = &words[at..];
    let goes_on = tail.iter().any(|word| {
        modal(word) || speaker(word) || CALL_VERBS.contains(word) || *word == "it"
    });
    // "next week we will study it": a speaker clause about "it" and no verse is the item put off.
    // "after we read it we will pray" is the reading itself, then a plan: when "after" or "when"
    // opens the clause and the words up to the next speaker hold a call, "it" is not the item put
    // off. "after we pray we will read it" is.
    let reads_now = matches!(tail[0], "after" | "when")
        && tail.iter().skip(2).position(|word| speaker(word)).is_some_and(|end| {
            tail[1..end + 2].iter().any(|word| calls(word))
        });
    let about_it = comma
        && !reads_now
        && (tail.contains(&"it") || tail.contains(&"am"))
        && tail.iter().any(|word| speaker(word) || modal(word))
        && !tail.iter().any(|word| {
            word.contains(|ch: char| ch.is_ascii_digit()) || part_word(word)
        });
    // A time phrase that opens the clause puts the item off, except when the next clause goes on
    // with a quote: "1 Corinthians 15:52, in a moment, in the twinkling of an eye".
    leads_in(before) && (!comma || !goes_on && !quoted || about_it) || ours && !numbered
}

/// A call verb, or its "-ing" form: "read", "reading".
fn calls(word: &str) -> bool {
    CALL_VERBS.contains(&word) || CALL_VERBS.contains(&word.strip_suffix("ing").unwrap_or(word))
}

/// Whether what a "not" after an item goes on to say refuses it. A time ("today"), a speaker
/// ("we"), a call ("reading") or the item's role ("our text", "in the hymnal") does. Quotes and
/// plain description do not: "it's not by might", "it is not a long verse".
fn refuses(rest: &[&str]) -> bool {
    let role = |word: &&str| {
        matches!(*word, "text" | "verse" | "reading" | "passage" | "hymn" | "scripture" | "hymnal"
            | "book") || SERVICE_PARTS.contains(word)
    };
    let rest = &rest[..rest.len().min(8)];
    // A fragment that ends on "not" has not said what it refuses yet.
    rest.is_empty()
        || defers(rest).is_some()
        || rest.iter().enumerate().any(|(at, &word)| {
            let time = matches!(word, "today" | "now" | "yet" | "tonight" | "morning" | "time");
            time || matches!(word, "sung" | "sang")
                // "we're not reading it", "that's not what I want", but not "it is not
                // something we have seen".
                || speaker(word)
                    && (at == 0 || rest.get(at + 1).is_some_and(|next| {
                        matches!(*next, "want" | "mean" | "meant" | "need")
                    }))
                || calls(word)
                || matches!(word, "our" | "my" | "your" | "the" | "this" | "that")
                    && rest[at + 1..].iter().take(2).any(role)
                // "that one" is the item, but the quote "not for the one who believes" is not.
                || matches!(word, "this" | "that" | "dis" | "dat")
                    && rest.get(at + 1) == Some(&"one")
        })
}

/// "we will not read the whole chapter" cuts the reading short, so the verse just called stands.
fn trims_reading(rest: &[&str]) -> bool {
    let near = &rest[..rest.len().min(3)];
    // "going to read": the verb that counts is the last one.
    let Some(at) = near.iter().rposition(|word| calls(word)) else { return false };
    matches!(
        &rest[at + 1..],
        ["the", "whole" | "entire" | "rest", ..] | ["all" | "more" | "everything", ..]
            | ["it", "all", ..]
    )
}

fn says_no_after(words: &[&str], comma: bool) -> bool {
    match words {
        [first, ..] if says_no(first) => !comma,
        // Pidgin "no be today o", "no be that one", but not "no be so" or "no be lie".
        ["not", "yet", ..] => true,
        ["no", "be", rest @ ..] => refuses(rest),
        // "Hymn 72, not this one" or "not this verse", but not the quote "not by might". A
        // fragment that ends on "not" is held instead, and "not that one" or a number after
        // it is a correction.
        ["not", rest @ ..] if !rest.is_empty() && !rest.starts_with(&["that", "one"]) => {
            !rest.iter().any(|word| word.contains(|ch: char| ch.is_ascii_digit())) && refuses(rest)
        }
        [subject, no, rest @ ..] if says_no(no) || *no == "never" => {
            (speaker(subject) || matches!(*subject, "it" | "this")) && refuses(rest)
        }
        // "John 3:16 we are not reading today", but not "I shall not want".
        [subject, aux, "not" | "never", rest @ ..] if speaker(subject) => {
            AUX.contains(aux)
                && rest.iter().take(3).any(|word| calls(word))
                && !trims_reading(rest)
        }
        // Pidgin: "Hymn 72 we no go sing am", "we no dey sing", "e no dey for the book".
        [subject, "no", next, ..] if speaker(subject) => says_no_in(&["no", next]),
        ["e", "no", rest @ ..] => refuses(rest),
        // "it is not our text today", but not the quote "it is not by might".
        ["it" | "this" | "that", aux, "not" | "never", rest @ ..]
        | [aux, "not" | "never", rest @ ..] => AUX.contains(aux) && refuses(rest),
        _ => false,
    }
}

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

/// What sits between two references where the second names its book.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Between {
    /// A few words nothing explains: the first is a guess.
    Unexplained,
    /// A hedge: neither one is sure.
    Hedged,
    /// Only "not": the second is what was set aside, and the first stands.
    Refused,
}

/// For a reference followed by another that names its book: `None` when nothing sits between
/// them to doubt (a pause, a full stop, a connector, a repeat), otherwise the [`Between`] it is.
pub(super) fn unexplained_gap(tokens: &[Token<'_>], from: usize, to: usize) -> Option<Between> {
    let span: Vec<Token<'_>> =
        tokens.iter().filter(|t| t.start >= from && t.end <= to).copied().collect();
    let (_, after) = address(&span, false)?;
    // "John 3:16, church, and Romans 5:8" reads as it does without the address, as the same gap
    // does in `unused_second`. A filler is no address and is left in, so it still shows a doubt.
    let gap = &span[after..];
    let gap = &gap[called_run(gap)..];
    let spoken = gap.iter().filter(|t| matches!(t.kind, Kind::Word(_))).count();
    // A second that names its book may start a new thought after a longer gap.
    if spoken == 0 || spoken > 4 || gap.iter().any(|t| t.kind == Kind::Stop) {
        return None;
    }
    if gap.iter().any(|t| t.is_any(HEDGES)) {
        return Some(Between::Hedged);
    }
    if spoken == 1 && gap.iter().any(|t| t.is_word("not")) {
        return Some(Between::Refused);
    }
    (!explained_gap(gap, false)).then_some(Between::Unexplained)
}

/// How many tokens at the start of `tokens` are commas and up to three words of address
/// ("church", "my brothers and sisters").
fn called_run(tokens: &[Token<'_>]) -> usize {
    let (mut len, mut called) = (0, 0);
    while let Some(token) = tokens.get(len) {
        let step = if token.kind == Kind::Comma { 1 } else { address_len(tokens, len) };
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
pub(super) fn refused_number(tail: &[Token<'_>], grouped: bool) -> Option<(usize, bool)> {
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
    let Address::Verse { chapter: said, first: gone, .. } = set_aside else { return None };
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

/// Whether the reference starting at byte `from` ends its clause: only a pause, an address
/// ("church") or a closing ("please") follows it before the sentence ends.
pub(super) fn ends_clause_after(tokens: &[Token<'_>], from: usize) -> bool {
    let Some(at) = tokens.iter().position(|token| token.start >= from) else { return false };
    let Some((_, after)) = address(&tokens[at..], false) else { return false };
    let rest = &tokens[at + after..];
    let stop = rest.iter().position(|token| token.kind == Kind::Stop);
    let tail = &rest[..stop.unwrap_or(rest.len())];
    let mut words = [""; 8];
    let Some(count) = heads(tail, &mut words) else { return false };
    let words = &words[..count];
    let closing = |word: &str| among(word, &["please", "amen", "thanks", "thank", "you"]);
    tail.iter().all(|token| matches!(token.kind, Kind::Word(_) | Kind::Comma | Kind::Dash))
        && (words.is_empty() || addressing(words) || words.iter().all(|&word| closing(word)))
}

/// How many words may sit between two items before they are no longer one
/// thought: an aside like "as a matter of fact" fits, a new sentence does not.
pub(crate) const GAP_WORDS: usize = 8;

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
    let plain = tail.iter().all(|t| matches!(t.kind, Kind::Word(_) | Kind::Comma));
    let Some(count) = heads(tail, &mut words).filter(|_| plain) else { return false };
    let words = &words[..count];
    let asks = words.iter().any(|&word| among(word, &["no", "oh"]))
        || words.first().is_some_and(|&word| among(word, &["and"]))
        || words.last().is_some_and(|&word| among(word, &["and", "of"]));
    count == 0 || addressing(words) && !asks
}

/// [`lapsed`] for a verse, where a lone trailing "and" is only a speaker drifting off: "John 3:16
/// and" then silence is the plain verse. A hymn's "and" may be half a number, so it keeps [`lapsed`].
pub(crate) fn verse_lapsed(tail: &[Token<'_>]) -> bool {
    let mut words = tail.iter().filter(|t| matches!(t.kind, Kind::Word(_)));
    let alone = words.next().is_some_and(|word| word.is_word("and")) && words.next().is_none();
    alone && tail.iter().all(|t| matches!(t.kind, Kind::Word(_) | Kind::Comma)) || lapsed(tail)
}

/// The words of `tokens` up to an apostrophe, so "we're" is "we", and how many. `None` past
/// eight, which no unfinished clause is.
fn heads<'a>(tokens: &[Token<'a>], out: &mut [&'a str; 8]) -> Option<usize> {
    let mut count = 0;
    for token in tokens {
        if let Kind::Word(word) = token.kind {
            *out.get_mut(count)? = word.split(['\'', '\u{2019}']).next().unwrap_or(word);
            count += 1;
        }
    }
    Some(count)
}

const DETERMINERS: &[&str] = &["the", "our", "this", "that", "these", "your"];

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
    let Some(total) = heads(tail, &mut all) else { return false };
    if tail.is_empty() || tail.iter().any(|token| token.kind == Kind::Stop) {
        return false;
    }
    let ends_on_comma = tail.last().is_some_and(|token| token.kind == Kind::Comma);
    // "Hymn 120 everybody" and "2 please" run on, so only a comma before them leaves it open.
    let started = tail.first().is_some_and(|token| token.kind == Kind::Comma);
    // An address before the last comma ("my brothers and sisters, we are") is read apart.
    let comma = tail.iter().rposition(|t| t.kind == Kind::Comma).filter(|&at| at + 1 < tail.len());
    let (tail, first) = match comma {
        Some(at) => {
            let before = tail[..at].iter().filter(|t| matches!(t.kind, Kind::Word(_))).count();
            if addressing(&all[..before]) { (&tail[at + 1..], before) } else { (tail, 0) }
        }
        None => (tail, 0),
    };
    let words = &all[first..total];
    let word = |back: usize| words.len().checked_sub(back).map(|at| words[at]);
    let is = |back: usize, list: &[&str]| word(back).is_some_and(|w| among(w, list));
    // Whether a comma or the item itself comes `back` tokens before the end.
    let opens = |back: usize| tail.iter().rev().nth(back).is_none_or(|t| t.kind == Kind::Comma);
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

/// Whether what follows the last number of `tokens` ends on a correction or refusal, so
/// the next fragment may still fix it: "John 3:16, not that one, sorry,".
pub(crate) fn ends_on_marker_after_number(tokens: &[Token<'_>]) -> bool {
    // Only a comma leaves it open: "not today" ends its clause, so what follows is a new order.
    let open = tokens.last().is_some_and(|token| token.kind == Kind::Comma);
    let last = tokens.iter().rposition(Token::is_number);
    open && last.is_some_and(|last| ends_on_marker(&tokens[last + 1..], 0))
}

/// Whether a correction word is the last thing said, so its fix is still to come.
pub(crate) fn ends_on_correction(text: &str) -> bool {
    ends_on_marker(&tokenize(text), 1)
}

/// [`ends_on_correction`] for tokens, reading from index `from`: a whole text starts at 1,
/// since a marker with nothing before it fixes nothing, a tail after an item at 0.
fn ends_on_marker(tokens: &[Token<'_>], from: usize) -> bool {
    // "Hymn 45, sorry, hymn" still waits for the number, so a last hymn word is not read.
    let label = tokens.last().is_some_and(|token| token.is_any(&["hymn", "number"]));
    let tokens = &tokens[..tokens.len() - usize::from(label)];
    // The longest run before the end is a few markers, so look only that far back.
    (tokens.len().saturating_sub(8).max(from)..tokens.len())
        .any(|at| marker_run_with(tokens, at, Bare::AtEnd) + at >= tokens.len())
}

/// Whether the words after a held item end on `word` ("and" asks for what comes next, "not"
/// for what it is set against), with or without a comma or a filler ("um") after it.
pub(crate) fn ends_on(tail: &str, expected: &str) -> bool {
    let words = tail.split_whitespace().rev();
    let mut words = words.map(|part| part.trim_matches(|ch: char| !ch.is_alphanumeric()));
    words.find(|word| !word.is_empty() && !is_filler(word))
        .is_some_and(|word| word.eq_ignore_ascii_case(expected))
}

/// The one number a fragment ends on when said as a fix ("sorry, 8"): the next
/// fragment may go on with it ("38"), so it is held like a trailing comma.
pub(crate) fn ends_on_fixed_number(tokens: &[Token<'_>]) -> Option<i32> {
    let (at, len) = (0..tokens.len())
        .rev()
        .map(|at| (at, correction_len(tokens, at)))
        .find(|&(_, len)| len > 0)?;
    fix_number(&tokens[at + len..])
}

/// The number a fragment is made of after a correction word: "8" or "um, 8".
pub(crate) fn fix_number(tokens: &[Token<'_>]) -> Option<i32> {
    let rest = tokens.trim_start_matches(ignore_intro);
    // "I mean" / "it is 17": the fix may open with "it is" or "it's".
    let skip = match rest {
        [it, is, ..] if it.is_word("it") && is.is_word("is") => 2,
        [it, ..] if said(it, "it's") || it.is_word("its") => 1,
        _ => 0,
    };
    only_number(&rest[skip..])
}

/// The number a fragment is made of, pauses aside: "38" or "um, 38".
pub(crate) fn only_number(tokens: &[Token<'_>]) -> Option<i32> {
    let rest = tokens.trim_start_matches(pause);
    let (number, end) = consume_number_at(rest, 0)?;
    rest[end..].iter().all(pause).then_some(number)
}

/// Whether a fragment is a number and no more, after up to two words: "17" or
/// "maybe 8 38". No verse is read from it, but it is probably a second one, so
/// the item held before it stays a card.
pub(crate) fn opens_with_number(tokens: &[Token<'_>]) -> bool {
    let mut rest = tokens.iter().filter(|token| !pause(token)).skip_while(|t| !t.is_number());
    let mut lead = tokens.iter().filter(|token| !pause(token)).take_while(|t| !t.is_number());
    // "then hymn 120" counts a hymn, not a second verse.
    lead.clone().count() <= 2
        && !lead.any(|token| token.is_any(LABELS))
        && rest.next().is_some()
        && rest.all(Token::is_number)
}

/// Whether a fragment is only fillers and self-corrections, no number and no more: "um", "I
/// mean". It says nothing of the item held before it, so the hold goes on. "Please stand" and
/// "amen" do say what became of it.
pub(super) fn only_trailing_words(tokens: &[Token<'_>]) -> bool {
    let rest = &tokens[marker_run(tokens, 0)..];
    // "Hymn 72," / "church," / "we won't sing it": a name called out keeps the hold too.
    let mut words = [""; 8];
    rest.iter().all(|token| matches!(token.kind, Kind::Word(_)) || pause(token))
        && !tokens.iter().any(Token::is_number)
        && heads(rest, &mut words).is_some_and(|n| n == 0 || addressing(&words[..n]))
}

/// Whether `word` is a book of the Bible, as in "and Romans".
fn names_a_book_word(word: &str) -> bool {
    word.len() > 2 && !super::automaton::BookMatcher::shared().find_books(word).is_empty()
}

/// Words that say what the number after them counts, so it is no verse.
const LABELS: &[&str] = &["hymn", "hymns", "number", "no", "page", "pages", "song", "songs"];

/// Whether `pair` read as "chapter verse" is a clock time like "10 30".
pub(super) fn clock_like(chapter: i32, verse: i32) -> bool {
    (1..=12).contains(&chapter) && (0..60).contains(&verse) && verse % 5 == 0
}

/// Whether the words after an address give a second verse that only a gap
/// nothing explains separates it from the first ("3 16, uh, 3 17", "8 28,
/// um, verse 38"), or hedge it. The second can be a bare number, "verse N" or
/// "chapter N verse M". Reaches over pauses and up to eight words, and stops at
/// a full stop. The same verse said again is a repeat.
fn unused_second(
    tokens: &[Token<'_>],
    from: usize,
    grouped: bool,
    (chapter, verse, top): (Option<i32>, i32, i32),
    also: Also,
) -> bool {
    let mut words = 0;
    for (at, token) in tokens.iter().enumerate().skip(from) {
        let starts_number = matches!(token.kind, Kind::Number(_) | Kind::Ordinal(_))
            || (token.is_number() && !verse_word(token));
        if token.kind == Kind::Stop {
            return false;
        }
        if matches!(token.kind, Kind::Word(_)) && token.is_any(HEDGES) {
            return true;
        }
        let (lead, rest) = (&tokens[from..at], &tokens[at..]);
        #[allow(clippy::if_not_else)]
        if !(starts_number || verse_word(token) || chapter_word(token)) {
            match token.kind {
                Kind::Word(_) => words += 1,
                Kind::Comma | Kind::Dash | Kind::Colon | Kind::Other => {}
                _ => return false,
            }
        } else {
            // "John 3:16, it's 4 16" is the time, not another verse.
            let said: Vec<&Token<'_>> = lead.iter().filter(|t| !pause(t)).collect();
            let said_it = match said[..] {
                [only] => only.is_any(&["it's", "its"]),
                [first, second] => first.is_word("it") && second.is_word("is"),
                _ => false,
            };
            if lead.last().is_some_and(|label| label.is_any(LABELS))
                || said_it && starts_number && bare_pair(rest)
            {
                return false;
            }
            let second = match address(rest, grouped) {
                Some((Address::Verse { chapter: said, first, .. }, _)) if !verse_talk(rest) => {
                    let time = starts_number
                        && bare_pair(rest)
                        && said.is_some_and(|said| clock_like(said, first) && Some(said) != chapter);
                    (!time).then_some((said, first))
                }
                _ if starts_number => match bare_verse(rest, false) {
                    Some(Address::Verse { first, .. }) if first <= 176 => Some((None, first)),
                    _ => None,
                },
                _ => None,
            };
            let Some((said, first)) = second else {
                words += 1;
                if starts_number || words > GAP_WORDS {
                    return false;
                }
                continue;
            };
            let same_chapter = said.is_none_or(|said| Some(said) == chapter);
            let repeat = (verse..=top).contains(&first) && same_chapter
                || also.contains(said.or(chapter), first);
            // "John 3:16, not 3:17" keeps the first, as "hymn 72, not 73" does.
            // A word of address before the "not" changes nothing: "3:16, church, not 3:17".
            let mut said = lead
                .iter()
                .filter(|t| !pause(t) && !t.is_any(ADDRESS_WORDS))
                .peekable();
            let contrast = said.peek().is_some() && said.all(|t| t.is_word("not"));
            // "8:28, um, and verse 29" is explained by its "and", as it is without the filler.
            let said_gap = &lead[soft_run(lead, 0).0..];
            return !repeat && !explained_gap(said_gap, true) && !contrast;
        }
        if words > GAP_WORDS {
            return false;
        }
    }
    false
}

/// Whether the numbers at the start of `suffix`, said after a correction,
/// read as a clock time and not a chapter and verse. Words that fix the hour
/// ("already", "o'clock") settle it. After "it's" a pair that is not in the
/// chapter said, or "10 to 12", is a time.
pub(super) fn reads_as_time(suffix: &[Token<'_>], its: bool, chapter: Option<i32>) -> bool {
    let Some((hour, after)) = consume_number_at(suffix, 0) else {
        return false;
    };
    // "it's 10 to 12" is a time, not a range of verses.
    if its
        && suffix.get(after).is_some_and(|word| word.is_any(&["to", "past"]))
        && consume_number_at(suffix, after + 1).is_some()
    {
        return true;
    }
    let colon = suffix.get(after).is_some_and(|token| token.kind == Kind::Colon);
    let Some((minute, end)) = consume_number_at(suffix, after + usize::from(colon)) else {
        return false;
    };
    let clock = suffix.get(end).is_some_and(|word| {
        word.is_any(&["already", "now", "sharp", "o'clock", "o’clock", "am", "pm", "yet"])
    }) || time_talk(suffix, end);
    let round = (1..=12).contains(&hour) && minute < 60 && minute % 5 == 0;
    clock || (its && colon && round && Some(hour) != chapter)
}

/// Whether "it's" or "it is" is said among the first words of `tokens`.
pub(super) fn says_its(tokens: &[Token<'_>]) -> bool {
    let lead = &tokens[..tokens.len().min(6)];
    lead.iter().any(|token| token.is_any(ITS))
        || lead.windows(2).any(|pair| pair[0].is_word("it") && pair[1].is_word("is"))
}

const ITS: &[&str] = &["it's", "it’s", "its"];

/// Whether the numbers at the start of `tokens` carry no mark that says chapter
/// and verse: "11 30" has none, where "3:17" and "chapter 4 verse 5" do.
pub(super) fn bare_pair(tokens: &[Token<'_>]) -> bool {
    !tokens.iter().take(4).any(|token| {
        token.kind == Kind::Colon
            || chapter_word(token)
            || verse_word(token)
            || token.is_word("colon")
    })
}

/// `tokens` without a leading "it's" or "it is".
pub(super) fn skip_its<'a, 'text>(tokens: &'a [Token<'text>]) -> &'a [Token<'text>] {
    match tokens {
        [its, rest @ ..] if its.is_any(ITS) => rest,
        [it, is, rest @ ..] if it.is_word("it") && is.is_word("is") => rest,
        _ => tokens,
    }
}

trait TokenSlice<'text> {
    fn trim_start_matches(&self, predicate: impl Fn(&Token<'text>) -> bool) -> &[Token<'text>];
    fn strip_prefix_word(&self, word: &str) -> Option<&[Token<'text>]>;
}

impl<'text> TokenSlice<'text> for [Token<'text>] {
    fn trim_start_matches(&self, predicate: impl Fn(&Token<'text>) -> bool) -> &[Token<'text>] {
        &self[self.iter().take_while(|token| predicate(token)).count()..]
    }

    fn strip_prefix_word(&self, word: &str) -> Option<&[Token<'text>]> {
        self.split_first().filter(|(first, _)| first.is_word(word)).map(|(_, rest)| rest)
    }
}

fn address(tokens: &[Token<'_>], grouped: bool) -> Option<(Address, usize)> {
    let first = tokens.first()?;
    if verse_word(first) {
        let (verse, after) = explicit_verse_number(tokens, 1)?;
        let pending_chapter = tokens
            .get(after)
            .filter(|next| chapter_word(next))
            .and_then(|_| chapter_number(tokens, after + 1, grouped));
        let (chapter, after) =
            pending_chapter.map_or((None, after), |(number, end)| (Some(number), end));
        return Some((verse_range(tokens, verse, after, chapter), after));
    }

    let explicit = chapter_word(first);
    let (chapter, after_chapter) = chapter_number(tokens, usize::from(explicit), grouped)?;
    let rest = &tokens[after_chapter..];
    let lead = lead_len(rest);
    let verse_marker = rest.get(lead).is_some_and(verse_separator).then_some(lead);
    let colon = rest
        .first()
        .is_some_and(|token| token.kind == Kind::Colon || token.is_word("colon"));
    if colon || verse_marker.is_some() {
        let after_marker = after_chapter + if colon { 1 } else { verse_marker? + 1 };
        let skip = tokens[after_marker..]
            .iter()
            .take_while(|token| ignore_intro(token))
            .count();
        if let Some((verse, after_verse)) = explicit_verse_number(tokens, after_marker + skip) {
            // "Mark 6:30 on Wednesday" is a time.
            let time = verse % 15 == 0 && time_talk(tokens, after_verse);
            if colon && (time || tokens.get(after_verse).is_some_and(quantity_word)) {
                return None;
            }
            return Some((
                verse_range(tokens, verse, after_verse, Some(chapter)),
                after_verse,
            ));
        }
        return (after_marker + skip == tokens.len()).then_some((
            Address::Chapter {
                number: chapter,
                awaiting_verse: true,
                at_end: true,
                paused: true,
                talk: Talk::No,
            },
            after_marker,
        ));
    }
    if !explicit {
        // "Ephesians six, ten to eighteen" puts a comma where a colon goes.
        let comma = tokens
            .get(after_chapter)
            .is_some_and(|token| token.kind == Kind::Comma);
        let verse_at = after_chapter + usize::from(comma);
        let spoken_digits = tokens
            .get(verse_at + 1)
            .is_some_and(|token| token.is_word("oh"));
        let verse = if spoken_digits {
            grouped_hundreds(tokens, verse_at)
        } else {
            consume_number_at(tokens, verse_at)
        };
        if let Some((verse, after_verse)) = verse {
            // "Job 3 11 men", "Acts 2 4 of them" and "Mark 3 4 5" are
            // counting, not a verse.
            // "Mark 10 30 on Sunday" is a time, like the colon form.
            if tokens
                .get(after_verse)
                .is_some_and(|token| {
                    quantity_word(token) || token.is_word("of") || token.is_number()
                })
                || (verse % 15 == 0 && time_talk(tokens, after_verse))
            {
                return None;
            }
            let address = verse_range(tokens, verse, after_verse, Some(chapter));
            // After a comma the number has to look like a verse: "Psalm 23,
            // one of my favourites" is still Psalm 23.
            // "Jeremiah 29, 11 for us" and "Romans 10, 9 please" close the same way.
            let verse_like = matches!(address, Address::Verse { end: Some(_), .. })
                || !tokens
                    .get(after_verse)
                    .is_some_and(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
                || tokens[after_verse..]
                    .iter()
                    .enumerate()
                    .all(|(at, token)| closing_word(token) || at == 0 && token.is_word("for"))
                // "Acts 17, 11 describes the Bereans": a verb opens the sentence about the verse.
                || matches!(tokens.get(after_verse).map(|token| token.kind),
                    Some(Kind::Word(word)) if NOT_PLURALS.contains(&word) || among(word, &["is", "was", "has"]));
            if !comma || verse_like {
                return Some((address, after_verse));
            }
        }
    }
    if rest.first().is_some_and(quantity_word) {
        return None;
    }
    // "Psalm 91 together" and "Jonah chapter two this morning" end the
    // reference as surely as a full stop does.
    let at_end = rest.iter().all(closing_word);
    Some((
        Address::Chapter {
            number: chapter,
            awaiting_verse: false,
            at_end,
            paused: rest.first().is_some_and(|token| matches!(token.kind, Kind::Comma | Kind::Stop)),
            talk: chapter_talk(rest),
        },
        after_chapter,
    ))
}

/// Words after a chapter number that talk about the chapter rather than count something:
/// "Job 38 is where God answers", "Acts 2 shows us", "Matthew 6 we go read" and "Revelation
/// 21, a new heaven" plainly. Any other clause is loose talk: "Romans 9 wrestles with", "John
/// 17 Jesus prays". A count, a time or a range is not talk: "Ruth 2 cars", "Mark 10 out of 10"
/// is loose, and the caller asks more of a book that is also a name or a word.
fn chapter_talk(rest: &[Token<'_>]) -> Talk {
    let word = |at: usize| match rest.get(at).map(|token| token.kind) {
        Some(Kind::Word(word)) => Some(word),
        _ => None,
    };
    // A verb, then what it does to the chapter: "is where", "tells us", "has the".
    let verb = |word: &str| {
        among(word, &["is", "was", "has", "had"])
            || NOT_PLURALS.iter().any(|verb| word.eq_ignore_ascii_case(verb))
            || word.len() > 3 && word.ends_with('s') && !word.ends_with("ss")
    };
    let object = |word: &str| {
        among(word, &[
            "the", "a", "an", "us", "me", "him", "her", "them", "you", "how", "what", "where",
            "why", "when", "that", "about", "all", "one", "my", "our", "his", "called",
        ])
    };
    // "Luke 15 has three lost things", but not "has 3 kids".
    let things = |at: usize| {
        consume_number_at(rest, at).is_some_and(|(_, after)| {
            !rest.get(after).is_some_and(|next| quantity_word(next) || next.is_word("of"))
        })
    };
    // "Revelation 21, a new heaven": a comma, then what the chapter is.
    if rest.first().is_some_and(|token| token.kind == Kind::Comma) {
        let phrase = word(1).is_some_and(|det| among(det, &["a", "an", "the", "all", "my", "our"]));
        return if phrase { Talk::Clear } else { Talk::No };
    }
    let Some(first) = word(0) else {
        return Talk::No;
    };
    // A known verb may go on with "with", and one that tells with "of": "Job 1 opens with a
    // scene", "Acts 9 tells of Saul". "Ruth 2 cars with" and "Mark 4 is of no use" can't.
    let tells = NOT_PLURALS.iter().any(|verb| first.eq_ignore_ascii_case(verb));
    let known = tells || among(first, &["is", "was", "has", "had"]);
    // "we go read", "we see": someone reading the chapter, where "Mark 2 we said" is not.
    let reading = |at: usize| {
        word(at).is_some_and(|word| {
            among(word, &["read", "see", "learn", "find", "hear", "study", "look", "meet"])
        })
    };
    // "we go read", "we will see", "we dey read" (Ghana).
    let going = word(1).is_some_and(|go| among(go, &["go", "will", "can", "shall", "dey"]));
    let reader = among(first, &["we", "you", "i", "he", "she", "they"]);
    if verb(first) && (word(1).is_some_and(object) || known && things(1))
        || known && word(1).is_some_and(|next| next.eq_ignore_ascii_case("with"))
        || tells && word(1).is_some_and(|next| next.eq_ignore_ascii_case("of"))
        || reader && (reading(1) || going && reading(2))
    {
        return Talk::Clear;
    }
    // Any other clause that opens on a verb or a joining word: "Romans 9 wrestles with",
    // "Genesis 1 opened", "Psalm 51 after Nathan came", "John 17 Jesus prays". A noun
    // ("Genesis 2 hall is booked"), a count, a time or another number is not talk.
    let clause = verb(first)
        || first.len() > 4 && first.ends_with("ed")
        || among(first, &[
            "about", "where", "which", "after", "before", "to", "as", "when", "while", "in",
            "for", "because", "during", "from", "at", "by", "with", "through", "into", "can",
            "will", "should", "must", "may", "might", "we", "you", "they", "he", "she", "it",
        ])
        || first.starts_with(char::is_uppercase)
            && first != "I"
            && word(1).is_some_and(|next| next.starts_with(char::is_lowercase) && verb(next));
    let counts = quantity_word(&rest[0])
        || time_talk(rest, 0)
        || rest.get(1).is_some_and(Token::is_number);
    if clause && !counts { Talk::Loose } else { Talk::No }
}

/// Words that may close a reference as a full stop would: "together", "with me", "please".
fn closing_word(token: &Token<'_>) -> bool {
    ignore_intro(token)
        || token.is_any(ADDRESS_WORDS)
        || token.is_any(&[
            "together", "please", "today", "tonight", "now", "right", "this", "morning",
            "evening", "afternoon", "with", "me", "us", "everyone", "everybody",
        ])
}

pub(super) fn parse_address(tokens: &[Token<'_>], grouped: bool) -> Option<Address> {
    address(tokens, grouped).map(|(parsed, _)| parsed)
}

pub(super) fn parse_book_tail(tokens: &[Token<'_>], grouped: bool) -> Option<Address> {
    parse_book_tail_doubt(tokens, grouped, false).map(|(parsed, _)| parsed)
}

/// [`parse_book_tail`], and whether a fix after the address could not be trusted.
pub(super) fn parse_book_tail_doubt(
    tokens: &[Token<'_>],
    grouped: bool,
    last: bool,
) -> Option<(Address, bool)> {
    let mut tail = tokens.trim_start_matches(ignore_intro);
    if tail.is_empty() || (tail.len() == 1 && chapter_word(&tail[0])) {
        return Some((Address::Book, false));
    }
    if tail
        .first()
        .is_some_and(|token| token.is_any(&["let's", "let’s"]))
    {
        if let Some(index) = tail.iter().take(5).position(chapter_word) {
            tail = &tail[index..];
        }
    }
    parse_tail_doubt(tail, (grouped, last))
}

pub(super) fn parse_tail(tokens: &[Token<'_>], grouped: bool) -> Option<Address> {
    parse_tail_doubt(tokens, (grouped, false)).map(|(parsed, _)| parsed)
}

/// [`parse_tail`], and whether a fix after the address could not be trusted.
pub(super) fn parse_tail_doubt(
    tokens: &[Token<'_>],
    (grouped, last): (bool, bool),
) -> Option<(Address, bool)> {
    let (parsed, after) = address(tokens, grouped)?;
    let (parsed, doubt) = corrected(tokens, parsed, after, (grouped, last));
    Some((parsed, doubt || counts_chapters(tokens)))
}

/// "Matthew 5, 6 and 7 is the sermon on the mount" may count three chapters in a row, so the
/// verses read from it are only a guess. "Matthew 5, 6 to 7" and "Matthew 5, 8 and 9" are verses.
fn counts_chapters(tokens: &[Token<'_>]) -> bool {
    let next = |from: usize| {
        let joined = |token: &&Token<'_>| token.kind == Kind::Comma || token.is_word("and");
        let gap = tokens.get(from..).map_or(0, |rest| rest.iter().take_while(joined).count());
        consume_number_at(tokens, from + gap).filter(|_| gap > 0)
    };
    consume_number_at(tokens, 0).is_some_and(|(first, end)| {
        tokens.get(end).is_some_and(|token| token.kind == Kind::Comma)
            && next(end).is_some_and(|(second, end)| {
                second == first + 1 && next(end).is_some_and(|(third, _)| third == second + 1)
            })
    })
}

/// "Romans 8:28, um, verse 38": the verse said after a pause or a filler with no "and", for
/// the same chapter. Nothing may follow it but pauses, fillers and address words.
pub(super) fn verse_after_pause(tail: &[Token<'_>], grouped: bool) -> Option<i32> {
    let (Address::Verse { first, end, .. }, after) = address(tail, grouped)? else {
        return None;
    };
    let rest = &tail[after..];
    let (run, _) = soft_run(rest, 0);
    let rest = &rest[run..];
    let (verse, next) = rest
        .first()
        .filter(|token| verse_word(token))
        .and_then(|_| explicit_verse_number(rest, 1))?;
    let ends = rest[next..].iter().all(|token| pause(token) || soft_word(token));
    (run > 0 && ends && !(first..=end.unwrap_or(first)).contains(&verse)).then_some(verse)
}

/// "verse 2 people were healed" and "verse 3 again" are talk, not a verse.
pub(super) fn verse_talk(tokens: &[Token<'_>]) -> bool {
    let Some((_, after)) = tokens.first().filter(|token| verse_word(token)).and_then(|_| {
        explicit_verse_number(tokens, 1)
    }) else {
        return false;
    };
    tokens
        .get(after)
        .is_some_and(|tail| quantity_word(tail) || tail.is_any(&["of", "again"]))
}

/// Said after "Book C V" these end in "s" but are not nouns. "John 3 16 says"
/// is a verse, and "Matthew 25 10 virgins" is a count.
const NOT_PLURALS: &[&str] = &[
    "says", "tells", "reads", "teaches", "declares", "reminds", "promises", "states", "shows",
    "gives", "speaks", "reveals", "calls", "commands", "warns", "assures", "proclaims", "goes",
    "means", "begins", "continues", "comes", "makes", "works", "ends", "starts", "instructs",
    "urges", "offers", "holds", "brings", "keeps", "takes", "does", "always", "sometimes",
    "perhaps", "its", "yes", "opens", "closes", "describes", "explains",
];

/// "Matthew 25 10 virgins" and "Matthew 14 5 loaves": two bare numbers and a
/// lowercase plural noun. A verb or a name ("says", "Moses", "Jesus") is not one.
fn plural_noun(word: &str) -> bool {
    word.starts_with(char::is_lowercase)
        && (matches!(word, "sheep" | "fish" | "oxen")
            || word.len() > 3
                && word.ends_with('s')
                && !["ss", "us", "is", "as", "os"].iter().any(|end| word.ends_with(end))
                && !NOT_PLURALS.contains(&word))
}

/// Whether a plural noun follows the chapter number at the start of `tail`: "Romans 2 letters".
pub(super) fn plural_after_number(tail: &[Token<'_>]) -> bool {
    let at = usize::from(tail.first().is_some_and(chapter_word));
    consume_number_at(tail, at).is_some_and(|(_, after)| {
        matches!(tail.get(after).map(|token| token.kind), Some(Kind::Word(word)) if plural_noun(word))
    })
}

/// Whether `tokens` open with "C V" said with no colon, comma or "verse", and
/// a plural noun right after it. That is a count more often than a verse.
pub(super) fn counts_plural(tokens: &[Token<'_>]) -> bool {
    let Some((_, after_chapter)) = consume_number_at(tokens, 0) else {
        return false;
    };
    let Some((_, after_verse)) = consume_number_at(tokens, after_chapter) else {
        return false;
    };
    let noun = tokens.get(after_verse).map(|token| token.kind);
    matches!(noun, Some(Kind::Word(word)) if plural_noun(word))
}

/// A range lead at the start of `tokens`: "to", "through to", "till", "until",
/// "down to", "up to", "on to" or "all the way to", then an optional "the end of" and
/// "verse" or "verses". Gives the tokens it takes and whether "verse" was said, but only
/// when a number follows, so "to chapter 5" is left alone.
pub(super) fn range_lead(tokens: &[Token<'_>]) -> Option<(usize, bool)> {
    let word_at = |at: usize, words: &[&str]| tokens.get(at).is_some_and(|t| t.is_any(words));
    // "all the way to" and "all the way down to"
    let way = if word_at(0, &["all"]) && word_at(1, &["the"]) && word_at(2, &["way"]) {
        3 + usize::from(word_at(3, &["up", "down"]))
    } else {
        0
    };
    let first = tokens.get(way)?;
    let mut next = if first.is_any(&["to", "through", "thru", "till", "until"]) {
        way + 1 + usize::from(first.is_any(&["through", "thru"]) && word_at(way + 1, &["to"]))
    } else if way == 0 && first.is_any(&["up", "down", "on"]) && word_at(1, &["to"]) {
        2
    } else {
        return None;
    };
    // "to the end of verse 18"
    if word_at(next, &["the"]) && word_at(next + 1, &["end"]) && word_at(next + 2, &["of"]) {
        next += 3;
    }
    let said_verse = tokens.get(next).is_some_and(verse_word);
    next += usize::from(said_verse);
    tokens.get(next).is_some_and(Token::is_number).then_some((next, said_verse))
}

pub(super) fn bare_verse(tokens: &[Token<'_>], allow_prose: bool) -> Option<Address> {
    let read_number = if allow_prose {
        explicit_verse_number
    } else {
        consume_number_at
    };
    let (first, after) = read_number(tokens, 0)?;
    let result = verse_range(tokens, first, after, None);
    let tail = tokens.get(after);
    let bounded = matches!(tail.map(|token| token.kind), None | Some(Kind::Comma | Kind::Stop));
    let range = matches!(
        result,
        Address::Verse { end: Some(_), .. }
    ) || matches!(result, Address::Verse { also, .. } if !also.is_empty()
    );
    (range
        || bounded
        || (allow_prose && !tail.is_some_and(|token| quantity_word(token) || token.is_word("of"))))
        .then_some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_phrase_after_a_bare_clause_or_two_opens_a_deferral() {
        for said in [
            "next sunday, turn to",
            "brothers and sisters, next sunday, turn to",
            "so, tomorrow, turn to",
            "church, not today, turn to",
            "tomorrow at the youth service, turn to",
            "on sunday evening, turn to",
            "in two weeks, turn to",
            "later this evening, turn to",
        ] {
            assert!(opens_deferred(said), "{said}");
        }
        for said in [
            "not today, satan, turn to",
            "please don't be late next sunday, turn to",
            "when i was a boy we said next week, turn to",
            "turn to",
        ] {
            assert!(!opens_deferred(said), "{said}");
        }
    }

    #[test]
    fn it_is_not_is_a_refusal_unless_only_or_about_follows() {
        for said in ["it's not the verse i want", "it is not in the hymnal", "it's not for today"] {
            let words = clause_words(said);
            assert!(says_no_after(&words, true), "{said}");
        }
        for said in ["it's not only about love", "it is not just about love"] {
            let words = clause_words(said);
            assert!(!says_no_after(&words, true), "{said}");
        }
    }

    #[test]
    fn an_after_the_noun_phrase_defers_the_item() {
        for said in ["after the service", "after the sermon", "later in the service"] {
            let words = clause_words(said);
            assert!(defers_item(&words, true, false), "{said}");
        }
        assert!(!defers_item(&clause_words("i can face tomorrow"), true, false));
    }

    #[test]
    fn a_service_part_a_calendar_day_or_an_event_defers() {
        for said in [
            "after the sermon", "after our offering", "after my message", "this wednesday",
            "in a fortnight", "in two weeks", "on christmas eve", "on good friday", "at easter",
            "in december", "at the youth service", "at bible study", "during the carol service",
            "next sabbath", "on sabbath", "we will sing it next sabbath", "not this sabbath",
        ] {
            assert!(defers(&clause_words(said)).is_some(), "{said}");
        }
        for said in [
            "this morning", "now", "at this time", "before we pray", "before we go",
            "after the flesh", "after the order of melchisedec", "in three days", "this sunday",
            "this sabbath", "preached to them the next sabbath", "on the sabbath day",
        ] {
            assert!(defers(&clause_words(said)).is_none(), "{said}");
        }
    }

    #[test]
    fn a_feast_or_service_defers_only_after_a_time_word_and_not_with_this() {
        for said in ["on good friday", "at the youth service", "for christmas", "in december"] {
            assert!(defers(&clause_words(said)).is_some(), "{said}");
        }
        for said in ["on this good friday", "welcome to the youth service", "this easter"] {
            assert!(defers(&clause_words(said)).is_none(), "{said}");
        }
        for said in ["after the sermon, ", "after our offering, "] {
            assert!(opens_deferred(said), "{said}");
        }
        for said in ["after the prayer, turn to", "after the reading, let us"] {
            assert!(opens_deferred(said), "{said}");
        }
    }

    #[test]
    fn after_a_communion_or_a_benediction_defers_and_not_with_a_time_defers() {
        for said in [
            "after the communion", "after the lord's supper", "after the benediction",
            "not this morning", "not tonight", "not this sunday", "not this week", "not this time",
        ] {
            assert!(defers(&clause_words(said)).is_some(), "{said}");
        }
        for said in ["not this one", "not this verse"] {
            assert!(defers(&clause_words(said)).is_none(), "{said}");
        }
    }

    #[test]
    fn a_fragment_ending_on_a_bare_speaker_word_trails_off() {
        for said in ["John 3:16, we", "John 3:16, we're", "John 3:16, I'm", "John 3:16, they're",
            "John 3:16, we'll", "John 3:16, I'll", "John 3:16, I"]
        {
            assert!(trails_off(&tokenize(said)), "{said}");
        }
        for said in ["John 3:16, I'm so glad", "John 3:16, all of it", "John 3:16, read it"] {
            assert!(!trails_off(&tokenize(said)), "{said}");
        }
    }

    #[test]
    fn a_speaker_with_nt_after_an_item_refuses_only_at_the_start_of_the_clause() {
        for said in [
            "we don't read it today", "we won't sing it", "i'm not reading it",
            "we don't sing it this week",
        ] {
            assert!(negates_after(&format!(", {said}")), "{said}");
        }
        for said in [
            "we don't deserve it", "i can't do it on my own", "i don't care what the doctor said",
            "i don't know about you, but", "it is not something we have seen",
        ] {
            assert!(!negates_after(&format!(", {said}")), "{said}");
        }
    }

    #[test]
    fn a_fragment_ends_on_and_or_trails_off_with_any_apostrophe() {
        assert!(ends_on("John 3:16, And", "and"));
        assert!(!ends_on("John 3:16, and so", "and"));
        for said in ["John 3:16, they're not", "John 3:16, we\u{2019}re not", "John 3:16, and"] {
            assert!(trails_off(&tokenize(said)), "{said}");
        }
    }

    #[test]
    fn a_not_after_an_item_refuses_it_only_with_a_time_a_speaker_a_call_or_its_role() {
        for said in [
            "it is not our text today", "it's not the verse i want", "this is not the reading",
            "it is not in the new hymnal", "is not our text today", "we are not reading it today",
            "we're not going to read it", "not today", "will not be sung", "is not",
        ] {
            assert!(negates_after(said), "{said}");
            assert!(negates_after(&format!(", {said}")), ", {said}");
        }
        for said in [
            "it is not by might", "it's not you who chose me", "this is not of yourselves",
            "this is not the end", "it is not a long verse", "e no easy o",
            "it's not hard to find",
        ] {
            assert!(!negates_after(said), "{said}");
            assert!(!negates_after(&format!(", {said}")), ", {said}");
        }
    }

    #[test]
    fn the_words_after_a_reference_are_read_past_every_form_of_it() {
        for said in [
            " verse 16 is not our text today", " 3 verse 16, not today",
            " chapter 3 verse 16, not today",
            " 3 v 16, not today", " three sixteen, not today", " 28 to 30 is not our text today",
            " 3:16 and 17 is not our text today", " three sixteen we will read later",
        ] {
            assert!(negates_after(said), "{said}");
        }
        assert!(!negates_after(" 3 verse 16, it's not by might"));
    }

    #[test]
    fn an_address_word_is_no_name_told_off_in_either_order() {
        for word in ["church", "brethren", "saints", "family", "everybody", "beloved", "brother"] {
            assert!(opens_deferred(&format!("not today, {word}, turn to")), "{word}");
            assert!(opens_deferred(&format!("{word}, not today, turn to")), "{word}");
        }
        assert!(!opens_deferred("not today, satan, turn to"));
    }

    #[test]
    fn a_fragment_ending_on_not_or_and_after_an_item_is_held_like_a_comma() {
        for said in [
            "John 3:16, not", "Hymn 300, and", "Hymn 72, not", "John 3:16, we're not",
            "John three sixteen, not",
        ] {
            assert!(trails_off(&tokenize(said)), "{said}");
        }
        for said in ["Isaiah 41:10, fear not", "John 3:16, it is well"] {
            assert!(!trails_off(&tokenize(said)), "{said}");
        }
    }

    fn range_of(said: &str) -> Option<(Option<i32>, i32, Option<i32>)> {
        match parse_address(&tokenize(said), false)? {
            Address::Verse { chapter, first, end, .. } => Some((chapter, first, end)),
            _ => None,
        }
    }

    #[test]
    fn a_range_may_run_to_the_end_of_a_verse_or_all_the_way_to_it() {
        for (said, want) in [
            ("16 from verse 15 to the end of verse 18", (16, 15, 18)),
            ("2 from verse 8 until verse 14", (2, 8, 14)),
            ("91 verse 1 down to the end of verse 6", (91, 1, 6)),
            ("1 verse 1 all the way to verse 14", (1, 1, 14)),
            ("8:31 all the way down to 39", (8, 31, 39)),
        ] {
            let (chapter, first, end) = want;
            assert_eq!(range_of(said), Some((Some(chapter), first, Some(end))), "{said}");
        }
        // "the end of the chapter" names no verse.
        assert_eq!(range_of("3:16 to the end of the chapter"), Some((Some(3), 16, None)));
    }

    #[test]
    fn a_comma_verse_may_close_with_for_us_or_please() {
        for said in ["29, 11 for us", "10, 9 please", "46, 10 with me", "41, 10 this morning"] {
            assert!(range_of(said).is_some_and(|(_, first, _)| first > 1), "{said}");
        }
        for said in [
            "14, 6 chairs are missing",
            "12, 5 pm for the rehearsal",
            "23, 4 for the ushers",
        ] {
            assert_eq!(range_of(said), None, "{said}");
        }
    }

    #[test]
    fn a_list_may_name_its_next_chapter_in_words() {
        for said in [
            "9:6, and chapter 53 verse 3",
            "5:8 and also chapter 53 verse 3",
            "1:1, then chapter 53 verse 3",
        ] {
            let Some(Address::Verse { also, .. }) = parse_address(&tokenize(said), false) else {
                panic!("{said}");
            };
            assert_eq!(also.len(), 1, "{said}");
        }
        let said = "3:16, and chapter 2 of the study guide";
        let Some(Address::Verse { also, .. }) = parse_address(&tokenize(said), false) else {
            panic!("{said}");
        };
        assert!(also.is_empty());
    }
}
