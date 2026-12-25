use serde_json::json;

use super::*;
use crate::test_app::{Folder, Hark};

/// A deck folder holding only `source.pptx`.
fn deck() -> Folder {
    let dir = Folder::new();
    std::fs::write(dir.join("source.pptx"), b"pptx").unwrap();
    dir
}

/// A stand-in exporter that writes `count` frames.
fn writes(count: usize) -> impl FnOnce(&Path, &Path, u32) -> Result<(usize, u32, u32), String> {
    move |_, out, w| {
        for i in 1..=count {
            std::fs::write(out.join(format!("slide{i:03}.png")), b"png").unwrap();
        }
        Ok((count, w, 1080))
    }
}

/// The entries of `dir`, sorted, as names.
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// The render folder a deck's slide paths point into.
fn folder(r: &RenderedDeck) -> PathBuf {
    Path::new(&r.slide_paths[0]).parent().unwrap().to_path_buf()
}

#[test]
fn an_import_that_fails_to_render_leaves_no_deck_behind() {
    let root = Folder::new();
    let put = |p: &Path| std::fs::write(p, b"pptx").map_err(|e| e.to_string());
    let err = import_into(&root, put, |_, _, _| Err(UNAVAILABLE.to_string())).err();
    assert_eq!(err.as_deref(), Some(UNAVAILABLE));
    assert!(names(&root).is_empty(), "{:?}", names(&root));
}

#[test]
fn an_import_whose_copy_fails_leaves_no_deck_behind() {
    let root = Folder::new();
    let r = import_into(&root, |_| Err("copy failed".to_string()), writes(1));
    assert!(r.is_err());
    assert!(names(&root).is_empty(), "{:?}", names(&root));
}

#[test]
fn an_import_that_renders_keeps_its_deck() {
    let root = Folder::new();
    let put = |p: &Path| std::fs::write(p, b"pptx").map_err(|e| e.to_string());
    let r = import_into(&root, put, writes(1)).unwrap();
    assert_eq!(names(&root), vec![r.id.clone()]);
    assert!(root.join(&r.id).join("source.pptx").exists());
}

#[test]
fn renders_into_a_new_folder_and_returns_its_paths() {
    let dir = deck();
    let r = render_dir("d", &dir, Some(&[]), writes(2)).unwrap();
    let out = folder(&r);
    assert_eq!(out.parent(), Some(&*dir));
    assert!(render_stamp(out.file_name().unwrap().to_str().unwrap()).is_some());
    assert_eq!(r.slide_paths.len(), 2);
    assert!(r.slide_paths.iter().all(|p| Path::new(p).exists()));
    assert_eq!(r.slide_count, 2);
}

#[test]
fn a_render_tells_which_slide_is_which_only_when_it_knows_them_all() {
    let dir = deck();
    let mut zip = zip::ZipWriter::new(std::fs::File::create(dir.join("source.pptx")).unwrap());
    zip.start_file("ppt/presentation.xml", zip::write::SimpleFileOptions::default()).unwrap();
    let list = r#"<p:presentation xmlns:p="p"><p:sldIdLst><p:sldId id="300"/><p:sldId id="257"/></p:sldIdLst></p:presentation>"#;
    std::io::Write::write_all(&mut zip, list.as_bytes()).unwrap();
    zip.finish().unwrap();

    let ids = |slides| render_dir("d", &dir, Some(&[]), writes(slides)).unwrap().slide_ids;
    assert_eq!(ids(2), [300, 257]);
    assert!(ids(3).is_empty(), "PowerPoint drew another number of slides than the file lists");
}

#[test]
fn a_failed_render_keeps_the_old_one_and_removes_its_folder() {
    let dir = deck();
    let old = render_dir("d", &dir, Some(&[]), writes(2)).unwrap();
    let before = names(&dir);

    let err = render_dir("d", &dir, Some(&[]), |_, out: &Path, _| {
        std::fs::write(out.join("slide001.png"), b"png").unwrap();
        Err("PowerPoint export failed".to_string())
    });

    assert!(err.is_err());
    assert_eq!(names(&dir), before);
    assert!(old.slide_paths.iter().all(|p| Path::new(p).exists()));
}

#[test]
fn zero_slides_is_a_failure() {
    let dir = deck();
    let old = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    let before = names(&dir);

    let err = render_dir("d", &dir, Some(&[]), |_, _: &Path, w| Ok((0, w, 1080)));

    assert_eq!(err.err().as_deref(), Some("PowerPoint exported no slides"));
    assert_eq!(names(&dir), before);
    assert!(Path::new(&old.slide_paths[0]).exists());
}

#[test]
fn a_missing_frame_is_a_failure() {
    let dir = deck();
    let before = names(&dir);
    let err = render_dir("d", &dir, Some(&[]), |_, out: &Path, w| {
        std::fs::write(out.join("slide001.png"), b"png").unwrap();
        Ok((2, w, 1080))
    });
    assert!(err.is_err());
    assert_eq!(names(&dir), before);
}

#[test]
fn slides_that_cannot_be_stored_are_not_blamed_on_powerpoint() {
    let dir = deck();
    let before = names(&dir);
    let render = render_dir("d", &dir, Some(&[]), |_, out: &Path, w| {
        // Something else already sits where Hark marks the render as finished.
        std::fs::create_dir(out.join(DONE)).unwrap();
        writes(1)(Path::new(""), out, w)
    });
    let said = render.err().unwrap();
    assert!(said.starts_with("Hark couldn't save this deck's slides: "), "{said}");
    assert_eq!(names(&dir), before);
}

#[test]
fn a_missing_source_touches_nothing() {
    let dir = deck();
    let old = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    std::fs::remove_file(dir.join("source.pptx")).unwrap();
    let before = names(&dir);

    assert!(render_dir("d", &dir, Some(&[]), writes(1)).is_err());
    assert_eq!(names(&dir), before);
    assert!(Path::new(&old.slide_paths[0]).exists());
}

/// The folder name of a render, as the frontend names it in `keep`.
fn name(r: &RenderedDeck) -> String {
    folder(r)
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

#[test]
fn a_folder_the_deck_still_uses_survives_any_number_of_renders() {
    // The saved library names `saved`. Two later renders never reached
    // it, for example because Hark closed inside the save delay twice.
    let dir = deck();
    let saved = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    let keep = vec![name(&saved)];
    render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
    render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

    // The next render fails, so the saved deck is all there is to show.
    let err = render_dir("d", &dir, Some(&keep), |_, _: &Path, _| {
        Err("PowerPoint export failed".to_string())
    });

    assert!(err.is_err());
    assert!(Path::new(&saved.slide_paths[0]).exists());
}

#[test]
fn with_no_keep_list_a_failed_render_removes_no_finished_render() {
    // The window reloaded after a save failed. The file names `saved`,
    // the store plugin's copy names `newer`, and the frontend cannot
    // tell which, so it sends no keep list.
    let dir = deck();
    let saved = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    let newer = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    let cut = dir.join("r99999999999999");
    std::fs::create_dir(&cut).unwrap();

    let err = render_dir("d", &dir, None, |_, _: &Path, _| {
        Err("PowerPoint export failed".to_string())
    });

    assert!(err.is_err());
    assert!(Path::new(&saved.slide_paths[0]).exists());
    assert!(Path::new(&newer.slide_paths[0]).exists());
    // An unfinished folder is never a render a file names.
    assert!(!cut.exists());
}

#[test]
fn an_older_folder_nothing_uses_goes_and_the_newest_stays() {
    let dir = deck();
    let used = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    let keep = vec![name(&used)];
    let unused = render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
    let newest = render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

    let next = render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

    let mut want = vec![
        "source.pptx".to_string(),
        name(&used),
        name(&newest),
        name(&next),
    ];
    want.sort();
    assert_eq!(names(&dir), want);
    assert!(!folder(&unused).exists());
}

#[test]
fn top_level_frames_the_deck_still_uses_survive() {
    let dir = deck();
    std::fs::write(dir.join("slide001.png"), b"png").unwrap();
    std::fs::write(dir.join("slide002.png"), b"png").unwrap();
    let keep = vec![String::new()];

    render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
    render_dir("d", &dir, Some(&keep), writes(1)).unwrap();
    render_dir("d", &dir, Some(&keep), writes(1)).unwrap();

    assert!(dir.join("slide001.png").exists());
    assert!(dir.join("slide002.png").exists());
}

#[test]
fn top_level_frames_stay_as_the_newest_render_then_go_once_unused() {
    let dir = deck();
    std::fs::write(dir.join("slide001.png"), b"png").unwrap();

    // No render folder yet, so the top-level frames are the newest render.
    render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    assert!(dir.join("slide001.png").exists());

    render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    assert!(!dir.join("slide001.png").exists());
}

#[test]
fn a_delete_waits_for_a_running_render_of_the_same_deck() {
    use std::sync::mpsc;
    let dir = deck();
    let root = dir.parent().unwrap().to_path_buf();
    let id = dir.file_name().unwrap().to_string_lossy().into_owned();
    let (started_tx, started) = mpsc::channel();
    let (release, release_rx) = mpsc::channel::<()>();

    let render = {
        let (root, id) = (root.clone(), id.clone());
        std::thread::spawn(move || {
            rerender_in(&root, &id, Some(&[]), move |_, out: &Path, w| {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                std::fs::write(out.join("slide001.png"), b"png").unwrap();
                Ok((1, w, 1080))
            })
        })
    };
    started.recv().unwrap();
    let (deleted_tx, deleted) = mpsc::channel();
    let delete = {
        let (root, id) = (root.clone(), id.clone());
        std::thread::spawn(move || {
            delete_in(&root, &id).unwrap();
            deleted_tx.send(()).unwrap();
        })
    };

    // The delete blocks while the render holds the deck. A slow computer can only hide a
    // fault here, never fail good code.
    assert!(deleted.recv_timeout(Duration::from_millis(300)).is_err());
    assert!(dir.join("source.pptx").exists());

    release.send(()).unwrap();
    assert!(render.join().unwrap().is_ok());
    deleted.recv_timeout(Duration::from_secs(60)).unwrap();
    delete.join().unwrap();
    assert!(!dir.exists());
}

#[test]
fn two_renders_of_one_deck_never_overlap() {
    use std::sync::atomic::AtomicBool;
    let dir = deck();
    let root = dir.parent().unwrap().to_path_buf();
    let id = dir.file_name().unwrap().to_string_lossy().into_owned();
    let busy = Arc::new(AtomicBool::new(false));
    let overlapped = Arc::new(AtomicBool::new(false));

    let threads: Vec<_> = (0..4)
        .map(|_| {
            let (root, id) = (root.clone(), id.clone());
            let (busy, overlapped) = (Arc::clone(&busy), Arc::clone(&overlapped));
            std::thread::spawn(move || {
                rerender_in(&root, &id, Some(&[]), move |_, out: &Path, w| {
                    if busy.swap(true, Ordering::SeqCst) {
                        overlapped.store(true, Ordering::SeqCst);
                    }
                    // Room for an overlap to show. It cannot fail good code.
                    std::thread::sleep(Duration::from_millis(50));
                    std::fs::write(out.join("slide001.png"), b"png").unwrap();
                    busy.store(false, Ordering::SeqCst);
                    Ok((1, w, 1080))
                })
            })
        })
        .collect();
    for t in threads {
        assert!(t.join().unwrap().is_ok());
    }
    assert!(!overlapped.load(Ordering::SeqCst));
}

#[test]
fn exports_of_different_decks_never_overlap() {
    use std::sync::atomic::AtomicBool;
    let busy = Arc::new(AtomicBool::new(false));
    let overlapped = Arc::new(AtomicBool::new(false));

    let threads: Vec<_> = (0..4)
        .map(|_| {
            let dir = deck();
            let (busy, overlapped) = (Arc::clone(&busy), Arc::clone(&overlapped));
            std::thread::spawn(move || {
                render_dir("d", &dir, Some(&[]), move |_, out: &Path, w| {
                    if busy.swap(true, Ordering::SeqCst) {
                        overlapped.store(true, Ordering::SeqCst);
                    }
                    // Room for an overlap to show. It cannot fail good code.
                    std::thread::sleep(Duration::from_millis(50));
                    std::fs::write(out.join("slide001.png"), b"png").unwrap();
                    busy.store(false, Ordering::SeqCst);
                    Ok((1, w, 1080))
                })
            })
        })
        .collect();
    for t in threads {
        assert!(t.join().unwrap().is_ok());
    }
    assert!(!overlapped.load(Ordering::SeqCst));
}

#[test]
fn a_deck_id_that_is_not_one_folder_name_touches_nothing() {
    // `outer` holds a source of its own, and `root` holds deck `d`.
    let outer = deck();
    let root = outer.join("root");
    std::fs::create_dir_all(root.join("d")).unwrap();
    std::fs::write(root.join("d").join("source.pptx"), b"pptx").unwrap();
    let absolute = outer.to_string_lossy().into_owned();

    for id in [
        "",
        ".",
        "..",
        "../root",
        "d/..",
        "d/",
        "./d",
        "a/b",
        absolute.as_str(),
    ] {
        assert!(delete_in(&root, id).is_err(), "delete {id:?}");
        assert!(
            rerender_in(&root, id, Some(&[]), writes(1)).is_err(),
            "render {id:?}"
        );
    }

    assert_eq!(
        names(&outer),
        vec!["root".to_string(), "source.pptx".to_string()]
    );
    assert_eq!(names(&root), vec!["d".to_string()]);
    assert_eq!(names(&root.join("d")), vec!["source.pptx".to_string()]);
    delete_in(&root, "d").unwrap();
    assert!(!root.join("d").exists());
}

#[test]
fn a_deck_whose_file_is_gone_says_to_import_it_again() {
    let root = deck();
    let no_folder = rerender_in(&root, "d", None, writes(1)).err();
    std::fs::create_dir(root.join("d")).unwrap();
    let no_file = rerender_in(&root, "d", None, writes(1)).err();

    for why in [no_folder, no_file].map(Option::unwrap_or_default) {
        assert!(why.ends_with("Import it again."), "{why}");
    }
}

#[test]
fn a_refresh_without_powerpoint_says_so_in_words() {
    let root = deck();
    std::fs::create_dir(root.join("d")).unwrap();
    std::fs::write(root.join("d/source.pptx"), b"pptx").unwrap();

    let why = rerender_in(&root, "d", None, |_, _: &Path, _| {
        Err(UNAVAILABLE.to_string())
    })
    .err()
    .unwrap_or_default();

    assert!(why.contains("Check that PowerPoint is installed"), "{why}");
}

#[test]
fn an_unfinished_folder_is_not_kept_as_the_current_render() {
    let dir = deck();
    let good = render_dir("d", &dir, Some(&[]), writes(1)).unwrap();
    // A render cut off by a crash: newer stamp, frames, no done marker.
    let cut = dir.join("r99999999999999");
    std::fs::create_dir(&cut).unwrap();
    std::fs::write(cut.join("slide001.png"), b"png").unwrap();

    render_dir("d", &dir, Some(&[]), writes(1)).unwrap();

    assert!(!cut.exists());
    assert!(Path::new(&good.slide_paths[0]).exists());
}

/// A time when every folder the test made counts as old.
fn later() -> SystemTime {
    SystemTime::now() + IN_USE + Duration::from_secs(60)
}

/// A finished render folder in `dir` started `ago` before now.
fn old_render(dir: &Path, ago: Duration) -> PathBuf {
    let at = (SystemTime::now() - ago)
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap();
    let out = dir.join(format!("r{}", at.as_millis()));
    std::fs::create_dir(&out).unwrap();
    std::fs::write(out.join("slide001.png"), b"png").unwrap();
    std::fs::write(out.join(DONE), b"").unwrap();
    out
}

/// A pptx root holding deck folders `a` and `b`.
fn root_with_decks() -> Folder {
    let root = deck();
    for id in ["a", "b"] {
        std::fs::create_dir(root.join(id)).unwrap();
    }
    root
}

#[test]
fn the_first_boot_cleanup_removes_unused_folders() {
    let root = root_with_decks();
    let done = AtomicBool::new(false);

    assert!(
        cleanup_once(&done, Some(vec!["a".to_string()]), None, later(), || Ok(
            root.to_path_buf()
        ))
        .unwrap()
    );

    assert!(root.join("a").exists());
    assert!(!root.join("b").exists());
}

// A reloaded window reads the store the plugin holds in memory. After a
// failed save it no longer names a deck the file still names.
#[test]
fn a_later_boot_in_the_same_process_removes_nothing() {
    let root = root_with_decks();
    let done = AtomicBool::new(false);
    cleanup_once(
        &done,
        Some(vec!["a".to_string(), "b".to_string()]),
        None,
        later(),
        || Ok(root.to_path_buf()),
    )
    .unwrap();

    // It says so, and the frontend keeps every render it cannot place.
    assert!(
        !cleanup_once(&done, Some(vec!["a".to_string()]), None, later(), || Ok(
            root.to_path_buf()
        ))
        .unwrap()
    );

    assert!(root.join("a").exists());
    assert!(root.join("b").exists());
}

// The first boot could not tell which folders are unused, so a reload
// after it may not decide either.
#[test]
fn a_first_boot_that_keeps_everything_stops_later_boots_too() {
    let root = root_with_decks();
    let done = AtomicBool::new(false);
    // It still read the files that loaded, so it says it was first.
    assert!(cleanup_once(&done, None, None, later(), || Ok(root.to_path_buf())).unwrap());

    assert!(!cleanup_once(&done, Some(Vec::new()), None, later(), || Ok(root.to_path_buf())).unwrap());

    assert!(root.join("a").exists());
    assert!(root.join("b").exists());
}

/// Deck folder `id` in a pptx root, with `count` finished renders.
fn deck_in(root: &Path, id: &str, count: usize) -> Vec<RenderedDeck> {
    let dir = root.join(id);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("source.pptx"), b"pptx").unwrap();
    (0..count)
        .map(|_| render_dir(id, &dir, None, writes(1)).unwrap())
        .collect()
}

// The deck was refreshed after its last save landed, so the saved files
// name `saved`, and `unused` is a render nothing shows.
#[test]
fn the_first_boot_removes_renders_no_saved_file_names() {
    let root = deck();
    let a = deck_in(&root, "a", 2);
    let (saved, unused) = (&a[0], &a[1]);
    let cut = root.join("a").join("r99999999999999");
    std::fs::create_dir(&cut).unwrap();
    let b = deck_in(&root, "b", 2);
    let done = AtomicBool::new(false);
    let renders = HashMap::from([("a".to_string(), vec![name(saved)])]);

    let ids = vec!["a".to_string(), "b".to_string()];
    assert!(cleanup_once(
        &done,
        Some(ids),
        Some(renders),
        later(),
        || Ok(root.to_path_buf())
    )
    .unwrap());

    assert!(Path::new(&saved.slide_paths[0]).exists());
    assert!(!folder(unused).exists());
    assert!(!cut.exists());
    assert!(root.join("a").join("source.pptx").exists());
    // A deck the list names no render of keeps every render.
    assert!(b.iter().all(|r| Path::new(&r.slide_paths[0]).exists()));
}

#[test]
fn the_first_boot_keeps_top_level_frames_the_files_name() {
    let root = deck();
    let a = deck_in(&root, "a", 1);
    std::fs::write(root.join("a").join("slide001.png"), b"png").unwrap();
    let done = AtomicBool::new(false);
    let renders = HashMap::from([("a".to_string(), vec![String::new()])]);

    cleanup_once(
        &done,
        Some(vec!["a".to_string()]),
        Some(renders),
        later(),
        || Ok(root.to_path_buf()),
    )
    .unwrap();

    assert!(root.join("a").join("slide001.png").exists());
    assert!(!folder(&a[0]).exists());
}

// A name that is not on disk means the list does not match this deck.
// The renders stay, and so does a deck the list does not keep.
#[test]
fn the_first_boot_keeps_every_render_when_no_named_one_is_there() {
    let root = deck();
    let a = deck_in(&root, "a", 2);
    let done = AtomicBool::new(false);
    let renders = HashMap::from([("a".to_string(), vec!["r1".to_string()])]);

    cleanup_once(
        &done,
        Some(vec!["a".to_string()]),
        Some(renders),
        later(),
        || Ok(root.to_path_buf()),
    )
    .unwrap();

    assert!(a.iter().all(|r| Path::new(&r.slide_paths[0]).exists()));
}

// A named render that never finished does not show the names match
// this deck, so the deck keeps every render.
#[test]
fn the_first_boot_counts_only_a_finished_named_render() {
    let root = deck();
    let a = deck_in(&root, "a", 1);
    let cut = root.join("a").join("r5");
    std::fs::create_dir(&cut).unwrap();
    let done = AtomicBool::new(false);
    let renders = HashMap::from([("a".to_string(), vec!["r5".to_string()])]);

    cleanup_once(
        &done,
        Some(vec!["a".to_string()]),
        Some(renders),
        later(),
        || Ok(root.to_path_buf()),
    )
    .unwrap();

    assert!(folder(&a[0]).exists());
    assert!(cut.exists());
}

// Only render folders and frames go. Any other folder stays.
#[test]
fn the_first_boot_keeps_folders_that_are_not_renders() {
    let root = deck();
    let a = deck_in(&root, "a", 2);
    let other = root.join("a").join("notes");
    std::fs::create_dir(&other).unwrap();
    let done = AtomicBool::new(false);
    let renders = HashMap::from([("a".to_string(), vec![name(&a[0])])]);

    cleanup_once(
        &done,
        Some(vec!["a".to_string()]),
        Some(renders),
        later(),
        || Ok(root.to_path_buf()),
    )
    .unwrap();

    assert!(folder(&a[0]).exists());
    assert!(!folder(&a[1]).exists());
    assert!(other.exists());
}

#[test]
fn a_later_boot_removes_no_render() {
    let root = deck();
    let a = deck_in(&root, "a", 2);
    let done = AtomicBool::new(true);
    let renders = HashMap::from([("a".to_string(), vec![name(&a[0])])]);

    assert!(!cleanup_once(
        &done,
        Some(vec!["a".to_string()]),
        Some(renders),
        later(),
        || Ok(root.to_path_buf())
    )
    .unwrap());

    assert!(a.iter().all(|r| Path::new(&r.slide_paths[0]).exists()));
}

// Deck locks and BOOT_CLEANUP hold only in one process. A second Hark that
// boots while the first refreshes deck `a` must not take that render away,
// running or just finished, before the first saves its paths.
#[test]
fn a_boot_keeps_renders_another_hark_just_started() {
    let root = deck();
    let dir = root.join("a");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("source.pptx"), b"pptx").unwrap();
    let hour = Duration::from_secs(60 * 60);
    let saved = old_render(&dir, 3 * hour);
    let unused = old_render(&dir, 2 * hour);
    let finished = render_dir("a", &dir, None, writes(1)).unwrap();
    let running = new_render_folder(&dir).unwrap();
    let done = AtomicBool::new(false);
    let name = saved.file_name().unwrap().to_string_lossy().into_owned();
    let renders = HashMap::from([("a".to_string(), vec![name])]);

    let keep = Some(vec!["a".to_string()]);
    cleanup_once(&done, keep, Some(renders), SystemTime::now(), || {
        Ok(root.to_path_buf())
    })
    .unwrap();

    assert!(saved.exists());
    assert!(!unused.exists());
    assert!(Path::new(&finished.slide_paths[0]).exists());
    assert!(running.exists());
}

// The first Hark imports deck `new`. Its library has not saved it yet, so
// the second Hark's saved files do not name it.
#[test]
fn a_boot_keeps_a_deck_folder_another_hark_just_made() {
    let root = root_with_decks();
    std::fs::create_dir(root.join("new")).unwrap();
    let keep = || Some(vec!["a".to_string()]);

    let done = AtomicBool::new(false);
    cleanup_once(&done, keep(), None, SystemTime::now(), || Ok(root.to_path_buf())).unwrap();
    assert!(root.join("new").exists());

    // A later boot, once nothing can still be writing it, removes it.
    let done = AtomicBool::new(false);
    cleanup_once(&done, keep(), None, later(), || Ok(root.to_path_buf())).unwrap();
    assert!(!root.join("new").exists());
    assert!(!root.join("b").exists());
}

// The boot cleanup takes deck locks and removes folders. Every other
// command that deletes runs on a blocking thread, so this one does too.
#[test]
fn the_boot_cleanup_runs_off_the_calling_thread() {
    static DONE: AtomicBool = AtomicBool::new(false);
    let root = root_with_decks();
    let caller = std::thread::current().id();
    let (tx, rx) = std::sync::mpsc::channel();
    let root_at = root.to_path_buf();

    let first = tauri::async_runtime::block_on(cleanup_in_background(
        &DONE,
        Some(vec!["a".to_string()]),
        None,
        move || {
            tx.send(std::thread::current().id()).unwrap();
            Ok(root_at)
        },
    ))
    .unwrap();

    assert!(first);
    assert_ne!(rx.recv().unwrap(), caller);
    // Folders made just now may belong to another Hark, so both stay.
    assert!(root.join("b").exists());
}

// A clock set back keeps a render it just started. A stamp far ahead is
// wrong, and a folder with it would otherwise never go.
#[test]
fn a_stamp_counts_as_recent_only_within_the_window() {
    let now = SystemTime::now();
    let minute = Duration::from_secs(60);
    assert!(recent(now - minute, now));
    // An export that waited behind others for half an hour.
    assert!(recent(now - 30 * minute, now));
    assert!(recent(now + minute, now));
    assert!(!recent(now - IN_USE - minute, now));
    assert!(!recent(now + IN_USE + minute, now));
}

// A folder name the clock cannot hold is a wrong stamp: it goes, and the
// cleanup does not panic on it, as adding to the epoch would on Windows.
#[test]
fn a_boot_removes_a_render_stamped_past_any_clock() {
    let root = deck();
    let dir = root.join("a");
    std::fs::create_dir(&dir).unwrap();
    let saved = old_render(&dir, Duration::from_secs(3 * 60 * 60));
    let wrong = dir.join(format!("r{}", u64::MAX));
    std::fs::create_dir(&wrong).unwrap();
    let keep = [saved.file_name().unwrap().to_string_lossy().into_owned()];

    assert_eq!(unused_renders(&dir, &keep, SystemTime::now()), vec![wrong]);
}

#[test]
fn a_deck_whose_folder_is_gone_says_so_and_the_others_stay() {
    let hark = Hark::new();
    let decks = hark.folder.join("pptx");
    for id in ["one", "two"] {
        std::fs::create_dir_all(decks.join(id)).unwrap();
        std::fs::write(decks.join(id).join("source.pptx"), b"pptx").unwrap();
    }
    hark.ask("delete_pptx", json!({ "id": "one" })).unwrap();
    assert_eq!(names(&decks), ["two"]);
    hark.ask("delete_pptx", json!({ "id": "one" })).unwrap();
    for (command, asked) in [
        ("rerender_pptx", json!({ "id": "one", "keep": null })),
        ("open_in_powerpoint", json!({ "id": "one" })),
    ] {
        assert_eq!(hark.ask(command, asked).unwrap_err(), NO_SOURCE, "{command}");
    }
    let gone = hark.ask("render_pptx", json!({ "path": hark.folder.join("gone.pptx") })).unwrap_err();
    assert!(gone.as_str().unwrap().starts_with("Hark couldn't copy this file: "), "{gone}");
    assert_eq!(names(&decks), ["two"], "a deck that never came leaves no folder");
}

#[test]
fn a_page_can_not_name_a_folder_outside_the_decks() {
    let hark = Hark::new();
    std::fs::create_dir_all(hark.folder.join("pptx")).unwrap();
    std::fs::write(hark.folder.join("source.pptx"), b"pptx").unwrap();
    for command in ["delete_pptx", "rerender_pptx", "open_in_powerpoint"] {
        for id in ["", ".", "..", "../pptx"] {
            let why = hark.ask(command, json!({ "id": id })).unwrap_err();
            assert_eq!(why, format!("invalid deck id {id:?}"), "{command}");
        }
    }
    assert!(hark.folder.join("pptx").is_dir());
}
