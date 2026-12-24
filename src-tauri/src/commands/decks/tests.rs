//! Decks as the page saves, opens and clears them.

use std::time::SystemTime;

use hark_decks::media_dir;
use serde_json::{json, Value};

use super::*;
use crate::test_app::Hark;

const PNG: &str = "data:image/png;base64,aGk=";

/// A deck as the page sends it, with `picture` on its one slide.
fn save(id: &str, picture: &str) -> Value {
    let slide = json!({ "id": "s1", "elements": [{ "type": "image", "src": picture }] });
    let deck = json!({ "id": id, "title": id, "updatedAt": 1, "slides": [slide] });
    json!({ "id": id, "json": deck.to_string() })
}

fn write(hark: &Hark, saves: &[Value], deletes: &[&str], order: &[&str]) -> Value {
    hark.ask("decks_write", json!({ "saves": saves, "deletes": deletes, "order": order })).unwrap()
}

/// What Hark finds as it starts, with the ids of the decks in place of the decks.
fn open(hark: &Hark) -> Value {
    let mut opened = hark.ask("decks_open", json!({})).unwrap();
    for deck in opened["decks"].as_array_mut().unwrap() {
        let read: Value = serde_json::from_str(deck.as_str().unwrap()).unwrap();
        *deck = read["id"].clone();
    }
    opened
}

/// Store `picture` as Hark does for a deck, long enough ago for a sweep to look at it.
fn old_picture(hark: &Hark, picture: &str) -> String {
    let stored = hark.ask("media_from_data_urls", json!({ "urls": [picture] })).unwrap();
    let name = stored[0].as_str().unwrap().to_owned();
    let file = std::fs::File::options().write(true).open(hark.folder.join(&name)).unwrap();
    file.set_modified(SystemTime::now() - SWEEP_AGE * 2).unwrap();
    name
}

#[test]
fn decks_come_back_in_the_order_they_were_left() {
    let hark = Hark::new();
    assert_eq!(open(&hark), json!({ "decks": [], "skipped": [], "moved": 0 }));
    let saved = write(&hark, &[save("a", ""), save("b", ""), save("c", "")], &[], &["c", "a", "b"]);
    assert_eq!(saved, json!({ "failed": [], "indexError": null }));
    assert_eq!(open(&hark)["decks"], json!(["c", "a", "b"]));

    write(&hark, &[], &["a"], &["b", "c"]);
    assert_eq!(open(&hark)["decks"], json!(["b", "c"]));
}

#[test]
fn one_bad_deck_holds_back_no_other() {
    let hark = Hark::new();
    let mut wrong = save("a", "");
    wrong["id"] = json!("../a");
    let saved = write(&hark, &[wrong, save("b", ""), save("c", "")], &[], &["b", "c"]);
    let failed = saved["failed"].as_array().unwrap();
    assert_eq!(failed.len(), 1);
    assert_eq!(failed[0]["id"], "../a");
    assert_ne!(failed[0]["error"], "");

    std::fs::write(hark.folder.join("decks").join("b").join("deck.json"), "{\"id\":").unwrap();
    assert_eq!(open(&hark), json!({ "decks": ["c"], "skipped": [{ "id": "b", "title": "b" }], "moved": 0 }));
}

/// Hark kept every deck in one file once. It is read one time and set aside, never deleted.
#[test]
fn the_old_library_is_moved_once_and_kept() {
    let hark = Hark::new();
    let deck = |id| json!({ "id": id, "title": id, "slides": [{ "id": "s1", "src": PNG }] });
    let old = json!({ "items": [deck("one"), deck("two")] }).to_string();
    let (file, aside) = (hark.folder.join(LEGACY_LIBRARY), hark.folder.join("presentations-library.v2.json"));
    std::fs::write(&file, &old).unwrap();
    assert_eq!(open(&hark), json!({ "decks": ["one", "two"], "skipped": [], "moved": 2 }));
    assert_eq!(std::fs::read_to_string(&aside).unwrap(), old);
    assert_eq!(std::fs::read_dir(media_dir(&hark.folder)).unwrap().count(), 1);

    // An older Hark run beside this one writes the file again.
    std::fs::write(&file, json!({ "items": [deck("three")] }).to_string()).unwrap();
    assert_eq!(open(&hark), json!({ "decks": ["one", "two"], "skipped": [], "moved": 0 }));
    assert!(!file.exists());
    assert_eq!(std::fs::read_to_string(&aside).unwrap(), old);
}

/// A picture that can't be stored is marked at its own place, so no other lands on its slide.
#[test]
fn each_picture_gets_its_own_answer() {
    let hark = Hark::new();
    let urls = json!([PNG, "https://example.com/a.png", "data:image/svg+xml;base64,PHN2Zy8+"]);
    let stored = hark.ask("media_from_data_urls", json!({ "urls": urls })).unwrap();
    let ends = |at: usize, with: &str| stored[at].as_str().is_some_and(|name| name.ends_with(with));
    assert!(ends(0, ".png") && stored[1].is_null() && ends(2, ".svg"), "{stored}");

    let library = hark.folder.join("media");
    std::fs::create_dir(&library).unwrap();
    std::fs::write(library.join("Cross.PNG"), b"hi").unwrap();
    let names = json!(["gone.png", "Cross.PNG", "../decks/index.json"]);
    let found = hark.ask("media_from_library", json!({ "names": names })).unwrap();
    // The same picture as the first one above, so it is stored once.
    assert_eq!(found, json!([null, stored[0], null]));
}

#[test]
fn clearing_up_keeps_every_picture_a_deck_or_a_screen_shows() {
    let hark = Hark::new();
    let picture = |text: &str| old_picture(&hark, &format!("data:image/png,{text}"));
    let (deck, live, stage, unused) = (picture("deck"), picture("live"), picture("stage"), picture("none"));
    let young = hark.ask("media_from_data_urls", json!({ "urls": [PNG] })).unwrap();
    write(&hark, &[save("a", &deck)], &[], &["a"]);
    hark.ask("set_live_output", json!({ "payload": { "image": live } })).unwrap();
    hark.ask("set_stage_data", json!({ "payload": { "next": { "image": stage } } })).unwrap();

    assert_eq!(hark.ask("media_sweep", json!({})).unwrap(), 1);
    assert!(!hark.folder.join(&unused).exists());
    for name in [&deck, &live, &stage, young[0].as_str().unwrap()] {
        assert!(hark.folder.join(name).exists(), "{name}");
    }
}

#[test]
fn a_removed_file_goes_only_when_nothing_shows_or_names_it() {
    let hark = Hark::new();
    let file = |name: &str| hark.folder.join("media").join(name).to_string_lossy().into_owned();
    let (live, stage, theme, unused) = (file("live.mp4"), file("stage.png"), file("theme.jpg"), file("none.mp4"));
    hark.ask("set_live_output", json!({ "payload": { "video": live } })).unwrap();
    hark.ask("set_stage_data", json!({ "payload": { "next": stage } })).unwrap();
    std::fs::write(hark.folder.join("themes.json"), json!({ "background": theme }).to_string()).unwrap();
    let left = hark.ask("unused_media", json!({ "paths": [live, stage, theme, unused] })).unwrap();
    assert_eq!(left, json!([unused]));
    assert_eq!(hark.ask("media_root", json!({})).unwrap(), *hark.folder.to_string_lossy());
}
