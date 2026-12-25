//! Bibles the operator adds. Each one arrives as a pack, a JSON file built by
//! `data/build-bible-packs.py`, and goes into the user database beside the
//! hymnals. The bundled database never changes.

use rusqlite::OptionalExtension;
use serde::Deserialize;

use crate::db::{
    BibleDb, USER_BOOK_BASE, USER_DB_SCHEMA, USER_TRANSLATION_BASE, USER_VERSE_BASE,
};
use crate::error::BibleError;
use crate::models::Translation;

/// The pack format this Hark reads.
const PACK_FORMAT: u32 = 1;

#[derive(Debug, Deserialize)]
pub struct BiblePack {
    pub format: u32,
    pub abbreviation: String,
    pub title: String,
    pub language: String,
    pub license: String,
    pub books: Vec<PackBook>,
}

#[derive(Debug, Deserialize)]
pub struct PackBook {
    pub number: i32,
    pub name: String,
    pub abbreviation: String,
    pub testament: String,
    pub chapters: Vec<PackChapter>,
}

#[derive(Debug, Deserialize)]
pub struct PackChapter {
    pub chapter: i32,
    pub verses: Vec<PackVerse>,
}

#[derive(Debug, Deserialize)]
pub struct PackVerse {
    pub verse: i32,
    pub text: String,
}

fn bad(why: &str) -> BibleError {
    BibleError::Refused(format!("This Bible's file isn't one Hark can read: {why}"))
}

impl BiblePack {
    /// Read a pack and check it holds a Bible Hark can show.
    pub fn from_json(bytes: &[u8]) -> Result<Self, BibleError> {
        let pack: Self = serde_json::from_slice(bytes).map_err(|e| bad(&e.to_string()))?;
        pack.check()?;
        Ok(pack)
    }

    fn check(&self) -> Result<(), BibleError> {
        if self.format != PACK_FORMAT {
            return Err(BibleError::Refused(
                "This Bible needs a newer Hark. Update Hark, then add it again.".into(),
            ));
        }
        let short = |s: &str, max: usize| !s.trim().is_empty() && s.chars().count() <= max;
        if !short(&self.abbreviation, 16) || !short(&self.title, 120) || !short(&self.language, 16)
        {
            return Err(bad("its name is missing or too long"));
        }
        let mut seen = std::collections::HashSet::new();
        // Verses with words in them. Blank ones are skipped on install.
        let mut verses = 0usize;
        for book in &self.books {
            if !(1..=66).contains(&book.number) || !seen.insert(book.number) {
                return Err(bad("a book number is out of place"));
            }
            if !short(&book.name, 60) || !short(&book.abbreviation, 16) {
                return Err(bad("a book name is missing or too long"));
            }
            let mut chapters = std::collections::HashSet::new();
            for chapter in &book.chapters {
                if !(1..=200).contains(&chapter.chapter) || !chapters.insert(chapter.chapter) {
                    return Err(bad("a chapter number is out of place"));
                }
                let mut numbers = std::collections::HashSet::new();
                for verse in &chapter.verses {
                    if !(1..=200).contains(&verse.verse) || !numbers.insert(verse.verse) {
                        return Err(bad("a verse number is out of place"));
                    }
                    if !verse.text.trim().is_empty() {
                        verses += 1;
                    }
                }
            }
        }
        if verses == 0 {
            return Err(bad("it has no verses"));
        }
        Ok(())
    }
}

/// The next id for `table` in the user database: past every id it has ever
/// given out, and at least `base`.
fn next_id(conn: &rusqlite::Connection, table: &str, base: i64) -> Result<i64, BibleError> {
    // The hymnal tables use AUTOINCREMENT too, so the sequence table exists.
    let given: Option<i64> = conn
        .query_row(
            &format!("SELECT seq FROM {USER_DB_SCHEMA}.sqlite_sequence WHERE name = ?1"),
            [table],
            |row| row.get(0),
        )
        .optional()?;
    Ok(given.map_or(base, |seq| (seq + 1).max(base)))
}

impl BibleDb {
    /// Put `pack` in the user database, all of it or none. Fails if a Bible
    /// with the same abbreviation is already on this computer.
    pub fn install_bible(&self, pack: &BiblePack) -> Result<Translation, BibleError> {
        let abbreviation = pack.abbreviation.trim();
        let _write = self.write_lock();
        let conn = self.long_conn();
        let taken: bool = conn.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM main.translations WHERE abbreviation = ?1 COLLATE NOCASE) \
                 OR EXISTS(SELECT 1 FROM {USER_DB_SCHEMA}.translations WHERE abbreviation = ?1 COLLATE NOCASE)"
            ),
            [abbreviation],
            |row| row.get(0),
        )?;
        if taken {
            return Err(BibleError::Refused(format!(
                "{abbreviation} is already on this computer."
            )));
        }

        let tx = conn.unchecked_transaction()?;
        let translation_id = next_id(&tx, "translations", USER_TRANSLATION_BASE)?;
        let mut book_id = next_id(&tx, "books", USER_BOOK_BASE)?;
        let mut verse_id = next_id(&tx, "verses", USER_VERSE_BASE)?;
        tx.execute(
            &format!(
                "INSERT INTO {USER_DB_SCHEMA}.translations (id, abbreviation, title, language, license) \
                 VALUES (?1, ?2, ?3, ?4, ?5)"
            ),
            rusqlite::params![
                translation_id,
                abbreviation,
                pack.title.trim(),
                pack.language.trim(),
                pack.license.trim()
            ],
        )?;
        {
            let mut add_book = tx.prepare(&format!(
                "INSERT INTO {USER_DB_SCHEMA}.books (id, translation_id, book_number, name, abbreviation, testament) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)"
            ))?;
            let mut add_verse = tx.prepare(&format!(
                "INSERT INTO {USER_DB_SCHEMA}.verses \
                 (id, translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)"
            ))?;
            for book in &pack.books {
                add_book.execute(rusqlite::params![
                    book_id,
                    translation_id,
                    book.number,
                    book.name,
                    book.abbreviation,
                    book.testament
                ])?;
                for chapter in &book.chapters {
                    for verse in &chapter.verses {
                        let text = verse.text.trim();
                        if text.is_empty() {
                            continue;
                        }
                        add_verse.execute(rusqlite::params![
                            verse_id,
                            translation_id,
                            book_id,
                            book.number,
                            book.name,
                            book.abbreviation,
                            chapter.chapter,
                            verse.verse,
                            text
                        ])?;
                        verse_id += 1;
                    }
                }
                book_id += 1;
            }
        }
        tx.execute(
            &format!(
                "INSERT INTO {USER_DB_SCHEMA}.verses_fts (rowid, text) \
                 SELECT id, text FROM {USER_DB_SCHEMA}.verses WHERE translation_id = ?1"
            ),
            [translation_id],
        )?;
        tx.commit()?;
        log::info!("[BIBLE] Added {abbreviation} as translation {translation_id}");
        Ok(Translation {
            id: translation_id,
            abbreviation: abbreviation.to_owned(),
            title: pack.title.trim().to_owned(),
            language: pack.language.trim().to_owned(),
            is_copyrighted: false,
            is_downloaded: true,
            built_in: false,
        })
    }

    /// Take an added Bible off this computer. Bibles that came with Hark stay.
    pub fn remove_bible(&self, translation_id: i64) -> Result<(), BibleError> {
        if translation_id < USER_TRANSLATION_BASE {
            return Err(BibleError::Refused(
                "Bibles that come with Hark can't be removed.".into(),
            ));
        }
        let _write = self.write_lock();
        let conn = self.long_conn();
        let tx = conn.unchecked_transaction()?;
        // The search index reads its text from `verses`, so it lets go of the
        // rows first, while their text is still there to remove.
        tx.execute(
            &format!(
                "INSERT INTO {USER_DB_SCHEMA}.verses_fts (verses_fts, rowid, text) \
                 SELECT 'delete', id, text FROM {USER_DB_SCHEMA}.verses WHERE translation_id = ?1"
            ),
            [translation_id],
        )?;
        for table in ["verses", "books", "translations"] {
            let key = if table == "translations" { "id" } else { "translation_id" };
            tx.execute(
                &format!("DELETE FROM {USER_DB_SCHEMA}.{table} WHERE {key} = ?1"),
                [translation_id],
            )?;
        }
        tx.commit()?;
        log::info!("[BIBLE] Removed translation {translation_id}");
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::USER_TRANSLATION_BASE;

    fn pack(abbreviation: &str, john: &str) -> BiblePack {
        let json = serde_json::json!({
            "format": 1,
            "abbreviation": abbreviation,
            "title": format!("{abbreviation} Bible"),
            "language": "en",
            "license": "Public domain",
            "books": [
                {"number": 1, "name": "Genesis", "abbreviation": "Gen", "testament": "OT",
                 "chapters": [{"chapter": 1, "verses": [
                     {"verse": 1, "text": "In the beginning God made the heavens"},
                     {"verse": 2, "text": "And the earth was waste"}]}]},
                {"number": 43, "name": "John", "abbreviation": "John", "testament": "NT",
                 "chapters": [{"chapter": 3, "verses": [{"verse": 16, "text": john}]}]}
            ]
        });
        BiblePack::from_json(json.to_string().as_bytes()).unwrap()
    }

    /// A bundled DB with KJV John 3:16 and a user DB on disk.
    struct Dbs {
        db: Option<BibleDb>,
        files: [std::path::PathBuf; 2],
    }

    impl Dbs {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir();
            let pid = std::process::id();
            let files = [
                dir.join(format!("hark-packs-{tag}-{pid}-bundled.db")),
                dir.join(format!("hark-packs-{tag}-{pid}-user.db")),
            ];
            for f in &files {
                for ext in ["", "-wal", "-shm"] {
                    let _ = std::fs::remove_file(format!("{}{ext}", f.display()));
                }
            }
            let conn = rusqlite::Connection::open(&files[0]).unwrap();
            conn.execute_batch(include_str!("../../../../data/schema.sql")).unwrap();
            conn.execute_batch(
                "INSERT INTO translations (id, abbreviation, title, language, license) \
                     VALUES (1, 'KJV', 'King James', 'en', 'PD'); \
                 INSERT INTO books (id, translation_id, book_number, name, abbreviation, testament) \
                     VALUES (43, 1, 43, 'John', 'John', 'NT'); \
                 INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) \
                     VALUES (1, 43, 43, 'John', 'John', 3, 16, 'For God so loved the world'); \
                 CREATE VIRTUAL TABLE verses_fts USING fts5(text, content='verses', content_rowid='id'); \
                 INSERT INTO verses_fts (rowid, text) SELECT id, text FROM verses;",
            )
            .unwrap();
            drop(conn);
            let db = BibleDb::open_with_user_db(&files[0], &files[1]).unwrap();
            Self { db: Some(db), files }
        }

        fn db(&self) -> &BibleDb {
            self.db.as_ref().unwrap()
        }

        fn reopen(&mut self) {
            self.db.take();
            self.db = Some(BibleDb::open_with_user_db(&self.files[0], &self.files[1]).unwrap());
        }
    }

    impl Drop for Dbs {
        fn drop(&mut self) {
            self.db.take();
            for f in &self.files {
                for ext in ["", "-wal", "-shm"] {
                    let _ = std::fs::remove_file(format!("{}{ext}", f.display()));
                }
            }
        }
    }

    #[test]
    fn an_added_bible_reads_like_a_bundled_one() {
        let mut dbs = Dbs::new("reads");
        let added = dbs.db().install_bible(&pack("BSB", "For God so loved the world that He gave")).unwrap();
        assert_eq!(added.id, USER_TRANSLATION_BASE);
        // It survives a restart, which reads the user database from disk.
        dbs.reopen();
        let db = dbs.db();

        let list = db.list_translations().unwrap();
        let names: Vec<_> = list.iter().map(|t| (t.abbreviation.as_str(), t.built_in)).collect();
        assert_eq!(names, [("KJV", true), ("BSB", false)]);

        let verse = db.get_verse(added.id, 43, 3, 16).unwrap().unwrap();
        assert_eq!(verse.text, "For God so loved the world that He gave");
        assert!(verse.id >= USER_VERSE_BASE);
        assert_eq!(db.get_verse_by_id(verse.id).unwrap().unwrap(), verse);
        assert_eq!(db.get_chapter(added.id, 1, 1).unwrap().len(), 2);
        assert_eq!(db.get_verse_range(added.id, 1, 1, 2, 2).unwrap()[0].text, "And the earth was waste");
        let books = db.list_books(added.id).unwrap();
        assert_eq!(books.iter().map(|b| (b.name.as_str(), b.chapters)).collect::<Vec<_>>(), [("Genesis", 1), ("John", 3)]);
        assert_eq!(db.load_translation_verses_for_search(added.id).unwrap().len(), 3);

        // Search finds it in its own Bible only.
        let hits = db.search_verses("waste", added.id, 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(db.search_verses("waste", 1, 10).unwrap().is_empty());

        // A hit from the bundled KJV reads in the added Bible, and back.
        let kjv = db.get_verse(1, 43, 3, 16).unwrap().unwrap();
        assert_eq!(db.same_verse_in(kjv.id, added.id).unwrap().unwrap().id, verse.id);
        assert_eq!(db.same_verse_in(verse.id, 1).unwrap().unwrap().id, kjv.id);
    }

    #[test]
    fn a_bible_already_here_is_not_added_twice() {
        let dbs = Dbs::new("twice");
        let err = dbs.db().install_bible(&pack("kjv", "x")).unwrap_err();
        assert!(err.to_string().contains("already on this computer"), "{err}");
        // Spaces round the name don't make it a different Bible.
        let err = dbs.db().install_bible(&pack(" KJV ", "x")).unwrap_err();
        assert_eq!(err.to_string(), "KJV is already on this computer.");
        dbs.db().install_bible(&pack("ASV", "x")).unwrap();
        assert!(dbs.db().install_bible(&pack("ASV", "x")).is_err());
        assert_eq!(dbs.db().list_translations().unwrap().len(), 2);
    }

    #[test]
    fn removing_a_bible_takes_its_verses_and_search_with_it() {
        let dbs = Dbs::new("remove");
        let db = dbs.db();
        let asv = db.install_bible(&pack("ASV", "only begotten")).unwrap();
        let ylt = db.install_bible(&pack("YLT", "only begotten")).unwrap();
        db.remove_bible(asv.id).unwrap();

        assert!(db.get_verse(asv.id, 43, 3, 16).unwrap().is_none());
        assert!(db.list_books(asv.id).unwrap().is_empty());
        assert!(db.search_verses("begotten", asv.id, 10).unwrap().is_empty());
        assert_eq!(db.search_verses("begotten", ylt.id, 10).unwrap().len(), 1);
        let left: Vec<_> = db.list_translations().unwrap().into_iter().map(|t| t.abbreviation).collect();
        assert_eq!(left, ["KJV", "YLT"]);

        // A removed Bible's id isn't given to the next one.
        let again = db.install_bible(&pack("ASV", "only begotten")).unwrap();
        assert!(again.id > ylt.id);
        assert!(db.remove_bible(1).is_err(), "bundled Bibles stay");
    }

    #[test]
    fn a_pack_hark_cannot_read_is_turned_away() {
        let newer = br#"{"format":2,"abbreviation":"X","title":"X","language":"en","license":"","books":[]}"#;
        assert!(BiblePack::from_json(newer).unwrap_err().to_string().contains("newer Hark"));
        let empty = br#"{"format":1,"abbreviation":"X","title":"X","language":"en","license":"","books":[]}"#;
        assert!(BiblePack::from_json(empty).is_err());
        let book = br#"{"format":1,"abbreviation":"X","title":"X","language":"en","license":"","books":[{"number":67,"name":"N","abbreviation":"N","testament":"NT","chapters":[]}]}"#;
        assert!(BiblePack::from_json(book).is_err());
        assert!(BiblePack::from_json(b"not json").is_err());
        let with = |verses: &str| {
            format!(
                r#"{{"format":1,"abbreviation":"X","title":"X","language":"en","license":"","books":[{{"number":43,"name":"John","abbreviation":"John","testament":"NT","chapters":[{{"chapter":3,"verses":{verses}}}]}}]}}"#
            )
        };
        // Every verse blank would add a Bible with nothing in it.
        let blank = with(r#"[{"verse":16,"text":"  "}]"#);
        assert!(BiblePack::from_json(blank.as_bytes()).is_err());
        // The same verse twice would read as either one.
        let twice = with(r#"[{"verse":16,"text":"a"},{"verse":16,"text":"b"}]"#);
        assert!(BiblePack::from_json(twice.as_bytes()).is_err());
        assert!(BiblePack::from_json(with(r#"[{"verse":16,"text":"a"}]"#).as_bytes()).is_ok());
    }

    /// A small good pack with the value at `pointer` changed, and what Hark says to it.
    fn changed(pointer: &str, value: serde_json::Value) -> Result<(), String> {
        let chapters = serde_json::json!([
            {"chapter": 1, "verses": [{"verse": 1, "text": "a"}, {"verse": 2, "text": "b"}]},
            {"chapter": 2, "verses": [{"verse": 1, "text": "c"}]}
        ]);
        let mut pack = serde_json::json!({
            "format": 1, "abbreviation": "X", "title": "X", "language": "en", "license": "",
            "books": [
                {"number": 1, "name": "Genesis", "abbreviation": "Gen", "testament": "OT", "chapters": chapters},
                {"number": 2, "name": "Exodus", "abbreviation": "Exo", "testament": "OT", "chapters": []}
            ]
        });
        *pack.pointer_mut(pointer).unwrap() = value;
        BiblePack::from_json(pack.to_string().as_bytes()).map(drop).map_err(|e| e.to_string())
    }

    #[test]
    fn a_name_or_number_out_of_place_is_named() {
        let long = |letters: usize| serde_json::json!("x".repeat(letters));
        let (chapter, verse) = ("/books/0/chapters/1/chapter", "/books/0/chapters/0/verses/1/verse");
        for (pointer, most) in [("/abbreviation", 16), ("/title", 120), ("/language", 16)] {
            assert_eq!(changed(pointer, long(most)), Ok(()), "{pointer}");
            for value in [long(most + 1), "  ".into()] {
                assert!(changed(pointer, value).unwrap_err().ends_with("its name is missing or too long"), "{pointer}");
            }
        }
        for (pointer, most) in [("/books/1/name", 60), ("/books/1/abbreviation", 16)] {
            assert_eq!(changed(pointer, long(most)), Ok(()), "{pointer}");
            for value in [long(most + 1), "".into()] {
                assert!(changed(pointer, value).unwrap_err().ends_with("a book name is missing or too long"), "{pointer}");
            }
        }
        // The last of each is the same number twice.
        for (pointer, most, says, bad) in [
            ("/books/1/number", 66, "a book number", [0, 67, 1]),
            (chapter, 200, "a chapter number", [0, 201, 1]),
            (verse, 200, "a verse number", [0, 201, 1]),
        ] {
            assert_eq!(changed(pointer, most.into()), Ok(()), "{pointer}");
            for number in bad {
                let said = changed(pointer, number.into()).unwrap_err();
                assert!(said.ends_with(&format!("{says} is out of place")), "{pointer} {number}: {said}");
            }
        }
    }
}
