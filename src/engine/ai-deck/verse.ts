/**
 * Fills the scripture slides of a Hark Builder deck from the local Bible. The
 * model only names a reference. The words come from the operator's own
 * translation, so a verse on screen is never something the model wrote.
 *
 * A range becomes one slide per verse, each with its own reference. A single
 * verse over `LONG_VERSE_WORDS` words is cut at a natural break into parts
 * that carry the same reference.
 */
import type { Book, Verse } from "@/types/bible"
import { formatPassageReference } from "@/lib/reference-parser"
import { readReference } from "@/lib/bible-reference"
import { cutOnce } from "@/lib/kits/fit"
import { markedString, parseMarked } from "@/lib/kits/meter"
import type { VerseFill } from "./build-kit"
import type { BuilderPlan } from "./plan"

/** A verse longer than this is cut into two or more slides. */
export const LONG_VERSE_WORDS = 40

export type GetChapter = (bookNumber: number, chapter: number) => Promise<Verse[]>

export interface BibleDeps {
  books: Book[]
  /** The translation's short name, like "KJV", for the message. */
  translation: string
  getChapter: GetChapter
}

export interface VerseResult {
  /** By slide number in the plan, 0-based, the slides one reference makes in order. Only references that were found. */
  verses: Record<number, VerseFill[]>
  /** Normalized display references for non-scripture slides (such as a title slide), by 0-based slide index. */
  refs?: Record<number, string>
  /** One line for the island for each reference that wasn't found. */
  missing: string[]
}

const EN_DASH = "–"

/** English services write "Psalm 119:105" rather than "Psalms 119:105". */
export const displayReference = (ref: string): string => ref.replace(/^Psalms (?=\d)/, "Psalm ")

function formatParsedReference(parsed: NonNullable<ReturnType<typeof readReference>>): string {
  const { book, chapter, startVerse, endVerse } = parsed
  const base = `${book.name} ${chapter}`
  if (startVerse === undefined) return displayReference(base)
  const range =
    endVerse !== undefined && endVerse !== startVerse
      ? `${startVerse}${EN_DASH}${endVerse}`
      : `${startVerse}`
  return displayReference(`${base}:${range}`)
}

const notFound = (ref: string, translation: string) =>
  `Hark couldn't find ${ref} in the ${translation}, so that slide shows only the reference.`

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length

/**
 * Cuts a long verse into parts of at most `max` words. Each cut is the best
 * natural break near the middle: a sentence end, a semicolon, a colon, a comma,
 * then the nearest word.
 */
export function splitVerse(text: string, max = LONG_VERSE_WORDS): string[] {
  const plain = text.replace(/\*/g, "").trim()
  if (wordCount(plain) <= max) return [plain]
  const cut = cutOnce(parseMarked(plain), 0.5)
  if (!cut) return [plain]
  return [...cut.map(markedString)].flatMap((part) => splitVerse(part, max))
}

export async function fillVerses(plan: BuilderPlan, deps: BibleDeps): Promise<VerseResult> {
  const out: VerseResult = { verses: {}, refs: {}, missing: [] }
  for (const [i, slide] of plan.slides.entries()) {
    if (slide.role === "title" && slide.reference) {
      const parsed = readReference(slide.reference, deps.books)
      if (parsed) out.refs![i] = formatParsedReference(parsed)
      continue
    }
    if (slide.role !== "scripture" || !slide.reference) continue
    const asked = slide.reference
    // The search box's reader, so "Psalm 19:1", "Jn 3:16" and an en dash all work.
    const parsed = readReference(asked, deps.books)
    if (!parsed) {
      out.missing.push(notFound(asked, deps.translation))
      continue
    }
    // A whole chapter doesn't fit a slide, so it isn't filled in.
    if (parsed.startVerse === undefined) {
      out.missing.push(`${asked} is a whole chapter, so that slide shows only the reference.`)
      continue
    }
    const { startVerse: first, endVerse = first } = parsed
    const chapter = await deps.getChapter(parsed.book.book_number, parsed.chapter).catch(() => null)
    if (!chapter) {
      out.missing.push(
        `Hark couldn't read ${asked} in the ${deps.translation}. Check the reference-only slide.`,
      )
      continue
    }
    // Bound the work by the real chapter, even if the model gave an enormous range.
    const rows = chapter.filter(
      (row) => row.verse >= first && row.verse <= endVerse && row.text.trim(),
    )
    if (!rows.length) {
      out.missing.push(notFound(asked, deps.translation))
      continue
    }
    const expected = endVerse - first + 1
    if (rows.length !== expected) {
      out.missing.push(
        `Check ${asked}. Hark found ${rows.length} of ${expected} verses in the ${deps.translation}.`,
      )
    }
    out.verses[i] = rows.flatMap((row) => {
      const reference = displayReference(formatPassageReference([row]))
      return splitVerse(row.text).map((text) => ({ text, reference }))
    })
  }
  return out
}
