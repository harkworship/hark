//! Small file helpers shared by the deck store, the media store and the container.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::error::{DeckError, Result};

/// `<path>.tmp`, next to the file it will replace.
pub(crate) fn tmp_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    path.with_file_name(name)
}

/// Write `bytes` to `path` through `tmp`: write, fsync, rename. A crash or a
/// failed write leaves the old file as it was.
fn replace_via(path: &Path, tmp: &Path, bytes: &[u8]) -> io::Result<()> {
    let result = (|| {
        let mut file = File::create(tmp)?;
        file.write_all(bytes)?;
        sync_file(&file)?;
        drop(file);
        rename_over(tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    } else {
        sync_dir(path.parent());
    }
    result
}

/// Write a file of the operator's own, in a folder that's already there. A full disk or
/// a pulled-out stick leaves the last good one as it was.
pub fn replace_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    replace_via(path, &tmp_path(path), bytes)
}

/// `replace_via` for Hark's own files, whose folder it makes when it's not there.
pub(crate) fn write_atomic_via(path: &Path, tmp: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| DeckError::io("create a folder", e))?;
    }
    replace_via(path, tmp, bytes).map_err(|e| DeckError::io(format!("save {}", path.display()), e))
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    write_atomic_via(path, &tmp_path(path), bytes)
}

/// Wait until what was written has reached the drive, so one that is full or gone is
/// noticed while the old file is still there.
pub(crate) fn sync_file(file: &File) -> io::Result<()> {
    file.sync_all().or_else(|e| {
        if cant_sync(&e) {
            sync_plainly(file)
        } else {
            Err(e)
        }
    })
}

/// Give a file that is whole its name, once it has reached the drive. A power cut just after
/// would otherwise leave the name on an empty file.
pub fn name_when_stored(part: &Path, path: &Path) -> io::Result<()> {
    // Windows only does this for a file that can be written, which a copy of a read-only one can't.
    match File::options().read(true).write(cfg!(windows)).open(part) {
        Ok(file) => sync_file(&file)?,
        Err(e) if cfg!(windows) && e.kind() == io::ErrorKind::PermissionDenied => {}
        Err(e) => return Err(e),
    }
    fs::rename(part, path)?;
    sync_dir(path.parent());
    Ok(())
}

/// The drive has no such request, which says nothing about the file. On a Mac no
/// shared folder on the network has it: Rust asks there for the drive's own cache
/// to be emptied too.
fn cant_sync(e: &io::Error) -> bool {
    // ENOTSUP and EOPNOTSUPP.
    #[cfg(target_os = "macos")]
    const REFUSED: &[i32] = &[45, 102];
    // Invalid function and not supported, from drives another program makes up.
    #[cfg(windows)]
    const REFUSED: &[i32] = &[1, 50];
    #[cfg(not(any(target_os = "macos", windows)))]
    const REFUSED: &[i32] = &[95];
    e.kind() == io::ErrorKind::Unsupported || e.raw_os_error().is_some_and(|n| REFUSED.contains(&n))
}

/// The sync a shared folder does have, which sends the file to the other computer.
#[cfg(target_os = "macos")]
fn sync_plainly(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: `file` keeps its descriptor open for the whole call.
    if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
        return Ok(());
    }
    let e = io::Error::last_os_error();
    if cant_sync(&e) {
        Ok(())
    } else {
        Err(e)
    }
}

#[cfg(not(target_os = "macos"))]
#[expect(clippy::unnecessary_wraps, reason = "a Mac's can fail")]
fn sync_plainly(_file: &File) -> io::Result<()> {
    Ok(())
}

/// Put `tmp` in the place of `path`. Windows says only "access denied" when another
/// program has the old file open. Hark has just written `tmp` in that folder, so it's
/// not the folder that is closed to it, and the operator hears what to close.
pub(crate) fn rename_over(tmp: &Path, path: &Path) -> io::Result<()> {
    fs::rename(tmp, path).map_err(|e| {
        let held = cfg!(windows)
            && e.raw_os_error() == Some(5)
            && fs::metadata(path).is_ok_and(|m| m.is_file() && !m.permissions().readonly());
        if held {
            io::Error::from_raw_os_error(32)
        } else {
            e
        }
    })
}

/// Flush the folder entry so the rename survives a power cut. Not possible on Windows.
pub(crate) fn sync_dir(dir: Option<&Path>) {
    #[cfg(unix)]
    if let Some(dir) = dir {
        if let Ok(f) = File::open(dir) {
            let _ = f.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = dir;
}

pub(crate) fn hex16(digest: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut s = String::with_capacity(16);
    for b in digest.iter().take(8) {
        let _ = write!(s, "{b:02x}");
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drive_that_cannot_sync_is_no_failed_save_but_a_full_or_broken_one_is() {
        #[cfg(target_os = "macos")]
        let refused = [45, 102];
        #[cfg(windows)]
        let refused = [1, 50];
        #[cfg(not(any(target_os = "macos", windows)))]
        let refused = [95];
        for code in refused {
            assert!(
                cant_sync(&io::Error::from_raw_os_error(code)),
                "code {code}"
            );
        }
        // EIO and ENOSPC, or "access denied" and "disk full" on Windows.
        for code in if cfg!(windows) { [5, 112] } else { [5, 28] } {
            assert!(
                !cant_sync(&io::Error::from_raw_os_error(code)),
                "code {code}"
            );
        }
    }

    #[test]
    fn the_sync_a_shared_folder_has_works_on_any_file() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = File::create(dir.path().join("a")).unwrap();
        file.write_all(b"words").unwrap();
        sync_plainly(&file).unwrap();
    }

    #[test]
    fn a_file_with_no_folder_to_go_to_keeps_its_own_fault() {
        let dir = tempfile::tempdir().unwrap();
        let tmp = dir.path().join("a.tmp");
        fs::write(&tmp, b"new").unwrap();
        let e = rename_over(&tmp, &dir.path().join("gone").join("a")).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::NotFound);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_open_in_another_program_is_said_to_be_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("talk.harkpres");
        fs::write(&path, b"old").unwrap();
        // Others may read and write it, but not replace it.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&path)
            .unwrap();
        let e = replace_file(&path, b"new").unwrap_err();
        assert!(crate::open_elsewhere(&e), "{e:?}");
        drop(held);
        replace_file(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[test]
    fn a_read_only_file_is_not_said_to_be_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("talk.harkpres");
        fs::write(&path, b"old").unwrap();
        let open = fs::metadata(&path).unwrap().permissions();
        let mut closed = open.clone();
        closed.set_readonly(true);
        fs::set_permissions(&path, closed).unwrap();
        // Newer Windows replaces a read-only file; one that won't mustn't blame a program.
        if let Err(e) = replace_file(&path, b"new") {
            assert!(!crate::open_elsewhere(&e), "{e:?}");
        }
        let _ = fs::set_permissions(&path, open);
    }
}
