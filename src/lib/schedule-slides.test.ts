import { describe, expect, it, vi } from "vitest"

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), save: vi.fn() }),
}))

import { slidesForItem } from "./schedule-slides"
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
