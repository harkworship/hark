//! Hark's own hymnal files, and the packs of them Hark downloads.

use hark_bible::{NewSong, NewSongSection};
use serde::Deserialize;

use super::{derive_label, normalize_kind, tidy_section_text, NO_TITLE, NO_WORDS};

/// Hymnal metadata from a Hark JSON file. The `songs` array is returned
/// separately as parsed [`NewSong`]s.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HymnalMeta {
    pub name: String,
    pub language: String,
    pub family: Option<String>,
}

/// Serde mirror of the Hark hymnal JSON file.
#[derive(Deserialize)]
struct HarkHymnalJson {
    pub(super) name: String,
    #[serde(default = "default_language")]
    pub(super) language: String,
    #[serde(default)]
    pub(super) family: Option<String>,
    #[serde(default)]
    pub(super) songs: Vec<HarkSongJson>,
}

#[derive(Deserialize)]
struct HarkSongJson {
    #[serde(default)]
    pub(super) number: Option<i64>,
    #[serde(default)]
    pub(super) title: String,
    #[serde(default)]
    pub(super) sections: Vec<HarkSectionJson>,
}

#[derive(Deserialize)]
struct HarkSectionJson {
    #[serde(default = "default_kind")]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) label: Option<String>,
    #[serde(default)]
    pub(super) text: String,
}

fn default_language() -> String {
    "en".to_string()
}

fn default_kind() -> String {
    "verse".to_string()
}

/// Parse a Hark hymnal JSON document into its metadata, its songs and why each
/// skipped song was dropped (`"<title>: <reason>"`).
///
/// A missing `language` defaults to "en" and a missing section `kind` to
/// "verse". Unknown kinds become "other". A missing `label` is derived from the
/// per-kind ordinal, like "Verse 1" or "Chorus". Sections with no text are
/// dropped, and a song left with no sections or no title is skipped.
pub(super) fn parse_hark_json_full(
    text: &str,
) -> Result<(HymnalMeta, Vec<NewSong>, Vec<String>), String> {
    let doc: HarkHymnalJson = serde_json::from_str(text).map_err(|e| {
        log::warn!("[HYMNAL-IMPORT] the hymnal file can't be read: {e}");
        "That isn't a hymnal Hark can open. It may be damaged. Pick another, or save it again."
    })?;
    hymnal_from_doc(doc)
}

/// One hymnal in a downloaded hymnal pack: a Hark hymnal plus the slug it
/// keeps on every computer, so Hark can tell it is already there.
#[derive(Deserialize)]
struct PackHymnalJson {
    pub(super) slug: String,
    #[serde(flatten)]
    pub(super) hymnal: HarkHymnalJson,
}

#[derive(Deserialize)]
struct HymnalPackJson {
    pub(super) format: u32,
    pub(super) hymnals: Vec<PackHymnalJson>,
}

/// A hymnal from a pack, ready to write.
#[derive(Debug)]
pub struct PackHymnal {
    pub slug: String,
    pub meta: HymnalMeta,
    pub songs: Vec<NewSong>,
}

/// The hymnals in a pack's `pack.json`. Each slug must be `id` or start with
/// `id-`, so a pack can only ever add its own hymnals. A song that won't parse
/// fails the whole pack: the file is ours and was checked when it was built.
pub fn parse_hymnal_pack(json: &[u8], id: &str) -> Result<Vec<PackHymnal>, String> {
    let damaged = || "The hymnal's file is damaged. Try again later.".to_string();
    let pack: HymnalPackJson = serde_json::from_slice(json).map_err(|_| damaged())?;
    if pack.format != 1 {
        return Err("Update Hark to add this hymnal.".into());
    }
    if pack.hymnals.is_empty() {
        return Err(damaged());
    }
    pack.hymnals
        .into_iter()
        .map(|h| {
            let own = h.slug == id || h.slug.strip_prefix(id).is_some_and(|r| r.starts_with('-'));
            if !own {
                return Err(damaged());
            }
            let (meta, songs, errors) = hymnal_from_doc(h.hymnal).map_err(|_| damaged())?;
            if !errors.is_empty() || songs.is_empty() {
                return Err(damaged());
            }
            Ok(PackHymnal {
                slug: h.slug,
                meta,
                songs,
            })
        })
        .collect()
}

/// Check and tidy one parsed Hark hymnal.
fn hymnal_from_doc(
    doc: HarkHymnalJson,
) -> Result<(HymnalMeta, Vec<NewSong>, Vec<String>), String> {
    if doc.name.trim().is_empty() {
        return Err(
            "The hymnal in that file has no name. Add one to the file, then import it again.".into(),
        );
    }

    let meta = HymnalMeta {
        name: doc.name.trim().to_string(),
        language: {
            let l = doc.language.trim();
            if l.is_empty() {
                "en".to_string()
            } else {
                l.to_string()
            }
        },
        family: doc.family.and_then(|f| {
            let t = f.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }),
    };

    let mut songs = Vec::new();
    let mut errors = Vec::new();
    for (idx, raw) in doc.songs.into_iter().enumerate() {
        let title = raw.title.trim().to_string();
        let display = if title.is_empty() {
            format!("Song {}", idx + 1)
        } else {
            title.clone()
        };

        let mut sections = Vec::new();
        // Per-kind counters, so missing labels become "Verse 1", "Verse 2", and so on.
        let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for sec in raw.sections {
            let kind = normalize_kind(&sec.kind);
            let text = tidy_section_text(&sec.text);
            if text.is_empty() {
                continue; // drop empty-text sections
            }
            let ordinal = {
                let c = counts.entry(kind.clone()).or_insert(0);
                *c += 1;
                *c
            };
            let label = sec
                .label
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| derive_label(&kind, ordinal));
            sections.push(NewSongSection { label, kind, text });
        }

        if title.is_empty() {
            errors.push(format!("{display}: {NO_TITLE}"));
            continue;
        }
        if sections.is_empty() {
            errors.push(format!("{display}: {NO_WORDS}"));
            continue;
        }
        songs.push(NewSong {
            number: raw.number,
            title,
            sections,
        });
    }

    Ok((meta, songs, errors))
}
