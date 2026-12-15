// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import type { BroadcastTheme } from "@/types/broadcast"
import type { ScriptureScheduleItem, SongScheduleItem } from "@/types/schedule"
import { BUILTIN_THEMES } from "./builtin-themes"
import { slidesForItem, themeForScreen } from "./schedule-slides"
import { adaptThemeToScreen } from "./screen-geometry"
import { songDesignOf } from "./song-style"
import { computeVerseLayoutMetrics } from "./verse-renderer"

// Song slides split, and long words are measured, only where there's a
// canvas, so this runs with one.

const ITEM: SongScheduleItem = {
  id: "s1",
  kind: "song",
  source: "manual",
  confidence: 1,
  addedAt: 0,
  songId: 633,
  hymnalSlug: "sda",
  number: 633,
  title: "When We All Get to Heaven",
  sections: [
    {
      position: 1,
      label: "Verse 1",
      kind: "verse",
      text: "Sing the wondrous love of Jesus,\nSing His mercy and His grace;\nIn the mansions bright and blessed\nHe'll prepare for us a place.",
    },
    {
      position: 2,
      label: "Chorus",
      kind: "chorus",
      text: "When we all get to heaven,\nWhat a day of rejoicing that will be!\nWhen we all see Jesus,\nWe'll sing and shout the victory!",
    },
  ],
}

const THEME: BroadcastTheme = {
  ...BUILTIN_THEMES[1],
  song: { ...songDesignOf(BUILTIN_THEMES[1]), titleSlide: true, linesPerSlide: null },
}

const fit = (size: number) => ({ screen: { width: 1024, height: 768 }, large: true, size })
const words = (slides: ReturnType<typeof slidesForItem>) =>
  slides.flatMap((s) => s.render.segments.map((g) => g.text)).join("\n")

describe("Word size on hymns", () => {
  it("draws hymn words bigger and splits them onto more slides, losing none", () => {
    const normal = slidesForItem(ITEM, undefined, THEME, fit(1))
    const big = slidesForItem(ITEM, undefined, THEME, fit(2))
    expect(big.length).toBeGreaterThan(normal.length)
    expect(words(big)).toBe(words(normal))
    expect(normal.every((s) => s.render.textScale === undefined)).toBe(true)
    // The title slide keeps its size.
    expect(big[0].label).toBe("Title")
    expect(big[0].render.textScale).toBeUndefined()
    expect(big.slice(1).every((s) => s.render.textScale === 2)).toBe(true)
  })
})

// A verse of "When the Roll Is Called Up Yonder", whose long lines wrap to
// two rows or more on a lower third.
const YONDER: SongScheduleItem = {
  ...ITEM,
  id: "s2",
  songId: 552,
  number: 552,
  title: "When the Roll Is Called Up Yonder",
  sections: [
    {
      position: 1,
      label: "Verse 1",
      kind: "verse",
      text: "When the trumpet of the Lord shall sound, and time shall be no more,\nAnd the morning breaks, eternal, bright, and fair;\nWhen the saved of earth shall gather over on the other shore,\nAnd the roll is called up yonder, I'll be there.",
    },
  ],
}

describe("Word size on a lower third", () => {
  const lower: BroadcastTheme = {
    ...BUILTIN_THEMES[0],
    song: {
      ...songDesignOf(BUILTIN_THEMES[0]),
      layout: "lower-third",
      chorusLayout: null,
      titleSlide: false,
      linesPerSlide: null,
    },
  }
  const ctx = () => document.createElement("canvas").getContext("2d")!
  const cases = [
    { name: "a wide screen at 150%", screen: { width: 1920, height: 1080 }, size: 1.5 },
    { name: "a wide screen at 200%", screen: { width: 1920, height: 1080 }, size: 2 },
    { name: "a square screen at 100%", screen: { width: 1080, height: 1080 }, size: 1 },
  ]
  for (const c of cases) {
    it(`keeps every word at full size on ${c.name}, cutting long lines`, () => {
      const slides = slidesForItem(YONDER, undefined, lower, { ...c, large: true })
      const shaped = themeForScreen(lower, c.screen)
      for (const s of slides) {
        const fit = computeVerseLayoutMetrics(ctx(), shaped, s.render).song!.fit!
        expect(fit.overflow).toBe(false)
        expect(fit.size).toBe(fit.layout)
      }
      // More slides than lines: at least one line was cut, and no word lost.
      expect(slides.length).toBeGreaterThan(4)
      const all = (text: string) => text.split(/\s+/).filter(Boolean)
      expect(slides.flatMap((s) => all(s.render.segments[0].text))).toEqual(
        all(YONDER.sections[0].text),
      )
    })
  }
})

// Esther 8:9, one verse too long for a slide, with words such as
// "lieutenants," that are wide at twice the theme's size on a square screen.
const ESTHER: ScriptureScheduleItem = {
  id: "e1",
  kind: "scripture",
  source: "manual",
  confidence: 1,
  addedAt: 0,
  reference: "Esther 8:9",
  verses: [
    {
      id: 1,
      translation_id: 1,
      book_number: 17,
      book_name: "Esther",
      book_abbreviation: "Est",
      chapter: 8,
      verse: 9,
      text: "Then were the king’s scribes called at that time in the third month, that is, the month Sivan, on the three and twentieth day thereof; and it was written according to all that Mordecai commanded unto the Jews, and to the lieutenants, and the deputies and rulers of the provinces which are from India unto Ethiopia, an hundred twenty and seven provinces, unto every province according to the writing thereof, and unto every people after their language, and to the Jews according to their writing, and according to their language.",
    },
  ],
}

describe("Word size on scripture", () => {
  it("draws every part of a long verse at one size, small enough for its widest word", () => {
    const square = { width: 1080, height: 1080 }
    const base = BUILTIN_THEMES[0]
    const slides = slidesForItem(ESTHER, base, undefined, { screen: square, large: true, size: 2 })
    expect(slides.length).toBeGreaterThan(1)
    const scale = slides[0].render.textScale!
    expect(slides.every((s) => s.render.textScale === scale)).toBe(true)
    expect(scale).toBeLessThan(2)
    expect(scale).toBeGreaterThan(1)
    // The renderer draws each part at exactly that size, so none shrinks
    // on its own and the lines stay where the split put them.
    const theme = adaptThemeToScreen(base, square)
    const ctx = document.createElement("canvas").getContext("2d")!
    for (const s of slides) {
      const { verseFontSize } = computeVerseLayoutMetrics(ctx, theme, s.render)
      expect(verseFontSize).toBeCloseTo(theme.verseText.fontSize * scale, 5)
    }
  })
})

describe("the theme drawn on the main screen", () => {
  it("keeps the passage's larger words while a hymn asks for the same theme", () => {
    // Scripture asks at the Word size and hymns at their own size, and by
    // default they share one theme. Neither may throw the other's copy out,
    // or a long passage is split again from scratch.
    const theme = BUILTIN_THEMES[0]
    const screen = { width: 1024, height: 768 }
    const passage = themeForScreen(theme, screen, 1.5)
    const hymn = themeForScreen(theme, screen)
    expect(themeForScreen(theme, screen, 1.5)).toBe(passage)
    expect(themeForScreen(theme, screen)).toBe(hymn)
    expect(hymn).not.toBe(passage)
  })
})
