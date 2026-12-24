//! Removing deck pictures, font files and media that nothing names any more.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::container::{fonts_dir, read_fonts_index};
use crate::media::{INCOMING, MEDIA_FOLDER};
use crate::refs::named_refs;

/// What a sweep did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub removed: usize,
    pub kept: usize,
}

/// What is in `dir`. One that isn't there has nothing in it.
fn entries(dir: &Path) -> io::Result<Vec<PathBuf>> {
    match fs::read_dir(dir) {
        Ok(read) => read.map(|e| Ok(e?.path())).collect(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// Whether this is a saved file, or the copy Hark kept of one it couldn't open
/// in full, `<file>.json.corrupt`. A row left out of the file is only in there.
fn is_saved(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.ends_with(".json") || (name.ends_with(".corrupt") && name.contains(".json."))
}

/// Every JSON file that can name a media file: the `.json` files in `root`
/// and in each of `extra_dirs` (the store plugin keeps schedules and themes
/// in another folder on Windows), the index, each deck and any damaged copies.
/// A folder that can't be read might hold one that names anything, so that is
/// an error.
fn naming_files(root: &Path, extra_dirs: &[PathBuf]) -> io::Result<Vec<PathBuf>> {
    let decks = root.join("decks");
    let mut files = Vec::new();
    for dir in extra_dirs.iter().map(PathBuf::as_path).chain([root, &decks]) {
        files.extend(entries(dir)?.into_iter().filter(|p| is_saved(p) && !p.is_dir()));
    }
    for dir in entries(&decks)?.into_iter().filter(|p| p.is_dir()) {
        let deck = dir.join("deck.json");
        if deck.try_exists()? {
            files.push(deck);
        }
    }
    Ok(files)
}

/// The text of a saved file. A damaged copy can hold bytes that aren't text,
/// and the names around them still count.
fn text_of(file: &Path) -> io::Result<String> {
    if file.extension().is_some_and(|x| x == "corrupt") {
        return Ok(String::from_utf8_lossy(&fs::read(file)?).into_owned());
    }
    fs::read_to_string(file)
}

/// Every deck picture the saved files name, or `shown`: text the app holds in
/// memory, such as what the outputs show.
fn named_anywhere(root: &Path, extra_dirs: &[PathBuf], shown: &[String]) -> Option<HashSet<String>> {
    let mut named = HashSet::new();
    for text in shown {
        named.extend(named_refs(text));
    }
    for f in naming_files(root, extra_dirs).ok()? {
        // A file that can't be read might name anything, so delete nothing.
        let text = text_of(&f).ok()?;
        named.extend(named_refs(&text));
    }
    Some(named)
}

/// The media library's own list. It names every file that was removed from it.
const LIBRARY: &str = "media-library.json";

/// How a file's name can stand in saved text, in small letters: inside a path,
/// or inside the address the interface makes of one.
fn spellings(path: &str) -> [String; 2] {
    let name = Path::new(path).file_name().unwrap_or(path.as_ref()).to_string_lossy();
    let in_path = serde_json::Value::from(&*name).to_string();
    let in_address = name
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    [in_path.trim_matches('"').to_string(), in_address].map(|s| s.to_lowercase())
}

/// Which of `paths`, files removed from the media library, no other saved file
/// names and `shown` doesn't name either. Case makes no difference, as it makes
/// none to Windows or a Mac. If any file can't be read, that is none of them.
pub fn unused_media(root: &Path, extra_dirs: &[PathBuf], shown: &[String], paths: Vec<String>) -> Vec<String> {
    let mut unused: Vec<_> = paths.into_iter().map(|p| (spellings(&p), p)).collect();
    let mut drop_named = |text: &str| {
        let text = text.to_lowercase();
        unused.retain(|(names, _)| !names.iter().any(|n| text.contains(n)));
    };
    for text in shown {
        drop_named(text);
    }
    let Ok(files) = naming_files(root, extra_dirs) else { return Vec::new() };
    for f in files {
        if f.file_name().is_some_and(|n| n.to_string_lossy().starts_with(LIBRARY)) {
            continue;
        }
        let Ok(text) = text_of(&f) else { return Vec::new() };
        drop_named(&text);
    }
    unused.into_iter().map(|(_, path)| path).collect()
}

/// Whether Hark named this file: one it stores, or one it was still copying in
/// when it was closed.
fn is_stored_name(name: &str) -> bool {
    let b = name.as_bytes();
    name.starts_with(INCOMING) && Path::new(name).extension().is_some_and(|e| e == "tmp")
        || b.len() > 17 && b[..16].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c)) && b[16] == b'.'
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
    fn removes_what_an_import_was_copying_when_hark_was_closed() {
        let dir = setup();
        let put = |name: &str| {
            let file = dir.path().join("deck-media").join(name);
            fs::write(&file, "half").unwrap();
            file
        };
        let (copying, own) = (put("incoming.mp4.812-3.tmp"), put("incoming.mp4"));
        sweep_media(dir.path(), &[], &[], DAY);
        assert!(copying.exists(), "it may still be copying");
        sweep_at(dir.path(), &[], &[], DAY, later());
        assert!(!copying.exists());
        assert!(own.exists(), "not a name Hark gives");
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
        let empty = tempfile::tempdir().unwrap();
        let extra = [empty.path().to_owned(), other.path().to_owned()];
        assert_eq!(sweep_at(dir.path(), &extra, &[], DAY, later()).removed, 0);

        // The app's own folder holds saved files too, and so does the decks folder.
        for file in ["themes.json", "decks/index.json"] {
            let dir = setup();
            fs::write(dir.path().join(file), format!(r#"{{"x":"deck-media/{B}"}}"#)).unwrap();
            assert_eq!(sweep_at(dir.path(), &[], &[], DAY, later()).removed, 0, "{file}");
        }

        let dir = setup();
        let shown = vec![format!(r#"{{"slide":"deck-media/{B}"}}"#)];
        assert_eq!(sweep_at(dir.path(), &[], &shown, DAY, later()).removed, 0);
    }

    /// A row Hark left out of the schedule is only in the copy it kept, and it
    /// can come back from there.
    #[test]
    fn a_damaged_copy_keeps_what_it_names() {
        let dir = setup();
        let unused = || unused_media(dir.path(), &[], &[], vec!["/media/clouds.mp4".into()]);
        fs::write(dir.path().join("media-library.json.corrupt"), r#"{"src":"/media/clouds.mp4"}"#).unwrap();
        assert_eq!(unused(), ["/media/clouds.mp4"], "the library's own list doesn't count");

        let mut copy = format!(r#"{{"x":"deck-media/{B}","y":"/media/clouds.mp4","z":""#).into_bytes();
        copy.extend([0xff, 0xfe]);
        fs::write(dir.path().join("schedule.json.2.corrupt"), copy).unwrap();
        assert_eq!(sweep_at(dir.path(), &[], &[], DAY, later()).removed, 0);
        assert_eq!(unused(), Vec::<String>::new());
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
    fn a_removed_file_is_unused_only_when_nothing_names_it() {
        let root = tempfile::tempdir().unwrap();
        let roaming = tempfile::tempdir().unwrap();
        let paths = ["theme bg.mp4", "Kwabɛna \"2\".jpg", "on deck.mp4", "row.mp4", "shown.mp4", "gone.mp4"]
            .map(|n| root.path().join("media").join(n).to_string_lossy().into_owned());
        let text = |i: usize| serde_json::json!({ "path": paths[i] }).to_string();
        fs::create_dir_all(root.path().join("decks/d1")).unwrap();
        fs::write(root.path().join("decks/d1/deck.json"), text(2)).unwrap();
        fs::write(root.path().join("a.json"), text(1)).unwrap();
        fs::write(root.path().join("b.json"), r#"{"src":"asset://localhost/%2Fdata%2Fmedia%2Ftheme%20bg.mp4"}"#).unwrap();
        fs::write(roaming.path().join("schedule.json"), text(3)).unwrap();
        fs::write(roaming.path().join(LIBRARY), serde_json::json!({ "leftovers": paths }).to_string()).unwrap();

        let unused = || unused_media(root.path(), &[roaming.path().to_owned()], &[text(4)], paths.to_vec());
        assert_eq!(unused(), [paths[5].clone()]);

        fs::write(root.path().join("bad.json"), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(unused(), Vec::<String>::new());
    }

    #[test]
    fn a_name_in_other_letters_is_the_same_file() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("a.json"), r#"{"path":"/media/CLOUDS 2.mp4","src":"asset://%2Fmedia%2Frain%c3%a9.jpg"}"#).unwrap();
        let paths = ["/media/Clouds 2.MP4", "/media/Rainé.jpg", "/media/sun.jpg"].map(String::from);
        assert_eq!(unused_media(root.path(), &[], &[], paths.to_vec()), ["/media/sun.jpg"]);
    }

    #[test]
    fn a_folder_that_cannot_be_read_stops_both() {
        let dir = setup();
        let unused = || unused_media(dir.path(), &[], &[], vec!["/media/sun.jpg".into()]);
        assert_eq!(unused().len(), 1);
        fs::remove_dir_all(dir.path().join("decks")).unwrap();
        fs::write(dir.path().join("decks"), "not a folder").unwrap();
        assert_eq!(unused(), Vec::<String>::new());
        assert_eq!(sweep_at(dir.path(), &[], &[], DAY, later()).removed, 0);
    }

    #[test]
    fn an_unreadable_json_file_stops_the_sweep() {
        let dir = setup();
        fs::write(dir.path().join("bad.json"), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(sweep_at(dir.path(), &[], &[], DAY, later()).removed, 0);
    }
}
