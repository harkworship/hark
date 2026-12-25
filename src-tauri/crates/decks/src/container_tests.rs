//! Round trips and hostile files for the `.harkpres` container.

#![allow(
    clippy::assert_is_empty,
    clippy::cast_possible_truncation,
    clippy::case_sensitive_file_extension_comparisons,
    reason = "test fixtures: an empty list is the point, and the byte patterns wrap on purpose"
)]

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::import::import_reader;
use crate::{
    export_deck, import_bytes, import_path, put_media, read_fonts_index, DeckError, ExportReport, FaceFile,
    LeftOutReason,
};

const FONT: &[u8] = include_bytes!("../tests/fixtures/HarkTestSans.ttf");

fn no_fonts(_: &str) -> Vec<FaceFile> {
    Vec::new()
}

/// A copy of the test font with its OS/2 `fsType` set to `fs_type`.
fn font_with_fs_type(fs_type: u16) -> Vec<u8> {
    let mut data = FONT.to_vec();
    let raw = ttf_parser::RawFace::parse(&data, 0).unwrap();
    let table = raw.table(ttf_parser::Tag::from_bytes(b"OS/2")).unwrap();
    let at = table.as_ptr() as usize - data.as_ptr() as usize + 8;
    data[at..at + 2].copy_from_slice(&fs_type.to_be_bytes());
    data
}

fn face(path: &Path) -> Vec<FaceFile> {
    vec![FaceFile {
        weight: 400,
        style: "normal".into(),
        path: path.to_owned(),
        index: 0,
    }]
}

fn sample_bytes(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)).collect()
}

/// Everything under `dir`, as paths relative to it.
fn files_under(dir: &Path) -> BTreeSet<String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeSet<String>) {
        let Ok(read) = fs::read_dir(dir) else { return };
        for e in read.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(base, &p, out);
            } else {
                out.insert(p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = BTreeSet::new();
    walk(dir, dir, &mut out);
    out
}

fn entry_names(zip_path: &Path) -> Vec<String> {
    let z = ZipArchive::new(fs::File::open(zip_path).unwrap()).unwrap();
    z.file_names().map(|n| n.unwrap().into_owned()).collect()
}

fn percent_encode(path: &str) -> String {
    path.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") })
        .collect()
}

struct Source {
    dir: tempfile::TempDir,
    video: PathBuf,
    picture_ref: String,
    video_bytes: Vec<u8>,
}

/// A data folder with a media library video and photo, a deck picture and a font.
fn source() -> Source {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("media")).unwrap();
    let video_bytes = sample_bytes(7, 3_000_000);
    let video = root.join("media/loop.mp4");
    fs::write(&video, &video_bytes).unwrap();
    fs::write(root.join("media/photo one.jpg"), sample_bytes(9, 5000)).unwrap();
    let picture_ref = put_media(root, &sample_bytes(3, 4000), "png").unwrap();
    Source {
        dir,
        video,
        picture_ref,
        video_bytes,
    }
}

fn deck_for(s: &Source) -> Value {
    let photo = s.dir.path().join("media/photo one.jpg");
    let photo_url = format!("asset://localhost/{}", percent_encode(&photo.to_string_lossy()));
    let image = |r: &str| json!({ "type": "image", "id": r, "src": r });
    json!({
        "id": "d1",
        "title": "Test deck",
        "source": { "kind": "pptx", "path": "/home/someone/original.pptx" },
        "master": { "background": { "type": "solid" }, "elements": [] },
        "slides": [
            { "id": "s1", "background": { "type": "video",
                "video": { "path": s.video.to_string_lossy() } },
              "elements": [image(&s.picture_ref), image(&s.picture_ref)] },
            { "id": "s2", "background": { "type": "solid" },
              "elements": [
                image(&s.picture_ref),
                { "type": "image", "src": photo_url },
                { "type": "image", "src": "data:image/png;base64,aGk=" },
                { "type": "video", "path": s.video.to_string_lossy() },
                { "type": "text", "fontFamily": "\"Hark Test Sans\", sans-serif",
                  "runs": [{ "text": "hi", "fontFamily": "Inter, sans-serif" }] }
              ] }
        ]
    })
}

#[test]
fn a_deck_keeps_its_pictures_video_and_font_through_a_round_trip() {
    let s = source();
    let font_dir = tempfile::tempdir().unwrap();
    let font_path = font_dir.path().join("HarkTestSans.ttf");
    fs::write(&font_path, FONT).unwrap();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("deck.harkpres");

    let lookup = |family: &str| if family == "Hark Test Sans" { face(&font_path) } else { Vec::new() };
    let report = export_deck(s.dir.path(), &deck_for(&s).to_string(), &dest, "9.9.9", &lookup).unwrap();
    assert_eq!(report.fonts_packed, vec!["Hark Test Sans"]);
    assert!(report.fonts_left_out.is_empty());
    assert_eq!(report.missing, 0);
    // Only the file itself is left, no temp file.
    assert_eq!(files_under(out.path()), BTreeSet::from(["deck.harkpres".to_owned()]));

    // The container: mimetype first and stored, then the manifest and the deck.
    let mut z = ZipArchive::new(fs::File::open(&dest).unwrap()).unwrap();
    {
        let first = z.by_index(0).unwrap();
        assert_eq!(first.name().unwrap(), "mimetype");
        assert_eq!(first.compression(), CompressionMethod::Stored);
    }
    let mut manifest = String::new();
    z.by_name("manifest.json").unwrap().read_to_string(&mut manifest).unwrap();
    let manifest: Value = serde_json::from_str(&manifest).unwrap();
    assert_eq!(manifest["version"], 3);
    assert_eq!(manifest["minReader"], 3);
    assert_eq!(manifest["app"], "9.9.9");
    assert_eq!(manifest["fonts"][0]["family"], "Hark Test Sans");
    let kinds: Vec<_> = manifest["media"].as_array().unwrap().iter().map(|m| m["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds.iter().filter(|k| **k == "video").count(), 1);
    assert_eq!(kinds.iter().filter(|k| **k == "image").count(), 3);
    for name in entry_names(&dest).iter().filter(|n| n.starts_with("media/")) {
        assert_eq!(z.by_name(name).unwrap().compression(), CompressionMethod::Stored);
    }
    let mut deck_text = String::new();
    z.by_name("deck.json").unwrap().read_to_string(&mut deck_text).unwrap();
    assert!(!deck_text.contains('\n'), "deck.json is compact");
    assert!(!deck_text.contains("someone"), "the PowerPoint source stays behind");
    assert!(!deck_text.contains(s.dir.path().to_str().unwrap()), "no local path travels");

    // Import on another computer.
    let other = tempfile::tempdir().unwrap();
    let imported = import_path(other.path(), &dest).unwrap();
    assert_eq!(imported.fonts, vec!["Hark Test Sans"]);
    assert_eq!(imported.new_fonts, 1);
    let deck: Value = serde_json::from_str(&imported.deck).unwrap();
    let text = deck.to_string();
    assert!(!text.contains("\"media/"), "every container name became a deck-media ref");
    assert!(!text.contains("asset://") && !text.contains("data:image"));

    let video_ref = deck["slides"][0]["background"]["video"]["path"].as_str().unwrap();
    assert!(crate::is_media_ref(video_ref) && video_ref.ends_with(".mp4"));
    assert_eq!(fs::read(other.path().join(video_ref)).unwrap(), s.video_bytes);
    assert_eq!(deck["slides"][1]["elements"][3]["path"], video_ref);
    let pic = deck["slides"][0]["elements"][0]["src"].as_str().unwrap();
    assert_eq!(pic, s.picture_ref, "the same bytes get the same name on both computers");
    assert_eq!(fs::read(other.path().join(pic)).unwrap(), sample_bytes(3, 4000));

    let index = read_fonts_index(other.path()).unwrap();
    assert_eq!(index.len(), 1);
    assert_eq!(index[0].family, "Hark Test Sans");
    assert_eq!(fs::read(other.path().join("fonts").join(&index[0].file)).unwrap(), FONT);

    // Opening it again changes nothing and adds no font.
    let again = import_path(other.path(), &dest).unwrap();
    assert_eq!(again.new_fonts, 0);
    assert_eq!(read_fonts_index(other.path()).unwrap().len(), 1);
    assert_eq!(files_under(&other.path().join("deck-media")).len(), 4);
}

#[test]
fn a_picture_used_on_many_slides_is_stored_once() {
    let s = source();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("a.harkpres");
    export_deck(s.dir.path(), &deck_for(&s).to_string(), &dest, "1", &no_fonts).unwrap();
    let names = entry_names(&dest);
    let ones = names.iter().filter(|n| n.starts_with("media/")).count();
    // The deck picture, the library photo, the data URL and the video.
    assert_eq!(ones, 4);
}

#[test]
fn an_older_json_file_comes_back_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("old.harkpres");
    let body = r#"{ "id": "x", "title": "Old", "slides": [] }"#;
    fs::write(&file, format!("\u{feff}\n  {body}")).unwrap();
    let got = import_path(dir.path(), &file).unwrap();
    assert_eq!(got.deck.trim_start(), body);
    assert!(got.fonts.is_empty() && got.new_fonts == 0);
    assert_eq!(import_bytes(dir.path(), body.as_bytes()).unwrap().deck, body);
}

/// Build a zip in memory. Entries are (name, bytes, deflate?).
fn build_zip(entries: &[(&str, Vec<u8>, bool)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes, deflate) in entries {
        let method = if *deflate { CompressionMethod::Deflated } else { CompressionMethod::Stored };
        zip.start_file(*name, SimpleFileOptions::default().compression_method(method)).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn basics(min_reader: u32) -> Vec<(&'static str, Vec<u8>, bool)> {
    let manifest = json!({ "format": "harkpres", "version": 3, "minReader": min_reader, "fonts": [], "media": [] });
    vec![
        ("mimetype", b"application/vnd.hark.presentation".to_vec(), false),
        ("manifest.json", manifest.to_string().into_bytes(), true),
        ("deck.json", br#"{"id":"d","title":"t","slides":[]}"#.to_vec(), true),
    ]
}

#[test]
fn a_newer_file_says_to_update_hark() {
    let root = tempfile::tempdir().unwrap();
    let ok = build_zip(&basics(3));
    assert!(import_bytes(root.path(), &ok).is_ok());
    let err = import_bytes(root.path(), &build_zip(&basics(4))).unwrap_err();
    assert!(matches!(err, DeckError::TooNew));
    assert_eq!(err.to_string(), "This deck was made with a newer Hark. Update Hark to open it.");
}

#[test]
fn a_file_that_is_not_a_deck_is_refused_in_plain_words() {
    let root = tempfile::tempdir().unwrap();
    for bytes in [b"hello".to_vec(), Vec::new(), b"PK\x03\x04junk".to_vec()] {
        let err = import_bytes(root.path(), &bytes).unwrap_err();
        assert!(matches!(err, DeckError::NotADeck), "{err}");
    }
    let mut wrong = basics(3);
    wrong[0].1 = b"text/plain".to_vec();
    assert!(matches!(import_bytes(root.path(), &build_zip(&wrong)), Err(DeckError::NotADeck)));
}

#[test]
fn odd_entry_names_are_ignored_and_nothing_is_written_for_them() {
    let root = tempfile::tempdir().unwrap();
    let mut entries = basics(3);
    for name in [
        "../evil.png",
        "/abs/evil.png",
        "media/../evil.png",
        "media/0123456789abcdef/../../evil.png",
        "other/0123456789abcdef.png",
        "media/short.png",
        "media/0123456789ABCDEF.png",
        "media/0123456789abcdef.toolong",
        "fonts/0123456789abcdef.png",
        "media\\0123456789abcdef.png",
        "deck-media/0123456789abcdef.png",
    ] {
        entries.push((name, b"data".to_vec(), false));
    }
    entries.push(("media/0123456789abcdef.png", b"fine".to_vec(), false));
    let got = import_bytes(root.path(), &build_zip(&entries)).unwrap();
    assert!(got.deck.contains("slides"));
    let files = files_under(root.path());
    assert_eq!(files.len(), 1, "{files:?}");
    let only = files.iter().next().unwrap();
    assert!(only.starts_with("deck-media/") && only.ends_with(".png"));
    assert_eq!(fs::read(root.path().join(only)).unwrap(), b"fine");
}

/// The start of a bitmap of `width` by `height` pixels. No pixels follow it.
fn bitmap(width: i32, height: i32) -> Vec<u8> {
    let mut file = b"BM\0\0\0\0\0\0\0\0\x36\0\0\0\x28\0\0\0".to_vec();
    file.extend(width.to_le_bytes());
    file.extend(height.to_le_bytes());
    file.extend([1, 0, 24, 0]);
    file.resize(54, 0);
    file
}

#[test]
fn a_picture_with_too_many_pixels_is_left_out_and_the_rest_of_the_deck_comes_in() {
    let root = tempfile::tempdir().unwrap();
    let (big, fine) = ("media/00000000000000aa.bmp", "media/00000000000000bb.bmp");
    let picture = |src: &str| json!({ "type": "image", "src": src });
    let slides = json!([{ "elements": [picture(big), picture(fine)] }, { "elements": [picture(big)] }]);
    let mut entries = basics(3);
    entries[2].1 = json!({ "id": "d", "title": "t", "slides": slides }).to_string().into_bytes();
    entries.push((big, bitmap(8_001, 8_000), true));
    entries.push((fine, bitmap(8_000, 8_000), true));

    let got = import_bytes(root.path(), &build_zip(&entries)).unwrap();

    assert_eq!(got.left_out, 1);
    let deck: Value = serde_json::from_str(&got.deck).unwrap();
    let src = |slide: usize, at: usize| deck["slides"][slide]["elements"][at]["src"].as_str().unwrap();
    assert_eq!(fs::read(root.path().join(src(0, 1))).unwrap(), bitmap(8_000, 8_000));
    // Named like any picture that has gone, so an export of this deck says it is missing.
    assert!(crate::is_media_ref(src(0, 0)) && src(0, 0) == src(1, 0), "{}", src(0, 0));
    assert_eq!(files_under(root.path()), BTreeSet::from([src(0, 1).to_owned()]));

    // One this computer already has stays in use.
    let had = put_media(root.path(), &bitmap(8_001, 8_000), "bmp").unwrap();
    let again = import_bytes(root.path(), &build_zip(&entries)).unwrap();
    assert_eq!(again.left_out, 0);
    assert!(again.deck.contains(&had));
}

/// Make the file's own account of the entry `name` claim `size` bytes.
fn claim(bytes: &mut [u8], name: &str, size: u32) {
    let marker = name.as_bytes();
    let hits: Vec<usize> = bytes.windows(marker.len()).enumerate().filter(|(_, w)| *w == marker).map(|(i, _)| i).collect();
    assert_eq!(hits.len(), 2, "the local header and the central directory");
    bytes[hits[0] - 30 + 22..hits[0] - 30 + 26].copy_from_slice(&size.to_le_bytes());
    bytes[hits[1] - 46 + 24..hits[1] - 46 + 28].copy_from_slice(&size.to_le_bytes());
}

#[test]
fn an_entry_bigger_than_it_claims_stops_the_import() {
    let picture = "media/0123456789abcdef.png";
    for (name, claimed) in [(picture, 100), ("manifest.json", 10), ("deck.json", 10)] {
        let root = tempfile::tempdir().unwrap();
        let mut entries = basics(3);
        entries.push((picture, vec![0u8; 200_000], true));
        let mut bytes = build_zip(&entries);
        claim(&mut bytes, name, claimed);
        let why = import_bytes(root.path(), &bytes).unwrap_err();
        assert!(matches!(why, DeckError::BadFile(_)), "{name}: {why}");
        assert!(files_under(root.path()).is_empty(), "{name}: no partial file is left behind");
    }
}

/// Make the file's list of what it holds claim `size` bytes for the entry `name`, however large.
fn claim_large(bytes: &mut Vec<u8>, name: &str, size: u64) {
    let named = bytes.windows(name.len()).rposition(|w| w == name.as_bytes()).unwrap();
    let entry = named - 46;
    assert_eq!(bytes[entry..entry + 4], *b"PK\x01\x02");
    assert_eq!(bytes[entry + 30..entry + 32], [0, 0], "no extra field yet");
    bytes[entry + 24..entry + 28].fill(0xff);
    bytes[entry + 30] = 12;
    let list_size = bytes.len() - 22 + 12;
    bytes[list_size] += 12;
    let extra = [&[1, 0, 8, 0][..], &size.to_le_bytes()].concat();
    bytes.splice(named + name.len()..named + name.len(), extra);
}

#[test]
fn a_deck_that_unpacks_to_over_8_gb_is_refused_before_it_is_written() {
    let picture = "media/0123456789abcdef.png";
    let mut entries = basics(3);
    let most = 8 * 1024 * 1024 * 1024 - entries[2].1.len() as u64;
    entries.push((picture, b"fine".to_vec(), false));
    let open = |size: u64| {
        let root = tempfile::tempdir().unwrap();
        let mut bytes = build_zip(&entries);
        claim_large(&mut bytes, picture, size);
        let refused = import_bytes(root.path(), &bytes).err().map(|why| why.to_string());
        (refused, files_under(root.path()).len())
    };
    assert_eq!(open(most), (None, 1));
    let (refused, written) = open(most + 1);
    assert!(refused.is_some_and(|why| why.contains("larger than Hark will open")));
    assert_eq!(written, 0);
}

/// A deck on a USB stick that is pulled out after `reads` more reads.
struct Stick<'a> {
    file: Cursor<&'a [u8]>,
    reads: usize,
}

impl Read for Stick<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        // What the system says of a drive that has gone.
        const GONE: i32 = if cfg!(windows) { 21 } else { 5 };
        self.reads = self.reads.checked_sub(1).ok_or_else(|| io::Error::from_raw_os_error(GONE))?;
        self.file.read(buf)
    }
}

impl Seek for Stick<'_> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        self.file.seek(to)
    }
}

#[test]
fn a_stick_pulled_out_while_a_deck_opens_is_not_called_a_damaged_deck() {
    let mut entries = basics(3);
    entries.push(("media/0123456789abcdef.png", sample_bytes(5, 600_000), false));
    entries.push(("media/0123456789abcdee.png", sample_bytes(6, 9_000), true));
    for bytes in [build_zip(&entries), br#"{"id":"d","title":"t","slides":[]}"#.to_vec()] {
        let mut reads = 0;
        loop {
            let root = tempfile::tempdir().unwrap();
            let stick = Stick { file: Cursor::new(&bytes), reads };
            let Err(err) = import_reader(root.path(), stick) else { break };
            assert!(err.to_string().contains("that drive stopped answering"), "after {reads} reads: {err}");
            reads += 1;
        }
        assert!(reads > 1);
    }
}

#[test]
fn a_damaged_deck_is_still_called_damaged() {
    let root = tempfile::tempdir().unwrap();
    let name = "media/0123456789abcdef.png";
    let mut entries = basics(3);
    entries.push((name, sample_bytes(5, 9_000), false));
    let mut bytes = build_zip(&entries);
    let at = bytes.windows(name.len()).position(|w| w == name.as_bytes()).unwrap() + name.len();
    // The picture's bytes no longer add up to its checksum.
    bytes[at + 100] ^= 0xFF;
    let err = import_bytes(root.path(), &bytes).unwrap_err();
    assert!(matches!(err, DeckError::BadFile(_)), "{err}");
    // A copy that stopped halfway has lost the list at its end.
    bytes.truncate(at + 100);
    let err = import_bytes(root.path(), &bytes).unwrap_err();
    assert!(matches!(err, DeckError::NotADeck), "{err}");
}

#[test]
fn too_many_entries_are_refused() {
    let root = tempfile::tempdir().unwrap();
    let mut entries = basics(3);
    for i in 0..10_001 {
        entries.push((Box::leak(format!("x/{i}").into_boxed_str()), Vec::new(), false));
    }
    assert!(import_bytes(root.path(), &build_zip(&entries)).is_err());
}

#[test]
fn more_slides_or_elements_than_the_app_could_draw_are_refused() {
    let open = |slides: usize, elements: usize| {
        let slide = serde_json::json!({ "id": "s", "elements": vec![serde_json::json!({}); elements] });
        let mut all = vec![serde_json::json!({ "id": "s", "elements": [] }); slides - 1];
        all.push(slide);
        let mut entries = basics(3);
        entries.retain(|e| e.0 != "deck.json");
        let deck = serde_json::json!({ "version": 3, "slides": all }).to_string();
        entries.push(("deck.json", deck.into_bytes(), false));
        let root = tempfile::tempdir().unwrap();
        import_bytes(root.path(), &build_zip(&entries)).map(drop).map_err(|e| e.to_string())
    };
    assert_eq!(open(2_000, 5_000), Ok(()));
    assert!(open(2_001, 0).unwrap_err().contains("too many slides"));
    assert!(open(3, 5_001).unwrap_err().contains("too much on it"));
}

#[test]
fn files_outside_the_app_data_folder_are_never_read() {
    let s = source();
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("secret.mp4");
    fs::write(&secret, b"top secret").unwrap();
    // Enough steps up to reach the root from any temp folder. A Mac's is seven deep.
    let climbed = s.dir.path().join("media").join("../".repeat(32)).join("etc/passwd");
    let deck = json!({
        "id": "d", "title": "t",
        "slides": [{ "id": "s", "background": { "type": "video", "video": { "path": secret.to_string_lossy() } },
                      "elements": [
                        { "type": "image", "src": format!("asset://localhost/{}", percent_encode(&secret.to_string_lossy())) },
                        { "type": "image", "src": format!("http://asset.localhost/{}", percent_encode(&secret.to_string_lossy())) },
                        { "type": "video", "path": "/etc/passwd" },
                        { "type": "video", "path": climbed.to_string_lossy() },
                      ] }]
    });
    #[cfg(unix)]
    let deck = {
        std::os::unix::fs::symlink(&secret, s.dir.path().join("media/link.mp4")).unwrap();
        let mut deck = deck;
        deck["slides"][0]["elements"].as_array_mut().unwrap().push(json!({ "type": "video", "path": s.dir.path().join("media/link.mp4").to_string_lossy() }));
        deck
    };
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("d.harkpres");
    let report: ExportReport = export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &no_fonts).unwrap();
    // Each real file counts once: the secret (named three ways, and by the
    // link) and /etc/passwd (named two ways).
    assert_eq!(report.missing, 2);
    assert!(entry_names(&dest).iter().all(|n| !n.starts_with("media/")));
    let mut bytes = Vec::new();
    fs::File::open(&dest).unwrap().read_to_end(&mut bytes).unwrap();
    assert!(!bytes.windows(10).any(|w| w == b"top secret"));
}

#[test]
fn fonts_whose_licence_forbids_sharing_stay_out() {
    let s = source();
    let fonts = tempfile::tempdir().unwrap();
    let cases = [(0u16, true), (8, true), (2, false), (4, false), (0x000C, false)];
    for (fs_type, shared) in cases {
        let path = fonts.path().join(format!("f{fs_type}.ttf"));
        fs::write(&path, font_with_fs_type(fs_type)).unwrap();
        let deck = json!({ "id": "d", "title": "t", "slides": [{ "id": "s", "background": {}, "elements": [
            { "type": "text", "fontFamily": "Gotham" }] }] });
        let out = tempfile::tempdir().unwrap();
        let dest = out.path().join("d.harkpres");
        let lookup = |_: &str| face(&path);
        let report = export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &lookup).unwrap();
        assert_eq!(report.fonts_packed.len(), usize::from(shared), "fsType {fs_type}");
        if !shared {
            assert_eq!(report.fonts_left_out[0].family, "Gotham");
            assert_eq!(report.fonts_left_out[0].reason, LeftOutReason::Licence);
        }
        assert_eq!(entry_names(&dest).iter().any(|n| n.starts_with("fonts/")), shared);
    }
}

#[test]
fn every_face_of_a_font_travels_but_the_one_whose_licence_forbids_it() {
    let s = source();
    let fonts = tempfile::tempdir().unwrap();
    let faces: Vec<FaceFile> = [(400, "normal", 0u16), (700, "normal", 8), (400, "italic", 0), (900, "normal", 2)]
        .into_iter()
        .map(|(weight, style, fs_type)| {
            let path = fonts.path().join(format!("{weight}{style}.ttf"));
            fs::write(&path, font_with_fs_type(fs_type)).unwrap();
            FaceFile { weight, style: style.into(), path, index: 0 }
        })
        .collect();
    let deck = json!({ "id": "d", "title": "t", "slides": [{ "id": "s", "background": {}, "elements": [
        { "type": "text", "fontFamily": "Gotham" }] }] });
    let dest = fonts.path().join("d.harkpres");
    let report = export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &|_| faces.clone()).unwrap();
    assert_eq!(report.fonts_packed, ["Gotham"]);

    let other = tempfile::tempdir().unwrap();
    assert_eq!(import_path(other.path(), &dest).unwrap().new_fonts, 3);
    let index = read_fonts_index(other.path()).unwrap();
    let got: BTreeSet<_> = index.iter().map(|e| (e.weight, e.style.as_str())).collect();
    assert_eq!(got, BTreeSet::from([(400, "normal"), (700, "normal"), (400, "italic")]));
}

#[test]
fn fonts_that_are_missing_or_too_big_are_reported() {
    let s = source();
    let fonts = tempfile::tempdir().unwrap();
    let big = fonts.path().join("big.ttf");
    let f = fs::File::create(&big).unwrap();
    f.set_len(31 * 1024 * 1024).unwrap();
    let deck = json!({ "id": "d", "title": "t", "slides": [{ "id": "s", "background": {}, "elements": [
        { "type": "text", "fontFamily": "Huge, Gone, Inter, serif, Geist Variable, \"Source Serif 4\"" }] }] });
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("d.harkpres");
    let lookup = |family: &str| if family == "Huge" { face(&big) } else { Vec::new() };
    let report = export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &lookup).unwrap();
    assert!(report.fonts_packed.is_empty());
    let left: Vec<_> = report.fonts_left_out.iter().map(|l| (l.family.as_str(), l.reason)).collect();
    assert_eq!(left, vec![("Gone", LeftOutReason::NotFound), ("Huge", LeftOutReason::TooBig)]);
}

#[test]
fn a_failed_export_leaves_nothing_under_the_name() {
    let s = source();
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("no-such-folder/deck.harkpres");
    assert!(export_deck(s.dir.path(), &deck_for(&s).to_string(), &dest, "1", &no_fonts).is_err());
    assert!(files_under(out.path()).is_empty());

    // A video that vanishes between hashing and writing fails the export and removes the temp file.
    let good = out.path().join("kept.harkpres");
    fs::write(&good, "the old file").unwrap();
    assert!(export_deck(s.dir.path(), "{not json", &good, "1", &no_fonts).is_err());
    assert_eq!(fs::read_to_string(&good).unwrap(), "the old file");
    assert_eq!(files_under(out.path()), BTreeSet::from(["kept.harkpres".to_owned()]));
    let _ = &s.video;
}

#[test]
fn a_font_that_is_not_a_font_is_not_kept() {
    let root = tempfile::tempdir().unwrap();
    let manifest = json!({ "format": "harkpres", "version": 3, "minReader": 3,
        "fonts": [{ "family": "Fake", "weight": 400, "style": "normal", "file": "fonts/0123456789abcdef.ttf" }], "media": [] });
    let mut entries = basics(3);
    entries[1].1 = manifest.to_string().into_bytes();
    entries.push(("fonts/0123456789abcdef.ttf", b"not a font at all".to_vec(), true));
    assert!(import_bytes(root.path(), &build_zip(&entries)).is_err());
    assert!(!root.path().join("fonts").exists() || files_under(&root.path().join("fonts")).is_empty());
}

#[test]
fn media_entries_of_other_types_are_ignored() {
    let root = tempfile::tempdir().unwrap();
    let mut entries = basics(3);
    entries.push(("media/0123456789abcdef.html", b"<script>alert(1)</script>".to_vec(), true));
    entries.push(("media/0123456789abcdef.exe", b"MZ".to_vec(), true));
    entries.push(("media/fedcba9876543210.mkv", b"a video".to_vec(), true));
    entries.push(("media/fedcba9876543211.opus", b"a sound".to_vec(), true));
    import_bytes(root.path(), &build_zip(&entries)).unwrap();
    let files = files_under(root.path());
    let kinds: BTreeSet<_> = files.iter().filter_map(|p| Path::new(p).extension()?.to_str()).collect();
    assert_eq!(kinds, BTreeSet::from(["mkv", "opus"]));
}

#[test]
fn a_video_named_by_path_and_by_asset_url_goes_in_once() {
    let s = source();
    let video = s.dir.path().join("media/clip.webm");
    fs::write(&video, b"not really a video").unwrap();
    let url = format!("asset://localhost/{}", percent_encode(&video.to_string_lossy()));
    let deck = json!({ "id": "d", "title": "t", "slides": [{ "id": "s", "background": {}, "elements": [
        { "type": "video", "path": video.to_string_lossy(), "src": url }] }] });
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("d.harkpres");
    let report = export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &no_fonts).unwrap();
    assert_eq!(report.missing, 0);
    let media: Vec<_> = entry_names(&dest).into_iter().filter(|n| n.starts_with("media/")).collect();
    assert_eq!(media.len(), 1, "{media:?}");
}

/// Windows writes the asset address its own way, and what follows the name is no part of it.
#[test]
fn a_video_named_only_by_an_asset_url_travels_on_every_system() {
    for (base, end) in [
        ("asset://localhost/", ""),
        ("http://asset.localhost/", ""),
        ("asset://localhost/", "?again=1"),
        ("asset://localhost/", "#t=5"),
    ] {
        let s = source();
        let video = s.dir.path().join("media/clip.webm");
        fs::write(&video, b"not really a video").unwrap();
        let url = format!("{base}{}{end}", percent_encode(&video.to_string_lossy()));
        let deck = json!({ "id": "d", "title": "t", "slides": [{ "id": "s", "background": {}, "elements": [
            { "type": "video", "src": url }] }] });
        let out = tempfile::tempdir().unwrap();
        let dest = out.path().join("d.harkpres");
        export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &no_fonts).unwrap();
        assert!(entry_names(&dest).iter().any(|name| name.ends_with(".webm")), "{url}");
    }
}

#[test]
fn a_slide_sound_travels_with_the_deck() {
    let s = source();
    let sound = sample_bytes(5, 6000);
    let sound_ref = put_media(s.dir.path(), &sound, "mp3").unwrap();
    let deck = json!({ "id": "d", "title": "t", "slides": [{ "id": "s", "background": {}, "elements": [
        { "type": "audio", "path": sound_ref, "autoplay": true }] }] });
    let out = tempfile::tempdir().unwrap();
    let dest = out.path().join("d.harkpres");
    let report = export_deck(s.dir.path(), &deck.to_string(), &dest, "1", &no_fonts).unwrap();
    assert_eq!(report.missing, 0);

    let other = tempfile::tempdir().unwrap();
    let got = import_path(other.path(), &dest).unwrap();
    let deck: Value = serde_json::from_str(&got.deck).unwrap();
    let path = deck["slides"][0]["elements"][0]["path"].as_str().unwrap();
    assert!(path.starts_with("deck-media/") && path.ends_with(".mp3"), "{path}");
    assert_eq!(fs::read(other.path().join(path)).unwrap(), sound);
}
