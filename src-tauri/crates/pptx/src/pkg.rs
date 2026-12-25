//! Reading the .pptx container: limits, entry names, relationships.

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};

use zip::ZipArchive;

use crate::xml::{parse_xml, XmlNode};
use crate::ConvertError;

/// The biggest file Hark will open. A caller can check a file's length against it before
/// reading any of it.
pub const MAX_COMPRESSED: u64 = 2 * 1024 * 1024 * 1024;
pub(crate) const MAX_UNPACKED: u64 = 4 * 1024 * 1024 * 1024;
pub(crate) const MAX_RATIO: u64 = 100;
/// How a file starts when PowerPoint 97 to 2003 wrote it, or when it has a password:
/// both are kept in an older container than a .pptx.
const OLD_CONTAINER: [u8; 4] = [0xd0, 0xcf, 0x11, 0xe0];
/// Ratio checks only apply above this size, so a tiny file that compresses well isn't refused.
const RATIO_FLOOR: u64 = 64 * 1024 * 1024;
pub(crate) const MAX_ENTRIES: usize = 50_000;
pub(crate) const MAX_SLIDES: usize = 2_000;
pub(crate) const MAX_ELEMENTS: usize = 5_000;
/// `MAX_PIXELS` in `hark-decks` is the same number.
pub(crate) const MAX_PIXELS: u64 = 64_000_000;
/// One XML part, or one media file, bigger than this is refused.
const MAX_ENTRY: u64 = 1024 * 1024 * 1024;
pub(crate) const MAX_XML: u64 = 64 * 1024 * 1024;

/// A .pptx read in place, so the file isn't copied to open it.
pub(crate) struct Package<'b> {
    /// Cloned for each read: the index is shared and the reader is just a
    /// position in the bytes, so parallel slides don't wait on each other.
    archive: ZipArchive<Cursor<&'b [u8]>>,
    sizes: HashMap<String, u64>,
    /// The zip's own checksum of each part, so a part can be told apart
    /// without unpacking it.
    crcs: HashMap<String, u32>,
}

fn name_ok(name: &str) -> bool {
    if name.is_empty() || name.starts_with('/') || name.contains('\\') || name.contains(':') {
        return false;
    }
    !name.split('/').any(|seg| seg == "..")
}

impl<'b> Package<'b> {
    pub(crate) fn open(bytes: &'b [u8]) -> Result<Package<'b>, ConvertError> {
        let compressed = bytes.len() as u64;
        if compressed > MAX_COMPRESSED {
            return Err(ConvertError::TooLarge);
        }
        if bytes.starts_with(&OLD_CONTAINER) {
            return Err(ConvertError::LockedOrOld);
        }
        let mut archive =
            ZipArchive::new(Cursor::new(bytes)).map_err(|_| ConvertError::NotPowerPoint)?;
        if archive.len() > MAX_ENTRIES {
            return Err(ConvertError::TooLarge);
        }
        let mut sizes = HashMap::new();
        let mut crcs = HashMap::new();
        let mut total: u64 = 0;
        for i in 0..archive.len() {
            let f = archive
                .by_index_raw(i)
                .map_err(|_| ConvertError::NotPowerPoint)?;
            if f.is_dir() {
                continue;
            }
            let name = f.name().map_err(|_| ConvertError::NotPowerPoint)?.into_owned();
            if !name_ok(&name) {
                return Err(ConvertError::UnsafeNames);
            }
            if f.size() > MAX_ENTRY {
                return Err(ConvertError::TooLarge);
            }
            total = total.saturating_add(f.size());
            crcs.insert(name.clone(), f.crc32());
            sizes.insert(name, f.size());
        }
        if total > MAX_UNPACKED
            || (total > RATIO_FLOOR && total > compressed.saturating_mul(MAX_RATIO))
        {
            return Err(ConvertError::TooLarge);
        }
        Ok(Package {
            archive,
            sizes,
            crcs,
        })
    }

    pub(crate) fn read(&self, name: &str) -> Option<Vec<u8>> {
        let size = *self.sizes.get(name)?;
        let mut archive = self.archive.clone();
        let f = archive.by_name(name).ok()?;
        let mut buf = Vec::with_capacity(size.min(64 * 1024 * 1024) as usize);
        // Bounded again here, because the header's size can lie.
        f.take(size.saturating_add(1)).read_to_end(&mut buf).ok()?;
        if buf.len() as u64 > size {
            return None;
        }
        Some(buf)
    }

    /// Up to `max` bytes of a part, taken off `budget`. A part bigger than its
    /// header says is refused as soon as it passes that size.
    pub(crate) fn read_capped(&self, name: &str, max: u64, budget: &mut u64) -> Option<Vec<u8>> {
        let size = *self.sizes.get(name)?;
        if size > max {
            return None;
        }
        let mut archive = self.archive.clone();
        let f = archive.by_name(name).ok()?;
        let mut buf = Vec::new();
        let read = f.take(max + 1).read_to_end(&mut buf);
        *budget = budget.saturating_sub(buf.len() as u64);
        read.ok()?;
        (buf.len() as u64 <= max).then_some(buf)
    }

    /// The entry a relationship target names. Some tools percent-encode targets
    /// or change their case, so on a miss this tries the decoded name, then any
    /// case. Falls back to `name` so a missing part stays missing.
    fn entry_for(&self, name: String) -> String {
        if self.sizes.contains_key(&name) {
            return name;
        }
        let decoded = percent_decode(&name);
        if self.sizes.contains_key(&decoded) {
            return decoded;
        }
        self.sizes
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&name) || k.eq_ignore_ascii_case(&decoded))
            .cloned()
            .unwrap_or(name)
    }

    /// The part's unpacked size and checksum, without unpacking it.
    pub(crate) fn stamp(&self, name: &str) -> Option<(u64, u32)> {
        Some((*self.sizes.get(name)?, *self.crcs.get(name)?))
    }

    pub(crate) fn read_xml(&self, name: &str) -> Option<XmlNode> {
        if *self.sizes.get(name)? > MAX_XML {
            return None;
        }
        parse_xml(&self.read(name)?).ok()
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if let Some(v) = s
                .get(i + 1..i + 3)
                .filter(|h| h.bytes().all(|c| c.is_ascii_hexdigit()))
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

pub(crate) fn split_path(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

/// Resolve a relationship target against the directory of the part that has it.
pub(crate) fn resolve_rel(base_dir: &str, target: &str) -> String {
    let fixed;
    let target = if target.contains('\\') {
        fixed = target.replace('\\', "/");
        fixed.as_str()
    } else {
        target
    };
    if let Some(abs) = target.strip_prefix('/') {
        return abs.to_string();
    }
    let mut parts: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for seg in target.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

pub(crate) fn rels_path_for(part: &str) -> String {
    let (dir, file) = split_path(part);
    if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    }
}

/// What one part of the file links to, by the ids used inside that part. The same id means
/// something else in the next part, so an id is only ever looked up in the part it's written in.
#[derive(Default)]
pub(crate) struct Rels {
    by_id: HashMap<String, (String, String)>,
    external: HashSet<String>,
    /// The part these belong to.
    part: String,
}

/// A picture as one part of the file names it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Picture {
    /// Where it is in the package. `None` when the part doesn't say.
    pub path: Option<String>,
    /// The part that names it, and the id it uses.
    pub part: String,
    pub id: String,
}

impl Rels {
    pub(crate) fn load(pkg: &Package, part: &str) -> Rels {
        let dir = split_path(part).0;
        let mut rels = Rels {
            part: part.to_string(),
            ..Rels::default()
        };
        let Some(root) = pkg.read_xml(&rels_path_for(part)) else {
            return rels;
        };
        for r in root.children_named("Relationship") {
            let (Some(id), Some(target)) = (r.attr("Id"), r.attr("Target")) else {
                continue;
            };
            let ty = r.attr("Type").unwrap_or("").to_string();
            if r.attr("TargetMode") == Some("External") {
                rels.external.insert(id.to_string());
                rels.by_id.insert(id.to_string(), (ty, target.to_string()));
            } else {
                let path = pkg.entry_for(resolve_rel(dir, target));
                rels.by_id.insert(id.to_string(), (ty, path));
            }
        }
        rels
    }

    /// The package path a relationship id points at. `None` for missing or external ones.
    pub(crate) fn path(&self, id: &str) -> Option<&str> {
        if self.external.contains(id) {
            return None;
        }
        self.by_id.get(id).map(|(_, p)| p.as_str())
    }

    pub(crate) fn part(&self) -> &str {
        &self.part
    }

    /// The picture this part calls `id`.
    pub(crate) fn picture(&self, id: &str) -> Picture {
        Picture {
            path: self.path(id).map(str::to_string),
            part: self.part.clone(),
            id: id.to_string(),
        }
    }

    /// First internal target whose type ends with `suffix`.
    pub(crate) fn first_of(&self, suffix: &str) -> Option<&str> {
        let mut found: Vec<(&String, &(String, String))> = self
            .by_id
            .iter()
            .filter(|(id, (t, _))| t.ends_with(suffix) && !self.external.contains(*id))
            .collect();
        found.sort_by(|a, b| a.0.cmp(b.0));
        found.first().map(|(_, (_, p))| p.as_str())
    }

    pub(crate) fn by_target(&self) -> impl Iterator<Item = &str> {
        self.by_id
            .iter()
            .filter(|(id, _)| !self.external.contains(*id))
            .map(|(_, (_, p))| p.as_str())
    }

    pub(crate) fn external_target(&self, id: &str) -> Option<&str> {
        if self.external.contains(id) {
            self.by_id.get(id).map(|(_, p)| p.as_str())
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_parent_dirs() {
        assert_eq!(
            resolve_rel("ppt", "slides/slide1.xml"),
            "ppt/slides/slide1.xml"
        );
        assert_eq!(
            resolve_rel("ppt/slides", "../media/i.png"),
            "ppt/media/i.png"
        );
        assert_eq!(
            resolve_rel("ppt/slides", "/ppt/media/i.png"),
            "ppt/media/i.png"
        );
        assert_eq!(resolve_rel("ppt/slides", r"..\media\i.png"), "ppt/media/i.png");
        assert_eq!(resolve_rel("ppt/slides", "./a//b.png"), "ppt/slides/a/b.png");
        assert_eq!(resolve_rel("ppt", "../../../a.png"), "a.png");
    }

    #[test]
    fn a_part_is_read_up_to_its_limit_and_refused_past_it() {
        let zip = crate::tests::zip_of(&[("ppt/a.bin", vec![7; 100])]);
        let pkg = Package::open(&zip).unwrap();
        for (max, whole) in [(99, false), (100, true), (101, true)] {
            let mut budget = 1_000;
            let read = pkg.read_capped("ppt/a.bin", max, &mut budget);
            assert_eq!(read.map(|b| b.len()), whole.then_some(100), "{max}");
            assert_eq!(budget, if whole { 900 } else { 1_000 }, "{max}");
        }
    }

    #[test]
    fn a_part_is_found_whatever_way_its_name_was_written() {
        let zip = crate::tests::zip_of(&[
            ("ppt/media/My Photo.PNG", b"1".to_vec()),
            ("ppt/media/a%20b.png", b"2".to_vec()),
            ("ppt/media/a b.png", b"3".to_vec()),
        ]);
        let pkg = Package::open(&zip).unwrap();
        for (asked, held) in [
            ("ppt/media/My Photo.PNG", "ppt/media/My Photo.PNG"),
            ("ppt/media/My%20Photo.PNG", "ppt/media/My Photo.PNG"),
            ("ppt/media/my%20photo.png", "ppt/media/My Photo.PNG"),
            ("PPT/Media/my photo.png", "ppt/media/My Photo.PNG"),
            // The name as it's written comes before what it could stand for.
            ("ppt/media/a%20b.png", "ppt/media/a%20b.png"),
            ("ppt/media/gone.png", "ppt/media/gone.png"),
        ] {
            assert_eq!(pkg.entry_for(asked.into()), held, "{asked}");
        }
    }

    #[test]
    fn links_are_kept_beside_the_part_they_belong_to() {
        assert_eq!(rels_path_for("ppt/slides/slide1.xml"), "ppt/slides/_rels/slide1.xml.rels");
        assert_eq!(rels_path_for("deck.xml"), "_rels/deck.xml.rels");
        assert_eq!(rels_path_for(""), "_rels/.rels");
    }

    #[test]
    fn rejects_bad_names() {
        assert!(!name_ok(""));
        assert!(!name_ok("../evil"));
        assert!(!name_ok("ppt/../../evil"));
        assert!(!name_ok("/abs"));
        assert!(!name_ok("a\\b"));
        assert!(!name_ok("c:evil"));
        assert!(name_ok("ppt/slides/slide1.xml"));
    }

    #[test]
    fn decodes_percent_escapes() {
        assert_eq!(percent_decode("my%20image.png"), "my image.png");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%C3%A9"), "é");
    }
}
