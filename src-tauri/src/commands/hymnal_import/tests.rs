use super::openlyrics::*;
use super::*;
use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::json;
use tauri::Manager;

use crate::test_app::Hark;

static COUNTER: AtomicU32 = AtomicU32::new(0);

/// The metadata and songs of a Hark hymnal, without the reasons for skipped songs.
fn parse_hark_json(text: &str) -> Result<(HymnalMeta, Vec<NewSong>), String> {
    let (meta, songs, _errors) = parse_hark_json_full(text)?;
    Ok((meta, songs))
}

#[test]
fn a_panic_gives_the_operator_the_callers_line() {
    let stopped = |text: &'static str| {
        tauri::async_runtime::block_on(run_blocking(text, || -> Result<(), String> {
            panic!("bad file")
        }))
        .unwrap_err()
    };
    assert_eq!(stopped(IMPORT_STOPPED), IMPORT_STOPPED);
    assert_eq!(stopped(CHANGE_STOPPED), CHANGE_STOPPED);
    let failed =
        tauri::async_runtime::block_on(run_blocking(IMPORT_STOPPED, || Err::<(), _>("no songs")));
    assert_eq!(failed.unwrap_err(), "no songs");
}

fn temp_dir() -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("hark_hymnal_{}_{n}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

// ── OpenLyrics ───────────────────────────────────────────────────

const FULL_OL: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<song xmlns="http://openlyrics.info/namespace/2009/song" version="0.8">
  <properties>
    <titles><title>Amazing Grace</title></titles>
    <songbooks><songbook name="Test Hymnal" entry="42"/></songbooks>
  </properties>
  <lyrics>
    <verse name="v1">
      <lines>Amazing grace how <chord name="G"/>sweet the sound<br/>That saved a wretch like me</lines>
    </verse>
    <verse name="c">
      <lines>Praise the Lord<br/>Praise Him</lines>
    </verse>
    <verse name="v2">
      <lines>I once was lost</lines>
      <lines>But now am found</lines>
    </verse>
  </lyrics>
</song>"#;

#[test]
fn openlyrics_full_example_parses_exactly() {
    let song = parse_openlyrics(FULL_OL).unwrap();
    assert_eq!(song.title, "Amazing Grace");
    assert_eq!(song.number, Some(42));
    assert_eq!(song.sections.len(), 3);

    // v1: the chord is skipped but its tail text is kept, and <br/> becomes a newline.
    assert_eq!(song.sections[0].label, "Verse 1");
    assert_eq!(song.sections[0].kind, "verse");
    assert_eq!(
        song.sections[0].text,
        "Amazing grace how sweet the sound\nThat saved a wretch like me"
    );

    assert_eq!(song.sections[1].label, "Chorus");
    assert_eq!(song.sections[1].kind, "chorus");
    assert_eq!(song.sections[1].text, "Praise the Lord\nPraise Him");

    // v2: two <lines> blocks become two stanzas with a blank line between them.
    assert_eq!(song.sections[2].label, "Verse 2");
    assert_eq!(song.sections[2].kind, "verse");
    assert_eq!(song.sections[2].text, "I once was lost\n\nBut now am found");
}

#[test]
fn openlyrics_verse_name_mapping_table() {
    assert_eq!(map_verse_name("v1"), ("verse", "Verse 1".to_string()));
    assert_eq!(map_verse_name("v12"), ("verse", "Verse 12".to_string()));
    assert_eq!(map_verse_name("v"), ("verse", "Verse".to_string()));
    assert_eq!(map_verse_name("v1a"), ("verse", "Verse 1".to_string()));
    assert_eq!(map_verse_name("c"), ("chorus", "Chorus".to_string()));
    assert_eq!(map_verse_name("c2"), ("chorus", "Chorus 2".to_string()));
    assert_eq!(map_verse_name("b"), ("bridge", "Bridge".to_string()));
    assert_eq!(map_verse_name("b1"), ("bridge", "Bridge".to_string()));
    assert_eq!(map_verse_name("p"), ("other", "Pre-Chorus".to_string()));
    assert_eq!(map_verse_name("e"), ("other", "Ending".to_string()));
    // An unknown leading letter gives the raw name, capitalized.
    assert_eq!(map_verse_name("x1"), ("other", "X1".to_string()));
    assert_eq!(map_verse_name("intro"), ("other", "Intro".to_string()));
}

#[test]
fn openlyrics_tolerates_prefixed_namespace() {
    // Same song but with an explicit prefix on every element.
    let xml = r#"<ol:song xmlns:ol="http://openlyrics.info/namespace/2009/song">
            <ol:properties><ol:titles><ol:title>Prefixed</ol:title></ol:titles></ol:properties>
            <ol:lyrics><ol:verse name="v1"><ol:lines>Line one</ol:lines></ol:verse></ol:lyrics>
        </ol:song>"#;
    let song = parse_openlyrics(xml).unwrap();
    assert_eq!(song.title, "Prefixed");
    assert_eq!(song.sections.len(), 1);
    assert_eq!(song.sections[0].text, "Line one");
}

#[test]
fn openlyrics_drops_empty_section_and_keeps_others() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
            <properties><titles><title>Has Empty</title></titles></properties>
            <lyrics>
              <verse name="v1"><lines>   </lines></verse>
              <verse name="v2"><lines>Real content</lines></verse>
            </lyrics>
        </song>"#;
    let song = parse_openlyrics(xml).unwrap();
    // The empty v1 is dropped, so only v2 remains.
    assert_eq!(song.sections.len(), 1);
    assert_eq!(song.sections[0].label, "Verse 2");
    assert_eq!(song.sections[0].text, "Real content");
}

#[test]
fn openlyrics_keeps_words_wrapped_so_a_reader_leaves_them_alone() {
    let song = parse_openlyrics(&ol_song("<![CDATA[Rock & Shield]]>", None)).unwrap();
    assert_eq!(song.title, "Rock & Shield");
    assert_eq!(song.sections[0].text, "Body of Rock & Shield");
}

#[test]
fn openlyrics_no_title_is_err() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
            <properties><titles></titles></properties>
            <lyrics><verse name="v1"><lines>hi</lines></verse></lyrics>
        </song>"#;
    assert_eq!(parse_openlyrics(xml).unwrap_err(), "it has no title");
    assert_eq!(parse_openlyrics(&ol_song("  ", Some(1))).unwrap_err(), "it has no title");
}

#[test]
fn openlyrics_no_sections_is_err() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
            <properties><titles><title>Empty Song</title></titles></properties>
            <lyrics></lyrics>
        </song>"#;
    assert_eq!(parse_openlyrics(xml).unwrap_err(), "it has no words");
}

#[test]
fn openlyrics_malformed_xml_is_err() {
    let damaged = [
        "<song><properties",
        "<song>5 &nosuch; loaves</song>",
        "<song version=1></song>",
        "<song></verse>",
        "",
    ];
    for xml in damaged {
        assert_eq!(parse_openlyrics(xml).unwrap_err(), "Hark can't read it, it may be damaged", "{xml}");
    }
    // Well-formed XML but wrong root.
    assert_eq!(parse_openlyrics("<notasong/>").unwrap_err(), "it isn't an OpenLyrics song");
}

/// A song whose one line sits inside `depth` tags of its own.
fn nested_song(depth: usize) -> String {
    format!(
        "<song><properties><titles><title>Deep</title></titles></properties>\
         <lyrics><verse name=\"v1\"><lines>{}hi{}</lines></verse></lyrics></song>",
        "<tag>".repeat(depth),
        "</tag>".repeat(depth),
    )
}

#[test]
fn openlyrics_with_tags_nested_without_end_is_refused_in_plain_words() {
    assert_eq!(parse_openlyrics(&nested_song(20)).unwrap().sections[0].text, "hi");
    let err = parse_openlyrics(&nested_song(200)).unwrap_err();
    assert_eq!(err, "not a song Hark can read, its tags are nested too deep");
}

// ── Archive walker (zip and dir) ─────────────────────────────────

/// A minimal valid `OpenLyrics` song with the given title and entry.
fn ol_song(title: &str, entry: Option<i64>) -> String {
    let songbook = match entry {
        Some(n) => format!("<songbooks><songbook entry=\"{n}\"/></songbooks>"),
        None => String::new(),
    };
    format!(
        r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
                <properties><titles><title>{title}</title></titles>{songbook}</properties>
                <lyrics><verse name="v1"><lines>Body of {title}</lines></verse></lyrics>
            </song>"#
    )
}

fn build_zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut buf = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(Cursor::new(&mut buf));
        let opts = zip::write::SimpleFileOptions::default();
        for (name, contents) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(contents.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    buf
}

#[test]
fn a_zip_that_cannot_be_opened_is_said_in_plain_words() {
    let whole = build_zip(&[("one.xml", "<song/>")]);
    let cut = &whole[..whole.len() / 2];
    assert_eq!(
        parse_openlyrics_zip(cut, &mut Vec::new(), &mut Vec::new()).unwrap_err(),
        "That isn't a zip file Hark can open. Download it again, or pick another."
    );
}

#[test]
fn a_song_that_unpacks_to_far_more_than_a_hymn_is_left_out() {
    let huge = "a".repeat(5 * 1024 * 1024);
    let zip = build_zip(&[("huge.xml", &huge), ("good.xml", &ol_song("Alpha", Some(1)))]);
    let (mut songs, mut errors) = (Vec::new(), Vec::new());
    parse_openlyrics_zip(&zip, &mut songs, &mut errors).unwrap();
    assert_eq!(songs.len(), 1);
    assert_eq!(errors, ["huge.xml: too big for a song"]);
}

#[test]
fn archive_zip_two_good_one_bad() {
    let good_b = ol_song("Bravo", Some(2));
    let good_a = ol_song("Alpha", Some(1));
    let zip = build_zip(&[
        ("songs/bravo.xml", &good_b),
        ("songs/alpha.xml", &good_a),
        ("songs/broken.xml", "<song><not-closed"),
        ("__MACOSX/._alpha.xml", "junk"),
        ("readme.txt", "ignored"),
    ]);

    let mut songs = Vec::new();
    let mut errors = Vec::new();
    parse_openlyrics_zip(&zip, &mut songs, &mut errors).unwrap();
    songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));

    // Two good songs, sorted by number. Alpha=1 comes before Bravo=2.
    assert_eq!(songs.len(), 2);
    assert_eq!(songs[0].title, "Alpha");
    assert_eq!(songs[1].title, "Bravo");
    // One error, for the broken file. The txt and __MACOSX entries don't count.
    assert_eq!(errors.len(), 1);
    assert!(errors[0].starts_with("broken.xml:"), "got {:?}", errors[0]);
}

#[test]
fn a_zip_picked_by_name_brings_in_its_whole_songs_and_names_the_damaged_one() {
    let mut buf = Vec::new();
    let mut zip = zip::ZipWriter::new(Cursor::new(&mut buf));
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.add_directory("songs.xml/", stored).unwrap();
    for title in ["Alpha", "Bravo"] {
        zip.start_file(format!("songs.xml/{title}.xml"), stored).unwrap();
        zip.write_all(ol_song(title, Some(1)).as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let body = b"Body of Bravo";
    let at = buf.windows(body.len()).position(|run| run == body).unwrap();
    buf[at] = b'X';

    let dir = temp_dir();
    let file = dir.join("Songs.ZIP");
    std::fs::write(&file, buf).unwrap();
    let (songs, errors) = parse_openlyrics_source(&file).unwrap();
    assert_eq!(songs.iter().map(|song| song.title.as_str()).collect::<Vec<_>>(), ["Alpha"]);
    assert_eq!(errors, ["Bravo.xml: Hark can't read it, it may be damaged"]);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn archive_dir_two_good_one_bad() {
    let dir = temp_dir();
    std::fs::write(dir.join("bravo.xml"), ol_song("Bravo", Some(2))).unwrap();
    std::fs::write(dir.join("alpha.xml"), ol_song("Alpha", Some(1))).unwrap();
    std::fs::write(dir.join("broken.xml"), "<song><nope").unwrap();
    std::fs::write(dir.join("notes.txt"), "ignored").unwrap();

    let (songs, errors) = parse_openlyrics_source(&dir).unwrap();
    assert_eq!(songs.len(), 2);
    assert_eq!(songs[0].title, "Alpha"); // already sorted by source walker
    assert_eq!(songs[1].title, "Bravo");
    assert_eq!(errors.len(), 1);
    assert!(errors[0].starts_with("broken.xml:"));
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn archive_dir_walks_one_level_of_subdirs() {
    let dir = temp_dir();
    let sub = dir.join("collection");
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::write(sub.join("song.xml"), ol_song("Nested", Some(5))).unwrap();
    std::fs::write(dir.join("top.xml"), ol_song("Top", Some(1))).unwrap();

    let (songs, errors) = parse_openlyrics_source(&dir).unwrap();
    assert!(errors.is_empty());
    assert_eq!(songs.len(), 2);
    let titles: Vec<&str> = songs.iter().map(|s| s.title.as_str()).collect();
    assert_eq!(titles, ["Top", "Nested"]); // sorted by number 1,5
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn archive_sorts_none_number_last() {
    // A song with no songbook entry has number None and sorts after numbered ones.
    let zip = build_zip(&[
        ("a.xml", &ol_song("Numbered", Some(3))),
        ("b.xml", &ol_song("Unnumbered", None)),
    ]);
    let mut songs = Vec::new();
    let mut errors = Vec::new();
    parse_openlyrics_zip(&zip, &mut songs, &mut errors).unwrap();
    songs.sort_by(|a, b| song_sort_key(a).cmp(&song_sort_key(b)));
    assert_eq!(songs[0].title, "Numbered");
    assert_eq!(songs[1].title, "Unnumbered");
    assert_eq!(songs[1].number, None);
}

// ── Encodings ────────────────────────────────────────────────────

/// `ol_song` with its XML declaration, one byte per letter.
fn latin1_song(declaration: &str, title: &str) -> Vec<u8> {
    format!("{declaration}{}", ol_song(title, Some(1)))
        .chars()
        .map(|c| u8::try_from(c).unwrap())
        .collect()
}

fn read_song(bytes: &[u8]) -> Result<String, String> {
    let (mut songs, mut errors) = (Vec::new(), Vec::new());
    push_openlyrics("song.xml", bytes, &mut songs, &mut errors);
    songs.pop().map(|s| s.title).ok_or_else(|| errors.remove(0))
}

#[test]
fn openlyrics_keeps_its_accents_in_the_encoding_it_names() {
    for name in ["ISO-8859-1", "windows-1252"] {
        let xml = latin1_song(&format!("<?xml version=\"1.0\" encoding=\"{name}\"?>"), "Écoute, Père");
        assert_eq!(read_song(&xml).unwrap(), "Écoute, Père", "{name}");
    }
    let wide = format!("\u{feff}<?xml version=\"1.0\" encoding=\"UTF-16\"?>{}", ol_song("Écoute", None));
    let wide: Vec<u8> = wide.encode_utf16().flat_map(u16::to_le_bytes).collect();
    assert_eq!(read_song(&wide).unwrap(), "Écoute");
    for plain in ["", "\u{feff}", "<?xml version=\"1.0\" encoding=\"UTF-8\"?>", "<?xml version=\"1.0\"?>"] {
        assert_eq!(read_song(format!("{plain}{}", ol_song("Ɛyɛ", None)).as_bytes()).unwrap(), "Ɛyɛ");
    }
}

#[test]
fn openlyrics_with_letters_hark_cannot_read_is_left_out_and_told() {
    let declared = ["", "<?xml version=\"1.0\" encoding=\"UTF-8\"?>", "<?xml version=\"1.0\" encoding=\"klingon\"?>"];
    for declaration in declared {
        let told = read_song(&latin1_song(declaration, "Écoute"));
        assert_eq!(
            told.unwrap_err(),
            "song.xml: Hark can't read some of its letters. Save it as UTF-8, then import it again.",
            "{declaration}"
        );
    }
}

/// Notepad and some exporters start a file with a mark nobody can see.
#[test]
fn a_byte_order_mark_is_not_part_of_a_hymn() {
    let dir = temp_dir();
    std::fs::write(dir.join("praise.txt"), "\u{feff}001 – Praise to the Lord\n1\nA line\n").unwrap();
    let (songs, _) = parse_txt_folder(&dir).unwrap();
    assert_eq!((songs[0].number, songs[0].title.as_str()), (Some(1), "Praise to the Lord"));

    let file = dir.join("hymnal.json");
    std::fs::write(&file, "\u{feff}{\"name\": \"Our Hymnal\", \"songs\": []}").unwrap();
    let (meta, ..) = parse_hark_json_full(&read_text(&file).unwrap()).unwrap();
    assert_eq!(meta.name, "Our Hymnal");
    std::fs::remove_dir_all(&dir).ok();
}

// ── Hark JSON ────────────────────────────────────────────────────

#[test]
fn hark_json_full_roundtrip_with_defaults() {
    let json = r#"{
            "name": "  My Hymns  ",
            "songs": [
                {
                    "number": 1,
                    "title": "First",
                    "sections": [
                        { "kind": "verse", "text": "v1 line a\nv1 line b" },
                        { "kind": "verse", "text": "v2 only" },
                        { "kind": "chorus", "text": "the chorus" },
                        { "kind": "weird", "text": "odd kind" },
                        { "kind": "verse", "label": "Custom", "text": "explicit label" }
                    ]
                }
            ]
        }"#;
    let (meta, songs) = parse_hark_json(json).unwrap();
    // The name is trimmed, language defaults to "en", family is None.
    assert_eq!(meta.name, "My Hymns");
    assert_eq!(meta.language, "en");
    assert_eq!(meta.family, None);

    assert_eq!(songs.len(), 1);
    let s = &songs[0];
    assert_eq!(s.number, Some(1));
    assert_eq!(s.sections.len(), 5);
    assert_eq!(s.sections[0].label, "Verse 1");
    assert_eq!(s.sections[1].label, "Verse 2");
    assert_eq!(s.sections[2].label, "Chorus");
    // An unknown kind becomes "other" with the derived label "Section".
    assert_eq!(s.sections[3].kind, "other");
    assert_eq!(s.sections[3].label, "Section");
    // An explicit label wins, but the ordinal still advances. This is the 3rd verse.
    assert_eq!(s.sections[4].label, "Custom");
    assert_eq!(s.sections[4].kind, "verse");
}

#[test]
fn hark_json_section_kind_default_is_verse() {
    let json = r#"{ "name": "X", "songs": [
            { "title": "T", "sections": [ { "text": "no kind given" } ] }
        ]}"#;
    let (_meta, songs) = parse_hark_json(json).unwrap();
    assert_eq!(songs[0].sections[0].kind, "verse");
    assert_eq!(songs[0].sections[0].label, "Verse 1");
}

#[test]
fn hark_json_drops_empty_text_section() {
    let json = r#"{ "name": "X", "songs": [
            { "title": "T", "sections": [
                { "kind": "verse", "text": "   \n  " },
                { "kind": "verse", "text": "kept" }
            ] }
        ]}"#;
    let (_meta, songs) = parse_hark_json(json).unwrap();
    assert_eq!(songs[0].sections.len(), 1);
    assert_eq!(songs[0].sections[0].text, "kept");
    // The kept section is the only one, so its ordinal is 1.
    assert_eq!(songs[0].sections[0].label, "Verse 1");
}

#[test]
fn hark_json_song_with_no_sections_skipped() {
    let json = r#"{ "name": "X", "songs": [
            { "title": "Good", "sections": [ { "text": "fine" } ] },
            { "title": "Bad", "sections": [] },
            { "title": "AlsoBad", "sections": [ { "text": "  " } ] }
        ]}"#;
    let (_meta, songs, errs) = parse_hark_json_full(json).unwrap();
    // Only the good song survives.
    assert_eq!(songs.len(), 1);
    assert_eq!(songs[0].title, "Good");
    // Both bad songs show up by title in the errors list.
    assert_eq!(errs, ["Bad: it has no words", "AlsoBad: it has no words"]);
}

#[test]
fn hark_json_family_and_language_honored() {
    let json = r#"{ "name": "X", "language": "fr", "family": "sda", "songs": [
            { "title": "T", "sections": [ { "text": "x" } ] }
        ]}"#;
    let (meta, _songs) = parse_hark_json(json).unwrap();
    assert_eq!(meta.language, "fr");
    assert_eq!(meta.family, Some("sda".to_string()));
}

#[test]
fn hark_json_empty_name_is_err() {
    let json = r#"{ "name": "   ", "songs": [] }"#;
    let said = "The hymnal in that file has no name. Add one to the file, then import it again.";
    assert_eq!(parse_hark_json(json).err().unwrap(), said);
}

#[test]
fn hark_json_invalid_is_err() {
    for json in ["{ not valid", "", "[1, 2]", r#"{ "songs": [] }"#, r#"{ "name": "Ours", "songs": "#] {
        let said = parse_hark_json(json).err().unwrap();
        assert_eq!(said, "That isn't a hymnal Hark can open. It may be damaged. Pick another, or save it again.");
    }
}

#[test]
fn hark_json_song_with_no_title_is_named_by_its_place() {
    let json = r#"{ "name": "X", "songs": [
            { "title": "Good", "sections": [ { "text": "fine" } ] },
            { "title": " ", "sections": [ { "text": "words" } ] }
        ]}"#;
    let (_meta, songs, errs) = parse_hark_json_full(json).unwrap();
    assert_eq!(songs.len(), 1);
    assert_eq!(errs, ["Song 2: it has no title"]);
}

// ── TXT folder, SDA raw-text rules ───────────────────────────────

#[test]
fn txt_folder_parses_sda_rules() {
    let dir = temp_dir();
    // 001 has a numbered title line, a "1" stanza marker and a Refrain marker.
    std::fs::write(
        dir.join("001.txt"),
        "001 – Praise to the Lord\n\n1\nPraise to the Lord, the Almighty\nThe King of creation\n\nRefrain\nO praise Him! O praise Him!\n",
    )
    .unwrap();
    // 002 has no number on the title and no "1" marker. It gets an implicit
    // Verse 1, and the number comes from the file name.
    std::fs::write(
        dir.join("002.txt"),
        "Just a Title\nFirst body line\nSecond body line\n",
    )
    .unwrap();
    // 010 has a numbered "Chorus 2" marker.
    std::fs::write(
        dir.join("010.txt"),
        "010 — Tenth Hymn\n\n1\nStanza one\n\nChorus 2\nThe second chorus\n",
    )
    .unwrap();

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert!(errors.is_empty(), "unexpected errors: {errors:?}");
    assert_eq!(songs.len(), 3);

    // Sorted by number: 1, 2, 10.
    let h1 = &songs[0];
    assert_eq!(h1.number, Some(1));
    assert_eq!(h1.title, "Praise to the Lord");
    assert_eq!(h1.sections.len(), 2);
    assert_eq!(h1.sections[0].label, "Verse 1");
    assert_eq!(h1.sections[0].kind, "verse");
    assert_eq!(
        h1.sections[0].text,
        "Praise to the Lord, the Almighty\nThe King of creation"
    );
    assert_eq!(h1.sections[1].label, "Refrain");
    assert_eq!(h1.sections[1].kind, "refrain");
    assert_eq!(h1.sections[1].text, "O praise Him! O praise Him!");

    let h2 = &songs[1];
    assert_eq!(h2.number, Some(2), "number from filename fallback");
    assert_eq!(h2.title, "Just a Title");
    // Implicit Verse 1 wraps the body lines.
    assert_eq!(h2.sections.len(), 1);
    assert_eq!(h2.sections[0].label, "Verse 1");
    assert_eq!(h2.sections[0].text, "First body line\nSecond body line");

    let h3 = &songs[2];
    assert_eq!(h3.number, Some(10));
    assert_eq!(h3.title, "Tenth Hymn");
    assert_eq!(h3.sections[1].label, "Chorus 2");
    assert_eq!(h3.sections[1].kind, "chorus");

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn txt_folder_skips_unparseable_files() {
    let dir = temp_dir();
    std::fs::write(dir.join("001.txt"), "001 – Good\n1\nA line\n").unwrap();
    // An empty file has no title and no sections, so it's skipped with an error.
    std::fs::write(dir.join("002.txt"), "   \n\n  \n").unwrap();

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert_eq!(songs.len(), 1);
    assert_eq!(songs[0].title, "Good");
    assert_eq!(errors, ["002.txt: it has no title"]);
    std::fs::remove_dir_all(&dir).ok();
}

/// Songs people type themselves have headings and no title line.
#[test]
fn a_song_that_starts_with_a_heading_is_named_after_its_file() {
    let dir = temp_dir();
    let words = "Verse 1\nCome and sing\n\nChorus:\nSing it out\n\nVerse 2\nCome again\n";
    std::fs::write(dir.join("012 - Come And Sing.txt"), words).unwrap();
    std::fs::write(dir.join("013.txt"), "1\nWe walk by faith\nand not by sight\n").unwrap();
    std::fs::write(dir.join("Morning Song.txt"), "\n[no heading]\nLight\n").unwrap();

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert_eq!(errors, Vec::<String>::new());
    let named: Vec<_> = songs.iter().map(|s| (s.number, s.title.as_str())).collect();
    assert_eq!(named, [(Some(12), "Come And Sing"), (Some(13), "We walk by faith"), (None, "[no heading]")]);
    let sections = |song: usize| -> Vec<_> {
        songs[song].sections.iter().map(|s| (s.label.as_str(), s.kind.as_str(), s.text.as_str())).collect()
    };
    assert_eq!(
        sections(0),
        [("Verse 1", "verse", "Come and sing"), ("Chorus", "chorus", "Sing it out"), ("Verse 2", "verse", "Come again")]
    );
    assert_eq!(sections(1), [("Verse 1", "verse", "We walk by faith\nand not by sight")]);
    std::fs::remove_dir_all(&dir).ok();
}

/// A file often opens with its hymn's own number on a line alone.
#[test]
fn a_song_that_starts_with_its_own_number_has_no_verse_of_that_number() {
    let dir = temp_dir();
    let write = |name: &str, words: &str| std::fs::write(dir.join(name), words).unwrap();
    write("1.txt", "1\nPraise to the Lord\n\n1\nPraise to the Lord, the Almighty\n");
    write("2.txt", "2\n\n1\nWe walk by faith\n\n2\nHelp us then\n");
    write("245.txt", "245\nHoly Holy Holy\n\n1\nLord God Almighty\n\n2\nAll the saints\n");
    write("300 Rock of Ages.txt", "300\n\n1\nCleft for me\n");

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert_eq!(errors, Vec::<String>::new());
    let read: Vec<_> = songs
        .iter()
        .map(|s| {
            let sections: Vec<_> = s.sections.iter().map(|x| (x.label.as_str(), x.text.as_str())).collect();
            (s.number, s.title.as_str(), sections)
        })
        .collect();
    assert_eq!(
        read,
        [
            (Some(1), "Praise to the Lord", vec![("Verse 1", "Praise to the Lord, the Almighty")]),
            (Some(2), "We walk by faith", vec![("Verse 1", "We walk by faith"), ("Verse 2", "Help us then")]),
            (Some(245), "Holy Holy Holy", vec![("Verse 1", "Lord God Almighty"), ("Verse 2", "All the saints")]),
            (Some(300), "Rock of Ages", vec![("Verse 1", "Cleft for me")]),
        ]
    );
    std::fs::remove_dir_all(&dir).ok();
}

/// The "1" on top of hymn 1 can be its first verse. Read as the hymn's number, it would
/// make the first line sung the title and take it out of the verse.
#[test]
fn hymn_one_that_opens_on_its_first_verse_keeps_that_verses_first_line() {
    let dir = temp_dir();
    std::fs::write(dir.join("1.txt"), "1\nWe walk by faith\nand not by sight\n\n2\nHelp us then\n").unwrap();

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert_eq!(errors, Vec::<String>::new());
    assert_eq!((songs[0].number, songs[0].title.as_str()), (Some(1), "We walk by faith"));
    let sections: Vec<_> = songs[0].sections.iter().map(|s| (s.label.as_str(), s.text.as_str())).collect();
    assert_eq!(sections, [("Verse 1", "We walk by faith\nand not by sight"), ("Verse 2", "Help us then")]);
    std::fs::remove_dir_all(&dir).ok();
}

/// "12a.txt" is the second hymn numbered 12, not a hymn called "a".
#[test]
fn a_letter_after_the_number_in_a_file_name_is_not_the_title() {
    let dir = temp_dir();
    std::fs::write(dir.join("12a.txt"), "1\nAbide with me\n").unwrap();

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert_eq!(errors, Vec::<String>::new());
    assert_eq!((songs[0].number, songs[0].title.as_str()), (Some(12), "Abide with me"));
    std::fs::remove_dir_all(&dir).ok();
}

/// Old Notepad files are in the computer's own letters, and "Unicode" ones in UTF-16.
#[test]
fn a_text_song_in_other_letters_is_read_or_told_plainly() {
    let dir = temp_dir();
    let song = "Père éternel\n1\nÉcoute\n";
    let wide: Vec<u8> = format!("\u{feff}{song}").encode_utf16().flat_map(u16::to_le_bytes).collect();
    let old: Vec<u8> = song.chars().map(|c| u8::try_from(u32::from(c)).unwrap()).collect();
    std::fs::write(dir.join("1.txt"), wide).unwrap();
    std::fs::write(dir.join("2.txt"), old).unwrap();

    let (songs, errors) = parse_txt_folder(&dir).unwrap();
    assert_eq!(songs.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["Père éternel"]);
    assert_eq!(
        errors,
        ["2.txt: Hark can't read some of its letters. Save it as UTF-8, then import it again."]
    );
    std::fs::remove_dir_all(&dir).ok();
}

// ── ImportResult serde ───────────────────────────────────────────

#[test]
fn import_result_serializes_camel_case() {
    let r = ImportResult {
        slug: "user-abc".to_string(),
        name: "Mine".to_string(),
        imported: 3,
        skipped: 1,
        errors: vec!["x.xml: boom".to_string()],
    };
    let json = serde_json::to_string(&r).unwrap();
    // Check that the JSON uses the documented field names.
    assert!(json.contains("\"slug\":\"user-abc\""));
    assert!(json.contains("\"name\":\"Mine\""));
    assert!(json.contains("\"imported\":3"));
    assert!(json.contains("\"skipped\":1"));
    assert!(json.contains("\"errors\":[\"x.xml: boom\"]"));
}

#[test]
fn cap_errors_truncates_with_summary() {
    let errors: Vec<String> = (0..25).map(|i| format!("err {i}")).collect();
    let capped = cap_errors(errors);
    assert_eq!(capped.len(), MAX_ERRORS + 1);
    assert_eq!(capped[MAX_ERRORS], "…and 5 more");
    // Under the cap, the list is unchanged.
    let small = cap_errors(vec!["only".to_string()]);
    assert_eq!(small, vec!["only".to_string()]);
}

// ── Regression tests ─────────────────────────────────────────────

/// Pretty-printed <lines> with leading indentation come out trimmed.
#[test]
fn openlyrics_indented_lines_are_trimmed() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Amazing Grace</title></titles></properties>
  <lyrics>
    <verse name="v1">
      <lines>
        Amazing grace how sweet the sound
        That saved a wretch like me
      </lines>
    </verse>
  </lyrics>
</song>"#;
    let song = parse_openlyrics(xml).unwrap();
    let text = &song.sections[0].text;
    for line in text.lines() {
        assert!(
            !line.starts_with(' ') && !line.starts_with('\t'),
            "line has leading whitespace: {line:?}"
        );
    }
    assert_eq!(
        text,
        "Amazing grace how sweet the sound\nThat saved a wretch like me"
    );
}

/// `&amp;` and `&#8217;` inside a line keep their place and the spaces
/// around them.
#[test]
fn openlyrics_entities_keep_the_line_whole() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Bread &amp; Wine</title></titles></properties>
  <lyrics>
    <verse name="v1"><lines>Bread &amp; wine<br/>Jesus&#8217; blood &lt;x2&gt;</lines></verse>
  </lyrics>
</song>"#;
    let song = parse_openlyrics(xml).unwrap();
    assert_eq!(song.title, "Bread & Wine");
    assert_eq!(
        song.sections[0].text,
        "Bread & wine\nJesus\u{2019} blood <x2>"
    );
}

/// A <comment> inside <lines> is dropped. Text around and after it is kept.
#[test]
fn openlyrics_comment_in_lines_excluded() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>T</title></titles></properties>
  <lyrics>
    <verse name="v1">
      <lines>Sing to the Lord<comment>optional choir note</comment> all the earth</lines>
    </verse>
  </lyrics>
</song>"#;
    let song = parse_openlyrics(xml).unwrap();
    let text = &song.sections[0].text;
    assert!(!text.contains("optional"), "comment text leaked: {text:?}");
    assert!(!text.contains("choir"), "comment text leaked: {text:?}");
    assert!(
        text.contains("Sing to the Lord"),
        "pre-comment text missing: {text:?}"
    );
    assert!(
        text.contains("all the earth"),
        "post-comment text missing: {text:?}"
    );
}

/// Verses that share a name across languages get labels that tell them apart.
#[test]
fn openlyrics_lang_variant_duplicate_verse_labels() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Multilingual</title></titles></properties>
  <lyrics>
    <verse name="v1" lang="he">
      <lines>Hebrew text</lines>
    </verse>
    <verse name="v1" lang="he" translit="yes">
      <lines>Transliterated Hebrew</lines>
    </verse>
    <verse name="v1" lang="en">
      <lines>English text</lines>
    </verse>
  </lyrics>
</song>"#;
    let song = parse_openlyrics(xml).unwrap();
    assert_eq!(song.sections.len(), 3);
    // Document order is kept and labels carry the lang/translit suffix.
    assert_eq!(song.sections[0].label, "Verse 1 (he)");
    assert_eq!(song.sections[0].text, "Hebrew text");
    assert_eq!(song.sections[1].label, "Verse 1 (he, translit)");
    assert_eq!(song.sections[1].text, "Transliterated Hebrew");
    assert_eq!(song.sections[2].label, "Verse 1 (en)");
    assert_eq!(song.sections[2].text, "English text");
}

/// A single <verse name="v1"> with no duplicates and no lang keeps the bare label.
#[test]
fn openlyrics_single_verse_no_lang_keeps_bare_label() {
    let xml = r#"<song xmlns="http://openlyrics.info/namespace/2009/song">
  <properties><titles><title>Simple</title></titles></properties>
  <lyrics>
    <verse name="v1">
      <lines>Just one verse</lines>
    </verse>
  </lyrics>
</song>"#;
    let song = parse_openlyrics(xml).unwrap();
    assert_eq!(song.sections.len(), 1);
    assert_eq!(song.sections[0].label, "Verse 1");
}

#[test]
fn a_hymnal_pack_reads_every_hymnal_in_it() {
    let song = r#"{"number":1,"title":"Praise","sections":[{"kind":"verse","label":"1","text":"Praise him"}]}"#;
    let pack = format!(
        r#"{{"format":1,"hymnals":[
                {{"slug":"pcg-twi","name":"Presbyterian Hymnal (Twi)","language":"tw","family":"pcg","songs":[{song}]}},
                {{"slug":"pcg","name":"Presbyterian Hymnal","language":"en","family":"pcg","songs":[{song}]}}
            ]}}"#
    );
    let hymnals = parse_hymnal_pack(pack.as_bytes(), "pcg").unwrap();
    assert_eq!(
        hymnals.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(),
        ["pcg-twi", "pcg"]
    );
    assert_eq!(hymnals[0].meta.language, "tw");
    assert_eq!(hymnals[1].meta.family.as_deref(), Some("pcg"));
    assert_eq!(hymnals[1].songs.len(), 1);
}

#[test]
fn a_hymnal_pack_refuses_what_it_cant_trust() {
    let one = |slug: &str, songs: &str| {
        format!(
            r#"{{"format":1,"hymnals":[{{"slug":"{slug}","name":"Book","language":"en","songs":[{songs}]}}]}}"#
        )
    };
    let song = r#"{"number":1,"title":"Praise","sections":[{"kind":"verse","label":"1","text":"Praise him"}]}"#;
    assert!(parse_hymnal_pack(one("nch", song).as_bytes(), "nch").is_ok());
    // Another book's slug, a book with no hymns, a newer format, junk.
    assert!(parse_hymnal_pack(one("sda", song).as_bytes(), "nch").is_err());
    assert!(parse_hymnal_pack(one("nchx", song).as_bytes(), "nch").is_err());
    assert!(parse_hymnal_pack(one("nch", "").as_bytes(), "nch").is_err());
    assert!(parse_hymnal_pack(br#"{"format":2,"hymnals":[]}"#, "nch")
        .unwrap_err()
        .contains("Update Hark"));
    assert!(parse_hymnal_pack(br#"{"format":1,"hymnals":[]}"#, "nch").is_err());
    assert!(parse_hymnal_pack(b"<html>", "nch").is_err());
}

// ── The commands ─────────────────────────────────────────────────

/// What `list_hymnals` says of the hymnal the operator added: its name and how many songs.
fn added(hark: &Hark) -> Vec<(String, i64)> {
    let listed = hark.ask("list_hymnals", json!({})).unwrap();
    let added = listed.as_array().unwrap().iter().filter(|h| h["builtin"] == false);
    added.map(|h| (h["name"].as_str().unwrap().to_owned(), h["songCount"].as_i64().unwrap())).collect()
}

#[test]
fn each_kind_of_hymnal_comes_in_takes_a_new_name_and_goes() {
    let (db, _bundled, _user) = hark_bible::testing::fixture();
    let hark = Hark::new();
    crate::state::lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db =
        Some(std::sync::Arc::new(db));
    let (json_file, folder) = (hark.folder.join("ours.json"), hark.folder.join("txt"));
    let xml = hark.folder.join("song.xml");
    let one = r#"{ "number": 1, "title": "Praise", "sections": [{ "text": "Praise him" }] }"#;
    std::fs::write(&json_file, format!(r#"{{ "name": "Ours", "songs": [{one}, {{ "title": "Empty" }}] }}"#)).unwrap();
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("007.txt"), "7. Bright Morning\n\n1\nBright morning star\n").unwrap();
    std::fs::write(&xml, FULL_OL).unwrap();

    let ways = [
        ("import_hark_hymnal", json!({ "path": json_file }), "Ours", 1),
        ("import_hark_hymnal", json!({ "path": folder, "name": " Sunday " }), "Sunday", 0),
        ("import_openlyrics", json!({ "path": xml, "name": " Choir " }), "Choir", 0),
    ];
    for (command, asked, name, skipped) in ways {
        let done = hark.ask(command, asked).unwrap();
        assert_eq!((&done["name"], &done["imported"], &done["skipped"]), (&json!(name), &json!(1), &json!(skipped)));
        assert_eq!(done["errors"].as_array().unwrap().len(), skipped);
        assert_eq!(added(&hark), [(name.to_owned(), 1)]);
        hark.ask("rename_hymnal", json!({ "slug": done["slug"], "name": "Youth" })).unwrap();
        assert_eq!(added(&hark), [("Youth".to_owned(), 1)]);
        hark.ask("delete_hymnal", json!({ "slug": done["slug"] })).unwrap();
        assert_eq!(added(&hark), []);
    }
    // Hark's own hymnal can be neither renamed nor deleted.
    assert!(hark.ask("rename_hymnal", json!({ "slug": "sda", "name": "Youth" })).is_err());
    assert!(hark.ask("delete_hymnal", json!({ "slug": "sda" })).is_err());
}

#[test]
fn an_import_that_brings_nothing_adds_no_hymnal() {
    let (db, _bundled, _user) = hark_bible::testing::fixture();
    let hark = Hark::new();
    crate::state::lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db =
        Some(std::sync::Arc::new(db));
    let empty = hark.folder.join("empty.json");
    let songs = json!([{ "title": "Praise" }, { "title": "Grace" }, { "title": "Peace" }]);
    std::fs::write(&empty, json!({ "name": "Ours", "songs": songs }).to_string()).unwrap();
    let gone = hark.folder.join("gone.xml");

    let why = |command, asked| hark.ask(command, asked).unwrap_err().as_str().unwrap().to_owned();
    let said = why("import_hark_hymnal", json!({ "path": empty }));
    assert_eq!(said, "It has no songs Hark can read. Praise: it has no words (+2 more)");
    let folder: &std::path::Path = &hark.folder;
    let said = why("import_hark_hymnal", json!({ "path": folder }));
    assert_eq!(said, "Give the hymnal a name, then import it again.");
    let said = why("import_hark_hymnal", json!({ "path": folder, "name": "Ours" }));
    assert_eq!(said, "It has no songs Hark can read.", "a folder with no text files");
    let said = why("import_openlyrics", json!({ "path": gone, "name": "  " }));
    assert_eq!(said, "Give the hymnal a name, then import it again.");
    let said = why("import_openlyrics", json!({ "path": empty, "name": "Choir" }));
    assert_eq!(said, "Hark can't read songs from empty.json. Pick a .zip, an .xml or a folder.");
    let said = why("import_openlyrics", json!({ "path": gone, "name": "Choir" }));
    assert!(said.contains("gone.xml"), "{said}");
    assert_eq!(added(&hark), []);
}

/// The corrected file takes the old hymnal's place, but only when the operator says so.
#[test]
fn a_hymnal_imported_again_can_take_the_place_of_the_first() {
    let (db, _bundled, _user) = hark_bible::testing::fixture();
    let hark = Hark::new();
    crate::state::lock_or_recover(&hark.app.state::<Mutex<AppState>>()).bible_db =
        Some(std::sync::Arc::new(db));
    let file = hark.folder.join("ours.json");
    let write = |name: &str, title: &str, words: &str| {
        let songs = json!([{ "number": 1, "title": title, "sections": [{ "text": words }] }]);
        std::fs::write(&file, json!({ "name": name, "songs": songs }).to_string()).unwrap();
    };
    let import = |choice: serde_json::Value| {
        hark.ask("import_hark_hymnal", json!({ "path": file, "choice": choice }))
    };
    let song = |slug: &serde_json::Value| {
        let songs = hark.ask("list_songs", json!({ "hymnal": slug, "limit": 9 })).unwrap();
        hark.ask("get_song", json!({ "hymnal": slug, "id": songs[0]["id"] })).unwrap()
    };

    write("Our songs", "Morning Song", "Morning breks");
    let first = import(json!(null)).unwrap();
    let before = song(&first["slug"]);

    // The same name again asks first, and nothing has changed.
    write("our Songs ", "Morning Song", "Morning breaks");
    let asked = import(json!(null)).unwrap();
    assert_eq!(asked["same"]["slug"], first["slug"]);
    assert_eq!((&asked["same"]["songCount"], &asked["imported"]), (&json!(1), &json!(1)));
    assert_eq!(added(&hark), [("Our songs".to_owned(), 1)]);
    assert_eq!(song(&first["slug"]), before);

    // Replaced: one hymnal, the same song, the new words.
    let done = import(json!({ "replace": first["slug"] })).unwrap();
    assert_eq!(done["slug"], first["slug"]);
    assert_eq!(added(&hark), [("our Songs".to_owned(), 1)]);
    let after = song(&first["slug"]);
    assert_eq!(after["id"], before["id"]);
    assert_eq!(after["sections"][0]["text"], "Morning breaks");

    let both = import(json!({ "replace": null })).unwrap();
    assert_ne!(both["slug"], first["slug"]);
    assert_eq!(added(&hark).len(), 2);

    // A hymnal that came with Hark is neither asked about nor replaced.
    write("SDA Hymnal", "Morning Song", "Morning breaks");
    assert!(import(json!({ "replace": "sda" })).unwrap_err().as_str().unwrap().contains("only an imported"));
    assert_eq!(import(json!(null)).unwrap()["imported"], 1);
    assert_eq!(added(&hark).len(), 3);
}
