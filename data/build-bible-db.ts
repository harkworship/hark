/**
 * Builds hark.db from Bible JSON sources + cross-references.
 * Run: bun run data/build-bible-db.ts [--starter] [--out <path>]
 * Prereq: bun run data/download-sources.ts
 *
 * Pass `--starter` to build the smaller installer database (`data/hark-starter.db`
 * by default): KJV, cross-references, SDA Hymnal, and Popular Hymns. Other Bibles
 * and hymnals are installed on demand as packs.
 */

import { Database } from "bun:sqlite"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

const DATA_DIR = import.meta.dir
const DEFAULT_DB_PATH = join(DATA_DIR, "hark.db")
const STARTER_DB_PATH = join(DATA_DIR, "hark-starter.db")
const SCHEMA_PATH = join(DATA_DIR, "schema.sql")
const SOURCES_DIR = join(DATA_DIR, "sources")
const CROSS_REFS_PATH = join(DATA_DIR, "cross-refs", "cross_references.txt")
const HYMNAL_PATH = join(SOURCES_DIR, "adventist-hymnal.json")
const POPULAR_HYMNAL_PATH = join(SOURCES_DIR, "popular-hymnal.json")
const TWI_HYMNAL_PATH = join(SOURCES_DIR, "twi-hymnal.json")
const NKEKAHO_HYMNAL_PATH = join(SOURCES_DIR, "nkekaho-hymnal.json")

const STARTER_TRANSLATIONS = new Set(["KJV"])

function parseArgs(argv: string[]): { starter: boolean; dbPath: string } {
  let starter = false
  let outArg: string | null = null

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--starter") {
      starter = true
    } else if (arg === "--out") {
      const next = argv[++i]
      if (!next) {
        throw new Error("--out requires a file path")
      }
      outArg = next
    } else if (arg.startsWith("--out=")) {
      const val = arg.slice("--out=".length)
      if (!val) {
        throw new Error("--out requires a file path")
      }
      outArg = val
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  const dbPath = outArg ? resolve(outArg) : starter ? STARTER_DB_PATH : DEFAULT_DB_PATH
  return { starter, dbPath }
}

interface HymnSection {
  label: string
  kind: string
  lines: string[]
}

interface Hymn {
  // Nullable: Nkekaho supplement rows (N/NG codes) have no integer hymn number.
  number: number | null
  title: string
  sections: HymnSection[]
}

// OSIS book abbreviation → book number mapping
const OSIS_TO_NUM: Record<string, number> = {
  Gen: 1,
  Exod: 2,
  Lev: 3,
  Num: 4,
  Deut: 5,
  Josh: 6,
  Judg: 7,
  Ruth: 8,
  "1Sam": 9,
  "2Sam": 10,
  "1Kgs": 11,
  "2Kgs": 12,
  "1Chr": 13,
  "2Chr": 14,
  Ezra: 15,
  Neh: 16,
  Esth: 17,
  Job: 18,
  Ps: 19,
  Prov: 20,
  Eccl: 21,
  Song: 22,
  Isa: 23,
  Jer: 24,
  Lam: 25,
  Ezek: 26,
  Dan: 27,
  Hos: 28,
  Joel: 29,
  Amos: 30,
  Obad: 31,
  Jonah: 32,
  Mic: 33,
  Nah: 34,
  Hab: 35,
  Zeph: 36,
  Hag: 37,
  Zech: 38,
  Mal: 39,
  Matt: 40,
  Mark: 41,
  Luke: 42,
  John: 43,
  Acts: 44,
  Rom: 45,
  "1Cor": 46,
  "2Cor": 47,
  Gal: 48,
  Eph: 49,
  Phil: 50,
  Col: 51,
  "1Thess": 52,
  "2Thess": 53,
  "1Tim": 54,
  "2Tim": 55,
  Titus: 56,
  Phlm: 57,
  Heb: 58,
  Jas: 59,
  "1Pet": 60,
  "2Pet": 61,
  "1John": 62,
  "2John": 63,
  "3John": 64,
  Jude: 65,
  Rev: 66,
}

// Standard book abbreviations for our DB
const BOOK_ABBREVS: Record<string, string> = {
  Genesis: "Gen",
  Exodus: "Exod",
  Leviticus: "Lev",
  Numbers: "Num",
  Deuteronomy: "Deut",
  Joshua: "Josh",
  Judges: "Judg",
  Ruth: "Ruth",
  "1 Samuel": "1Sam",
  "2 Samuel": "2Sam",
  "1 Kings": "1Kgs",
  "2 Kings": "2Kgs",
  "1 Chronicles": "1Chr",
  "2 Chronicles": "2Chr",
  Ezra: "Ezra",
  Nehemiah: "Neh",
  Esther: "Esth",
  Job: "Job",
  Psalms: "Ps",
  Proverbs: "Prov",
  Ecclesiastes: "Eccl",
  "Song of Solomon": "Song",
  Isaiah: "Isa",
  Jeremiah: "Jer",
  Lamentations: "Lam",
  Ezekiel: "Ezek",
  Daniel: "Dan",
  Hosea: "Hos",
  Joel: "Joel",
  Amos: "Amos",
  Obadiah: "Obad",
  Jonah: "Jonah",
  Micah: "Mic",
  Nahum: "Nah",
  Habakkuk: "Hab",
  Zephaniah: "Zeph",
  Haggai: "Hag",
  Zechariah: "Zech",
  Malachi: "Mal",
  Matthew: "Matt",
  Mark: "Mark",
  Luke: "Luke",
  John: "John",
  Acts: "Acts",
  Romans: "Rom",
  "1 Corinthians": "1Cor",
  "2 Corinthians": "2Cor",
  Galatians: "Gal",
  Ephesians: "Eph",
  Philippians: "Phil",
  Colossians: "Col",
  "1 Thessalonians": "1Thess",
  "2 Thessalonians": "2Thess",
  "1 Timothy": "1Tim",
  "2 Timothy": "2Tim",
  Titus: "Titus",
  Philemon: "Phlm",
  Hebrews: "Heb",
  James: "Jas",
  "1 Peter": "1Pet",
  "2 Peter": "2Pet",
  "1 John": "1John",
  "2 John": "2John",
  "3 John": "3John",
  Jude: "Jude",
  Revelation: "Rev",
}

interface ScrollmapperJSON {
  translation: { name?: string; abbreviation?: string }
  books: Array<{
    name: string
    chapters: Array<{
      chapter: number
      verses: Array<{ verse: number; text: string }>
    }>
  }>
}

const TRANSLATIONS_META: Array<{
  file: string
  abbreviation: string
  title: string
  language: string
  license: string
}> = [
  // English
  {
    file: "KJV.json",
    abbreviation: "KJV",
    title: "King James Version",
    language: "en",
    license: "Public Domain",
  },
  {
    file: "NIV.json",
    abbreviation: "NIV",
    title: "New International Version",
    language: "en",
    license: "Biblica",
  },
  {
    file: "ESV.json",
    abbreviation: "ESV",
    title: "English Standard Version",
    language: "en",
    license: "Crossway",
  },
  {
    file: "NASB.json",
    abbreviation: "NASB",
    title: "New American Standard Bible",
    language: "en",
    license: "Lockman Foundation",
  },
  {
    file: "NKJV.json",
    abbreviation: "NKJV",
    title: "New King James Version",
    language: "en",
    license: "Thomas Nelson",
  },
  {
    file: "NLT.json",
    abbreviation: "NLT",
    title: "New Living Translation",
    language: "en",
    license: "Tyndale House",
  },
  {
    file: "AMP.json",
    abbreviation: "AMP",
    title: "Amplified Bible",
    language: "en",
    license: "Lockman Foundation",
  },
  // Non-English
  {
    file: "SpaRV.json",
    abbreviation: "SpaRV",
    title: "Reina-Valera 1909",
    language: "es",
    license: "Public Domain",
  },
  {
    file: "FreJND.json",
    abbreviation: "FreJND",
    title: "J.N. Darby French 1885",
    language: "fr",
    license: "Public Domain",
  },
  {
    file: "PorBLivre.json",
    abbreviation: "PorBLivre",
    title: "Biblia Livre",
    language: "pt",
    license: "Public Domain",
  },
]

function main() {
  const { starter, dbPath } = parseArgs(process.argv.slice(2))
  const translations = starter
    ? TRANSLATIONS_META.filter((m) => STARTER_TRANSLATIONS.has(m.abbreviation))
    : TRANSLATIONS_META

  if (starter) {
    const required = [
      join(SOURCES_DIR, "KJV.json"),
      CROSS_REFS_PATH,
      HYMNAL_PATH,
      POPULAR_HYMNAL_PATH,
    ]
    const missing = required.filter((p) => !existsSync(p))
    if (missing.length > 0) {
      throw new Error(
        `Starter build is missing required source files:\n  ${missing.join("\n  ")}\n` +
          "Run download:bible-data, download:hymnal, and download:popular-hymnal first.",
      )
    }
  }

  console.log(`\n🔨 Building ${starter ? "starter " : ""}${dbPath}...\n`)

  rmSync(dbPath, { force: true })
  rmSync(`${dbPath}-wal`, { force: true })
  rmSync(`${dbPath}-shm`, { force: true })

  const db = new Database(dbPath, { create: true })
  // Bundled databases live on read-only mounts (AppImage, /usr/lib, Program Files)
  // so keep rollback-journal mode instead of WAL.
  db.exec("PRAGMA journal_mode=DELETE;")

  // Create the schema one statement at a time, which FTS5 needs
  const schema = readFileSync(SCHEMA_PATH, "utf-8")
  // Skip comment-only fragments: db.exec rejects statements that contain no SQL.
  const statements = schema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s && s.split("\n").some((line) => line.trim() && !line.trim().startsWith("--")))
  for (const stmt of statements) {
    try {
      db.exec(stmt + ";")
    } catch (e) {
      console.error(`  ❌ Failed on SQL: ${stmt.substring(0, 60)}...`)
      throw e
    }
  }

  // Prepare insert statements
  const insertTranslation = db.prepare(
    "INSERT INTO translations (abbreviation, title, language, license) VALUES (?, ?, ?, ?)",
  )
  const insertBook = db.prepare(
    "INSERT INTO books (translation_id, book_number, name, abbreviation, testament) VALUES (?, ?, ?, ?, ?)",
  )
  const insertVerse = db.prepare(
    "INSERT INTO verses (translation_id, book_id, book_number, book_name, book_abbreviation, chapter, verse, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )

  // Process each translation
  for (const meta of translations) {
    const filePath = join(SOURCES_DIR, meta.file)
    console.log(`  📖 Processing ${meta.abbreviation}...`)

    let raw: string
    try {
      raw = readFileSync(filePath, "utf-8")
    } catch {
      console.log(`  ⏭ ${meta.file} not found, skipping`)
      continue
    }

    const data: ScrollmapperJSON = JSON.parse(raw)

    db.exec("BEGIN TRANSACTION")

    // Insert translation
    insertTranslation.run(meta.abbreviation, meta.title, meta.language, meta.license)
    const translationId = db.query("SELECT last_insert_rowid() as id").get() as { id: number }
    const tId = translationId.id

    let verseCount = 0

    // Insert books and verses
    for (let bookIdx = 0; bookIdx < data.books.length; bookIdx++) {
      const book = data.books[bookIdx]
      const bookNumber = bookIdx + 1
      const abbrev = BOOK_ABBREVS[book.name] || book.name.substring(0, 4)
      const testament = bookNumber <= 39 ? "OT" : "NT"

      insertBook.run(tId, bookNumber, book.name, abbrev, testament)
      const bookResult = db.query("SELECT last_insert_rowid() as id").get() as { id: number }
      const bookId = bookResult.id

      for (const chapter of book.chapters) {
        for (const verse of chapter.verses) {
          insertVerse.run(
            tId,
            bookId,
            bookNumber,
            book.name,
            abbrev,
            chapter.chapter,
            verse.verse,
            verse.text,
          )
          verseCount++
        }
      }
    }

    db.exec("COMMIT")
    console.log(`  ✓ ${meta.abbreviation}: ${data.books.length} books, ${verseCount} verses`)
  }

  // Build FTS5 index
  console.log("\n  🔍 Building FTS5 search index...")
  db.exec(
    "CREATE VIRTUAL TABLE IF NOT EXISTS verses_fts USING fts5(text, content='verses', content_rowid='id', tokenize='unicode61');",
  )
  db.exec("INSERT INTO verses_fts(rowid, text) SELECT id, text FROM verses;")
  console.log("  ✓ FTS5 index built")

  // Import cross-references
  console.log("\n  🔗 Importing cross-references...")
  let crossRefRaw: string
  try {
    crossRefRaw = readFileSync(CROSS_REFS_PATH, "utf-8")
  } catch {
    console.log("  ⏭ cross_references.txt not found, skipping")
    crossRefRaw = ""
  }

  if (crossRefRaw) {
    const insertCrossRef = db.prepare(
      "INSERT INTO cross_references (from_book, from_chapter, from_verse, to_book, to_chapter, to_verse_start, to_verse_end, votes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )

    function parseOsis(ref: string): { book: number; chapter: number; verse: number } | null {
      // Format: "Gen.1.1" or "1John.3.16"
      const parts = ref.split(".")
      if (parts.length < 3) return null
      const bookAbbrev = parts[0]
      const chapter = parseInt(parts[1])
      const verse = parseInt(parts[2])
      const book = OSIS_TO_NUM[bookAbbrev]
      if (!book || isNaN(chapter) || isNaN(verse)) return null
      return { book, chapter, verse }
    }

    const lines = crossRefRaw.split("\n")
    db.exec("BEGIN TRANSACTION")

    let crossRefCount = 0
    for (const line of lines) {
      if (line.startsWith("From") || line.startsWith("#") || !line.trim()) continue
      const [fromStr, toStr, votesStr] = line.split("\t")
      const from = parseOsis(fromStr)
      const to = parseOsis(toStr)
      if (!from || !to) continue

      const votes = parseInt(votesStr) || 0
      insertCrossRef.run(
        from.book,
        from.chapter,
        from.verse,
        to.book,
        to.chapter,
        to.verse,
        to.verse,
        votes,
      )
      crossRefCount++
    }

    db.exec("COMMIT")
    console.log(`  ✓ ${crossRefCount.toLocaleString()} cross-references imported`)
  }

  // Import songs / hymns
  console.log("\n  🎵 Importing songs...")

  const insertHymnal = db.prepare(
    "INSERT INTO hymnals (slug, name, language, family, license, builtin, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
  const insertSong = db.prepare(
    "INSERT INTO songs (hymnal_slug, number, title, collection) VALUES (?, ?, ?, ?)",
  )
  const insertSection = db.prepare(
    "INSERT INTO song_sections (song_id, position, label, kind, text) VALUES (?, ?, ?, ?, ?)",
  )
  // Standalone FTS over title + full lyrics; rowid maps to songs.id.
  db.exec(
    "CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(title, body, tokenize='unicode61');",
  )
  const insertFts = db.prepare("INSERT INTO songs_fts (rowid, title, body) VALUES (?, ?, ?)")

  function importHymns(
    hymns: Hymn[],
    hymnalSlug: string,
    collectionName: string,
  ): { songs: number; sections: number } {
    let songs = 0
    let sections = 0
    db.exec("BEGIN TRANSACTION")
    for (const hymn of hymns) {
      insertSong.run(hymnalSlug, hymn.number, hymn.title, collectionName)
      const songId = (db.query("SELECT last_insert_rowid() as id").get() as { id: number }).id

      hymn.sections.forEach((section, idx) => {
        insertSection.run(songId, idx, section.label, section.kind, section.lines.join("\n"))
        sections++
      })

      const body = hymn.sections.flatMap((s) => s.lines).join("\n")
      insertFts.run(songId, hymn.title, body)
      songs++
    }
    db.exec("COMMIT")
    return { songs, sections }
  }

  let totalSongs = 0
  let totalSections = 0

  // SDA Hymnal, always present
  try {
    const hymns: Hymn[] = JSON.parse(readFileSync(HYMNAL_PATH, "utf-8"))
    insertHymnal.run(
      "sda",
      "SDA Hymnal",
      "en",
      "sda",
      "Source: ariseforgod/adventist_hymnal (public domain typesetting)",
      1,
      0,
    )
    const { songs, sections } = importHymns(hymns, "sda", "SDA Hymnal")
    totalSongs += songs
    totalSections += sections
    console.log(`  ✓ SDA Hymnal: ${songs} songs, ${sections} sections imported`)
  } catch (e) {
    console.log(
      `  ⏭ adventist-hymnal.json not found or invalid, skipping SDA Hymnal (${
        (e as Error).message
      })`,
    )
  }

  // Popular Hymns, only if download:popular-hymnal has produced its source file
  if (existsSync(POPULAR_HYMNAL_PATH)) {
    try {
      const hymns: Hymn[] = JSON.parse(readFileSync(POPULAR_HYMNAL_PATH, "utf-8"))
      insertHymnal.run(
        "popular",
        "Popular Hymns",
        "en",
        null,
        "Public domain; reconstructed from the Open Hymnal Project (openhymnal.org) ABC corpus, with canonical lineation from Project Gutenberg hymnals via soulxone/psc-hymnal",
        1,
        1,
      )
      const { songs, sections } = importHymns(hymns, "popular", "Popular Hymns")
      totalSongs += songs
      totalSections += sections
      console.log(`  ✓ Popular Hymns: ${songs} songs, ${sections} sections imported`)
    } catch (e) {
      console.log(
        `  ⏭ popular-hymnal.json invalid, skipping Popular Hymns (${(e as Error).message})`,
      )
    }
  } else {
    console.log(
      "  ⏭ popular-hymnal.json not found, skipping Popular Hymns (run download:popular-hymnal when ready)",
    )
  }

  // SDA Hymnal (Twi). Same numbering as the English SDA and in the 'sda' family,
  // so the app can switch a hymn between languages. Only if the source exists
  // and not building the starter installer DB (installed as a pack instead).
  if (!starter && existsSync(TWI_HYMNAL_PATH)) {
    try {
      const hymns: Hymn[] = JSON.parse(readFileSync(TWI_HYMNAL_PATH, "utf-8"))
      insertHymnal.run(
        "sda-twi",
        "SDA Hymnal (Twi)",
        "tw",
        "sda",
        "Twi translation of the SDA Hymnal; bundled for church use (source: twisdahymnal.com, public site)",
        1,
        2,
      )
      const { songs, sections } = importHymns(hymns, "sda-twi", "SDA Hymnal (Twi)")
      totalSongs += songs
      totalSections += sections
      console.log(`  ✓ SDA Hymnal (Twi): ${songs} songs, ${sections} sections imported`)
    } catch (e) {
      console.log(
        `  ⏭ twi-hymnal.json invalid, skipping SDA Hymnal (Twi) (${(e as Error).message})`,
      )
    }
  } else if (!starter) {
    console.log(
      "  ⏭ twi-hymnal.json not found, skipping SDA Hymnal (Twi) (run download:twi-hymnal when ready)",
    )
  }

  // Nkekaho, the Twi-only supplement (N/NG codes), shipped as its own hymnal.
  // It has no English counterpart, so it's not in the 'sda' family. Only if the
  // source exists and not building the starter installer DB.
  if (!starter && existsSync(NKEKAHO_HYMNAL_PATH)) {
    try {
      const hymns: Hymn[] = JSON.parse(readFileSync(NKEKAHO_HYMNAL_PATH, "utf-8"))
      insertHymnal.run(
        "nkekaho",
        "Nkekaho",
        "tw",
        null,
        "Twi-only SDA hymnal supplements (Nkekaho, N/NG codes); bundled for church use (source: twisdahymnal.com, public site)",
        1,
        3,
      )
      const { songs, sections } = importHymns(hymns, "nkekaho", "Nkekaho")
      totalSongs += songs
      totalSections += sections
      console.log(`  ✓ Nkekaho: ${songs} songs, ${sections} sections imported`)
    } catch (e) {
      console.log(`  ⏭ nkekaho-hymnal.json invalid, skipping Nkekaho (${(e as Error).message})`)
    }
  } else if (!starter) {
    console.log(
      "  ⏭ nkekaho-hymnal.json not found, skipping Nkekaho (run download:twi-hymnal when ready)",
    )
  }

  console.log(`  ✓ ${totalSongs} total songs, ${totalSections} total sections`)

  // Optimize
  console.log("\n  ⚡ Optimizing database...")
  db.exec("PRAGMA optimize;")
  db.exec("ANALYZE;")

  // Stats
  const verseTotal = db.query("SELECT COUNT(*) as c FROM verses").get() as { c: number }
  const transTotal = db.query("SELECT COUNT(*) as c FROM translations").get() as { c: number }
  const crossTotal = db.query("SELECT COUNT(*) as c FROM cross_references").get() as { c: number }

  console.log(`\n✅ Database built successfully!`)
  console.log(`   ${transTotal.c} translations`)
  console.log(`   ${verseTotal.c.toLocaleString()} verses`)
  console.log(`   ${crossTotal.c.toLocaleString()} cross-references`)
  console.log(`   ${totalSongs.toLocaleString()} songs`)
  console.log(`   📁 ${dbPath}\n`)

  db.close()
}

main()
