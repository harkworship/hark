//! Mac: `Hark.app`, copied from its disk image into Applications.

use std::env;
use std::ffi::CString;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;

use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{class, msg_send, sel};

use crate::copy::{self, Fault, Part, Progress};

/// A disk image is only there until it's ejected.
pub const RUNS_IN_PLACE: bool = false;
const APP: &str = "Hark.app";

/// The Hark in the disk image, and the folders it can go in, best first.
pub struct Place {
    app: PathBuf,
    folders: [PathBuf; 2],
}

pub fn opened_to_install() -> Option<(Place, bool)> {
    let app = env::current_exe().ok()?.ancestors().find(|path| path.extension().is_some_and(|ext| ext == "app"))?.to_owned();
    // A Hark on an external drive is meant to run from there. A disk image, and
    // the place macOS runs a fresh download from, can't be written to.
    if !read_only(&app) {
        return None;
    }
    let home = PathBuf::from(env::var_os("HOME")?);
    Some((Place { app, folders: ["/Applications".into(), home.join("Applications")] }, false))
}

/// Keeps Cmd+Q, Quit in the Dock and logging out from stopping a copy
/// half-way. They end a Mac program without closing its window first, and
/// Tauri has no say in it, so this answers macOS itself. Call it on the main
/// thread, once Tauri has started.
pub fn ask_before_quitting() {
    extern "C-unwind" fn may_quit(_: &AnyObject, _: Sel, _: &AnyObject) -> usize {
        // NSTerminateCancel is 0 and NSTerminateNow is 1.
        usize::from(!crate::BUSY.load(Ordering::Relaxed))
    }
    // SAFETY: the function takes and returns what applicationShouldTerminate:
    // does ("Q@:@"), and the class lives as long as the program.
    unsafe {
        let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![app, delegate];
        let Some(delegate) = delegate.as_ref() else { return };
        let answer: extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> usize = may_quit;
        class_addMethod(
            std::ptr::from_ref::<AnyClass>(delegate.class()).cast_mut(),
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> usize, Imp>(answer),
            c"Q@:@".as_ptr(),
        );
    }
}

fn read_only(path: &Path) -> bool {
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else { return false };
    let mut volume = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: `path` ends in a nul, and `volume` is only read once statfs says it filled it in.
    unsafe {
        libc::statfs(path.as_ptr(), volume.as_mut_ptr()) == 0
            && volume.assume_init().f_flags & libc::MNT_RDONLY.unsigned_abs() != 0
    }
}

impl Place {
    fn installed(&self) -> Option<PathBuf> {
        self.folders.iter().map(|folder| folder.join(APP)).find(|app| app.is_dir())
    }

    pub fn size(&self) -> u64 {
        copy::size(&self.app).unwrap_or_default()
    }

    pub fn installed_version(&self) -> Option<String> {
        let plist = self.installed()?.join("Contents/Info.plist");
        let version = Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
            .arg(plist)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .and_then(|output| String::from_utf8(output.stdout).ok());
        Some(version.map_or_else(|| "0.0.0".to_owned(), |version| version.trim().to_owned()))
    }

    pub fn install(&self, _version: &str, tell: &mut dyn FnMut(Progress)) -> Result<(), Fault> {
        if let Some(folder) = self.installed().as_deref().and_then(Path::parent) {
            return self.install_in(folder, tell);
        }
        let [everyone, own] = &self.folders;
        match self.install_in(everyone, tell) {
            // An account that isn't an administrator's has its own Applications.
            Err(Fault::NoFolder) => {
                fs::create_dir_all(own)?;
                self.install_in(own, tell)
            }
            done => done,
        }
    }

    /// Copies beside the Hark that's there, and only then swaps them.
    fn install_in(&self, folder: &Path, tell: &mut dyn FnMut(Progress)) -> Result<(), Fault> {
        let (app, new, old) = (folder.join(APP), folder.join(".Hark-new"), folder.join(".Hark-old"));
        copy::clear(&new)?;
        copy::copy(&self.app, &new, tell)?;
        tell(Progress { percent: 99, part: Part::Finishing });
        let swapped = copy::clear(&old).and_then(|()| {
            if !app.exists() {
                return fs::rename(&new, &app);
            }
            fs::rename(&app, &old)?;
            fs::rename(&new, &app).inspect_err(|_| {
                fs::rename(&old, &app).ok();
            })
        });
        if let Err(error) = swapped {
            copy::clear(&new).ok();
            return Err(error.into());
        }
        copy::clear(&old).ok();
        Ok(())
    }

    #[expect(clippy::unused_self, reason = "Linux can remove Hark, and both are called the same way")]
    pub fn remove(&self) -> Result<(), Fault> {
        Err(Fault::NotSaved)
    }

    pub fn open(&self) -> Result<(), Fault> {
        // -n, or macOS brings this window forward, because it's a Hark too.
        launch(Command::new("/usr/bin/open").arg("-n").arg(self.installed().ok_or(Fault::NotOpened)?))
    }

    #[expect(clippy::unused_self, reason = "Linux can open Hark in place, and both are called the same way")]
    pub fn open_in_place(&self) -> Fault {
        Fault::NotOpened
    }
}

pub fn show_file(file: &Path) -> Result<(), Fault> {
    launch(Command::new("/usr/bin/open").arg(file))
}

fn launch(open: &mut Command) -> Result<(), Fault> {
    let opened = open.status().is_ok_and(|status| status.success());
    if opened { Ok(()) } else { Err(Fault::NotOpened) }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn bundle(app: &Path, version: &str) {
        fs::create_dir_all(app.join("Contents")).unwrap();
        fs::write(
            app.join("Contents/Info.plist"),
            format!("<plist version=\"1.0\"><dict><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"),
        )
        .unwrap();
    }

    fn place(dir: &Path) -> Place {
        bundle(&dir.join("image/Hark.app"), "0.2.0");
        let folders = [dir.join("Applications"), dir.join("home/Applications")];
        fs::create_dir(&folders[0]).unwrap();
        Place { app: dir.join("image/Hark.app"), folders }
    }

    #[test]
    fn replaces_the_hark_that_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        assert_eq!(place.installed_version(), None);
        bundle(&place.folders[0].join(APP), "0.1.0");
        fs::write(place.folders[0].join(APP).join("gone in 0.2.0"), "").unwrap();
        fs::create_dir(place.folders[0].join(".Hark-new")).unwrap();
        assert_eq!(place.installed_version().as_deref(), Some("0.1.0"));

        place.install("0.2.0", &mut |_| ()).unwrap();
        assert_eq!(place.installed_version().as_deref(), Some("0.2.0"));
        assert!(!place.folders[0].join(APP).join("gone in 0.2.0").exists());
        assert_eq!(fs::read_dir(&place.folders[0]).unwrap().count(), 1);
    }

    #[test]
    fn an_account_without_admin_rights_gets_its_own_applications() {
        let dir = tempfile::tempdir().unwrap();
        let place = place(dir.path());
        fs::set_permissions(&place.folders[0], fs::Permissions::from_mode(0o555)).unwrap();
        place.install("0.2.0", &mut |_| ()).unwrap();
        assert_eq!(place.installed(), Some(place.folders[1].join(APP)));
        fs::set_permissions(&place.folders[0], fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn only_a_volume_nobody_can_write_to_is_a_disk_image() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!read_only(dir.path()));
        assert!(read_only(Path::new("/System/Applications")));
    }
}
