//! `OpenLyrics` songs: one file, a folder of them or a `.zip`.

use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

use hark_bible::{NewSong, NewSongSection};

use super::xml::{parse_xml, xml_text, XmlNode};
use super::{capitalize, file_label, song_sort_key, tidy_section_text, unread};

/// The longest hymn is a few KB. A zip can claim to hold far more than its own size.
const MOST_SONG_BYTES: u64 = 4 * 1024 * 1024;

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
pub(super) fn map_verse_name(name: &str) -> (&'static str, String) {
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
pub(super) fn parse_openlyrics(xml: &str) -> Result<NewSong, String> {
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

/// Parse every `*.xml` in a `.zip` or a directory as `OpenLyrics` songs.
///
/// For a zip, every `*.xml` entry is read in memory and parsed, skipping the
/// `__MACOSX/` folder Finder adds. For a directory, it reads `*.xml` in the
/// folder and one level of subfolders. A file that fails to parse is recorded
/// as `"<filename>: <error>"` and skipped. Songs are sorted by
/// [`song_sort_key`] so output order is stable.
pub(super) fn parse_openlyrics_source(path: &Path) -> Result<(Vec<NewSong>, Vec<String>), String> {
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
            let data = std::fs::read(path).map_err(|e| unread(path, &e))?;
            parse_openlyrics_zip(&data, &mut songs, &mut errors)?;
        } else if ext == "xml" {
            // A single .xml file also works, so users don't need a folder or zip.
            let bytes = std::fs::read(path).map_err(|e| unread(path, &e))?;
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
pub(super) fn parse_openlyrics_zip(
    data: &[u8],
    songs: &mut Vec<NewSong>,
    errors: &mut Vec<String>,
) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(data)).map_err(|e| {
        log::warn!("[HYMNAL-IMPORT] the zip can't be opened: {e}");
        "That isn't a zip file Hark can open. Download it again, or pick another.".to_string()
    })?;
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
        if let Err(e) = entry.by_ref().take(MOST_SONG_BYTES + 1).read_to_end(&mut bytes) {
            errors.push(format!("{name}: {e}"));
            continue;
        }
        if bytes.len() as u64 > MOST_SONG_BYTES {
            errors.push(format!("{name}: too big for a song"));
            continue;
        }
        // Show only the file name, not the path inside the archive.
        let label = name.rsplit('/').next().unwrap_or(&name).to_string();
        push_openlyrics(&label, &bytes, songs, errors);
    }
    Ok(())
}

/// Parse one `OpenLyrics` file and push the song or the error into the lists.
pub(super) fn push_openlyrics(
    label: &str,
    bytes: &[u8],
    songs: &mut Vec<NewSong>,
    errors: &mut Vec<String>,
) {
    match xml_text(bytes).and_then(|text| parse_openlyrics(&text)) {
        Ok(song) => songs.push(song),
        Err(e) => errors.push(format!("{label}: {e}")),
    }
}

/// Collect `(filename, bytes)` for every `*.xml` in `dir` and in its direct
/// subdirectories. Used for `OpenLyrics` folder imports.
fn read_dir_xml_files(dir: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut out = Vec::new();
    let mut roots = vec![dir.to_path_buf()];
    // Add direct subdirectories, one level only.
    for entry in std::fs::read_dir(dir).map_err(|e| unread(dir, &e))? {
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
                Err(e) => return Err(unread(&p, &e)),
            }
        }
    }
    Ok(out)
}
