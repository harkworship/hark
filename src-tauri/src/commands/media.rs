#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

//! Media library. Imports images and videos into an app folder so the webview
//! can load them through the asset protocol with `convertFileSrc`.
//!
//! Imported files are copied into `<app_local_data_dir>/media/`. The frontend
//! keeps the library metadata in `media-library.json` and builds display URLs
//! with `convertFileSrc(path)`. These commands only manage the files on disk.
//!
//! A sermon video can be several gigabytes on a slow USB stick, so imports run
//! off the main thread, one at a time, and the windows keep drawing.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use hark_decks::disk_reason;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use super::upload::{in_place, Upload};
use crate::state::{lock_or_recover, off_main};

const VIDEO_EXTS: &[&str] = &["mp4", "webm", "mov", "mkv", "m4v", "avi"];

/// One imported file. The frontend assigns the library id and display URL.
#[derive(Serialize)]
pub struct ImportedMediaFile {
    kind: String,
    path: String,
    name: String,
}

fn media_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("media");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Hark couldn't use its media folder: {}", disk_reason(&e)))?;
    Ok(dir)
}

/// Get the kind, stem and extension from a file name or path.
fn classify(name: &str) -> (&'static str, String, String) {
    let p = Path::new(name);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let kind = if VIDEO_EXTS.contains(&ext.as_str()) {
        "video"
    } else {
        "image"
    };
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media")
        .to_string();
    (kind, stem, ext)
}

/// The un-suffixed destination for a file: `<dir>/<stem>.<ext>`.
fn base_dest(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    if ext.is_empty() {
        dir.join(stem)
    } else {
        dir.join(format!("{stem}.{ext}"))
    }
}

/// Pick a filename inside `dir` that isn't taken yet. Adds " (n)" before the
/// extension when needed.
fn unique_dest(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut dest = base_dest(dir, stem, ext);
    let mut n = 1;
    while dest.exists() {
        dest = if ext.is_empty() {
            dir.join(format!("{stem} ({n})"))
        } else {
            dir.join(format!("{stem} ({n}).{ext}"))
        };
        n += 1;
    }
    dest
}

/// True if both hold the same bytes to the end. Reads a little at a time, so
/// a long video is never held in memory.
fn same_bytes(mut a: impl BufRead, mut b: impl BufRead) -> std::io::Result<bool> {
    loop {
        let (left, right) = (a.fill_buf()?, b.fill_buf()?);
        let n = left.len().min(right.len());
        if n == 0 {
            return Ok(left.len() == right.len());
        }
        if left[..n] != right[..n] {
            return Ok(false);
        }
        a.consume(n);
        b.consume(n);
    }
}

fn reader(path: &Path) -> std::io::Result<BufReader<std::fs::File>> {
    Ok(BufReader::with_capacity(
        64 * 1024,
        std::fs::File::open(path)?,
    ))
}

/// True if both paths hold the same bytes. Checks the lengths first so it can
/// skip the read when they differ.
fn files_identical(a: &Path, b: &Path) -> std::io::Result<bool> {
    Ok(std::fs::metadata(a)?.len() == std::fs::metadata(b)?.len()
        && same_bytes(reader(a)?, reader(b)?)?)
}

/// True if `path` already holds exactly `bytes`.
fn bytes_match_file(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    Ok(std::fs::metadata(path)?.len() == bytes.len() as u64 && same_bytes(reader(path)?, bytes)?)
}

/// Imports run one at a time, so two that overlap never pick the same name or
/// compare against a file that is still being written.
static IMPORTS: Mutex<()> = Mutex::new(());

/// Store a file as `<stem>.<ext>`. The same file imported again does nothing:
/// when `held` says that name already holds it, the copy there is used.
///
/// `write` fills a `.part` file, which gets its name only once it is whole. A
/// full disk or a stick pulled out leaves nothing behind.
fn store(
    dir: &Path,
    stem: &str,
    ext: &str,
    held: impl FnOnce(&Path) -> std::io::Result<bool>,
    write: impl FnOnce(&Path) -> std::io::Result<()>,
) -> std::io::Result<PathBuf> {
    let base = base_dest(dir, stem, ext);
    // Comparing a long video takes a while, and the operator can remove the
    // one in the library meanwhile. So it has to be there afterwards too.
    if base.exists() && held(&base).unwrap_or(false) && base.exists() {
        return Ok(base);
    }
    let dest = unique_dest(dir, stem, ext);
    let part = dir.join(".import.part");
    // One left by a crash can be read-only, like the file it came from, and
    // would then refuse every import after it.
    let _ = std::fs::remove_file(&part);
    let stored = write(&part).and_then(|()| hark_decks::name_when_stored(&part, &dest));
    if stored.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    stored.map(|()| dest)
}

fn copy_in(dir: &Path, from: &str) -> std::io::Result<ImportedMediaFile> {
    let (kind, stem, ext) = classify(from);
    let from = Path::new(from);
    let dest = store(
        dir,
        &stem,
        &ext,
        |held| files_identical(from, held),
        |part| std::fs::copy(from, part).map(|_| ()),
    )?;
    Ok(imported(kind, &dest, stem))
}

fn write_in(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<ImportedMediaFile> {
    let (kind, stem, ext) = classify(name);
    let dest = store(
        dir,
        &stem,
        &ext,
        |held| bytes_match_file(held, bytes),
        |part| std::fs::write(part, bytes),
    )?;
    Ok(imported(kind, &dest, stem))
}

fn imported(kind: &str, dest: &Path, name: String) -> ImportedMediaFile {
    ImportedMediaFile {
        kind: kind.to_string(),
        path: dest.to_string_lossy().into_owned(),
        name,
    }
}

/// Copy the given files into the app's media folder and return where each
/// one was stored and what kind it is.
#[tauri::command]
pub async fn import_media<R: Runtime>(
    app: AppHandle<R>,
    paths: Vec<String>,
) -> Result<Vec<ImportedMediaFile>, String> {
    let dir = media_dir(&app)?;
    off_main("The import stopped unexpectedly. Try again.", move || {
        let _one = lock_or_recover(&IMPORTS);
        paths
            .iter()
            .map(|p| {
                copy_in(&dir, p).map_err(|e| format!("Hark couldn't copy it: {}", disk_reason(&e)))
            })
            .collect()
    })
    .await
}

/// Write a dropped file into the app's media folder. The answer is a list so the
/// window reads it as it reads `import_media`'s.
#[tauri::command(async)]
pub fn import_media_bytes<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<ImportedMediaFile>, String> {
    let file = Upload::of(&request)?;
    let dir = media_dir(&app)?;
    in_place("The import stopped unexpectedly. Try again.", || {
        let _one = lock_or_recover(&IMPORTS);
        write_in(&dir, &file.name, file.bytes)
            .map(|kept| vec![kept])
            .map_err(|e| format!("Hark couldn't save it: {}", disk_reason(&e)))
    })
}

/// Delete an imported media file. Only files inside the app's media folder
/// are removed. Paths anywhere else are ignored.
///
/// This stays on the main thread. Removing a file is quick, and here it is
/// done before an import sent after it can find the file and use it.
#[tauri::command]
pub fn delete_media<R: Runtime>(app: AppHandle<R>, path: String) -> Result<(), String> {
    delete_in(&media_dir(&app)?, Path::new(&path)).map_err(|e| disk_reason(&e))
}

/// Imports land straight in the folder, so a path that goes deeper or back
/// out through `..` is not one of them.
fn delete_in(dir: &Path, target: &Path) -> std::io::Result<()> {
    let ours = target.parent() == Some(dir) && target.file_name().is_some();
    if ours && target.exists() {
        std::fs::remove_file(target)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temp_dir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hark_media_{}_{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unique_dest_suffixes_on_collision() {
        let dir = temp_dir();
        for (stem, ext, names) in [
            ("clip", "mp4", ["clip.mp4", "clip (1).mp4", "clip (2).mp4"]),
            ("notes", "", ["notes", "notes (1)", "notes (2)"]),
        ] {
            for name in names {
                let dest = unique_dest(&dir, stem, ext);
                assert_eq!(dest, dir.join(name));
                std::fs::write(dest, b"a").unwrap();
            }
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Hands out one byte at a time, as a slow stick might.
    struct Dribble<'a>(&'a [u8]);

    impl std::io::Read for Dribble<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.0.len().min(buf.len()).min(1);
            buf[..n].copy_from_slice(&self.0[..n]);
            self.0 = &self.0[n..];
            Ok(n)
        }
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn bytes_compare_the_same_however_they_arrive() {
        let slow = |b| BufReader::with_capacity(3, Dribble(b));
        assert!(same_bytes(slow(b"a long video"), &b"a long video"[..]).unwrap());
        assert!(!same_bytes(slow(b"a long video"), &b"a long movie"[..]).unwrap());
        assert!(!same_bytes(slow(b"a long video"), &b"a long"[..]).unwrap());
        assert!(!same_bytes(slow(b"a long"), &b"a long video"[..]).unwrap());
        assert!(same_bytes(slow(b""), &b""[..]).unwrap());
    }

    #[test]
    fn a_long_file_that_differs_at_the_end_is_not_the_same_file() {
        let dir = temp_dir();
        let (a, b) = (dir.join("a"), dir.join("b"));
        let mut bytes = vec![7u8; 200_000];
        std::fs::write(&a, &bytes).unwrap();
        std::fs::write(&b, &bytes).unwrap();
        assert!(files_identical(&a, &b).unwrap());
        *bytes.last_mut().unwrap() = 8;
        std::fs::write(&b, &bytes).unwrap();
        assert!(!files_identical(&a, &b).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_same_file_twice_is_kept_once_and_a_new_one_gets_its_own_name() {
        let dir = temp_dir();
        let stick = temp_dir();
        let clip = stick.join("clip.mp4");
        let from = clip.to_str().unwrap();

        std::fs::write(&clip, b"one").unwrap();
        let first = copy_in(&dir, from).unwrap();
        assert_eq!(
            (first.kind.as_str(), first.name.as_str()),
            ("video", "clip")
        );
        assert_eq!(copy_in(&dir, from).unwrap().path, first.path);
        assert_eq!(write_in(&dir, "clip.mp4", b"one").unwrap().path, first.path);

        std::fs::write(&clip, b"two").unwrap();
        let second = copy_in(&dir, from).unwrap();
        assert_ne!(second.path, first.path);
        assert_eq!(std::fs::read(&second.path).unwrap(), b"two");
        assert_eq!(names(&dir), ["clip (1).mp4", "clip.mp4"]);
        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&stick).ok();
    }

    #[test]
    fn a_copy_that_fails_part_way_leaves_nothing_behind() {
        let dir = temp_dir();
        let pulled_out = store(
            &dir,
            "clip",
            "mp4",
            |_| Ok(false),
            |part| {
                std::fs::write(part, b"half a vid")?;
                Err(std::io::Error::other("the stick was pulled out"))
            },
        );
        assert_eq!(
            pulled_out.unwrap_err().to_string(),
            "the stick was pulled out"
        );
        assert_eq!(names(&dir), [""; 0]);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// `/dev/full` answers every write the way a full disk does.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_full_disk_is_said_in_plain_words() {
        let dir = temp_dir();
        let full = store(
            &dir,
            "clip",
            "mp4",
            |_| Ok(false),
            |_| std::fs::write("/dev/full", b"a video"),
        );
        assert_eq!(
            disk_reason(&full.unwrap_err()),
            "the disk is full. Free some space, then try again."
        );
        assert_eq!(names(&dir), [""; 0]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_file_removed_while_it_is_compared_is_copied_again() {
        let dir = temp_dir();
        let from = dir.join("from.mp4");
        std::fs::write(&from, b"video").unwrap();
        std::fs::write(base_dest(&dir, "clip", "mp4"), b"video").unwrap();
        let stored = store(
            &dir,
            "clip",
            "mp4",
            |held| {
                let same = files_identical(&from, held);
                std::fs::remove_file(held)?;
                same
            },
            |part| std::fs::copy(&from, part).map(|_| ()),
        )
        .unwrap();
        assert_eq!(std::fs::read(stored).unwrap(), b"video");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_half_copy_left_by_a_crash_does_not_block_the_next_import() {
        let dir = temp_dir();
        let left = dir.join(".import.part");
        std::fs::write(&left, b"half").unwrap();
        let mut locked = std::fs::metadata(&left).unwrap().permissions();
        locked.set_readonly(true);
        std::fs::set_permissions(&left, locked).unwrap();
        write_in(&dir, "clip.mp4", b"whole").unwrap();
        assert_eq!(names(&dir), ["clip.mp4"]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn delete_removes_only_files_straight_inside_the_folder() {
        let dir = temp_dir();
        let outside = temp_dir();
        let deeper = dir.join("deeper");
        std::fs::create_dir_all(&deeper).unwrap();
        let (ours, theirs, below) = (
            dir.join("a.jpg"),
            outside.join("b.jpg"),
            deeper.join("c.jpg"),
        );
        for f in [&ours, &theirs, &below] {
            std::fs::write(f, b"x").unwrap();
        }
        let round_about = dir
            .join("..")
            .join(outside.file_name().unwrap())
            .join("b.jpg");
        let up = dir.join("..");
        for f in [&theirs, &below, &round_about, &up] {
            delete_in(&dir, f).unwrap();
        }
        assert!(theirs.exists() && below.exists() && ours.exists());
        delete_in(&dir, &ours).unwrap();
        delete_in(&dir, &ours).unwrap(); // already gone is fine
        assert!(!ours.exists());
        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn files_identical_compares_content() {
        let dir = temp_dir();
        let (a, b, c) = (dir.join("a"), dir.join("b"), dir.join("c"));
        std::fs::write(&a, b"hello world").unwrap();
        std::fs::write(&b, b"hello world").unwrap();
        std::fs::write(&c, b"hello").unwrap();
        assert!(files_identical(&a, &b).unwrap());
        assert!(!files_identical(&a, &c).unwrap()); // different length, short-circuits
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn bytes_match_file_detects_equal_and_changed() {
        let dir = temp_dir();
        let f = dir.join("f");
        std::fs::write(&f, b"abc").unwrap();
        assert!(bytes_match_file(&f, b"abc").unwrap());
        assert!(!bytes_match_file(&f, b"abcd").unwrap());
        assert!(!bytes_match_file(&f, b"xyz").unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_dropped_file_and_a_picked_one_share_the_library_and_leave_it_alone_when_removed() {
        let hark = crate::test_app::Hark::new();
        let picked = hark.folder.join("Offering.PNG");
        std::fs::write(&picked, b"hark").unwrap();
        let from_disk = hark.ask("import_media", json!({ "paths": [picked] })).unwrap();
        let dropped = hark.drop_file("import_media_bytes", "Offering.png", b"hark").unwrap();
        assert_eq!(dropped, from_disk, "the same picture is kept once");
        let video = hark.drop_file("import_media_bytes", "Welcome 100%.webm", b"hi").unwrap();
        assert_eq!((&dropped[0]["kind"], &video[0]["kind"]), (&json!("image"), &json!("video")));

        hark.ask("delete_media", json!({ "path": picked })).unwrap();
        assert!(picked.exists(), "the operator's own file stays");
        hark.ask("delete_media", json!({ "path": dropped[0]["path"] })).unwrap();
        assert_eq!(names(&hark.folder.join("media")), ["Welcome 100%.webm"]);
    }

    /// A tile says "File missing" or "Can't play this file" by what this answers.
    #[test]
    fn the_page_can_ask_whether_a_library_file_is_there_and_no_other() {
        let hark = crate::test_app::Hark::new();
        let kept = hark.drop_file("import_media_bytes", "Welcome.png", b"hark").unwrap();
        let there = |path: &serde_json::Value| hark.ask("plugin:fs|exists", json!({ "path": path }));
        assert_eq!(there(&kept[0]["path"]), Ok(json!(true)));
        assert_eq!(there(&json!(hark.folder.join("media/gone.png"))), Ok(json!(false)));
        there(&json!(hark.folder.join("settings.json"))).unwrap_err();
    }
}
