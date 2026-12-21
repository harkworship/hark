//! Finds the installed song titles said word for word in a fragment, with no cue needed.
//!
//! A cue list never covers every way a title is brought in ("the organ carries", "kindly
//! start off"), so this reads what the run itself shows: that it is a whole installed
//! title, how Whisper cased it, and whether music was talked about in this fragment or the
//! one before. Only a run that is a whole title is looked at, so the app's lookup is one
//! exact match per run and sermon text almost never gets that far.

use std::collections::HashMap;

/// A title's words as matched, and the title as installed.
type Entry = (Box<[String]>, String);

/// Every installed title, keyed by its first word, for the spotter to scan fragments with.
#[derive(Debug, Default)]
pub struct TitleIndex {
    by_first: HashMap<String, Vec<Entry>>,
    len: usize,
}

impl TitleIndex {
    /// Builds the index from every installed title. A one-word title ("Redeemed!") is left
    /// out: a single word is said in sermons too often to mean a song.
    pub fn new<I, S>(titles: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut by_first: HashMap<String, Vec<Entry>> = HashMap::new();
        let mut len = 0;
        for title in titles {
            let title = title.as_ref();
            let words: Box<[String]> = words(title).map(|w| key(w.text)).collect();
            if words.len() < 2 {
                continue;
            }
            let list = by_first.entry(words[0].clone()).or_default();
            if list.iter().any(|(have, _)| *have == words) {
                continue;
            }
            list.push((words, title.trim().to_string()));
            len += 1;
        }
        Self { by_first, len }
    }

    /// How many distinct titles it holds.
    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The longest title that starts at word `at`, and how many words it has.
    fn longest_at(&self, keys: &[String], at: usize) -> Option<(usize, &str)> {
        let list = self.by_first.get(&keys[at])?;
        list.iter()
            .filter(|(words, _)| keys[at..].starts_with(words))
            .max_by_key(|(words, _)| words.len())
            .map(|(words, title)| (words.len(), title.as_str()))
    }
}

/// The text after the last sentence end, so talk in an earlier sentence is left behind.
fn last_sentence(text: &str) -> &str {
    let body = text.trim_end().trim_end_matches(['.', '!', '?']);
    body.rfind(['.', '!', '?']).map_or(body, |stop| &body[stop + 1..])
}

/// A title heard in a fragment, and whether it may be queued or is only a card.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Heard {
    /// The installed title, as the hymnal writes it.
    pub title: String,
    pub sure: bool,
}

/// Words that put a title in a song's world when said in the fragment or the one before.
/// Closed: it names singing, a song's kinds and parts, and who plays or sings them.
const MUSIC: &[&str] = &[
    "sing", "sings", "singing", "song", "songs", "hymn", "hymns", "hymnal", "hymnals",
    "hymnbook", "hymnbooks", "choir", "choirs", "chorus", "choruses", "play", "plays", "playing",
    "pianist", "piano", "organ", "organist", "keyboard", "keyboards", "band", "praise", "worship",
    "processional", "recessional", "offertory", "anthem", "solo", "soloist", "quartet", "duet",
    "trio", "melody", "tune", "refrain", "music", "musicians", "instrumentalists",
    "instrumentalist", "prelude", "postlude", "doxology", "hum", "humming", "chant", "render",
    "minister", "voices", "singers", "accompanist", "accompanists", "trumpet", "trumpets", "brass",
    "strings", "guitar", "drummer", "drums",
];
/// Music words a sermon also says about God: "We worship the Rock of Ages", "render praise to
/// the King". With no other music talk they make a title a card, never sure.
const SAID_OF_GOD: &[&str] = &["worship", "praise", "minister", "render"];
/// Words a title can hold in capitals in any sentence, so they show nothing about casing.
const PROPER: &[&str] = &[
    "i", "god", "jesus", "lord", "christ", "spirit", "father", "savior", "king", "holy", "zion",
    "calvary", "bethlehem", "jerusalem", "gilead", "jehovah", "immanuel", "emmanuel", "israel",
    "galilee", "jordan", "canaan", "master", "heaven",
];
/// Pronouns Whisper may capitalise when they mean God, so they show nothing either.
const PRONOUNS: &[&str] = &["he", "him", "his", "thee", "thou", "thy", "you", "your", "me", "my", "o", "oh"];
/// Small words that title case leaves lower. One in capitals is a strong sign of a title.
const SMALL: &[&str] = &[
    "a", "an", "the", "and", "or", "but", "nor", "of", "on", "in", "to", "at", "by", "for", "as",
    "with", "from", "upon", "unto", "into", "over", "thee", "thou", "than", "that", "through",
    "is", "my", "me", "o", "oh",
];
/// A negation before the title: "we won't sing Amazing Grace".
const NEGATIONS: &[&str] = &["not", "don't", "won't", "never", "didn't", "can't", "cannot", "no"];
/// Talk about a song rather than a call to it: what was sung, written or said.
const TALK: &[&str] = &[
    "sang", "sung", "played", "hummed", "wrote", "written", "composed", "said", "says",
    "practised", "practiced", "remember", "remembers", "remembered", "loved", "was", "were",
    "had", "did", "yesterday",
];
/// Whose song it is: "my Amazing Grace" is a story.
const POSSESSIVES: &[&str] = &["his", "my", "your", "her", "their", "its"];
/// British spellings a title may be written either way in.
const SPELLINGS: &[(&str, &str)] =
    &[("saviour", "savior"), ("labour", "labor"), ("honour", "honor"), ("colour", "color")];

struct Word<'a> {
    text: &'a str,
    start: usize,
    end: usize,
}

/// The words of `text`, apostrophes kept inside ("Lord's") and dropped at the ends ("'Tis").
fn words(text: &str) -> impl Iterator<Item = Word<'_>> {
    let mut at = 0;
    std::iter::from_fn(move || {
        let rest = &text[at..];
        let start = at + rest.find(char::is_alphanumeric)?;
        let len = text[start..]
            .find(|ch: char| !(ch.is_alphanumeric() || ch == '\'' || ch == '’'))
            .unwrap_or(text.len() - start);
        let word = text[start..start + len].trim_end_matches(['\'', '’']);
        at = start + len;
        Some(Word { text: word, start, end: start + word.len() })
    })
}

/// A word as the index keys it: lowercase, one apostrophe, one spelling.
fn key(word: &str) -> String {
    let lower = word.to_lowercase().replace('’', "'");
    SPELLINGS.iter().find(|(uk, _)| *uk == lower).map_or(lower, |(_, us)| (*us).to_string())
}

fn among(word: &str, list: &[&str]) -> bool {
    list.contains(&word)
}

fn capital(word: &str) -> bool {
    word.starts_with(char::is_uppercase)
}

/// How the words of a run were cased, leaving out a first word that opens the sentence.
enum Casing {
    /// Every telling word in capitals, with `capitals` of them: "Lead On, O King Eternal".
    Title { capitals: usize },
    /// No word that tells either way: "Holy, Holy, Holy".
    Neutral,
    /// A telling word in lower case: "great is thy faithfulness".
    Lower,
}

fn casing(run: &[Word], opens_sentence: bool) -> Casing {
    let (mut capitals, mut lower) = (0, 0);
    for (at, word) in run.iter().enumerate() {
        if at == 0 && opens_sentence {
            continue;
        }
        let key = key(word.text);
        let base = key.strip_suffix("'s").unwrap_or(&key);
        if among(base, PROPER) || among(base, PRONOUNS) {
            continue;
        }
        if among(&key, SMALL) {
            capitals += usize::from(at > 0 && capital(word.text));
        } else if capital(word.text) {
            capitals += 1;
        } else {
            lower += 1;
        }
    }
    match (lower, capitals) {
        (0, 0) => Casing::Neutral,
        (0, capitals) => Casing::Title { capitals },
        _ => Casing::Lower,
    }
}

/// The installed titles said word for word in `text`, each as sure or as a card. `before`
/// is the fragment before, whose music talk counts for this one. A run with no music talk
/// near it needs title casing and two capitals to be even a card; only one with music talk,
/// title casing, and nothing past, asked or owned about it is sure.
pub(super) fn heard_titles(index: &TitleIndex, text: &str, before: &str) -> Vec<Heard> {
    let all: Vec<Word> = words(text).collect();
    let keys: Vec<String> = all.iter().map(|w| key(w.text)).collect();
    let mut found = Vec::new();
    let mut at = 0;
    while at < all.len() {
        let Some((len, title)) = index.longest_at(&keys, at) else {
            at += 1;
            continue;
        };
        let end = at + len;
        if let Some(sure) = level(text, &all, &keys, at, end, before) {
            found.push(Heard { title: title.to_string(), sure });
        }
        at = end;
    }
    found
}

/// `Some(true)` for sure, `Some(false)` for a card, `None` for talk.
fn level(text: &str, all: &[Word], keys: &[String], at: usize, end: usize, before: &str) -> Option<bool> {
    let (first, final_) = (&all[at], &all[end - 1]);
    let refuses = |w: &String| among(w, NEGATIONS) || among(w, TALK);
    // Only the run's own sentence says whether it is talk: "That was lovely. Now sing it."
    let opened = text[..first.start].rfind(['.', '!', '?']).map_or(0, |stop| stop + 1);
    let mut own = all[..at].iter().zip(keys).filter(|(w, _)| w.start >= opened);
    if own.any(|(_, k)| refuses(k)) {
        return None;
    }
    // "The choir sang." then "Joy to the World." is the same talk.
    let last: Vec<String> = words(before).map(|w| key(w.text)).collect();
    let said_last = words(last_sentence(before)).any(|w| refuses(&key(w.text)));
    if at == 0 && said_last {
        return None;
    }
    let music_words = || keys.iter().chain(&last).filter(|w| among(w, MUSIC));
    let music = music_words().next().is_some();
    let of_songs = music_words().any(|w| !among(w, SAID_OF_GOD));
    let starts_sentence = |w: &Word| {
        let lead = text[..w.start].trim_end();
        lead.is_empty() || lead.ends_with(['.', '!', '?'])
    };
    let opens_sentence = starts_sentence(first);
    let next = all.get(end);
    let glued = |from: usize, to: usize| text[from..to].trim().is_empty();
    let next_glued = next.is_some_and(|n| glued(final_.end, n.start));
    // "Higher Ground Ministries" or "Pastor Rock of Ages": the run is part of a longer name.
    let in_name = next_glued && next.is_some_and(|n| capital(n.text))
        || at > 1
            && glued(all[at - 1].end, first.start)
            && capital(all[at - 1].text)
            && !starts_sentence(&all[at - 1])
            && !among(&keys[at - 1], PROPER);
    if in_name {
        return music.then_some(false);
    }
    // "Rock of Ages of old" goes on past the title.
    let goes_on = next_glued && next.is_some_and(|n| n.text.eq_ignore_ascii_case("of"));
    let rest = &text[final_.end..];
    let asked = rest.find(['.', '!', '?']).is_some_and(|stop| rest[stop..].starts_with('?'));
    let owned = at > 0 && among(&keys[at - 1], POSSESSIVES);
    let len = end - at;
    match casing(&all[at..end], opens_sentence) {
        Casing::Title { capitals } => {
            if of_songs && !goes_on && !asked && !owned {
                Some(true)
            } else {
                (music || capitals >= 2 && len >= 3).then_some(false)
            }
        }
        Casing::Neutral => music.then_some(false),
        // A lower-case title is only a card, long, with music talk, and the last thing said.
        Casing::Lower => (music && len >= 4 && next.is_none()).then_some(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index() -> TitleIndex {
        TitleIndex::new([
            "Amazing Grace",
            "Bringing in the Sheaves",
            "Lead On, O King Eternal",
            "Higher Ground",
            "Holy, Holy, Holy",
            "Great Is Thy Faithfulness",
            "Rock of Ages",
            "Redeemed!",
            "The Lord's My Shepherd",
            "Spirit of the Living God",
            "Joy to the World",
        ])
    }

    fn heard(text: &str, before: &str) -> Vec<(String, bool)> {
        heard_titles(&index(), text, before).into_iter().map(|h| (h.title, h.sure)).collect()
    }

    fn sure(title: &str) -> Vec<(String, bool)> {
        vec![(title.to_string(), true)]
    }

    fn card(title: &str) -> Vec<(String, bool)> {
        vec![(title.to_string(), false)]
    }

    #[test]
    fn a_title_cased_title_with_music_talk_is_sure_whatever_the_cue() {
        assert_eq!(heard("Lift your voices with Bringing in the Sheaves.", ""), sure("Bringing in the Sheaves"));
        assert_eq!(heard("Our recessional is Lead On, O King Eternal.", ""), sure("Lead On, O King Eternal"));
        assert_eq!(heard("The organ carries Amazing Grace.", ""), sure("Amazing Grace"));
    }

    #[test]
    fn music_words_said_of_god_make_only_a_card() {
        assert_eq!(heard("We worship the Rock of Ages.", ""), card("Rock of Ages"));
        assert_eq!(heard("Praise Him, the Rock of Ages.", ""), card("Rock of Ages"));
        assert_eq!(heard("Rock of Ages.", "Let us worship."), card("Rock of Ages"));
        // Song talk beside them still makes it sure.
        assert_eq!(heard("The worship team sings Amazing Grace.", ""), sure("Amazing Grace"));
    }

    #[test]
    fn music_talk_in_the_fragment_before_counts() {
        assert_eq!(heard("Lead On, O King Eternal.", "Now the choir."), sure("Lead On, O King Eternal"));
    }

    #[test]
    fn without_music_talk_a_long_title_cased_run_is_a_card() {
        assert_eq!(heard("Dim the lights for Bringing in the Sheaves.", ""), card("Bringing in the Sheaves"));
        // Two words and no music talk is too little.
        assert_eq!(heard("The film Amazing Grace tells a story.", ""), vec![]);
    }

    #[test]
    fn a_capital_that_any_sentence_has_tells_nothing() {
        // "Living" is the only telling capital, so a prayer is no card.
        assert_eq!(heard("Spirit of the Living God, fall afresh on us.", ""), vec![]);
        // "Lord's" is a name in any sentence.
        assert_eq!(heard("Turn to Psalm 23, The Lord's My Shepherd.", ""), vec![]);
    }

    #[test]
    fn a_neutral_title_needs_music_talk() {
        assert_eq!(heard("Let us worship with Holy, Holy, Holy.", ""), card("Holy, Holy, Holy"));
        assert_eq!(heard("Holy, holy, holy is the Lord.", ""), vec![]);
    }

    #[test]
    fn a_lower_case_title_is_a_card_only_when_long_last_and_with_music() {
        assert_eq!(heard("the choir will sing great is thy faithfulness.", ""), card("Great Is Thy Faithfulness"));
        assert_eq!(heard("the choir knows great is thy faithfulness to us all.", ""), vec![]);
        assert_eq!(heard("great is thy faithfulness, brethren.", ""), vec![]);
    }

    #[test]
    fn talk_about_a_song_is_quiet() {
        assert_eq!(heard("Last Christmas the choir sang Joy to the World.", ""), vec![]);
        assert_eq!(heard("As the hymn writer said, Great Is Thy Faithfulness.", ""), vec![]);
        assert_eq!(heard("Thank you, choir, that was Higher Ground.", ""), vec![]);
        assert_eq!(heard("We won't sing Amazing Grace today.", ""), vec![]);
        assert_eq!(heard("Joy to the World.", "Last Christmas the children sang."), vec![]);
        // Talk in an earlier sentence is done with.
        assert_eq!(heard("That was lovely. Now the choir sings Amazing Grace.", ""), sure("Amazing Grace"));
    }

    #[test]
    fn a_question_or_a_possessive_is_never_sure() {
        assert_eq!(heard("Which hymn do you love, Amazing Grace?", ""), card("Amazing Grace"));
        assert_eq!(heard("The choir has my Amazing Grace.", ""), card("Amazing Grace"));
    }

    #[test]
    fn a_title_inside_a_longer_name_is_no_song() {
        assert_eq!(heard("Higher Ground Ministries hosts the rally.", ""), vec![]);
        assert_eq!(heard("Our guest is Pastor Rock of Ages.", ""), vec![]);
        // With music talk it is only a card.
        assert_eq!(heard("Higher Ground Choir will sing.", ""), card("Higher Ground"));
    }

    #[test]
    fn a_title_that_goes_on_with_of_is_not_sure() {
        assert_eq!(heard("The choir sings of the Rock of Ages of old.", ""), card("Rock of Ages"));
    }

    #[test]
    fn one_word_titles_are_left_out() {
        assert_eq!(heard("The choir sings Redeemed!", ""), vec![]);
        assert_eq!(index().len(), 10);
    }

    #[test]
    fn letters_past_ascii_are_letters() {
        // Twi writes "ɛ" and "ɔ": "Yɛ" and "Yɔ" are different words, and "Ɔdɔ" has a capital.
        let index = TitleIndex::new(["Onyame Yɛ Ɔdɔ"]);
        let got = heard_titles(&index, "The choir sings Onyame Yɛ Ɔdɔ.", "");
        assert_eq!(got, vec![Heard { title: "Onyame Yɛ Ɔdɔ".into(), sure: true }]);
        assert_eq!(heard_titles(&index, "The choir sings Onyame Yɔ Ɔdɔ.", ""), vec![]);
    }

    #[test]
    fn british_spellings_and_curly_apostrophes_match() {
        let index = TitleIndex::new(["Jesus, Savior, Pilot Me", "The Lord's My Shepherd"]);
        let got = heard_titles(&index, "The band plays Jesus, Saviour, Pilot Me.", "");
        assert_eq!(got, vec![Heard { title: "Jesus, Savior, Pilot Me".into(), sure: true }]);
        let got = heard_titles(&index, "The choir sings The Lord’s My Shepherd.", "");
        assert_eq!(got.len(), 1);
    }
}
