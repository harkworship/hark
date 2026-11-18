import { describe, expect, it } from "vitest"
import { paginatePassage, type ReflowConfig } from "./passage-reflow"
import type { Verse } from "@/types/bible"
import type { VerseSegment } from "@/types/broadcast"

function v(verse: number, text: string): Verse {
  return {
    id: verse,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: 3,
    verse,
    text,
  }
}

const BOX_WIDTH = 100

// Deterministic stub: one character is one unit wide, so a line holds
// floor(boxWidth / fontSize) characters. Smaller font ⇒ more chars per line.
// Ignores verse numbers (matches the renderer composing combined text).
function stubMeasure(segments: VerseSegment[], fontSize: number): number {
  const chars = segments.reduce((n, s) => n + s.text.length, 0)
  const charsPerLine = Math.max(1, Math.floor(BOX_WIDTH / fontSize))
  return Math.ceil(chars / charsPerLine)
}

// target: 4 lines × 10 chars = 40-char capacity.
// min:    8 lines × 20 chars = 160-char capacity.
const cfg: ReflowConfig = {
  targetFontSize: 10,
  minFontSize: 5,
  lineHeight: 1,
  boxWidth: BOX_WIDTH,
  boxHeight: 40,
}

const text = (len: number) => "x".repeat(len)

describe("paginatePassage", () => {
  it("packs whole verses to fill a slide, breaking at verse boundaries", () => {
    // each verse is 2 lines (len 20); a slide holds 4 lines ⇒ 2 verses per slide
    const verses = [1, 2, 3, 4, 5].map((n) => v(n, text(20)))
    const pages = paginatePassage(verses, cfg, stubMeasure)
    expect(pages.map((p) => [p.startVerse, p.endVerse])).toEqual([
      [1, 2],
      [3, 4],
      [5, 5],
    ])
  })

  it("keeps a passage that fits on a single slide", () => {
    const pages = paginatePassage([v(16, text(20)), v(17, text(15))], cfg, stubMeasure)
    expect(pages).toHaveLength(1)
    expect(pages[0].segments).toHaveLength(2)
    expect([pages[0].startVerse, pages[0].endVerse]).toEqual([16, 17])
  })

  it("gives an over-long verse its own slide at the smaller font, not a split", () => {
    // v2 is 6 lines at target (won't fit) but 3 lines at min (fits) ⇒ its own slide
    const pages = paginatePassage([v(1, text(20)), v(2, text(60))], cfg, stubMeasure)
    expect(pages).toHaveLength(2)
    expect(pages[1].segments).toHaveLength(1)
    expect([pages[1].startVerse, pages[1].endVerse]).toEqual([2, 2])
  })

  it("word-splits a verse too long to fit even at the minimum font", () => {
    const words = Array.from({ length: 50 }, () => "abc").join(" ") // ~199 chars > 160
    const pages = paginatePassage([v(7, words)], cfg, stubMeasure)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.every((p) => p.startVerse === 7 && p.endVerse === 7)).toBe(true)
    // verse number appears only on the first sub-slide
    expect(pages[0].segments[0].verseNumber).toBe(7)
    expect(pages.slice(1).every((p) => p.segments[0].verseNumber === undefined)).toBe(true)
    // no words are lost
    const joined = pages.map((p) => p.segments[0].text).join(" ")
    expect(joined.split(/\s+/).filter(Boolean)).toHaveLength(50)
  })

  it("preserves the given verse order (does not sort)", () => {
    const pages = paginatePassage([v(1, text(20)), v(2, text(20))], cfg, stubMeasure)
    expect(pages[0].segments.map((s) => s.verseNumber)).toEqual([1, 2])
  })

  it("returns no pages for an empty passage", () => {
    expect(paginatePassage([], cfg, stubMeasure)).toEqual([])
  })
})
