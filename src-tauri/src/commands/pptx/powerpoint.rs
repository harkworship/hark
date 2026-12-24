//! Runs PowerPoint over COM through PowerShell, and stops and puts back one that hangs.
//! COM only exists on Windows. Elsewhere there is no PowerPoint.

#[cfg(any(target_os = "windows", test))]
mod scripts;

use std::path::Path;
#[cfg(target_os = "windows")]
use std::sync::{Mutex, PoisonError};
#[cfg(any(target_os = "windows", test))]
use std::time::Duration;

#[cfg(target_os = "windows")]
use scripts::{CLEANUP_SCRIPT, RENDER_SCRIPT};

use super::{NO_POWERPOINT, UNAVAILABLE};

/// A PowerPoint process as the scripts name it, `<id> <start ticks>`.
#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PowerPointProcess {
    id: u32,
    ticks: u64,
}

#[cfg(any(target_os = "windows", test))]
impl PowerPointProcess {
    fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split_whitespace();
        let id = parts.next()?.parse().ok()?;
        let ticks = parts.next()?.parse().ok()?;
        parts.next().is_none().then_some(Self { id, ticks })
    }
}

#[cfg(any(target_os = "windows", test))]
impl std::fmt::Display for PowerPointProcess {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.id, self.ticks)
    }
}

/// The PowerPoint Hark started and has not quit yet, kept across exports so a
/// later export or a recovery can quit it. Only `EXPORTS` holders touch it.
#[cfg(target_os = "windows")]
static OWNED: Mutex<Option<PowerPointProcess>> = Mutex::new(None);

/// The PowerPoint a script says Hark owns, from the `OWNER` line it printed.
#[cfg(any(target_os = "windows", test))]
fn owner_line(stdout: &str) -> Option<PowerPointProcess> {
    stdout
        .lines()
        .find_map(|l| l.trim().strip_prefix("OWNER ").and_then(PowerPointProcess::parse))
}

/// The slide count, width and height of a finished export.
#[cfg(any(target_os = "windows", test))]
type Exported = (usize, u32, u32);

/// What `RENDER_SCRIPT` printed when it ended by itself: the PowerPoint Hark
/// owns after it, and the slide count and size or why the export failed. The
/// owner counts also when PowerPoint was unavailable, since the attach may
/// have started PowerPoint before it failed.
#[cfg(any(target_os = "windows", test))]
fn read_export(
    stdout: &str,
    stderr: &str,
    width: u32,
) -> (Option<PowerPointProcess>, Result<Exported, String>) {
    let owner = owner_line(stdout);
    if stdout.contains(UNAVAILABLE) {
        return (owner, Err(UNAVAILABLE.to_string()));
    }
    let Some(line) = stdout.lines().find(|l| l.trim_start().starts_with("OK ")) else {
        log::error!("[PPTX] PowerPoint export failed: {}", stderr.trim());
        let why = "PowerPoint couldn't export this deck. Check that it opens in PowerPoint, close it there, then try again.";
        return (owner, Err(why.to_string()));
    };
    let mut parts = line.split_whitespace().skip(1);
    let count = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let w = parts.next().and_then(|s| s.parse().ok()).unwrap_or(width);
    let h = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    if count == 0 {
        return (owner, Err("PowerPoint exported no slides".to_string()));
    }
    (owner, Ok((count, w, h)))
}

/// The PowerPoint Hark owns after it stopped an export. `owned` is the one it
/// owned before, `record` the export's `export-state.txt` if it wrote one, and
/// `cleanup` what `CLEANUP_SCRIPT` printed. An `OWNER` line from the cleanup
/// names a PowerPoint the attach started. Otherwise a PowerPoint the export
/// owned stays owned unless the cleanup quit it or found it gone, so a later
/// export can quit it.
#[cfg(any(target_os = "windows", test))]
fn owner_after_stop(
    owned: Option<PowerPointProcess>,
    record: Option<&str>,
    cleanup: &str,
) -> Option<PowerPointProcess> {
    if let Some(owner) = owner_line(cleanup) {
        return Some(owner);
    }
    let lines: Vec<&str> = record.map(|r| r.lines().map(str::trim).collect()).unwrap_or_default();
    let used = lines.get(3).and_then(|l| PowerPointProcess::parse(l));
    let (Some(used), Some(&"True")) = (used, lines.get(2)) else {
        return owned;
    };
    match first_word(cleanup) {
        "QUIT" | "GONE" => None,
        _ => Some(used),
    }
}

/// The first word a script printed.
#[cfg(any(target_os = "windows", test))]
fn first_word(stdout: &str) -> &str {
    stdout.split_whitespace().next().unwrap_or("")
}

/// How long one export may run. PowerPoint stuck on a dialog would otherwise
/// hold `EXPORTS`, and with it every later import and refresh.
#[cfg(target_os = "windows")]
const EXPORT_LIMIT: Duration = Duration::from_secs(5 * 60);

/// How long putting PowerPoint back after a stopped export may run. A
/// PowerPoint still stuck on a dialog does not answer it either.
#[cfg(target_os = "windows")]
const CLEANUP_LIMIT: Duration = Duration::from_secs(30);

/// What to tell the operator after a stopped export, from what
/// `CLEANUP_SCRIPT` printed. Empty output means it failed or ran too long.
#[cfg(any(target_os = "windows", test))]
fn cleanup_note(stdout: &str) -> String {
    const CLOSE_IT: &str = "Close PowerPoint before you import again. If it has no window, end it in Task Manager.";
    let line = stdout.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let mut words = line.split_whitespace();
    match words.next().unwrap_or("") {
        "QUIT" => "Hark stopped the export and closed PowerPoint.".to_string(),
        "RESTORED" => "Hark stopped the export and closed its copy of the deck. PowerPoint stays open.".to_string(),
        "PARTIAL" => {
            let steps: Vec<&str> = words
                .filter_map(|w| match w {
                    "close" => Some("close its copy of the deck"),
                    "alerts" => Some("restore PowerPoint's alert setting"),
                    "security" => Some("restore PowerPoint's macro setting"),
                    "quit" => Some("close PowerPoint"),
                    _ => None,
                })
                .collect();
            let steps = if steps.is_empty() { "put PowerPoint back".to_string() } else { steps.join(" or ") };
            format!("Hark stopped the export but could not {steps}. {CLOSE_IT}")
        }
        "GONE" => "Hark stopped the export. PowerPoint is no longer running.".to_string(),
        "STUCK" => format!("Hark stopped the export. PowerPoint started but did not answer, so Hark left it as it is. {CLOSE_IT}"),
        "UNKNOWN" => {
            format!("Hark stopped the export but could not tell which PowerPoint it used, so it left PowerPoint as it is. {CLOSE_IT}")
        }
        "UNCHANGED" => "Hark stopped the export. PowerPoint may be showing a dialog. Close it if it is open.".to_string(),
        _ => {
            "Hark stopped the export but could not close PowerPoint. It may still run in the \
             background. Close it in Task Manager before you import again."
                .to_string()
        }
    }
}

/// Read a child's pipe to the end on its own thread, so a full pipe never
/// blocks the child.
#[cfg(any(target_os = "windows", test))]
fn read_all(pipe: Option<impl std::io::Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    })
}

/// Run `command` and collect its output. When it runs longer than `limit`,
/// kill it, call `on_timeout` and return an error that ends with its note. A
/// computer that doesn't allow PowerShell can't use PowerPoint, so an import
/// falls back.
#[cfg(any(target_os = "windows", test))]
fn output_within(
    mut command: std::process::Command,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<std::process::Output, String> {
    use std::process::Stdio;

    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            log::warn!("[PPTX] PowerShell didn't run: {e}");
            UNAVAILABLE.to_string()
        })?;
    let stdout = read_all(child.stdout.take());
    let stderr = read_all(child.stderr.take());
    let status = wait_within(child, limit, on_timeout)?;
    Ok(std::process::Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

/// Run `command` like `output_within`, but read nothing it writes. A program it
/// starts could hold its pipes open until that program closes.
#[cfg(any(target_os = "windows", test))]
fn run_quietly(
    mut command: std::process::Command,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<(), String> {
    use std::process::Stdio;

    let child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| not_run(&e))?;
    let status = wait_within(child, limit, on_timeout)?;
    if status.success() {
        return Ok(());
    }
    log::error!("[PPTX] the deck didn't open: {status}");
    Err(NO_POWERPOINT.to_string())
}

#[cfg(any(target_os = "windows", test))]
fn not_run(e: &std::io::Error) -> String {
    log::error!("[PPTX] PowerShell didn't run: {e}");
    NO_POWERPOINT.to_string()
}

#[cfg(any(target_os = "windows", test))]
fn wait_within(
    mut child: std::process::Child,
    limit: Duration,
    on_timeout: impl FnOnce() -> String,
) -> Result<std::process::ExitStatus, String> {
    use std::time::Instant;

    let deadline = Instant::now() + limit;
    loop {
        if let Some(status) = child.try_wait().map_err(|e| not_run(&e))? {
            return Ok(status);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "PowerPoint did not finish within {} seconds. {}",
                limit.as_secs(),
                on_timeout()
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(target_os = "windows")]
pub(super) fn export_slides(source: &Path, out_dir: &Path, width: u32) -> Result<(usize, u32, u32), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let owned = *OWNED.lock().unwrap_or_else(PoisonError::into_inner);
    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encode_script(RENDER_SCRIPT)])
        .env("HARK_PPTX_IN", source)
        .env("HARK_PPTX_OUT", out_dir)
        .env("HARK_PPTX_WIDTH", width.to_string())
        .env("HARK_PPTX_OWNED", owned.map(|p| p.to_string()).unwrap_or_default())
        .creation_flags(CREATE_NO_WINDOW);
    let output = output_within(command, EXPORT_LIMIT, || restore_after_timeout(out_dir, owned))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let (powerpoint, exported) = read_export(&stdout, &stderr, width);
    *OWNED.lock().unwrap_or_else(PoisonError::into_inner) = powerpoint;
    exported
}

/// A script for `-EncodedCommand`, which takes it as `UTF-16LE` in base64, so
/// quoting can't break it.
#[cfg(target_os = "windows")]
fn encode_script(script: &str) -> String {
    use base64::Engine;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

/// Put PowerPoint back after the export in `out_dir` was killed, note which
/// PowerPoint Hark still owns, and say what the operator still has to do.
/// `owned` is the PowerPoint Hark owned when the export began.
#[cfg(target_os = "windows")]
fn restore_after_timeout(out_dir: &Path, owned: Option<PowerPointProcess>) -> String {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let record = std::fs::read_to_string(out_dir.join("export-state.txt")).ok();
    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encode_script(CLEANUP_SCRIPT)])
        .env("HARK_PPTX_OUT", out_dir)
        .creation_flags(CREATE_NO_WINDOW);
    let stdout = output_within(command, CLEANUP_LIMIT, String::new)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    *OWNED.lock().unwrap_or_else(PoisonError::into_inner) = owner_after_stop(owned, record.as_deref(), &stdout);
    cleanup_note(&stdout)
}

#[cfg(target_os = "windows")]
pub(super) fn open_document(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // ShellExecute opens it with the registered handler, which is PowerPoint.
    let mut command = Command::new("powershell");
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:HARK_F"])
        .env("HARK_F", path)
        .creation_flags(CREATE_NO_WINDOW);
    run_quietly(command, OPEN_LIMIT, || {
        "Look for a message from PowerPoint or Windows and answer it, then try again.".to_string()
    })
}

/// How long Windows may take to hand a deck to PowerPoint. The script ends as
/// soon as it did, and doesn't wait for PowerPoint to show it.
#[cfg(target_os = "windows")]
const OPEN_LIMIT: Duration = Duration::from_secs(30);

// ── Non-Windows stubs. COM only exists on Windows. ──────────────────────────

#[cfg(not(target_os = "windows"))]
pub(super) fn export_slides(_source: &Path, _out_dir: &Path, _width: u32) -> Result<(usize, u32, u32), String> {
    Err(UNAVAILABLE.to_string())
}

#[cfg(not(target_os = "windows"))]
pub(super) fn open_document(_path: &Path) -> Result<(), String> {
    Err(NO_POWERPOINT.to_string())
}

#[cfg(test)]
mod tests;
