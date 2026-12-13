//! Removing deck pictures, and font files, that nothing names any more.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::container::{fonts_dir, read_fonts_index};
use crate::media::MEDIA_FOLDER;
use crate::refs::named_refs;

/// What a sweep did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub removed: usize,
    pub kept: usize,
}

fn json_files_in(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for e in read.filter_map(Result::ok) {
        let p = e.path();
        if p.extension().is_some_and(|x| x == "json") && p.is_file() {
            out.push(p);
        }
    }
}

/// Every JSON file that can name a media file: the `.json` files in `root`
/// and in each of `extra_dirs` (the store plugin keeps schedules and themes
/// in another folder on Windows), the index and each deck. `shown` is text
/// the app holds in memory, such as what the outputs show.
fn named_anywhere(root: &Path, extra_dirs: &[PathBuf], shown: &[String]) -> Option<HashSet<String>> {
    let mut files = Vec::new();
    json_files_in(root, &mut files);
    for d in extra_dirs {
        json_files_in(d, &mut files);
    }
    let decks = root.join("decks");
    json_files_in(&decks, &mut files);
    if let Ok(read) = fs::read_dir(&decks) {
        for e in read.filter_map(Result::ok) {
            let p = e.path().join("deck.json");
            if p.is_file() {
                files.push(p);
            }
        }
    }
    let mut named = HashSet::new();
    for text in shown {
        named.extend(named_refs(text));
    }
    for f in files {
        // A file that can't be read might name anything, so delete nothing.
        let text = fs::read_to_string(&f).ok()?;
        named.extend(named_refs(&text));
    }
    Some(named)
}

fn is_stored_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() > 17 && b[..16].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c)) && b[16] == b'.'
}

/// Delete files in `deck-media/` that no JSON file names, that `shown` doesn't
/// name and that are older than `older_than`. Nothing outside that folder is
/// touched. If any JSON file can't be read, nothing is deleted.
pub fn sweep_media(root: &Path, extra_dirs: &[PathBuf], shown: &[String], older_than: Duration) -> Swept {
    sweep_at(root, extra_dirs, shown, older_than, SystemTime::now())
}

fn sweep_at(root: &Path, extra_dirs: &[PathBuf], shown: &[String], older_than: Duration, now: SystemTime) -> Swept {
    let mut swept = Swept::default();
    let Some(named) = named_anywhere(root, extra_dirs, shown) else {
        return swept;
    };
    let keep = |name: &str| named.contains(&format!("{MEDIA_FOLDER}/{name}"));
    sweep_dir(&root.join(MEDIA_FOLDER), keep, older_than, now, &mut swept);
    // A font file the fonts list doesn't name was left by an import that
    // stopped part way. If the list can't be read, every font stays.
    if let Ok(fonts) = read_fonts_index(root) {
        let keep = |name: &str| fonts.iter().any(|f| f.file == name);
        sweep_dir(&fonts_dir(root), keep, older_than, now, &mut swept);
    }
    swept
}

/// Remove stored files in `dir` older than `older_than` that `keep` doesn't want.
fn sweep_dir(dir: &Path, keep: impl Fn(&str) -> bool, older_than: Duration, now: SystemTime, swept: &mut Swept) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for e in read.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(meta) = fs::symlink_metadata(e.path()) else { continue };
        if !meta.is_file() || !is_stored_name(&name) {
            continue;
        }
        let old = meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age > older_than);
        if old && !keep(&name) && fs::remove_file(e.path()).is_ok() {
            swept.removed += 1;
        } else {
            swept.kept += 1;
        }
    }
}

#[cfg(test)]
#[expect(
    clippy::duration_suboptimal_units,
    reason = "Duration::from_hours needs a newer Rust than the app supports"
)]
mod tests {
    use super::*;

    const A: &str = "0123456789abcdef.png";
    const B: &str = "aaaaaaaaaaaaaaaa.png";
    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    fn setup() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::create_dir_all(r.join("deck-media")).unwrap();
        fs::create_dir_all(r.join("media")).unwrap();
        fs::create_dir_all(r.join("decks/d1")).unwrap();
        fs::write(r.join("deck-media").join(A), "a").unwrap();
        fs::write(r.join("deck-media").join(B), "b").unwrap();
        fs::write(r.join("media").join(B), "the media library's own file").unwrap();
        fs::write(r.join("decks/d1/deck.json"), format!(r#"{{"src":"deck-media/{A}"}}"#)).unwrap();
        dir
    }

    fn later() -> SystemTime {
        SystemTime::now() + Duration::from_secs(3 * 24 * 60 * 60)
    }

    #[test]
    fn keeps_named_removes_unnamed_and_never_touches_the_media_library() {
        let dir = setup();
        let swept = sweep_at(dir.path(), &[], &[], DAY, later());
        assert_eq!(swept, Swept { removed: 1, kept: 1 });
        assert!(dir.path().join("deck-media").join(A).exists());
        assert!(!dir.path().join("deck-media").join(B).exists());
        assert!(dir.path().join("media").join(B).exists());
    }

    #[test]
    fn keeps_videos_a_deck_names() {
        let dir = setup();
        let video = "fedcba9876543210.mp4";
        fs::write(dir.path().join("deck-media").join(video), "v").unwrap();
        fs::write(dir.path().join("decks/d1/deck.json"), format!(r#"{{"background":{{"video":{{"path":"deck-media/{video}"}}}}}}"#)).unwrap();
        let swept = sweep_at(dir.path(), &[], &[], DAY, later());
        assert!(dir.path().join("deck-media").join(video).exists());
        assert_eq!(swept.removed, 2, "the two pictures nothing names now go, the video stays");
    }

    #[test]
    fn keeps_young_files() {
        let dir = setup();
        let swept = sweep_media(dir.path(), &[], &[], DAY);
        assert_eq!(swept, Swept { removed: 0, kept: 2 });
    }

    #[test]
    fn schedule_themes_and_what_is_shown_keep_what_they_name() {
        let dir = setup();
        let other = tempfile::tempdir().unwrap();
        fs::write(other.path().join("schedule.json"), format!(r#"{{"x":"deck-media/{B}"}}"#)).unwrap();
        let swept = sweep_at(dir.path(), &[other.path().to_owned()], &[], DAY, later());
        assert_eq!(swept.removed, 0);

        let dir = setup();
        let shown = vec![format!(r#"{{"slide":"deck-media/{B}"}}"#)];
        assert_eq!(sweep_at(dir.path(), &[], &shown, DAY, later()).removed, 0);
    }

    #[test]
    fn removes_font_files_the_fonts_list_does_not_name() {
        let dir = setup();
        let fonts = dir.path().join("fonts");
        fs::create_dir_all(&fonts).unwrap();
        fs::write(fonts.join("1111111111111111.ttf"), "listed").unwrap();
        fs::write(fonts.join("2222222222222222.ttf"), "left by a failed import").unwrap();
        fs::write(
            fonts.join("index.json"),
            r#"[{"family":"F","weight":400,"style":"normal","file":"1111111111111111.ttf"}]"#,
        )
        .unwrap();
        sweep_at(dir.path(), &[], &[], DAY, later());
        assert!(fonts.join("1111111111111111.ttf").exists());
        assert!(!fonts.join("2222222222222222.ttf").exists());
        assert!(fonts.join("index.json").exists());

        // A fonts list that can't be read keeps every font.
        fs::write(fonts.join("3333333333333333.ttf"), "x").unwrap();
        fs::write(fonts.join("index.json"), "not json").unwrap();
        sweep_at(dir.path(), &[], &[], DAY, later());
        assert!(fonts.join("3333333333333333.ttf").exists());
    }

    #[test]
    fn an_unreadable_json_file_stops_the_sweep() {
        let dir = setup();
        fs::write(dir.path().join("bad.json"), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(sweep_at(dir.path(), &[], &[], DAY, later()).removed, 0);
    }
}
