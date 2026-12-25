//! What the phone's Search sheet asks for. `hark-api` knows nothing about the
//! song and Bible databases, so the app gives it a [`SearchProvider`], the
//! same way it gives it a `CommandSink`.

use std::fmt;
use std::sync::Arc;

use serde::Serialize;

/// The most characters of a query that are used. A longer one is cut, so a
/// pasted paragraph can't turn into a slow lookup.
pub const QUERY_MAX: usize = 80;

/// Which list the phone is searching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchKind {
    Songs,
    Bible,
}

impl SearchKind {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "songs" => Some(Self::Songs),
            "bible" => Some(Self::Bible),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Songs => "songs",
            Self::Bible => "bible",
        }
    }
}

/// What a result is, for its icon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HitKind {
    Song,
    Hymn,
    Verse,
}

/// One result. `id` is what the phone sends back with `cue_song` or
/// `cue_verse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub id: String,
    pub kind: HitKind,
    pub title: String,
    /// The line under the title, such as "SDA Hymnal 100 · Great is Thy faithfulness".
    pub detail: String,
    /// The words of a verse. Songs have none here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// The answer to one search.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Found {
    pub results: Vec<Hit>,
    /// The verses after a Bible reference, so a phone can step on.
    pub next: Vec<Hit>,
    /// The Bible the reference was read in, for the line above the results.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// The lookup could not be done. The text goes to the log, not to the phone.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct SearchError(pub String);

/// Looks things up in the song and Bible databases. Blocking, so the hub runs
/// it off the async runtime.
pub trait SearchProvider: Send + Sync {
    /// `query` is trimmed and at most [`QUERY_MAX`] characters, never empty.
    ///
    /// # Errors
    ///
    /// The databases could not be read.
    fn search(&self, kind: SearchKind, query: &str) -> Result<Found, SearchError>;
}

/// A provider for `HttpConfig`, which has to be `Debug` and `Clone`.
#[derive(Clone)]
pub struct Searcher(pub Arc<dyn SearchProvider>);

impl fmt::Debug for Searcher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Searcher")
    }
}

/// Trim `query` and cut it to [`QUERY_MAX`] characters.
pub fn clean_query(query: &str) -> &str {
    let query = query.trim();
    match query.char_indices().nth(QUERY_MAX) {
        Some((end, _)) => query[..end].trim_end(),
        None => query,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_parse_from_their_words() {
        assert_eq!(SearchKind::parse("songs"), Some(SearchKind::Songs));
        assert_eq!(SearchKind::parse("bible"), Some(SearchKind::Bible));
        assert_eq!([SearchKind::Songs, SearchKind::Bible].map(SearchKind::as_str), ["songs", "bible"]);
        assert_eq!(SearchKind::parse("Songs"), None);
        assert_eq!(SearchKind::parse(""), None);
    }

    #[test]
    fn a_long_query_is_cut_on_a_character_boundary() {
        let long = "é".repeat(QUERY_MAX + 20);
        assert_eq!(clean_query(&long).chars().count(), QUERY_MAX);
        assert_eq!(clean_query("  john 3:16  "), "john 3:16");
        assert_eq!(clean_query("   "), "");
    }

    #[test]
    fn a_hit_names_its_kind_and_leaves_out_text_it_does_not_have() {
        let hit = |kind, text: Option<&str>| {
            serde_json::to_value(Hit {
                id: "sda:1".into(),
                kind,
                title: "Praise".into(),
                detail: "SDA Hymnal 1".into(),
                text: text.map(Into::into),
            })
            .unwrap()
        };
        assert_eq!(hit(HitKind::Song, None)["kind"], "song");
        assert_eq!(hit(HitKind::Hymn, None)["kind"], "hymn");
        assert!(hit(HitKind::Hymn, None).get("text").is_none());
        let verse = hit(HitKind::Verse, Some("For God so loved"));
        assert_eq!(verse["kind"], "verse");
        assert_eq!(verse["text"], "For God so loved");
    }
}
