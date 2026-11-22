import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Verse } from "@/types"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { cachedChapter, fetchChapter, forgetChapters } from "./chapters"

const chapterOf = (n: number): Verse[] => [
  {
    id: n,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "John",
    chapter: n,
    verse: 1,
    text: `John ${n}:1`,
  },
]

describe("the chapter cache", () => {
  beforeEach(() => {
    forgetChapters()
    invoke.mockImplementation((_cmd: string, args: { chapter: number }) =>
      Promise.resolve(chapterOf(args.chapter)),
    )
  })

  it("keeps a chapter that is still read while many others load", async () => {
    await fetchChapter(1, 43, 1)
    for (let n = 2; n <= 30; n++) {
      await fetchChapter(1, 43, n)
      // The Slides piece reads the chapter it shows each time one loads.
      expect(cachedChapter(1, 43, 1)).toBeDefined()
    }
  })

  it("drops the chapter read longest ago", async () => {
    for (let n = 1; n <= 13; n++) await fetchChapter(1, 43, n)
    expect(cachedChapter(1, 43, 1)).toBeUndefined()
    expect(cachedChapter(1, 43, 13)).toBeDefined()
  })
})
