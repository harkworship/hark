import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Verse } from "@/types"
import { useBibleStore } from "@/stores/bible-store"
import { bibleActions } from "./use-bible"

const pending = new Map<number, (v: Verse[]) => void>()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { chapter: number }) =>
    cmd === "get_chapter"
      ? new Promise((resolve) => pending.set(args.chapter, resolve))
      : Promise.resolve(null),
}))

function chapter(n: number): Verse[] {
  return [1, 2].map((v) => ({
    id: n * 100 + v,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: n,
    verse: v,
    text: `John ${n}:${v}`,
  }))
}

beforeEach(() => {
  pending.clear()
  useBibleStore.setState({ activeTranslationId: 1, currentChapter: chapter(3) })
})

describe("bibleActions.loadChapter", () => {
  it("keeps the chapter asked for last when an earlier lookup finishes after it", async () => {
    const john4 = bibleActions.loadChapter(43, 4)
    const john3 = await bibleActions.loadChapter(43, 3)
    pending.get(4)!(chapter(4))
    const late = await john4

    const shown = useBibleStore.getState().currentChapter
    expect(shown[0].chapter).toBe(3)
    expect(shown).toBe(john3)
    // The late lookup still resolves, so callers can see it is not on screen.
    expect(late).not.toBe(shown)
  })

  it("shows a chapter once its lookup is the latest request", async () => {
    const john4 = bibleActions.loadChapter(43, 4)
    pending.get(4)!(chapter(4))
    const verses = await john4
    expect(useBibleStore.getState().currentChapter).toBe(verses)
  })
})
