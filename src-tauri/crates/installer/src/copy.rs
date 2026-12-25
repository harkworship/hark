//! Copying Hark, a megabyte at a time, so one huge file still shows progress.

use std::fs::{self, File};
use std::io::{self, ErrorKind, Read, Write};
use std::path::Path;

use serde::Serialize;

const CHUNK: usize = 1 << 20;
/// Written to the disk this often. Otherwise the numbers race to 99% and then
/// wait there while the computer catches up.
const SYNC_EVERY: usize = 32 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Fault {
    #[error("Hark is open")]
    StillOpen,
    #[error("the disk needs {megabytes} MB more")]
    NoRoom { megabytes: u64 },
    #[error("this account can't save there")]
    NoFolder,
    #[error("a file couldn't be saved")]
    NotSaved,
    #[error("it didn't open")]
    NotOpened,
}

impl From<io::Error> for Fault {
    fn from(error: io::Error) -> Self {
        eprintln!("[SETUP] {error}");
        match error.raw_os_error() {
            Some(libc::ENOSPC | libc::EDQUOT) => Self::NoRoom { megabytes: 1 },
            Some(libc::EACCES | libc::EPERM | libc::EROFS) => Self::NoFolder,
            _ => Self::NotSaved,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub percent: u8,
    pub part: Part,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Hark,
    Verses,
    Bibles,
    Finishing,
}

impl Part {
    fn of(file: &Path) -> Self {
        let within = |folder: &str| file.iter().any(|part| part == folder);
        if within("models") || within("embeddings") {
            Self::Verses
        } else if within("hark.db") {
            Self::Bibles
        } else {
            Self::Hark
        }
    }
}

/// As Finder and Linux file managers count them, rounded up.
pub fn megabytes(bytes: u64) -> u64 {
    bytes.div_ceil(1_000_000)
}

/// Every byte of a file or folder. Links count as nothing.
pub fn size(path: &Path) -> io::Result<u64> {
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() {
        return Ok(if meta.is_file() { meta.len() } else { 0 });
    }
    fs::read_dir(path)?.map(|entry| size(&entry?.path())).sum()
}

/// Deletes a file, a link or a folder with all that's in it. Nothing there is fine.
pub fn clear(path: &Path) -> io::Result<()> {
    let done = match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) => Err(error),
    };
    match done {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Copies a file or folder to `to`, which mustn't exist. When it can't, it
/// takes away what it had copied.
pub fn copy(from: &Path, to: &Path, tell: &mut dyn FnMut(Progress)) -> Result<(), Fault> {
    let total = size(from)?;
    let mut copier = Copier { buffer: vec![0; CHUNK], done: 0, total, tell };
    copier.put(from, to).map_err(|error| {
        let missing = total.saturating_sub(copier.done);
        clear(to).ok();
        match Fault::from(error) {
            Fault::NoRoom { .. } => Fault::NoRoom { megabytes: megabytes(missing).max(1) },
            other => other,
        }
    })
}

struct Copier<'a> {
    buffer: Vec<u8>,
    done: u64,
    total: u64,
    tell: &'a mut dyn FnMut(Progress),
}

impl Copier<'_> {
    fn put(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        let meta = from.symlink_metadata()?;
        if meta.is_symlink() {
            return std::os::unix::fs::symlink(fs::read_link(from)?, to);
        }
        if meta.is_dir() {
            fs::create_dir(to)?;
            for entry in fs::read_dir(from)? {
                let entry = entry?;
                self.put(&entry.path(), &to.join(entry.file_name()))?;
            }
        } else {
            self.put_file(from, to)?;
        }
        // Last, because a folder nobody may write to couldn't be filled.
        fs::set_permissions(to, meta.permissions())
    }

    /// By hand rather than `fs::copy`, which says nothing until a file is done
    /// and, on a Mac, also copies the mark that makes it ask about downloads.
    fn put_file(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        let part = Part::of(from);
        let (mut source, mut target) = (File::open(from)?, File::create_new(to)?);
        let mut unsynced = 0;
        loop {
            let read = match source.read(&mut self.buffer) {
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                read => read?,
            };
            if read == 0 {
                return target.sync_data();
            }
            target.write_all(&self.buffer[..read])?;
            unsynced += read;
            if unsynced >= SYNC_EVERY {
                target.sync_data()?;
                unsynced = 0;
            }
            self.done += read as u64;
            let percent = (self.done * 100 / self.total.max(1)).min(99);
            (self.tell)(Progress { percent: u8::try_from(percent).unwrap_or(99), part });
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{symlink, PermissionsExt};

    use super::*;

    #[test]
    fn copies_a_bundle_with_its_links_and_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("Hark.app"), dir.path().join("new"));
        fs::create_dir_all(from.join("models/embedding")).unwrap();
        fs::write(from.join("models/embedding/big"), vec![7; 3 * CHUNK + 5]).unwrap();
        fs::write(from.join("Hark"), "program").unwrap();
        fs::write(from.join("empty"), "").unwrap();
        fs::set_permissions(from.join("Hark"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(from.join("models"), fs::Permissions::from_mode(0o555)).unwrap();
        symlink("Hark", from.join("link")).unwrap();

        let mut said = Vec::new();
        copy(&from, &to, &mut |now| said.push(now)).unwrap();

        assert_eq!(size(&to).unwrap(), size(&from).unwrap());
        assert_eq!(fs::read(to.join("models/embedding/big")).unwrap(), vec![7; 3 * CHUNK + 5]);
        assert_eq!(fs::read_link(to.join("link")).unwrap(), Path::new("Hark"));
        assert_eq!(fs::metadata(to.join("Hark")).unwrap().permissions().mode() & 0o777, 0o755);
        assert!(to.join("empty").is_file());
        assert!(said.windows(2).all(|two| two[0].percent <= two[1].percent));
        assert_eq!(said.last().unwrap().percent, 99);
        assert!(said.iter().any(|now| now.part == Part::Verses));

        for made in [&from, &to] {
            fs::set_permissions(made.join("models"), fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn a_copy_that_fails_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("from"), dir.path().join("to"));
        fs::create_dir(&from).unwrap();
        fs::write(from.join("a"), "a").unwrap();
        let unreadable = from.join("b");
        fs::write(&unreadable, "b").unwrap();
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();
        if File::open(&unreadable).is_ok() {
            return; // root reads anything
        }
        assert_eq!(copy(&from, &to, &mut |_| ()), Err(Fault::NoFolder));
        assert!(!to.exists());
    }

    /// Linux has a file that is always full.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_full_disk_says_so() {
        let error = File::options().write(true).open("/dev/full").unwrap().write_all(b"x").unwrap_err();
        assert!(matches!(Fault::from(error), Fault::NoRoom { .. }));
    }
}
