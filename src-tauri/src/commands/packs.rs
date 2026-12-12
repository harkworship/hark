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
use tauri::{AppHandle, Emitter, State};

use crate::commands::hymnal_import::parse_hymnal_pack;
use crate::events::EVENT_PACK_DOWNLOAD;
use crate::state::{bible_db, lock_or_recover, off_workers, AppState};
use hark_bible::{BiblePack, HymnalInfo, NewHymnal, Translation};

const CATALOGUE_URL: &str =
    "https://raw.githubusercontent.com/hijacker-mills/hark-packs/main/catalogue.json";
/// The catalogue format this Hark reads.
const CATALOGUE_FORMAT: u32 = 1;
/// No Bible or hymnal comes near this, packed or unpacked. It stops a bad list or file
/// from filling memory.
const MOST_BYTES: u64 = 64 * 1024 * 1024;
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

fn parse_catalogue(body: &[u8]) -> Result<PackList, String> {
    let catalogue: Catalogue = serde_json::from_slice(body)
        .map_err(|_| "The list of Bibles and hymnals arrived damaged. Try again later.".to_string())?;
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
    let response = client()?
        .get(CATALOGUE_URL)
        .send()
        .await
        .map_err(|e| offline(&e))?;
    if !response.status().is_success() {
        return Err(format!(
            "The list of Bibles and hymnals isn't available right now ({}). Try again later.",
            response.status()
        ));
    }
    let body = response.bytes().await.map_err(|e| offline(&e))?;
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
        lock_or_recover(&packs.adding)
            .insert(key.clone())
            .then_some(Self { packs, key })
    }
}

impl Drop for Adding<'_> {
    fn drop(&mut self) {
        lock_or_recover(&self.packs.adding).remove(&self.key);
    }
}

/// The file the list points at, checked against the list's size and sha256.
async fn fetch_checked(
    app: &AppHandle,
    key: &str,
    name: &str,
    url: &str,
    bytes: u64,
    sha256: &str,
) -> Result<Vec<u8>, String> {
    let body = download(app, key, name, url, bytes).await?;
    if format!("{:x}", Sha256::digest(&body)) != sha256 {
        return Err(format!("{name} arrived damaged. Try again."));
    }
    emit(app, key, bytes, bytes, "install");
    Ok(body)
}

/// Downloads a Bible from the list and adds it. Replies with the new Bible.
#[tauri::command]
pub async fn add_bible(
    app: AppHandle,
    packs: State<'_, Packs>,
    state: State<'_, Mutex<AppState>>,
    abbreviation: String,
) -> Result<Translation, String> {
    let db = bible_db(&state)?;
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
        let pack = BiblePack::from_json(&unzip(&body)?).map_err(|e| e.to_string())?;
        if pack.abbreviation != entry.abbreviation {
            return Err(format!("{abbreviation} arrived as a different Bible. Try again later."));
        }
        db.install_bible(&pack).map_err(|e| e.to_string())
    })
    .await
}

/// Downloads a hymnal pack from the list and adds every hymnal in it. Replies
/// with the new hymnals.
#[tauri::command]
pub async fn add_hymnal(
    app: AppHandle,
    packs: State<'_, Packs>,
    state: State<'_, Mutex<AppState>>,
    id: String,
) -> Result<Vec<HymnalInfo>, String> {
    let db = bible_db(&state)?;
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
    off_workers(move || {
        let hymnals = parse_hymnal_pack(&unzip(&body)?, &entry.id)?;
        let have = db.list_hymnals().map_err(|e| e.to_string())?;
        if hymnals.iter().any(|h| have.iter().any(|x| x.slug == h.slug)) {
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
        // All of the pack or none of it.
        db.create_user_hymnals(&writes)
            .map_err(|e| format!("Hark couldn't add {name}. {e}"))
    })
    .await
}

/// Reads the whole file, telling the window how far it has got.
async fn download(
    app: &AppHandle,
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

fn emit(app: &AppHandle, pack: &str, received: u64, total: u64, stage: &'static str) {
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
pub async fn remove_bible(
    state: State<'_, Mutex<AppState>>,
    translation_id: i64,
) -> Result<(), String> {
    if lock_or_recover(&state).active_translation_id == translation_id {
        return Err("This Bible is in use. Choose another one first, then remove it.".into());
    }
    let db = bible_db(&state)?;
    off_workers(move || db.remove_bible(translation_id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut buf);
            zip.start_file("pack.json", zip::write::SimpleFileOptions::default()).unwrap();
            std::io::Write::write_all(&mut zip, b"{\"format\":1}").unwrap();
            zip.finish().unwrap();
        }
        assert_eq!(unzip(buf.get_ref()).unwrap(), b"{\"format\":1}");
        assert!(unzip(b"not a zip").is_err());
    }
}
