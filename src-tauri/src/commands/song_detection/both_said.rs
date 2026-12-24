//! Checks a hymn number against the title said beside it, as in "hymn 14, Amazing Grace".
//! Hymnals number the same hymn differently, so the title shows which one was meant.

use hark_bible::{BibleDb, SongSummary};
use hark_detection::{HymnalName, SongQuery, TitleCandidate};

use super::{
    normalized_eq, number_book, number_confidence, read, same_song, title_song, NumberBook,
    HYMNALS_FAILED,
};

/// What a number and the title beside it come to.
pub(super) enum BothSaid {
    /// The number's hymn has that title, so nothing changes. A copy of it in another hymnal
    /// is left out.
    Number(SongSummary),
    /// The number's hymn is another one, and this hymn in another hymnal has both. It is no
    /// surer than the number or the title was on its own.
    Other { song: SongSummary, at_most: f64 },
    /// No hymnal has both, so one of the two was said or heard wrong.
    Neither,
}

/// Checks the one hymn number in `queries` against the title said beside it. `None` when both
/// weren't said, or there is nothing to check: the hymnal or the hymn is missing, which the
/// operator is told about, and the title stands on its own.
pub(super) fn both_said(
    db: &BibleDb,
    number_hymnal: &str,
    named: Option<&HymnalName>,
    queries: &[SongQuery],
    unread: &mut bool,
) -> Option<BothSaid> {
    let (number, title) = number_and_title(queries)?;
    let NumberBook::Installed(slug) = number_book(db, number_hymnal, named, unread) else {
        return None;
    };
    let own = numbered(db, &slug, number, unread);
    // "Marching to Zion" is "Come, We That Love the Lord" in another hymnal.
    let titled = title_song(db, title, number_hymnal, unread);
    if let Some(own) = &own {
        let first = first_line(db, own, unread);
        let same = titled.as_ref().and_then(|(song, _)| first_line(db, song, unread));
        if is_called(own, first.as_deref(), &title.text)
            || first.zip(same).is_some_and(|(own, said)| same_song(&own, &said))
        {
            return Some(BothSaid::Number(own.clone()));
        }
    }
    // A hymnal named with the number is the only one meant.
    if named.is_none() {
        let installed = read(db.list_hymnals(), HYMNALS_FAILED, unread)?;
        let family = installed.iter().find(|h| h.slug == slug).and_then(|h| h.family.as_ref());
        let mut other = None;
        for hymnal in installed.iter().filter(|h| h.slug != slug) {
            let Some(song) = numbered(db, &hymnal.slug, number, unread) else {
                continue;
            };
            if !is_called(&song, first_line(db, &song, unread).as_deref(), &title.text) {
                continue;
            }
            // Numbers match across a family, so the operator's copy is this hymn in their language.
            if let Some(own) = own.as_ref().filter(|_| family.is_some() && hymnal.family.as_ref() == family) {
                return Some(BothSaid::Number(own.clone()));
            }
            other.get_or_insert(song);
        }
        if let Some(song) = other {
            let at_most = match &titled {
                Some((_, called)) if title.cued => *called,
                _ if own.is_some() => number_confidence(),
                _ => 0.75,
            };
            return Some(BothSaid::Other { song, at_most });
        }
    }
    (own.is_some() && titled.is_some()).then_some(BothSaid::Neither)
}

fn number_and_title(queries: &[SongQuery]) -> Option<(i32, &TitleCandidate)> {
    let mut numbers = queries.iter().filter_map(|query| match query {
        SongQuery::HymnNumber { number, .. } | SongQuery::HymnCard { number, .. } => Some(*number),
        _ => None,
    });
    let (Some(number), None) = (numbers.next(), numbers.next()) else {
        return None;
    };
    queries.iter().find_map(|query| match query {
        SongQuery::Title(title) if title.whole => Some((number, title)),
        _ => None,
    })
}

fn numbered(db: &BibleDb, slug: &str, number: i32, unread: &mut bool) -> Option<SongSummary> {
    read(db.get_song_by_number(slug, i64::from(number)), "Hymn lookup failed", unread).flatten()
}

fn first_line(db: &BibleDb, song: &SongSummary, unread: &mut bool) -> Option<String> {
    let song = read(db.get_song(&song.hymnal_slug, song.id), "Hymn lookup failed", unread)??;
    Some(song.sections.first()?.text.lines().next()?.to_owned())
}

/// Whether `said`, an installed title or first line, is this song's title or first line.
fn is_called(song: &SongSummary, first_line: Option<&str>, said: &str) -> bool {
    let fits = |words: &str| normalized_eq(words, said) || same_song(words, said);
    fits(hark_detection::songs::plain_title(&song.title)) || first_line.is_some_and(fits)
}
