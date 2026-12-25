import type { Book, Verse } from "@/types/bible"

/** A parsed scripture reference. `startVerse`/`endVerse` absent ⇒ whole chapter. */
export interface ParsedReference {
  book: Book
  chapter: number
  startVerse?: number
  endVerse?: number
}

const EN_DASH = "–"

/**
 * Render a set of verses as a display reference, collapsing contiguous runs
 * into ranges: `John 3:16`, `John 3:16–21`, `John 3:16, 18, 20`,
 * `John 3:16–18, 20`. Verses are sorted first; assumes a single book/chapter.
 */
export function formatPassageReference(verses: Verse[]): string {
  if (verses.length === 0) return ""
  const sorted = [...verses].sort((a, b) => a.verse - b.verse)
  const { book_name, chapter } = sorted[0]!

  const runs: Array<[number, number]> = []
  for (const { verse } of sorted) {
    const last = runs[runs.length - 1]
    if (last && verse === last[1] + 1) last[1] = verse
    else if (!last || verse !== last[1]) runs.push([verse, verse])
  }

  const parts = runs.map(([a, b]) => (a === b ? `${a}` : `${a}${EN_DASH}${b}`))
  return `${book_name} ${chapter}:${parts.join(", ")}`
}

/** Lower case without accents, so "genesis" finds "Génesis". */
export const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")

/**
 * Parse a typed reference (`John 3:16`, `John 3:16-21`, `Genesis 1`, `Jn 3:16`)
 * against the loaded book list. Resolves the book by the longest matching name
 * or abbreviation prefix; normalizes reversed ranges. Returns null on no match.
 */
export function parseReference(query: string, books: Book[]): ParsedReference | null {
  const lower = fold(query.trim())
  if (!lower) return null

  let best: { book: Book; len: number } | null = null
  for (const book of books) {
    for (const token of [book.name, book.abbreviation]) {
      const t = fold(token)
      if (!lower.startsWith(t)) continue
      // The token must end at a non-letter boundary so "John" doesn't match "Johnson".
      const next = lower[t.length]
      if (next !== undefined && /[a-z]/.test(next)) continue
      if (!best || t.length > best.len) best = { book, len: t.length }
    }
  }
  if (!best) return null

  const rest = lower.slice(best.len).trim()
  const m = rest.match(/^(\d+)\s*(?::\s*(\d+)\s*(?:-\s*(\d+))?)?$/)
  if (!m) return null

  const chapter = Number(m[1])
  if (m[2] === undefined) {
    return { book: best.book, chapter, startVerse: undefined, endVerse: undefined }
  }
  let startVerse = Number(m[2])
  let endVerse = m[3] !== undefined ? Number(m[3]) : startVerse
  if (endVerse < startVerse) [startVerse, endVerse] = [endVerse, startVerse]
  return { book: best.book, chapter, startVerse, endVerse }
}
