//! A folder of text files with one song in each. The layout is the Seventh-day Adventist
//! one, `NNN.txt`, and the "Verse 1" headings people type themselves work too.

use std::path::{Path, PathBuf};

use hark_bible::{NewSong, NewSongSection};
use hark_decks::disk_reason;

use super::{capitalize, file_label, read_text, song_sort_key, unread, NO_TITLE, NO_WORDS};

/// Words that start a section, optionally followed by a number. The list is fixed so
/// a short lyric line like "Alleluia!" is never read as a header. It is `WORD_MARKER`
/// in `data/download-hymnal.ts` and "verse", which that hymnal never writes.
fn match_word_marker(line: &str) -> Option<(String, Option<String>)> {
    const WORDS: &[&str] = &[
        "verse",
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
        "verse" => "verse",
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
    pub(super) label: String,
    pub(super) kind: String,
    pub(super) lines: Vec<String>,
}

/// Whether a line starts a section: a bare number or a word such as "Chorus 2".
fn is_marker(line: &str) -> bool {
    is_number(line) || match_word_marker(line).is_some()
}

fn is_number(line: &str) -> bool {
    !line.is_empty() && line.chars().all(|c| c.is_ascii_digit())
}

/// Parse one raw hymn file into `(number, title, sections)`. Ported from
/// `parseHymn` in `data/download-hymnal.ts`. `file` is the file's name without
/// its ending. Its number is used only when the title line has none, and its
/// words only when the file starts with a section, so has no title line.
fn parse_txt_hymn(raw: &str, file: &str) -> (Option<i64>, String, Vec<NewSongSection>) {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();

    // The title is the first non-empty line.
    let mut i = 0;
    while i < lines.len() && lines[i].trim().is_empty() {
        i += 1;
    }
    let (mut number, words) = split_number(file);
    // The hymn's own number can come first, on a line alone. For hymn 1 it's
    // only that when another "1" starts the first verse further down.
    let opens_with = |n: i64, l: &str| is_number(l.trim()) && l.trim().parse() == Ok(n);
    let own_number = number.is_some_and(|n| {
        lines.get(i).is_some_and(|l| opens_with(n, l))
            && (n != 1 || lines[i + 1..].iter().any(|l| opens_with(1, l)))
    });
    if own_number {
        i += 1;
        while i < lines.len() && lines[i].trim().is_empty() {
            i += 1;
        }
    }
    let title_line = lines.get(i).map_or("", |l| l.trim());
    let mut title = title_line.to_string();
    if is_marker(title_line) {
        // "012.txt" names no title either. Its first line sung is how people know it.
        let sung = || lines[i..].iter().map(|l| l.trim()).find(|l| !l.is_empty() && !is_marker(l));
        // Nor does the letter in "012a.txt", the second hymn of that number.
        let named = Some(words).filter(|w| w.chars().nth(1).is_some());
        title = named.or_else(sung).unwrap_or_default().to_string();
    } else {
        i += 1;
        if let Some((n, t)) = parse_title_line(title_line) {
            number = Some(n);
            title = t;
        }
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
        if is_number(t) {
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

/// The number a file's name starts with, if any, and the words after it.
fn split_number(file: &str) -> (Option<i64>, &str) {
    let words = file.trim_start_matches(|c: char| c.is_ascii_digit());
    let number = file[..file.len() - words.len()].parse().ok();
    (number, words.trim_start_matches(|c: char| !c.is_alphanumeric()).trim_end())
}

/// Parse a folder of `NNN.txt` hymn files in the SDA raw-text layout.
///
/// Every `*.txt` directly in `dir` is parsed. A file that can't be read, or that
/// has no title or no sections, is recorded and skipped. Songs are sorted by
/// [`song_sort_key`].
pub(super) fn parse_txt_folder(dir: &Path) -> Result<(Vec<NewSong>, Vec<String>), String> {
    let rd = std::fs::read_dir(dir).map_err(|e| unread(dir, &e))?;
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
        let raw = match read_text(&path) {
            Ok(s) => s,
            Err(e) => {
                errors.push(format!("{label}: {}", disk_reason(&e)));
                continue;
            }
        };
        let file = path.file_stem().unwrap_or_default().to_string_lossy();
        let (number, title, sections) = parse_txt_hymn(&raw, &file);
        if title.is_empty() {
            errors.push(format!("{label}: {NO_TITLE}"));
            continue;
        }
        if sections.is_empty() {
            errors.push(format!("{label}: {NO_WORDS}"));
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
