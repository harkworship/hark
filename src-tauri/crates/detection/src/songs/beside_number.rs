//! Finds the installed title said right beside a hymn number, as in "hymn 14, Amazing Grace",
//! so the app can check one against the other: hymnals number the same hymn differently.

use super::known_titles::{exclaimed, key, words, TitleIndex};
use super::words::FILLER;
use crate::direct::parser::{among as is_any, parse_spoken_number};

/// Words that join a hymn number to its own title: "hymn 14 is called Amazing Grace", "Hymn
/// 14, let us sing Amazing Grace", "Amazing Grace, that's hymn number 14". Closed, so "hymn 14
/// and then Amazing Grace" stays two hymns.
const JOINS: &[&str] = &[
    "hymn", "song", "number", "no", "the", "title", "titled", "entitled", "called", "is", "it",
    "it's", "that", "that's", "which", "let", "let's", "us", "sing",
];

/// The title said right before or after hymn `number` in `text`, as the hymnal writes it. It
/// ends at a pause, so "Hymn 14, blessed assurance is ours" names none.
pub(super) fn title_beside(index: &TitleIndex, text: &str, number: i32) -> Option<String> {
    let all: Vec<_> = words(text).collect();
    let keys: Vec<String> = all.iter().map(|word| key(word.text)).collect();
    let is_number = |at: usize| match keys[at].parse::<i32>() {
        Ok(said) => said == number,
        Err(_) => parse_spoken_number(&keys[at]).is_some(),
    };
    let joins = |at: usize| is_any(&keys[at], JOINS) || is_any(&keys[at], FILLER);
    let title = |at: usize| {
        let (len, title) = index.title_at(&keys, at)?;
        let end = at + len;
        let rest = &text[all[end - 1].end..];
        let pauses = rest.trim().is_empty() || rest.starts_with(|ch: char| !ch.is_whitespace());
        (pauses && !exclaimed(&keys[at..end])).then_some((end, title))
    };
    let after = |number: usize| {
        for at in number + 1..keys.len() {
            if let Some((_, title)) = title(at) {
                return Some(title);
            }
            if !joins(at) {
                break;
            }
        }
        None
    };
    if let Some(title) = (0..keys.len()).filter(|at| is_number(*at)).find_map(after) {
        return Some(title.to_owned());
    }
    (0..keys.len()).find_map(|at| {
        let (end, title) = title(at)?;
        let gap = (end..keys.len()).take_while(|at| joins(*at)).count();
        let next = end + gap;
        (gap > 0 && next < keys.len() && is_number(next)).then(|| title.to_owned())
    })
}

/// Whether two titles have the same words, however they are cased and punctuated.
pub(super) fn same_words(a: &str, b: &str) -> bool {
    words(a).map(|word| key(word.text)).eq(words(b).map(|word| key(word.text)))
}
