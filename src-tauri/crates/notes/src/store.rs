//! Where the Hark Cloud sign-in lives on disk.
//!
//! This is a plain file in the app's data folder, readable only by the user
//! on unix, not the operating system keyring. That is deliberate. A keyring
//! needs a running secret service on Linux, which many church computers
//! don't have, and it adds a dependency per platform. The file is no weaker
//! than the settings file next to it that holds the Deepgram key.

use std::fmt;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

const SESSION_FILE: &str = "session.json";
const INSTALL_FILE: &str = "install-id";

#[derive(thiserror::Error, Debug)]
pub enum StoreError {
    #[error("could not write {what}: {source}")]
    Io {
        what: &'static str,
        #[source]
        source: io::Error,
    },
    #[error("could not encode the session: {0}")]
    Encode(#[from] serde_json::Error),
}

/// A signed-in account on this computer.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Session {
    pub access_token: String,
    pub refresh_token: String,
    /// When the access token stops working, in seconds since the epoch.
    pub expires_at: u64,
    /// Shown in Settings before the first account call of a run.
    #[serde(default)]
    pub email: Option<String>,
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("expires_at", &self.expires_at)
            .field("email", &self.email)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone)]
pub struct TokenStore {
    dir: PathBuf,
}

impl TokenStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// The saved session. A missing or unreadable file means signed out.
    pub fn load(&self) -> Option<Session> {
        let text = match fs::read_to_string(self.dir.join(SESSION_FILE)) {
            Ok(t) => t,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return None,
            Err(e) => {
                log::warn!("could not read the Hark Cloud session: {e}");
                return None;
            }
        };
        match serde_json::from_str(&text) {
            Ok(s) => Some(s),
            Err(e) => {
                log::warn!("the Hark Cloud session file is damaged, signing out: {e}");
                None
            }
        }
    }

    /// Write to a temporary file, then rename over the old one, so a crash
    /// leaves either the whole old session or the whole new one.
    pub fn save(&self, session: &Session) -> Result<(), StoreError> {
        let json = serde_json::to_vec(session)?;
        write_private(&self.dir, SESSION_FILE, &json)
    }

    pub fn clear(&self) -> Result<(), StoreError> {
        match fs::remove_file(self.dir.join(SESSION_FILE)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(source) => Err(StoreError::Io {
                what: "the session file",
                source,
            }),
        }
    }

    /// Made once and kept, including across sign-outs. The server counts the
    /// free minutes per install, so a new id each time would defeat that.
    pub fn install_id(&self) -> Result<Uuid, StoreError> {
        if let Ok(text) = fs::read_to_string(self.dir.join(INSTALL_FILE)) {
            if let Ok(id) = text.trim().parse() {
                return Ok(id);
            }
        }
        let id = Uuid::new_v4();
        write_private(&self.dir, INSTALL_FILE, id.to_string().as_bytes())?;
        Ok(id)
    }
}

fn write_private(dir: &Path, name: &'static str, bytes: &[u8]) -> Result<(), StoreError> {
    let io_err = |source| StoreError::Io { what: name, source };
    fs::create_dir_all(dir).map_err(io_err)?;
    let tmp = dir.join(format!("{name}.tmp"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp).map_err(io_err)?;
    file.write_all(bytes).map_err(io_err)?;
    file.sync_all().map_err(io_err)?;
    drop(file);
    fs::rename(&tmp, dir.join(name)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        io_err(e)
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A folder under the system temp dir, removed when dropped.
    pub struct TempDir(pub PathBuf);

    impl TempDir {
        pub fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("hark-notes-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn session() -> Session {
        Session {
            access_token: "a1".into(),
            refresh_token: "r1".into(),
            expires_at: 1_800_000_000,
            email: Some("ama@example.com".into()),
        }
    }

    #[test]
    fn a_saved_session_reads_back() {
        let dir = TempDir::new();
        let store = TokenStore::new(&dir.0);
        assert!(store.load().is_none());
        store.save(&session()).unwrap();
        assert_eq!(store.load(), Some(session()));
    }

    #[test]
    fn saving_again_replaces_and_leaves_no_temporary_file() {
        let dir = TempDir::new();
        let store = TokenStore::new(&dir.0);
        store.save(&session()).unwrap();
        let mut next = session();
        next.refresh_token = "r2".into();
        store.save(&next).unwrap();
        assert_eq!(store.load().unwrap().refresh_token, "r2");
        let names: Vec<_> = fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, vec![SESSION_FILE.to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn the_files_are_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new();
        let store = TokenStore::new(&dir.0);
        store.save(&session()).unwrap();
        store.install_id().unwrap();
        for name in [SESSION_FILE, INSTALL_FILE] {
            let mode = fs::metadata(dir.0.join(name)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "{name}");
        }
    }

    #[test]
    fn clear_removes_the_session_and_keeps_the_install_id() {
        let dir = TempDir::new();
        let store = TokenStore::new(&dir.0);
        store.save(&session()).unwrap();
        let id = store.install_id().unwrap();
        store.clear().unwrap();
        store.clear().unwrap();
        assert!(store.load().is_none());
        assert_eq!(store.install_id().unwrap(), id);
    }

    #[test]
    fn the_install_id_is_made_once() {
        let dir = TempDir::new();
        let a = TokenStore::new(&dir.0).install_id().unwrap();
        let b = TokenStore::new(&dir.0).install_id().unwrap();
        assert_eq!(a, b);

        fs::write(dir.0.join(INSTALL_FILE), "damaged").unwrap();
        let made_again = TokenStore::new(&dir.0).install_id().unwrap();
        assert_ne!(made_again, a);
        assert_eq!(TokenStore::new(&dir.0).install_id().unwrap(), made_again);
    }

    #[test]
    fn a_damaged_file_counts_as_signed_out() {
        let dir = TempDir::new();
        for text in ["{not json", "", "{}", r#"{"access_token":"a1"}"#] {
            fs::write(dir.0.join(SESSION_FILE), text).unwrap();
            assert!(TokenStore::new(&dir.0).load().is_none(), "{text}");
        }
    }

    #[test]
    fn debug_leaves_tokens_out() {
        let shown = format!("{:?}", session());
        assert!(!shown.contains("a1") && !shown.contains("r1"));
    }
}
