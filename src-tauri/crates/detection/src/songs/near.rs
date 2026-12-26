//! Finds an installed title said nearly right, wherever it falls in what was just heard:
//! "Hark thou herald angel sing, glory to the newborn king".
//!
//! It compares letters, not words, so a word heard as another, a lost "s" and a word split in
//! two all cost only the letters they changed. The search is Myers' bit-parallel one, a few
//! machine steps for each letter heard, so every installed title is tried on every fragment.

use super::known_titles::{key, words};

/// Letters an entry needs to be heard nearly right. A shorter one is close to too much talk.
const LETTERS: usize = 16;
/// Words an entry needs.
const WORDS: usize = 4;
/// One letter in this many may be wrong. How it was said decides whether that is close enough.
const ONE_IN: usize = 5;
/// Letters compared: one bit of a machine word each. A longer entry is heard by its start.
const MOST: usize = 64;
/// How much of what was heard is searched, in words: an opening line said slowly, and no more.
const WINDOW: usize = 40;

/// Kinds of letter told apart: a to z, the digits, and the Twi vowels. Any other is one kind.
const KINDS: usize = 40;

/// A title, first line or opening as letters.
struct Entry {
    letters: Box<[u8]>,
    /// What the hymnal calls it.
    text: String,
    /// The first line and the second: said together they are the song, whatever is around them.
    opening: bool,
}

/// Every entry long enough to be heard nearly right.
#[derive(Default)]
pub(super) struct NearIndex {
    entries: Vec<Entry>,
}

/// An entry heard nearly right.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Near<'a> {
    pub text: &'a str,
    pub opening: bool,
    /// The bytes of the searched text it was heard in, whole words.
    pub said: std::ops::Range<usize>,
    /// Letters wrong, and letters compared.
    pub wrong: usize,
    pub of: usize,
}

impl Near<'_> {
    /// Close enough to count among other words, where talk is long and a short title is easily
    /// sounded like: "early in the morning" is no "Lord, in the Morning".
    pub fn close(&self) -> bool {
        self.wrong * if self.of < 20 { 10 } else { 6 } <= self.of
    }
}

fn kind(letter: char) -> u8 {
    match letter {
        'a'..='z' => letter as u8 - b'a',
        '0'..='9' => letter as u8 - b'0' + 26,
        'ɛ' => 36,
        'ɔ' => 37,
        _ => 39,
    }
}

/// The letters of `text`, spelled as the index spells its words.
fn letters(text: &str) -> impl Iterator<Item = u8> + '_ {
    words(text).flat_map(|word| {
        key(word.text).chars().filter(|ch| ch.is_alphanumeric()).map(kind).collect::<Vec<u8>>()
    })
}

impl NearIndex {
    pub fn add(&mut self, said: &str, text: &str, opening: bool) {
        let mut letters: Vec<u8> = letters(said).collect();
        if letters.len() < LETTERS || words(said).count() < WORDS {
            return;
        }
        letters.truncate(MOST);
        self.entries.push(Entry { letters: letters.into(), text: text.to_string(), opening });
    }

    /// The entry `text` comes closest to, when few enough letters are wrong and it ends past
    /// byte `from`. The one with the most letters right wins, so a longer title beats a
    /// shorter one inside it.
    pub fn nearest(&self, text: &str, from: usize) -> Option<Near<'_>> {
        let all: Vec<_> = words(text).collect();
        let all = &all[all.len().saturating_sub(WINDOW)..];
        let mut heard: Vec<u8> = Vec::with_capacity(all.len() * 5);
        // The word each letter is in.
        let mut of: Vec<usize> = Vec::with_capacity(all.len() * 5);
        for (at, word) in all.iter().enumerate() {
            heard.extend(key(word.text).chars().filter(|ch| ch.is_alphanumeric()).map(kind));
            of.resize(heard.len(), at);
        }
        let mut best: Option<(usize, &Entry, usize, usize)> = None;
        for entry in &self.entries {
            let len = entry.letters.len();
            let most = len / ONE_IN;
            if heard.len() + most < len {
                continue;
            }
            let Some((wrong, end)) = search(&entry.letters, heard.iter().copied(), most) else { continue };
            if all[of[end]].end <= from {
                continue;
            }
            let right = len - 2 * wrong;
            if best.is_none_or(|(held, ..)| right > held) {
                best = Some((right, entry, wrong, end));
            }
        }
        let (_, entry, wrong, end) = best?;
        // Read backwards from its end, the entry's first letter is where it started.
        let back: Vec<u8> = entry.letters.iter().rev().copied().collect();
        let (_, past) = search(&back, heard[..=end].iter().rev().copied(), wrong)?;
        let said = all[of[end - past]].start..all[of[end]].end;
        Some(Near { text: &entry.text, opening: entry.opening, said, wrong, of: entry.letters.len() })
    }
}

/// Where in `heard` the run closest to `entry` ends, and how many letters it has wrong, when
/// that is at most `most`.
fn search(entry: &[u8], heard: impl Iterator<Item = u8>, most: usize) -> Option<(usize, usize)> {
    let mut has = [0u64; KINDS];
    for (at, letter) in entry.iter().enumerate() {
        has[usize::from(*letter)] |= 1 << at;
    }
    let last = 1u64 << (entry.len() - 1);
    let (mut more, mut less) = (u64::MAX, 0u64);
    let mut wrong = entry.len();
    let mut best = None;
    for (at, letter) in heard.enumerate() {
        let same = has[usize::from(letter)];
        let down = same | less;
        let across = (((same & more).wrapping_add(more)) ^ more) | same;
        let mut up = less | !(across | more);
        let mut fall = more & across;
        wrong += usize::from(up & last != 0);
        wrong -= usize::from(fall & last != 0);
        up <<= 1;
        fall <<= 1;
        more = fall | !(down | up);
        less = up & down;
        if wrong <= most && best.is_none_or(|(least, _)| wrong < least) {
            best = Some((wrong, at));
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(entries: &[&str]) -> NearIndex {
        let mut index = NearIndex::default();
        for entry in entries {
            index.add(entry, entry, false);
        }
        index
    }

    #[test]
    fn it_finds_where_a_title_was_said_and_what_was_wrong() {
        let index = index(&["Hark! the Herald Angels Sing"]);
        let text = "Good morning. Hark, thou herald angel sing, glory to the king.";
        let near = index.nearest(text, 0).unwrap();
        assert_eq!(&text[near.said.clone()], "Hark, thou herald angel sing");
        // "thou" for "the" and a lost "s".
        assert_eq!((near.wrong, near.of), (3, 23));
        assert!(near.close());
        assert_eq!(index.nearest("Good morning to the angels.", 0), None);
    }

    #[test]
    fn a_title_that_ended_before_the_new_words_is_not_heard_again() {
        let index = index(&["Hark! the Herald Angels Sing"]);
        let text = "Hark the herald angels sing. Please be seated.";
        assert!(index.nearest(text, 0).is_some());
        assert_eq!(index.nearest(text, "Hark the herald angels sing.".len()), None);
    }

    #[test]
    fn the_longer_title_wins_and_a_short_one_is_left_out() {
        let index = index(&["Praise to the Lord, the Almighty", "Praise to the Lord, the", "Rock of Ages"]);
        let near = index.nearest("Praise to the Lord the almighty", 0).unwrap();
        assert_eq!(near.text, "Praise to the Lord, the Almighty");
        assert_eq!(index.nearest("Rock of Ages", 0), None);
    }

    #[test]
    fn a_long_entry_is_heard_by_its_start() {
        let long = "Immortal, invisible, God only wise, in light inaccessible hid from our eyes, most blessed, most glorious";
        let index = index(&[long]);
        let near = index.nearest("Immortal invisible God only wise in light inaccessible hid from our eyes most blessed", 0).unwrap();
        assert_eq!((near.wrong, near.of), (0, MOST));
    }

    #[test]
    fn twi_letters_are_told_apart() {
        let index = index(&["Onyame Yɛ Ɔdɔ Ma Yɛn Nyinaa"]);
        assert_eq!(index.nearest("onyame yɛ ɔdɔ ma yɛn nyinaa", 0).unwrap().wrong, 0);
        assert_eq!(index.nearest("onyame yɔ ɔdɔ ma yɛn nyinaa", 0).unwrap().wrong, 1);
    }

    #[test]
    fn a_short_title_needs_more_right_among_other_words() {
        let index = index(&["Lord, in the Morning"]);
        assert!(!index.nearest("they met in the hour in the morning light", 0).is_some_and(|near| near.close()));
    }
}
