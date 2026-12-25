//! Linux: one `AppImage`, copied into the person's own folders. It needs no
//! password, and an entry in the apps menu opens and removes it.

use std::env;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::copy::{self, Fault, Part, Progress};

pub const RUNS_IN_PLACE: bool = true;
const REMOVE: &str = "--remove";
const IN_PLACE: &str = "--open-in-place";
const VERSION_KEY: &str = "X-AppImage-Version=";

/// Where the window's own files go, or they'd be in Hark's data folder.
pub fn window_files() -> PathBuf {
    env::temp_dir().join(format!("hark-setup-window-{}", std::process::id()))
}

/// Set for the window only, and taken away again from what it starts.
const NO_PLUGINS: &str = "GST_REGISTRY_DISABLE";

/// Without this, `WebKit` looks through every video plug-in the first time it's
/// used on a computer. On a busy one that left the window empty for 14 seconds.
pub fn before_window() {
    env::set_var(NO_PLUGINS, "yes");
}

/// The window is too plain to need the graphics card, and is ready sooner without it.
pub fn draw_plainly(window: &tauri::WebviewWindow) {
    use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};
    window
        .with_webview(|webview| {
            if let Some(settings) = webview.inner().settings() {
                settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
            }
        })
        .ok();
}

/// The `AppImage` this Hark came out of, and where Hark goes.
pub struct Place {
    image: PathBuf,
    /// Where the `AppImage`'s files are while it runs.
    mounted: PathBuf,
    folders: Folders,
}

struct Folders {
    app: PathBuf,
    menu: PathBuf,
    /// Remembers an `AppImage` that was opened without installing it.
    in_place: PathBuf,
}

impl Folders {
    fn new(home: &Path, data: Option<PathBuf>, state: Option<PathBuf>) -> Self {
        // A relative folder in these variables is to be ignored.
        let or_home = |folder: Option<PathBuf>, usual: &str| {
            folder.filter(|path| path.is_absolute()).unwrap_or_else(|| home.join(usual))
        };
        Self {
            app: home.join(".local/lib/hark"),
            menu: or_home(data, ".local/share").join("applications/Hark.desktop"),
            in_place: or_home(state, ".local/state").join("hark/opened-in-place"),
        }
    }

    fn image(&self) -> PathBuf {
        self.app.join("Hark.AppImage")
    }

    fn icon(&self) -> PathBuf {
        self.app.join("Hark.png")
    }

    fn opened_in_place(&self, image: &Path) -> bool {
        fs::read(&self.in_place).is_ok_and(|kept| kept == image.as_os_str().as_encoded_bytes())
    }
}

pub fn opened_to_install() -> Option<(Place, bool)> {
    // Programs opened from another AppImage inherit its variables.
    let mounted = fs::canonicalize(env::var_os("APPDIR")?).ok()?;
    if !env::current_exe().ok()?.starts_with(&mounted) {
        return None;
    }
    let image = fs::canonicalize(env::var_os("APPIMAGE")?).ok()?;
    let var = |name| env::var_os(name).map(PathBuf::from);
    let folders = Folders::new(&var("HOME")?, var("XDG_DATA_HOME"), var("XDG_STATE_HOME"));

    let asked = |flag| env::args_os().any(|arg| arg == flag);
    let remove = asked(REMOVE);
    let is_installed_copy = fs::canonicalize(folders.image()).is_ok_and(|installed| installed == image);
    if !remove && (is_installed_copy || asked(IN_PLACE) || folders.opened_in_place(&image)) {
        return None;
    }
    Some((Place { image, mounted, folders }, remove))
}

impl Place {
    pub fn size(&self) -> u64 {
        copy::size(&self.image).unwrap_or_default()
    }

    pub fn installed_version(&self) -> Option<String> {
        if !self.folders.image().is_file() {
            return None;
        }
        let menu = fs::read_to_string(&self.folders.menu).unwrap_or_default();
        Some(menu.lines().find_map(|line| line.strip_prefix(VERSION_KEY)).unwrap_or("0.0.0").to_owned())
    }

    pub fn install(&self, version: &str, tell: &mut dyn FnMut(Progress)) -> Result<(), Fault> {
        let (image, icon) = (self.folders.image(), self.folders.icon());
        let new = beside(&image);
        fs::create_dir_all(&self.folders.app)?;
        copy::clear(&new)?;
        copy::copy(&self.image, &new, tell)?;
        tell(Progress { percent: 99, part: Part::Finishing });
        self.finish(&new, &image, &icon).inspect_err(|_| {
            copy::clear(&new).ok();
        })?;
        write_whole(&self.folders.menu, menu_entry(&image, &icon, version).as_bytes())?;
        fs::remove_file(&self.folders.in_place).ok();
        Ok(())
    }

    fn finish(&self, new: &Path, image: &Path, icon: &Path) -> io::Result<()> {
        fs::set_permissions(new, fs::Permissions::from_mode(0o755))?;
        // The biggest icon it has. Menus draw it smaller themselves.
        write_whole(icon, &fs::read(self.mounted.join("usr/share/icons/hicolor/256x256@2/apps/Hark.png"))?)?;
        fs::rename(new, image)
    }

    pub fn remove(&self) -> Result<(), Fault> {
        // The menu entry goes last. Until then it's the way back to this window.
        for file in [
            self.folders.image(),
            beside(&self.folders.image()),
            self.folders.icon(),
            self.folders.menu.clone(),
        ] {
            copy::clear(&file)?;
        }
        // Stays if someone keeps something of their own in it.
        fs::remove_dir(&self.folders.app).ok();
        Ok(())
    }

    pub fn open(&self) -> Result<(), Fault> {
        start(&self.folders.image(), &[])
    }

    /// Turns this process into Hark, so it only comes back if that failed.
    pub fn open_in_place(&self) -> Fault {
        write_whole(&self.folders.in_place, self.image.as_os_str().as_encoded_bytes()).ok();
        fs::remove_dir_all(window_files()).ok();
        if let Ok(hark) = env::current_exe() {
            eprintln!("[SETUP] {}", Command::new(hark).arg(IN_PLACE).env_remove(NO_PLUGINS).exec());
        }
        Fault::NotOpened
    }
}

pub fn show_file(file: &Path) -> Result<(), Fault> {
    // The program that opens it can outlive this AppImage's files.
    let copied = env::temp_dir().join(format!("hark-setup-{}", std::process::id())).join("NDI terms.txt");
    write_whole(&copied, &fs::read(file)?)?;
    start(Path::new("xdg-open"), &[&copied])
}

/// Starts a program that keeps running after this one. It gets the variables
/// this computer had before the `AppImage` pointed them at its own libraries,
/// which would crash other programs.
fn start(program: &Path, args: &[&Path]) -> Result<(), Fault> {
    let mut command = Command::new(program);
    command.args(args).env_remove(NO_PLUGINS).process_group(0).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if let Some(home) = env::var_os("HOME") {
        command.current_dir(home);
    }
    if let Ok(mounted) = env::var("APPDIR") {
        for (name, value) in env::vars_os() {
            // One that isn't text can't be taken apart, and isn't the AppImage's.
            let Some(value) = value.to_str() else { continue };
            match without(value, &mounted) {
                Some(kept) if kept == value => {}
                Some(kept) => {
                    command.env(name, kept);
                }
                None => {
                    command.env_remove(name);
                }
            }
        }
    }
    command.spawn().map(drop).map_err(|_| Fault::NotOpened)
}

/// A variable's value without the folders inside `mounted`, or nothing when
/// that's all it was.
fn without(value: &str, mounted: &str) -> Option<String> {
    if !value.contains(mounted) {
        return Some(value.to_owned());
    }
    let kept: Vec<_> = value.split(':').filter(|part| !part.is_empty() && !part.contains(mounted)).collect();
    (!kept.is_empty()).then(|| kept.join(":"))
}

/// Where a file is written until it's whole.
fn beside(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(".new");
    name.into()
}

/// Writes beside the file and then puts it in place, so nothing ever reads half of it.
fn write_whole(file: &Path, contents: &[u8]) -> io::Result<()> {
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    let new = beside(file);
    fs::write(&new, contents)?;
    fs::rename(new, file)
}

/// The class matches the one Hark's windows have, so the dock knows them.
fn menu_entry(image: &Path, icon: &Path, version: &str) -> String {
    let (exec, icon) = (quoted(image), icon.display().to_string().replace('\\', "\\\\"));
    format!(
        "[Desktop Entry]
Type=Application
Name=Hark
Comment=Presentation software for church services
Exec={exec}
Icon={icon}
StartupWMClass=Hark
Categories=AudioVideo;Office;Presentation;
Terminal=false
Actions=remove;
{VERSION_KEY}{version}

[Desktop Action remove]
Name=Remove Hark
Exec={exec} {REMOVE}
"
    )
}

/// A path as the Exec line of a menu entry wants it: quoted once for the
/// command, then once more for the file.
fn quoted(path: &Path) -> String {
    let mut command = String::from("\"");
    for letter in path.display().to_string().chars() {
        match letter {
            '"' | '`' | '$' | '\\' => command.extend(['\\', letter]),
            '%' => command.push_str("%%"),
            _ => command.push(letter),
        }
    }
    command.push('"');
    command.replace('\\', "\\\\")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(dir: &Path) -> Place {
        let (image, mounted) = (dir.join("Hark_0.2.0_amd64.AppImage"), dir.join("mounted"));
        let icons = mounted.join("usr/share/icons/hicolor/256x256@2/apps");
        fs::create_dir_all(&icons).unwrap();
        fs::write(icons.join("Hark.png"), "icon").unwrap();
        fs::write(&image, "version two").unwrap();
        Place { image, mounted, folders: Folders::new(&dir.join("home"), None, None) }
    }

    #[test]
    fn installs_updates_and_removes() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        assert_eq!(place.installed_version(), None);

        // What a copy that was cut short leaves behind.
        fs::create_dir_all(&place.folders.app).unwrap();
        fs::write(beside(&place.folders.image()), "half").unwrap();
        write_whole(&place.folders.in_place, place.image.as_os_str().as_encoded_bytes()).unwrap();
        assert!(place.folders.opened_in_place(&place.image));

        place.install("0.1.0", &mut |_| ()).unwrap();
        assert_eq!(place.installed_version().as_deref(), Some("0.1.0"));
        assert!(!place.folders.opened_in_place(&place.image));
        let image = dir.path().join("home/.local/lib/hark/Hark.AppImage");
        assert_eq!(fs::read_to_string(&image).unwrap(), "version two");
        assert_eq!(fs::metadata(&image).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(fs::read_dir(&place.folders.app).unwrap().count(), 2);

        place.install("0.2.0", &mut |_| ()).unwrap();
        assert_eq!(place.installed_version().as_deref(), Some("0.2.0"));

        place.remove().unwrap();
        assert_eq!(place.installed_version(), None);
        assert!(!place.folders.menu.exists());
        assert!(!place.folders.app.exists());
        assert!(place.image.exists());
        place.remove().unwrap();
    }

    #[test]
    fn a_failed_update_keeps_the_hark_that_was_there() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        place.install("0.1.0", &mut |_| ()).unwrap();
        fs::remove_file(&place.image).unwrap();
        assert_eq!(place.install("0.2.0", &mut |_| ()), Err(Fault::NotSaved));
        assert_eq!(place.installed_version().as_deref(), Some("0.1.0"));
        assert_eq!(fs::read_to_string(place.folders.image()).unwrap(), "version two");
    }

    #[test]
    fn an_install_that_cant_save_the_icon_leaves_no_half_behind() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        fs::remove_dir_all(&place.mounted).unwrap();
        assert_eq!(place.install("0.2.0", &mut |_| ()), Err(Fault::NotSaved));
        assert_eq!(fs::read_dir(&place.folders.app).unwrap().count(), 0);
    }

    #[test]
    fn a_hark_that_cant_be_removed_stays_in_the_menu() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        place.install("0.1.0", &mut |_| ()).unwrap();
        fs::set_permissions(&place.folders.app, fs::Permissions::from_mode(0o555)).unwrap();
        let removed = place.remove();
        fs::set_permissions(&place.folders.app, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(removed, Err(Fault::NoFolder));
        assert_eq!(place.installed_version().as_deref(), Some("0.1.0"));
    }

    #[test]
    fn removing_leaves_other_files_in_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        place.install("0.1.0", &mut |_| ()).unwrap();
        fs::write(place.folders.app.join("notes.txt"), "mine").unwrap();
        place.remove().unwrap();
        assert!(place.folders.app.join("notes.txt").exists());
    }

    #[test]
    fn folders_follow_the_desktops_own_settings() {
        let folders = Folders::new(Path::new("/home/ama"), Some("/data".into()), Some("not/absolute".into()));
        assert_eq!(folders.menu, Path::new("/data/applications/Hark.desktop"));
        assert_eq!(folders.in_place, Path::new("/home/ama/.local/state/hark/opened-in-place"));
    }

    #[test]
    fn menu_entries_quote_odd_folder_names() {
        assert_eq!(quoted(Path::new("/home/ama/Hark")), "\"/home/ama/Hark\"");
        assert_eq!(quoted(Path::new("/a b/100%/$x")), "\"/a b/100%%/\\\\$x\"");
    }

    #[test]
    fn other_programs_dont_get_the_appimages_libraries() {
        let mounted = "/tmp/.mount_Hark";
        assert_eq!(without("/usr/bin:/bin", mounted).as_deref(), Some("/usr/bin:/bin"));
        assert_eq!(without("/tmp/.mount_Hark/usr/lib:/opt/lib:", mounted).as_deref(), Some("/opt/lib"));
        assert_eq!(without("/tmp/.mount_Hark/usr/lib/gtk", mounted), None);
    }
}
