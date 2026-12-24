//! Bibles and hymnals to add with one press. The list and the files live in
//! the public hark-packs repository, built by `data/build-bible-packs.py` and
//! `data/build-hymnal-packs.py`. Each file is small (a few MB at most), so it
//! downloads into memory, is checked against the list's sha256, and goes into
//! the user database.

use std::collections::HashSet;
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::commands::hymnal_import::parse_hymnal_pack;
use crate::events::EVENT_PACK_DOWNLOAD;
use crate::state::{
    bible_change, bible_db, lasting_db, lock_or_recover, off_workers, AppState,
};
use hark_bible::{BiblePack, HymnalInfo, NewHymnal, Translation};

const CATALOGUE_URL: &str =
    "https://raw.githubusercontent.com/harkworship/hark-packs/main/catalogue.json";
/// The catalogue format this Hark reads.
const CATALOGUE_FORMAT: u32 = 1;
/// No Bible or hymnal comes near this, packed or unpacked. It stops a bad list or file
/// from filling memory.
const MOST_BYTES: u64 = 64 * 1024 * 1024;
/// The list is a few KB. This is far past any real one.
const CATALOGUE_MOST_BYTES: usize = 1024 * 1024;
/// How long the list may take in all, so Add Bibles never waits for ever.
const CATALOGUE_WAIT: Duration = Duration::from_secs(30);
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct CatalogueBible {
    pub abbreviation: String,
    pub title: String,
    pub language: String,
    pub license: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

/// A hymnal pack. One pack can hold a book in more than one language, as a
/// family, like the Presbyterian Hymnal in Twi and English.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct CatalogueHymnal {
    /// The slug of the pack's first hymnal. The others start with `id-`.
    pub id: String,
    pub name: String,
    /// Every language in the pack, first one first.
    pub languages: Vec<String>,
    pub license: String,
    /// Hymns in the first hymnal.
    pub songs: u32,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

/// The list. Older lists have no hymnals.
#[derive(Deserialize, Serialize, Clone, Default, Debug, PartialEq)]
pub struct PackList {
    pub bibles: Vec<CatalogueBible>,
    #[serde(default)]
    pub hymnals: Vec<CatalogueHymnal>,
}

#[derive(Deserialize)]
struct Catalogue {
    format: u32,
    #[serde(flatten)]
    list: PackList,
}

/// The list as last fetched, and the packs downloading now, as
/// `bible:ABBR` or `hymnal:id`.
#[derive(Default)]
pub struct Packs {
    catalogue: Mutex<PackList>,
    adding: Mutex<HashSet<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    /// `bible:ABBR` or `hymnal:id`.
    pack: &'a str,
    received: u64,
    total: u64,
    /// "download", then "install" while it goes into the database.
    stage: &'static str,
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        // Packs come over HTTPS only, redirects included.
        .redirect(reqwest::redirect::Policy::custom(|to| {
            if to.url().scheme() != "https" {
                to.error("a pack redirect left HTTPS")
            } else if to.previous().len() >= 5 {
                to.stop()
            } else {
                to.follow()
            }
        }))
        .build()
        .map_err(|e| format!("Hark couldn't start the download: {e}"))
}

fn offline(e: &reqwest::Error) -> String {
    if e.is_timeout() || e.is_connect() {
        "Hark couldn't reach the internet. Check the connection and try again.".into()
    } else {
        "The connection broke. Try again.".into()
    }
}

fn fetchable(bytes: u64, url: &str) -> bool {
    bytes > 0 && bytes <= MOST_BYTES && url.starts_with("https://")
}

const DAMAGED_LIST: &str = "The list of Bibles and hymnals arrived damaged. Try again later.";

fn parse_catalogue(body: &[u8]) -> Result<PackList, String> {
    let catalogue: Catalogue = serde_json::from_slice(body).map_err(|_| DAMAGED_LIST.to_string())?;
    if catalogue.format != CATALOGUE_FORMAT {
        return Err("Update Hark to see the Bibles and hymnals you can add.".into());
    }
    let PackList { mut bibles, mut hymnals } = catalogue.list;
    bibles.retain(|b| fetchable(b.bytes, &b.url));
    hymnals.retain(|h| fetchable(h.bytes, &h.url) && !h.id.is_empty());
    Ok(PackList { bibles, hymnals })
}

/// The Bibles and hymnals anyone can add. Needs the internet.
#[tauri::command]
pub async fn pack_catalogue(packs: State<'_, Packs>) -> Result<PackList, String> {
    let mut response = client()?
        .get(CATALOGUE_URL)
        .timeout(CATALOGUE_WAIT)
        .send()
        .await
        .map_err(|e| offline(&e))?;
    if !response.status().is_success() {
        return Err(format!(
            "The list of Bibles and hymnals isn't available right now ({}). Try again later.",
            response.status()
        ));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| offline(&e))? {
        body.extend_from_slice(&chunk);
        if body.len() > CATALOGUE_MOST_BYTES {
            return Err(DAMAGED_LIST.into());
        }
    }
    let list = parse_catalogue(&body)?;
    lock_or_recover(&packs.catalogue).clone_from(&list);
    Ok(list)
}

/// Takes the download off the list however it ends.
struct Adding<'a> {
    packs: &'a Packs,
    key: String,
}

impl<'a> Adding<'a> {
    /// `None` when that pack is already on its way in.
    fn start(packs: &'a Packs, key: String) -> Option<Self> {
        // Let go of the list before making the guard: a guard dropped while
        // the list is held would wait on it for ever, and would take another
        // download's key off the list.
        let fresh = lock_or_recover(&packs.adding).insert(key.clone());
        fresh.then(|| Self { packs, key })
    }
}

impl Drop for Adding<'_> {
    fn drop(&mut self) {
        lock_or_recover(&self.packs.adding).remove(&self.key);
    }
}

/// The file the list points at, checked against the list's size and sha256.
async fn fetch_checked<R: Runtime>(
    app: &AppHandle<R>,
    key: &str,
    name: &str,
    url: &str,
    bytes: u64,
    sha256: &str,
) -> Result<Vec<u8>, String> {
    let body = checked(download(app, key, name, url, bytes).await?, name, sha256)?;
    emit(app, key, bytes, bytes, "install");
    Ok(body)
}

/// The download, unless it isn't the file the list names.
fn checked(body: Vec<u8>, name: &str, sha256: &str) -> Result<Vec<u8>, String> {
    if format!("{:x}", Sha256::digest(&body)) != sha256 {
        return Err(format!("{name} arrived damaged. Try again."));
    }
    Ok(body)
}

/// Downloads a Bible from the list and adds it. Replies with the new Bible.
#[tauri::command]
pub async fn add_bible<R: Runtime>(
    app: AppHandle<R>,
    packs: State<'_, Packs>,
    state: State<'_, Mutex<AppState>>,
    abbreviation: String,
) -> Result<Translation, String> {
    let db = lasting_db(&state)?;
    let entry = lock_or_recover(&packs.catalogue)
        .bibles
        .iter()
        .find(|b| b.abbreviation == abbreviation)
        .cloned()
        .ok_or_else(|| format!("{abbreviation} isn't on the list of Bibles. Reopen the list and try again."))?;
    let key = format!("bible:{abbreviation}");
    let Some(_adding) = Adding::start(&packs, key.clone()) else {
        return Err(format!("{abbreviation} is already being added."));
    };

    let body = fetch_checked(&app, &key, &abbreviation, &entry.url, entry.bytes, &entry.sha256).await?;
    off_workers(move || {
        db.install_bible(&bible_in(&body, &abbreviation)?).map_err(|e| e.to_string())
    })
    .await
}

/// The Bible in a downloaded pack, unless it isn't the one asked for.
fn bible_in(body: &[u8], abbreviation: &str) -> Result<BiblePack, String> {
    let pack = BiblePack::from_json(&unzip(body)?).map_err(|e| e.to_string())?;
    if pack.abbreviation != abbreviation {
        return Err(format!("{abbreviation} arrived as a different Bible. Try again later."));
    }
    Ok(pack)
}

/// Downloads a hymnal pack from the list and adds every hymnal in it that
/// isn't here yet, so a pack with one language deleted can be put right.
/// Replies with the new hymnals.
#[tauri::command]
pub async fn add_hymnal<R: Runtime>(
    app: AppHandle<R>,
    packs: State<'_, Packs>,
    state: State<'_, Mutex<AppState>>,
    id: String,
) -> Result<Vec<HymnalInfo>, String> {
    let db = lasting_db(&state)?;
    let entry = lock_or_recover(&packs.catalogue)
        .hymnals
        .iter()
        .find(|h| h.id == id)
        .cloned()
        .ok_or_else(|| "That hymnal isn't on the list. Reopen the list and try again.".to_string())?;
    let name = entry.name.clone();
    let key = format!("hymnal:{id}");
    let Some(_adding) = Adding::start(&packs, key.clone()) else {
        return Err(format!("{name} is already being added."));
    };

    let body = fetch_checked(&app, &key, &name, &entry.url, entry.bytes, &entry.sha256).await?;
    off_workers(move || install_hymnals(&db, &unzip(&body)?, &entry, &name)).await
}

/// Put in each hymnal from the pack's `json` that isn't here yet, all of them
/// or none.
fn install_hymnals(
    db: &hark_bible::BibleDb,
    json: &[u8],
    entry: &CatalogueHymnal,
    name: &str,
) -> Result<Vec<HymnalInfo>, String> {
    let mut hymnals = parse_hymnal_pack(json, &entry.id)?;
    let in_pack: Vec<String> = hymnals.iter().map(|h| h.slug.clone()).collect();
    let have = db.list_hymnals().map_err(|e| e.to_string())?;
    hymnals.retain(|h| !have.iter().any(|x| x.slug == h.slug));
    if hymnals.is_empty() {
        return Err(format!("{name} is already in Hark."));
    }
    let metas: Vec<NewHymnal> = hymnals
        .iter()
        .map(|h| NewHymnal {
            name: h.meta.name.clone(),
            language: h.meta.language.clone(),
            family: h.meta.family.clone(),
            license: entry.license.clone(),
        })
        .collect();
    let writes: Vec<_> = hymnals
        .iter()
        .zip(&metas)
        .map(|(h, meta)| (h.slug.as_str(), meta, h.songs.as_slice()))
        .collect();
    let added = db
        .create_user_hymnals(&writes)
        .map_err(|e| format!("Hark couldn't add {name}. {e}"))?;
    // A language put back goes after the ones still here, so the pack's first
    // language is the one the picker opens again. The songs are in either way.
    let in_pack: Vec<&str> = in_pack.iter().map(String::as_str).collect();
    if let Err(e) = db.order_user_hymnals(&in_pack) {
        log::warn!("[PACKS] Could not put {name}'s languages back in order: {e}");
    }
    Ok(added)
}

/// Reads the whole file, telling the window how far it has got.
async fn download<R: Runtime>(
    app: &AppHandle<R>,
    key: &str,
    name: &str,
    url: &str,
    bytes: u64,
) -> Result<Vec<u8>, String> {
    let mut response = client()?.get(url).send().await.map_err(|e| offline(&e))?;
    if !response.status().is_success() {
        return Err(format!(
            "The download server said no ({}). Try again later.",
            response.status()
        ));
    }
    let mut body = Vec::with_capacity(usize::try_from(bytes).unwrap_or(0));
    let mut told = Instant::now();
    emit(app, key, 0, bytes, "download");
    while let Some(chunk) = response.chunk().await.map_err(|e| stopped(&e))? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > bytes {
            return Err(format!("{name} arrived damaged. Try again."));
        }
        if told.elapsed() >= PROGRESS_EVERY {
            told = Instant::now();
            emit(app, key, body.len() as u64, bytes, "download");
        }
    }
    emit(app, key, body.len() as u64, bytes, "download");
    if (body.len() as u64) < bytes {
        return Err("The download stopped early. Try again.".into());
    }
    Ok(body)
}

fn stopped(e: &reqwest::Error) -> String {
    if e.is_timeout() || e.is_connect() {
        "The connection dropped. Try again.".into()
    } else {
        "The connection broke. Try again.".into()
    }
}

/// The `pack.json` inside a pack.
fn unzip(body: &[u8]) -> Result<Vec<u8>, String> {
    let damaged = || "The file is damaged. Try again.".to_string();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).map_err(|_| damaged())?;
    let file = archive.by_name("pack.json").map_err(|_| damaged())?;
    if file.size() > MOST_BYTES {
        return Err(damaged());
    }
    let mut json = Vec::with_capacity(usize::try_from(file.size()).unwrap_or(0));
    file.take(MOST_BYTES).read_to_end(&mut json).map_err(|_| damaged())?;
    Ok(json)
}

fn emit<R: Runtime>(app: &AppHandle<R>, pack: &str, received: u64, total: u64, stage: &'static str) {
    let _ = app.emit(
        EVENT_PACK_DOWNLOAD,
        Progress {
            pack,
            received,
            total,
            stage,
        },
    );
}

/// Removes an added Bible. The Bible in use stays until another is chosen.
#[tauri::command]
pub async fn remove_bible<R: Runtime>(app: AppHandle<R>, translation_id: i64) -> Result<(), String> {
    off_workers(move || remove_unused_bible(&app.state::<Mutex<AppState>>(), translation_id)).await
}

/// No switch can go in between the check and the delete, so the Bible in
/// force is never one that has gone.
fn remove_unused_bible(state: &Mutex<AppState>, translation_id: i64) -> Result<(), String> {
    let _change = bible_change();
    if lock_or_recover(state).active_translation_id == translation_id {
        return Err("This Bible is in use. Choose another one first, then remove it.".into());
    }
    bible_db(state)?
        .remove_bible(translation_id)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::bible::switch_translation;
    use crate::state::testing::stuck_on_the_library;
    use std::sync::{mpsc, Arc};

    #[test]
    fn a_pack_that_is_not_the_file_on_the_list_is_refused() {
        let sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(checked(b"abc".to_vec(), "WEB", sha256).unwrap(), b"abc");
        assert_eq!(checked(b"abd".to_vec(), "WEB", sha256).unwrap_err(), "WEB arrived damaged. Try again.");
    }

    #[test]
    fn a_hymnal_pack_puts_back_a_deleted_language_and_leaves_the_rest() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        let song = r#"{"number":1,"title":"Praise","sections":[{"kind":"verse","label":"1","text":"Praise him"}]}"#;
        let json = format!(
            r#"{{"format":1,"hymnals":[
                {{"slug":"pcg-twi","name":"Presbyterian Hymnal (Twi)","language":"tw","family":"pcg","songs":[{song}]}},
                {{"slug":"pcg","name":"Presbyterian Hymnal","language":"en","family":"pcg","songs":[{song}]}}
            ]}}"#
        );
        let entry = CatalogueHymnal {
            id: "pcg".into(),
            name: "Presbyterian Hymnal".into(),
            languages: vec!["tw".into(), "en".into()],
            license: "PCG".into(),
            songs: 1,
            url: "https://x/pcg.zip".into(),
            bytes: 1,
            sha256: "ab".into(),
        };
        let slugs = |db: &hark_bible::BibleDb| {
            let mut s: Vec<_> = db.list_hymnals().unwrap().into_iter().map(|h| h.slug).filter(|s| s.starts_with("pcg")).collect();
            s.sort();
            s
        };
        assert_eq!(install_hymnals(&db, json.as_bytes(), &entry, "PCG").unwrap().len(), 2);
        assert!(install_hymnals(&db, json.as_bytes(), &entry, "PCG").unwrap_err().contains("already in Hark"));
        db.delete_user_hymnal("pcg-twi").unwrap();
        let english = db.list_hymnals().unwrap().into_iter().find(|h| h.slug == "pcg").unwrap();
        let back = install_hymnals(&db, json.as_bytes(), &entry, "PCG").unwrap();
        assert_eq!(back.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(), ["pcg-twi"]);
        assert_eq!(slugs(&db), ["pcg", "pcg-twi"]);
        // The pack's first language leads the book again, so the picker opens it.
        let listed: Vec<_> = db.list_hymnals().unwrap().into_iter().filter(|h| h.slug.starts_with("pcg")).collect();
        assert_eq!(listed.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(), ["pcg-twi", "pcg"]);
        // English was left as it was, apart from its place.
        let now = listed.into_iter().find(|h| h.slug == "pcg").unwrap();
        assert_eq!(now, hark_bible::HymnalInfo { sort_order: now.sort_order, ..english });
    }

    #[test]
    fn a_pack_already_on_its_way_is_not_added_twice() {
        let packs = Packs::default();
        let first = Adding::start(&packs, "bible:BSB".into()).expect("the first add goes ahead");
        // A second press while the first downloads is turned away, and the
        // first stays on the list.
        assert!(Adding::start(&packs, "bible:BSB".into()).is_none());
        assert!(lock_or_recover(&packs.adding).contains("bible:BSB"));
        assert!(Adding::start(&packs, "bible:WEB".into()).is_some());
        drop(first);
        assert!(lock_or_recover(&packs.adding).is_empty());
        assert!(Adding::start(&packs, "bible:BSB".into()).is_some());
    }

    #[test]
    fn nothing_is_added_when_it_would_be_gone_after_a_restart() {
        // `bible_with` stands an in-memory user database in, as Hark does
        // when the real one won't open.
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        let state = Mutex::new(AppState::new());
        state.lock().unwrap().bible_db = Some(Arc::new(db));
        assert!(lasting_db(&state).unwrap_err().contains("gone after a restart"));
    }

    fn bible_json(abbreviation: &str) -> Vec<u8> {
        let json = serde_json::json!({
            "format": 1, "abbreviation": abbreviation, "title": abbreviation,
            "language": "en", "license": "PD",
            "books": [{"number": 43, "name": "John", "abbreviation": "John", "testament": "NT",
                "chapters": [{"chapter": 3, "verses": [{"verse": 16, "text": "For God so loved"}]}]}]
        });
        json.to_string().into_bytes()
    }

    fn bible(abbreviation: &str) -> BiblePack {
        BiblePack::from_json(&bible_json(abbreviation)).unwrap()
    }

    fn zipped(json: &[u8]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("pack.json", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut zip, json).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn a_pack_that_holds_another_bible_is_refused() {
        let body = zipped(&bible_json("BSB"));
        assert_eq!(bible_in(&body, "BSB").unwrap().abbreviation, "BSB");
        assert_eq!(
            bible_in(&body, "WEB").unwrap_err(),
            "WEB arrived as a different Bible. Try again later."
        );
    }

    #[test]
    fn a_bible_in_use_is_kept() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        let added = db.install_bible(&bible("BSB")).unwrap();
        let state = Mutex::new(AppState::new());
        state.lock().unwrap().bible_db = Some(Arc::new(db));
        switch_translation(&state, added.id).unwrap();
        assert!(remove_unused_bible(&state, added.id).unwrap_err().contains("in use"));
        switch_translation(&state, 1).unwrap();
        remove_unused_bible(&state, added.id).unwrap();
        assert!(switch_translation(&state, added.id).is_err());
    }

    #[test]
    fn a_switch_never_lands_on_a_bible_removed_under_it() {
        for _ in 0..20 {
            let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
            let added = db.install_bible(&bible("BSB")).unwrap();
            let db = Arc::new(db);
            let state = Arc::new(Mutex::new(AppState::new()));
            state.lock().unwrap().bible_db = Some(Arc::clone(&db));
            // The database is busy, so the switch and the removal both wait.
            let busy = db.hold_connection();
            let switch =
                stuck_on_the_library(&state, &db, move |state| switch_translation(state, added.id));
            let (asked, asking) = mpsc::channel();
            let remove = std::thread::spawn({
                let state = Arc::clone(&state);
                move || {
                    asked.send(()).unwrap();
                    remove_unused_bible(&state, added.id)
                }
            });
            asking.recv().unwrap();
            drop(busy);
            let switched = switch.recv().unwrap();
            let removed = remove.join().unwrap();
            // One of them wins, never both.
            assert!(switched.is_ok() != removed.is_ok(), "{switched:?} {removed:?}");
            let active = state.lock().unwrap().active_translation_id;
            let here = db.list_translations().unwrap();
            assert!(here.iter().any(|t| t.id == active), "Bible {active} is in force but gone");
        }
    }

    #[test]
    fn the_catalogue_keeps_only_packs_it_can_fetch() {
        let body = br#"{"format":1,"bibles":[
            {"abbreviation":"BSB","title":"Berean","language":"en","license":"PD","url":"https://x/BSB.zip","bytes":1300000,"sha256":"ab","verses":31086},
            {"abbreviation":"BIG","title":"Big","language":"en","license":"PD","url":"https://x/BIG.zip","bytes":999999999999,"sha256":"ab"},
            {"abbreviation":"HTTP","title":"Plain","language":"en","license":"PD","url":"http://x/HTTP.zip","bytes":10,"sha256":"ab"}
        ],"hymnals":[
            {"id":"pcg","name":"Presbyterian Hymnal","languages":["tw","en"],"license":"PCG","songs":850,"url":"https://x/pcg.zip","bytes":900000,"sha256":"ab"},
            {"id":"far","name":"Far","languages":["en"],"license":"PD","songs":1,"url":"http://x/far.zip","bytes":10,"sha256":"ab"}
        ]}"#;
        let list = parse_catalogue(body).unwrap();
        assert_eq!(list.bibles.iter().map(|b| b.abbreviation.as_str()).collect::<Vec<_>>(), ["BSB"]);
        assert_eq!(list.hymnals.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), ["pcg"]);
        // A list from before hymnals still reads.
        let old = parse_catalogue(br#"{"format":1,"bibles":[]}"#).unwrap();
        assert_eq!(old.hymnals.len(), 0);
        assert!(parse_catalogue(br#"{"format":2,"bibles":[]}"#).unwrap_err().contains("Update Hark"));
        assert!(parse_catalogue(b"<html>").is_err());
    }

    #[test]
    fn a_pack_unzips_to_its_json() {
        assert_eq!(unzip(&zipped(b"{\"format\":1}")).unwrap(), b"{\"format\":1}");
        assert!(unzip(b"not a zip").is_err());
    }
}
