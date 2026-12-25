//! The shared media store: `deck-media/<hash>.<ext>`, named by the first 16 hex
//! characters of the SHA-256 of the bytes.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
use sha2::{Digest, Sha256};

use crate::container::IMAGE_EXTS;
use crate::error::{DeckError, Result};
use crate::fsx::{hex16, sync_file, write_atomic_via};
use crate::pixels::too_many_pixels;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// The folder deck pictures live in, under the app's data folder. It is not
/// `media/`, which holds the media library's files under their own names.
pub const MEDIA_FOLDER: &str = "deck-media";

pub fn media_dir(root: &Path) -> PathBuf {
    root.join(MEDIA_FOLDER)
}

/// A temp name no other writer shares, so two threads storing the same bytes never collide.
pub(crate) fn unique_tmp(dest: &Path) -> PathBuf {
    let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}-{n}.tmp", std::process::id()));
    dest.with_file_name(name)
}

pub(crate) fn clean_ext(ext: &str) -> Result<String> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let ok = !ext.is_empty()
        && ext.len() <= 5
        && ext.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    if ok {
        Ok(ext)
    } else {
        Err(DeckError::BadMedia(ext))
    }
}

pub fn hash_bytes(bytes: &[u8]) -> String {
    hex16(&Sha256::digest(bytes))
}

/// The picture types a media library file can be stored from.
const PICTURE_EXTS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"];

/// Store a picture from the media library folder `library` and return its ref.
/// `name` is a bare file name, so nothing outside that folder can be read.
pub fn put_library_picture(root: &Path, library: &Path, name: &str) -> Result<String> {
    let bad = || DeckError::BadMedia(name.to_string());
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err(bad());
    }
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).ok_or_else(bad)?;
    let ext = clean_ext(ext)?;
    if !PICTURE_EXTS.contains(&ext.as_str()) {
        return Err(bad());
    }
    let path = library.join(name);
    let bytes = fs::read(&path).map_err(|e| DeckError::io(format!("read {}", path.display()), e))?;
    put_media(root, &bytes, &ext)
}

/// The file is there with all its bytes. One a crash cut short is written again.
fn is_whole(path: &Path, len: u64) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == len)
}

/// Store `bytes` and return their ref, `deck-media/<hash>.<ext>`. A file that is
/// already there is left alone.
pub fn put_media(root: &Path, bytes: &[u8], ext: &str) -> Result<String> {
    let ext = clean_ext(ext)?;
    let name = format!("{}.{ext}", hash_bytes(bytes));
    let dest = media_dir(root).join(&name);
    if !is_whole(&dest, bytes.len() as u64) {
        write_atomic_via(&dest, &unique_tmp(&dest), bytes)?;
    }
    Ok(format!("{MEDIA_FOLDER}/{name}"))
}

/// How a file [`put_stream`] is still copying starts, before its name is known.
pub(crate) const INCOMING: &str = "incoming.";

/// What [`put_stream`] made of a file.
pub(crate) struct Streamed {
    /// Its name in the folder, which it has even when it wasn't kept.
    pub(crate) name: String,
    pub(crate) bytes: u64,
    pub(crate) kept: bool,
}

/// Copy `reader` into `dir` as `<hash>.<ext>`, named by the SHA-256 of what
/// came out, without holding the bytes in memory. It stops with an error as
/// soon as more than `max` bytes arrive, whatever the file's header claimed.
/// `head_ok` sees the first bytes and can refuse the file before anything is
/// written. A picture with more pixels than Hark draws isn't kept, unless it is
/// there already.
pub(crate) fn put_stream(
    dir: &Path,
    reader: &mut dyn Read,
    ext: &str,
    max: u64,
    head_ok: &dyn Fn(&[u8]) -> bool,
) -> Result<Streamed> {
    use std::io::Write;
    let ext = clean_ext(ext)?;
    let mut head = Vec::with_capacity(4);
    (&mut *reader)
        .take(4)
        .read_to_end(&mut head)
        .map_err(DeckError::read)?;
    if !head_ok(&head) {
        return Err(DeckError::BadFile("a file inside it is not what it says".into()));
    }
    fs::create_dir_all(dir).map_err(|e| DeckError::io("create a folder", e))?;
    let tmp = unique_tmp(&dir.join(format!("{INCOMING}{ext}")));
    let copied = (|| -> Result<(String, u64)> {
        let mut out = fs::File::create(&tmp).map_err(|e| DeckError::io("write a picture", e))?;
        let mut hasher = Sha256::new();
        let mut count = head.len() as u64;
        hasher.update(&head);
        out.write_all(&head).map_err(|e| DeckError::io("write a picture", e))?;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = reader.read(&mut buf).map_err(DeckError::read)?;
            if n == 0 {
                break;
            }
            count += n as u64;
            if count > max {
                return Err(DeckError::BadFile("a file inside it is bigger than it says".into()));
            }
            hasher.update(&buf[..n]);
            out.write_all(&buf[..n]).map_err(|e| DeckError::io("write a picture", e))?;
        }
        sync_file(&out).map_err(|e| DeckError::io("write a picture", e))?;
        Ok((format!("{}.{ext}", hex16(&hasher.finalize())), count))
    })();
    match copied {
        Ok((name, count)) => {
            let dest = dir.join(&name);
            let there = is_whole(&dest, count);
            let kept = there || !(IMAGE_EXTS.contains(&ext.as_str()) && too_many_pixels(&tmp));
            if there || !kept {
                let _ = fs::remove_file(&tmp);
            } else if let Err(e) = fs::rename(&tmp, &dest) {
                let _ = fs::remove_file(&tmp);
                return Err(DeckError::io("write a picture", e));
            }
            Ok(Streamed { name, bytes: count, kept })
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

fn ext_for_mime(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/tiff" => "tiff",
        "image/avif" => "avif",
        "image/svg+xml" => "svg",
        _ => return None,
    })
}

pub(crate) fn percent_decode(text: &str) -> Vec<u8> {
    let b = text.as_bytes();
    let hex = |c: u8| char::from(c).to_digit(16);
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(hi), Some(lo)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(u8::try_from(hi * 16 + lo).unwrap_or(b'?'));
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

/// Split a `data:` URL into its file extension and bytes. Handles base64 and
/// percent-encoded bodies.
pub fn parse_data_url(url: &str) -> Result<(&'static str, Vec<u8>)> {
    let bad = || DeckError::BadMedia("not a data URL".into());
    let rest = url.strip_prefix("data:").ok_or_else(bad)?;
    let (head, body) = rest.split_once(',').ok_or_else(bad)?;
    let mut parts = head.split(';');
    let mime = parts.next().unwrap_or_default().trim().to_ascii_lowercase();
    let is_base64 = parts.any(|p| p.eq_ignore_ascii_case("base64"));
    let ext = ext_for_mime(&mime).ok_or_else(|| DeckError::BadMedia(mime.clone()))?;
    let bytes = if is_base64 {
        let cleaned: String = body.chars().filter(|c| !c.is_whitespace()).collect();
        base64::engine::general_purpose::STANDARD
            .decode(cleaned.as_bytes())
            .map_err(|_| DeckError::BadMedia(format!("{mime} data is damaged")))?
    } else {
        percent_decode(body)
    };
    Ok((ext, bytes))
}

/// Store the picture or video inside a data URL.
pub fn put_data_url(root: &Path, url: &str) -> Result<String> {
    let (ext, bytes) = parse_data_url(url)?;
    put_media(root, &bytes, ext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_a_library_picture_and_nothing_outside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("media");
        fs::create_dir_all(&library).unwrap();
        fs::write(library.join("Sunrise 2.JPG"), b"jpeg bytes").unwrap();
        fs::write(dir.path().join("secret.png"), b"x").unwrap();
        fs::write(library.join("clip.mp4"), b"x").unwrap();

        let r = put_library_picture(dir.path(), &library, "Sunrise 2.JPG").unwrap();
        assert_eq!(r, format!("deck-media/{}.jpg", hash_bytes(b"jpeg bytes")));
        assert_eq!(fs::read(dir.path().join(&r)).unwrap(), b"jpeg bytes");

        for name in ["../secret.png", "..\\secret.png", "sub/x.png", "", ".hidden.png", "clip.mp4", "none", "C:x.png"] {
            assert!(put_library_picture(dir.path(), &library, name).is_err(), "{name}");
        }
        assert!(put_library_picture(dir.path(), &library, "gone.png").is_err());
    }

    /// A picture stored under a type that decks don't carry would show here and be
    /// missing from the deck once it's shared.
    #[test]
    fn every_kind_of_picture_is_stored_and_can_go_in_a_shared_deck() {
        let dir = tempfile::tempdir().unwrap();
        let carried = |stored: &str, ext: &str| {
            let name = stored.strip_prefix("deck-media/").unwrap();
            assert_eq!(crate::container::stored_ext(name), Some(ext), "{stored}");
            assert!(crate::container::is_media_ext(ext), "{ext}");
        };
        for ext in ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"] {
            fs::write(dir.path().join(format!("a.{ext}")), ext).unwrap();
            carried(&put_library_picture(dir.path(), dir.path(), &format!("a.{ext}")).unwrap(), ext);
        }
        for (mime, ext) in [
            ("image/png", "png"),
            ("image/jpeg", "jpg"),
            ("image/jpg", "jpg"),
            ("image/gif", "gif"),
            ("image/webp", "webp"),
            ("image/bmp", "bmp"),
            ("image/tiff", "tiff"),
            ("image/avif", "avif"),
            ("image/svg+xml", "svg"),
            ("IMAGE/PNG", "png"),
        ] {
            carried(&put_data_url(dir.path(), &format!("data:{mime};base64,aGk=")).unwrap(), ext);
        }
    }

    #[test]
    fn parses_base64_and_percent_urls() {
        let (ext, bytes) = parse_data_url("data:image/png;base64,aGk=").unwrap();
        assert_eq!((ext, bytes.as_slice()), ("png", b"hi".as_slice()));
        let (ext, bytes) = parse_data_url("data:image/svg+xml;utf8,%3Csvg%3E").unwrap();
        assert_eq!((ext, bytes.as_slice()), ("svg", b"<svg>".as_slice()));
        assert!(parse_data_url("data:text/html;base64,aGk=").is_err());
        assert!(parse_data_url("https://x/y.png").is_err());
        assert!(parse_data_url("data:image/png;base64,***").is_err());
    }

    #[test]
    fn put_media_dedupes_and_names_by_hash() {
        let dir = tempfile::tempdir().unwrap();
        let a = put_media(dir.path(), b"same bytes", "PNG").unwrap();
        let b = put_media(dir.path(), b"same bytes", "png").unwrap();
        assert_eq!(a, b);
        assert!(a.starts_with("deck-media/") && std::path::Path::new(&a).extension().is_some_and(|e| e == "png") && a.len() == "deck-media/".len() + 16 + 4);
        let c = put_media(dir.path(), b"other", "png").unwrap();
        assert_ne!(a, c);
        let count = fs::read_dir(media_dir(dir.path())).unwrap().count();
        assert_eq!(count, 2);
        for ext in ["../etc", "", "p g", "picture"] {
            assert!(put_media(dir.path(), b"x", ext).is_err(), "{ext:?}");
        }
    }

    #[test]
    fn two_writers_of_one_file_never_share_a_temporary_name() {
        let dest = Path::new("deck-media").join("a.png");
        let (one, other) = (unique_tmp(&dest), unique_tmp(&dest));
        assert!(one != other && one != dest && other != dest, "{one:?} and {other:?}");
        assert_eq!(one.parent(), dest.parent());
    }

    #[test]
    fn a_picture_cut_short_on_the_disk_is_written_again() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let media_ref = put_media(root, b"a whole picture", "png").unwrap();
        let path = root.join(&media_ref);

        fs::write(&path, b"a wh").unwrap();
        put_media(root, b"a whole picture", "png").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"a whole picture");

        fs::write(&path, b"a wh").unwrap();
        put_stream(&media_dir(root), &mut &b"a whole picture"[..], "png", 100, &|_| true).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"a whole picture");
        assert_eq!(fs::read_dir(media_dir(root)).unwrap().count(), 1);
    }

    #[test]
    fn data_urls_with_the_same_bytes_share_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let a = put_data_url(dir.path(), "data:image/png;base64,aGk=").unwrap();
        let b = put_data_url(dir.path(), "data:image/png;base64,aGk=").unwrap();
        assert_eq!(a, b);
    }
}
