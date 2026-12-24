use super::scripts::{CLEANUP_SCRIPT, RENDER_SCRIPT};
use super::*;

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
