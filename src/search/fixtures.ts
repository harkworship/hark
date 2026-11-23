import type { ActiveTranslation } from "@/stores/bible-store"
import type { Book, Song, SongHit, Verse } from "@/types"

/** Small Bible and hymn data for the search tests. */

function book(n: number, name: string, abbreviation: string, chapters: number): Book {
  return {
    id: n,
    translation_id: 1,
    book_number: n,
    name,
    abbreviation,
    testament: n <= 39 ? "OT" : "NT",
    chapters,
  }
}

export const BOOKS: Book[] = [
  book(1, "Genesis", "Gen", 50),
  book(2, "Exodus", "Exod", 40),
  book(9, "I Samuel", "1Sam", 31),
  book(43, "John", "John", 21),
  book(46, "I Corinthians", "1Cor", 16),
  book(47, "II Corinthians", "2Cor", 13),
]

export function verse(bookNumber: number, chapter: number, n: number): Verse {
  const b = BOOKS.find((x) => x.book_number === bookNumber)!
  return {
    id: bookNumber * 1_000_000 + chapter * 1_000 + n,
    translation_id: 1,
    book_number: bookNumber,
    book_name: b.name,
    book_abbreviation: b.abbreviation,
    chapter,
    verse: n,
    text: `${b.name} ${chapter}:${n} text`,
  }
}

/** Every chapter has 36 verses, enough for three rows of tiles. */
export function chapter(bookNumber: number, n: number): Verse[] {
  const b = BOOKS.find((x) => x.book_number === bookNumber)
  if (!b || n < 1 || n > b.chapters) return []
  return Array.from({ length: 36 }, (_, i) => verse(bookNumber, n, i + 1))
}

export const GRACE: Song = {
  id: 108,
  number: 108,
  title: "Amazing Grace",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [1, 2, 3, 4].map((n) => ({
    position: n,
    label: `Verse ${n}`,
    kind: "verse",
    text: `Grace line ${n}\nsecond line`,
  })),
}

export const GRACE_HIT: SongHit = {
  id: GRACE.id,
  number: GRACE.number,
  title: GRACE.title,
  collection: GRACE.collection,
  hymnalSlug: GRACE.hymnalSlug,
  firstLine: "Grace line 1",
  sections: 4,
}

/**
 * Rust's Bible switches, as the tests model them. Each switch takes the next
 * number when it arrives, and an older one never undoes a newer one. The
 * numbers only grow, so they stay ahead of the store across tests.
 */
export const rustBible = {
  id: 1,
  taken: 0,
  inForce: 0,
  /** Number a switch as it arrives. */
  number(): number {
    return ++this.taken
  },
  /** Put switch `revision` in force unless a newer one is. Returns what is in force. */
  apply(revision: number, id: number): ActiveTranslation {
    if (revision > this.inForce) {
      this.inForce = revision
      this.id = id
    }
    return { translation_id: this.id, revision: this.inForce }
  },
}

/** Answers the Tauri commands that search uses. */
export async function answer(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
  switch (cmd) {
    case "list_books":
      return BOOKS
    case "get_chapter":
      return chapter(args.bookNumber as number, args.chapter as number)
    case "find_songs":
      return String(args.query).toLowerCase().startsWith("amaz") ? [GRACE_HIT] : []
    case "get_song":
      return args.id === GRACE.id ? GRACE : null
    case "search_verses":
      return String(args.query).includes('"love"') ? [verse(43, 3, 16)] : []
    case "set_active_translation":
      return rustBible.apply(rustBible.number(), args.translationId as number)
    case "semantic_search":
      return { hits: [], words_failed: false }
    case "list_hymnals":
      return []
    default:
      return null
  }
}
