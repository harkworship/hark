import { fold, parseReference, type ParsedReference } from "@/lib/reference-parser"
import type { Book, Verse } from "@/types"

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
 * Short forms people type, by standard book number. Two letters from the
 * start of a name, such as "ro", count only when listed here, so words such
 * as "he" and "so" are not read as books. "jo" is read as John, the book
 * people mean far more often than Joshua or Jonah.
 */
const SHORT = new Map(
  `
  1 gn ge
  2 ex
  3 lv
  4 nm nb nu
  5 dt
  6 jsh
  7 jdg jg jdgs
  8 rth
  9 1sm
  10 2sm
  11 1kg 1kgs
  12 2kg 2kgs
  18 jb
  19 pss
  20 prv pr
  21 qoh ec
  22 sos ss sg cant songofsongs
  24 jr
  25 lm
  26 ezk
  27 dn da
  28 hs
  29 jl
  32 jnh
  33 mc
  35 hb
  36 zp
  37 hg
  38 zc
  39 ml
  40 mt
  41 mk mrk
  42 lk
  43 jn jhn jo
  44 ac
  45 rm ro
  48 ga
  49 ep
  50 php
  54 1tm
  55 2tm
  57 phm phlm
  59 jm
  60 1pt
  61 2pt
  62 1jn 1jhn 1jo
  63 2jn 2jhn 2jo
  64 3jn 3jhn 3jo
  65 jd
  66 rv revelations`
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [n, ...forms] = line.trim().split(" ")
      return forms.map((f) => [f, Number(n)] as const)
    }),
)

const squash = (s: string) => fold(s).replace(/[\s.]/g, "")

/** The book a short form names, if the translation has it. */
function shortForm(typed: string, books: Book[]): Book | undefined {
  const n = SHORT.get(squash(typed)) ?? SHORT.get(squash(swapNumeral(typed)))
  return n == null ? undefined : books.find((b) => b.book_number === n)
}

/**
 * Read a typed reference. Takes ":", "." or a space between chapter and verse,
 * "verse" or "v", an en dash or "to" for a range, ignores a trailing ":" or "-" while the operator
 * is still typing, and takes either numeral style for numbered books. In a book
 * of one chapter, such as Jude, one number is a verse. Chapter 0 and verse 0
 * are no place.
 */
export function readReference(query: string, books: Book[]): ParsedReference | null {
  const q = query
    .trim()
    .replace(/–/g, "-")
    .replace(/^(.*?\p{L})\.?\s+(chapter|ch)\.?\s*(?=\d)/iu, withoutChapter)
    .replace(/(\d)\s*(?:v|ve|ver|vers|verses?|vs)\.?\s*(?=\d|$)/gi, "$1:")
    .replace(/(\d)\s*(?:to|through)\s*(?=\d|$)/gi, "$1-")
    .replace(/[:.-]\s*$/, "")
    .replace(/(\d)\s*\.\s*(?=\d)/g, "$1:")
    .replace(/(\d)\s+(?=\d+\s*(?:-\s*\d+\s*)?$)/, "$1:")
  if (!q) return null
  const ref =
    parseReference(q, books) ?? parseReference(swapNumeral(q), books) ?? looseReference(q, books)
  if (ref) return ref.chapter < 1 || ref.startVerse === 0 ? null : oneChapter(ref)
  // "Jude verse 5" has no chapter to name.
  const verse = /^(.*?\p{L})\.?\s+(?:v|ve|ver|vers|verses?|vs)\.?\s*(\d.*)$/iu.exec(q)
  if (verse) return inOneChapter(readReference(`${verse[1]} ${verse[2]}`, books))
  // "Jude 3-5" is a range of verses.
  const range = q.includes(":") ? null : /^(.*\p{L}.*?)\s*(\d+\s*-\s*\d+)$/u.exec(q)
  return range && inOneChapter(readReference(`${range[1]} 1:${range[2]}`, books))
}

/** "john chapter 3" as "john 3". The "Ch" of "II Ch 7" is Chronicles, and stays. */
function withoutChapter(typed: string, before: string, word: string): string {
  return word.toLowerCase() === "ch" && /^i{1,3}$/i.test(before) ? typed : `${before} `
}

/** A place read from a verse alone, if its book has the one chapter that makes that enough. */
function inOneChapter(ref: ParsedReference | null): ParsedReference | null {
  return ref?.book.chapters === 1 ? ref : null
}

function oneChapter(ref: ParsedReference): ParsedReference {
  if (ref.book.chapters !== 1 || ref.startVerse != null || ref.chapter === 1) return ref
  return { book: ref.book, chapter: 1, startVerse: ref.chapter, endVerse: ref.chapter }
}

/**
 * A book named by the start of its name, as people type it: "1 cor 13:4",
 * "psalm 23", "rev 21", or by a short form such as "jn 3:16". The first book
 * in Bible order wins a tie. A whole name or a short form needs two letters,
 * so a word and a number such as "a 1" is not read as Amos. The start of a
 * name needs three, so "he 3" and "ma 5" stay words.
 */
function looseReference(q: string, books: Book[]): ParsedReference | null {
  const m = /^(.*?\p{L}.*?)\s*(\d+)\s*(?::\s*(\d+)\s*(?:-\s*(\d+))?)?$/u.exec(q)
  if (!m || (m[1]!.match(/\p{L}/gu)?.length ?? 0) < 2) return null
  const typed = [squash(m[1]!), squash(swapNumeral(m[1]!))]
  const names = (b: Book) => [b.name, bookLabel(b.name), b.abbreviation].map(squash)
  const book =
    books.find((b) => names(b).some((n) => typed.includes(n))) ??
    shortForm(m[1]!, books) ??
    (typed[0]!.length < 3
      ? undefined
      : books.find((b) => names(b).some((n) => typed.some((t) => n.startsWith(t)))))
  if (!book) return null
  const chapter = Number(m[2])
  if (m[3] === undefined) return { book, chapter, startVerse: undefined, endVerse: undefined }
  const a = Number(m[3])
  const b = m[4] !== undefined ? Number(m[4]) : a
  return { book, chapter, startVerse: Math.min(a, b), endVerse: Math.max(a, b) }
}

function namesOf(book: Book): string[] {
  return [book.name, book.abbreviation, bookLabel(book.name)].map(fold)
}

/**
 * Books whose name, or any word of it, starts with the text: "cor" finds both
 * Corinthians. A short form such as "jn" finds its book too.
 */
export function filterBooks(query: string, books: Book[]): Book[] {
  const [q, alt] = [query.trim(), swapNumeral(query.trim())].map(fold) as [string, string]
  if (!q) return books
  const short = shortForm(q, books)
  return books.filter(
    (b) => b === short || namesOf(b).some((n) => (" " + n).includes(" " + q) || n.startsWith(alt)),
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
  const typed = [q, swapNumeral(q)].map(fold)
  const exact = books.find((b) => [b.name, bookLabel(b.name)].some((n) => typed.includes(fold(n))))
  if (exact) return { kind: "chapters", book: exact }
  const found = filterBooks(q, books)
  // A space after the only match means the name is done, as in "psa ".
  if (found.length === 1 && query.endsWith(" ")) return { kind: "chapters", book: found[0]! }
  return { kind: "books", books: found }
}

/** The field text for a place in the picker, ready for what comes next: "John ", then "John 3:". */
export function referenceText(book: Book, chapter?: number, from?: number, to?: number): string {
  const name = bookLabel(book.name)
  if (chapter == null) return `${name} `
  if (from == null) return `${name} ${chapter}:`
  if (to == null || to === from) return `${name} ${chapter}:${from}`
  return `${name} ${chapter}:${Math.min(from, to)}-${Math.max(from, to)}`
}

/**
 * The field text once a key is typed at the end of `was`, or over all of it,
 * as after Enter on "john 3" in the finder. Once a chapter is picked, "16",
 * ":16", " 16" and "v 16" are all its verse. A letter starts another book. So
 * does one after a 1, 2 or 3, which was read as a verse until "1 c" showed it
 * was the start of 1 Corinthians.
 */
export function typedOn(was: string, now: string, books: Book[]): string {
  // "1 t" and "1 th" may still be "1 to 3" and "1 through 3".
  const numbered = /\d:([1-3])(\s*)((?!th?$)\p{L}.*)$/iu.exec(now)
  if (numbered && filterBooks(`${numbered[1]} ${numbered[3]}`, books).length > 0)
    return numbered.slice(1).join("")

  const step = pickerStep(was, books)
  if (step.kind !== "verses" || step.from != null) return now
  const chapter = was.replace(/[\s:.]+$/, "")
  const typed = was.endsWith(":") && now.startsWith(was) ? now.slice(was.length) : now
  if (/^\d+(?!\s*\p{L})/u.test(typed)) return `${chapter}:${typed}`
  if (/^[\s:.]/.test(typed)) return chapter + typed
  if (/^v/i.test(typed) && filterBooks(typed, books).length === 0) return `${chapter} ${typed}`
  return typed || now
}

/**
 * The verses from `from` to `to` in a chapter. Both ends must be in the
 * chapter, so John 3:16-999 picks nothing, and so does a range that starts or
 * ends on a verse the translation leaves out. A verse left out inside the
 * range is skipped.
 */
export function versesBetween(chapter: Verse[], from: number, to: number): Verse[] {
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const has = (n: number) => chapter.some((v) => v.verse === n)
  if (!has(lo) || !has(hi)) return []
  return chapter.filter((v) => v.verse >= lo && v.verse <= hi)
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
