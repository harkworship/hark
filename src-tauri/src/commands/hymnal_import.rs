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
//! The `#[tauri::command]` wrappers decode their input (a path, a folder, or
//! base64 bytes for drag-drop), run the matching parser, and pass the
//! resulting [`hark_bible::NewSong`]s to `BibleDb::create_user_hymnal`. If no
//! song parses, the command returns an `Err` and creates no hymnal.
//!
//! # Known limitations
//!
//! `verseOrder` is ignored. Sections are imported in document order, so a
//! chorus that `verseOrder` repeats after every verse appears only once.

use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use quick_xml::escape::unescape;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::state::{bible_db, lasting_db, AppState};
use hark_bible::{HymnalInfo, NewHymnal, NewSong, NewSongSection};

/// Section kinds the write layer and frontend understand. Any other kind is
/// normalized to "other".
const KNOWN_KINDS: &[&str] = &["verse", "refrain", "chorus", "bridge", "other"];

/// Max per-file error strings in an [`ImportResult`]. The rest collapse into one
/// "…and N more" line so a bad archive can't send megabytes of errors to the UI.
const MAX_ERRORS: usize = 20;

// ── Result and upload shapes, serialized to the TS layer ─────────────────────

/// Outcome of one import: the new hymnal and how many songs made it in.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Slug of the newly-created user hymnal (`user-<uuid>`).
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

/// One file from drag-and-drop. With native drag-drop disabled the webview
/// sends bytes instead of a path. Same shape as `media::MediaUpload`.
#[derive(Deserialize)]
pub struct HymnalUpload {
    /// Original file name, used in decode error messages.
    name: String,
    /// Base64 file contents. Accepts `data_base64` and the camelCase `dataBase64`
    /// that the JS bridge tends to send.
    #[serde(alias = "dataBase64")]
    data_base64: String,
}

// ── Small namespace-tolerant XML DOM over quick-xml ──────────────────────────

/// A parsed XML element, keyed by its local name (the part after any
/// `prefix:`). Real `OpenLyrics` files bind the song namespace either as the
/// default (`xmlns="…2009/song"`) or under some prefix. Matching on the local
/// name handles both without resolving URIs.
struct XmlNode {
    /// Local name with any namespace prefix stripped (`song`, `verse`, `lines`).
    /// Text nodes use the reserved name `#text` and keep their content in
    /// [`XmlNode::raw_text`].
    name: String,
    attrs: Vec<(String, String)>,
    /// Child elements and text nodes in document order. Text between tags becomes
    /// a `#text` child so reading order is kept. `<lines>` depends on this, since
    /// `<br/>` sits between bare runs of text.
    children: Vec<XmlNode>,
    /// Content of a `#text` node (empty for element nodes).
    raw_text: String,
}

impl XmlNode {
    fn element(name: String, attrs: Vec<(String, String)>) -> XmlNode {
        XmlNode {
            name,
            attrs,
            children: Vec::new(),
            raw_text: String::new(),
        }
    }

    fn text_node(content: String) -> XmlNode {
        XmlNode {
            name: "#text".into(),
            attrs: Vec::new(),
            children: Vec::new(),
            raw_text: content,
        }
    }

    /// Attribute value by local name, e.g. `entry` or `name`.
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    /// Direct text of this element, concatenated. Text inside nested elements is
    /// ignored, which is fine for leaf elements like `<title>`.
    fn text(&self) -> String {
        self.children
            .iter()
            .filter(|c| c.name == "#text")
            .map(|c| c.raw_text.as_str())
            .collect()
    }

    /// First direct element child with the given local name.
    fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.name == name)
    }

    /// All direct element children with the given local name, in order.
    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children.iter().filter(move |c| c.name == name)
    }

    /// First descendant (depth-first) with the given local name.
    fn descendant(&self, name: &str) -> Option<&XmlNode> {
        for c in &self.children {
            if c.name == name {
                return Some(c);
            }
            if let Some(d) = c.descendant(name) {
                return Some(d);
            }
        }
        None
    }
}

/// Strip a `prefix:` from a qualified XML name, keeping the local part.
fn local_name(qname: &str) -> String {
    qname.rsplit_once(':').map_or(qname, |(_, local)| local).to_string()
}

/// Build an [`XmlNode`] from a start or empty tag. Attribute keys are reduced to
/// their local name too, so namespaced attributes match.
fn node_from(e: &BytesStart) -> Result<XmlNode, String> {
    let name = local_name(e.name().as_ref());
    let mut attrs = Vec::new();
    for a in e.attributes() {
        let a = a.map_err(|err| err.to_string())?;
        let key = local_name(a.key.as_ref());
        let val = a
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|err| err.to_string())?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(XmlNode::element(name, attrs))
}

/// Parse an XML document into a single root [`XmlNode`].
///
/// Self-closing tags become childless elements. `<br/>` stays as an empty `br`
/// node so verse parsing can turn it into a newline. Text between tags is
/// stored as `#text` children in document order, so `… sound<br/>That saved …`
/// keeps its line break in the right place. Inline elements we don't model,
/// like `<chord/>` or `<tag/>`, are walked for their text. Malformed XML
/// returns an `Err`.
fn parse_xml(bytes: &[u8]) -> Result<XmlNode, String> {
    let mut reader = Reader::from_reader(bytes);
    let mut buf = Vec::new();
    let mut stack: Vec<XmlNode> =
        vec![XmlNode::element("#root".into(), Vec::new())];

    loop {
        match reader.read_event_into(&mut buf).map_err(|e| e.to_string())? {
            Event::Start(e) => stack.push(node_from(&e)?),
            Event::Empty(e) => {
                let node = node_from(&e)?;
                if let Some(top) = stack.last_mut() {
                    top.children.push(node);
                }
            }
            Event::Text(e) => {
                let t = e.xml10_content();
                if !t.is_empty() {
                    if let Some(top) = stack.last_mut() {
                        top.children.push(XmlNode::text_node(t.into_owned()));
                    }
                }
            }
            Event::GeneralRef(e) => {
                // `&amp;`, `&#8217;` and the like arrive on their own, between two texts.
                let entity = format!("&{};", &*e);
                let t = unescape(&entity).map_err(|err| err.to_string())?;
                if let Some(top) = stack.last_mut() {
                    top.children.push(XmlNode::text_node(t.into_owned()));
                }
            }
            Event::CData(e) => {
                // OpenLyrics rarely uses CDATA, but treat it as plain text.
                let t = e.into_inner().into_owned();
                if !t.is_empty() {
                    if let Some(top) = stack.last_mut() {
                        top.children.push(XmlNode::text_node(t));
                    }
                }
            }
            Event::End(_) => {
                if stack.len() > 1 {
                    let node = stack.pop().unwrap();
                    stack.last_mut().unwrap().children.push(node);
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }

    // The document element is the first non-`#text` child of the synthetic root.
    // The parser may emit whitespace text before the root tag.
    stack
        .pop()
        .and_then(|root| root.children.into_iter().find(|c| c.name != "#text"))
        .ok_or_else(|| "empty XML document".to_string())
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

// ── OpenLyrics parser ────────────────────────────────────────────────────────

/// Map an `OpenLyrics` `<verse name="…">` value to `(kind, label)`.
///
/// `OpenLyrics` names are a letter for the section type, then an optional
/// number and a language or part suffix: `v1`, `v1a`, `c`, `c2`, `b`, `p`, `e`.
/// We read the first letter and the first run of digits:
///   * `v<n>` → verse / "Verse <n>", or "Verse" with no number
///   * `c` / `c<n>` → chorus / "Chorus[ n]"
///   * `b…` → bridge / "Bridge"
///   * `p…` → other / "Pre-Chorus"
///   * `e…` → other / "Ending"
///   * anything else → other / the raw name, capitalized
fn map_verse_name(name: &str) -> (&'static str, String) {
    let trimmed = name.trim();
    let lower = trimmed.to_lowercase();
    let mut chars = lower.chars();
    let first = chars.next();
    // First run of digits after the leading letter (e.g. "v12a" → 12).
    let digits: String = lower
        .chars()
        .skip(1)
        .take_while(char::is_ascii_digit)
        .collect();

    match first {
        Some('v') => {
            let label = if digits.is_empty() {
                "Verse".to_string()
            } else {
                format!("Verse {digits}")
            };
            ("verse", label)
        }
        Some('c') => {
            let label = if digits.is_empty() {
                "Chorus".to_string()
            } else {
                format!("Chorus {digits}")
            };
            ("chorus", label)
        }
        Some('b') => ("bridge", "Bridge".to_string()),
        Some('p') => ("other", "Pre-Chorus".to_string()),
        Some('e') => ("other", "Ending".to_string()),
        _ => ("other", capitalize(trimmed)),
    }
}

/// Flatten the inline content of a `<lines>` element into one string.
///
/// Children are walked in document order. `<br/>` becomes `\n` and a `#text`
/// node adds its content. Other inline elements like `<chord/>` or `<tag>` add
/// nothing themselves, but their own text is kept. So `… sound<br/>That …`
/// becomes `… sound\nThat …`.
fn flatten_lines(lines: &XmlNode) -> String {
    fn walk(node: &XmlNode, out: &mut String) {
        for child in &node.children {
            match child.name.as_str() {
                "#text" => out.push_str(&child.raw_text),
                "br" => out.push('\n'),
                "comment" => {} // editorial text that isn't sung
                _ => walk(child, out), // chord/tag/etc: keep nested text only
            }
        }
    }
    let mut s = String::new();
    walk(lines, &mut s);
    s
}

/// Parse a single `OpenLyrics` `<song>` document into a [`NewSong`].
///
/// Elements match on local name, so any namespace prefix works. The title is
/// the first `properties/titles/title` and the number is the first numeric
/// `songbook@entry`. Each `lyrics/verse` becomes one section. Several `<lines>`
/// blocks in one verse become stanzas separated by a blank line. Sections with
/// no text are dropped, because the write layer's FTS body builder expects
/// text. A song with no title or no non-empty section returns an `Err` so the
/// caller can count it as skipped.
fn parse_openlyrics(xml: &str) -> Result<NewSong, String> {
    let root = parse_xml(xml.as_bytes())?;
    if root.name != "song" {
        return Err(format!("not an OpenLyrics <song> (root = <{}>)", root.name));
    }

    let title = root
        .descendant("titles")
        .and_then(|t| t.child("title"))
        .map(|t| t.text().trim().to_string())
        .filter(|t| !t.is_empty())
        .ok_or_else(|| "song has no <title>".to_string())?;

    let number = root
        .descendant("songbooks")
        .and_then(|sb| sb.child("songbook"))
        .and_then(|sb| sb.attr("entry"))
        .and_then(|e| e.trim().parse::<i64>().ok());

    let mut sections = Vec::new();
    if let Some(lyrics) = root.descendant("lyrics") {
        // Count how many <verse> elements share each `name`. Only names that repeat
        // need a lang/translit suffix on their label.
        let mut name_counts: std::collections::HashMap<&str, usize> =
            std::collections::HashMap::new();
        for verse in lyrics.children_named("verse") {
            let name = verse.attr("name").unwrap_or("");
            *name_counts.entry(name).or_insert(0) += 1;
        }

        for verse in lyrics.children_named("verse") {
            let name = verse.attr("name").unwrap_or("");
            let (kind, base_label) = map_verse_name(name);

            // When a verse name repeats (v1 in lang="he" and v1 in lang="en"), append
            // the lang tag, plus translit if present, in parentheses.
            let label = if name_counts.get(name).copied().unwrap_or(0) > 1 {
                let lang = verse.attr("lang");
                let translit = verse.attr("translit");
                match (lang, translit) {
                    (Some(l), Some(_tr)) => format!("{base_label} ({l}, translit)"),
                    (Some(l), None) => format!("{base_label} ({l})"),
                    _ => base_label,
                }
            } else {
                base_label
            };

            // Each <lines> block is a stanza. Join them with a blank line, then tidy the
            // whole section.
            let stanzas: Vec<String> = verse
                .children_named("lines")
                .map(flatten_lines)
                .map(|s| tidy_section_text(&s))
                .filter(|s| !s.is_empty())
                .collect();
            let text = tidy_section_text(&stanzas.join("\n\n"));
            if text.is_empty() {
                continue; // drop empty sections (FTS body builder needs non-empty)
            }
            sections.push(NewSongSection {
                label,
                kind: kind.to_string(),
                text,
            });
        }
    }

    if sections.is_empty() {
        return Err(format!("song \"{title}\" has no non-empty sections"));
    }

    Ok(NewSong {
        number,
        title,
        sections,
    })
}

/// Sort key: number ascending with `None` last, then title.
fn song_sort_key(song: &NewSong) -> (i64, &str) {
    (song.number.unwrap_or(i64::MAX), song.title.as_str())
}

/// Parse every `*.xml` in a `.zip` or a directory as `OpenLyrics` songs.
///
/// For a zip, every `*.xml` entry is read in memory and parsed, skipping the
/// `__MACOSX/` folder Finder adds. For a directory, it reads `*.xml` in the
/// folder and one level of subfolders. A file that fails to parse is recorded
/// as `"<filename>: <error>"` and skipped. Songs are sorted by
/// [`song_sort_key`] so output order is stable.
fn parse_openlyrics_source(path: &Path) -> Result<(Vec<NewSong>, Vec<String>), String> {
    let mut songs = Vec::new();
    let mut errors = Vec::new();

    if path.is_dir() {
        for (label, bytes) in read_dir_xml_files(path)? {
            push_openlyrics(&label, &bytes, &mut songs, &mut errors);
        }
    } else {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if ext == "zip" {
            let data = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
            parse_openlyrics_zip(&data, &mut songs, &mut errors)?;
        } else if ext == "xml" {
            // A single .xml file also works, so users don't need a folder or zip.
            let bytes =
                std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
            let label = file_label(path);
            push_openlyrics(&label, &bytes, &mut songs, &mut errors);
        } else {
            return Err(format!(
                "unsupported OpenLyrics source (expected .zip, .xml, or a folder): {}",
                path.display()
            ));
        }
    }

    songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));
    Ok((songs, errors))
}

/// Read every `OpenLyrics` `*.xml` entry out of an in-memory zip archive.
fn parse_openlyrics_zip(
    data: &[u8],
    songs: &mut Vec<NewSong>,
    errors: &mut Vec<String>,
) -> Result<(), String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(data)).map_err(|e| format!("open zip: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().map_err(|e| e.to_string())?.into_owned();
        if name.starts_with("__MACOSX") || !name.to_lowercase().ends_with(".xml") {
            continue;
        }
        let mut bytes = Vec::new();
        if let Err(e) = entry.read_to_end(&mut bytes) {
            errors.push(format!("{name}: {e}"));
            continue;
        }
        // Show only the file name, not the path inside the archive.
        let label = name.rsplit('/').next().unwrap_or(&name).to_string();
        push_openlyrics(&label, &bytes, songs, errors);
    }
    Ok(())
}

/// Parse one `OpenLyrics` file and push the song or the error into the lists.
fn push_openlyrics(
    label: &str,
    bytes: &[u8],
    songs: &mut Vec<NewSong>,
    errors: &mut Vec<String>,
) {
    let text = String::from_utf8_lossy(bytes);
    match parse_openlyrics(&text) {
        Ok(song) => songs.push(song),
        Err(e) => errors.push(format!("{label}: {e}")),
    }
}

/// Display label for a path: its file name, or the whole path if it has none.
fn file_label(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |n| n.to_string_lossy().into_owned(),
    )
}

/// Collect `(filename, bytes)` for every `*.xml` in `dir` and in its direct
/// subdirectories. Used for `OpenLyrics` folder imports.
fn read_dir_xml_files(dir: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut out = Vec::new();
    let mut roots = vec![dir.to_path_buf()];
    // Add direct subdirectories, one level only.
    for entry in std::fs::read_dir(dir).map_err(|e| format!("read dir {}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.path().is_dir() {
            roots.push(entry.path());
        }
    }
    for root in roots {
        let Ok(rd) = std::fs::read_dir(&root) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = rd
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("xml"))
            })
            .collect();
        paths.sort();
        for p in paths {
            match std::fs::read(&p) {
                Ok(bytes) => out.push((file_label(&p), bytes)),
                Err(e) => return Err(format!("read {}: {e}", p.display())),
            }
        }
    }
    Ok(out)
}

// ── Hark JSON parser ─────────────────────────────────────────────────────────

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
    name: String,
    #[serde(default = "default_language")]
    language: String,
    #[serde(default)]
    family: Option<String>,
    #[serde(default)]
    songs: Vec<HarkSongJson>,
}

#[derive(Deserialize)]
struct HarkSongJson {
    #[serde(default)]
    number: Option<i64>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    sections: Vec<HarkSectionJson>,
}

#[derive(Deserialize)]
struct HarkSectionJson {
    #[serde(default = "default_kind")]
    kind: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    text: String,
}

fn default_language() -> String {
    "en".to_string()
}

fn default_kind() -> String {
    "verse".to_string()
}

/// Parse a Hark hymnal JSON document into its metadata and songs.
///
/// A missing `language` defaults to "en" and a missing section `kind` to
/// "verse". Unknown kinds become "other". A missing `label` is derived from the
/// per-kind ordinal, like "Verse 1" or "Chorus". Sections with no text are
/// dropped, and a song left with no sections or no title is skipped. The
/// commands call [`parse_hark_json_full`] instead, which does the same parse
/// and also returns why each song was skipped.
#[cfg_attr(
    not(test),
    allow(
        dead_code,
        reason = "the (meta, songs) entry point is exercised by unit tests; \
                  the commands call parse_hark_json_full to also surface skip reasons"
    )
)]
fn parse_hark_json(text: &str) -> Result<(HymnalMeta, Vec<NewSong>), String> {
    let (meta, songs, _errors) = parse_hark_json_full(text)?;
    Ok((meta, songs))
}

/// Like [`parse_hark_json`], but also returns why each skipped song was dropped
/// (`"<title>: <reason>"`). One parse fills both the songs and the
/// `skipped`/`errors` counts of an [`ImportResult`].
fn parse_hark_json_full(
    text: &str,
) -> Result<(HymnalMeta, Vec<NewSong>, Vec<String>), String> {
    let doc: HarkHymnalJson =
        serde_json::from_str(text).map_err(|e| format!("invalid Hark hymnal JSON: {e}"))?;
    hymnal_from_doc(doc)
}

/// One hymnal in a downloaded hymnal pack: a Hark hymnal plus the slug it
/// keeps on every computer, so Hark can tell it is already there.
#[derive(Deserialize)]
struct PackHymnalJson {
    slug: String,
    #[serde(flatten)]
    hymnal: HarkHymnalJson,
}

#[derive(Deserialize)]
struct HymnalPackJson {
    format: u32,
    hymnals: Vec<PackHymnalJson>,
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
        return Err("hymnal \"name\" must not be empty".to_string());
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
            format!("song #{}", idx + 1)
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
            errors.push(format!("{display}: missing title"));
            continue;
        }
        if sections.is_empty() {
            errors.push(format!("{display}: no non-empty sections"));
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

// ── TXT folder parser, ported from data/download-hymnal.ts ───────────────────

/// Words that start a non-stanza section, optionally followed by a number. The
/// list is fixed so a short lyric line like "Alleluia!" is never read as a
/// header. Same list as `WORD_MARKER` in `data/download-hymnal.ts`.
fn match_word_marker(line: &str) -> Option<(String, Option<String>)> {
    const WORDS: &[&str] = &[
        "refrain",
        "chorus",
        "bridge",
        "coda",
        "ending",
        "interlude",
        "vamp",
        "tag",
        "antiphon",
    ];
    let lower = line.to_lowercase();
    let body = lower.strip_suffix(':').unwrap_or(&lower);
    let (word, rest) = match body.split_once(char::is_whitespace) {
        Some((w, r)) => (w, r.trim()),
        None => (body, ""),
    };
    if !WORDS.contains(&word) {
        return None;
    }
    // An optional trailing number ("Chorus 2"). Anything else rules it out.
    let num = if rest.is_empty() {
        None
    } else if rest.chars().all(|c| c.is_ascii_digit()) {
        Some(rest.to_string())
    } else {
        return None;
    };
    Some((word.to_string(), num))
}

/// `kind` for a word marker, matching `markerKind` in the TS source.
fn marker_kind(word: &str) -> &'static str {
    match word {
        "refrain" => "refrain",
        "chorus" => "chorus",
        "bridge" => "bridge",
        _ => "other",
    }
}

/// Parse the first line `001 – Praise to the Lord` into `(number, title)`.
/// The separator can be an en-dash, em-dash or hyphen, as in `TITLE_LINE`.
fn parse_title_line(line: &str) -> Option<(i64, String)> {
    let trimmed = line.trim();
    let digits: String = trimmed.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return None;
    }
    let rest = trimmed[digits.len()..].trim_start();
    // A dash separator, then the title.
    let rest = rest
        .strip_prefix('\u{2013}') // en-dash
        .or_else(|| rest.strip_prefix('\u{2014}')) // em-dash
        .or_else(|| rest.strip_prefix('-'))?;
    let title = rest.trim();
    if title.is_empty() {
        return None;
    }
    let number = digits.parse::<i64>().ok()?;
    Some((number, title.to_string()))
}

/// Accumulator for one section while parsing a TXT hymn.
struct TxtSection {
    label: String,
    kind: String,
    lines: Vec<String>,
}

/// Parse one raw hymn file into `(number, title, sections)`. Ported from
/// `parseHymn` in `data/download-hymnal.ts`. `fallback_number` comes from the
/// file name and is used only when the title line has no leading number.
fn parse_txt_hymn(raw: &str, fallback_number: Option<i64>) -> (Option<i64>, String, Vec<NewSongSection>) {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();

    // The title is the first non-empty line.
    let mut i = 0;
    while i < lines.len() && lines[i].trim().is_empty() {
        i += 1;
    }
    let title_line = lines.get(i).map_or("", |l| l.trim());
    i += 1;

    let (mut number, mut title) = (fallback_number, title_line.to_string());
    if let Some((n, t)) = parse_title_line(title_line) {
        number = Some(n);
        title = t;
    }

    let mut sections: Vec<TxtSection> = Vec::new();
    while i < lines.len() {
        let raw_line = lines[i];
        let t = raw_line.trim();
        i += 1;
        if t.is_empty() {
            continue; // blanks only separate sections in this format
        }

        // A bare number starts a stanza (verse).
        if !t.is_empty() && t.chars().all(|c| c.is_ascii_digit()) {
            let n: i64 = t.parse().unwrap_or(0);
            sections.push(TxtSection {
                label: format!("Verse {n}"),
                kind: "verse".to_string(),
                lines: Vec::new(),
            });
            continue;
        }

        // A word marker starts a refrain, chorus, bridge or other section.
        if let Some((word, num)) = match_word_marker(t) {
            let label_base = capitalize(&word);
            let label = match num {
                Some(n) => format!("{label_base} {n}"),
                None => label_base,
            };
            sections.push(TxtSection {
                label,
                kind: marker_kind(&word).to_string(),
                lines: Vec::new(),
            });
            continue;
        }

        // A body line. If the hymn has no leading "1" marker, open verse 1 here.
        if sections.is_empty() {
            sections.push(TxtSection {
                label: "Verse 1".to_string(),
                kind: "verse".to_string(),
                lines: Vec::new(),
            });
        }
        sections
            .last_mut()
            .unwrap()
            .lines
            .push(raw_line.trim_end().to_string());
    }

    // Drop empty sections left by trailing markers, then join each section's lines.
    let out = sections
        .into_iter()
        .filter(|s| !s.lines.is_empty())
        .map(|s| NewSongSection {
            label: s.label,
            kind: s.kind,
            text: s.lines.join("\n"),
        })
        .collect();
    (number, title, out)
}

/// Leading-number fallback from a `NNN.txt` file name, if any.
fn number_from_filename(path: &Path) -> Option<i64> {
    let stem = path.file_stem().and_then(|s| s.to_str())?;
    let digits: String = stem.chars().take_while(char::is_ascii_digit).collect();
    digits.parse::<i64>().ok()
}

/// Parse a folder of `NNN.txt` hymn files in the SDA raw-text layout.
///
/// Every `*.txt` directly in `dir` is parsed. A file that can't be read, or that
/// has no title or no sections, is recorded and skipped. Songs are sorted by
/// [`song_sort_key`].
fn parse_txt_folder(dir: &Path) -> Result<(Vec<NewSong>, Vec<String>), String> {
    let rd = std::fs::read_dir(dir).map_err(|e| format!("read dir {}: {e}", dir.display()))?;
    let mut files: Vec<PathBuf> = rd
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("txt"))
        })
        .collect();
    files.sort();

    let mut songs = Vec::new();
    let mut errors = Vec::new();
    for path in files {
        let label = file_label(&path);
        let raw = match std::fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                errors.push(format!("{label}: {e}"));
                continue;
            }
        };
        let fallback = number_from_filename(&path);
        let (number, title, sections) = parse_txt_hymn(&raw, fallback);
        if title.is_empty() {
            errors.push(format!("{label}: missing title"));
            continue;
        }
        if sections.is_empty() {
            errors.push(format!("{label}: no sections"));
            continue;
        }
        songs.push(NewSong {
            number,
            title,
            sections,
        });
    }

    songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));
    Ok((songs, errors))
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

fn new_slug() -> String {
    format!("user-{}", uuid::Uuid::new_v4())
}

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

/// Create a user hymnal from parsed songs and build the [`ImportResult`].
///
/// If no songs parsed, this returns an `Err` with the collected reasons and
/// creates nothing. `meta` supplies the name, language and family. User
/// imports never carry a license.
async fn commit_import(
    state: &State<'_, Mutex<AppState>>,
    meta: HymnalMeta,
    songs: Vec<NewSong>,
    errors: Vec<String>,
) -> Result<ImportResult, String> {
    let skipped = errors.len();
    if songs.is_empty() {
        let mut msg = String::from("no songs could be imported");
        if !errors.is_empty() {
            msg.push_str(": ");
            msg.push_str(&cap_errors(errors).join("; "));
        }
        return Err(msg);
    }

    let db = lasting_db(state)?;

    let slug = new_slug();
    let imported = songs.len();
    let new_hymnal = NewHymnal {
        name: meta.name.clone(),
        language: meta.language,
        family: meta.family,
        license: String::new(),
    };
    let info: HymnalInfo = run_blocking(IMPORT_STOPPED, move || {
        db.create_user_hymnal(&slug, &new_hymnal, &songs)
    })
    .await?;

    Ok(ImportResult {
        slug: info.slug,
        name: info.name,
        imported,
        skipped,
        errors: cap_errors(errors),
    })
}

/// Decode a base64 upload into raw bytes, tagging decode errors with the name.
fn decode_upload(file: &HymnalUpload) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(file.data_base64.as_bytes())
        .map_err(|e| format!("decode {}: {e}", file.name))
}

// ── Tauri commands ───────────────────────────────────────────────────────────

/// Import an `OpenLyrics` source (a `.zip`, `.xml`, or folder of `*.xml`) into a
/// new user hymnal named `name`.
#[tauri::command]
pub async fn import_openlyrics(
    state: State<'_, Mutex<AppState>>,
    path: String,
    name: String,
    language: Option<String>,
) -> Result<ImportResult, String> {
    let trimmed_name = name.trim().to_string();
    if trimmed_name.is_empty() {
        return Err("hymnal name must not be empty".to_string());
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
    commit_import(&state, meta, songs, errors).await
}

/// Import an `OpenLyrics` `.zip` uploaded as base64 (drag-drop) into a new hymnal.
#[tauri::command]
pub async fn import_openlyrics_bytes(
    state: State<'_, Mutex<AppState>>,
    name: String,
    language: Option<String>,
    file: HymnalUpload,
) -> Result<ImportResult, String> {
    let trimmed_name = name.trim().to_string();
    if trimmed_name.is_empty() {
        return Err("hymnal name must not be empty".to_string());
    }
    let (songs, errors) = run_blocking(IMPORT_STOPPED, move || {
        let bytes = decode_upload(&file)?;
        let mut songs = Vec::new();
        let mut errors = Vec::new();
        // Drag-drop always delivers a zip. A folder can't be dropped as one blob.
        parse_openlyrics_zip(&bytes, &mut songs, &mut errors)?;
        songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));
        Ok::<_, String>((songs, errors))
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
    commit_import(&state, meta, songs, errors).await
}

/// Import a Hark hymnal. `path` is either a `.json` file, which carries its own
/// metadata, or a directory in the SDA TXT layout. A directory needs `name`.
#[tauri::command]
pub async fn import_hark_hymnal(
    state: State<'_, Mutex<AppState>>,
    path: String,
    name: Option<String>,
) -> Result<ImportResult, String> {
    // A stat on a network drive can stall, so it stays off the async worker.
    let is_dir = tokio::fs::metadata(&path).await.is_ok_and(|m| m.is_dir());
    if is_dir {
        // TXT folder mode. The folder has no metadata, so `name` is required.
        let name = name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .ok_or_else(|| "a hymnal name is required when importing a TXT folder".to_string())?;
        let (songs, errors) = run_blocking(IMPORT_STOPPED, move || {
            parse_txt_folder(Path::new(&path))
        })
        .await?;
        let meta = HymnalMeta {
            name,
            language: "en".to_string(),
            family: None,
        };
        commit_import(&state, meta, songs, errors).await
    } else {
        let (meta, songs, errors) = run_blocking(IMPORT_STOPPED, move || {
            let p = Path::new(&path);
            let text =
                std::fs::read_to_string(p).map_err(|e| format!("read {}: {e}", p.display()))?;
            parse_hark_json_full(&text)
        })
        .await?;
        commit_import(&state, meta, songs, errors).await
    }
}

/// Import a Hark hymnal `.json` uploaded as base64 (drag-drop).
#[tauri::command]
pub async fn import_hark_hymnal_bytes(
    state: State<'_, Mutex<AppState>>,
    file: HymnalUpload,
) -> Result<ImportResult, String> {
    let (meta, songs, errors) = run_blocking(IMPORT_STOPPED, move || {
        let bytes = decode_upload(&file)?;
        parse_hark_json_full(&String::from_utf8_lossy(&bytes))
    })
    .await?;
    commit_import(&state, meta, songs, errors).await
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
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    #[test]
    fn a_panic_gives_the_operator_the_callers_line() {
        let stopped = |text: &'static str| {
            tauri::async_runtime::block_on(run_blocking(text, || -> Result<(), String> {
                panic!("bad file")
            }))
            .unwrap_err()
        };
        assert_eq!(stopped(IMPORT_STOPPED), IMPORT_STOPPED);
        assert_eq!(stopped(CHANGE_STOPPED), CHANGE_STOPPED);
        let failed = tauri::async_runtime::block_on(run_blocking(IMPORT_STOPPED, || {
            Err::<(), _>("no songs")
        }));
        assert_eq!(failed.unwrap_err(), "no songs");
    }

    fn temp_dir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark_hymnal_{}_{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    // ── OpenLyrics ───────────────────────────────────────────────────

    const FULL_OL: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<song xmlns="http://openlyrics.info/namespace/2009/song" version="0.8">
  <properties>
    <titles><title>Amazing Grace</title></titles>
    <songbooks><songbook name="Test Hymnal" entry="42"/></songbooks>
  </properties>
  <lyrics>
    <verse name="v1">
      <lines>Amazing grace how <chord name="G"/>sweet the sound<br/>That saved a wretch like me</lines>
    </verse>
    <verse name="c">
      <lines>Praise the Lord<br/>Praise Him</lines>
    </verse>
    <verse name="v2">
      <lines>I once was lost</lines>
      <lines>But now am found</lines>
    </verse>
  </lyrics>
</song>"#;

    #[test]
    fn openlyrics_full_example_parses_exactly() {
        let song = parse_openlyrics(FULL_OL).unwrap();
        assert_eq!(song.title, "Amazing Grace");
        assert_eq!(song.number, Some(42));
        assert_eq!(song.sections.len(), 3);

        // v1: the chord is skipped but its tail text is kept, and <br/> becomes a newline.
        assert_eq!(song.sections[0].label, "Verse 1");
        assert_eq!(song.sections[0].kind, "verse");
        assert_eq!(
            song.sections[0].text,
            "Amazing grace how sweet the sound\nThat saved a wretch like me"
        );

        assert_eq!(song.sections[1].label, "Chorus");
        assert_eq!(song.sections[1].kind, "chorus");
        assert_eq!(song.sections[1].text, "Praise the Lord\nPraise Him");

        // v2: two <lines> blocks become two stanzas with a blank line between them.
        assert_eq!(song.sections[2].label, "Verse 2");
        assert_eq!(song.sections[2].kind, "verse");
        assert_eq!(song.sections[2].text, "I once was lost\n\nBut now am found");
    }

    #[test]
    fn openlyrics_verse_name_mapping_table() {
        assert_eq!(map_verse_name("v1"), ("verse", "Verse 1".to_string()));
        assert_eq!(map_verse_name("v12"), ("verse", "Verse 12".to_string()));
        assert_eq!(map_verse_name("v"), ("verse", "Verse".to_string()));
        assert_eq!(map_verse_name("v1a"), ("verse", "Verse 1".to_string()));
        assert_eq!(map_verse_name("c"), ("chorus", "Chorus".to_string()));
        assert_eq!(map_verse_name("c2"), ("chorus", "Chorus 2".to_string()));
        assert_eq!(map_verse_name("b"), ("bridge", "Bridge".to_string()));
        assert_eq!(map_verse_name("b1"), ("bridge", "Bridge".to_string()));
        assert_eq!(map_verse_name("p"), ("other", "Pre-Chorus".to_string()));
        assert_eq!(map_verse_name("e"), ("other", "Ending".to_string()));
        // An unknown leading letter gives the raw name, capitalized.
        assert_eq!(map_verse_name("x1"), ("other", "X1".to_string()));
        assert_eq!(map_verse_name("intro"), ("other", "Intro".to_string()));
    }

    #[test]
    fn openlyrics_tolerates_prefixed_namespace() {
        // Same song but with an explicit prefix on every element.
        let xml = r#"<ol:song xmlns:ol="http://openlyrics.info/namespace/2009/song">
            <ol:properties><ol:titles><ol:title>Prefixed</ol:title></ol:titles></ol:properties>
            <ol:lyrics><ol:verse name="v1"><ol:lines>Line one</ol:lines></ol:verse></ol:lyrics>
        </ol:song>"#;
        let song = parse_openlyrics(xml).unwrap();
        assert_eq!(song.title, "Prefixed");
        assert_eq!(song.sections.len(), 1);
        assert_eq!(song.sections[0].text, "Line one");
    }

    #[test]
    fn openlyrics_drops_empty_section_and_keeps_others() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
            <properties><titles><title>Has Empty</title></titles></properties>
            <lyrics>
              <verse name="v1"><lines>   </lines></verse>
              <verse name="v2"><lines>Real content</lines></verse>
            </lyrics>
        </song>"#;
        let song = parse_openlyrics(xml).unwrap();
        // The empty v1 is dropped, so only v2 remains.
        assert_eq!(song.sections.len(), 1);
        assert_eq!(song.sections[0].label, "Verse 2");
        assert_eq!(song.sections[0].text, "Real content");
    }

    #[test]
    fn openlyrics_no_title_is_err() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
            <properties><titles></titles></properties>
            <lyrics><verse name="v1"><lines>hi</lines></verse></lyrics>
        </song>"#;
        assert!(parse_openlyrics(xml).is_err());
    }

    #[test]
    fn openlyrics_no_sections_is_err() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
            <properties><titles><title>Empty Song</title></titles></properties>
            <lyrics></lyrics>
        </song>"#;
        assert!(parse_openlyrics(xml).is_err());
    }

    #[test]
    fn openlyrics_malformed_xml_is_err() {
        assert!(parse_openlyrics("<song><properties").is_err());
        // Well-formed XML but wrong root.
        assert!(parse_openlyrics("<notasong/>").is_err());
    }

    // ── Archive walker (zip and dir) ─────────────────────────────────

    /// A minimal valid `OpenLyrics` song with the given title and entry.
    fn ol_song(title: &str, entry: Option<i64>) -> String {
        let songbook = match entry {
            Some(n) => format!("<songbooks><songbook entry=\"{n}\"/></songbooks>"),
            None => String::new(),
        };
        format!(
            r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
                <properties><titles><title>{title}</title></titles>{songbook}</properties>
                <lyrics><verse name="v1"><lines>Body of {title}</lines></verse></lyrics>
            </song>"#
        )
    }

    fn build_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut zip = zip::ZipWriter::new(Cursor::new(&mut buf));
            let opts = zip::write::SimpleFileOptions::default();
            for (name, contents) in entries {
                zip.start_file(*name, opts).unwrap();
                zip.write_all(contents.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        buf
    }

    #[test]
    fn archive_zip_two_good_one_bad() {
        let good_b = ol_song("Bravo", Some(2));
        let good_a = ol_song("Alpha", Some(1));
        let zip = build_zip(&[
            ("songs/bravo.xml", &good_b),
            ("songs/alpha.xml", &good_a),
            ("songs/broken.xml", "<song><not-closed"),
            ("__MACOSX/._alpha.xml", "junk"),
            ("readme.txt", "ignored"),
        ]);

        let mut songs = Vec::new();
        let mut errors = Vec::new();
        parse_openlyrics_zip(&zip, &mut songs, &mut errors).unwrap();
        songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));

        // Two good songs, sorted by number. Alpha=1 comes before Bravo=2.
        assert_eq!(songs.len(), 2);
        assert_eq!(songs[0].title, "Alpha");
        assert_eq!(songs[1].title, "Bravo");
        // One error, for the broken file. The txt and __MACOSX entries don't count.
        assert_eq!(errors.len(), 1);
        assert!(errors[0].starts_with("broken.xml:"), "got {:?}", errors[0]);
    }

    #[test]
    fn archive_dir_two_good_one_bad() {
        let dir = temp_dir();
        std::fs::write(dir.join("bravo.xml"), ol_song("Bravo", Some(2))).unwrap();
        std::fs::write(dir.join("alpha.xml"), ol_song("Alpha", Some(1))).unwrap();
        std::fs::write(dir.join("broken.xml"), "<song><nope").unwrap();
        std::fs::write(dir.join("notes.txt"), "ignored").unwrap();

        let (songs, errors) = parse_openlyrics_source(&dir).unwrap();
        assert_eq!(songs.len(), 2);
        assert_eq!(songs[0].title, "Alpha"); // already sorted by source walker
        assert_eq!(songs[1].title, "Bravo");
        assert_eq!(errors.len(), 1);
        assert!(errors[0].starts_with("broken.xml:"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn archive_dir_walks_one_level_of_subdirs() {
        let dir = temp_dir();
        let sub = dir.join("collection");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("song.xml"), ol_song("Nested", Some(5))).unwrap();
        std::fs::write(dir.join("top.xml"), ol_song("Top", Some(1))).unwrap();

        let (songs, errors) = parse_openlyrics_source(&dir).unwrap();
        assert!(errors.is_empty());
        assert_eq!(songs.len(), 2);
        let titles: Vec<&str> = songs.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(titles, ["Top", "Nested"]); // sorted by number 1,5
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn archive_sorts_none_number_last() {
        // A song with no songbook entry has number None and sorts after numbered ones.
        let zip = build_zip(&[
            ("a.xml", &ol_song("Numbered", Some(3))),
            ("b.xml", &ol_song("Unnumbered", None)),
        ]);
        let mut songs = Vec::new();
        let mut errors = Vec::new();
        parse_openlyrics_zip(&zip, &mut songs, &mut errors).unwrap();
        songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));
        assert_eq!(songs[0].title, "Numbered");
        assert_eq!(songs[1].title, "Unnumbered");
        assert_eq!(songs[1].number, None);
    }

    // ── Hark JSON ────────────────────────────────────────────────────

    #[test]
    fn hark_json_full_roundtrip_with_defaults() {
        let json = r#"{
            "name": "  My Hymns  ",
            "songs": [
                {
                    "number": 1,
                    "title": "First",
                    "sections": [
                        { "kind": "verse", "text": "v1 line a\nv1 line b" },
                        { "kind": "verse", "text": "v2 only" },
                        { "kind": "chorus", "text": "the chorus" },
                        { "kind": "weird", "text": "odd kind" },
                        { "kind": "verse", "label": "Custom", "text": "explicit label" }
                    ]
                }
            ]
        }"#;
        let (meta, songs) = parse_hark_json(json).unwrap();
        // The name is trimmed, language defaults to "en", family is None.
        assert_eq!(meta.name, "My Hymns");
        assert_eq!(meta.language, "en");
        assert_eq!(meta.family, None);

        assert_eq!(songs.len(), 1);
        let s = &songs[0];
        assert_eq!(s.number, Some(1));
        assert_eq!(s.sections.len(), 5);
        assert_eq!(s.sections[0].label, "Verse 1");
        assert_eq!(s.sections[1].label, "Verse 2");
        assert_eq!(s.sections[2].label, "Chorus");
        // An unknown kind becomes "other" with the derived label "Section".
        assert_eq!(s.sections[3].kind, "other");
        assert_eq!(s.sections[3].label, "Section");
        // An explicit label wins, but the ordinal still advances. This is the 3rd verse.
        assert_eq!(s.sections[4].label, "Custom");
        assert_eq!(s.sections[4].kind, "verse");
    }

    #[test]
    fn hark_json_section_kind_default_is_verse() {
        let json = r#"{ "name": "X", "songs": [
            { "title": "T", "sections": [ { "text": "no kind given" } ] }
        ]}"#;
        let (_meta, songs) = parse_hark_json(json).unwrap();
        assert_eq!(songs[0].sections[0].kind, "verse");
        assert_eq!(songs[0].sections[0].label, "Verse 1");
    }

    #[test]
    fn hark_json_drops_empty_text_section() {
        let json = r#"{ "name": "X", "songs": [
            { "title": "T", "sections": [
                { "kind": "verse", "text": "   \n  " },
                { "kind": "verse", "text": "kept" }
            ] }
        ]}"#;
        let (_meta, songs) = parse_hark_json(json).unwrap();
        assert_eq!(songs[0].sections.len(), 1);
        assert_eq!(songs[0].sections[0].text, "kept");
        // The kept section is the only one, so its ordinal is 1.
        assert_eq!(songs[0].sections[0].label, "Verse 1");
    }

    #[test]
    fn hark_json_song_with_no_sections_skipped() {
        let json = r#"{ "name": "X", "songs": [
            { "title": "Good", "sections": [ { "text": "fine" } ] },
            { "title": "Bad", "sections": [] },
            { "title": "AlsoBad", "sections": [ { "text": "  " } ] }
        ]}"#;
        let (_meta, songs, errs) = parse_hark_json_full(json).unwrap();
        // Only the good song survives.
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].title, "Good");
        // Both bad songs show up by title in the errors list.
        assert_eq!(errs.len(), 2);
        assert!(errs.iter().any(|e| e.starts_with("Bad:")));
        assert!(errs.iter().any(|e| e.starts_with("AlsoBad:")));
    }

    #[test]
    fn hark_json_family_and_language_honored() {
        let json = r#"{ "name": "X", "language": "fr", "family": "sda", "songs": [
            { "title": "T", "sections": [ { "text": "x" } ] }
        ]}"#;
        let (meta, _songs) = parse_hark_json(json).unwrap();
        assert_eq!(meta.language, "fr");
        assert_eq!(meta.family, Some("sda".to_string()));
    }

    #[test]
    fn hark_json_empty_name_is_err() {
        let json = r#"{ "name": "   ", "songs": [] }"#;
        assert!(parse_hark_json(json).is_err());
    }

    #[test]
    fn hark_json_invalid_is_err() {
        assert!(parse_hark_json("{ not valid").is_err());
    }

    // ── TXT folder, SDA raw-text rules ───────────────────────────────

    #[test]
    fn txt_folder_parses_sda_rules() {
        let dir = temp_dir();
        // 001 has a numbered title line, a "1" stanza marker and a Refrain marker.
        std::fs::write(
            dir.join("001.txt"),
            "001 – Praise to the Lord\n\n1\nPraise to the Lord, the Almighty\nThe King of creation\n\nRefrain\nO praise Him! O praise Him!\n",
        )
        .unwrap();
        // 002 has no number on the title and no "1" marker. It gets an implicit
        // Verse 1, and the number comes from the file name.
        std::fs::write(
            dir.join("002.txt"),
            "Just a Title\nFirst body line\nSecond body line\n",
        )
        .unwrap();
        // 010 has a numbered "Chorus 2" marker.
        std::fs::write(
            dir.join("010.txt"),
            "010 — Tenth Hymn\n\n1\nStanza one\n\nChorus 2\nThe second chorus\n",
        )
        .unwrap();

        let (songs, errors) = parse_txt_folder(&dir).unwrap();
        assert!(errors.is_empty(), "unexpected errors: {errors:?}");
        assert_eq!(songs.len(), 3);

        // Sorted by number: 1, 2, 10.
        let h1 = &songs[0];
        assert_eq!(h1.number, Some(1));
        assert_eq!(h1.title, "Praise to the Lord");
        assert_eq!(h1.sections.len(), 2);
        assert_eq!(h1.sections[0].label, "Verse 1");
        assert_eq!(h1.sections[0].kind, "verse");
        assert_eq!(
            h1.sections[0].text,
            "Praise to the Lord, the Almighty\nThe King of creation"
        );
        assert_eq!(h1.sections[1].label, "Refrain");
        assert_eq!(h1.sections[1].kind, "refrain");
        assert_eq!(h1.sections[1].text, "O praise Him! O praise Him!");

        let h2 = &songs[1];
        assert_eq!(h2.number, Some(2), "number from filename fallback");
        assert_eq!(h2.title, "Just a Title");
        // Implicit Verse 1 wraps the body lines.
        assert_eq!(h2.sections.len(), 1);
        assert_eq!(h2.sections[0].label, "Verse 1");
        assert_eq!(h2.sections[0].text, "First body line\nSecond body line");

        let h3 = &songs[2];
        assert_eq!(h3.number, Some(10));
        assert_eq!(h3.title, "Tenth Hymn");
        assert_eq!(h3.sections[1].label, "Chorus 2");
        assert_eq!(h3.sections[1].kind, "chorus");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn txt_folder_skips_unparseable_files() {
        let dir = temp_dir();
        std::fs::write(dir.join("001.txt"), "001 – Good\n1\nA line\n").unwrap();
        // An empty file has no title and no sections, so it's skipped with an error.
        std::fs::write(dir.join("002.txt"), "   \n\n  \n").unwrap();

        let (songs, errors) = parse_txt_folder(&dir).unwrap();
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].title, "Good");
        assert_eq!(errors.len(), 1);
        assert!(errors[0].starts_with("002.txt:"));
        std::fs::remove_dir_all(&dir).ok();
    }

    // ── ImportResult serde ───────────────────────────────────────────

    #[test]
    fn import_result_serializes_camel_case() {
        let r = ImportResult {
            slug: "user-abc".to_string(),
            name: "Mine".to_string(),
            imported: 3,
            skipped: 1,
            errors: vec!["x.xml: boom".to_string()],
        };
        let json = serde_json::to_string(&r).unwrap();
        // Check that the JSON uses the documented field names.
        assert!(json.contains("\"slug\":\"user-abc\""));
        assert!(json.contains("\"name\":\"Mine\""));
        assert!(json.contains("\"imported\":3"));
        assert!(json.contains("\"skipped\":1"));
        assert!(json.contains("\"errors\":[\"x.xml: boom\"]"));
    }

    #[test]
    fn cap_errors_truncates_with_summary() {
        let errors: Vec<String> = (0..25).map(|i| format!("err {i}")).collect();
        let capped = cap_errors(errors);
        assert_eq!(capped.len(), MAX_ERRORS + 1);
        assert_eq!(capped[MAX_ERRORS], "…and 5 more");
        // Under the cap, the list is unchanged.
        let small = cap_errors(vec!["only".to_string()]);
        assert_eq!(small, vec!["only".to_string()]);
    }

    // ── Regression tests ─────────────────────────────────────────────

    /// Pretty-printed <lines> with leading indentation come out trimmed.
    #[test]
    fn openlyrics_indented_lines_are_trimmed() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Amazing Grace</title></titles></properties>
  <lyrics>
    <verse name="v1">
      <lines>
        Amazing grace how sweet the sound
        That saved a wretch like me
      </lines>
    </verse>
  </lyrics>
</song>"#;
        let song = parse_openlyrics(xml).unwrap();
        let text = &song.sections[0].text;
        for line in text.lines() {
            assert!(
                !line.starts_with(' ') && !line.starts_with('\t'),
                "line has leading whitespace: {line:?}"
            );
        }
        assert_eq!(
            text,
            "Amazing grace how sweet the sound\nThat saved a wretch like me"
        );
    }

    /// `&amp;` and `&#8217;` inside a line keep their place and the spaces
    /// around them.
    #[test]
    fn openlyrics_entities_keep_the_line_whole() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Bread &amp; Wine</title></titles></properties>
  <lyrics>
    <verse name="v1"><lines>Bread &amp; wine<br/>Jesus&#8217; blood &lt;x2&gt;</lines></verse>
  </lyrics>
</song>"#;
        let song = parse_openlyrics(xml).unwrap();
        assert_eq!(song.title, "Bread & Wine");
        assert_eq!(song.sections[0].text, "Bread & wine\nJesus\u{2019} blood <x2>");
    }

    /// A <comment> inside <lines> is dropped. Text around and after it is kept.
    #[test]
    fn openlyrics_comment_in_lines_excluded() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>T</title></titles></properties>
  <lyrics>
    <verse name="v1">
      <lines>Sing to the Lord<comment>optional choir note</comment> all the earth</lines>
    </verse>
  </lyrics>
</song>"#;
        let song = parse_openlyrics(xml).unwrap();
        let text = &song.sections[0].text;
        assert!(!text.contains("optional"), "comment text leaked: {text:?}");
        assert!(!text.contains("choir"), "comment text leaked: {text:?}");
        assert!(text.contains("Sing to the Lord"), "pre-comment text missing: {text:?}");
        assert!(text.contains("all the earth"), "post-comment text missing: {text:?}");
    }

    /// Verses that share a name across languages get labels that tell them apart.
    #[test]
    fn openlyrics_lang_variant_duplicate_verse_labels() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Multilingual</title></titles></properties>
  <lyrics>
    <verse name="v1" lang="he">
      <lines>Hebrew text</lines>
    </verse>
    <verse name="v1" lang="he" translit="yes">
      <lines>Transliterated Hebrew</lines>
    </verse>
    <verse name="v1" lang="en">
      <lines>English text</lines>
    </verse>
  </lyrics>
</song>"#;
        let song = parse_openlyrics(xml).unwrap();
        assert_eq!(song.sections.len(), 3);
        // Document order is kept and labels carry the lang/translit suffix.
        assert_eq!(song.sections[0].label, "Verse 1 (he)");
        assert_eq!(song.sections[0].text, "Hebrew text");
        assert_eq!(song.sections[1].label, "Verse 1 (he, translit)");
        assert_eq!(song.sections[1].text, "Transliterated Hebrew");
        assert_eq!(song.sections[2].label, "Verse 1 (en)");
        assert_eq!(song.sections[2].text, "English text");
    }

    /// A single <verse name="v1"> with no duplicates and no lang keeps the bare label.
    #[test]
    fn openlyrics_single_verse_no_lang_keeps_bare_label() {
        let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Simple</title></titles></properties>
  <lyrics>
    <verse name="v1">
      <lines>Just one verse</lines>
    </verse>
  </lyrics>
</song>"#;
        let song = parse_openlyrics(xml).unwrap();
        assert_eq!(song.sections.len(), 1);
        assert_eq!(song.sections[0].label, "Verse 1");
    }

    #[test]
    fn a_hymnal_pack_reads_every_hymnal_in_it() {
        let song = r#"{"number":1,"title":"Praise","sections":[{"kind":"verse","label":"1","text":"Praise him"}]}"#;
        let pack = format!(
            r#"{{"format":1,"hymnals":[
                {{"slug":"pcg-twi","name":"Presbyterian Hymnal (Twi)","language":"tw","family":"pcg","songs":[{song}]}},
                {{"slug":"pcg","name":"Presbyterian Hymnal","language":"en","family":"pcg","songs":[{song}]}}
            ]}}"#
        );
        let hymnals = parse_hymnal_pack(pack.as_bytes(), "pcg").unwrap();
        assert_eq!(hymnals.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(), ["pcg-twi", "pcg"]);
        assert_eq!(hymnals[0].meta.language, "tw");
        assert_eq!(hymnals[1].meta.family.as_deref(), Some("pcg"));
        assert_eq!(hymnals[1].songs.len(), 1);
    }

    #[test]
    fn a_hymnal_pack_refuses_what_it_cant_trust() {
        let one = |slug: &str, songs: &str| {
            format!(r#"{{"format":1,"hymnals":[{{"slug":"{slug}","name":"Book","language":"en","songs":[{songs}]}}]}}"#)
        };
        let song = r#"{"number":1,"title":"Praise","sections":[{"kind":"verse","label":"1","text":"Praise him"}]}"#;
        assert!(parse_hymnal_pack(one("nch", song).as_bytes(), "nch").is_ok());
        // Another book's slug, a book with no hymns, a newer format, junk.
        assert!(parse_hymnal_pack(one("sda", song).as_bytes(), "nch").is_err());
        assert!(parse_hymnal_pack(one("nchx", song).as_bytes(), "nch").is_err());
        assert!(parse_hymnal_pack(one("nch", "").as_bytes(), "nch").is_err());
        assert!(parse_hymnal_pack(br#"{"format":2,"hymnals":[]}"#, "nch")
            .unwrap_err()
            .contains("Update Hark"));
        assert!(parse_hymnal_pack(br#"{"format":1,"hymnals":[]}"#, "nch").is_err());
        assert!(parse_hymnal_pack(b"<html>", "nch").is_err());
    }
}
