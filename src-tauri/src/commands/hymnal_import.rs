//! Hymnal import. Turns external song collections into user hymnals.
//!
//! Three file formats are supported. Each has a pure parser that knows nothing
//! about Tauri, so the tests can call it directly:
//!   * `OpenLyrics`: `<song>` XML, one file or many in a `.zip` or folder.
//!     This is the format `OpenLP` and similar apps exchange.
//!   * Hark JSON: our own `{ name, language?, family?, songs[] }` shape, a serde
//!     mirror of the input used to build the bundled DB.
//!   * TXT folder: the Seventh-day Adventist raw-text layout (`NNN.txt`, one
//!     hymn per file), ported from `data/download-hymnal.ts`.
//!
//! The `#[tauri::command]` wrappers read the file or folder, run the matching
//! parser, and pass the resulting [`hark_bible::NewSong`]s to `BibleDb::create_user_hymnal`, or to
//! `BibleDb::replace_user_hymnal` when they correct a hymnal imported before. If no
//! song parses, the command returns an `Err` and changes nothing.
//!
//! # Known limitations
//!
//! `verseOrder` is ignored. Sections are imported in document order, so a
//! chorus that `verseOrder` repeats after every verse appears only once.

mod hark_json;
mod openlyrics;
mod text;
mod xml;

use std::borrow::Cow;
use std::path::Path;
use std::sync::Mutex;

use hark_decks::disk_reason;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::state::{bible_db, lasting_db, AppState};
use hark_bible::{BibleError, HymnalInfo, NewHymnal, NewSong};
use hark_json::{parse_hark_json_full, HymnalMeta};
pub use hark_json::parse_hymnal_pack;
use openlyrics::parse_openlyrics_source;
use text::parse_txt_folder;

/// Section kinds the write layer and frontend understand. Any other kind is
/// normalized to "other".
const KNOWN_KINDS: &[&str] = &["verse", "refrain", "chorus", "bridge", "other"];

/// Max per-file error strings in an [`ImportResult`]. The rest collapse into one
/// "…and N more" line so a bad archive can't send megabytes of errors to the UI.
const MAX_ERRORS: usize = 20;

// ── Result shape, serialized to the TS layer ─────────────────────

/// Outcome of one import: the hymnal and how many songs made it in.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Slug of the user hymnal the songs went into (`user-<uuid>`).
    pub slug: String,
    /// Display name of the hymnal.
    pub name: String,
    /// Number of songs successfully imported.
    pub imported: usize,
    /// Songs that were unparseable or empty and so not imported.
    pub skipped: usize,
    /// Reasons for skipped songs or files, capped at [`MAX_ERRORS`].
    pub errors: Vec<String>,
}

/// What an import command answers.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Imported {
    Done(ImportResult),
    /// The operator imported a hymnal of this name before, so nothing is written until they
    /// choose: `same` is that hymnal, `imported` and `skipped` what the file holds.
    Same { same: HymnalInfo, imported: usize, skipped: usize },
}

/// The operator's choice when they imported a hymnal of the same name before.
#[derive(Debug, Deserialize)]
pub struct SameName {
    /// The slug of the hymnal whose place the songs take. Without one, both are kept.
    replace: Option<String>,
}

// ── Section-kind / label helpers ─────────────────────────────────────────────

/// Normalize a kind string to [`KNOWN_KINDS`]. Unknown kinds become "other".
fn normalize_kind(kind: &str) -> String {
    let k = kind.trim().to_lowercase();
    if KNOWN_KINDS.contains(&k.as_str()) {
        k
    } else {
        "other".to_string()
    }
}

/// Uppercase the first character of `s` and lowercase the rest. Turns an
/// unknown verse name into a label.
fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase(),
        None => String::new(),
    }
}

/// Collapse runs of blank lines and trim blank lines from both ends of a
/// section body. Single blank lines inside stay as paragraph breaks.
fn tidy_section_text(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').map(str::trim).collect();
    let mut out: Vec<&str> = Vec::with_capacity(lines.len());
    let mut prev_blank = true; // leading blanks are skipped
    for line in lines {
        let blank = line.trim().is_empty();
        if blank && prev_blank {
            continue; // collapse consecutive blanks (and skip leading ones)
        }
        out.push(line);
        prev_blank = blank;
    }
    // Drop a single trailing blank left by the collapse logic.
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// Label a section from its per-kind ordinal, e.g. the 2nd verse is "Verse 2".
/// Verses are always numbered. Chorus, refrain and bridge stay bare the first
/// time and get a number only when they repeat.
fn derive_label(kind: &str, ordinal: usize) -> String {
    match kind {
        "verse" => format!("Verse {ordinal}"),
        "refrain" => {
            if ordinal <= 1 {
                "Refrain".to_string()
            } else {
                format!("Refrain {ordinal}")
            }
        }
        "chorus" => {
            if ordinal <= 1 {
                "Chorus".to_string()
            } else {
                format!("Chorus {ordinal}")
            }
        }
        "bridge" => {
            if ordinal <= 1 {
                "Bridge".to_string()
            } else {
                format!("Bridge {ordinal}")
            }
        }
        _ => {
            if ordinal <= 1 {
                "Section".to_string()
            } else {
                format!("Section {ordinal}")
            }
        }
    }
}

/// Sort key: number ascending with `None` last, then title.
fn song_sort_key(song: &NewSong) -> (i64, &str) {
    (song.number.unwrap_or(i64::MAX), song.title.as_str())
}

/// Display label for a path: its file name, or the whole path if it has none.
fn file_label(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |n| n.to_string_lossy().into_owned(),
    )
}

/// The text of a hymnal file, without the byte order mark some editors put in front.
fn read_text(path: &Path) -> std::io::Result<String> {
    let bytes = std::fs::read(path)?;
    xml::text_of(&bytes).map(Cow::into_owned).map_err(std::io::Error::other)
}

/// What to say when a hymnal file or its folder can't be read.
fn unread(path: &Path, e: &std::io::Error) -> String {
    format!("Hark couldn't read {}: {}", path.display(), disk_reason(e))
}

// ── Commit parsed songs as a user hymnal ─────────────────────────────────────

/// Cap and summarize an error list for an [`ImportResult`].
fn cap_errors(mut errors: Vec<String>) -> Vec<String> {
    if errors.len() > MAX_ERRORS {
        let extra = errors.len() - MAX_ERRORS;
        errors.truncate(MAX_ERRORS);
        errors.push(format!("…and {extra} more"));
    }
    errors
}

/// How the slug of a hymnal the operator imported starts. Those that came with Hark or were
/// downloaded have names, like `sda` and `pcg-twi`, and an import never replaces one.
const IMPORTED_SLUG: &str = "user-";

fn new_slug() -> String {
    format!("{IMPORTED_SLUG}{}", uuid::Uuid::new_v4())
}

/// What the operator reads when an import came without a name for the hymnal.
const NO_NAME: &str = "Give the hymnal a name, then import it again.";
/// Why one song of an import was left out, after its file name or title.
const NO_TITLE: &str = "it has no title";
const NO_WORDS: &str = "it has no words";
/// What the operator reads when an import panics, most likely on a malformed file.
const IMPORT_STOPPED: &str = "The import stopped unexpectedly. Check the file, then try again.";
/// What the operator reads when a delete or rename panics.
const CHANGE_STOPPED: &str =
    "The hymnal change stopped unexpectedly. Check the hymnal list, then try again.";

/// Run a hymnal parse or write off the async workers. A write can wait on other
/// writers, and a big import takes up to a second to parse or write. A panic
/// gives the operator `stopped`, not the task error text.
async fn run_blocking<T: Send + 'static, E: std::fmt::Display + Send + 'static>(
    stopped: &'static str,
    work: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| {
            log::error!("[HYMNAL-IMPORT] {stopped} ({e})");
            stopped.to_string()
        })?
        .map_err(|e| e.to_string())
}

/// Write parsed songs as a user hymnal, a new one or in the place of one
/// imported before, as `choice` says. Without a choice, a hymnal of the same
/// name comes back as [`Imported::Same`] and nothing is written.
///
/// If no songs parsed, this returns an `Err` with the first reason and changes
/// nothing. `meta` supplies the name, language and family. User
/// imports never carry a license.
async fn commit_import(
    state: &State<'_, Mutex<AppState>>,
    meta: HymnalMeta,
    songs: Vec<NewSong>,
    errors: Vec<String>,
    choice: Option<SameName>,
) -> Result<Imported, String> {
    let skipped = errors.len();
    if songs.is_empty() {
        // Quotes the first reason and counts the rest, as the page does when only
        // some songs were skipped.
        let why = match errors.as_slice() {
            [] => String::new(),
            [only] => format!(" {only}"),
            [first, rest @ ..] => format!(" {first} (+{} more)", rest.len()),
        };
        return Err(format!("It has no songs Hark can read.{why}"));
    }

    let db = lasting_db(state)?;

    let imported = songs.len();
    let new_hymnal = NewHymnal {
        name: meta.name,
        language: meta.language,
        family: meta.family,
        license: String::new(),
    };
    run_blocking(IMPORT_STOPPED, move || {
        let info = match choice.map(|c| c.replace) {
            Some(Some(slug)) if slug.starts_with(IMPORTED_SLUG) => {
                db.replace_user_hymnal(&slug, &new_hymnal, &songs)?
            }
            Some(Some(slug)) => {
                return Err(BibleError::InvalidReference(format!(
                    "only an imported hymnal can be replaced: {slug}"
                )))
            }
            None => {
                let name = new_hymnal.name.to_lowercase();
                // The newest is last in the list.
                let same = db.list_hymnals()?.into_iter().rfind(|h| {
                    h.slug.starts_with(IMPORTED_SLUG) && h.name.trim().to_lowercase() == name
                });
                if let Some(same) = same {
                    return Ok(Imported::Same { same, imported, skipped });
                }
                db.create_user_hymnal(&new_slug(), &new_hymnal, &songs)?
            }
            Some(None) => db.create_user_hymnal(&new_slug(), &new_hymnal, &songs)?,
        };
        Ok(Imported::Done(ImportResult {
            slug: info.slug,
            name: info.name,
            imported,
            skipped,
            errors: cap_errors(errors),
        }))
    })
    .await
}

// ── Tauri commands ───────────────────────────────────────────────────────────

/// Import an `OpenLyrics` source (a `.zip`, `.xml`, or folder of `*.xml`) into a
/// user hymnal named `name`. See [`commit_import`] for `choice`.
#[tauri::command]
pub async fn import_openlyrics(
    state: State<'_, Mutex<AppState>>,
    path: String,
    name: String,
    language: Option<String>,
    choice: Option<SameName>,
) -> Result<Imported, String> {
    let trimmed_name = name.trim().to_string();
    if trimmed_name.is_empty() {
        return Err(NO_NAME.to_string());
    }
    let (songs, errors) = run_blocking(IMPORT_STOPPED, move || {
        parse_openlyrics_source(Path::new(&path))
    })
    .await?;
    let meta = HymnalMeta {
        name: trimmed_name,
        language: language
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .unwrap_or_else(|| "en".to_string()),
        family: None,
    };
    commit_import(&state, meta, songs, errors, choice).await
}

/// Import a Hark hymnal. `path` is either a `.json` file, which carries its own
/// metadata, or a directory in the SDA TXT layout. A directory needs `name`.
/// See [`commit_import`] for `choice`.
#[tauri::command]
pub async fn import_hark_hymnal(
    state: State<'_, Mutex<AppState>>,
    path: String,
    name: Option<String>,
    choice: Option<SameName>,
) -> Result<Imported, String> {
    // A stat on a network drive can stall, so it stays off the async worker.
    let is_dir = tokio::fs::metadata(&path).await.is_ok_and(|m| m.is_dir());
    if is_dir {
        // TXT folder mode. The folder has no metadata, so `name` is required.
        let name = name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .ok_or(NO_NAME)?;
        let (songs, errors) = run_blocking(IMPORT_STOPPED, move || {
            parse_txt_folder(Path::new(&path))
        })
        .await?;
        let meta = HymnalMeta {
            name,
            language: "en".to_string(),
            family: None,
        };
        commit_import(&state, meta, songs, errors, choice).await
    } else {
        let (meta, songs, errors) = run_blocking(IMPORT_STOPPED, move || {
            let p = Path::new(&path);
            let text = read_text(p).map_err(|e| unread(p, &e))?;
            parse_hark_json_full(&text)
        })
        .await?;
        commit_import(&state, meta, songs, errors, choice).await
    }
}

/// Delete a user-imported hymnal.
#[tauri::command]
pub async fn delete_hymnal(
    state: State<'_, Mutex<AppState>>,
    slug: String,
) -> Result<(), String> {
    let db = bible_db(&state)?;
    run_blocking(CHANGE_STOPPED, move || db.delete_user_hymnal(&slug)).await
}

/// Rename a user-imported hymnal.
#[tauri::command]
pub async fn rename_hymnal(
    state: State<'_, Mutex<AppState>>,
    slug: String,
    name: String,
) -> Result<(), String> {
    let db = bible_db(&state)?;
    run_blocking(CHANGE_STOPPED, move || db.rename_user_hymnal(&slug, &name)).await
}

#[cfg(test)]
mod tests;
