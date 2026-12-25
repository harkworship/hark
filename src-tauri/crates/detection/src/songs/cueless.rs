//! Titles said with no cue before them: alone, before a call ("Rock of Ages, let us stand"), or
//! announced ("the choir will now minister Balm in Gilead").

use super::cues::{
    gives_time, names_no_song_part, names_singer, NOT_NAMES, SINGERS, SINGER_TITLES,
};
use super::read_title::read_title;
use super::titles::{capital_or_short, title_query, NOT_TITLE_START, TITLE_MAX_WORDS};
use super::words::{names_a_book, points_to_a_book, sentence_tail_keep_comma, snippet_window};
use super::{SongQuery, TitleCandidate};
use crate::direct::parser::{
    among as is_any, announces_later, negated, puts_off, tokenize, Kind, PutOff, ADDRESS_WORDS,
};

/// How a sentence that only greets or thanks opens: "Good Morning Church", "Thank You Jesus".
const GREETINGS: &[&str] = &[
    "good",
    "happy",
    "thank",
    "thanks",
    "welcome",
    "please",
    "amen",
    "hallelujah",
    "sorry",
    "excuse",
    "congratulations",
    "okay",
    "ok",
    "alright",
    "well",
    "yes",
    "no",
    "hello",
    "hi",
];

/// Lowercase words longer than three letters that a title may hold: "Turn Your Eyes Upon".
const TITLE_SMALL_WORDS: &[&str] = &[
    "with", "from", "upon", "unto", "into", "over", "thee", "thou", "than", "that", "through",
];

/// Words a title in title case keeps lowercase: "Standing on the Promises".
const LOWER_IN_TITLES: &[&str] = &[
    "a", "an", "the", "and", "or", "but", "nor", "of", "on", "in", "to", "at", "by", "for", "as",
];

/// The words of `text` when it reads as a title: two to ten words, the first and every long
/// one capitalised, no digits.
fn title_words(text: &str) -> Option<Vec<&str>> {
    let words: Vec<&str> = text
        .split_whitespace()
        .map(|word| word.trim_matches(|ch: char| matches!(ch, ',' | '"' | '“' | '”' | '‘' | '’')))
        .filter(|word| !word.is_empty())
        .collect();
    let shaped = (2..=10).contains(&words.len())
        && words[0].starts_with(char::is_uppercase)
        && words.iter().all(|word| {
            word.chars()
                .all(|ch| ch.is_alphabetic() || matches!(ch, '\'' | '’' | '-'))
                && (capital_or_short(word) || is_any(word, TITLE_SMALL_WORDS))
        });
    shaped.then_some(words)
}

/// Whether a short title-case line is someone spoken to, as in a prayer: "Almighty Father",
/// "Dear Lord", "Gracious God".
fn addresses_god(words: &[&str]) -> bool {
    const CALLED: &[&str] = &[
        "father", "lord", "god", "jesus", "king", "saviour", "savior", "spirit", "christ",
    ];
    const OPENS: &[&str] = &[
        "dear", "o", "oh", "heavenly", "gracious", "almighty", "mighty", "lord", "father", "abba",
    ];
    words.len() <= 3 && (is_any(words[0], OPENS) || words.len() == 2 && is_any(words[1], CALLED))
}

/// Endings that call the room to sing the title said before them: "Rock of Ages, let's
/// stand", "Shall We Gather at the River, all together".
const CALLS_AFTER_TITLE: &[&str] = &[
    ", let's stand",
    ", let us stand",
    ", let's all stand",
    ", let us all stand",
    ", let's rise",
    ", let us rise",
    ", let us all rise",
    ", please stand",
    ", please rise",
    ", all together",
    ", altogether",
    ", together",
    ", everybody",
    ", everyone",
    ", everybody sing",
    ", everyone sing",
    ", all of us",
    ", with me",
    ", let's sing",
    ", let us sing",
    ", let us all sing",
    ", let's all sing",
];

/// Where a service names a song by its place: "Before the sermon, Sweet Hour of Prayer".
const SERVICE_SLOTS: &[&str] = &["before", "after", "for", "during"];

/// A title said with no cue before it. A call after it ("Rock of Ages, let's stand", "It Is
/// Well is our next song") or a singer or a place in the service before it ("Children's choir,
/// Jesus Loves Me") makes it a call. A fragment that is all one title ("Be Thou My Vision.") is
/// only a guess: the app takes it when it is a title or first line word for word.
pub(super) fn cueless_title(text: &str, led: bool) -> Option<SongQuery> {
    let title = title_shape(text, led)?;
    // "Wait upon the Lord." and "Instead, Hosanna." put a call off or swap it, read elsewhere.
    // "Will Your Anchor Hold." only ends on a wait word. Checked last: most talk never gets here.
    let tokens = tokenize(text);
    let opens_wait = tokens
        .iter()
        .find(|token| matches!(token.kind, Kind::Word(_)))
        .is_some_and(|first| first.is_any(&["wait", "hold", "hang", "stop", "pause"]));
    match puts_off(&tokens) {
        Some(PutOff::Wait) if !opens_wait => Some(title),
        Some(_) => None,
        None => Some(title),
    }
}

/// Whether `text` calls the room to worship and nothing else, as in "Let's all stand.",
/// "Clap your hands, church." or "Everybody.", so a title may come next on its own.
pub(super) fn leads_in(text: &str) -> bool {
    const TOGETHER: &[&str] = &[
        "all", "together", "now", "come", "on", "let's", "let’s", "let", "us", "please", "again",
        "and",
    ];
    const POSTURE: &[&str] = &[
        "stand", "rise", "clap", "lift", "raise", "kneel", "bow", "sing", "join", "dance", "wave",
    ];
    // "Let us stand for the reading of God's word" leads to scripture, "bow for prayer" to a prayer.
    const NOT_SONG: &[&str] = &[
        "read",
        "reading",
        "word",
        "scripture",
        "bible",
        "gospel",
        "pray",
        "prayer",
        "praying",
    ];
    if text.contains(['?', ':']) || text.contains(|ch: char| ch.is_ascii_digit()) {
        return false;
    }
    let words: Vec<&str> = text
        .split(|ch: char| !(ch.is_alphanumeric() || ch == '\'' || ch == '’'))
        .filter(|word| !word.is_empty())
        .collect();
    if words.is_empty() || words.len() > 8 || words.iter().any(|word| is_any(word, NOT_SONG)) {
        return false;
    }
    let spoken_to = |word: &&str| is_any(word, ADDRESS_WORDS) && !word.eq_ignore_ascii_case("o");
    let rest: Vec<&str> = words
        .iter()
        .copied()
        .skip_while(|word| is_any(word, TOGETHER) || spoken_to(word))
        .collect();
    let Some(&verb) = rest.first() else {
        // "Everybody." or "All together now." A preacher cries "Together, church!" mid-sermon.
        return !text.trim_end().ends_with('!');
    };
    let after = |set: &[&str]| rest[1..].iter().any(|word| is_any(word, set));
    // "Everyone, on your feet."
    let posture = words.windows(3).any(|run| {
        run[0].eq_ignore_ascii_case("on")
            && is_any(run[1], &["your", "our"])
            && is_any(run[2], &["feet", "knees"])
    });
    posture
        || is_any(verb, POSTURE)
        || verb.eq_ignore_ascii_case("go") && after(&["down", "knees"])
        || verb.eq_ignore_ascii_case("get") && after(&["up"])
}

/// A sentence said alone that may be a title in sentence case, as Whisper writes one: "'Tis so
/// sweet to trust in Jesus." The words before it called the room to worship.
fn plain_title_words(sentence: &str) -> Option<Vec<&str>> {
    let words: Vec<&str> = sentence
        .split_whitespace()
        .map(|word| word.trim_end_matches([',', ';']))
        .collect();
    let word_like = |word: &&str| {
        !word.is_empty()
            && word
                .chars()
                .all(|ch| ch.is_alphabetic() || ch == '\'' || ch == '’')
    };
    let first = words.first()?.trim_start_matches(['\'', '’']);
    ((2..=8).contains(&words.len())
        && first.starts_with(char::is_uppercase)
        && words.iter().all(word_like))
    .then_some(words)
}

fn title_shape(text: &str, led: bool) -> Option<SongQuery> {
    let sentence = one_sentence(text)?;
    let snippet = || snippet_window(text);
    // ASCII only, so offsets in `lower` stay offsets in `sentence` ("ẞ" lowercases shorter).
    let lower = sentence.to_ascii_lowercase();
    if CALLS_AFTER_TITLE.iter().any(|call| lower.ends_with(call)) {
        return title_then_call(text);
    }
    // "The special number this morning is Lead Me to Calvary."
    if let Some(title) = title_after_order(sentence, &lower) {
        return Some(title_query(title, true, snippet()));
    }
    // "Children's choir, Jesus Loves Me." or "Before the sermon, Sweet Hour of Prayer."
    if let Some((label, rest)) = sentence.split_once(", ") {
        let label: Vec<&str> = label.split_whitespace().collect();
        let last = label
            .last()
            .map_or("", |word| word.trim_matches(|ch: char| !ch.is_alphabetic()));
        let first = label.first().copied().unwrap_or("");
        let slot = is_any(first, SERVICE_SLOTS)
            && label.len() <= 4
            && label
                .iter()
                .skip(1)
                .all(|word| word.starts_with(char::is_lowercase));
        let singer = label.len() <= 4 && (is_any(last, SINGERS) || is_any(first, SINGER_TITLES));
        let words = title_words(rest).unwrap_or_default();
        let call = !words.is_empty()
            && (slot || singer)
            && !is_any(words[0], GREETINGS)
            && !names_no_song_part(rest)
            && !addresses_god(&words);
        if call {
            return Some(title_query(words.join(" "), true, snippet()));
        }
    }
    // "Be Thou My Vision." on its own, said as a whole sentence.
    if !text.trim_end().ends_with(['.', '!']) {
        return None;
    }
    // A title said alone reads in title case: after the first word, every word but the small
    // ones has a capital. "Cry out to the Son of David", "We'll end with the
    // Benediction" and "The Word was with God, and the Word was God" are talk. Right after a
    // call to worship ("Let's all stand."), sentence case is how Whisper writes a title.
    let (words, lower) = match title_words(sentence) {
        Some(words) => {
            let main: Vec<&&str> = words[1..]
                .iter()
                .filter(|word| !is_any(word, LOWER_IN_TITLES) && !is_any(word, TITLE_SMALL_WORDS))
                .collect();
            let lower = main
                .iter()
                .filter(|word| !word.starts_with(char::is_uppercase))
                .count();
            (words, lower)
        }
        None => (
            if led {
                plain_title_words(sentence)?
            } else {
                return None;
            },
            0,
        ),
    };
    let lower = if led { 0 } else { lower };
    let talk = lower > 0
        || is_any(words[0], GREETINGS)
        || is_any(words[0], SINGER_TITLES)
        || words
            .iter()
            .any(|word| is_any(word, ADDRESS_WORDS) && !word.eq_ignore_ascii_case("o"))
        || addresses_god(&words)
        || names_a_book(sentence)
        || points_to_a_book(sentence)
        || is_any(&words.join(" "), EXCLAIMED);
    if talk {
        return None;
    }
    match title_query(sentence.to_owned(), false, snippet()) {
        SongQuery::Title(title) => Some(SongQuery::Title(TitleCandidate {
            whole: true,
            ..title
        })),
        other => Some(other),
    }
}

/// What a preacher calls out on its own, a song title or not: "Praise the Lord!" alone is
/// no call for the song.
pub(super) const EXCLAIMED: &[&str] = &[
    "praise the lord",
    "praise ye the lord",
    "praise god",
    "praise jesus",
    "praise him",
    "thank you jesus",
    "thank you lord",
    "glory to god",
    "glory be to god",
    "bless the lord",
    "jesus is lord",
    "god is good",
    "god is great",
    "god is love",
    "to god be the glory",
    "the lord is good",
    "he is lord",
    "he is risen",
    "jesus saves",
    "holy holy holy",
    "worthy is the lamb",
];

/// Words that say which song: "our next song", "the closing hymn".
const ORDER_WORDS: &[&str] = &[
    "next",
    "closing",
    "opening",
    "first",
    "last",
    "final",
    "special",
    "theme",
    "response",
    "offertory",
];

/// Words that say when: "our song this morning", "the special number for today".
const WHEN_WORDS: &[&str] = &[
    "today",
    "for",
    "this",
    "the",
    "morning",
    "evening",
    "afternoon",
    "tonight",
    "now",
    "service",
    "sunday",
];

/// The title after "Our next selection is" or "The special number this morning will be", with
/// `lower` the sentence in lowercase. A "number" or an "item" needs an order word, so "the
/// number is" stays a count.
fn title_after_order(sentence: &str, lower: &str) -> Option<String> {
    let (at, len) = lower
        .find(" is ")
        .map(|at| (at, 4))
        .or_else(|| lower.find(" will be ").map(|at| (at, 9)))?;
    let head: Vec<&str> = lower[..at].split_whitespace().collect();
    let (lead, rest) = head.split_first()?;
    let noun = rest.iter().position(|word| {
        is_any(
            word,
            &["song", "hymn", "selection", "number", "item", "piece"],
        )
    })?;
    let ordered = rest[..noun].iter().all(|word| is_any(word, ORDER_WORDS));
    let plain = is_any(rest[noun], &["song", "hymn", "selection"]) || noun > 0;
    let fits = is_any(lead, &["our", "the"])
        && ordered
        && plain
        && rest[noun + 1..].len() <= 5
        && rest[noun + 1..].iter().all(|word| is_any(word, WHEN_WORDS));
    if !fits {
        return None;
    }
    let tail = &sentence[at + len..];
    let words = title_words(tail)?;
    let talk = is_any(words[0], GREETINGS) || names_no_song_part(tail) || addresses_god(&words);
    (!talk).then(|| words.join(" "))
}

/// A title said before a call to sing it: "Rock of Ages, let's stand", "Joy to the World, let
/// us sing". A head that opens or ends on who sings, as "Children of the Heavenly King" does,
/// may be the room spoken to ("Children of God, let's stand"), so only a title word for word
/// takes it, as a card.
pub(super) fn title_then_call(text: &str) -> Option<SongQuery> {
    let sentence = one_sentence(text)?;
    let lower = sentence.to_ascii_lowercase();
    let cut = CALLS_AFTER_TITLE
        .iter()
        .find_map(|call| lower.strip_suffix(call))?;
    let head = &sentence[..cut.len()];
    let words = title_words(head)?;
    let greets = is_any(words[0], GREETINGS)
        || words.iter().any(|word| is_any(word, ADDRESS_WORDS))
        || names_no_song_part(head)
        || addresses_god(&words);
    if greets {
        return None;
    }
    let spoken_to = [words[0], words[words.len() - 1]]
        .iter()
        .any(|word| is_any(word, SINGERS) || is_any(word, SINGER_TITLES));
    match title_query(words.join(" "), !spoken_to, snippet_window(text)) {
        SongQuery::Title(title) => Some(SongQuery::Title(TitleCandidate {
            whole: spoken_to,
            ..title
        })),
        other => Some(other),
    }
}

/// Verbs that announce a song, with the words they need before the title: "the choir will now
/// minister Balm in Gilead", "Youth, give us Stand Up for Jesus", "Sister Ama will take us
/// through What a Friend". `None` stands for a word that names God, as in "let's worship the
/// King with Crown Him".
const ANNOUNCING_VERBS: &[(&[&str], &[Option<&str>])] = &[
    (&["sing", "singing"], &[]),
    (
        &[
            "minister",
            "ministering",
            "render",
            "rendering",
            "perform",
            "performing",
        ],
        &[],
    ),
    (&["present", "presenting"], &[]),
    (&["give", "giving"], &[Some("us")]),
    (&["lead", "leading"], &[Some("us"), Some("in")]),
    (
        &["take", "taking", "carry", "carrying"],
        &[Some("us"), Some("through")],
    ),
    (
        &["usher", "ushering"],
        &[Some("us"), Some("in"), Some("with")],
    ),
    (&["bless", "blessing"], &[Some("us"), Some("with")]),
    (
        &[
            "worship",
            "worshipping",
            "worshiping",
            "praise",
            "praising",
            "glorify",
            "glorifying",
            "magnify",
            "magnifying",
            "exalt",
            "exalting",
            "honour",
            "honouring",
            "honor",
            "honoring",
            "adore",
            "adoring",
            "extol",
            "extolling",
            "bless",
            "blessing",
        ],
        &[None, Some("with")],
    ),
];

/// How many words name God at `words[at..]`, as in "God", "the Lord" or "the King".
fn names_god_at(words: &[&str], at: usize) -> usize {
    let word = |i: usize| words.get(at + i).copied().unwrap_or("");
    let lead = usize::from(is_any(word(0), &["the", "our", "his"]));
    if is_any(
        word(lead),
        &[
            "god", "lord", "king", "jesus", "christ", "him", "saviour", "savior",
        ],
    ) || lead == 1 && word(1).eq_ignore_ascii_case("name")
    {
        return lead + 1;
    }
    0
}

/// Whether `words` say who the song is for or who sings it, so the verb after them calls a
/// song: "let's", "we'll be", "Children," or "the choir will".
fn opens_announcement(clause: &str, words: &[&str], ing: bool) -> bool {
    const SOON: &[&str] = &[
        "now", "all", "please", "kindly", "together", "also", "again", "just", "then",
    ];
    let mut words = words.to_vec();
    while words.last().is_some_and(|word| is_any(word, SOON)) {
        words.pop();
    }
    let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    let ends = |tail: &[&str]| lower.ends_with(tail);
    // "Children, sing" or "Mummies, please lead us in": a group spoken to.
    if clause.trim_end().ends_with(',') || lower.is_empty() {
        let head = clause.trim_end().trim_end_matches(',');
        let spoken: Vec<&str> = head.split_whitespace().collect();
        let groups = &[
            "mummies", "mothers", "fathers", "daddies", "kids", "youths", "adults", "ladies",
        ];
        return clause.trim_end().ends_with(',')
            && (1..=3).contains(&spoken.len())
            && spoken.last().is_some_and(|last| {
                let last = last.trim_matches(|ch: char| !ch.is_alphanumeric());
                !last.eq_ignore_ascii_case("o")
                    && (is_any(last, ADDRESS_WORDS)
                        || is_any(last, SINGERS)
                        || is_any(last, groups))
                    || names_singer(head)
            });
    }
    if !ing && (ends(&["let's"]) || ends(&["let’s"]) || ends(&["let", "us"])) {
        return true;
    }
    let will = if ing {
        [
            "we'll be",
            "we will be",
            "we shall be",
            "we are",
            "we're",
            "we’re",
            "we’ll be",
        ]
        .iter()
        .any(|lead| ends(&lead.split(' ').collect::<Vec<_>>()))
    } else {
        [
            "we'll",
            "we’ll",
            "we will",
            "we shall",
            "we are going to",
            "we're going to",
        ]
        .iter()
        .any(|lead| ends(&lead.split(' ').collect::<Vec<_>>()))
    };
    if will {
        return true;
    }
    // "The youth will", "Sister Ama is going to" or "the choir is" with an -ing verb.
    let modal: &[&[&str]] = if ing {
        &[&["is"], &["are"], &["will", "be"]]
    } else {
        &[
            &["will"],
            &["shall"],
            &["is", "going", "to"],
            &["are", "going", "to"],
            &["is", "about", "to"],
            &["are", "about", "to"],
        ]
    };
    modal.iter().any(|modal| {
        ends(modal) && {
            let subject = &words[..words.len() - modal.len()];
            !subject.is_empty() && names_singer(&subject.join(" "))
        }
    })
}

/// A title called with a verb other than a cue, as in "the choir will now minister Balm in
/// Gilead", "Children, sing This Little Light of Mine" or "let us glorify God with Rock of
/// Ages". Who calls it has to be clear and the title has to start with a capital, so "the
/// elders will lead us in prayer" and "we praise God with the Holy Spirit" are talk.
pub(super) fn announced_title(text: &str) -> Option<(String, bool)> {
    let sentence = one_sentence(text)?;
    let spans: Vec<(usize, &str)> = sentence
        .split_whitespace()
        .map(|word| (word.as_ptr() as usize - sentence.as_ptr() as usize, word))
        .collect();
    let words: Vec<&str> = spans
        .iter()
        .map(|(_, word)| {
            word.trim_matches(|ch: char| !(ch.is_alphanumeric() || ch == '\'' || ch == '’'))
        })
        .collect();
    for (verb, word) in words.iter().enumerate().take(12) {
        let Some((_, needs)) = ANNOUNCING_VERBS
            .iter()
            .find(|(verbs, _)| is_any(word, verbs))
        else {
            continue;
        };
        // The verb can't end a clause: "sing," leaves the title to another reader.
        if spans[verb].1.ends_with([',', ':']) {
            continue;
        }
        let mut at = verb + 1;
        let fits = needs.iter().all(|need| {
            if let Some(need) = need {
                at += 1;
                words
                    .get(at - 1)
                    .is_some_and(|word| word.eq_ignore_ascii_case(need))
            } else {
                let god = names_god_at(&words, at);
                at += god;
                god > 0
            }
        });
        if !fits || at >= words.len() {
            continue;
        }
        let before = &sentence[..spans[verb].0];
        let ing = word.to_lowercase().ends_with("ing");
        let clause = sentence_tail_keep_comma(before);
        let said: Vec<&str> = clause.split_whitespace().collect();
        let tail_from = clause.rfind(',').map_or(0, |comma| comma + 1);
        let after_comma: Vec<&str> = clause[tail_from..].split_whitespace().collect();
        let opens = if after_comma.len() < said.len()
            && after_comma.iter().all(|word| {
                is_any(
                    word,
                    &[
                        "now", "all", "please", "kindly", "together", "also", "again", "just",
                    ],
                )
            }) {
            // "Youth, please give us": the address is the whole clause before the comma.
            opens_announcement(&clause[..tail_from], &[], ing)
        } else {
            opens_announcement(clause, &said, ing)
        };
        if !opens {
            return None;
        }
        let rest = &sentence[spans[at].0..];
        let first = rest.trim_start_matches(['"', '“', '‘']);
        if !first.starts_with(char::is_uppercase) || names_no_song_part(rest) || gives_time(rest) {
            return None;
        }
        let title = read_title(rest, false, true)?;
        let cued = !negated(before) && !announces_later(text);
        return Some((title, cued));
    }
    None
}

/// The fragment when it is one plain sentence, with its full stop taken off.
pub(super) fn one_sentence(text: &str) -> Option<&str> {
    let said = text.trim();
    // "Joy to the World!" may close on one "!".
    let said = said.strip_suffix('!').unwrap_or(said);
    if said.contains(['?', '!', ';', ':']) {
        return None;
    }
    let sentence = said.trim_end_matches(['.', '…']).trim_end();
    (!sentence.is_empty() && !sentence.contains('.')).then_some(sentence)
}

/// The words before "is our next song" or "will be the closing hymn" when they read as a
/// title, with `lower` the sentence in lowercase.
pub(super) fn title_before_order<'a>(sentence: &'a str, lower: &str) -> Option<&'a str> {
    // "Great Is Thy Faithfulness will be the opening song" has an "is" of its own.
    let splits = lower
        .match_indices(" is ")
        .map(|(at, _)| (at, 4))
        .chain(lower.match_indices(" will be ").map(|(at, _)| (at, 9)));
    let at = splits
        .filter(|&(at, len)| names_order(&lower[at + len..]))
        .map(|(at, _)| at)
        .min()?;
    let head = &sentence[..at];
    let words: Vec<&str> = head.split_whitespace().collect();
    let lead = words.first()?;
    // "It Is Well" and "What a Friend We Have in Jesus" open on a word talk opens on too:
    // said in title case they are titles, where "what we need" is talk.
    let titled = title_words(head).is_some();
    let talk = words.len() < 2
        || words.len() > TITLE_MAX_WORDS
        || head.contains(',') && !titled
        || head.bytes().any(|byte| byte.is_ascii_digit())
        || !titled && (is_any(lead, NOT_TITLE_START) || is_any(lead, NOT_NAMES))
        // "The Lord is our song" names no title.
        || words.iter().all(|word| is_any(word, NOT_NAMES))
        || is_any(lead, GREETINGS)
        || is_any(lead, &["my", "your", "his", "her", "their", "our", "a", "an"])
        || words.iter().any(|word| is_any(word, &["song", "songs", "hymn", "hymns"]))
        || names_no_song_part(head);
    (!talk).then_some(head)
}

/// Whether `order` (lowercase) is "our next song" or "the closing hymn for this morning".
pub(super) fn names_order(order: &str) -> bool {
    let order: Vec<&str> = order.split_whitespace().collect();
    let Some(song) = order
        .iter()
        .position(|word| is_any(word, &["song", "hymn"]))
    else {
        return false;
    };
    order
        .first()
        .is_some_and(|first| is_any(first, &["our", "the"]))
        && (1..=3).contains(&song)
        && order[1..song].iter().all(|word| is_any(word, ORDER_WORDS))
        && order[song + 1..]
            .iter()
            .all(|word| is_any(word, WHEN_WORDS))
}
