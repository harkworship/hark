// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Book, Verse } from "@/types"

const john: Book = {
  id: 43,
  translation_id: 1,
  book_number: 43,
  name: "John",
  abbreviation: "Jn",
  testament: "NT",
}

function chapter(n: number): Verse[] {
  return Array.from({ length: 20 }, (_, i) => ({
    id: n * 100 + i + 1,
    translation_id: 1,
    book_number: 43,
    book_name: "John",
    book_abbreviation: "Jn",
    chapter: n,
    verse: i + 1,
    text: `verse ${i + 1}`,
  }))
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { chapter: number }) => {
    if (cmd === "list_books") return Promise.resolve([john])
    if (cmd === "get_chapter") return Promise.resolve(chapter(args!.chapter))
    if (cmd === "list_translations") return Promise.resolve([])
    return Promise.resolve(null)
  },
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { startBible } from "@/engine/bible"
import { useBibleStore } from "@/stores/bible-store"
import { SearchPanel } from "./search-panel"

// A chapter load, then the frame the panel scrolls and takes focus in.
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)))

describe("Bible panel navigation", () => {
  let root: Root
  let field: HTMLInputElement
  let stop: () => void

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    useBibleStore.setState({
      selectedVerse: null,
      currentChapter: [],
      pendingNavigation: null,
      landed: null,
    })
    document.body.innerHTML = ""
    field = document.body.appendChild(document.createElement("input"))
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root.render(<SearchPanel />))
    stop = startBible()
    await settle()
    field.focus()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
  })

  it("leaves focus in the field the operator is typing in when a detection lands", async () => {
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: false }),
    )
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(16)
    expect(document.activeElement).toBe(field)
  })

  it("keeps focus in the field when the operator's own navigation lands late", async () => {
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 1 }),
    )
    await settle()

    expect(useBibleStore.getState().selectedVerse?.verse).toBe(1)
    expect(document.activeElement).toBe(field)
  })

  it("takes focus when the operator navigates from outside a field", async () => {
    field.blur()
    act(() =>
      useBibleStore.getState().setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16 }),
    )
    await settle()

    expect(document.activeElement?.getAttribute("data-slot")).toBe("search-panel")
  })
})
