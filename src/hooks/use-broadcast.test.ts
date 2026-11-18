import { describe, expect, it, vi } from "vitest"
import type { Verse } from "@/types"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))

import { toVerseRenderData } from "./use-broadcast"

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
    expect(result.segments).toEqual([
      { verseNumber: 2, text: sampleVerse.text },
    ])
  })
})
