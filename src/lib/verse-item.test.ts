import { afterEach, describe, expect, it, vi } from "vitest"
import type { Translation, Verse } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))

import { useBibleStore } from "@/stores/bible-store"
import { toVerseRenderData, translationAbbrev } from "./verse-item"

const sampleVerse: Verse = {
  id: 1,
  translation_id: 1,
  book_number: 1,
  book_name: "Genesis",
  book_abbreviation: "Gen",
  chapter: 1,
  verse: 2,
  text: "The earth was without form and void.",
}

describe("toVerseRenderData", () => {
  it("formats the reference with the translation", () => {
    const result = toVerseRenderData(sampleVerse, "NKJV")
    expect(result.reference).toBe("Genesis 1:2 (NKJV)")
  })

  it("carries the verse number and text in a single segment", () => {
    const result = toVerseRenderData(sampleVerse, "NKJV")
    expect(result.segments).toEqual([{ verseNumber: 2, text: sampleVerse.text }])
  })
})

describe("translationAbbrev", () => {
  const list = [
    { id: 1, abbreviation: "KJV" },
    { id: 5, abbreviation: "WEB" },
  ] as Translation[]
  afterEach(() => useBibleStore.setState({ translations: [], activeTranslationId: 1 }))

  it("names the Bible the words are in, not the one picked now", () => {
    useBibleStore.setState({ translations: list, activeTranslationId: 1 })
    expect(translationAbbrev(5)).toBe("WEB")
    expect(translationAbbrev(5, "OLD")).toBe("WEB")
  })

  it("gives no name rather than a wrong one while the list of Bibles isn't here", () => {
    useBibleStore.setState({ translations: [], activeTranslationId: 5 })
    expect(translationAbbrev(5)).toBe("")
    expect(translationAbbrev(undefined)).toBe("")
    expect(translationAbbrev(5, "WEB")).toBe("WEB")
  })

  it("gives a removed Bible the name kept with the words, or none", () => {
    useBibleStore.setState({ translations: list, activeTranslationId: 1 })
    expect(translationAbbrev(9, "BSB")).toBe("BSB")
    expect(translationAbbrev(9)).toBe("")
  })

  it("names the picked Bible for words saved without one", () => {
    useBibleStore.setState({ translations: list, activeTranslationId: 5 })
    expect(translationAbbrev(undefined)).toBe("WEB")
  })
})
