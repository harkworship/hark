//! Hark's own installer window on Mac and Linux.
//!
//! There's no separate installer program there. Hark checks where it was
//! opened from, before anything else loads. From the downloaded disk image or
//! `AppImage`, it shows this window instead of the app. Windows has
//! `windows/installer.nsi`, and all three draw the same scenes from
//! `src/install/scenes.js`.
#![cfg(unix)]
#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

mod copy;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use mac as platform;

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use copy::{Fault, Progress};

/// Hark was opened somewhere that calls for the installer window.
pub struct Setup {
    place: platform::Place,
    remove: bool,
}

/// True while files are moving, when the window can't be closed.
static BUSY: AtomicBool = AtomicBool::new(false);

/// Whether to show the installer window instead of Hark. It's quick, because
/// every start of Hark asks.
pub fn opened_to_install() -> Option<Setup> {
    let (place, remove) = platform::opened_to_install()?;
    Some(Setup { place, remove })
}

impl Setup {
    /// Shows the window until it's closed. `context` is Hark's own, so the
    /// page comes out of the same files.
    pub fn run(self, mut context: tauri::Context) {
        context.config_mut().app.windows.clear();
        #[cfg(target_os = "linux")]
        linux::before_window();
        let title = if self.remove { "Remove Hark" } else { "Hark Setup" };
        tauri::Builder::default()
            .manage(self)
            .invoke_handler(tauri::generate_handler![
                setup_about,
                setup_show,
                setup_install,
                setup_open,
                setup_open_in_place,
                setup_read_terms,
                setup_remove,
                setup_close,
            ])
            .on_window_event(|_, event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if BUSY.load(Ordering::Relaxed) {
                        api.prevent_close();
                    }
                }
            })
            .setup(move |app| {
                #[cfg(target_os = "macos")]
                mac::ask_before_quitting();
                let window = WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("install.html".into()))
                    .title(title)
                    .inner_size(680.0, 400.0)
                    .resizable(false)
                    .maximizable(false)
                    .center()
                    .theme(Some(tauri::Theme::Dark))
                    // Leaves nothing in Hark's data folder.
                    .incognito(true)
                    .visible(false);
                #[cfg(target_os = "linux")]
                let window = window.data_directory(linux::window_files());
                // Tauri's usual title bar covers the top of the page. This one sits above it.
                #[cfg(target_os = "macos")]
                let window = window
                    .title_bar_style(tauri::TitleBarStyle::Transparent)
                    .background_color(tauri::window::Color(11, 11, 11, 255));
                let window = window.build()?;
                #[cfg(target_os = "linux")]
                {
                    // Tauri passes over the theme asked for above on Linux.
                    window.set_theme(Some(tauri::Theme::Dark)).ok();
                    linux::draw_plainly(&window);
                }
                // The page asks for this itself once it's drawn (setup_show), or
                // Linux can show it empty. This is in case it never does.
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(10));
                    window.show().ok();
                });
                Ok(())
            })
            .build(context)
            .expect("the installer window couldn't open")
            .run(|_, event| {
                #[cfg(target_os = "linux")]
                if matches!(event, tauri::RunEvent::Exit) {
                    std::fs::remove_dir_all(linux::window_files()).ok();
                }
                #[cfg(not(target_os = "linux"))]
                let _ = event;
            });
    }
}

/// Runs `work` with the window kept open until it ends.
fn busy<T>(work: impl FnOnce() -> T) -> T {
    BUSY.store(true, Ordering::Relaxed);
    let done = work();
    BUSY.store(false, Ordering::Relaxed);
    done
}

#[derive(Serialize)]
struct About {
    platform: &'static str,
    remove: bool,
    version: String,
    megabytes: u64,
    installed: Option<Installed>,
    /// NDI's terms came with this copy.
    terms: bool,
    /// Hark also runs from where it is now.
    in_place: bool,
}

#[derive(Serialize)]
struct Installed {
    version: String,
    /// How it compares with the version in this window.
    is: &'static str,
}

#[tauri::command(async)]
fn setup_about(app: AppHandle, setup: State<Setup>) -> About {
    let version = &app.package_info().version;
    let installed = setup.place.installed_version().map(|have| Installed {
        is: match semver::Version::parse(&have) {
            Ok(have) if have == *version => "same",
            Ok(have) if have > *version => "newer",
            _ => "older",
        },
        version: have,
    });
    About {
        platform: std::env::consts::OS,
        remove: setup.remove,
        version: version.to_string(),
        megabytes: copy::megabytes(setup.place.size()),
        installed,
        terms: terms(&app).is_some(),
        in_place: platform::RUNS_IN_PLACE,
    }
}

#[tauri::command]
fn setup_show(window: WebviewWindow) {
    window.show().ok();
}

#[tauri::command(async)]
fn setup_install(app: AppHandle, setup: State<Setup>, progress: Channel<Progress>) -> Result<(), Fault> {
    let version = app.package_info().version.to_string();
    busy(|| {
        if hark_is_open() {
            return Err(Fault::StillOpen);
        }
        let mut last = None;
        setup.place.install(&version, &mut |now| {
            if last != Some(now) {
                last = Some(now);
                progress.send(now).ok();
            }
        })
    })
}

#[tauri::command(async)]
fn setup_open(app: AppHandle, setup: State<Setup>) -> Result<(), Fault> {
    setup.place.open()?;
    app.exit(0);
    Ok(())
}

/// Opens Hark from the file it was downloaded in, and remembers that.
#[tauri::command(async)]
fn setup_open_in_place(setup: State<Setup>) -> Result<(), Fault> {
    Err(setup.place.open_in_place())
}

#[tauri::command(async)]
fn setup_read_terms(app: AppHandle) -> Result<(), Fault> {
    terms(&app).map_or(Err(Fault::NotOpened), |file| platform::show_file(&file))
}

/// What became of the operator's own files.
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Files {
    Kept,
    Deleted,
    /// A folder that couldn't be deleted.
    Left(std::path::PathBuf),
}

#[tauri::command(async)]
fn setup_remove(app: AppHandle, setup: State<Setup>, delete_files: bool) -> Result<Files, Fault> {
    busy(|| {
        if hark_is_open() {
            return Err(Fault::StillOpen);
        }
        setup.place.remove()?;
        if !delete_files {
            return Ok(Files::Kept);
        }
        let folders = app.path();
        let mut left = None;
        for folder in [
            folders.app_data_dir(),
            folders.app_local_data_dir(),
            folders.app_config_dir(),
            folders.app_cache_dir(),
            folders.app_log_dir(),
        ]
        .into_iter()
        .flatten()
        {
            // Clearing a link leaves the folder it leads to, wherever that is.
            let linked = folder.is_symlink().then(|| folder.canonicalize().ok()).flatten();
            if copy::clear(&folder).is_err() {
                left = Some(folder);
            } else if linked.is_some() {
                left = linked;
            }
        }
        Ok(left.map_or(Files::Deleted, Files::Left))
    })
}

#[tauri::command]
fn setup_close(app: AppHandle) {
    app.exit(0);
}

fn terms(app: &AppHandle) -> Option<std::path::PathBuf> {
    let file = app.path().resource_dir().ok()?.join("ndi/EULA-NDI.txt");
    file.is_file().then_some(file)
}

/// Whether a Hark other than this one is running. The name is the program's,
/// the same in a disk image, an `AppImage` and an installed copy.
fn hark_is_open() -> bool {
    let Ok(this) = std::env::current_exe() else { return false };
    let own = Pid::from_u32(std::process::id());
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::Always),
    );
    let open = system.processes().values().any(|process| {
        // A program this one is starting has this one's name until it has loaded.
        process.pid() != own
            && process.parent() != Some(own)
            && process.thread_kind().is_none()
            && process.exe().and_then(|exe| exe.file_name()) == this.file_name()
    });
    open
}

#[cfg(test)]
mod tests {
    use std::os::unix::process::CommandExt;
    use std::process::Command;
    use std::thread;

    #[test]
    fn a_program_this_one_is_starting_is_not_another_hark() {
        let starting = thread::spawn(|| {
            let mut program = Command::new("true");
            // SAFETY: sleep is safe to call between fork and exec.
            unsafe {
                program.pre_exec(|| {
                    libc::sleep(1);
                    Ok(())
                });
            }
            program.status()
        });
        while !starting.is_finished() {
            assert!(!super::hark_is_open());
        }
        starting.join().unwrap().unwrap();
    }
}
