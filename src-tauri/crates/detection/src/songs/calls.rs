//! Reads the words around a title for whether the room is being asked to sing it now, or a
//! sermon only says the words: "Let us end with Amazing Grace" against "Let me end with God is
//! love", "Please stand as we sing" against "Our hearts are lifted as we sing".

use super::cueless::names_order;
use super::cues::{SINGERS, SINGER_TITLES};
use super::read_title::TITLE_TRAILING_FILLER;
use crate::direct::parser::{among, lowered, parse_spoken_number};

/// The words of `text` in lower case, with straight apostrophes.
fn keys(text: &str) -> Vec<String> {
    let low = lowered(text);
    let words = low.split(|ch: char| !(ch.is_alphanumeric() || ch == '\''));
    words.map(|word| word.trim_matches('\'')).filter(|word| !word.is_empty()).map(str::to_owned).collect()
}

fn has_run(words: &[&str], run: &[&str]) -> bool {
    words.windows(run.len()).any(|pair| pair == run)
}

/// The words of `said` after its last full stop, question or exclamation mark.
fn open_sentence(said: &str) -> &str {
    said.rfind(['.', '?', '!']).map_or(said, |at| &said[at + 1..])
}

/// Those and that which a service moves by: "as the ushers come", "before the message".
const SERVICE: &[&str] = &[
    "ushers", "deacon", "deacons", "deaconesses", "elder", "elders", "officers", "pastor", "preacher", "speaker",
    "offering", "offerings", "offertory", "communion", "message", "sermon", "prayer", "benediction", "announcements",
    "reading", "scripture", "appeal", "altar", "baptism", "candidates", "couple", "bride", "service", "programme",
    "program", "hymn", "song", "response", "seats", "seated", "standing", "table",
];

fn serves(words: &[&str]) -> bool {
    words.iter().any(|word| among(word, SERVICE) || among(word, SINGERS))
}

/// Cues a sermon says as often as a service does: "Your testimony should start with Jesus".
pub(super) const LEADS: &[&str] = &["open with", "close with", "start with", "begin with", "end with"];

/// Whether `before`, said before one of [`LEADS`], has the room or its singers doing it: "Let
/// us", "We will", "Shall we", "Choir, please", "The youth will", and "We close with". "Let me",
/// "Revival will" and "Every prayer should" are a sermon's.
pub(super) fn leads_service(before: &str, cue: &str) -> bool {
    const SOFT: &[&str] = &["please", "kindly", "now", "also", "just", "all", "first", "then"];
    const HELPERS: &[&str] = &["will", "shall", "is", "are", "going", "gonna", "to", "can", "may"];
    const ROOM: &[&[&str]] = &[
        &["let's"], &["let", "us"], &["we", "will"], &["we'll"], &["we", "shall"], &["shall", "we"], &["may", "we"],
        &["we", "are", "going", "to"], &["we're", "going", "to"], &["we", "want", "to"], &["we", "would", "like", "to"],
        &["we'd", "like", "to"], &["make", "we"], &["we", "go"], &["can", "we"], &["could", "we"],
    ];
    let words = keys(open_sentence(before));
    let mut words: Vec<&str> = words.iter().map(String::as_str).collect();
    let mut asked = false;
    while let Some(last) = words.last().filter(|last| among(last, SOFT)) {
        asked |= among(last, &["please", "kindly"]);
        words.pop();
    }
    // "If you want to reach your neighbour, please start with Jesus" asks one hearer.
    if asked && room_asked(&words) || ROOM.iter().any(|room| words.ends_with(room)) {
        return true;
    }
    let closes = matches!(cue, "open with" | "close with");
    if closes && words.last() == Some(&"we") && room_speaks(&words) {
        return true;
    }
    let said = words.len();
    while words.last().is_some_and(|last| among(last, HELPERS) || among(last, SOFT)) {
        words.pop();
    }
    match words[..] {
        [.., "service" | "programme" | "program"] if closes && words.len() < said => true,
        // "A family that will begin with" and "Brothers and sisters, begin with" preach.
        [] | [.., "that" | "who" | "which"] | [.., "and", "sisters"] => false,
        [.., title, name] => among(name, SINGERS) || among(title, SINGER_TITLES),
        [name] => among(name, SINGERS),
    }
}

/// Whether `lead`, said just before a title, ends on one of [`LEADS`] said to the room.
pub(super) fn leads_in(lead: &str) -> bool {
    let low = lowered(lead);
    let low = low.trim_end();
    LEADS.iter().any(|cue| low.strip_suffix(cue).is_some_and(|before| leads_service(before, cue)))
}

/// Whether the open sentence of `said` tells of singing far from this room or this hour: "In
/// heaven we will sing", "At my funeral, please sing", "When trouble comes, let us sing", "My
/// mother used to say, let us sing". "When you are ready, let us sing" waits only on the room.
pub(super) fn far_off(said: &str) -> bool {
    const AWAY: &[&str] =
        &["funeral", "burial", "someday", "eternity", "forever", "whenever", "although", "though", "said", "told"];
    const PAIRS: &[&[&str]] = &[
        &["in", "heaven"], &["to", "heaven"], &["into", "heaven"], &["reach", "heaven"], &["one", "day"], &["that", "day"],
        &["those", "days"], &["even", "when"], &["even", "if"], &["no", "matter"], &["in", "glory"],
        &["around", "the", "throne"], &["in", "the", "last", "day"], &["in", "the", "last", "days"],
        &["to", "say"], &["would", "say"],
    ];
    const READY: &[&str] = &[
        "ready", "found", "find", "finish", "finished", "done", "seated", "standing", "settled", "choir", "ushers",
        "deacons", "band", "offering", "offertory", "announcements", "sermon", "message",
    ];
    let words = keys(open_sentence(said));
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let waits = words.iter().position(|word| among(word, &["when", "until", "till"]));
    words.iter().any(|word| among(word, AWAY))
        || PAIRS.iter().any(|pair| has_run(&words, pair))
        || waits.is_some_and(|at| !words[at..].iter().any(|word| among(word, READY)))
}

/// Whether the words before "let us sing" or "please sing" lead a service in or see to the
/// room: "When you are ready", "Pick up your hymnals and", "While we wait for the pastor".
/// "In every trial" and "Whatever comes" preach.
pub(super) fn room_asked(words: &[&str]) -> bool {
    const ASIDES: &[&str] = &[
        "let", "us", "let's", "it", "it's", "if", "when", "you", "your", "me", "i", "have", "has", "can", "could",
        "will", "may", "shall", "be", "on", "by", "over", "done", "ready", "able", "found", "finished", "turn", "page",
        "number", "good", "happy", "dear", "god", "lord", "hear", "pray", "preach", "join", "voice", "feet", "ladies",
        "gentlemen", "musicians", "welcome", "go", "home", "count", "singing", "want", "would", "like",
    ];
    const BOOKS: &[&str] = &["hymnal", "hymnals", "hymnbook", "hymnbooks", "songbook", "songbooks", "church"];
    let aside = |word: &&str| {
        among(word, ASIDES)
            || room_speaks(&[*word])
            || parse_spoken_number(word).is_some()
            || word.bytes().all(|byte| byte.is_ascii_digit())
    };
    serves(words)
        || orders(words)
        || words.iter().any(|word| among(word, BOOKS))
        || words.iter().all(aside)
}

/// Whether the words before "we will sing" or "so we sing" only lead a service in: "And now",
/// "This Sabbath morning", "As the ushers come". "The devil is a liar, so" preaches.
pub(super) fn room_speaks(words: &[&str]) -> bool {
    const LEADS_IN: &[&str] = &[
        "and", "now", "so", "then", "ok", "okay", "alright", "all", "right", "well", "amen", "hallelujah", "thank", "you",
        "church", "congregation", "brothers", "sisters", "brethren", "friends", "saints", "family", "everyone", "everybody",
        "this", "morning", "evening", "afternoon", "today", "tonight", "sabbath", "sunday", "at", "time", "for", "our",
        "the", "to", "in", "with", "of", "a", "is", "are", "we", "closing", "opening", "next", "first", "last", "final",
        "hymn", "song", "selection", "worship", "praise", "service", "response", "special", "close", "open", "begin",
        "start", "end", "before", "after", "following", "message", "sermon", "offering", "offertory", "prayer", "reading",
        "word", "scripture", "announcements", "communion", "please", "stand", "rise", "standing", "as", "while", "ushers",
        "deacons", "elders", "choir", "children", "band", "come", "comes", "coming", "forward", "prepare", "prepares",
        "take", "leave", "places", "seats", "hands", "hearts", "lifted", "up", "um", "uh", "er", "pastor", "appeal", "easter",
        "christmas", "pentecost", "harvest", "thanksgiving", "palm", "new", "year", "day",
    ];
    words.iter().all(|word| among(word, LEADS_IN))
}

/// Words that ask the room to do something while it sings: "Please stand as we sing".
const ORDERS: &[&str] = &[
    "stand", "rise", "remain", "stay", "seated", "hands", "open", "bring", "come", "lift", "join", "get", "march", "enter",
    "clap", "greet", "kneel", "bow",
];

/// Whether `words` open on one of [`ORDERS`] the room can carry out. "Stand firm", "Stay
/// faithful", "Get tired" and "Come what may" are figures of speech.
fn orders(words: &[&str]) -> bool {
    const POSED: &[&str] = &[
        "up", "with", "together", "and", "to", "now", "all", "in", "where", "standing", "seated", "quietly", "please",
        "everyone", "church", "if",
    ];
    let next = |list: &[&str]| words.get(1).is_some_and(|word| among(word, list));
    match words.first() {
        Some(&("stand" | "rise" | "stay" | "remain")) =>
            words.len() == 1 || next(POSED) || matches!(words[1..], ["on", "your" | "our", ..]),
        Some(&"get") => next(&["up", "ready", "your", "on", "out"]),
        Some(&"come") => !next(&["what"]),
        Some(word) => among(word, ORDERS),
        None => false,
    }
}

/// Whether "as we" or "while we sing" comes with something for the room to do, before it
/// ("Please stand as we sing") or after ("As we sing Amazing Grace, the ushers will come").
/// "The offering will be taken while we sing" is one too. "Our hearts are lifted as we sing"
/// has none.
pub(super) fn asks_while_singing(before: &str, after: &str) -> bool {
    const PLAIN: &[&str] = &[
        "church", "congregation", "brothers", "sisters", "brethren", "friends", "saints", "family", "everyone",
        "everybody", "and", "now", "so", "then", "ok", "okay", "alright", "all", "right", "you", "may", "can", "could",
        "will", "be", "again", "children", "youth", "choir", "ushers", "deacons", "elders", "men", "women", "ladies",
        "gentlemen",
    ];
    const HELPERS: &[&str] = &["ushers", "deacons", "elders", "pastor", "offering", "offertory", "officers", "altar"];
    const SERVES: &[&str] = &[
        "come", "forward", "bring", "take", "taken", "collect", "collected", "receive", "received", "serve", "pray",
    ];
    const APPEALS: &[&[&str]] = &[&["head", "bowed"], &["heads", "bowed"], &["eye", "closed"], &["eyes", "closed"]];
    // "I want you to come".
    let wanted = |run: &[&str]| {
        matches!(run, ["want" | "invite" | "inviting" | "ask" | "asking", "you", "to", act] if among(act, ORDERS))
    };
    let asks = |words: &[&str]| {
        words.iter().any(|word| among(word, &["please", "kindly", "let's"]))
            || [["let", "us"], ["shall", "we"], ["can", "we"], ["could", "we"], ["may", "we"]]
                .iter()
                .any(|run| has_run(words, run))
            || APPEALS.iter().any(|run| has_run(words, run))
            || words.windows(4).any(wanted)
            || words.iter().position(|word| !among(word, PLAIN)).is_some_and(|at| orders(&words[at..]))
    };
    let before = keys(open_sentence(before));
    let before: Vec<&str> = before.iter().map(String::as_str).collect();
    let rest = after.split(['.', '?', '!']).next().unwrap_or("");
    let clause = keys(rest.split_once(',').map_or("", |(_, clause)| clause));
    let clause: Vec<&str> = clause.iter().map(String::as_str).collect();
    let served = |words: &[&str], list| words.iter().any(|word| among(word, list));
    asks(&before)
        || asks(&clause)
        || served(&clause, HELPERS)
        || served(&before, HELPERS) && served(&before, SERVES)
}

/// Whether a sentence goes on past a title in words that are no part of a call: "Amazing Grace
/// with our lives", "Amazing Grace every Sabbath", "Amazing Grace one day in glory". "Amazing
/// Grace together", "from our hymnals" and "as the ushers come forward" belong to one. `rest` is
/// what follows the title.
pub(super) fn runs_on(rest: &str) -> bool {
    const FOLLOWS: &[&str] = &[
        "first", "then", "verse", "verses", "stanza", "stanzas", "hymn", "number", "page", "standing", "led", "by", "it",
        "it's", "let", "let's", "acapella", "acappella",
    ];
    // Where the song is found or how it is sung, a few words after "in", "from" or "on".
    const BOOK: &[&str] = &[
        "hymnal", "hymnals", "hymnbook", "hymnbooks", "hymnary", "book", "books", "number", "page", "screen", "parts", "part",
        "unison", "harmony", "key", "major", "minor", "twi", "english", "ga", "ewe", "fante", "hausa", "french", "closing",
        "response", "worship", "praise", "feet", "knees", "memory", "close", "end", "start", "beginning",
    ];
    const HEART: &[&str] = &["heart", "hearts", "voice", "voices", "might", "strength"];
    const MUSIC: &[&str] = &["organ", "piano", "keyboard", "drums", "music", "leader", "track"];
    const PLACE: &[&str] = &["close", "end", "open", "begin", "start", "prepare", "welcome", "usher", "the", "god"];
    // What the room does next, or while it sings: "and then we pray", "as we take our seats".
    const DOES: &[&str] = &[
        "pray", "sit", "stand", "rise", "remain", "stay", "kneel", "bow", "clap", "dance", "greet", "march", "come", "go",
        "leave", "enter", "close", "open", "begin", "start", "end", "prepare", "welcome", "invite", "usher", "bring", "give",
        "take", "receive", "wait", "hear", "listen", "turn", "continue", "worship", "please", "after", "afterwards", "number",
    ];
    const LINKS: &[&str] = &["then", "we", "we'll", "you", "will", "shall", "can", "may", "all", "let", "us"];
    if !rest.starts_with(char::is_whitespace) {
        return false;
    }
    let clause = rest.split(['.', ',', '!', '?', ';', ':']).next().unwrap_or("");
    let words = keys(clause);
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    // A comma, a stop or the end closes the title. A capital opens another, but for a day's:
    // "Sabbath after Sabbath".
    let Some((&first, more)) = words.split_first() else { return false };
    if !clause.trim_start().starts_with(char::is_lowercase) && !among(first, &["sabbath", "sunday"]) {
        return false;
    }
    let near = |list: &[&str]| more.iter().take(4).any(|word| among(word, list));
    let next = |list: &[&str]| more.first().is_some_and(|word| among(word, list));
    // "we stand", "and then we will pray": what is done, past the words that link it.
    let done = more.iter().find(|word| !among(word, LINKS)).is_some_and(|word| among(word, DOES));
    let service = done || serves(&more[..more.len().min(6)]);
    let follows = !far_off(clause)
        && (among(first, FOLLOWS)
            || among(first, TITLE_TRAILING_FILLER)
            || first.ends_with("ly") && first != "daily"
            || words.iter().take(6).any(|word| super::titles::song_part(word))
            || match first {
                // "Until Jesus comes" is far off. What is left waits on the room.
                "when" | "till" | "until" => true,
                // "And then Blessed Assurance" names the next.
                "and" => {
                    let then = clause.trim_start().strip_prefix("and then ");
                    service || then.is_some_and(|next| next.starts_with(char::is_uppercase))
                }
                "before" | "after" | "while" | "during" => service,
                "as" => service || next(&["you"]),
                "all" => service || next(&["together", "of"]) || near(&["way"]),
                "one" => next(&["more", "last", "final", "time"]),
                "once" => service || next(&["more", "again"]),
                "like" => next(&["we", "you", "never", "this"]),
                "a" => next(&["cappella", "capella"]),
                "for" => next(&["the", "our", "this", "us", "you", "him"]),
                "to" => next(PLACE),
                "with" => service || next(&["all", "one", "joy", "me", "us"]) || near(HEART) || near(MUSIC),
                "from" if near(&["top"]) => true,
                // "In our mother tongue" is this room's; "in every language" is heaven's.
                "in" if next(&["our", "your"]) && near(&["tongue", "language"]) => true,
                "in" | "from" | "on" | "at" => near(BOOK) || near(HEART),
                "if" => next(&["you"]),
                "is" => names_order(&more.join(" ")),
                "will" => next(&["be"]) && names_order(&more[1..].join(" ")),
                _ => false,
            });
    !follows
}

#[cfg(test)]
mod tests {
    use super::super::{SongQuery, SongSpotter, TitleIndex};
    use super::*;
    use std::sync::Arc;

    /// Each title heard, "sure" or "card", by a spotter that knows the hymnals' titles.
    fn heard(said: &str) -> Vec<String> {
        let mut spotter = SongSpotter::new();
        spotter.set_titles(Arc::new(TitleIndex::new([
            "Amazing Grace",
            "Abide With Me",
            "Blessed Assurance",
            "God Is Love",
            "God Will Take Care of You",
            "Holy, Holy, Holy",
            "It Is Well With My Soul",
            "Jesus Is Coming Again",
            "Jesus Paid It All",
            "Jesus Saves",
            "Just As I Am",
            "Trust and Obey",
        ])));
        let found = said.split("||").flat_map(|text| spotter.spot(text.trim())).collect::<Vec<_>>();
        found
            .into_iter()
            .map(|query| match query {
                SongQuery::Title(title) => format!("{} {}", if title.cued { "sure" } else { "card" }, title.text),
                other => format!("{other:?}"),
            })
            .collect()
    }

    #[test]
    fn a_sermon_that_opens_or_ends_with_a_title_is_no_call() {
        for said in [
            "Let me end with God is love.",
            "Let me close with God Is Love.",
            "I want to end with Jesus paid it all.",
            "Everything must begin with God is love.",
            "Your testimony should start with Jesus saves.",
            "Did Paul begin with Jesus saves?",
            "Our marriage must begin with Trust and Obey.",
            "Revival will begin with Just As I Am.",
            "I will open with God will take care of you.",
            "If you want to reach your neighbour, please start with Jesus saves.",
            "I want a family that will begin with God is love.",
            "Brothers and sisters, begin with God is love.",
            "We begin with God is love and we build from there.",
        ] {
            assert!(heard(said).iter().all(|found| !found.starts_with("sure")), "{said}: {:?}", heard(said));
        }
        for said in [
            "Let us begin with Amazing Grace.",
            "Let's open with Amazing Grace.",
            "Let us all please start with Amazing Grace.",
            "We'll close with Amazing Grace.",
            "We shall end with Amazing Grace.",
            "Shall we begin with Amazing Grace?",
            "We are going to start with Amazing Grace.",
            "The choir will open with Amazing Grace.",
            "Sister Ama will open with Amazing Grace.",
            "Choir, please close with Amazing Grace.",
            "Church, please start with Amazing Grace.",
            "Church, now please start with Amazing Grace.",
            "Church, kindly now just start with Amazing Grace.",
            "And so we close with Amazing Grace.",
            "Can we close with Amazing Grace?",
            "The service will close with Amazing Grace.",
        ] {
            assert_eq!(heard(said), ["sure Amazing Grace"], "{said}");
        }
    }

    #[test]
    fn singing_far_from_this_room_is_no_call() {
        for said in [
            "Even when the doctors say no, we will sing. It is well with my soul.",
            "In heaven we will sing. Holy, holy, holy.",
            "In heaven we will sing Amazing Grace.",
            "When we get to heaven, we will sing Amazing Grace.",
            "One day we will sing Amazing Grace around the throne.",
            "In those days we will sing Amazing Grace in every language.",
            "At my funeral, please sing Abide With Me.",
            "When trouble comes, let us sing. God will take care of you.",
            "When trouble comes, sing. God will take care of you.",
            "The devil is a liar, so we sing. It is well with my soul.",
            "In every trial, let us sing. God will take care of you.",
            "Whatever comes, let us sing. It is well with my soul.",
            "My mother used to say, let us sing. Abide With Me.",
            "In the last day we shall sing. Holy, holy, holy.",
            "In the storm, sing. It is well with my soul.",
            "The world is dying, please sing. Jesus saves.",
        ] {
            assert!(heard(said).iter().all(|found| !found.starts_with("sure")), "{said}: {:?}", heard(said));
        }
        for said in [
            "When you are ready, let us sing. Amazing Grace.",
            "When you have found it, let us sing Amazing Grace.",
            "If you are able, please stand as we sing Amazing Grace.",
            "Before the message, let us sing. Amazing Grace.",
            "This Sabbath morning we will sing Amazing Grace.",
            "Christmas morning, so we sing Amazing Grace.",
            "Before the pastor comes, we will sing. Amazing Grace.",
            "Pick up your hymnals and let us sing. Amazing Grace.",
            "While we wait for the pastor, let us sing. Amazing Grace.",
            "Thank you elder, let us sing. Amazing Grace.",
            "Before I preach, let us sing. Amazing Grace.",
            "God is good, let us sing. Amazing Grace.",
            "On the count of three, let's sing. Amazing Grace.",
            "As the deacons prepare the table, sing. Amazing Grace.",
        ] {
            assert_eq!(heard(said), ["sure Amazing Grace"], "{said}");
        }
    }

    #[test]
    fn as_we_sing_is_a_call_only_with_something_for_the_room_to_do() {
        for said in [
            "Our hearts are lifted as we sing. Jesus is coming again.",
            "Children learn who God is as we sing. Jesus is coming again.",
            "Your life is an offering while we sing. Jesus is coming again.",
            "While we sing Amazing Grace, people are dying without Christ.",
            "As we sing It Is Well With My Soul every Sabbath, do we mean it?",
            "Stand firm as we sing. Jesus is coming again.",
            "Stand on the promises as we sing. Jesus is coming again.",
            "You get tired as we sing. Amazing Grace.",
            "Come what may as we sing. It is well with my soul.",
        ] {
            assert!(heard(said).iter().all(|found| !found.starts_with("sure")), "{said}: {:?}", heard(said));
        }
        for said in [
            "Please stand as we sing. Amazing Grace.",
            "Church, rise as we sing Amazing Grace.",
            "You may be seated as we sing Amazing Grace.",
            "Hands up while we sing Amazing Grace.",
            "As we sing Amazing Grace, please stand.",
            "While we sing Amazing Grace, the ushers will come.",
            "The offering will be taken while we sing Amazing Grace.",
            "The ushers will come forward as we sing Amazing Grace.",
            "Youth, march in while we sing Amazing Grace.",
            "As we sing Amazing Grace, I want you to come.",
            "The elders will come forward as we sing Amazing Grace.",
            "Every head bowed and every eye closed as we sing Amazing Grace.",
            "Stand on your feet as we sing Amazing Grace.",
            "Get up as we sing Amazing Grace.",
        ] {
            assert_eq!(heard(said), ["sure Amazing Grace"], "{said}");
        }
    }

    #[test]
    fn a_lower_case_title_that_ends_a_call_is_a_card() {
        for (said, title) in [
            ("Let us begin with amazing grace.", "Amazing Grace"),
            ("Shall we open with blessed assurance?", "Blessed Assurance"),
            ("The choir will close with trust and obey.", "Trust and Obey"),
            ("The offering will be taken while we sing trust and obey.", "Trust and Obey"),
        ] {
            assert_eq!(heard(said), [format!("card {title}")], "{said}");
        }
        for said in [
            "Let me end with god is love.",
            "Everything must begin with trust and obey.",
            "Let us begin with the fact that god is love.",
            "Let us begin with god is love and then see what follows.",
        ] {
            assert!(heard(said).is_empty(), "{said}: {:?}", heard(said));
        }
    }

    #[test]
    fn a_title_whose_sentence_runs_on_is_no_call() {
        for rest in [
            " with our lives, not our lips.", " every Sabbath.", " around the throne.", " forever.", " of old.",
            " in every language.", " next Sabbath.", " on Sabbath.", " because he lives.", " is free to all.",
            " one day in glory.", " with the angels.", " until Jesus comes.", " all through eternity.", " and mean it.",
            " like the redeemed.", " while we still have breath.", " Sabbath after Sabbath.", " as the redeemed of the Lord.",
            " before the throne of God.", " daily.",
        ] {
            assert!(runs_on(rest), "{rest}");
            let said = format!("Let us sing Amazing Grace{rest}");
            assert!(heard(&said).iter().all(|found| !found.starts_with("sure")), "{said}: {:?}", heard(&said));
        }
        for rest in [
            ".", ", church.", " together.", " this morning.", " from our hymnals.", " in the SDA hymnal.",
            " as the ushers come forward.", " with all our hearts.", " for the offertory.", " to close the service.",
            " softly.", " verses one and two.", " the first and last verses.", " in Twi.",
            " and then we pray.", " and remain standing.", " as we prepare for the message.", " one more time.",
            " while the offering is collected.", " until the ushers finish.", " before we pray.", " like we mean it.",
            " all together.", " with the choir.", " on our knees.", " a cappella.", " during the appeal.",
            " and then Blessed Assurance.", " in our mother tongue.",
        ] {
            assert!(!runs_on(rest), "{rest}");
            let said = format!("Let us sing Amazing Grace{rest}");
            assert_eq!(heard(&said).first().map(String::as_str), Some("sure Amazing Grace"), "{said}");
        }
        // A call for later, and one with no stop yet, are for the other checks to weigh.
        assert!(!runs_on(" at the close of the service.") && !runs_on(""));
    }
}
