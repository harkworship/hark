use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

static COUNTER: AtomicU32 = AtomicU32::new(0);

/// A deck folder holding only `source.pptx`.
fn deck() -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("hark_pptx_{}_{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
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

/// An empty folder to import decks into.
fn root() -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("hark_pptx_root_{}_{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn an_import_that_fails_to_render_leaves_no_deck_behind() {
    let root = root();
    let put = |p: &Path| std::fs::write(p, b"pptx").map_err(|e| e.to_string());
    let err = import_into(&root, put, |_, _, _| Err(UNAVAILABLE.to_string())).err();
    assert_eq!(err.as_deref(), Some(UNAVAILABLE));
    assert!(names(&root).is_empty(), "{:?}", names(&root));
}

#[test]
fn an_import_whose_copy_fails_leaves_no_deck_behind() {
    let root = root();
    let r = import_into(&root, |_| Err("copy failed".to_string()), writes(1));
    assert!(r.is_err());
    assert!(names(&root).is_empty(), "{:?}", names(&root));
}

#[test]
fn an_import_that_renders_keeps_its_deck() {
    let root = root();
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
    assert_eq!(out.parent(), Some(dir.as_path()));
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

/// Far longer than any computer needs to notice a time limit and close the command.
const SLOW_SECONDS: u64 = 120;

/// A command that waits [`SLOW_SECONDS`].
fn slow_command() -> std::process::Command {
    if cfg!(windows) {
        let mut c = std::process::Command::new("powershell");
        c.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &format!("Start-Sleep -Seconds {SLOW_SECONDS}"),
        ]);
        c
    } else {
        let mut c = std::process::Command::new("sleep");
        c.arg(SLOW_SECONDS.to_string());
        c
    }
}

fn failing_command() -> std::process::Command {
    let (shell, run) = if cfg!(windows) { ("cmd", "/C") } else { ("sh", "-c") };
    let mut c = std::process::Command::new(shell);
    c.args([run, "exit 1"]);
    c
}

/// A command that prints `OK 2 1920 1080` and writes `warn` to stderr.
fn quick_command() -> std::process::Command {
    if cfg!(windows) {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "echo OK 2 1920 1080& echo warn 1>&2"]);
        c
    } else {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", "echo OK 2 1920 1080; echo warn >&2"]);
        c
    }
}

#[test]
fn an_export_that_runs_too_long_is_killed_cleaned_up_and_fails() {
    use std::time::Instant;
    let started = Instant::now();
    let mut cleanups = 0;

    let err = output_within(slow_command(), Duration::from_millis(300), || {
        cleanups += 1;
        cleanup_note("QUIT")
    })
    .unwrap_err();

    assert_eq!(cleanups, 1);
    assert!(err.starts_with("PowerPoint did not finish"), "{err}");
    assert!(err.ends_with("closed PowerPoint."), "{err}");
    // Any less than its own length means it was closed, not waited for.
    assert!(started.elapsed() < Duration::from_secs(SLOW_SECONDS));
}

/// A church computer can refuse PowerShell. The import then goes on with
/// Hark's own converter, as it does without PowerPoint.
#[test]
fn a_computer_without_powershell_falls_back_like_one_without_powerpoint() {
    let missing = std::process::Command::new("hark-has-no-such-program");
    let err = output_within(missing, Duration::from_secs(30), String::new).unwrap_err();
    assert_eq!(err, UNAVAILABLE);
}

#[test]
fn an_export_that_finishes_returns_its_output_without_cleanup() {
    let mut cleanups = 0;

    let out = output_within(quick_command(), Duration::from_secs(30), || {
        cleanups += 1;
        String::new()
    })
    .unwrap();

    assert_eq!(cleanups, 0);
    assert!(out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        "OK 2 1920 1080"
    );
    assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "warn");
}

#[test]
fn a_stopped_export_says_whether_powerpoint_was_closed() {
    assert!(cleanup_note("QUIT\r\n").contains("closed PowerPoint"));
    assert!(cleanup_note("RESTORED").contains("PowerPoint stays open"));
    assert!(cleanup_note("GONE").contains("no longer running"));
    assert!(cleanup_note("UNCHANGED").contains("Close it if it is open"));
    // The cleanup failed, ran too long or printed nothing.
    assert!(cleanup_note("").contains("Close it in Task Manager"));
    assert!(cleanup_note("noise").contains("Close it in Task Manager"));
    // `deck-import.ts` knows a stopped export by these words.
    for said in ["QUIT", "RESTORED", "PARTIAL close", "GONE", "STUCK", "UNKNOWN", "UNCHANGED", ""] {
        assert!(cleanup_note(said).starts_with("Hark stopped the export"), "{said}");
    }
}

/// Where `needle` sits in `script`. Panics when it is missing.
fn at(script: &str, needle: &str) -> usize {
    script
        .find(needle)
        .unwrap_or_else(|| panic!("missing: {needle}"))
}

#[test]
fn a_stopped_export_names_each_step_that_failed() {
    let note = cleanup_note("PARTIAL close alerts\r\n");
    assert!(
        note.contains("could not close its copy of the deck or restore PowerPoint's alert setting"),
        "{note}"
    );
    assert!(note.contains("Task Manager"), "{note}");
    assert!(cleanup_note("PARTIAL security").contains("macro setting"));
    assert!(cleanup_note("PARTIAL quit").contains("could not close PowerPoint"));
    assert!(cleanup_note("UNKNOWN").contains("could not tell which PowerPoint"));
}

#[test]
fn the_export_records_powerpoint_before_it_changes_it() {
    let s = RENDER_SCRIPT;
    // The PowerPoint this export got is told by the processes before and
    // after it attaches, by id and start time.
    assert!(s.contains("'{0} {1}' -f $p.Id, $p.StartTime.Ticks"));
    let before = at(s, "$before = @(Get-PowerPoint)");
    let attach = at(s, "$pp = New-Object -ComObject PowerPoint.Application");
    let after = at(s, "$now = @(Get-PowerPoint)");
    assert!(before < attach && attach < after);
    assert!(s.contains("$new = @($now | Where-Object { $before -notcontains $_ })"));
    // Hark owns it when it is new and COM started it, or an earlier export did.
    assert!(
        s.contains("$started = $used -ne '' -and ($launched -or $used -eq $env:HARK_PPTX_OWNED)")
    );
    // A process seen before the attach no longer counts as the operator's.
    assert!(!s.contains("-not (Get-Process"));
    // The owner is on record before the first call that can hang.
    let first = at(
        s,
        r#"Set-Content -LiteralPath $state -Value @('', '', "$started", $used, $listed)"#,
    );
    assert!(after < first && first < at(s, "$alerts = $pp.DisplayAlerts"));
    // It runs inside the try, so a failed write still quits what Hark started.
    assert!(at(s, "try {\n  # Record it") < first);
    let write = at(
        s,
        r#"Set-Content -LiteralPath $state -Value @("$([int]$alerts)", "$([int]$security)", "$started", $used, $listed)"#,
    );
    assert!(at(s, "$alerts = $pp.DisplayAlerts") < write);
    assert!(at(s, "$security = $pp.AutomationSecurity") < write);
    assert!(write < at(s, "$pp.DisplayAlerts = 1"));
    assert!(write < at(s, "$pp.AutomationSecurity = 3"));
    assert!(write < at(s, "Presentations.Open("));
    // A finished export quits only a PowerPoint Hark owns, if empty.
    assert!(s.contains("if ($started -and $pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true }"));
    assert_eq!(s.matches("$pp.Quit()").count(), 1);
    // It tells Rust what Hark owns after it.
    assert!(s.contains("if (-not $quit) { $owner = $used }"));
    assert!(s.contains("} elseif (@(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) {"));
    assert!(s.contains(r#"if ($owner) { Write-Output "OWNER $owner" }"#));
    // A finished export removes the record in its finally.
    assert!(at(s, "} finally {") < s.rfind("Remove-Item -LiteralPath $state").unwrap());
}

// Fable 1, Sol 3: New-Object starts PowerPoint, then throws or hangs.
#[test]
fn the_export_records_the_processes_before_its_attach() {
    let s = RENDER_SCRIPT;
    let attach = at(s, "$pp = New-Object -ComObject PowerPoint.Application");
    // On record before the attach, outside the try a stop never reaches.
    let early = at(
        s,
        "Set-Content -LiteralPath $state -Value @('', '', '', '', $listed)",
    );
    assert!(at(s, "$listed = $before -join ','") < early && early < attach);
    // A failed attach names a PowerPoint it started, so Hark owns it.
    let caught = at(s, "} catch {\n  # The attach may have started PowerPoint");
    let unavailable = at(s, "Write-Output 'POWERPOINT_UNAVAILABLE'");
    assert!(attach < caught && caught < unavailable);
    let launched = at(s, "$owner = Get-Launched $before");
    let owner = at(s, r#"if ($owner) { Write-Output "OWNER $owner" }"#);
    assert!(caught < launched && launched < owner && owner < unavailable);
    // Or the earlier one, which Hark still owns while it runs.
    let earlier = "if (-not $owner -and @(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) { $owner = $env:HARK_PPTX_OWNED }";
    assert!(launched < at(s, earlier) && at(s, earlier) < owner);
    // Only one new process that COM started counts.
    assert!(
        s.contains("if ($new.Count -eq 1 -and (Test-ComLaunched $new[0])) { $new[0] } else { '' }")
    );
}

#[test]
fn a_stop_inside_the_attach_owns_the_powerpoint_it_started() {
    let s = CLEANUP_SCRIPT;
    let none = at(s, "if (-not $used) {");
    // Only a record from before the attach returned, and only the one
    // new process COM started since the processes it lists.
    let launched = at(
        s,
        "if (-not $state[2]) { $launched = Get-Launched @(([string]$state[4]) -split ',' | Where-Object { $_ }) }",
    );
    let stuck = at(
        s,
        r#"if ($launched) { Write-Output 'STUCK'; Write-Output "OWNER $launched"; exit 0 }"#,
    );
    assert!(none < launched && launched < stuck && stuck < at(s, "New-Object -ComObject"));

    // Rust then owns it, so a later export that reaches it quits it.
    let record = format!("\r\n\r\n\r\n\r\n{OLD}\r\n");
    let out = format!("STUCK\r\nOWNER {NEW}\r\n");
    assert_eq!(owner_after_stop(None, Some(&record), &out), Some(NEW));
    assert!(cleanup_note(&out).contains("did not answer"));
    assert!(cleanup_note(&out).contains("Task Manager"));
    // Nothing new is known without an OWNER line.
    assert_eq!(
        owner_after_stop(Some(OLD), Some(&record), "UNKNOWN"),
        Some(OLD)
    );
}

#[test]
fn a_failed_attach_still_says_which_powerpoint_hark_owns() {
    let out = format!("OWNER {NEW}\r\nPOWERPOINT_UNAVAILABLE\r\n");
    let (owner, exported) = read_export(&out, "", 1920);
    assert_eq!(owner, Some(NEW));
    assert_eq!(exported.err().as_deref(), Some(UNAVAILABLE));
    // A finished export reads as before.
    let (owner, exported) = read_export(&format!("OK 3 1920 1080\r\nOWNER {OLD}\r\n"), "", 1920);
    assert_eq!(owner, Some(OLD));
    assert_eq!(exported, Ok((3, 1920, 1080)));
}

#[test]
fn a_failed_export_says_what_to_do_and_leaves_out_what_powershell_wrote() {
    let (owner, exported) = read_export("", "Exception calling \"Open\": 0x80004005", 1920);

    assert_eq!(owner, None);
    let why = exported.unwrap_err();
    assert!(!why.contains("0x80004005"), "{why}");
    assert!(why.contains("Check that it opens in PowerPoint"), "{why}");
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
fn opening_a_deck_counts_only_when_the_script_ends_well() {
    let open = |command| run_quietly(command, Duration::from_secs(30), String::new);

    assert_eq!(open(quick_command()), Ok(()));
    let why = open(failing_command()).unwrap_err();
    assert!(why.contains("Check that PowerPoint is installed"), "{why}");
}

// Fable 2, Sol 1: a PowerPoint that appears at the same time is not proof.
#[test]
fn hark_owns_only_the_powerpoint_its_com_object_reaches_and_com_started() {
    let s = RENDER_SCRIPT;
    // The process behind the COM object comes from its window.
    assert!(s.contains(
        "[Hark.Win]::GetWindowThreadProcessId([System.IntPtr][long]$app.HWND, [ref]$procId)"
    ));
    assert!(s.contains("if ($p.ProcessName -ne 'POWERPNT') { return '' }"));
    // COM adds -Embedding when it starts PowerPoint. The operator's has none.
    assert!(s.contains("[bool]($line -match '(?i)[-/]embedding\\b')"));
    let target = at(s, "$used = Get-ComTarget $pp");
    let fallback = at(
        s,
        "if (-not $used) { if ($new.Count -eq 1) { $used = $new[0] } elseif ($new.Count -eq 0 -and $now.Count -eq 1) { $used = $now[0] } }",
    );
    let launched = at(
        s,
        "$launched = $new.Count -eq 1 -and $new[0] -eq $used -and (Test-ComLaunched $used)",
    );
    assert!(target < fallback && fallback < launched && launched < at(s, "$started = "));
    // A PowerPoint with a window is the operator's, so it never quits.
    assert_eq!(
        s.matches("$pp.Quit()").count(),
        s.matches("$pp.Visible -eq 0) { $pp.Quit()").count()
    );
}

#[test]
fn the_cleanup_quits_only_a_powerpoint_its_own_attach_started() {
    let s = CLEANUP_SCRIPT;
    let attach = at(s, "$pp = New-Object -ComObject PowerPoint.Application");
    let target = at(s, "$target = Get-ComTarget $pp");
    let other = at(
        s,
        "if ($target -ne $used -and ($target -or $fresh.Count -gt 0)) {",
    );
    assert!(attach < target && target < other && other < at(s, "$failed = @()"));
    // It quits that PowerPoint only when COM started it as a new process.
    let mine = at(
        s,
        "$mine = $target -and $fresh -contains $target -and (Test-ComLaunched $target)",
    );
    let quit = at(
        s,
        "if ($mine) { try { if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true } } catch {} }",
    );
    assert!(other < mine && mine < quit);
    // The operator's PowerPoint still runs, so it says it left it.
    assert!(s.contains("if (@(Get-PowerPoint) -contains $used) { Write-Output 'UNKNOWN' } else { Write-Output 'GONE' }"));
    assert!(s.contains(r#"if ($mine -and -not $quit) { Write-Output "OWNER $target" }"#));
    // Every quit needs no deck and no window.
    assert_eq!(
        s.matches("$pp.Quit()").count(),
        s.matches("$pp.Visible -eq 0) { $pp.Quit()").count()
    );
    assert_eq!(s.matches("$pp.Quit()").count(), 2);

    // The export used the operator's PowerPoint, which still runs.
    let theirs = format!("1\r\n1\r\nFalse\r\n{OLD}\r\n\r\n");
    assert_eq!(owner_after_stop(None, Some(&theirs), "UNKNOWN"), None);
    assert!(cleanup_note("UNKNOWN").contains("left PowerPoint as it is"));
}

// Sol 2: a setting that could not be read is never changed.
#[test]
fn the_export_changes_no_setting_it_could_not_record() {
    let s = RENDER_SCRIPT;
    // A failed read or change ends the export inside the try.
    for line in [
        "  $alerts = $pp.DisplayAlerts\n",
        "  $security = $pp.AutomationSecurity\n",
        "  $pp.DisplayAlerts = 1\n",
        "  $pp.AutomationSecurity = 3\n",
    ] {
        assert!(s.contains(line), "{line}");
    }
    for swallowed in [
        "try { $alerts = $pp.DisplayAlerts } catch {}",
        "try { $security = $pp.AutomationSecurity } catch {}",
        "try { $pp.DisplayAlerts = 1 } catch {}",
        "try { $pp.AutomationSecurity = 3 } catch {}",
    ] {
        assert!(!s.contains(swallowed), "{swallowed}");
    }
    assert!(at(s, "$security = $pp.AutomationSecurity") < at(s, "$pp.DisplayAlerts = 1"));
    // The finally puts back only what was read.
    assert!(s.contains("if ($null -ne $alerts) { try { $pp.DisplayAlerts = $alerts } catch {} }"));
    assert!(s.contains(
        "if ($null -ne $security) { try { $pp.AutomationSecurity = $security } catch {} }"
    ));
}

#[test]
fn the_cleanup_touches_only_the_powerpoint_the_export_used() {
    let s = CLEANUP_SCRIPT;
    assert!(s.contains("Join-Path $out 'export-state.txt'"));
    assert!(s.contains("$used = [string]$state[3]"));
    // It attaches only while that process, with its start time, is the
    // only PowerPoint running. It never starts one to clean up.
    let attach = at(s, "New-Object -ComObject");
    assert!(at(s, "if (-not $used) {\n") < attach);
    assert!(
        at(
            s,
            "if ($before -notcontains $used) { Write-Output 'GONE'; exit 0 }"
        ) < attach
    );
    assert!(
        at(
            s,
            "if ($before.Count -ne 1) { Write-Output 'UNKNOWN'; exit 0 }"
        ) < attach
    );
    for word in ["QUIT", "RESTORED", "GONE", "STUCK", "UNKNOWN", "UNCHANGED"] {
        assert!(s.contains(&format!("'{word}'")), "{word}");
    }
}

#[test]
fn the_cleanup_tries_each_step_on_its_own() {
    let s = CLEANUP_SCRIPT;
    // It closes only the export copy, never the operator's decks.
    assert!(s.contains("if ($p.FullName -eq $copy) { $p.Close() }"));
    assert!(s.contains("} catch { $failed += 'close' }"));
    assert!(s.contains("try { $pp.DisplayAlerts = [int]$state[0] } catch { $failed += 'alerts' }"));
    assert!(s.contains(
        "try { $pp.AutomationSecurity = [int]$state[1] } catch { $failed += 'security' }"
    ));
    assert!(at(s, "$failed += 'close'") < at(s, "$pp.DisplayAlerts = [int]"));
    // It quits only a PowerPoint Hark owns that has no decks now.
    assert!(s.contains("if ($state[2] -eq 'True') {"));
    assert!(s.contains("if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); Write-Output 'QUIT'; exit 0 }"));
    assert!(s.contains("} catch { $failed += 'quit' }"));
    assert!(s.contains("Write-Output ('PARTIAL ' + ($failed -join ' '))"));
}

const OLD: PowerPointProcess = PowerPointProcess {
    id: 4242,
    ticks: 638_000_000_000_000_000,
};
const NEW: PowerPointProcess = PowerPointProcess {
    id: 5151,
    ticks: 638_000_000_100_000_000,
};

#[test]
fn a_process_reads_back_as_the_scripts_write_it() {
    assert_eq!(PowerPointProcess::parse(&OLD.to_string()), Some(OLD));
    assert_eq!(PowerPointProcess::parse("4242"), None);
    assert_eq!(PowerPointProcess::parse("4242 x"), None);
    assert_eq!(PowerPointProcess::parse("4242 1 2"), None);
    assert_eq!(PowerPointProcess::parse(""), None);
}

#[test]
fn a_finished_export_says_which_powerpoint_hark_still_owns() {
    let out = format!("OK 3 1920 1080\r\nOWNER {NEW}\r\n");
    assert_eq!(owner_line(&out), Some(NEW));
    // No OWNER line: the export quit its PowerPoint, or owned none.
    assert_eq!(owner_line("OK 3 1920 1080\r\n"), None);
    assert_eq!(owner_line("POWERPOINT_UNAVAILABLE"), None);
}

#[test]
fn a_stopped_export_keeps_the_powerpoint_it_could_not_quit() {
    let started = format!("1\r\n1\r\nTrue\r\n{NEW}\r\n");
    // The cleanup could not reach it, so a later export may quit it.
    assert_eq!(owner_after_stop(None, Some(&started), ""), Some(NEW));
    assert_eq!(
        owner_after_stop(None, Some(&started), "RESTORED"),
        Some(NEW)
    );
    assert_eq!(
        owner_after_stop(None, Some(&started), "PARTIAL close"),
        Some(NEW)
    );
    // The owner is on record even when the stop came before the settings.
    let early = format!("\r\n\r\nTrue\r\n{NEW}\r\n");
    assert_eq!(
        owner_after_stop(Some(OLD), Some(&early), "UNKNOWN"),
        Some(NEW)
    );
    // Quit or gone, so Hark owns nothing.
    assert_eq!(owner_after_stop(None, Some(&started), "QUIT"), None);
    assert_eq!(owner_after_stop(Some(OLD), Some(&started), "GONE"), None);
}

#[test]
fn a_stopped_export_of_the_operators_powerpoint_keeps_the_earlier_owner() {
    let theirs = format!("1\r\n1\r\nFalse\r\n{NEW}\r\n");
    assert_eq!(
        owner_after_stop(Some(OLD), Some(&theirs), "RESTORED"),
        Some(OLD)
    );
    assert_eq!(owner_after_stop(None, Some(&theirs), "RESTORED"), None);
    // No record, or no process on it: nothing new is known.
    assert_eq!(owner_after_stop(Some(OLD), None, "UNCHANGED"), Some(OLD));
    assert_eq!(
        owner_after_stop(Some(OLD), Some("\r\n\r\nFalse\r\n\r\n"), "UNKNOWN"),
        Some(OLD)
    );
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
fn root_with_decks() -> PathBuf {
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
            root.clone()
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
        || Ok(root.clone()),
    )
    .unwrap();

    // It says so, and the frontend keeps every render it cannot place.
    assert!(
        !cleanup_once(&done, Some(vec!["a".to_string()]), None, later(), || Ok(
            root.clone()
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
    assert!(cleanup_once(&done, None, None, later(), || Ok(root.clone())).unwrap());

    assert!(!cleanup_once(&done, Some(Vec::new()), None, later(), || Ok(root.clone())).unwrap());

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
        || Ok(root.clone())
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
        || Ok(root.clone()),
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
        || Ok(root.clone()),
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
        || Ok(root.clone()),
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
        || Ok(root.clone()),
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
        || Ok(root.clone())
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
        Ok(root.clone())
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
    cleanup_once(&done, keep(), None, SystemTime::now(), || Ok(root.clone())).unwrap();
    assert!(root.join("new").exists());

    // A later boot, once nothing can still be writing it, removes it.
    let done = AtomicBool::new(false);
    cleanup_once(&done, keep(), None, later(), || Ok(root.clone())).unwrap();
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
    let root_at = root.clone();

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
