//! Finds the installed song titles said word for word in a fragment, with no cue needed.
//!
//! A cue list never covers every way a title is brought in ("the organ carries", "kindly
//! start off"), so this reads what the run itself shows: that it is a whole installed
//! title, how Whisper cased it, and whether music was talked about in this fragment or the
//! one before. Only a run that is a whole title is looked at, so the app's lookup is one
//! exact match per run and sermon text almost never gets that far.

use std::collections::HashMap;

use super::calls::{asks_while_singing, far_off, leads_in, room_asked, room_speaks, runs_on};
use super::codes::plain_title;
use super::near::NearIndex;

/// A title or first line as matched, the text as installed, and whether it is a first line.
struct Entry {
    words: Box<[String]>,
    text: String,
    first_line: bool,
}

/// Every installed title, keyed by its first word, for the spotter to scan fragments with.
#[derive(Default)]
pub struct TitleIndex {
    by_first: HashMap<String, Vec<Entry>>,
    /// The long entries, for hearing one said nearly right.
    near: NearIndex,
    len: usize,
}

impl std::fmt::Debug for TitleIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TitleIndex").field("len", &self.len).finish_non_exhaustive()
    }
}

/// Words a first line needs to be heard: shorter ones ("Our Father,") are everyday words.
const FIRST_LINE_WORDS: usize = 4;

impl TitleIndex {
    /// Builds the index from every installed title. A one-word title ("Redeemed!") is left
    /// out: a single word is said in sermons too often to mean a song. So is a name of God
    /// ("Holy Spirit"). A call to sing still finds both.
    pub fn new<I, S>(titles: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut index = Self::default();
        for title in titles {
            index.add(plain_title(title.as_ref()), false);
        }
        index
    }

    /// Adds how each song opens, from its title and first verse. A first line is weaker
    /// evidence than a title, so one heard is only ever a card. One under four words, or one
    /// that is already a title, is left out. The first two lines said together are the song's
    /// title said another way.
    #[must_use]
    pub fn with_openings<I, S>(mut self, songs: I) -> Self
    where
        I: IntoIterator<Item = (S, S)>,
        S: AsRef<str>,
    {
        for (title, verse) in songs {
            let mut lines = verse.as_ref().lines().map(str::trim).filter(|line| !line.is_empty());
            let Some(first) = lines.next() else { continue };
            let line = first.trim_end_matches([',', ';', ':', '.', '!', '?']);
            if words(line).nth(FIRST_LINE_WORDS - 1).is_some() {
                self.add(line, true);
            }
            if let Some(second) = lines.next() {
                self.near.add(&format!("{first} {second}"), plain_title(title.as_ref()), true);
            }
        }
        self
    }

    fn add(&mut self, text: &str, first_line: bool) {
        // Song words write "there’ll" where titles write "there'll"; the search wants the plain one.
        let text = &text.trim().replace('’', "'");
        let words: Box<[String]> = words(text).map(|w| key(w.text)).collect();
        if words.len() < 2 || words.len() == 2 && words.iter().all(|w| among(w, PROPER)) {
            return;
        }
        let list = self.by_first.entry(words[0].clone()).or_default();
        if list.iter().any(|have| have.words == words) {
            return;
        }
        self.near.add(text, text, false);
        list.push(Entry { words, text: text.clone(), first_line });
        self.len += 1;
    }

    /// How many distinct titles and first lines it holds.
    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Whether every word of `text` is one installed title or first line, said alone.
    pub fn names_whole(&self, text: &str) -> bool {
        let keys: Vec<String> = words(text).map(|w| key(w.text)).collect();
        !keys.is_empty() && self.longest_at(&keys, 0).is_some_and(|(len, _)| len == keys.len())
    }

    /// The longest title or first line that starts at word `at`, and how many words it has.
    pub(super) fn title_at(&self, keys: &[String], at: usize) -> Option<(usize, &str)> {
        self.longest_at(keys, at).map(|(len, entry)| (len, entry.text.as_str()))
    }

    /// The longest entry that starts at word `at`, and how many words it has.
    fn longest_at(&self, keys: &[String], at: usize) -> Option<(usize, &Entry)> {
        let list = self.by_first.get(&keys[at])?;
        list.iter()
            .filter(|entry| keys[at..].starts_with(&entry.words))
            .max_by_key(|entry| entry.words.len())
            .map(|entry| (entry.words.len(), entry))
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
    /// The installed title or first line, as the hymnal writes it.
    pub title: String,
    pub sure: bool,
    /// A first line, a title said nearly right, or one whose sentence runs on past it, which
    /// a call to sing never makes sure.
    pub weak: bool,
    /// Said among other words, where a sermon may only sound like it: listed, with no card.
    pub listed: bool,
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
/// Talk about a song rather than a call to it: what was sung, written or said, or a line
/// the room is asked to say back ("Somebody say amen.").
const TALK: &[&str] = &[
    "sang", "sung", "played", "hummed", "wrote", "written", "composed", "say", "said", "says",
    "practised", "practiced", "remember", "remembers", "remembered", "loved", "was", "were",
    "had", "did", "yesterday",
];
/// How Bible verses that a hymn sings nearly word for word start. The verse is what was said.
const VERSES: &[&str] = &[
    "the lord is my shepherd i shall",
    "thy word is a lamp",
    "your word is a lamp",
    "cast thy burden upon the lord and",
    "cast your burden on the lord and",
];
/// Whose song it is: "my Amazing Grace" is a story.
const POSSESSIVES: &[&str] = &["his", "my", "your", "her", "their", "its"];
/// British spellings a title may be written either way in.
const SPELLINGS: &[(&str, &str)] =
    &[("saviour", "savior"), ("labour", "labor"), ("honour", "honor"), ("colour", "color")];

pub(super) struct Word<'a> {
    pub text: &'a str,
    pub start: usize,
    pub end: usize,
}

/// The words of `text`, apostrophes kept inside ("Lord's") and dropped at the ends ("'Tis").
pub(super) fn words(text: &str) -> impl Iterator<Item = Word<'_>> {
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

/// A word as the index keys it: lowercase, one apostrophe, one spelling. "O come" is written
/// "Oh, come" when it is said.
pub(super) fn key(word: &str) -> String {
    let lower = word.to_lowercase().replace('’', "'");
    if lower == "oh" {
        return "o".to_string();
    }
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

/// The installed titles said in `text`, each as sure or as a card. `before` is the fragment
/// before, whose music talk counts for this one. A run with no music talk near it needs
/// title casing and two capitals to be even a card, unless it is all the fragment says;
/// only one with music talk, title casing or a sentence to itself, and nothing past, asked
/// or owned about it is sure. When nothing is heard word for word, a long title or opening
/// said nearly right is looked for.
pub(super) fn heard_titles(index: &TitleIndex, text: &str, before: &str) -> Vec<Heard> {
    if index.is_empty() {
        return Vec::new();
    }
    let found = runs(index, text, before, 0);
    // "Jesus, the very" then "thought of thee." Only a run that crosses into this fragment.
    let last = last_sentence(before).trim();
    if !last.is_empty() {
        let joined = format!("{last} {text}");
        let split = runs(index, &joined, "", last.len() + 1);
        // "Come down," then "O love divine." is the one title, not the "O Love Divine" in it.
        if !split.is_empty() && found.iter().all(|short| split.iter().any(|long| holds(&long.title, &short.title))) {
            return split;
        }
    }
    if !found.is_empty() {
        return found;
    }
    nearly(index, text, before).into_iter().collect()
}

/// Whether the title `long` has all the words of `short` in a row.
fn holds(long: &str, short: &str) -> bool {
    let keys = |title: &str| words(title).map(|w| key(w.text)).collect::<Vec<_>>();
    let (long, short) = (keys(long), keys(short));
    long.windows(short.len().max(1)).any(|run| run == short)
}

/// The runs in `text` that are a whole installed entry, ending at or past byte `from`.
fn runs(index: &TitleIndex, text: &str, before: &str, from: usize) -> Vec<Heard> {
    let all: Vec<Word> = words(text).collect();
    let keys: Vec<String> = all.iter().map(|w| key(w.text)).collect();
    let mut found = Vec::new();
    let mut at = 0;
    while at < all.len() {
        let Some((len, entry)) = index.longest_at(&keys, at) else {
            at += 1;
            continue;
        };
        let end = at + len;
        let crosses = from == 0 || all[at].start < from && all[end - 1].end > from;
        if crosses {
            if let Some(sure) = level(text, &all, &keys, at, end, before) {
                let weak = entry.first_line || runs_on(&text[all[end - 1].end..]);
                found.push(Heard { title: entry.text.clone(), sure: sure && !weak, weak, listed: false });
            }
        }
        at = end;
    }
    found
}

/// The long entry said nearly right in `text`, or across it and the sentence before: "Hark
/// thou herald angel sing". A card when it is an opening, all that was said, a fragment of its
/// own with only a small slip, or ends its sentence with music talk before it. Among other
/// words it is only listed.
fn nearly(index: &TitleIndex, text: &str, before: &str) -> Option<Heard> {
    let last = last_sentence(before).trim();
    let line = if last.is_empty() { text.to_string() } else { format!("{last} {text}") };
    let near = index.near.nearest(&line, line.len() - text.len())?;
    let keys = |text: &str| words(text).map(|w| key(w.text)).collect::<Vec<_>>();
    let (lead, rest) = (&line[..near.said.start], &line[near.said.end..]);
    let own = keys(lead.rfind(['.', '!', '?']).map_or(lead, |stop| &lead[stop + 1..]));
    let stop = rest.find(['.', '!', '?']);
    let after = keys(&rest[..stop.unwrap_or(rest.len())]);
    // "The choir sang." then the title is the same talk. An opening sung on into its next
    // lines may hold any word.
    let told = own.is_empty() && keys(last_sentence(lead)).iter().any(|k| refuses(k));
    if told || own.iter().any(|k| refuses(k)) || !near.opening && after.iter().any(|k| refuses(k)) {
        return None;
    }
    let said = keys(&line[near.said.clone()]);
    if exclaimed(&said) {
        return None;
    }
    let ends = after.is_empty();
    let shouted = stop.is_some_and(|stop| !rest[stop..].starts_with('.'));
    let asked = stop.is_some_and(|stop| rest[stop..].starts_with('?'));
    let music = |keys: &[String]| keys.iter().any(|k| among(k, MUSIC));
    let last_said = !rest.contains(char::is_alphanumeric) && !asked;
    // With no more than a small slip, a fragment of its own is enough: "Give to our God a
    // mortal praise." after any talk.
    let fresh = line.get(line.len() - text.len()..near.said.start).is_some_and(|lead| !lead.contains(char::is_alphanumeric));
    let slipped = fresh && !shouted && near.wrong * 10 <= near.of;
    // A transcript shouts a hymn's first words for us: "Hark! The herald angels sing!"
    let alone = last_said && (lead.is_empty() || slipped);
    let after_music = if own.is_empty() { music(&keys(before)) || music(&keys(lead)) } else { music(&own) };
    let said_for_itself = ends && (alone || after_music && !shouted);
    if !said_for_itself && !near.close() {
        return None;
    }
    let verse = VERSES.iter().any(|verse| said.join(" ").starts_with(verse));
    let card = !verse && (near.opening || said_for_itself);
    Some(Heard { title: near.text.to_string(), sure: false, weak: true, listed: !card })
}

fn refuses(word: &str) -> bool {
    among(word, NEGATIONS) || among(word, TALK)
}

/// `Some(true)` for sure, `Some(false)` for a card, `None` for talk.
fn level(text: &str, all: &[Word], keys: &[String], at: usize, end: usize, before: &str) -> Option<bool> {
    let (first, final_) = (&all[at], &all[end - 1]);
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
    // The title's own words are no music talk: "Sing to the Lord of Harvest" alone is no call.
    let music_words = || keys[..at].iter().chain(&keys[end..]).chain(&last).filter(|w| among(w, MUSIC));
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
    let rest = &text[final_.end..];
    let stop = rest.find(['.', '!', '?']);
    let asked = stop.is_some_and(|stop| rest[stop..].starts_with('?'));
    let shouted = stop.is_some_and(|stop| rest[stop..].starts_with('!'));
    let owned = at > 0 && among(&keys[at - 1], POSSESSIVES);
    // "A Mighty Fortress was written by Luther" is talk about the song.
    if next.is_some_and(|n| stop.is_none_or(|stop| n.start < final_.end + stop) && refuses(&keys[end])) {
        return None;
    }
    // Said as a sentence of its own, a title shows itself whatever the casing. All the
    // fragment says, it is a card.
    let ends = !rest[..stop.unwrap_or(rest.len())].contains(char::is_alphanumeric);
    let alone = opens_sentence && ends;
    let whole = alone && at == 0 && end == all.len() && !shouted && !asked && !exclaimed(&keys[at..end]);
    let len = end - at;
    // Only a call makes a title sure: "Let's sing Amazing Grace", "Our next hymn is It Is
    // Well", or "So let's sing." then the title. A music word near is no call: "My
    // grandmother's favourite hymn is Amazing Grace" and "The band of soldiers came with
    // Judas. Jesus paid it all."
    let lead = &text[opened..first.start];
    let in_call = lead.contains(char::is_alphanumeric)
        && (calls_to_sing(lead, rest) || announces(lead) || singer_sings(lead));
    let after_call = !lead.contains(char::is_alphanumeric) && {
        let said = sentence_before(text, first.start, before);
        calls_to_sing(said, rest) || announces(said) || singer_sings(said) || names_singer(said)
    };
    let sure_ok = of_songs && !asked && !owned && (in_call || after_call);
    match casing(&all[at..end], opens_sentence) {
        Casing::Title { .. } if sure_ok => Some(true),
        // A title in other casing is sure only as its own sentence, after the call.
        _ if sure_ok && alone && !shouted && len >= 3 => Some(true),
        Casing::Title { capitals } => (music || capitals >= 2 && len >= 3 || whole).then_some(false),
        // "We praise him, for the Lord is King" is a sermon. "Let us worship with Holy, Holy,
        // Holy" names a song.
        Casing::Neutral => {
            let brought_in = alone || at > 0 && keys[at - 1] == "with";
            (of_songs || music && brought_in || whole).then_some(false)
        }
        // A lower-case title in a longer sentence is only a card, long, with music talk,
        // and the last thing said, or the end of a call: "let us begin with amazing grace".
        Casing::Lower => {
            let called = ends && (in_call || leads_in(lead));
            (music && (alone || len >= 4 && next.is_none()) || whole || called).then_some(false)
        }
    }
}

/// The sentence said just before byte `at` of `text`, from `before` when `at` opens `text`.
fn sentence_before<'a>(text: &'a str, at: usize, before: &'a str) -> &'a str {
    let lead = text[..at].trim_end();
    last_sentence(if lead.is_empty() { before } else { lead })
}

/// Whether `sentence` ends on a call to sing: "So let's sing", "Let us all stand and sing",
/// "We will now sing together", "Please stand as we sing the hymn", "As we pray, sing softly".
/// "The angels sing day and night" only says "sing", and "In heaven we will sing", "The devil
/// is a liar, so we sing" and "In every trial, let us sing" preach. `after` is what follows the
/// title.
fn calls_to_sing(sentence: &str, after: &str) -> bool {
    const CALLS: [&[&str]; 3] = [&["let's"], &["let", "us"], &["please"]];
    const WE: [&[&str]; 5] = [&["we", "will"], &["we'll"], &["we", "shall"], &["so", "we"], &["now", "we"]];
    const WHILE: [&[&str]; 2] = [&["as", "we"], &["while", "we"]];
    const BETWEEN: [&[&str]; 4] = [&["stand", "and"], &["rise", "and"], &["all"], &["now"]];
    const ENDS: &[&str] =
        &["together", "along", "the", "hymn", "song", "softly", "quietly", "gently", "joyfully", "heartily", "loudly"];
    let keys_of = |text: &str| {
        let mut keys: Vec<String> = words(text).map(|w| key(w.text)).collect();
        while keys.last().is_some_and(|last| among(last, ENDS)) {
            keys.pop();
        }
        keys
    };
    if far_off(sentence) {
        return false;
    }
    // "As we pray, sing softly": a clause that opens on "sing" asks for it.
    let keys = keys_of(sentence);
    if sentence.contains(',') && keys_of(sentence.rsplit(',').next().unwrap_or_default()) == ["sing"] {
        let before: Vec<&str> = keys[..keys.len() - 1].iter().map(String::as_str).collect();
        return !before.iter().any(|word| refuses(word)) && room_asked(&before);
    }
    let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
    if keys.ends_with(&["join", "me", "in", "singing"]) {
        return true;
    }
    let Some((&"sing", mut lead)) = keys.split_last() else { return false };
    while let Some(rest) = BETWEEN.iter().find_map(|skip| lead.strip_suffix(*skip)) {
        lead = rest;
    }
    if WHILE.iter().any(|call| lead.ends_with(call)) {
        return asks_while_singing(&lead[..lead.len() - 2].join(" "), after);
    }
    lead.is_empty() && keys.len() > 1
        || CALLS.iter().any(|call| lead.strip_suffix(*call).is_some_and(room_asked))
        || WE.iter().any(|call| lead.strip_suffix(*call).is_some_and(room_speaks))
}

/// Whether `sentence` ends on the next song in the order of service: "Our next hymn is", "The
/// closing song will be", "Processional hymn", "Our recessional is", "Our hymn of response this
/// morning". "My favourite hymn is" and "The title of that hymn is" talk.
fn announces(sentence: &str) -> bool {
    const PARTS: &[&str] = &["processional", "recessional", "offertory", "anthem", "doxology"];
    const ORDER: &[&str] = &["next", "opening", "closing", "final", "first", "last", "following"];
    const WHEN: &[&str] = &["morning", "evening", "afternoon", "today", "tonight"];
    let keys: Vec<String> = words(sentence).map(|w| key(w.text)).collect();
    let mut keys: Vec<&str> = keys.iter().map(String::as_str).collect();
    loop {
        if keys.ends_with(&["will", "be"]) {
            keys.truncate(keys.len() - 2);
        } else if keys.last().is_some_and(|last| *last == "is" || *last == "this" || among(last, WHEN)) {
            keys.pop();
        } else {
            break;
        }
    }
    // "Our hymn of response", "the song of commitment": the slot it fills in the service.
    let slot = matches!(keys[..], [.., "our" | "the", "hymn" | "song", "of", _]);
    if slot {
        keys.truncate(keys.len() - 2);
    }
    let part = match keys.as_slice() {
        [rest @ .., order, "hymn" | "song" | "selection"] if among(order, ORDER) || among(order, PARTS) => rest,
        [rest @ .., part] if among(part, PARTS) => rest,
        [rest @ .., "hymn" | "song"] if slot => rest,
        _ => return false,
    };
    part.last().is_none_or(|word| matches!(*word, "our" | "the" | "and" | "now" | "so"))
}

/// Whether `sentence` ends on who sings or plays now: "The choir sings", "Now the worship team
/// will sing", "The band plays", "The youth choir brings us", "The pianist will quietly play",
/// "Sister Abena sings". "The angels sing", "My grandmother sang" and "the hymn writer gave
/// us" are no performers.
fn singer_sings(sentence: &str) -> bool {
    const VERBS: &[&str] = &[
        "sing", "sings", "singing", "play", "plays", "playing", "render", "renders", "rendering", "minister",
        "ministers", "ministering", "bring", "brings", "bringing", "give", "gives", "giving", "lead", "leads",
        "leading", "prepared",
    ];
    // "brings us", "leads us into", "sings for us".
    const AFTER: &[&str] = &["us", "in", "into", "with", "for"];
    // "will now sing", "has prepared", "is going to sing", "will quietly sing".
    const BETWEEN: &[&str] =
        &["will", "shall", "is", "are", "has", "have", "now", "also", "then", "going", "to", "quietly", "softly", "gently"];
    // Those who play rather than sing, and groups named for who is in them.
    const PLAYERS: &[&str] =
        &["pianist", "organist", "keyboardist", "guitarist", "musicians", "instrumentalists", "chorister", "kids"];
    // "Sister Abena", "Brother Kofi": a name says nothing, the title before it says a person.
    const TITLES: &[&str] =
        &["sister", "brother", "elder", "pastor", "deacon", "deaconess", "auntie", "uncle", "mr", "mrs", "miss", "madam"];
    // How many of `keys` are left with the `list` words dropped off the end.
    let trim = |mut keys: &[String], list: &[&str]| -> usize {
        while keys.last().is_some_and(|last| among(last, list)) {
            keys = &keys[..keys.len() - 1];
        }
        keys.len()
    };
    let keys: Vec<String> = words(sentence).map(|w| key(w.text)).collect();
    let keys = &keys[..trim(&keys, AFTER)];
    let Some((verb, keys)) = keys.split_last() else { return false };
    if !among(verb, VERBS) {
        return false;
    }
    match &keys[..trim(keys, BETWEEN)] {
        [.., title, _] if among(title, TITLES) => true,
        [.., who] => among(who, super::cues::SINGERS) || among(who, PLAYERS),
        [] => false,
    }
}

/// Whether `sentence` only names who sings next: "Now the choir." or "Up next, the youth".
/// "Thank you, choir." thanks them.
fn names_singer(sentence: &str) -> bool {
    let keys: Vec<String> = words(sentence).map(|w| key(w.text)).collect();
    let mut keys: &[String] = &keys;
    while let [lead, rest @ ..] = keys {
        if !matches!(lead.as_str(), "and" | "now" | "next" | "up" | "so" | "over" | "to" | "the" | "our") {
            break;
        }
        keys = rest;
    }
    (1..=2).contains(&keys.len()) && keys.last().is_some_and(|who| among(who, super::cues::SINGERS))
}

/// What a preacher calls out on its own, a song title or not, as the cue path reads it.
pub(super) fn exclaimed(keys: &[String]) -> bool {
    among(&keys.join(" "), super::cueless::EXCLAIMED)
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
        heard_in(&index(), text, before)
    }

    /// The titles only listed, never a card.
    fn listed_in(index: &TitleIndex, text: &str, before: &str) -> Vec<String> {
        heard_titles(index, text, before).into_iter().filter(|h| h.listed).map(|h| h.title).collect()
    }

    fn sure(title: &str) -> Vec<(String, bool)> {
        vec![(title.to_string(), true)]
    }

    fn card(title: &str) -> Vec<(String, bool)> {
        vec![(title.to_string(), false)]
    }

    #[test]
    fn a_title_cased_title_after_a_call_or_in_the_order_of_service_is_sure() {
        assert_eq!(heard("Our recessional is Lead On, O King Eternal.", ""), sure("Lead On, O King Eternal"));
        assert_eq!(heard("Our next hymn is Amazing Grace.", ""), sure("Amazing Grace"));
        assert_eq!(heard("Please stand as we sing the hymn Amazing Grace.", ""), sure("Amazing Grace"));
        assert_eq!(heard("Amazing Grace.", "The choir will sing."), sure("Amazing Grace"));
        assert_eq!(heard("Our hymn of response this morning, Higher Ground.", ""), sure("Higher Ground"));
        assert_eq!(heard("The youth choir brings us Higher Ground.", ""), sure("Higher Ground"));
        assert_eq!(heard("The organist will quietly play Amazing Grace.", ""), sure("Amazing Grace"));
        assert_eq!(heard("Sister Ama sings Amazing Grace.", ""), sure("Amazing Grace"));
        assert_eq!(heard("Then the band leads us into Higher Ground.", ""), sure("Higher Ground"));
        assert_eq!(heard("Hands up while we sing Higher Ground.", ""), sure("Higher Ground"));
        assert_eq!(heard("As we pray, sing softly Amazing Grace.", ""), sure("Amazing Grace"));
        // Music talk with no call is a card: the room sees nothing until the operator says so.
        assert_eq!(heard("Lift your voices with Bringing in the Sheaves.", ""), card("Bringing in the Sheaves"));
        assert_eq!(heard("The organ carries Amazing Grace.", ""), card("Amazing Grace"));
    }

    #[test]
    fn names_of_god_in_a_sermon_are_no_title() {
        let index = TitleIndex::new(["Holy Spirit", "The Lord Is King", "O Lord of Heaven", "Holy, Holy, Holy"]);
        for (text, before) in [
            ("We praise God with the Holy Spirit in our midst.", ""),
            ("Holy Spirit.", ""),
            ("Holy Spirit.", "Let us worship him."),
            ("We praise him, for the Lord is King.", ""),
            ("And we worship you, O Lord of heaven, today.", ""),
        ] {
            assert_eq!(heard_titles(&index, text, before), [], "{text}");
        }
        // Song talk, or a sentence of its own, still brings one up.
        for (text, title) in [
            ("The choir has The Lord is King.", "The Lord Is King"),
            ("The Lord is King.", "The Lord Is King"),
            ("Our hymn of praise, holy, holy, holy.", "Holy, Holy, Holy"),
        ] {
            let found: Vec<String> = heard_titles(&index, text, "").into_iter().map(|h| h.title).collect();
            assert_eq!(found, [title], "{text}");
        }
    }

    #[test]
    fn a_title_split_by_a_pause_beats_a_shorter_one_inside_it() {
        let index = TitleIndex::new(["Come Down, O Love Divine", "O Love Divine", "Higher Ground"]);
        let heard = |text: &str, before: &str| -> Vec<String> {
            heard_titles(&index, text, before).into_iter().map(|h| h.title).collect()
        };
        assert_eq!(heard("O love divine.", "Come down,"), ["Come Down, O Love Divine"]);
        assert_eq!(heard("O love divine.", "Let us pray."), ["O Love Divine"]);
        // Another title said in the same breath is not lost to the split one.
        assert_eq!(heard("O Love Divine. Then we sing Higher Ground.", "Come Down,"), ["O Love Divine", "Higher Ground"]);
    }

    #[test]
    fn a_title_cased_title_in_hymn_talk_is_never_sure() {
        let index = TitleIndex::new([
            "Amazing Grace",
            "It Is Well With My Soul",
            "It Is Well",
            "Blessed Assurance",
            "How Great Thou Art",
            "Trust and Obey",
            "Count Your Blessings",
        ]);
        for (before, text) in [
            ("", "My grandmother's favourite hymn is Amazing Grace."),
            ("", "The song Amazing Grace was written by John Newton."),
            ("", "The title of that hymn is It Is Well With My Soul."),
            ("", "Fanny Crosby, the blind hymn writer, gave us Blessed Assurance."),
            ("", "We all know the chorus of How Great Thou Art."),
            ("Thank you, choir.", "My sermon title is It Is Well."),
            ("The choir blessed us this morning.", "Amazing Grace is not cheap grace."),
            ("I love to sing.", "Count Your Blessings is my topic this morning."),
            ("Thank you, choir.", "Amazing Grace."),
            ("", "God gives us Amazing Grace."),
            ("", "My sister sings Amazing Grace."),
            ("", "The pastor gave us Blessed Assurance."),
            ("", "Our healing ministry gives us Blessed Assurance."),
            ("", "In the hymn of the day, How Great Thou Art."),
            ("", "Whenever we sing Amazing Grace."),
        ] {
            let got = heard_titles(&index, text, before);
            assert!(got.iter().all(|h| !h.sure), "{before} | {text}: {got:?}");
        }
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
        assert_eq!(got, vec![Heard { title: "Onyame Yɛ Ɔdɔ".into(), sure: true, weak: false, listed: false }]);
        assert_eq!(heard_titles(&index, "The choir sings Onyame Yɔ Ɔdɔ.", ""), vec![]);
    }

    /// The titles that are a card or surer.
    fn heard_in(index: &TitleIndex, text: &str, before: &str) -> Vec<(String, bool)> {
        heard_titles(index, text, before).into_iter().filter(|h| !h.listed).map(|h| (h.title, h.sure)).collect()
    }

    #[test]
    fn a_title_said_as_all_the_fragment_says_is_a_card_however_it_is_cased() {
        for said in ["Great is thy faithfulness.", "great is thy faithfulness.", "Great Is Thy Faithfulness."] {
            assert_eq!(heard(said, ""), card("Great Is Thy Faithfulness"), "{said}");
        }
        assert_eq!(heard("Amazing grace.", ""), card("Amazing Grace"));
        // A line said back to the preacher is no song.
        assert_eq!(heard("Great is thy faithfulness.", "Somebody say amen."), vec![]);
        // Shouted or asked, it is talk.
        assert_eq!(heard("Amazing grace!", ""), vec![]);
        assert_eq!(heard("Amazing grace?", ""), vec![]);
        // With anything else said beside it, the old rules hold.
        assert_eq!(heard("Amazing grace, brethren.", ""), vec![]);
    }

    #[test]
    fn a_title_in_a_sentence_of_its_own_after_a_call_to_sing_is_sure() {
        for said in ["Let's sing. Great is thy faithfulness.", "let's sing. great is thy faithfulness."] {
            assert_eq!(heard(said, ""), sure("Great Is Thy Faithfulness"), "{said}");
        }
        assert_eq!(heard("Great is thy faithfulness.", "Let us sing."), sure("Great Is Thy Faithfulness"));
        // Two words are too few to be sure of.
        assert_eq!(heard("Let's sing. Amazing grace.", ""), card("Amazing Grace"));
        // A music word in the title itself is no call to sing it.
        let index = TitleIndex::new(["Sing to the Lord of Harvest"]);
        assert_eq!(heard_in(&index, "Sing to the Lord of Harvest.", ""), vec![("Sing to the Lord of Harvest".to_string(), false)]);
        for (before, text) in [
            ("", "Let us all stand and sing. Great is thy faithfulness."),
            ("We will now sing together.", "Great is thy faithfulness."),
            ("So, church, let's sing.", "great is thy faithfulness."),
        ] {
            assert_eq!(heard(text, before), sure("Great Is Thy Faithfulness"), "{before} | {text}");
        }
    }

    #[test]
    fn a_title_said_alone_in_preaching_with_a_music_word_near_is_never_sure() {
        let index = TitleIndex::new([
            "Jesus Paid It All",
            "The Lord Is My Light",
            "God Will Take Care of You",
            "Holy, Holy, Holy",
            "To God Be the Glory",
            "God Is Love",
        ]);
        for (before, text) in [
            ("The band of soldiers came with Judas.", "Jesus paid it all."),
            ("Refrain from anger and forsake wrath.", "The Lord is my light."),
            ("", "She needed a new organ and the doctors had no answer. God will take care of you."),
            ("", "My daughter loves to play outside after church. God will take care of you."),
            ("", "No strings attached. Jesus paid it all."),
            ("We raised our voices against injustice.", "Jesus paid it all."),
            ("The angels sing day and night before the throne.", "Holy, holy, holy."),
            ("They put a new song in my mouth.", "To God be the glory."),
            ("David would play the harp for Saul when the evil spirit came.", "The Lord is my light."),
            ("The children will sing next week. Now turn with me to John chapter four.", "God is love."),
            ("", "the choir was wonderful this morning. god will take care of you."),
            ("Let's sing it again next Sunday.", "Jesus paid it all."),
        ] {
            let heard = heard_in(&index, text, before);
            assert!(heard.iter().all(|(_, sure)| !sure), "{before} | {text}: {heard:?}");
        }
    }

    #[test]
    fn talk_right_after_a_title_is_not_a_call() {
        assert_eq!(heard("The choir knows Amazing Grace was written by Newton.", ""), vec![]);
        assert_eq!(heard("Our choir loves it. Great Is Thy Faithfulness was sung last week.", ""), vec![]);
    }

    #[test]
    fn a_title_split_over_two_fragments_is_heard() {
        let index = TitleIndex::new(["Jesus the Very Thought of Thee", "Amazing Grace"]);
        for (before, text) in [
            ("Jesus, the very", "thought of thee."),
            ("jesus the very", "thought of thee."),
            ("Now let us sing. Jesus, the Very", "Thought of Thee."),
        ] {
            assert_eq!(heard_in(&index, text, before).len(), 1, "{before} | {text}");
        }
        // A title said whole in the fragment before is that fragment's, not this one's.
        assert_eq!(heard_in(&index, "Thank you.", "Jesus the very thought of thee."), vec![]);
    }

    #[test]
    fn a_long_title_said_through_a_small_slip_is_a_card() {
        let index = TitleIndex::new(["Give to Our God Immortal Praise", "Amazing Grace"]);
        let want = vec![("Give to Our God Immortal Praise".to_string(), false)];
        for said in ["Give to our God a mortal praise.", "give to our god a mortal praise.", "Give To Our God A Mortal Praise."] {
            assert_eq!(heard_in(&index, said, ""), want, "{said}");
        }
        assert_eq!(heard_in(&index, "Give to our God a mortal praise.", "So let's sing."), want);
        assert_eq!(heard_in(&index, "a mortal praise.", "Give to our God"), want);
        // Inside a longer sermon fragment with no music talk it is no card.
        assert_eq!(heard_in(&index, "We came. Give to our God a mortal praise.", ""), vec![]);
        // A short title is never heard through a slip.
        assert_eq!(heard_in(&index, "Amazing grade.", ""), vec![]);
        assert_eq!(heard_in(&index, "Give to our God a mortal praise, he said.", ""), vec![]);
    }

    #[test]
    fn a_long_title_with_one_little_word_wrong_is_a_card() {
        let index = TitleIndex::new(["O Come, All Ye Faithful", "Come, Thou Long-Expected Jesus", "Rock of Ages"]);
        let come = vec![("O Come, All Ye Faithful".to_string(), false)];
        for said in [
            "Oh, come, oh, ye faithful.",
            "Come, all ye faithful.",
            "Oh come ye faithful.",
            "Oh, come, all you faithful.",
        ] {
            assert_eq!(heard_in(&index, said, ""), come, "{said}");
        }
        for talk in [
            // Two words wrong, a word that carries it changed, and a short title.
            "Come, the faithful.",
            "Oh, come, all ye people.",
            "Rock for ages.",
            // In a longer sermon sentence it is no card.
            "He told them, come, all ye faithful, and they came.",
        ] {
            assert_eq!(heard_in(&index, talk, ""), vec![], "{talk}");
        }
        let praise = TitleIndex::new(["O Praise Ye the Lord"]);
        assert_eq!(heard_in(&praise, "Praise ye the Lord.", ""), vec![]);
        assert_eq!(heard_in(&praise, "Oh, praise ye the Lord.", "").len(), 1);
    }

    fn hark() -> TitleIndex {
        TitleIndex::new(["Hark! the Herald Angels Sing", "Great Is Thy Faithfulness"]).with_openings([
            ("Hark! the Herald Angels Sing", "Hark! the herald angels sing,\n\"Glory to the newborn King;"),
            ("Great Is Thy Faithfulness", "\"Great is Thy faithfulness,\" O God my Father,\nThere is no shadow of turning with Thee;"),
        ])
    }

    #[test]
    fn a_title_with_words_misheard_is_a_card() {
        let index = hark();
        let want = vec![("Hark! the Herald Angels Sing".to_string(), false)];
        for said in [
            "Hark thou herald angel sing.",
            "Hark, thou herald angel sing",
            "Hark the hero angels sing.",
            "Hark! The herald angels sing!",
            "Hark the herald angels.",
            "Let us sing hark thou herald angel sing.",
        ] {
            assert_eq!(heard_in(&index, said, ""), want, "{said}");
        }
        assert_eq!(heard_in(&index, "angel sing.", "Hark thou herald"), want);
    }

    #[test]
    fn the_first_two_lines_are_a_card_whatever_is_around_them() {
        let index = hark();
        let want = vec![("Hark! the Herald Angels Sing".to_string(), false)];
        for said in [
            "Hark thou herald angel sing, glory to the new born king.",
            "Hark the herald angels sing glory to the newborn king peace on earth and mercy mild God and sinners reconciled",
            "Good morning church, hark thou herald angels sing, glory to the newborn king, peace on earth.",
        ] {
            assert_eq!(heard_in(&index, said, ""), want, "{said}");
        }
        assert_eq!(heard_in(&index, "glory to the newborn king.", "Hark thou herald angel sing,"), want);
        // Talk about it still opens nothing.
        assert_eq!(heard_titles(&index, "Last year we sang hark the herald angels sing, glory to the newborn king.", ""), vec![]);
    }

    #[test]
    fn a_bible_verse_a_hymn_sings_opens_no_card() {
        let index = TitleIndex::new(["The Lord's My Shepherd", "Cast Thy Burden Upon the Lord"]).with_openings([
            ("The Lord's My Shepherd", "The Lord's my shepherd, I'll not want;\nHe makes me down to lie"),
            ("Cast Thy Burden Upon the Lord", "Cast thy burden upon the Lord,\nAnd He shall sustain thee;"),
        ]);
        for verse in ["The Lord is my shepherd; I shall not want.", "Cast thy burden upon the Lord, and he shall sustain thee."] {
            assert_eq!(heard_in(&index, verse, ""), vec![], "{verse}");
            assert_eq!(listed_in(&index, verse, "").len(), 1, "{verse}");
        }
        // The hymn's own words do, heard a little wrong.
        for hymn in ["The Lord is my shepherd, I'll not want.", "The Lord's my shepherd, I'll not want, he makes me down to lie."] {
            assert_eq!(heard_in(&index, hymn, "").len(), 1, "{hymn}");
        }
    }

    #[test]
    fn a_title_that_only_sounds_right_among_other_words_is_listed_with_no_card() {
        let index = hark();
        for said in [
            "And I tell you great is thy faithfulness, brethren.",
            "We came. Great is the faithfulness.",
            "Is it hark thou herald angel sing?",
        ] {
            assert_eq!(heard_in(&index, said, ""), vec![], "{said}");
            assert_eq!(listed_in(&index, said, "").len(), 1, "{said}");
        }
        for talk in ["The angels sing in heaven.", "His faithfulness is great.", "He wrote great is thy faithfulness in his book."] {
            assert_eq!(heard_titles(&index, talk, ""), vec![], "{talk}");
        }
    }

    #[test]
    fn a_title_with_a_small_slip_is_a_card_whatever_was_said_before_it() {
        let index = TitleIndex::new(["Give to Our God Immortal Praise"]);
        let said = "Give to our God a mortal praise.";
        for before in ["", "Give", "Good morning church.", "We thank him for his mercy"] {
            assert_eq!(heard_in(&index, said, before).len(), 1, "{before}");
        }
        for before in ["He said", "The psalm does not say"] {
            assert_eq!(heard_in(&index, said, before), vec![], "{before}");
        }
        assert_eq!(heard_in(&index, "Give to our God a mortal praise, brethren.", "Good morning church."), vec![]);
    }

    #[test]
    fn a_first_line_is_heard_but_never_sure() {
        let index = TitleIndex::new(["Praise to the Lord"]).with_openings([("", "Praise to the Lord, the Almighty,"), ("", "Our Father,")]);
        assert_eq!(index.len(), 2, "a first line under four words is left out");
        let want = vec![("Praise to the Lord, the Almighty".to_string(), false)];
        let curly = TitleIndex::new(["Joy By and By"]).with_openings([("", "O there’ll be joy when the work is done,")]);
        let line = vec![("O there'll be joy when the work is done".to_string(), false)];
        assert_eq!(heard_in(&curly, "O there'll be joy when the work is done.", ""), line);
        for said in ["Praise to the Lord, the Almighty.", "praise to the lord the almighty.", "Praise To The Lord, The Almighty."] {
            assert_eq!(heard_in(&index, said, ""), want, "{said}");
        }
        assert_eq!(heard_in(&index, "Let's sing Praise to the Lord, the Almighty.", ""), want);
        assert_eq!(heard_in(&index, "the almighty.", "Praise to the Lord,"), want);
        // A first line that is also a title stays a title.
        let index = TitleIndex::new(["Amazing Grace How Sweet"]).with_openings([("", "Amazing grace! How sweet")]);
        assert_eq!(index.len(), 1);
    }

    #[test]
    fn names_whole_is_a_fragment_that_is_one_entry() {
        let index = index();
        assert!(index.names_whole("Amazing grace."));
        assert!(index.names_whole("  great is thy faithfulness "));
        assert!(!index.names_whole("Amazing grace, brethren."));
        assert!(!index.names_whole(""));
    }

    #[test]
    fn british_spellings_and_curly_apostrophes_match() {
        let index = TitleIndex::new(["Jesus, Savior, Pilot Me", "The Lord's My Shepherd"]);
        let got = heard_titles(&index, "The band plays Jesus, Saviour, Pilot Me.", "");
        assert_eq!(got, vec![Heard { title: "Jesus, Savior, Pilot Me".into(), sure: true, weak: false, listed: false }]);
        let got = heard_titles(&index, "The choir sings The Lord’s My Shepherd.", "");
        assert_eq!(got.len(), 1);
    }
}
