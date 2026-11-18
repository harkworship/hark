import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { clearContextSearchCache, searchContextWithFuse } from "./context-search"

const row = (book_name: string, chapter: number, verse: number, text: string) => ({
  book_number: book_name === "Psalms" ? 19 : 43,
  book_name,
  chapter,
  verse,
  text,
})

beforeEach(() => {
  clearContextSearchCache()
  invoke.mockReset()
  invoke.mockResolvedValue([
    row("Psalms", 23, 1, "The LORD is my shepherd; I shall not want."),
    row("Psalms", 23, 2, "He maketh me to lie down in green pastures"),
    row("John", 3, 16, "For God so loved the world, that he gave his only begotten Son"),
  ])
})

describe("searchContextWithFuse", () => {
  it("finds a verse through a misspelled word", async () => {
    const hits = await searchContextWithFuse("lord is my shepard", 1)
    expect(hits[0]?.verse_ref).toBe("Psalms 23:1")
  })

  it("loads a translation's verses once", async () => {
    await searchContextWithFuse("shepard", 1)
    await searchContextWithFuse("begoten son", 1)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith("get_translation_verses_for_search", { translationId: 1 })
  })

  it("drops matches that share almost nothing with the query", async () => {
    expect(await searchContextWithFuse("zzqx vvkw", 1)).toEqual([])
  })
})
