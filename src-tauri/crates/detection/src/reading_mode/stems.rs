//! The words a verse and a reading of it share, whatever the translation.

use std::collections::HashMap;

/// Words that say nothing about which verse is being read: function words,
/// KJV pronouns and helpers, and the commonest verbs.
const STOPWORDS: &[&str] = &[
    "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "art", "as", "at",
    "be", "because", "been", "but", "by", "can", "could", "did", "do", "does", "doth", "don't",
    "for", "from", "had", "has", "hast", "hath", "have", "he", "her", "him", "himself", "his",
    "how", "i", "if", "in", "into", "is", "it", "its", "let's", "me", "mine", "my", "no", "nor",
    "not", "now", "o", "of", "oh", "on", "or", "our", "ours", "shall", "shalt", "she", "should",
    "so", "than", "that", "the", "thee", "their", "them", "then", "there", "these", "they",
    "thine", "this", "those", "thou", "thy", "to", "unto", "upon", "us", "was", "we", "were",
    "what", "when", "which", "who", "whom", "will", "wilt", "with", "would", "ye", "you",
    "your", "yours",
];

/// Words that mean the same thing across Bible translations, mostly the KJV
/// word and its modern ones, plus irregular forms the stemmer can't join. A
/// word the chapter doesn't use counts as any word in its group that it does.
#[rustfmt::skip]
const SAME_WORDS: &[&str] = &[
    // Irregular forms.
    "come came", "go goeth goes going went gone", "see seeth saw seen sees",
    "take taketh took taken", "give giveth gave given", "know knoweth knew known",
    "arise arose rise rose risen", "find found", "fall fell fallen", "bring brought",
    "sit sat", "stand stood", "write wrote written", "eat ate eaten", "drink drank",
    "run ran", "tell told", "hear heard heareth hearken listen", "think thought",
    "seek sought", "send sent", "lead led", "hold held", "speak spake spoke spoken",
    "say saith said", "slay slew slain kill", "smite smote strike struck hit",
    "awake awoke wake woke awaken", "man men", "woman women", "child children",
    "foot feet", "tooth teeth", "loaf loaves", "brethren brother", "ever forever",
    "israel israelites",
    // A word and its noun in "-th", which a modern reading swaps for the other. Closed.
    "broad breadth", "long length", "deep depth", "high height", "wide width",
    "strong strength", "true truth", "young youth", "warm warmth", "grow growth",
    // KJV and modern words.
    "ship boat", "pillow cushion", "master teacher rabbi", "perish drown die starve",
    "cease stop drop", "afraid fear fearful terrified frightened scared", "swine pig hog",
    "husk pod", "substance wealth property estate", "portion share", "goods property",
    "riotous wild reckless", "belly stomach", "servant slave worker", "bread food meat",
    "behold look lo", "beseech urge appeal beg plead", "mercy merciful compassion",
    "acceptable pleasing", "service worship", "prove test discern approve",
    "dwell live abide remain", "tarry wait stay", "hill mountain", "keep watch guard protect preserve",
    "evil harm", "wicked evil ungodly", "suffer let allow", "moved slip", "mourn grieve sorrow",
    "weep wept cry", "meek humble gentle", "meekness humility gentleness", "hunger hungry",
    "thirst thirsty", "fill satisfy", "obtain receive", "revile insult", "candle lamp",
    "candlestick lampstand", "bushel bowl basket", "savour saltiness taste", "trodden trample",
    "firmament expanse sky vault dome", "divide separate split", "void empty", "hover move",
    "herb plant vegetation", "yield bear produce", "fowl bird", "whale creature",
    "creep crawl", "cattle livestock", "beast animal", "dominion rule reign govern",
    "multiply increase", "replenish fill", "salvation deliverance rescue", "shew show",
    "rod staff", "stretch reach", "honour honor glory", "lame crippled cripple",
    "alms money", "leap jump", "longsuffering patience patient", "gentleness kindness",
    "temperance control", "affection passion", "lust desire", "armour armor",
    "wiles schemes", "wrestle struggle", "principality ruler", "power authority",
    "wickedness evil", "withstand resist", "loins waist", "gird belt", "shod fitted",
    "preparation readiness", "quench extinguish", "fiery flaming", "dart arrow",
    "compass surround", "beset entangle", "patience perseverance endurance",
    "despise scorn", "contradiction opposition hostility", "faint weary",
    "exalt lift", "due proper", "care anxiety worry", "vigilant alert watchful",
    "adversary enemy", "affliction suffering", "verily truly", "wherefore why",
    "straightway immediately", "wroth angry furious", "astonished amazed",
    "multitude crowd", "publican tax", "raiment clothes clothing garment",
    "strait narrow", "charity love", "tidings news", "kine cow", "ass donkey",
    "serpent snake", "sepulchre tomb", "iniquity sin guilt", "transgression sin rebellion",
    "trespass sin", "ghost spirit", "comforter advocate helper counselor",
    "harlot prostitute", "husbandman farmer tenant", "labourer laborer worker",
    "steward manager", "host army almighty", "encamp camp", "lovingkindness love",
    "hinder stern", "tribulation trouble suffering", "rejoice glory boast celebrate",
    "weary tired", "rebuke order", "mighty power", "slothful lazy", "chide accuse",
];

/// For each stem in [`SAME_WORDS`], the stems that can stand in for it.
pub(super) fn same_words() -> &'static HashMap<String, Vec<String>> {
    static SAME: std::sync::OnceLock<HashMap<String, Vec<String>>> = std::sync::OnceLock::new();
    SAME.get_or_init(|| {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for group in SAME_WORDS {
            let stems: Vec<String> = group.split(' ').map(stem).collect();
            for word in &stems {
                let others = map.entry(word.clone()).or_default();
                for other in &stems {
                    if other != word && !others.contains(other) {
                        others.push(other.clone());
                    }
                }
            }
        }
        map
    })
}

/// Content word stems of `text`, in order, repeats included.
pub(super) fn content_stems(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '\u{2019}'))
        .filter_map(|raw| {
            let word = raw.trim_matches(|c| c == '\'' || c == '\u{2019}').to_lowercase().replace('\u{2019}', "'");
            if word.len() < 2 || STOPWORDS.contains(&word.as_str()) {
                return None;
            }
            let word = word.strip_suffix("'s").unwrap_or(&word).replace('\'', "");
            Some(stem(&word))
        })
}

/// A rough stem that lets KJV and modern forms meet: "maketh", "makes" and
/// "make" all give "mak"; "enemies" and "enemy" give "enemy".
pub(super) fn stem(word: &str) -> String {
    let keep = |rest: &str| rest.len() >= 3;
    let mut base = word.to_string();
    // "cried", "cries" and "criest" all give "cry".
    if let Some(rest) = word
        .strip_suffix("ies")
        .or_else(|| word.strip_suffix("ied"))
        .filter(|r| r.len() >= 2)
    {
        base = format!("{rest}y");
    } else {
        for suffix in ["eth", "est", "ing", "ed", "es", "s"] {
            if let Some(rest) = word.strip_suffix(suffix).filter(|r| keep(r)) {
                if suffix == "s" && (rest.ends_with('s') || rest.ends_with('u')) {
                    break;
                }
                base = rest.to_string();
                if (suffix == "eth" || suffix == "est") && base.ends_with('i') {
                    base.pop();
                    base.push('y');
                }
                // "stopped" and "running" give "stop" and "run".
                let bytes = base.as_bytes();
                let n = bytes.len();
                if (suffix == "ed" || suffix == "ing")
                    && n >= 4
                    && bytes[n - 1] == bytes[n - 2]
                    && !b"lsz".contains(&bytes[n - 1])
                {
                    base.pop();
                }
                break;
            }
        }
    }
    if base.len() > 3 && base.ends_with('e') {
        base.pop();
    }
    base
}
