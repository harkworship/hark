import type { ParsedReference } from "@/lib/reference-parser"
import type { Book, MediaItem, Presentation, SongHit, SongSummary, Verse } from "@/types"
import { bookLabel, readReference } from "@/lib/bible-reference"
import type { Scope } from "./store"

/** One line in the finder. */
export type Row =
  | { kind: "reference"; key: string; ref: ParsedReference; label: string }
  | { kind: "picker"; key: string }
  | { kind: "verse"; key: string; verse: Verse }
  | { kind: "song"; key: string; hit: SongHit }
  | { kind: "media"; key: string; item: MediaItem }
  | { kind: "deck"; key: string; deck: Presentation }

export interface RowSources {
  query: string
  scope: Scope
  books: Book[]
  songs: SongHit[]
  verses: Verse[]
  /** The scope, text and Bible the songs and verses answer. Other results are left out. */
  answered: string
  /** The active Bible. */
  translationId: number
  media: MediaItem[]
  decks: Presentation[]
}

/** Which scope, text and Bible a set of song and verse results answers. */
export function answerKey(scope: Scope, query: string, translationId: number): string {
  return `${scope}|${translationId}|${query.trim()}`
}

/** In All, each kind gets a few lines so one kind can't bury the rest. */
const FEW = 4
const MANY = 200

/** How near a name is to the words: 0 is the name itself, 1 starts with them, 2 is any other hit. */
function distance(name: string, q: string): number {
  const at = name.trim().toLowerCase()
  const words = q.toLowerCase()
  if (at === words) return 0
  return at.startsWith(words) ? 1 : 2
}

/** The nearest first, and otherwise in the order they came. */
function nearest<T>(list: T[], of: (t: T) => number): T[] {
  const at: T[][] = [[], [], []]
  for (const t of list) at[of(t)]!.push(t)
  return at.flat()
}

function named<T>(list: T[], name: (t: T) => string, q: string, cap: number): T[] {
  if (!q) return list.slice(0, cap)
  const lower = q.toLowerCase()
  const found = list.filter((t) => name(t).toLowerCase().includes(lower))
  return nearest(found, (t) => distance(name(t), q)).slice(0, cap)
}

function songDistance(song: SongSummary, q: string): number {
  return String(song.number) === q ? 0 : distance(song.title, q)
}

/** The songs found for the words, with that number or name first, then names that start with them. */
export function nearestSongs(songs: SongSummary[], q: string): SongSummary[] {
  return nearest(songs, (s) => songDistance(s, q))
}

function rowDistance(row: Row, q: string): number {
  if (row.kind === "song") return songDistance(row.hit, q)
  if (row.kind === "media") return distance(row.item.name, q)
  return row.kind === "deck" ? distance(row.deck.title, q) : 2
}

/** "John 3:16–18" or "John 3" for a typed reference. */
export function referenceLabel(ref: ParsedReference): string {
  const name = `${bookLabel(ref.book.name)} ${ref.chapter}`
  if (ref.startVerse == null) return name
  if (ref.endVerse == null || ref.endVerse === ref.startVerse) return `${name}:${ref.startVerse}`
  return `${name}:${ref.startVerse}–${ref.endVerse}`
}

/**
 * The finder's lines for the text and scope. A typed reference comes first,
 * then anything with exactly that name, then names that start with the words.
 * The rest follow as hymns, verse text, media and slides. An empty field in All
 * or Bible offers the Bible picker; in Media or Slides it lists the whole library.
 */
export function buildRows(src: RowSources): Row[] {
  const q = src.query.trim()
  const { scope } = src
  const all = scope === "all"
  const reference: Row[] = []
  const rows: Row[] = []
  // Until the backend answers the new text in this Bible, the old answer
  // would put the wrong row on top, or a verse from another translation.
  const fresh = src.answered === answerKey(scope, q, src.translationId)

  if (all || scope === "bible") {
    const ref = q ? readReference(q, src.books) : null
    // A chapter past the end of the book is no place, so it does not take the top row.
    if (ref && ref.chapter <= ref.book.chapters)
      reference.push({ kind: "reference", key: "ref", ref, label: referenceLabel(ref) })
  }
  if (fresh && (all || scope === "songs")) {
    for (const hit of src.songs)
      rows.push({ kind: "song", key: `s:${hit.hymnalSlug}:${hit.id}`, hit })
  }
  if (fresh && (all || scope === "bible")) {
    for (const verse of src.verses) {
      const key = `v:${verse.book_number}:${verse.chapter}:${verse.verse}`
      rows.push({ kind: "verse", key, verse })
    }
  }
  if ((all && q) || scope === "media") {
    for (const item of named(src.media, (m) => m.name, q, all ? FEW : MANY)) {
      rows.push({ kind: "media", key: `m:${item.id}`, item })
    }
  }
  if ((all && q) || scope === "slides") {
    for (const deck of named(src.decks, (d) => d.title, q, all ? FEW : MANY)) {
      rows.push({ kind: "deck", key: `d:${deck.id}`, deck })
    }
  }
  const picker: Row[] = scope === "bible" || (all && !q) ? [{ kind: "picker", key: "picker" }] : []
  return [...reference, ...(q ? nearest(rows, (r) => rowDistance(r, q)) : rows), ...picker]
}

/** What the count beside the field says. */
export function countLabel(scope: Scope, rows: Row[]): string {
  const n = rows.filter((r) => r.kind !== "picker").length
  const word: Record<Scope, [string, string]> = {
    all: ["result", "results"],
    songs: ["song", "songs"],
    bible: ["verse", "verses"],
    media: ["item", "items"],
    slides: ["deck", "decks"],
  }
  const [one, many] = word[scope]
  return `${n} ${n === 1 ? one : many}`
}
