//! Font faces that arrive inside other files, such as the fonts a PowerPoint
//! carries, added to the app's deck fonts so its text looks the way it was made.

use std::path::Path;

use crate::container::{
    fonts_dir, is_font_style, read_fonts_index, write_fonts_index, FontEntry, FONTS_INDEX_LOCK,
};
use crate::error::{DeckError, Result};
use crate::export::is_skipped_family;
use crate::import::is_font_head;
use crate::media::put_stream;

/// The largest single face Hark keeps.
const MAX_FACE_BYTES: u64 = 32 * 1024 * 1024;

/// A face name, weight and style Hark can put in `fonts/index.json`.
pub(crate) fn is_sane_face(family: &str, weight: u16, style: &str) -> bool {
    !family.is_empty()
        && family.len() <= 128
        && !family.chars().any(char::is_control)
        && (1..=1000).contains(&weight)
        && is_font_style(style)
}

/// Keep `data` as a face of `family` for decks. Returns false when nothing was
/// added: the face is already there, the family is one Hark bundles, the
/// font's licence says it may only be used where it was installed, or it is
/// cut down to the letters one file used.
pub fn add_font(root: &Path, family: &str, weight: u16, style: &str, data: &[u8]) -> Result<bool> {
    let family = family.trim();
    if !is_sane_face(family, weight, style) || is_skipped_family(family) {
        return Ok(false);
    }
    let weight = face_weight(weight, data);
    let _turn = FONTS_INDEX_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut index = read_fonts_index(root)?;
    let have = index
        .iter()
        .any(|e| e.family.eq_ignore_ascii_case(family) && e.weight == weight && e.style == style);
    if have {
        return Ok(false);
    }
    if data.starts_with(b"ttcf") || !data.get(..4).is_some_and(is_font_head) {
        return Err(DeckError::BadFile("a font inside it is not a font".into()));
    }
    if restricted(data)? || is_letter_subset(data) {
        return Ok(false);
    }
    let ext = if data.starts_with(b"OTTO") { "otf" } else { "ttf" };
    let file = put_stream(&fonts_dir(root), &mut &data[..], ext, MAX_FACE_BYTES, &is_font_head)?.name;
    index.push(FontEntry {
        family: family.to_owned(),
        weight,
        style: style.to_owned(),
        file,
    });
    write_fonts_index(root, &index)?;
    Ok(true)
}

/// The weight to file a face under. A deck can name a bold face as the
/// regular of its own family ("Commissioner Bold") and still mark the text
/// bold. Filed at 400, the browser would then thicken an already bold face.
/// Filed at the face's own weight, the text shows as drawn.
fn face_weight(slot: u16, data: &[u8]) -> u16 {
    if slot != 400 {
        return slot;
    }
    match ttf_parser::Face::parse(data, 0).map(|f| f.weight().to_number()) {
        Ok(own @ 600..=900) => own,
        _ => slot,
    }
}

/// True when the font draws some of the letters A to Z and a to z but not all.
/// A file can embed only the characters it uses, sometimes keeping the
/// letters it left out as empty outlines, and since deck fonts are shared,
/// such a face would drop letters in every other deck. Symbol, icon and
/// non-Latin fonts draw none of these letters and are kept.
fn is_letter_subset(data: &[u8]) -> bool {
    let Ok(face) = ttf_parser::Face::parse(data, 0) else { return true };
    misses_some_letters(|c| {
        face.glyph_index(c)
            .is_some_and(|g| g.0 != 0 && face.glyph_bounding_box(g).is_some())
    })
}

fn misses_some_letters(has: impl Fn(char) -> bool) -> bool {
    let letters = ('A'..='Z').chain('a'..='z');
    let covered = letters.clone().filter(|&c| has(c)).count();
    covered > 0 && covered < letters.count()
}

/// True when the OS/2 `fsType` is Restricted License only (0x0002 without the
/// preview-and-print or editable bits), which forbids using the font anywhere
/// it wasn't installed by its owner.
fn restricted(data: &[u8]) -> Result<bool> {
    let raw = ttf_parser::RawFace::parse(data, 0)
        .map_err(|_| DeckError::BadFile("a font inside it is damaged".into()))?;
    if ttf_parser::Face::parse(data, 0).is_err() {
        return Err(DeckError::BadFile("a font inside it is damaged".into()));
    }
    Ok(match raw.table(ttf_parser::Tag::from_bytes(b"OS/2")) {
        Some(t) if t.len() >= 10 => u16::from_be_bytes([t[8], t[9]]) & 0x000E == 0x0002,
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A system font to stand in for an embedded face, or None on a machine without one.
    fn some_ttf() -> Option<Vec<u8>> {
        let dirs = ["/usr/share/fonts", "/usr/local/share/fonts"];
        let mut stack: Vec<std::path::PathBuf> = dirs.iter().map(Into::into).collect();
        while let Some(dir) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.extension().is_some_and(|x| x == "ttf") {
                    let data = std::fs::read(&p).ok()?;
                    if ttf_parser::Face::parse(&data, 0).is_ok() && !restricted(&data).unwrap_or(true) {
                        return Some(data);
                    }
                }
            }
        }
        None
    }

    /// Set the OS/2 fsType of a font in place.
    fn set_fs_type(data: &mut [u8], value: u16) {
        set_os2(data, 8, value);
    }

    /// Set the OS/2 usWeightClass of a font in place.
    fn set_weight_class(data: &mut [u8], value: u16) {
        set_os2(data, 4, value);
    }

    fn set_os2(data: &mut [u8], at: usize, value: u16) {
        let tables = u16::from_be_bytes([data[4], data[5]]) as usize;
        for i in 0..tables {
            let rec = 12 + i * 16;
            if &data[rec..rec + 4] == b"OS/2" {
                let off = u32::from_be_bytes([data[rec + 8], data[rec + 9], data[rec + 10], data[rec + 11]]) as usize;
                data[off + at..off + at + 2].copy_from_slice(&value.to_be_bytes());
                return;
            }
        }
        panic!("no OS/2 table");
    }

    #[test]
    fn adds_a_face_once() {
        let Some(mut data) = some_ttf() else { return };
        set_weight_class(&mut data, 400);
        let dir = tempfile::tempdir().unwrap();
        assert!(add_font(dir.path(), "Commissioner SemiBold", 400, "normal", &data).unwrap());
        assert!(!add_font(dir.path(), "commissioner semibold", 400, "normal", &data).unwrap());
        assert!(add_font(dir.path(), "Commissioner SemiBold", 700, "normal", &data).unwrap());
        assert!(add_font(dir.path(), "Commissioner SemiBold", 400, "italic", &data).unwrap());
        assert!(add_font(dir.path(), "Commissioner", 400, "normal", &data).unwrap());
        let index = read_fonts_index(dir.path()).unwrap();
        let kept: Vec<_> = index.iter().map(|e| (e.family.as_str(), e.weight, e.style.as_str())).collect();
        assert_eq!(
            kept,
            [
                ("Commissioner SemiBold", 400, "normal"),
                ("Commissioner SemiBold", 700, "normal"),
                ("Commissioner SemiBold", 400, "italic"),
                ("Commissioner", 400, "normal"),
            ]
        );
        assert!(fonts_dir(dir.path()).join(&index[0].file).is_file());
        // The same bytes are stored once.
        assert_eq!(index[0].file, index[1].file);
    }

    #[test]
    fn a_bold_face_filed_as_regular_keeps_its_own_weight() {
        let Some(mut data) = some_ttf() else { return };
        let dir = tempfile::tempdir().unwrap();
        set_weight_class(&mut data, 700);
        assert!(add_font(dir.path(), "Commissioner Bold", 400, "normal", &data).unwrap());
        // A second deck bringing the same face is still a repeat.
        assert!(!add_font(dir.path(), "Commissioner Bold", 400, "normal", &data).unwrap());
        // A medium face stays the regular, so bold text in it is still thickened.
        set_weight_class(&mut data, 500);
        assert!(add_font(dir.path(), "Commissioner Medium", 400, "normal", &data).unwrap());
        // A bold slot keeps the slot's weight.
        set_weight_class(&mut data, 800);
        assert!(add_font(dir.path(), "Young Serif", 700, "normal", &data).unwrap());
        let weights: Vec<u16> = read_fonts_index(dir.path()).unwrap().iter().map(|e| e.weight).collect();
        assert_eq!(weights, [700, 400, 700]);
    }

    #[test]
    fn a_face_with_only_some_letters_is_a_subset() {
        assert!(!misses_some_letters(|_| true));
        assert!(!misses_some_letters(|_| false), "a symbol font has no letters and is kept");
        assert!(misses_some_letters(|c| c != 'q'));
        if let Some(data) = some_ttf() {
            assert!(!is_letter_subset(&data));
        }
    }

    #[test]
    fn letters_kept_as_empty_outlines_still_make_a_subset() {
        // Every letter is in the character map, but q and Q draw nothing,
        // the way PowerPoint keeps the letters a deck didn't use.
        let data = include_bytes!("../tests/fixtures/HarkHollowLetters.ttf");
        assert!(is_letter_subset(data));
        let dir = tempfile::tempdir().unwrap();
        assert!(!add_font(dir.path(), "Hark Embed Test", 400, "normal", data).unwrap());
    }

    #[test]
    fn leaves_out_restricted_bundled_and_odd_faces() {
        let Some(mut data) = some_ttf() else { return };
        let dir = tempfile::tempdir().unwrap();
        assert!(!add_font(dir.path(), "Inter", 400, "normal", &data).unwrap());
        assert!(!add_font(dir.path(), "", 400, "normal", &data).unwrap());
        assert!(!add_font(dir.path(), "Young Serif", 400, "slanted", &data).unwrap());
        assert!(add_font(dir.path(), "Young Serif", 400, "normal", b"nope, not a font").is_err());
        assert!(add_font(dir.path(), "Young Serif", 400, "normal", b"ttcf\0\0\0\0").is_err());
        set_fs_type(&mut data, 0x0002);
        assert!(!add_font(dir.path(), "Young Serif", 400, "normal", &data).unwrap());
        // Preview-and-print lets a document show it.
        set_fs_type(&mut data, 0x0004);
        assert!(add_font(dir.path(), "Young Serif", 400, "normal", &data).unwrap());
        assert_eq!(read_fonts_index(dir.path()).unwrap().len(), 1);
    }
}
