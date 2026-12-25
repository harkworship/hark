//! Words that keep an item for later or ask the room to wait: "hold on", "not yet".

use super::later::told_past;
use super::refusals::leads_refusal;
use super::room::address_len;
use super::tokens::{is_filler, Kind, Token};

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
    let first = tokens.iter().position(is_said)?;
    let lead = lead_in(tokens, first);
    let (said, rest) = (&tokens[first..lead], &tokens[lead..]);
    let Some(head) = rest.first() else {
        return said
            .iter()
            .any(|token| token.is_any(&["no", "nope", "nah"]))
            .then_some(PutOff::No);
    };
    if names_an_item_instead(head, rest) || names_an_item_after_instead(rest) {
        return Some(PutOff::Instead);
    }
    if waits(tokens) {
        return Some(PutOff::Wait);
    }
    let is = |at: usize, words: &[&str]| rest.get(at).is_some_and(|token| token.is_any(words));
    if head.is_word("not") {
        if is(1, &["yet", "now", "today"]) {
            return Some(PutOff::Wait);
        }
        if is(1, &["that", "this"]) && is(2, &["one"]) {
            return Some(PutOff::No);
        }
    }
    // "Later, we'll hear from the youth" is about the youth, and "later on we will pray" about
    // the prayer. Only a "later" about the item puts it off.
    let later = head.is_word("later") && !later_other_talk(rest);
    later.then_some(PutOff::Wait)
}

/// Whether `token` is something said, and no comma, stop or dash.
fn is_said(token: &Token<'_>) -> bool {
    !matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash)
}

fn capital_word(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(word) if word.starts_with(char::is_uppercase))
}

/// Where the words that lead into a put-off end. They are the ones a refusal or a correction
/// leads with, a filler, or an address: "Abeg wait", "Brethren, wait", "Ah, wait", "Pastor, wait".
fn lead_in(tokens: &[Token<'_>], first: usize) -> usize {
    let mut lead = first;
    while let Some(token) = tokens.get(lead) {
        let run = address_len(tokens, lead);
        let lone = !token.is_word("wait") && leads_refusal(token, tokens.get(lead + 1));
        let filler = matches!(token.kind, Kind::Word(word) if is_filler(word))
            || token.is_any(&["oh", "okay", "ok", "nope", "lord"]);
        if run > 0 {
            lead += run;
        } else if !is_said(token) || lone || filler {
            lead += 1;
        } else {
            break;
        }
    }
    lead
}

/// "Hosanna instead", "Instead, hymn 200", "Romans 8:28 instead" name another item, where "God
/// chose David instead" and "instead of fear" are the sermon. A lone "instead" holds.
fn names_an_item_instead(head: &Token<'_>, rest: &[Token<'_>]) -> bool {
    let opens = head.is_word("instead") && !rest.get(1).is_some_and(|of| of.is_word("of"));
    let closes = || {
        let last = rest.iter().rfind(|token| is_said(token));
        last.is_some_and(|last| last.is_word("instead"))
    };
    if !opens && !closes() {
        return false;
    }
    let item = || {
        rest.iter().filter(|token| {
            matches!(
                token.kind,
                Kind::Word(_) | Kind::Number(_) | Kind::Ordinal(_)
            ) && !token.is_word("instead")
        })
    };
    let small = |token: &Token<'_>| token.is_any(ITEM_WORDS);
    let capital = |token: &Token<'_>| token.is_number() || capital_word(token);
    let alone = item().next().is_none();
    let titled = item().all(|token| small(token) || capital(token))
        && item().any(|token| capital(token) && !small(token));
    if alone || titled {
        return true;
    }
    // "We'll do hosanna instead" and "way maker instead" name an item in few words, where a
    // story ("God chose David instead", "he gave 1 son instead") tells of someone.
    let spoken: Vec<&str> = item()
        .filter_map(|token| match token.kind {
            Kind::Word(word) => Some(word),
            _ => None,
        })
        .collect();
    let lowered: Vec<String> = spoken.iter().map(|word| word.to_lowercase()).collect();
    let lowered: Vec<&str> = lowered.iter().map(String::as_str).collect();
    let subject = head.is_any(&[
        "i", "we", "we'll", "we’ll", "it", "this", "that", "one", "next", "make",
    ]) || head.is_word("instead")
        || small(head);
    // An all-capital title returned above, so "Instead, God made a way" is a sentence.
    let opens_capital = |word: &&str| word.starts_with(char::is_uppercase);
    let story = told_past(&lowered)
        || !subject && capital_word(head)
        || head.is_word("instead") && spoken.len() > 1 && spoken.first().is_some_and(opens_capital);
    // Without a call or an item word to lead it, a bare lowercase name is a title or two
    // ("hosanna instead", "way maker instead"); "love your enemies instead" is the sermon.
    let bare = !subject && spoken.len() > 2;
    let words = rest
        .iter()
        .filter(|token| matches!(token.kind, Kind::Word(_)))
        .count();
    words <= 6 && !story && !bare
}

/// "Maybe later, instead Blessed Assurance": the item after "instead" is the one named.
fn names_an_item_after_instead(rest: &[Token<'_>]) -> bool {
    let instead = rest
        .iter()
        .skip(1)
        .position(|token| token.is_word("instead"));
    let named = instead.and_then(|at| {
        rest[at + 2..]
            .iter()
            .find(|token| matches!(token.kind, Kind::Word(_) | Kind::Number(_)))
    });
    named.is_some_and(|token| token.is_number() || capital_word(token))
}

/// Small words that may stand in a title or around an item ("Hymn 45", "Let's sing It Is Well").
const ITEM_WORDS: &[&str] = &[
    "of", "the", "a", "and", "in", "to", "for", "hymn", "number", "verse", "chapter", "let",
    "let's", "let’s", "us", "sing", "do", "play",
];

/// Words that may stand before a put-off said at the head of a fragment.
const LEADS: &[&str] = &[
    "please", "kindly", "just", "okay", "ok", "so", "um", "uh", "oh", "and", "but", "now",
    "alright", "right", "church", "brethren", "let's", "let’s", "let", "us", "we'll", "we’ll",
    "ehen", "can", "could", "give", "me", "a", "one", "few", "small", "little", "some", "more",
    "wait", "hold", "on",
];

/// Words a "wait", "hold" or "hang" may be followed by when it asks for time.
const ASKS: &[&str] = &[
    "on", "upon", "for", "it", "that", "up", "tight", "off", "please", "a", "there", "everyone",
    "church", "till", "until", "small", "little", "bit", "first", "wait", "hold", "now", "here",
    "one", "and", "as", "make", "am", "ẹ", "ẹ́", "ẹ̀", "e", "o",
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
fn waits(tokens: &[Token<'_>]) -> bool {
    if stops_midway(tokens) {
        return true;
    }
    let words = FirstWords::new(tokens);
    let first_free = words.first_free();
    (0..words.count).any(|k| words.holds(k, first_free))
        || (0..words.count).any(|k| words.holds_in_a_phrase(k, first_free))
}

fn is_spoken(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(_))
}

/// Whether the fragment ends on "give", "let me", "bear with" or a lone "first", which have more
/// to come.
fn stops_midway(tokens: &[Token<'_>]) -> bool {
    let words = || tokens.iter().filter(|token| is_spoken(token));
    let mut back = words().rev();
    let (Some(last), before, more) = (back.next(), back.next(), back.next()) else {
        return false;
    };
    let follows = |word: &str| before.is_some_and(|before| before.is_word(word));
    last.is_word("give") && words().all(|token| token.is_any(LEADS))
        || last.is_word("first") && (before.is_none() || more.is_none() && follows("let"))
        || last.is_word("me") && follows("let")
        || last.is_word("with") && follows("bear")
}

/// The first eight words of a fragment, by their place among the words. Marks and numbers are
/// left out of the count.
struct FirstWords<'a, 'text> {
    tokens: &'a [Token<'text>],
    at: [usize; 8],
    count: usize,
    /// How many words the whole fragment has.
    total: usize,
}

impl<'a, 'text> FirstWords<'a, 'text> {
    fn new(tokens: &'a [Token<'text>]) -> Self {
        let (mut at, mut total) = ([0; 8], 0);
        for (index, _) in tokens
            .iter()
            .enumerate()
            .filter(|(_, token)| is_spoken(token))
        {
            if let Some(place) = at.get_mut(total) {
                *place = index;
            }
            total += 1;
        }
        Self {
            tokens,
            at,
            count: total.min(at.len()),
            total,
        }
    }

    fn is(&self, k: usize, words: &[&str]) -> bool {
        k < self.count && self.tokens[self.at[k]].is_any(words)
    }

    /// Whether the word before word `k` is one of `words`.
    fn follows(&self, k: usize, words: &[&str]) -> bool {
        k > 0 && self.is(k - 1, words)
    }

    /// Whether the last two words before word `k` are one of `first`, then one of `second`.
    fn follows_two(&self, k: usize, first: &[&str], second: &[&str]) -> bool {
        k > 1 && self.is(k - 2, first) && self.is(k - 1, second)
    }

    /// The token right after word `k`: a word, a number or a mark.
    fn next(&self, k: usize) -> Option<&'a Token<'text>> {
        self.tokens.get(self.at[k] + 1)
    }

    /// The first word that does more than lead in.
    fn first_free(&self) -> usize {
        let lead = |k: usize| {
            self.is(k, LEADS)
                || self.is(k, &["we"]) && self.is(k + 1, &["will"])
                || self.is(k, &["will"]) && self.follows(k, &["we"])
        };
        (0..self.count).find(|&k| !lead(k)).unwrap_or(self.count)
    }

    /// Whether word `k` alone holds the item: "wait", "stop", "a minute", "not yet".
    fn holds(&self, k: usize, first_free: usize) -> bool {
        let this = &self.tokens[self.at[k]];
        let ends = k + 1 == self.total;
        if this.is_any(&["wait", "hold", "hang", "dúró", "duro"]) {
            self.asks_to_wait(k)
        } else if this.is_word("stop") {
            k <= first_free && self.asks_to_stop(k)
        } else if this.is_any(&["minute", "minutes", "moment", "second", "seconds", "sec"]) {
            self.asks_for_a_moment(k)
        } else if this.is_word("later") {
            ends && self.total <= 5
                || k <= first_free && !later_other_talk(&self.tokens[self.at[k]..])
        } else if this.is_word("yet") {
            // "Don't put it up yet" holds; "God is not finished with you yet" is the sermon.
            ends && !(0..k).any(|j| self.is(j, SERMON_YET)) || self.follows(k, &["not"])
        } else if this.is_any(&["patience", "patient"]) {
            // "Love is patient" is the sermon; "be patient, church" and "patient with me" ask.
            self.is(k + 1, &["with"]) && self.is(k + 2, &["me", "us"])
                || self.total == self.count
                    && (0..self.count).all(|j| j == k || self.is(j, PATIENT_OK))
        } else if this.is_word("chill") {
            k <= first_free || self.follows_two(k, &["make"], &["una", "we"])
        } else {
            self.total <= 3
                && (this.is_any(&["pause", "easy"])
                    || this.is_word("slow") && self.is(k + 1, &["down"]))
        }
    }

    /// Whether the "wait", "hold" or "hang" at `k` asks for time. "We wait for the blessed hope"
    /// says what we do, and "to wait in Jerusalem", "Hold your neighbour's hand" and "Hang your
    /// burdens" are not asking for it either.
    fn asks_to_wait(&self, k: usize) -> bool {
        const WHO: &[&str] = &["we", "they", "he", "she", "i", "you"];
        const HELPERS: &[&str] = &[
            "could", "can", "shall", "should", "may", "make", "let", "will", "would", "do", "did",
        ];
        let narrates = k > 1
            && self.is(k - 1, &["said", "says"])
            && !self.is(k - 2, &["i", "we", "you"])
            && !self.is(k - 2, PASSES_ON);
        // "We must wait" asks the room for time; "you must wait for your season" preaches.
        let must = self.follows_two(k, &WHO[1..], &["must"]);
        let forbids = self.follows(k, &["don't", "don’t", "never"])
            && self.at[k - 1] + 1 == self.at[k]
            && k + 1 < self.total;
        let tells = self.follows(k, WHO) && !(k > 1 && self.is(k - 2, HELPERS));
        if narrates || must || forbids || tells {
            return false;
        }
        let up_your = self.is(k + 1, &["up"]) && self.is(k + 2, &["your"]);
        let plain = self.next(k).is_none_or(|next| !is_spoken(next));
        let horses = self.is(k + 1, &["your"]) && self.is(k + 2, &["horses"]);
        !up_your
            && (plain || horses || self.is(k + 1, ASKS) || self.is(k + 1, &["patiently", "fast"]))
    }

    /// Whether the "stop" at `k` is said to the booth. "Stop! God so loved the world", "stop and
    /// think" and "stop worrying" are the sermon.
    fn asks_to_stop(&self, k: usize) -> bool {
        let next = self.next(k);
        let exclaimed = next.is_some_and(|mark| mark.kind == Kind::Stop)
            && self
                .tokens
                .get(self.at[k] + 2)
                .is_some_and(|word| capital_word(word) && !word.is_word("stop"));
        let gerund = next.is_some_and(
            |word| matches!(word.kind, Kind::Word(w) if w.len() > 4 && w.ends_with("ing")),
        );
        let article = self.is(
            k + 1,
            &["the", "a", "your", "his", "her", "my", "our", "their"],
        );
        let and_think = self.is(k + 1, &["and"]) && self.is(k + 2, &["think"]);
        !(exclaimed || gerund || article || and_think)
    }

    /// Whether the "minute" or "second" at `k` is one asked for. "in a moment", "the moment", "5
    /// minutes from now" and "2 minutes ago" are talk, and "Second Timothy" is a book.
    fn asks_for_a_moment(&self, k: usize) -> bool {
        let at = self.at[k];
        let numbered = at > 0 && self.tokens[at - 1].is_number();
        let talk = self.follows(
            k,
            &["the", "this", "that", "every", "each", "last", "next", "by"],
        ) || self.follows_two(k, &["in", "for"], &["a"])
            || self.is(k + 1, &["of", "in", "left", "by"])
            || numbered && self.is(k + 1, &["ago", "from", "is", "are", "was"]);
        let book =
            self.tokens[at].is_word("second") && !self.follows(k, &["a", "one", "just", "few"]);
        !(talk || book)
    }

    /// Whether a hold of more than one word starts at `k`: "come back", "bear with me", "small
    /// time", "let me first".
    fn holds_in_a_phrase(&self, k: usize, first_free: usize) -> bool {
        let this = &self.tokens[self.at[k]];
        if this.is_word("come") {
            let when = (0..k).any(|j| self.is(j, &["when", "once", "after", "until", "if"]));
            let to_it = self.is(k + 2, &["to"]) && self.is(k + 3, &["that", "it", "this"]);
            k <= first_free
                && self.is(k + 1, &["back"])
                && !when
                && (to_it || self.is(k + 2, &["later"]) || k + 2 == self.total)
        } else if this.is_word("not") {
            k <= first_free && self.is(k + 1, &["so"]) && self.is(k + 2, &["fast"])
        } else if this.is_word("bear") {
            self.is(k + 1, &["with"]) && self.is(k + 2, &["me", "us"])
        } else if this.is_word("time") {
            // "Sing hymn 72 one more time" asks for the hymn again.
            k + 1 == self.total
                && self.follows(k, &["small", "little", "some", "more"])
                && !self.follows_two(k, &["one"], &["more"])
        } else if this.is_word("first") {
            // "First, John 3:16" opens a list.
            let opener = k == 0 && self.next(0).is_some_and(|mark| mark.kind == Kind::Comma);
            !opener && !self.tokens.iter().any(Token::is_number) && self.lets_someone()
        } else {
            false
        }
    }

    /// Whether the fragment lets someone go before the item: "let me", "let the", "make we".
    fn lets_someone(&self) -> bool {
        (0..self.count).any(|j| {
            self.is(j, &["let"]) && self.is(j + 1, &["me", "us", "the", "them"])
                || self.is(j, &["let's", "let’s", "me", "us"])
                || self.is(j, &["make"]) && (self.is(j + 1, &["we"]) || self.total <= 2)
        })
    }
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
    }) && !own
        .iter()
        .any(|token| token.is_any(&["it", "that", "this", "them", "one", "hymn", "verse", "song"]))
}
