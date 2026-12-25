import { afterEach, describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import { slidesForItem } from "./schedule-slides"
import { verseReflowConfig } from "./measure-canvas"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { BUILTIN_THEMES } from "./builtin-themes"
import { useBibleStore } from "@/stores/bible-store"
import type { ScriptureScheduleItem } from "@/types/schedule"
import type { Verse } from "@/types/bible"
import type { BroadcastTheme } from "@/types/broadcast"

function verse(n: number): Verse {
  return {
    id: n,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: 3,
    verse: n,
    text: "x".repeat(60),
  }
}

function passage(verses: number[]): ScriptureScheduleItem {
  return {
    kind: "scripture",
    id: "item-1",
    verses: verses.map(verse),
    reference: "John 3:16–21",
    source: "manual",
    confidence: 1,
    addedAt: 0,
  }
}

// A theme with a deliberately tiny verse box so a passage must paginate.
const TIGHT_THEME: BroadcastTheme = {
  ...BUILTIN_THEMES[0],
  resolution: { width: 1920, height: 1080 },
  verseText: { ...BUILTIN_THEMES[0].verseText, fontSize: 40, lineHeight: 1.2 },
  reference: { ...BUILTIN_THEMES[0].reference, fontSize: 30 },
  layout: {
    ...BUILTIN_THEMES[0].layout,
    backgroundWidth: 100,
    backgroundHeight: 100,
    textAreaWidth: 100,
    textAreaHeight: 10,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    referenceGap: 0,
  },
}

const definedVerseNumbers = (slides: ReturnType<typeof slidesForItem>) =>
  slides.flatMap((s) =>
    s.render.segments.map((seg) => seg.verseNumber).filter((n) => n !== undefined),
  )

describe("slidesForItem scripture reflow", () => {
  it("reflows a long passage into multiple slides when given a theme", () => {
    const slides = slidesForItem(passage([16, 17, 18, 19, 20, 21]), TIGHT_THEME)
    expect(slides.length).toBeGreaterThan(1)
  })

  it("loses no verses across the reflowed slides", () => {
    const slides = slidesForItem(passage([16, 17, 18, 19, 20, 21]), TIGHT_THEME)
    expect(definedVerseNumbers(slides)).toEqual([16, 17, 18, 19, 20, 21])
  })

  it("labels each slide with its own sub-range reference", () => {
    const slides = slidesForItem(passage([16, 17, 18, 19, 20, 21]), TIGHT_THEME)
    for (const slide of slides) {
      expect(slide.render.reference).toContain("John 3")
    }
  })

  it("splits a passage once, however often its slides are asked for", () => {
    // The strip, Next, the stage and the remote all ask on every press.
    const item = passage([16, 17, 18, 19, 20, 21])
    const first = slidesForItem(item, TIGHT_THEME)
    const again = slidesForItem(item, TIGHT_THEME)
    expect(again).toHaveLength(first.length)
    again.forEach((s, i) => expect(s.render.segments).toBe(first[i].render.segments))
  })

  it("falls back to a single slide when no theme is supplied", () => {
    const slides = slidesForItem(passage([16, 17, 18, 19, 20, 21]))
    expect(slides).toHaveLength(1)
    expect(definedVerseNumbers(slides)).toEqual([16, 17, 18, 19, 20, 21])
  })
})

describe("slidesForItem translation label", () => {
  const kjv = {
    id: 1,
    abbreviation: "KJV",
    title: "King James",
    language: "en",
    is_copyrighted: false,
    is_downloaded: true,
    built_in: true,
  }
  const removed = (translation?: string): ScriptureScheduleItem => ({
    ...passage([16]),
    reference: "John 3:16",
    verses: [{ ...verse(16), translation_id: 1001 }],
    translation,
  })

  it("labels a passage from a removed Bible with the abbreviation saved with it", () => {
    useBibleStore.setState({ translations: [kjv], activeTranslationId: 1 })
    expect(slidesForItem(removed("BSB"))[0].render.reference).toBe("John 3:16 (BSB)")
  })

  it("never labels a removed Bible's words as the active one", () => {
    useBibleStore.setState({ translations: [kjv], activeTranslationId: 1 })
    expect(slidesForItem(removed())[0].render.reference).toBe("John 3:16")
  })

  it("keeps the label of a Bible that is still here", () => {
    useBibleStore.setState({ translations: [kjv], activeTranslationId: 1 })
    expect(slidesForItem(passage([16]))[0].render.reference).toBe("John 3:16–21 (KJV)")
  })
})

describe("slidesForItem on the main screen", () => {
  afterEach(() => useOutputStore.setState({ monitor: null }))

  const WORDS = "In the beginning was the Word, and the Word was with God, and the Word was God."
  const john = (): ScriptureScheduleItem => ({
    ...passage([1, 2, 3, 4, 5, 6]),
    verses: [1, 2, 3, 4, 5, 6].map((n) => ({ ...verse(n), text: WORDS })),
  })
  const theme = BUILTIN_THEMES[0]
  const WIDE = { width: 1920, height: 1080 }
  const SQUARE = { width: 1080, height: 1080 }
  const on = (screen: { width: number; height: number }, large = true) => ({ screen, large })

  it("splits a passage onto more slides on a square screen, losing no verse", () => {
    const item = john()
    const wide = slidesForItem(item, theme, undefined, on(WIDE))
    const square = slidesForItem(item, theme, undefined, on(SQUARE))
    expect(square.length).toBeGreaterThan(wide.length)
    expect(definedVerseNumbers(square)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it("splits for the main screen when no screen is given", () => {
    const item = john()
    useOutputStore.setState({
      monitor: { name: "Projector", position: { x: 0, y: 0 }, size: SQUARE },
    })
    const square = slidesForItem(item, theme, undefined, on(SQUARE))
    expect(slidesForItem(item, theme).map((s) => s.id)).toEqual(square.map((s) => s.id))
  })

  it("keeps words at full size with Keep words large, and at three quarters or more without", () => {
    expect(verseReflowConfig(theme, true).minFontSize).toBe(theme.verseText.fontSize)
    expect(verseReflowConfig(theme, false).minFontSize).toBe(
      Math.round(theme.verseText.fontSize * 0.75),
    )
  })

  it("puts fewer words on each slide when words stay large, losing none", () => {
    // Two sentences a verse fit a square slide at three quarters size, not at full size.
    const item = {
      ...john(),
      verses: john().verses.map((v) => ({ ...v, text: `${WORDS} ${WORDS}` })),
    }
    const large = slidesForItem(item, theme, undefined, on(SQUARE, true))
    const small = slidesForItem(item, theme, undefined, on(SQUARE, false))
    expect(large.length).toBeGreaterThan(small.length)
    const words = (slides: typeof large) =>
      slides.flatMap((s) => s.render.segments.map((g) => g.text)).join(" ")
    expect(words(large)).toBe(words(small))
  })

  it("draws every part of a verse cut while words may shrink at the size it was cut at", () => {
    const item = {
      ...john(),
      verses: [{ ...john().verses[0], text: Array(8).fill(WORDS).join(" ") }],
    }
    const small = slidesForItem(item, theme, undefined, on(SQUARE, false))
    expect(small.length).toBeGreaterThan(1)
    const scales = new Set(small.map((s) => s.render.textScale))
    expect(scales.size).toBe(1)
    const [scale] = scales
    expect(scale).toBeGreaterThanOrEqual(0.74)
    expect(scale).toBeLessThan(1)
    const large = slidesForItem(item, theme, undefined, on(SQUARE, true))
    expect(large.every((s) => s.render.textScale === undefined)).toBe(true)
  })

  it("makes words bigger with Word size, splitting onto more slides and losing none", () => {
    const item = john()
    const sized = (large: boolean, size: number) => ({ screen: SQUARE, large, size })
    const theme100 = slidesForItem(item, theme, undefined, sized(true, 1))
    const big = slidesForItem(item, theme, undefined, sized(true, 1.5))
    expect(big.length).toBeGreaterThan(theme100.length)
    expect(big.every((s) => s.render.textScale === 1.5)).toBe(true)
    expect(theme100.every((s) => s.render.textScale === undefined)).toBe(true)
    expect(definedVerseNumbers(big)).toEqual([1, 2, 3, 4, 5, 6])
    const words = (slides: typeof big) =>
      slides.flatMap((s) => s.render.segments.map((g) => g.text)).join(" ")
    expect(words(big)).toBe(words(theme100))
    // Without Keep words large they may still shrink, to three quarters of the bigger size.
    const small = slidesForItem(item, theme, undefined, sized(false, 1.5))
    for (const s of small) {
      expect(s.render.textScale).toBeGreaterThanOrEqual(1.5 * 0.74)
      expect(s.render.textScale).toBeLessThanOrEqual(1.5)
    }
    expect(words(small)).toBe(words(theme100))
  })

  it("follows the Word size setting when no fit is given", () => {
    const item = john()
    useOutputStore.setState({
      monitor: { name: "Projector", position: { x: 0, y: 0 }, size: SQUARE },
    })
    useSettingsStore.setState({ wordSize: 170 })
    try {
      const big = slidesForItem(item, theme, undefined, { screen: SQUARE, large: true, size: 1.7 })
      expect(slidesForItem(item, theme).map((s) => s.id)).toEqual(big.map((s) => s.id))
      expect(slidesForItem(item, theme)[0].render.textScale).toBe(1.7)
    } finally {
      useSettingsStore.setState({ wordSize: 100 })
    }
  })

  it("follows the Keep words large setting when no fit is given", () => {
    const item = john()
    useOutputStore.setState({
      monitor: { name: "Projector", position: { x: 0, y: 0 }, size: SQUARE },
    })
    useSettingsStore.setState({ keepWordsLarge: false })
    try {
      const small = slidesForItem(item, theme, undefined, on(SQUARE, false))
      expect(slidesForItem(item, theme).map((s) => s.id)).toEqual(small.map((s) => s.id))
    } finally {
      useSettingsStore.setState({ keepWordsLarge: true })
    }
  })
})
