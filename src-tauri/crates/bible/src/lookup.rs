use crate::db::{translation_schema, verse_schema, BibleDb, USER_DB_SCHEMA};
use crate::error::BibleError;
use crate::models::{Book, SearchVerse, Translation, Verse};

impl BibleDb {
    /// Look up a verse by its primary key, `verses.id`.
    pub fn get_verse_by_id(&self, id: i64) -> Result<Option<Verse>, BibleError> {
        let conn = self.point_conn();
        let schema = verse_schema(id);
        let mut stmt = conn.prepare(&format!(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM {schema}.verses WHERE id = ?1",
        ))?;
        let mut rows = stmt.query_map(rusqlite::params![id], |row: &rusqlite::Row| {
            Ok(Verse {
                id: row.get(0)?,
                translation_id: row.get(1)?,
                book_number: row.get(2)?,
                book_name: row.get(3)?,
                book_abbreviation: row.get(4)?,
                chapter: row.get(5)?,
                verse: row.get(6)?,
                text: row.get(7)?,
            })
        })?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    /// The verse at the same place as `verses.id = id`, read in another
    /// translation. `None` when that translation leaves the verse out.
    ///
    /// The meaning index holds one translation's verse ids. This puts its hits
    /// in the Bible the operator is using.
    pub fn same_verse_in(&self, id: i64, translation_id: i64) -> Result<Option<Verse>, BibleError> {
        let conn = self.point_conn();
        let (from, to) = (verse_schema(id), translation_schema(translation_id));
        let mut stmt = conn.prepare(&format!(
            "SELECT v.id, v.translation_id, v.book_number, v.book_name, v.book_abbreviation, v.chapter, v.verse, v.text \
             FROM {from}.verses hit \
             JOIN {to}.verses v ON v.book_number = hit.book_number AND v.chapter = hit.chapter AND v.verse = hit.verse \
             WHERE hit.id = ?1 AND v.translation_id = ?2",
        ))?;
        let mut rows = stmt.query_map(
            rusqlite::params![id, translation_id],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    pub fn get_verse(
        &self,
        translation_id: i64,
        book_number: i32,
        chapter: i32,
        verse: i32,
    ) -> Result<Option<Verse>, BibleError> {
        let conn = self.point_conn();
        let schema = translation_schema(translation_id);
        let mut stmt = conn.prepare(&format!(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM {schema}.verses \
             WHERE translation_id = ?1 AND book_number = ?2 AND chapter = ?3 AND verse = ?4",
        ))?;
        let mut rows = stmt.query_map(
            rusqlite::params![translation_id, book_number, chapter, verse],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    pub fn get_chapter(
        &self,
        translation_id: i64,
        book_number: i32,
        chapter: i32,
    ) -> Result<Vec<Verse>, BibleError> {
        let conn = self.point_conn();
        let schema = translation_schema(translation_id);
        let mut stmt = conn.prepare(&format!(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM {schema}.verses \
             WHERE translation_id = ?1 AND book_number = ?2 AND chapter = ?3 \
             ORDER BY verse",
        ))?;
        let rows = stmt.query_map(
            rusqlite::params![translation_id, book_number, chapter],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_verse_range(
        &self,
        translation_id: i64,
        book_number: i32,
        chapter: i32,
        verse_start: i32,
        verse_end: i32,
    ) -> Result<Vec<Verse>, BibleError> {
        let conn = self.point_conn();
        let schema = translation_schema(translation_id);
        let mut stmt = conn.prepare(&format!(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM {schema}.verses \
             WHERE translation_id = ?1 AND book_number = ?2 AND chapter = ?3 \
               AND verse >= ?4 AND verse <= ?5 \
             ORDER BY verse",
        ))?;
        let rows = stmt.query_map(
            rusqlite::params![translation_id, book_number, chapter, verse_start, verse_end],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Load every verse in one translation so the client can build its context search index.
    pub fn load_translation_verses_for_search(
        &self,
        translation_id: i64,
    ) -> Result<Vec<SearchVerse>, BibleError> {
        let conn = self.long_conn();
        let schema = translation_schema(translation_id);
        let mut stmt = conn.prepare(&format!(
            "SELECT book_number, book_name, chapter, verse, text \
             FROM {schema}.verses \
             WHERE translation_id = ?1 \
             ORDER BY book_number, chapter, verse",
        ))?;
        let rows = stmt.query_map([translation_id], |row: &rusqlite::Row| {
            Ok(SearchVerse {
                book_number: row.get(0)?,
                book_name: row.get(1)?,
                chapter: row.get(2)?,
                verse: row.get(3)?,
                text: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// The Bibles that came with Hark, then the ones the operator added.
    pub fn list_translations(&self) -> Result<Vec<Translation>, BibleError> {
        let conn = self.point_conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT id, abbreviation, title, language, is_copyrighted, is_downloaded, 1 \
             FROM main.translations \
             UNION ALL \
             SELECT id, abbreviation, title, language, is_copyrighted, is_downloaded, 0 \
             FROM {USER_DB_SCHEMA}.translations \
             ORDER BY 1",
        ))?;
        let rows = stmt.query_map([], |row: &rusqlite::Row| {
            Ok(Translation {
                id: row.get(0)?,
                abbreviation: row.get(1)?,
                title: row.get(2)?,
                language: row.get(3)?,
                is_copyrighted: row.get(4)?,
                is_downloaded: row.get(5)?,
                built_in: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_books(&self, translation_id: i64) -> Result<Vec<Book>, BibleError> {
        let conn = self.point_conn();
        let schema = translation_schema(translation_id);
        let mut stmt = conn.prepare(&format!(
            "SELECT b.id, b.translation_id, b.book_number, b.name, b.abbreviation, b.testament, \
                    (SELECT COALESCE(MAX(v.chapter), 0) FROM {schema}.verses v \
                     WHERE v.translation_id = b.translation_id AND v.book_number = b.book_number) \
             FROM {schema}.books b \
             WHERE b.translation_id = ?1 \
             ORDER BY b.book_number",
        ))?;
        let rows = stmt.query_map(rusqlite::params![translation_id], |row: &rusqlite::Row| {
            Ok(Book {
                id: row.get(0)?,
                translation_id: row.get(1)?,
                book_number: row.get(2)?,
                name: row.get(3)?,
                abbreviation: row.get(4)?,
                testament: row.get(5)?,
                chapters: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use crate::db::BibleDb;
    use rusqlite::Connection;

    /// A Bible DB from the real schema with Genesis to chapter 2 and John to
    /// chapter 3. Exodus has no verses yet.
    fn bible(tag: &str) -> (BibleDb, std::path::PathBuf) {
        let mut path = std::env::temp_dir();
        path.push(format!("hark-lookup-{tag}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(include_str!("../../../../data/schema.sql")).unwrap();
        conn.execute_batch(
            "INSERT INTO translations (id, abbreviation, title, language, license) \
                 VALUES (1, 'KJV', 'King James', 'en', 'PD'); \
             INSERT INTO books (id, translation_id, book_number, name, abbreviation, testament) VALUES \
                 (1, 1, 1, 'Genesis', 'Gen', 'OT'), (2, 1, 2, 'Exodus', 'Exo', 'OT'), \
                 (43, 1, 43, 'John', 'Joh', 'NT'); \
             INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) VALUES \
                 (1, 43, 43, 'John', 'Joh', 3, 16, 'For God so loved the world'), \
                 (1, 1, 1, 'Genesis', 'Gen', 2, 1, 'Thus the heavens'), \
                 (1, 1, 1, 'Genesis', 'Gen', 1, 1, 'In the beginning');",
        )
        .unwrap();
        drop(conn);
        (BibleDb::open(&path).unwrap(), path)
    }

    #[test]
    fn list_books_counts_chapters() {
        let (db, path) = bible("books");
        let books = db.list_books(1).unwrap();
        let counts: Vec<_> = books.iter().map(|b| (b.name.as_str(), b.chapters)).collect();
        assert_eq!(counts, [("Genesis", 2), ("Exodus", 0), ("John", 3)]);
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn same_verse_in_reads_a_hit_in_another_translation() {
        let (db, path) = bible("same");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "INSERT INTO translations (id, abbreviation, title, language, license) \
                 VALUES (2, 'RVR', 'Reina Valera', 'es', 'PD'); \
             INSERT INTO books (id, translation_id, book_number, name, abbreviation, testament) VALUES \
                 (143, 2, 43, 'Juan', 'Jn', 'NT'); \
             INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) VALUES \
                 (2, 143, 43, 'Juan', 'Jn', 3, 16, 'Porque de tal manera amó Dios al mundo');",
        )
        .unwrap();
        drop(conn);
        let kjv = db.get_verse(1, 43, 3, 16).unwrap().unwrap();
        let hit = db.same_verse_in(kjv.id, 2).unwrap().unwrap();
        assert_eq!((hit.translation_id, hit.book_name.as_str()), (2, "Juan"));
        assert_eq!((hit.chapter, hit.verse), (3, 16));
        assert_eq!(hit.text, "Porque de tal manera amó Dios al mundo");
        // RVR has no Genesis here, so a Genesis hit is dropped.
        let genesis = db.get_verse(1, 1, 1, 1).unwrap().unwrap();
        assert!(db.same_verse_in(genesis.id, 2).unwrap().is_none());
        // The same translation gives the verse back.
        assert_eq!(db.same_verse_in(kjv.id, 1).unwrap().unwrap().id, kjv.id);
        // An id that names no verse gives nothing.
        assert!(db.same_verse_in(999_999, 1).unwrap().is_none());
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_chapter_and_a_range_read_in_order_and_stop_where_asked() {
        let (db, path) = bible("range");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) VALUES \
                 (1, 43, 43, 'John', 'Joh', 3, 18, 'He that believeth'), (1, 43, 43, 'John', 'Joh', 3, 15, 'That whosoever'), \
                 (1, 43, 43, 'John', 'Joh', 3, 17, 'For God sent not'), (1, 43, 43, 'John', 'Joh', 4, 16, 'Jesus saith'), \
                 (1, 1, 1, 'Genesis', 'Gen', 3, 16, 'Unto the woman');",
        )
        .unwrap();
        drop(conn);
        let numbers = |verses: Vec<crate::Verse>| verses.iter().map(|v| v.verse).collect::<Vec<_>>();
        assert_eq!(numbers(db.get_chapter(1, 43, 3).unwrap()), [15, 16, 17, 18]);
        assert_eq!(numbers(db.get_verse_range(1, 43, 3, 16, 17).unwrap()), [16, 17]);
        assert_eq!(numbers(db.get_verse_range(1, 43, 3, 17, 99).unwrap()), [17, 18]);
        assert!(db.get_verse_range(1, 43, 3, 17, 16).unwrap().is_empty());
        // Each verse opens again by its own id.
        for verse in db.get_chapter(1, 43, 3).unwrap() {
            assert_eq!(db.get_verse_by_id(verse.id).unwrap().unwrap(), verse);
        }
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn search_verses_load_in_bible_order() {
        let (db, path) = bible("verses");
        let verses = db.load_translation_verses_for_search(1).unwrap();
        let refs: Vec<_> = verses.iter().map(|v| (v.book_number, v.chapter, v.verse)).collect();
        assert_eq!(refs, [(1, 1, 1), (1, 2, 1), (43, 3, 16)]);
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
