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
        file.sync_all()?;
        drop(file);
        fs::rename(tmp, path)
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
