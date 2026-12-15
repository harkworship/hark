import { describe, expect, it } from "vitest"
import { breakCost, paginatePassage, type ReflowConfig } from "./passage-reflow"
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
// floor(boxWidth / fontSize) characters. Smaller font means more per line.
// Words wrap greedily, as the renderer wraps them, and a word longer than a
// line is cut into line-long pieces. Verse numbers are left out.
function wrap(words: string[], fontSize: number): string[] {
  const per = Math.max(1, Math.floor(BOX_WIDTH / fontSize))
  const lines: string[] = []
  let line = ""
  for (const word of words) {
    if (!line) line = word
    else if (line.length + 1 + word.length <= per) line += ` ${word}`
    else {
      lines.push(line)
      line = word
    }
    while (line.length > per) {
      lines.push(line.slice(0, per))
      line = line.slice(per)
    }
  }
  if (line) lines.push(line)
  return lines
}

const wordsIn = (segments: VerseSegment[]) =>
  segments.flatMap((s) => s.text.split(/\s+/).filter(Boolean))

function stubMeasure(segments: VerseSegment[], fontSize: number): string[] {
  return wrap(wordsIn(segments), fontSize)
}

/** Like stubMeasure, with each verse number drawn in front of its verse. */
function numberedMeasure(segments: VerseSegment[], fontSize: number): string[] {
  return wrap(
    segments.flatMap((s) => [
      ...(s.verseNumber !== undefined ? [String(s.verseNumber)] : []),
      ...wordsIn([s]),
    ]),
    fontSize,
  )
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

  it("cuts a verse too long for the floor into parts, with the number on the first", () => {
    const words = Array.from({ length: 50 }, () => "abc").join(" ") // 10 lines at the floor
    const pages = paginatePassage([v(7, words)], cfg, stubMeasure)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.every((p) => p.startVerse === 7 && p.endVerse === 7)).toBe(true)
    expect(pages[0].segments[0].verseNumber).toBe(7)
    expect(pages.slice(1).every((p) => p.segments[0].verseNumber === undefined)).toBe(true)
    const joined = pages.map((p) => p.segments[0].text).join(" ")
    expect(joined).toBe(words)
  })

  it("cuts a long verse between its lines, so each part keeps the lines it wrapped to", () => {
    // 50 words wrap to 10 lines of 5 at the floor. A slide holds 8, so two parts of 5.
    const words = Array.from({ length: 50 }, (_, i) => `a${String(i).padStart(2, "0")}`).join(" ")
    const pages = paginatePassage([v(7, words)], cfg, stubMeasure)
    const whole = stubMeasure([{ verseNumber: 7, text: words }], cfg.minFontSize)
    const parts = pages.map((p) => stubMeasure(p.segments, cfg.minFontSize))
    expect(parts.map((lines) => lines.length)).toEqual([5, 5])
    expect(parts.flat()).toEqual(whole)
    // Any larger size needs a third part, so both draw at the floor, half the target.
    expect(pages.map((p) => p.textScale)).toEqual([0.5, 0.5])
  })

  it("cuts a long verse at the largest size that needs no more parts than the floor", () => {
    // 45 words take two parts at the floor (9 lines of 5, 8 to a slide) and
    // still two at size 6 (12 lines of 4, 6 to a slide). Size 7 needs three.
    const words = Array.from({ length: 45 }, (_, i) => `a${String(i).padStart(2, "0")}`).join(" ")
    const pages = paginatePassage([v(7, words)], cfg, stubMeasure)
    expect(pages.map((p) => p.textScale)).toEqual([0.6, 0.6])
    const parts = pages.map((p) => stubMeasure(p.segments, 6))
    expect(parts.map((lines) => lines.length)).toEqual([6, 6])
    expect(parts.flat()).toEqual(stubMeasure([{ verseNumber: 7, text: words }], 6))
  })

  it("keeps the verse number's line when the number is drawn", () => {
    // The number takes room on the first line, so that line holds a word less.
    const words = Array.from({ length: 50 }, () => "abc").join(" ")
    const pages = paginatePassage([v(7, words)], cfg, numberedMeasure)
    const whole = numberedMeasure([{ verseNumber: 7, text: words }], cfg.minFontSize)
    const parts = pages.map((p) => numberedMeasure(p.segments, cfg.minFontSize))
    expect(parts.flat()).toEqual(whole)
    expect(pages.map((p) => p.segments[0].text).join(" ")).toBe(words)
  })

  it("breaks a long verse at a sentence end a line from the middle", () => {
    // Line 4 ends with "end." Breaking there beats an even split mid-phrase.
    const words = Array.from({ length: 50 }, (_, i) => (i === 19 ? "end." : "abc"))
    const pages = paginatePassage([v(7, words.join(" "))], cfg, stubMeasure)
    expect(pages).toHaveLength(2)
    expect(pages[0].segments[0].text.endsWith("end.")).toBe(true)
    expect(pages[1].segments[0].text.startsWith("abc")).toBe(true)
  })

  it("breaks at a comma before it breaks mid-phrase", () => {
    const words = Array.from({ length: 50 }, (_, i) => (i === 29 ? "abc," : "abc"))
    const pages = paginatePassage([v(7, words.join(" "))], cfg, stubMeasure)
    expect(pages[0].segments[0].text.endsWith("abc,")).toBe(true)
  })

  it("with the floor at full size, never shrinks and fills each part with whole lines", () => {
    const large: ReflowConfig = { ...cfg, minFontSize: cfg.targetFontSize }
    // A 20 character verse fits whole. The 50-word one wraps to 25 lines of 2.
    const long = Array.from({ length: 50 }, () => "abc").join(" ")
    const pages = paginatePassage([v(1, text(20)), v(2, long)], large, stubMeasure)
    expect(pages[0].segments.map((s) => s.verseNumber)).toEqual([1])
    const parts = pages.slice(1).map((p) => stubMeasure(p.segments, large.targetFontSize))
    // Four lines fit a slide, so 25 lines take seven parts.
    expect(parts).toHaveLength(7)
    expect(parts.every((lines) => lines.length <= 4)).toBe(true)
    expect(parts.flat()).toEqual(stubMeasure([{ verseNumber: 2, text: long }], 10))
    expect(pages.every((p) => p.textScale === undefined)).toBe(true)
  })

  it("cuts a verse at the size its widest word fits across, the same for every part", () => {
    const large: ReflowConfig = { ...cfg, minFontSize: cfg.targetFontSize }
    // A line holds 10 characters at size 10, too few for a 16 letter name,
    // and 16 at size 6.
    const long = [...Array.from({ length: 30 }, () => "abc"), "n".repeat(16), "abc"].join(" ")
    const across = (seg: VerseSegment, size: number) =>
      Math.min(size, Math.floor(BOX_WIDTH / Math.max(...seg.text.split(" ").map((w) => w.length))))
    const pages = paginatePassage([v(2, long)], large, stubMeasure, across)
    expect(pages.length).toBeGreaterThan(1)
    expect(pages.every((p) => p.textScale === 0.6)).toBe(true)
    const parts = pages.map((p) => stubMeasure(p.segments, 6))
    expect(parts.flat()).toEqual(stubMeasure([{ verseNumber: 2, text: long }], 6))
  })

  it("preserves the given verse order (does not sort)", () => {
    const pages = paginatePassage([v(1, text(20)), v(2, text(20))], cfg, stubMeasure)
    expect(pages[0].segments.map((s) => s.verseNumber)).toEqual([1, 2])
  })

  it("returns no pages for an empty passage", () => {
    expect(paginatePassage([], cfg, stubMeasure)).toEqual([])
  })
})

describe("breakCost", () => {
  it("ranks sentence ends, then clauses, then commas, then mid-phrase", () => {
    expect(breakCost("earth.")).toBe(0)
    expect(breakCost("Lord?")).toBe(0)
    expect(breakCost("him.”")).toBe(0)
    expect(breakCost("said:")).toBe(1)
    expect(breakCost("thee;")).toBe(1)
    expect(breakCost("world,")).toBe(2)
    expect(breakCost("Son")).toBe(5)
  })
})
