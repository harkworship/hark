//! Bibles to add with one press. The list and the files live in the public
//! hark-packs repository, built by `data/build-bible-packs.py`. Each file is
//! small (about 1.3 MB), so it downloads into memory, is checked against the
//! list's sha256, and goes into the user database in one transaction.

use std::collections::HashSet;
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::events::EVENT_BIBLE_DOWNLOAD;
use crate::state::{bible_db, lock_or_recover, off_workers, AppState};
use hark_bible::{BiblePack, Translation};

const CATALOGUE_URL: &str =
    "https://raw.githubusercontent.com/hijacker-mills/hark-packs/main/catalogue.json";
/// The catalogue format this Hark reads.
const CATALOGUE_FORMAT: u32 = 1;
/// No Bible comes near this, packed or unpacked. It stops a bad list or file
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

#[derive(Deserialize)]
struct Catalogue {
    format: u32,
    bibles: Vec<CatalogueBible>,
}

/// The list as last fetched, and the Bibles downloading now.
#[derive(Default)]
pub struct BiblePacks {
    catalogue: Mutex<Vec<CatalogueBible>>,
    adding: Mutex<HashSet<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    abbreviation: &'a str,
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

fn parse_catalogue(body: &[u8]) -> Result<Vec<CatalogueBible>, String> {
    let catalogue: Catalogue = serde_json::from_slice(body)
        .map_err(|_| "The list of Bibles arrived damaged. Try again later.".to_string())?;
    if catalogue.format != CATALOGUE_FORMAT {
        return Err("Update Hark to see the Bibles you can add.".into());
    }
    Ok(catalogue
        .bibles
        .into_iter()
        .filter(|b| b.bytes > 0 && b.bytes <= MOST_BYTES && b.url.starts_with("https://"))
        .collect())
}

/// The Bibles anyone can add. Needs the internet.
#[tauri::command]
pub async fn bible_catalogue(packs: State<'_, BiblePacks>) -> Result<Vec<CatalogueBible>, String> {
    let response = client()?
        .get(CATALOGUE_URL)
        .send()
        .await
        .map_err(|e| offline(&e))?;
    if !response.status().is_success() {
        return Err(format!(
            "The list of Bibles isn't available right now ({}). Try again later.",
            response.status()
        ));
    }
    let body = response.bytes().await.map_err(|e| offline(&e))?;
    let bibles = parse_catalogue(&body)?;
    lock_or_recover(&packs.catalogue).clone_from(&bibles);
    Ok(bibles)
}

/// Takes the download off the list however it ends.
struct Adding<'a> {
    packs: &'a BiblePacks,
    abbreviation: String,
}

impl Drop for Adding<'_> {
    fn drop(&mut self) {
        lock_or_recover(&self.packs.adding).remove(&self.abbreviation);
    }
}

/// Downloads a Bible from the list and adds it. Replies with the new Bible.
#[tauri::command]
pub async fn add_bible(
    app: AppHandle,
    packs: State<'_, BiblePacks>,
    state: State<'_, Mutex<AppState>>,
    abbreviation: String,
) -> Result<Translation, String> {
    let db = bible_db(&state)?;
    let entry = lock_or_recover(&packs.catalogue)
        .iter()
        .find(|b| b.abbreviation == abbreviation)
        .cloned()
        .ok_or_else(|| format!("{abbreviation} isn't on the list of Bibles. Reopen the list and try again."))?;
    if !lock_or_recover(&packs.adding).insert(abbreviation.clone()) {
        return Err(format!("{abbreviation} is already being added."));
    }
    let _adding = Adding {
        packs: &packs,
        abbreviation: abbreviation.clone(),
    };

    let body = download(&app, &entry).await?;
    if format!("{:x}", Sha256::digest(&body)) != entry.sha256 {
        return Err(format!("{abbreviation} arrived damaged. Try again."));
    }
    emit(&app, &entry.abbreviation, entry.bytes, entry.bytes, "install");
    off_workers(move || {
        let pack = BiblePack::from_json(&unzip(&body)?).map_err(|e| e.to_string())?;
        if pack.abbreviation != entry.abbreviation {
            return Err(format!("{abbreviation} arrived as a different Bible. Try again later."));
        }
        db.install_bible(&pack).map_err(|e| e.to_string())
    })
    .await
}

/// Reads the whole file, telling the window how far it has got.
async fn download(app: &AppHandle, entry: &CatalogueBible) -> Result<Vec<u8>, String> {
    let mut response = client()?.get(&entry.url).send().await.map_err(|e| offline(&e))?;
    if !response.status().is_success() {
        return Err(format!(
            "The download server said no ({}). Try again later.",
            response.status()
        ));
    }
    let mut body = Vec::with_capacity(usize::try_from(entry.bytes).unwrap_or(0));
    let mut told = Instant::now();
    emit(app, &entry.abbreviation, 0, entry.bytes, "download");
    while let Some(chunk) = response.chunk().await.map_err(|e| stopped(&e))? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > entry.bytes {
            return Err(format!("{} arrived damaged. Try again.", entry.abbreviation));
        }
        if told.elapsed() >= PROGRESS_EVERY {
            told = Instant::now();
            emit(app, &entry.abbreviation, body.len() as u64, entry.bytes, "download");
        }
    }
    emit(app, &entry.abbreviation, body.len() as u64, entry.bytes, "download");
    if (body.len() as u64) < entry.bytes {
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
    let damaged = || "The Bible's file is damaged. Try again.".to_string();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).map_err(|_| damaged())?;
    let file = archive.by_name("pack.json").map_err(|_| damaged())?;
    if file.size() > MOST_BYTES {
        return Err(damaged());
    }
    let mut json = Vec::with_capacity(usize::try_from(file.size()).unwrap_or(0));
    file.take(MOST_BYTES).read_to_end(&mut json).map_err(|_| damaged())?;
    Ok(json)
}

fn emit(app: &AppHandle, abbreviation: &str, received: u64, total: u64, stage: &'static str) {
    let _ = app.emit(
        EVENT_BIBLE_DOWNLOAD,
        Progress {
            abbreviation,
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
    fn the_catalogue_keeps_only_bibles_it_can_fetch() {
        let body = br#"{"format":1,"bibles":[
            {"abbreviation":"BSB","title":"Berean","language":"en","license":"PD","url":"https://x/BSB.zip","bytes":1300000,"sha256":"ab","verses":31086},
            {"abbreviation":"BIG","title":"Big","language":"en","license":"PD","url":"https://x/BIG.zip","bytes":999999999999,"sha256":"ab"},
            {"abbreviation":"HTTP","title":"Plain","language":"en","license":"PD","url":"http://x/HTTP.zip","bytes":10,"sha256":"ab"}
        ]}"#;
        let list = parse_catalogue(body).unwrap();
        assert_eq!(list.iter().map(|b| b.abbreviation.as_str()).collect::<Vec<_>>(), ["BSB"]);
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
