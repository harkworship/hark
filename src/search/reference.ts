import { parseReference, type ParsedReference } from "@/lib/reference-parser"
import type { Book } from "@/types"

/** Where the Bible picker is, worked out from the text in its field. */
export type PickerStep =
  | { kind: "books"; books: Book[] }
  | { kind: "chapters"; book: Book }
  | { kind: "verses"; book: Book; chapter: number; from?: number; to?: number }

const TO_ARABIC: Record<string, string> = { I: "1", II: "2", III: "3" }
const TO_ROMAN: Record<string, string> = { "1": "I", "2": "II", "3": "III" }

/** Some sources name books "I Samuel". On screen they read "1 Samuel". */
export function bookLabel(name: string): string {
  return name.replace(/^(III|II|I)\s+/, (_, r: string) => `${TO_ARABIC[r]} `)
}

/** "1 John" for a book stored as "I John", and the other way round. */
function swapNumeral(q: string): string {
  const arabic = /^([1-3])\s*(?=\p{L})/u.exec(q)
  if (arabic) return `${TO_ROMAN[arabic[1]!]} ${q.slice(arabic[0].length)}`
  const roman = /^(III|II|I)\s+/i.exec(q)
  if (roman) return `${TO_ARABIC[roman[1]!.toUpperCase()]} ${q.slice(roman[0].length)}`
  return q
}

/**
 * Read a typed reference. Takes an en dash for a range, ignores a trailing
 * ":" or "-" while the operator is still typing, and takes either numeral
 * style for numbered books.
 */
export function readReference(query: string, books: Book[]): ParsedReference | null {
  const q = query
    .trim()
    .replace(/–/g, "-")
    .replace(/[:-]\s*$/, "")
  if (!q) return null
  return (
    parseReference(q, books) ?? parseReference(swapNumeral(q), books) ?? looseReference(q, books)
  )
}

const squash = (s: string) => s.toLowerCase().replace(/[\s.]/g, "")

/**
 * A book named by the start of its name, as people type it: "1 cor 13:4",
 * "psalm 23", "rev 21". The first book in Bible order wins a tie. It needs two
 * letters at least, so a word and a number such as "a 1" is not read as Amos.
 */
function looseReference(q: string, books: Book[]): ParsedReference | null {
  const m = /^(.*?\p{L}.*?)\s*(\d+)\s*(?::\s*(\d+)\s*(?:-\s*(\d+))?)?$/u.exec(q)
  if (!m || (m[1]!.match(/\p{L}/gu)?.length ?? 0) < 2) return null
  const typed = [squash(m[1]!), squash(swapNumeral(m[1]!))]
  const names = (b: Book) => [b.name, bookLabel(b.name), b.abbreviation].map(squash)
  const book =
    books.find((b) => names(b).some((n) => typed.includes(n))) ??
    books.find((b) => names(b).some((n) => typed.some((t) => n.startsWith(t))))
  if (!book) return null
  const chapter = Number(m[2])
  if (m[3] === undefined) return { book, chapter, startVerse: undefined, endVerse: undefined }
  const a = Number(m[3])
  const b = m[4] !== undefined ? Number(m[4]) : a
  return { book, chapter, startVerse: Math.min(a, b), endVerse: Math.max(a, b) }
}

function namesOf(book: Book): string[] {
  return [book.name, book.abbreviation, bookLabel(book.name)].map((n) => n.toLowerCase())
}

/** Books whose name, or any word of it, starts with the text: "cor" finds both Corinthians. */
export function filterBooks(query: string, books: Book[]): Book[] {
  const q = query.trim().toLowerCase()
  if (!q) return books
  const alt = swapNumeral(query.trim()).toLowerCase()
  return books.filter((b) =>
    namesOf(b).some((n) => (" " + n).includes(" " + q) || n.startsWith(alt)),
  )
}

export function pickerStep(query: string, books: Book[]): PickerStep {
  const q = query.trim()
  if (!q) return { kind: "books", books }
  const ref = readReference(q, books)
  if (ref) {
    return {
      kind: "verses",
      book: ref.book,
      chapter: ref.chapter,
      from: ref.startVerse,
      to: ref.endVerse,
    }
  }
  // Only a whole name opens the chapters. An abbreviation such as "gen" is
  // also the start of the name, and jumping there mid-word would flicker.
  const lower = q.toLowerCase()
  const alt = swapNumeral(q).toLowerCase()
  const exact = books.find((b) =>
    [b.name, bookLabel(b.name)].some((n) => [lower, alt].includes(n.toLowerCase())),
  )
  if (exact) return { kind: "chapters", book: exact }
  const found = filterBooks(q, books)
  // A space after the only match means the name is done, as in "psa ".
  if (found.length === 1 && query.endsWith(" ")) return { kind: "chapters", book: found[0]! }
  return { kind: "books", books: found }
}

/** The field text for a place in the picker. */
export function referenceText(book: Book, chapter?: number, from?: number, to?: number): string {
  const name = bookLabel(book.name)
  if (chapter == null) return `${name} `
  if (from == null) return `${name} ${chapter}`
  if (to == null || to === from) return `${name} ${chapter}:${from}`
  return `${name} ${chapter}:${Math.min(from, to)}-${Math.max(from, to)}`
}

/** "John 3:16–18" for a pick. */
export function pickLabel(book: Book, chapter: number, from: number, to: number): string {
  const name = bookLabel(book.name)
  return from === to ? `${name} ${chapter}:${from}` : `${name} ${chapter}:${from}–${to}`
}

/** "Verse 16" or "Verses 16–18". */
export function rangeLabel(from: number, to: number): string {
  return from === to ? `Verse ${from}` : `Verses ${from}–${to}`
}

const MOVES: Record<string, [row: number, col: number] | undefined> = {
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
}

/**
 * Move a cursor through tiles laid out in sections of `cols` columns, such as
 * the Old and New Testament grids. Left and right run through the tiles in
 * order. Up and down keep the column, landing on the last tile of a short row.
 * Returns null for a key that is not a move.
 */
export function gridMove(
  index: number,
  sections: number[],
  cols: number,
  key: string,
): number | null {
  const count = sections.reduce((a, b) => a + b, 0)
  if (count === 0) return null
  if (key === "Home") return 0
  if (key === "End") return count - 1
  const move = MOVES[key]
  if (!move) return null
  const at = Math.min(Math.max(index, 0), count - 1)
  if (move[1]) return Math.min(Math.max(at + move[1], 0), count - 1)

  // Lay out every tile as a row and column, with each section on fresh rows.
  const rows: number[][] = []
  let start = 0
  for (const size of sections) {
    for (let i = 0; i < size; i += cols) {
      rows.push(Array.from({ length: Math.min(cols, size - i) }, (_, k) => start + i + k))
    }
    start += size
  }
  const row = rows.findIndex((r) => r.includes(at))
  const col = rows[row]!.indexOf(at)
  const next = rows[row + move[0]]
  if (!next) return at
  return next[Math.min(col, next.length - 1)]!
}

/**
 * A query for the verse text index. Each word is quoted, so punctuation such
 * as an apostrophe can not break the match syntax, and the last word matches
 * as a prefix while it is still being typed.
 */
export function verseTextQuery(q: string): string {
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return words.map((w, i) => (i === words.length - 1 ? `"${w}"*` : `"${w}"`)).join(" ")
}
