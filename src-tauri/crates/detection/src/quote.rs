//! Text helpers for scripture quoted without a reference.

use crate::direct::automaton::BookMatcher;
use crate::direct::parser::{chapter_ordinal, parse_spoken_number};

/// Verbs that introduce a quote: "the Bible says", "Jesus said", "it is written".
const SPEECH_VERBS: &[&str] = &[
    "say", "says", "said", "saith", "saying", "tell", "tells", "told", "telling", "write",
    "writes", "wrote", "written", "declare", "declares", "declared", "declaring", "remind",
    "reminds", "reminded", "promise", "promises", "promised",
];

/// Words that name where a quote comes from.
const SOURCES: &[&str] = &[
    "bible", "scripture", "scriptures", "word", "lord", "god", "jesus", "christ", "apostle",
    "prophet", "psalmist", "book", "somebody", "everybody", "it",
];

/// Words a cue may be followed by before the quote starts: "tells us",
/// "said unto them", "says that".
const AFTER_VERB: &[&str] = &["us", "you", "that", "unto", "to", "them", "him", "her", "me"];

/// Longest cue before the verb, in words. "Like, the Bible was saying" is 4.
const MAX_CUE_WORDS: usize = 5;

/// The quoted part of a sentence, with a leading cue such as "The Bible says,",
/// "Jesus said" or "Paul tells us" taken off. The cue is a few words ending in a
/// speech verb, and it names a source (the Bible, God, a capitalised name) or
/// ends in a comma or colon. Anything else comes back unchanged, so "The fool
/// hath said in his heart" keeps its words. Words that address the room, as
/// in "Brethren," or ", my sister.", come off too.
pub fn quote_body(text: &str) -> &str {
    drop_address(drop_cue(text))
}

/// What to search for a quote: [`quote_body`], or `None` when it keeps fewer
/// than two significant words or only names a place. A lone number like "43."
/// matches verses by accident, and so does the "amen." left of "If you have
/// your Bible, say amen."
pub fn search_text(text: &str) -> Option<&str> {
    let body = quote_body(text);
    (hark_bible::significant_word_count(body) >= 2 && !only_names_a_place(body)).then_some(body)
}

/// Words that say which chapter and verse. With no book named, one of these
/// still makes the text a reference.
const PLACE_WORDS: &[&str] = &["chapter", "chapters", "verse", "verses"];

/// Words that send the room to a place in the Bible and quote nothing from it.
const OPENING_WORDS: &[&str] = &[
    "open", "opening", "turn", "turning", "go", "going", "read", "reading", "look", "looking",
    "find", "take", "bible", "bibles", "scripture", "scriptures", "book", "letter", "epistle",
    "gospel", "let", "please", "together", "today", "good", "morning", "evening", "tonight",
    "church", "next", "through",
];

/// Whether the text names a book, chapter or verse and says nothing else, as
/// in "Open your Bibles to the Book of Romans" or "Let us read verse 18". The
/// KJV ends that letter "Written to the Romans from Corinthus", so the name
/// alone would find its last verse.
fn only_names_a_place(text: &str) -> bool {
    let books = BookMatcher::shared().find_books(text);
    let is_place = |word: &str| PLACE_WORDS.contains(&bare(word).as_str());
    (!books.is_empty() || word_spans(text).any(|(_, word)| is_place(word)))
        && word_spans(text).all(|(at, word)| {
            books.iter().any(|b| at < b.end && b.start < at + word.len())
                || hark_bible::significant_word_count(word) == 0
                || is_place(word)
                || is_number(word)
                || OPENING_WORDS.contains(&bare(word).as_str())
        })
}

/// Whether a word is a number: "16", "5:16,", "sixteen", "twenty-eighth".
fn is_number(word: &str) -> bool {
    word.split(|c: char| !c.is_alphanumeric()).filter(|part| !part.is_empty()).all(|part| {
        part.bytes().all(|b| b.is_ascii_digit())
            || parse_spoken_number(part).is_some()
            || chapter_ordinal(part).is_some()
    })
}

fn drop_cue(text: &str) -> &str {
    let words: Vec<(usize, &str)> = word_spans(text).take(MAX_CUE_WORDS + 4).collect();
    for (i, &(_, word)) in words.iter().enumerate().take(MAX_CUE_WORDS + 1) {
        let clean = bare(word);
        if !SPEECH_VERBS.contains(&clean.as_str()) {
            continue;
        }
        let cue = &words[..i];
        let named = cue.iter().enumerate().any(|(j, &(_, w))| {
            let b = bare(w);
            SOURCES.contains(&b.as_str()) || (j > 0 && w.starts_with(char::is_uppercase))
                || (j == 0 && is_name(w))
        });
        // Skip "us", "unto them" and the like after the verb.
        let mut end = i;
        let mut punct = ends_clause(word);
        while !punct && end + 1 < words.len() && end < i + 2 {
            let next = words[end + 1].1;
            if !AFTER_VERB.contains(&bare(next).as_str()) {
                break;
            }
            end += 1;
            punct = ends_clause(next);
        }
        if !(named || punct) {
            return text;
        }
        let (start, last) = words[end];
        let rest = text[start + last.len()..].trim_start_matches(|c: char| c.is_whitespace() || ",:;".contains(c));
        // A cue with nothing after it, as in "Somebody say," on its own.
        return if bare_words(rest) == 0 { text } else { rest };
    }
    text
}

/// Verbs that bring in someone's words in a story: "the jailer asked them,",
/// "Mary answered,", "my mother taught me that". English has a small, fixed
/// set of these verbs of saying, asking, calling out, praying, singing,
/// writing, reading and believing, so this list is closed. Inflections are
/// matched by [`is_reporting`], so "prays", "prayed" and "praying" all count.
const REPORTING: &[&str] = &[
    "say", "tell", "speak", "ask", "answer", "reply", "respond", "cry", "call", "shout", "yell",
    "scream", "whisper", "murmur", "mutter", "exclaim", "announce", "declare", "proclaim",
    "preach", "pray", "sing", "chant", "read", "write", "quote", "recite", "repeat", "add",
    "explain", "insist", "warn", "beg", "plead", "confess", "command", "order", "urge",
    "remind", "promise", "teach", "believe", "know", "learn", "remember", "think", "agree",
    "admit", "sigh", "groan",
];

/// Past forms of [`REPORTING`] that don't end in "ed".
const REPORTING_IRREGULAR: &[&str] = &[
    "said", "saith", "told", "spoke", "spake", "spoken", "wrote", "written", "sang", "sung",
    "knew", "known", "taught", "thought", "learnt", "besought",
];

/// Most words between a reporting verb and the comma that ends the lead-in:
/// "wrote on the board in big letters," is six.
const MAX_LEAD_TAIL: usize = 6;

/// The quote after a story lead-in, when the sentence has one: "Every morning
/// my mother would pray, Search me, O God" gives "Search me, O God". A
/// lead-in ends in a reporting verb and up to a few more words, then a comma
/// or colon ("Esther sent word, ", "the jailer asked them,"), or "that"
/// ("my pastor reminded us that"), or "unto him" and a capital, as Whisper
/// writes "said unto him Lord I believe". The last lead-in wins. `None` when
/// there is none or the quote after it is too short to search.
pub fn after_lead_in(text: &str) -> Option<&str> {
    let words: Vec<(usize, &str)> = word_spans(text).collect();
    // From the last lead-in back, so one inside the quote itself ("which told
    // me all things that ever I did") that leaves too little falls back.
    // A reporting word after "his", "the" or "a" is a noun: "keeping his
    // promise, as some".
    let verb = |i: usize| is_reporting(words[i].1) && (i == 0 || !DETERMINERS.contains(&bare(words[i - 1].1).as_str()));
    (0..words.len()).rev().filter(|&i| verb(i)).find_map(|i| {
        let at = lead_in_end(&words, i)?;
        let rest = text[at..].trim_start_matches(|c: char| c.is_whitespace() || ",:;".contains(c));
        let rest = drop_address(rest);
        (hark_bible::significant_word_count(rest) >= 2).then_some(rest)
    })
}

/// Words that put a noun next: "his promise", "the answer", "a call".
const DETERMINERS: &[&str] = &[
    "a", "an", "the", "his", "her", "my", "your", "our", "their", "its", "this", "that", "these",
    "those", "every", "no", "whose", "thy", "thine",
];

/// Who a verb is said to. Only after one of these does a capital start the
/// quote, so "speak to Peter about it" stays whole.
const OBJECTS: &[&str] = &["us", "you", "them", "him", "her", "me"];

/// Byte offset where the quote starts after the reporting verb at `i`.
fn lead_in_end(words: &[(usize, &str)], i: usize) -> Option<usize> {
    let end = |j: usize| words[j].0 + words[j].1.len();
    // "said unto him Lord I believe": a capital after the words a verb takes.
    let mut k = i + 1;
    while k < words.len() && k <= i + 2 && !ends_clause(words[k - 1].1) && AFTER_VERB.contains(&bare(words[k].1).as_str()) {
        k += 1;
    }
    let to_someone = k > i + 1 && OBJECTS.contains(&bare(words[k - 1].1).as_str());
    if to_someone && k < words.len() && !ends_clause(words[k - 1].1) && words[k].1.starts_with(char::is_uppercase) {
        return Some(words[k].0);
    }
    for j in i..words.len().min(i + MAX_LEAD_TAIL + 1) {
        let w = words[j].1;
        if j > i && w == "that" {
            return Some(end(j));
        }
        if w.ends_with([',', ':']) {
            return (j + 1 < words.len()).then(|| end(j));
        }
        if w.ends_with(['.', '?', '!', ';']) {
            return None;
        }
    }
    None
}

/// Whether a word is one of the [`REPORTING`] verbs in any form: "prays",
/// "cried", "begged", "quoting", "teaches".
fn is_reporting(word: &str) -> bool {
    let b = bare(word);
    if REPORTING.contains(&b.as_str()) || REPORTING_IRREGULAR.contains(&b.as_str()) {
        return true;
    }
    ["ing", "ed", "es", "s", "d"].iter().any(|suffix| {
        let Some(stem) = b.strip_suffix(suffix) else { return false };
        let mut forms = vec![stem.to_string(), format!("{stem}e")];
        if let Some(s) = stem.strip_suffix('i') {
            forms.push(format!("{s}y"));
        }
        // A doubled last letter ("begg" in "begged"). Only ASCII doubles, so the cut is never
        // inside a character ("丸s" ends in two equal bytes).
        let bytes = stem.as_bytes();
        if bytes.len() > 2 && bytes[bytes.len() - 1].is_ascii() && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] {
            forms.push(stem[..stem.len() - 1].to_string());
        }
        forms.iter().any(|f| f.len() > 2 && REPORTING.contains(&f.as_str()))
    })
}

/// Words a preacher calls the room by, or says to get its attention, before or
/// after a quote: "Brethren, the joy of the Lord is your strength."
const ADDRESS: &[&str] = &[
    "brethren", "brothers", "brother", "sisters", "sister", "church", "beloved", "saints",
    "friends", "friend", "family", "people", "children", "everybody", "everyone",
    "congregation", "folks", "listen", "remember", "look", "amen", "hallelujah", "yes", "well",
    "now",
];

/// Words that may come before an address: "my dear friends", "and church".
const BEFORE_ADDRESS: &[&str] = &["my", "dear", "o", "oh", "and", "so"];

/// Names a prayer calls on God by, and words that may come before one, as in
/// "Heavenly Father," or "Oh Lord Jesus,".
const GOD: &[&str] = &["lord", "father", "god", "jesus", "spirit", "abba"];
const BEFORE_GOD: &[&str] = &["o", "oh", "dear", "heavenly", "holy", "almighty", "gracious", "our", "my"];

/// Whether a sentence opens by calling on God, as a prayer does: "Father, we
/// lift up the sick", "Holy Spirit, fill this place".
pub fn calls_on_god(text: &str) -> bool {
    for word in text.split_whitespace().take(3) {
        let b = bare(word);
        if GOD.contains(&b.as_str()) && word.ends_with([',', '!']) {
            return true;
        }
        if !(GOD.contains(&b.as_str()) || BEFORE_GOD.contains(&b.as_str())) {
            return false;
        }
    }
    false
}

/// Fewest words a quote keeps once the address is off, so "Church, amen." or
/// "Thank you, everyone." stay whole.
const MIN_QUOTE_WORDS: usize = 3;

/// Takes off an address at the start, which ends in punctuation within the
/// first four words ("My dear friends,", "Listen, church,"), and one after a
/// last comma (", beloved.", ", my brothers and sisters!"). A verse that opens with an
/// address itself, as "Children, obey your parents", loses that word and
/// still matches.
fn drop_address(mut text: &str) -> &str {
    loop {
        let words: Vec<(usize, &str)> = word_spans(text).take(5).collect();
        let mut cut = None;
        for (i, &(_, word)) in words.iter().take(4).enumerate() {
            let b = bare(word);
            let address = ADDRESS.contains(&b.as_str());
            if address && word.ends_with([',', ':', ';', '!']) {
                cut = Some(i);
                break;
            }
            if !(address || (BEFORE_ADDRESS.contains(&b.as_str()) && i + 1 < words.len())) {
                break;
            }
        }
        let Some(i) = cut else { break };
        let (start, word) = words[i];
        let rest = text[start + word.len()..].trim_start_matches(|c: char| c.is_whitespace() || ",:;!".contains(c));
        if bare_words(rest) < MIN_QUOTE_WORDS {
            break;
        }
        text = rest;
    }
    if let Some(comma) = text.rfind(',') {
        let tail: Vec<&str> = text[comma + 1..].split_whitespace().collect();
        let last = tail.last().map(|w| w.trim_end_matches(['.', '!', '?']));
        // ", church", ", my brother", ", my brothers and sisters".
        let addressed = tail.len() <= 4
            && last.is_some_and(is_address)
            && tail[..tail.len() - 1]
                .iter()
                .all(|w| is_address(w) || BEFORE_ADDRESS.contains(&w.to_lowercase().as_str()));
        if addressed && bare_words(&text[..comma]) >= MIN_QUOTE_WORDS {
            return &text[..comma];
        }
    }
    text
}

/// One whole address word, with no other marks on it.
fn is_address(word: &str) -> bool {
    word.chars().all(char::is_alphabetic) && ADDRESS.contains(&word.to_lowercase().as_str())
}

/// A capitalised first word that names someone, as Whisper writes "Paul said"
/// or "Moses told them". Common sentence openers are capitalised too, so a
/// short list of them doesn't count.
fn is_name(word: &str) -> bool {
    const OPENERS: &[&str] = &[
        "the", "and", "but", "so", "as", "like", "now", "then", "a", "he", "she", "they", "we",
        "i", "you", "it", "for", "if", "when", "this", "that", "there", "thus", "remember",
    ];
    word.starts_with(char::is_uppercase) && !OPENERS.contains(&bare(word).as_str())
}

fn ends_clause(word: &str) -> bool {
    word.ends_with([',', ':', ';'])
}

fn bare(word: &str) -> String {
    word.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn bare_words(text: &str) -> usize {
    text.split_whitespace().filter(|w| !bare(w).is_empty()).count()
}

/// Byte offset and text of each whitespace-separated word.
fn word_spans(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.split_whitespace().map(move |w| (w.as_ptr() as usize - text.as_ptr() as usize, w))
}

/// Words too common in sermons and in the Bible to show that a sentence and a
/// verse agree.
const COMMON: &[&str] = &[
    "god", "lord", "jesus", "christ", "said", "says", "say", "unto", "thee", "thou", "thy",
    "thine", "ye", "hath", "shall", "will", "would", "every", "one", "man", "men", "come",
    "came", "things", "thing", "also", "made", "make", "know", "let", "day", "today", "people",
    "church", "good", "great", "him", "his", "her", "our", "your", "their", "them", "they",
    "you", "with", "for", "from", "that", "this", "these", "those", "which", "who", "what",
    "when", "there", "then", "than", "not", "nor", "but", "and", "are", "was", "were", "have",
    "has", "had", "the", "all", "any", "can", "into", "upon", "out", "now", "here", "even",
    "just", "very", "like", "about", "because", "before", "after", "over", "under", "again",
    "more", "most", "some", "such", "only", "own", "same", "too", "she", "its", "may", "might",
    "must", "should", "could", "did", "does", "doing", "done", "been", "being", "how", "why",
    "where", "whom", "whose", "yet", "ever", "never", "always", "don't", "dont",
];

/// Share of the sentence's telling words that the verse also uses, from 0 to 1.
/// Words match on a shared start, so "silent" meets "silence" and "commands"
/// meets "commandments". `None` when the sentence has no telling words.
pub fn word_agreement(sentence: &str, verse: &str) -> Option<f64> {
    let verse_words: Vec<String> = telling_words(verse).collect();
    let mut total = 0u32;
    let mut found = 0u32;
    for w in telling_words(sentence) {
        total += 1;
        if verse_words.iter().any(|v| same_stem(&w, v)) {
            found += 1;
        }
    }
    (total > 0).then(|| f64::from(found) / f64::from(total))
}

/// Share of the sentence's words that the verse has in the same order, from
/// 0 to 1, small words included. It tells apart two verses that share the
/// same telling words: "When I am afraid, I will put my trust in you" keeps
/// seven words in order with "What time I am afraid, I will trust in thee"
/// and four with "In God have I put my trust: I will not be afraid".
pub fn word_order_agreement(sentence: &str, verse: &str) -> f64 {
    let said: Vec<String> = sentence.split_whitespace().map(bare).filter(|w| !w.is_empty()).collect();
    let verse: Vec<String> = verse.split_whitespace().map(bare).filter(|w| !w.is_empty()).collect();
    if said.is_empty() {
        return 0.0;
    }
    // Longest common subsequence, one row at a time.
    let mut row = vec![0usize; verse.len() + 1];
    for w in &said {
        let mut diagonal = 0;
        for (j, v) in verse.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = if same_stem(w, v) { diagonal + 1 } else { above.max(row[j]) };
            diagonal = above;
        }
    }
    #[expect(clippy::cast_precision_loss, reason = "word counts are small")]
    let share = row[verse.len()] as f64 / said.len() as f64;
    share
}

fn telling_words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !c.is_alphanumeric() && c != '\'')
        .map(|w| w.trim_matches('\'').to_lowercase())
        .filter(|w| w.len() >= 3 && !COMMON.contains(&w.as_str()))
}

/// Same word, or both at least four letters and one starts the other within
/// its first five letters.
fn same_stem(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let n = a.len().min(b.len());
    n >= 4 && a.as_bytes()[..n.min(5)] == b.as_bytes()[..n.min(5)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_body_drops_leading_cues() {
        let cases = [
            ("The Bible says, for all have sinned.", "for all have sinned."),
            ("Jesus said in this world you will have trouble.", "in this world you will have trouble."),
            ("God says he will never leave you.", "he will never leave you."),
            ("Paul tells us the weapons we fight with are not of this world.", "the weapons we fight with are not of this world."),
            ("Like, the Bible was saying, if we confess our sins.", "if we confess our sins."),
            ("Somebody say, This is the day.", "This is the day."),
            ("As it is written, the just shall live by faith.", "the just shall live by faith."),
            ("Moses told them, be strong and of a good courage.", "be strong and of a good courage."),
            ("Jesus said unto her, I am the resurrection.", "I am the resurrection."),
        ];
        for (input, want) in cases {
            assert_eq!(quote_body(input), want, "{input}");
        }
    }

    #[test]
    fn quote_body_keeps_sentences_without_a_cue() {
        for text in [
            "I can do all things through Christ which strengtheneth me.",
            "The fool hath said in his heart there is no God.",
            "Somebody say,",
            "We said goodbye to our friends after the service on Sunday afternoon.",
            "I told my wife about the conference.",
        ] {
            assert_eq!(quote_body(text), text, "{text}");
        }
    }

    #[test]
    fn quote_body_drops_an_address_to_the_room() {
        let cases = [
            ("Brethren, the joy of the Lord is your strength.", "the joy of the Lord is your strength."),
            ("Brothers and sisters, the Lord is my shepherd.", "the Lord is my shepherd."),
            ("My dear friends, weeping may endure for a night.", "weeping may endure for a night."),
            ("Listen, church, God is our refuge and strength.", "God is our refuge and strength."),
            ("Saints, the name of the Lord is a strong tower.", "the name of the Lord is a strong tower."),
            ("Be still and know that I am God, my brother.", "Be still and know that I am God"),
            ("The joy of the Lord is your strength, church!", "The joy of the Lord is your strength"),
            ("Church, the Bible says, cast all your care upon him.", "cast all your care upon him."),
            ("Prayer changes things, my brothers and sisters.", "Prayer changes things"),
            ("Love never fails, brothers and sisters!", "Love never fails"),
            ("God is our refuge, my dear friends.", "God is our refuge"),
        ];
        for (input, want) in cases {
            assert_eq!(quote_body(input), want, "{input}");
        }
    }

    #[test]
    fn quote_body_keeps_words_that_only_look_like_an_address() {
        for text in [
            "Church, amen.",
            "Thank you, everyone.",
            "Behold, I stand at the door and knock.",
            "Now the God of hope fill you with all joy.",
            "Peace I leave with you, my peace I give unto you.",
            "Go ye therefore, and teach all nations.",
            "Our children need a church family.",
        ] {
            assert_eq!(quote_body(text), text, "{text}");
        }
    }

    #[test]
    fn search_text_skips_what_has_too_few_words_once_the_cue_is_off() {
        assert_eq!(search_text("If you have your Bible, say amen."), None);
        assert_eq!(search_text("Somebody say, hallelujah!"), None);
        assert_eq!(search_text("43."), None);
        assert_eq!(search_text("The Bible says, Jesus wept."), Some("Jesus wept."));
        assert_eq!(search_text("Jesus said, love one another."), Some("love one another."));
    }

    #[test]
    fn search_text_skips_a_sentence_that_only_opens_a_book() {
        // The KJV's last verse of Romans ends "Written to the Romans from Corinthus", so the
        // book's name alone found that verse.
        for call in [
            "Open your Bibles to the Book of Romans.",
            "Turn with me to the letter to the Philippians.",
            "Let us go to the book of First Corinthians this morning.",
            "Please open your Bible with me to the gospel of John.",
            "And we read from the book of Obadiah today.",
        ] {
            assert_eq!(search_text(call), None, "{call}");
        }
    }

    #[test]
    fn search_text_skips_a_sentence_that_only_names_a_verse() {
        // "to 1 Thessalonians 5 verse 16." found 1 Thessalonians 1:1 by the book's name, and it
        // was listed under the verse that was called.
        for call in [
            "to 1 Thessalonians 5 verse 16.",
            "Good morning church, please open your Bibles to 1 Thessalonians 5:16.",
            "First Thessalonians chapter five, verse sixteen.",
            "Turn with me to Romans, the eighth chapter and the twenty-eighth verse.",
            "Let us read verse eighteen.",
            "Now go to the next chapter, verses 3 to 7.",
        ] {
            assert_eq!(search_text(call), None, "{call}");
        }
    }

    #[test]
    fn search_text_keeps_a_quote_that_follows_its_reference() {
        for quote in [
            "John 3 verse 16, for God so loved the world.",
            "Verse 16, rejoice evermore.",
            "Romans chapter 8 verse 28, all things work together for good.",
            "First John chapter four, verse eight, God is love.",
            "Two are better than one.",
        ] {
            assert!(search_text(quote).is_some(), "{quote}");
        }
    }

    #[test]
    fn search_text_keeps_a_quote_that_names_a_book() {
        for quote in [
            "Romans tells us all have sinned and come short of the glory of God.",
            "In the book of Romans, there is therefore now no condemnation.",
            "After this opened Job his mouth, and cursed his day.",
            "Open thou mine eyes, that I may behold wondrous things out of thy law.",
            "This book of the law shall not depart out of thy mouth.",
        ] {
            assert!(search_text(quote).is_some(), "{quote}");
        }
    }

    #[test]
    fn after_lead_in_finds_the_quote_after_a_story() {
        let cases = [
            ("At the funeral the widow stood up and said, The Lord gave, and the Lord hath taken away.", "The Lord gave, and the Lord hath taken away."),
            ("Jesus told Martha, I am the resurrection and the life.", "I am the resurrection and the life."),
            ("Every morning my mother would pray, Search me, O God, and know my heart.", "Search me, O God, and know my heart."),
            ("The jailer came in trembling and asked them, Sirs, what must I do to be saved?", "Sirs, what must I do to be saved?"),
            ("Then the man answered and said unto him Lord I believe help thou mine unbelief.", "Lord I believe help thou mine unbelief."),
            ("My pastor reminded us that God opposes the proud.", "God opposes the proud."),
            ("When the stones flew, Stephen cried out, Lord, lay not this sin to their charge.", "Lord, lay not this sin to their charge."),
            ("She begged him: have mercy on me, O Lord.", "have mercy on me, O Lord."),
            ("The woman ran into the town calling, Come, see a man, which told me all things that ever I did.", "Come, see a man, which told me all things that ever I did."),
            ("A missionary taught me that the Lord is not slow in keeping his promise, as some count slowness.", "the Lord is not slow in keeping his promise, as some count slowness."),
        ];
        for (input, want) in cases {
            assert_eq!(after_lead_in(input), Some(want), "{input}");
        }
    }

    #[test]
    fn after_lead_in_leaves_sentences_without_one() {
        for text in [
            "I can do all things through Christ which strengtheneth me.",
            "When I am afraid, I will put my trust in you.",
            "The mechanic told me, brakes.",
            "We prayed for an hour. Then we left, all of us together.",
            "Jesus told Martha I am the resurrection.",
            "Our first goal is to speak to Peter about the second item.",
            "My grandmother would sing in the kitchen every evening while cooking.",
        ] {
            assert_eq!(after_lead_in(text), None, "{text}");
        }
    }

    #[test]
    fn is_reporting_matches_inflections() {
        for w in ["said", "prays", "prayed", "praying", "cried", "cries", "begged", "quoted", "teaches", "Answered,", "taught"] {
            assert!(is_reporting(w), "{w}");
        }
        for w in ["sad", "not", "begun", "the", "bedside", "reader", "丸s", "丸ed", "ẞéd"] {
            assert!(!is_reporting(w), "{w}");
        }
    }

    #[test]
    fn calls_on_god_finds_a_prayer() {
        for text in [
            "Father, we lift up the sick in our congregation.",
            "Heavenly Father, bless this food.",
            "Oh Lord Jesus, have mercy on us.",
            "Holy Spirit, fill this place with your glory.",
            "Lord! Hear our cry.",
        ] {
            assert!(calls_on_god(text), "{text}");
        }
        for text in [
            "The Lord is my shepherd.",
            "Father Abraham had many sons.",
            "God is our refuge and strength.",
            "Lord of lords and King of kings.",
            "Jesus wept.",
            "My dear friends, God is faithful.",
        ] {
            assert!(!calls_on_god(text), "{text}");
        }
    }

    #[test]
    fn word_order_agreement_prefers_the_verse_said_in_order() {
        let said = "When I am afraid, I will put my trust in you.";
        let near = word_order_agreement(said, "What time I am afraid, I will trust in thee.");
        let far = word_order_agreement(said, "In God have I put my trust: I will not be afraid what flesh can do unto me.");
        assert!(near > far + 0.2, "{near} {far}");
        assert_eq!(word_order_agreement("", "anything"), 0.0);
    }

    #[test]
    fn word_agreement_matches_word_starts() {
        let v = "But the Lord is in his holy temple: let all the earth keep silence before him.";
        let a = word_agreement("Please put your phones on silent as we enter into worship.", v).unwrap();
        assert!(a > 0.0 && a < 0.3, "{a}");
        let a = word_agreement("If you love me, you will obey my commands.", "If ye love me, keep my commandments.").unwrap();
        assert!(a >= 0.5, "{a}");
        assert_eq!(word_agreement("God is good.", "God is love."), None);
    }
}
