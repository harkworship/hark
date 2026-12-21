//! Text helpers for scripture quoted without a reference.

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
/// hath said in his heart" keeps its words.
pub fn quote_body(text: &str) -> &str {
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
    fn word_agreement_matches_word_starts() {
        let v = "But the Lord is in his holy temple: let all the earth keep silence before him.";
        let a = word_agreement("Please put your phones on silent as we enter into worship.", v).unwrap();
        assert!(a > 0.0 && a < 0.3, "{a}");
        let a = word_agreement("If you love me, you will obey my commands.", "If ye love me, keep my commandments.").unwrap();
        assert!(a >= 0.5, "{a}");
        assert_eq!(word_agreement("God is good.", "God is love."), None);
    }
}
