import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))

import { answer, GRACE_HIT, verse } from "./fixtures"
import { search, TYPE_MS } from "./store"

const asked = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd)

beforeEach(() => {
  search.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
})

afterEach(() => vi.useRealTimers())

describe("search store", () => {
  it("looks up hymns and verse words together", async () => {
    search.openFinder({ query: "amazing love" })
    await vi.waitFor(() => expect(search.get().loading).toBe(false))
    expect(asked("find_songs")[0]![1]).toMatchObject({ query: "amazing love", limit: 5 })
    expect(asked("search_verses")[0]![1]).toMatchObject({ query: '"amazing" "love"*' })
    expect(search.get().songs).toEqual([GRACE_HIT])
  })

  it("does not look up verse words for a reference", async () => {
    search.openFinder({ query: "John 3:16" })
    await vi.waitFor(() => expect(search.get().loading).toBe(false))
    expect(asked("search_verses")).toHaveLength(0)
  })

  it("waits for typing to pause before asking", () => {
    vi.useFakeTimers()
    search.openFinder()
    invoke.mockClear()
    search.setQuery("a")
    search.setQuery("am")
    search.setQuery("ama")
    expect(invoke).not.toHaveBeenCalled()
    vi.advanceTimersByTime(TYPE_MS)
    expect(asked("find_songs")).toHaveLength(1)
    expect(asked("find_songs")[0]![1]).toMatchObject({ query: "ama" })
  })

  it("drops an older answer that lands after a newer one", async () => {
    let slow!: (v: unknown) => void
    invoke.mockImplementationOnce(() => new Promise((r) => (slow = r)))
    search.openFinder({ scope: "songs", query: "zzz" })
    search.openFinder({ scope: "songs", query: "amazing" })
    await vi.waitFor(() => expect(search.get().songs).toEqual([GRACE_HIT]))
    slow([])
    await Promise.resolve()
    expect(search.get().songs).toEqual([GRACE_HIT])
  })

  it("adds verses found by meaning after the word hits in the Bible scope", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) =>
      cmd === "semantic_search"
        ? [
            { ...verse(43, 3, 16), verse_ref: "", verse_text: "dup", similarity: 1 },
            { ...verse(43, 3, 17), verse_ref: "", verse_text: "meaning", similarity: 0.9 },
          ]
        : answer(cmd, args),
    )
    search.openFinder({ scope: "bible", query: "god so love" })
    await vi.waitFor(() => expect(search.get().loading).toBe(false))
    expect(search.get().verses.map((v) => v.verse)).toEqual([16, 17])
    expect(search.get().verses[1]!.text).toBe("meaning")
  })

  it("opens the picker where the last verse was picked", async () => {
    const { useBibleStore } = await import("@/stores/bible-store")
    useBibleStore.setState({ selectedVerse: verse(9, 17, 45) })
    search.openPicker()
    expect(search.get()).toMatchObject({ open: "picker", reference: "I Samuel 17:45" })
  })
})
