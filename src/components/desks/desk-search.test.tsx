// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { Book, Translation, Verse } from "@/types"

// The real Search piece, under the same hidden Activity the desk uses. The
// other pieces are stand-ins, since only Search did app-wide work.

function book(n: number, name: string): Book {
  return { id: n, translation_id: 1, book_number: n, name, abbreviation: name, testament: "NT" }
}
const BOOKS = [book(1, "Genesis"), book(43, "John")]

function verses(b: number, c: number): Verse[] {
  const name = BOOKS.find((x) => x.book_number === b)!.name
  return Array.from({ length: 20 }, (_, i) => ({
    id: b * 10_000 + c * 100 + i + 1,
    translation_id: 1,
    book_number: b,
    book_name: name,
    book_abbreviation: name,
    chapter: c,
    verse: i + 1,
    text: `${name} ${c}:${i + 1}`,
  }))
}

function translation(id: number, abbreviation: string): Translation {
  return {
    id,
    abbreviation,
    title: abbreviation,
    language: "en",
    is_copyrighted: false,
    is_downloaded: true,
  }
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { bookNumber: number; chapter: number }) => {
    if (cmd === "list_translations")
      return Promise.resolve([translation(1, "KJV"), translation(2, "ESV")])
    if (cmd === "list_books") return Promise.resolve(BOOKS)
    if (cmd === "get_chapter") return Promise.resolve(verses(args!.bookNumber, args!.chapter))
    return Promise.resolve(null)
  },
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))
vi.mock("@/components/panels/detections-panel", () => ({ DetectionsPanel: () => <p>heard</p> }))
vi.mock("@/components/panels/preview-panel", () => ({ PreviewPanel: () => <p>preview</p> }))
vi.mock("@/components/panels/program-panel", () => ({ ProgramPanel: () => <p>program</p> }))
vi.mock("@/components/panels/schedule-panel", () => ({ SchedulePanel: () => <p>schedule</p> }))
vi.mock("@/components/panels/slide-strip", () => ({ SlideStrip: () => <p>slides</p> }))
vi.mock("@/components/panels/transcript-panel", () => ({
  TranscriptPanel: () => <p>transcript</p>,
}))

import { desks } from "@/desks/store"
import { startBible } from "@/engine/bible"
import { island } from "@/engine/island"
import { bibleActions } from "@/hooks/use-bible"
import { currentTranslationAbbrev } from "@/hooks/use-broadcast"
import { useBibleStore } from "@/stores/bible-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { DeskView } from "./desk-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void

// Chapter loads, then the frame Search scrolls in.
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)))

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(() => {
  desks.reset()
  island.reset()
  useBibleStore.setState({
    translations: [],
    activeTranslationId: 1,
    books: [],
    selectedVerse: null,
    currentChapter: [],
    pendingNavigation: null,
    landed: null,
  })
  useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  document.body.innerHTML = ""
})

/** Render the desk and start the engine part, the order main.tsx uses. */
async function open() {
  act(() => root.render(<DeskView />))
  stop = startBible()
  await settle()
}

/** A desk with no Search on it. */
function goPlain() {
  act(() => {
    desks.create("Plain", "empty")
  })
}

const searchShown = () =>
  getComputedStyle(host.querySelector<HTMLElement>('[data-piece="search"]')!).display !== "none"
const tab = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name)!

describe("Search off the desk", () => {
  it("still has the Bible lists when Hark opens on a desk without it", async () => {
    goPlain()
    useBibleStore.setState({ activeTranslationId: 2 })
    await open()
    expect(searchShown()).toBe(false)
    expect(useBibleStore.getState().books).toHaveLength(2)
    expect(currentTranslationAbbrev()).toBe("ESV")
  })

  it("leaves Preview alone when Search comes back after a Heard today double-click", async () => {
    await open()
    goPlain()

    // What a double-click in Heard today does: cue the verse and point Search at it.
    const john = verses(43, 3)[15]!
    bibleActions.selectVerse(john)
    bibleActions.navigateToVerse(43, 3, 16)
    await settle()

    // The operator moves on to something else.
    scheduleActions.cueVerse(verses(1, 1)[0]!, "Genesis 1:1")
    act(() => desks.switchTo("main"))
    await settle()

    expect(searchShown()).toBe(true)
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ reference: "Genesis 1:1" })
    expect(useBibleStore.getState().pendingNavigation).toBeNull()
    // Search caught up with the verse Heard today pointed at.
    expect(host.querySelector("#verse-430316")).not.toBeNull()
  })

  it("keeps Search where the operator left it", async () => {
    await open()
    act(() => tab("Context search").click())
    expect(tab("Context search").className).toContain("bg-sel")

    goPlain()
    await settle()
    act(() => desks.switchTo("main"))
    await settle()

    expect(tab("Context search").className).toContain("bg-sel")
    expect(tab("Book search").className).not.toContain("bg-sel")
  })

  it("follows a verse heard while Search was away, without cueing it", async () => {
    await open()
    expect(host.querySelector("#verse-10101")).not.toBeNull()
    goPlain()

    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: false }),
    )
    await settle()
    expect(useBibleStore.getState().selectedVerse?.id).toBe(430316)

    act(() => desks.switchTo("main"))
    await settle()
    expect(host.querySelector("#verse-430316")).not.toBeNull()
    expect(useScheduleStore.getState().cuedItem).toBeNull()
  })
})
