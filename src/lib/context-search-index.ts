import Fuse from "fuse.js"
import type { SemanticSearchResult } from "@/types/detection"

/** One verse as `get_translation_verses_for_search` sends it. */
export interface VerseRow {
  book_number: number
  book_name: string
  chapter: number
  verse: number
  text: string
}

/** What the page sends the fuzzy worker. */
export type FuzzyRequest =
  | { type: "load"; rows: VerseRow[] }
  | { type: "search"; id: number; query: string; limit: number }

/** What the worker sends back for a search. */
export interface FuzzyReply {
  id: number
  hits: SemanticSearchResult[]
}

// Fuse scores a misspelled word harshly, and a long verse more so: "lord is
// my shepard" against Psalm 23:1 comes out near 0.5, "god so lvoed the wrold"
// against John 3:16 near 0.27. This floor only drops the noise. The word
// check below does the real filtering.
const MIN_SIMILARITY = 0.15

function toDoc(row: VerseRow): SemanticSearchResult {
  return {
    verse_ref: `${row.book_name} ${row.chapter}:${row.verse}`,
    verse_text: row.text,
    book_name: row.book_name,
    book_number: row.book_number,
    chapter: row.chapter,
    verse: row.verse,
    similarity: 0,
  }
}

function makeIndex(rows: VerseRow[]): Fuse<SemanticSearchResult> {
  return new Fuse(rows.map(toDoc), {
    includeScore: true,
    shouldSort: true,
    // Fuse counts two swapped letters as two errors. 0.4 lets one swap in a
    // five-letter word through, as in "wrold".
    threshold: 0.4,
    ignoreLocation: true,
    minMatchCharLength: 2,
    keys: [
      { name: "verse_text", weight: 0.92 },
      { name: "book_name", weight: 0.08 },
    ],
  })
}

const wordsOf = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * Whether two words are at most `max` edits apart. An edit is one letter
 * added, dropped or changed, or two letters next to each other swapped.
 */
export function near(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false
  let before: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j]!, before[j - 2]! + 1)
      }
      best = Math.min(best, row[j]!)
    }
    if (best > max) return false
    before = prev
    prev = row
  }
  return prev[b.length]! <= max
}

/**
 * Every word of three letters or more has to be in the verse, give or take a
 * typo: one edit for a short word, two for a word of six or more. A short
 * word typed one letter longer than the verse word counts only when the extra
 * letter is a key pressed twice, as in "lordd". So "hello" does not find
 * "hell" and "good" does not find "God". Fuse alone lets "hello" through to
 * Psalm 23:1.
 */
function holdsEveryWord(query: string, text: string): boolean {
  const have = wordsOf(text)
  return wordsOf(query)
    .filter((w) => w.length >= 3)
    .every((w) => have.some((h) => (w.length >= 6 ? near(w, h, 2) : nearShort(w, h))))
}

function nearShort(typed: string, word: string): boolean {
  if (typed.length <= word.length) return near(typed, word, 1)
  if (typed.length > word.length + 1) return false
  for (let i = 1; i < typed.length; i++) {
    if (typed[i] === typed[i - 1] && typed.slice(0, i) + typed.slice(i + 1) === word) return true
  }
  return false
}

/**
 * The worker's side: holds one translation's index at a time and answers
 * searches against it. Loading another translation lets the old index go.
 */
export function fuzzyHost(): (msg: FuzzyRequest) => FuzzyReply | null {
  let index: Fuse<SemanticSearchResult> | null = null
  return (msg) => {
    if (msg.type === "load") {
      index = null
      index = makeIndex(msg.rows)
      return null
    }
    if (!index) return { id: msg.id, hits: [] }
    const hits = index
      .search(msg.query, { limit: msg.limit * 4 })
      .map(({ item, score }) => ({ ...item, similarity: Number((1 - (score ?? 1)).toFixed(4)) }))
      .filter((r) => r.similarity >= MIN_SIMILARITY && holdsEveryWord(msg.query, r.verse_text))
      .slice(0, msg.limit)
    return { id: msg.id, hits }
  }
}
