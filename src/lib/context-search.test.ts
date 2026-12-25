import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { fuzzyHost, near, type FuzzyRequest } from "./context-search-index"
import { clearContextSearchCache, IDLE_MS, searchContextWithFuse } from "./context-search"

const row = (book_name: string, chapter: number, verse: number, text: string) => ({
  book_number: book_name === "Psalms" ? 19 : 43,
  book_name,
  chapter,
  verse,
  text,
})

const ROWS = [
  row("Psalms", 23, 1, "The LORD is my shepherd; I shall not want."),
  row("Psalms", 23, 2, "He maketh me to lie down in green pastures"),
  row("John", 3, 16, "For God so loved the world, that he gave his only begotten Son"),
]

/** Runs the worker's code after the caller moves on, the way a real worker answers. */
class FakeWorker {
  static made = 0
  static ended = 0
  static loads = 0
  private host = fuzzyHost()
  static breaks = false
  private listeners: ((e: { data: unknown }) => void)[] = []
  private broken: (() => void)[] = []
  constructor() {
    FakeWorker.made++
  }
  addEventListener(type: string, fn: (e: { data: unknown }) => void) {
    if (type === "message") this.listeners.push(fn)
    if (type === "error") this.broken.push(() => fn({ data: null }))
  }
  postMessage(msg: FuzzyRequest) {
    if (msg.type === "load") FakeWorker.loads++
    else if (FakeWorker.breaks) {
      void Promise.resolve().then(() => this.broken.forEach((say) => say()))
      return
    }
    void Promise.resolve().then(() => {
      const reply = this.host(msg)
      if (reply) for (const fn of this.listeners) fn({ data: reply })
    })
  }
  terminate() {
    FakeWorker.ended++
  }
}

beforeEach(() => {
  clearContextSearchCache()
  FakeWorker.made = FakeWorker.ended = FakeWorker.loads = 0
  FakeWorker.breaks = false
  vi.stubGlobal("Worker", FakeWorker)
  invoke.mockReset()
  invoke.mockResolvedValue(ROWS)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("searchContextWithFuse", () => {
  it("finds a verse through a misspelled word, in a worker", async () => {
    const hits = await searchContextWithFuse("lord is my shepard", 1)
    expect(hits[0]?.verse_ref).toBe("Psalms 23:1")
    expect(FakeWorker.made).toBe(1)
  })

  it("fails when the worker breaks, instead of finding nothing, and works again after", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
    FakeWorker.breaks = true
    await expect(searchContextWithFuse("shepard", 1)).rejects.toThrow("The search stopped")
    quiet.mockRestore()

    FakeWorker.breaks = false
    expect((await searchContextWithFuse("shepard", 1))[0]?.verse_ref).toBe("Psalms 23:1")
  })

  it("loads a translation's verses once", async () => {
    await searchContextWithFuse("shepard", 1)
    await searchContextWithFuse("begoten son", 1)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith("get_translation_verses_for_search", { translationId: 1 })
  })

  it("shares one download between two first searches at once", async () => {
    await Promise.all([searchContextWithFuse("shepard", 1), searchContextWithFuse("pastures", 1)])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(FakeWorker.loads).toBe(1)
  })

  it("answers only the newest of searches that queue up", async () => {
    const [older, newer] = await Promise.all([
      searchContextWithFuse("shepard", 1),
      searchContextWithFuse("begoten son", 1),
    ])
    expect(older).toEqual([])
    expect(newer[0]?.verse_ref).toBe("John 3:16")
  })

  it("lets the index go once searches stop", async () => {
    vi.useFakeTimers()
    await searchContextWithFuse("shepard", 1)
    vi.advanceTimersByTime(IDLE_MS - 1)
    expect(FakeWorker.ended).toBe(0)
    vi.advanceTimersByTime(1)
    expect(FakeWorker.ended).toBe(1)
    await searchContextWithFuse("shepard", 1)
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it("still lets the worker go after a translation fails to load", async () => {
    vi.useFakeTimers()
    await searchContextWithFuse("shepard", 1)
    invoke.mockRejectedValueOnce(new Error("no such translation"))
    await expect(searchContextWithFuse("shepard", 2)).rejects.toThrow("no such translation")
    vi.advanceTimersByTime(IDLE_MS)
    expect(FakeWorker.ended).toBe(1)
  })

  it("finds a verse through two swapped letters in a short word", async () => {
    expect((await searchContextWithFuse("wrold", 1))[0]?.verse_ref).toBe("John 3:16")
    expect((await searchContextWithFuse("god so lvoed the wrold", 1))[0]?.verse_ref).toBe(
      "John 3:16",
    )
  })

  it("keeps a misspelled quote that Fuse scores below 0.3", () => {
    // The floor is 0.15, not 0.3. The word check does the filtering. A floor
    // of 0.3 would drop these, which Fuse scores between 0.15 and 0.3 against
    // the whole KJV verse.
    const host = fuzzyHost()
    const text =
      "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life."
    host({ type: "load", rows: [row("John", 3, 16, text)] })
    for (const query of ["wrold", "god so lvoed the wrold"]) {
      const [hit] = host({ type: "search", id: 1, query, limit: 1 })!.hits
      expect(hit?.verse_ref).toBe("John 3:16")
      expect(hit!.similarity).toBeLessThan(0.3)
    }
  })

  it("takes a key pressed twice in a short word", async () => {
    expect((await searchContextWithFuse("lordd is my shepherd", 1))[0]?.verse_ref).toBe(
      "Psalms 23:1",
    )
  })

  it("does not read a longer short word as a verse word it starts with", async () => {
    invoke.mockResolvedValue([
      ...ROWS,
      row("Psalms", 9, 17, "The wicked shall be turned into hell"),
    ])
    expect(await searchContextWithFuse("hello", 1)).toEqual([])
  })

  it("drops matches that share almost nothing with the query", async () => {
    expect(await searchContextWithFuse("zzqx vvkw", 1)).toEqual([])
  })

  it("drops a word that is no verse word give or take a typo", async () => {
    expect(await searchContextWithFuse("hello", 1)).toEqual([])
  })
})

describe("near", () => {
  it("counts single-letter edits up to a limit", () => {
    expect(near("shepard", "shepherd", 2)).toBe(true)
    expect(near("shepard", "shepherd", 1)).toBe(false)
    expect(near("hello", "shall", 1)).toBe(false)
    expect(near("begoten", "begotten", 1)).toBe(true)
  })

  it("counts two letters next to each other swapped as one edit", () => {
    expect(near("wrold", "world", 1)).toBe(true)
    expect(near("lvoed", "loved", 1)).toBe(true)
    expect(near("ab", "ba", 1)).toBe(true)
    expect(near("abc", "cab", 1)).toBe(false)
    expect(near("teh lrod", "the lord", 2)).toBe(true)
  })
})
