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

function verses(b: number, c: number, t = 1): Verse[] {
  const name = BOOKS.find((x) => x.book_number === b)!.name
  return Array.from({ length: 20 }, (_, i) => ({
    id: b * 10_000 + c * 100 + i + 1,
    translation_id: t,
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

function hymn(id: number, title: string) {
  return { id, number: id, title, collection: "SDA Hymnal", hymnalSlug: "sda" }
}

/** A chapter load held until the test lets it go, keyed by book number. */
const held = new Map<number, Promise<void>>()
/** Every backend command, in order. */
const calls = vi.hoisted(() => [] as string[])

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (
    cmd: string,
    args?: { bookNumber: number; chapter: number; translationId: number; query: string },
  ) => {
    calls.push(cmd === "get_chapter" ? `get_chapter ${args!.bookNumber}:${args!.chapter}` : cmd)
    if (cmd === "list_translations") return [translation(1, "KJV"), translation(2, "ESV")]
    if (cmd === "list_books") return BOOKS
    if (cmd === "get_chapter") {
      await held.get(args!.bookNumber)
      return verses(args!.bookNumber, args!.chapter, args!.translationId)
    }
    if (cmd === "list_hymnals") {
      const sda = { slug: "sda", name: "SDA Hymnal", language: "en", family: null }
      return [{ ...sda, builtin: true, sortOrder: 0, songCount: 2 }]
    }
    if (cmd === "list_songs") return [hymn(1, "Browse hymn"), hymn(2, "Amazing Grace")]
    if (cmd === "search_songs") return args!.query === "amazing" ? [hymn(2, "Amazing Grace")] : []
    return null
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

import { ROWS, templateLayout } from "@/desks/model"
import { desks } from "@/desks/store"
import { startBible } from "@/engine/bible"
import { startSongs } from "@/engine/songs"
import { island } from "@/engine/island"
import { bibleActions } from "@/hooks/use-bible"
import { currentTranslationAbbrev } from "@/hooks/use-broadcast"
import { useBibleStore } from "@/stores/bible-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { DeskView } from "./desk-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void

// Let chapter loads finish, then wait out the frame the panel scrolls and
// takes focus in. A frame asked for earlier runs before this one, so the
// wait does not depend on how fast the machine is.
const settle = async () => {
  await act(() => new Promise<void>((r) => setTimeout(r, 0)))
  await act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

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
  useSongStore.setState({ results: [], selectedSong: null, selectedHymnal: "sda" })
  held.clear()
  calls.length = 0
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  document.body.innerHTML = ""
})

/** Render the desk and start the engine parts, the order main.tsx uses. */
async function open() {
  act(() => root.render(<DeskView />))
  const bible = startBible()
  const songs = startSongs()
  stop = () => {
    bible()
    songs()
  }
  await settle()
}

/** A desk with no Search on it. */
function goPlain() {
  act(() => {
    desks.create("Plain", "empty")
  })
}

/** Type into a React field. */
function type(field: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(field, value)
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const searchShown = () =>
  getComputedStyle(host.querySelector<HTMLElement>('[data-piece="search"]')!).display !== "none"
const tab = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name)!

describe("Search in a short piece", () => {
  // jsdom has no layout, so this works out the heights from the grid's own
  // row math. Tailwind's spacing step is 4 px, so min-h-130 is 520 px.
  const px = (el: Element, prefix: string) => {
    const hit = [...el.classList].find((c) => new RegExp(`^${prefix}-\\d+$`).test(c))
    expect(hit, `${prefix} on ${el.getAttribute("data-slot") ?? el.className}`).toBeDefined()
    return Number(hit!.slice(prefix.length + 1)) * 4
  }

  it("fits the panel's minimum in a five-row Search at 1024x600", async () => {
    await open()
    const piece = host.querySelector('[data-piece="search"]')!
    const grid = piece.parentElement!
    const desk = grid.parentElement!
    const scroll = piece.firstElementChild!
    const panel = scroll.firstElementChild!
    expect(panel.getAttribute("data-slot")).toBe("search-panel")

    // The desk is at its 520 px floor in the 1024x600 window.
    const deskHeight = px(desk, "min-h")
    expect(deskHeight).toBe(520)
    const gap = px(grid, "gap")
    const row = (deskHeight - gap * (ROWS - 1)) / ROWS
    const pieceHeight = (h: number) => h * row + gap * (h - 1)

    const panelMin = px(panel, "min-h")
    // Room for the tabs, the field and the chapter bar, with a verse or two under them.
    expect(panelMin).toBeGreaterThanOrEqual(160)
    for (const t of ["main", "worship", "sermon"] as const) {
      const h = templateLayout(t).search!.h
      // Fits, so the piece does not scroll the tabs and field out of sight.
      expect(panelMin, t).toBeLessThanOrEqual(pieceHeight(h))
    }
    // A two-row piece is shorter, so there the piece scrolls as a whole.
    expect(panelMin).toBeGreaterThan(pieceHeight(2))
    expect(scroll.classList).toContain("overflow-y-auto")
    expect(scroll.classList).toContain("min-h-0")
  })
})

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

  it("lands a navigation made while away even when Search comes back before it loads", async () => {
    await open()
    goPlain()

    let release = () => {}
    held.set(43, new Promise<void>((r) => (release = r)))
    act(() => bibleActions.navigateToVerse(43, 3, 16))
    await settle()
    // Search returns while John 3 is still loading.
    act(() => desks.switchTo("main"))
    await settle()
    release()
    await settle()

    expect(useBibleStore.getState().currentChapter[0]).toMatchObject({ book_number: 43 })
    expect(useBibleStore.getState().selectedVerse?.id).toBe(430316)
    expect(host.querySelector("#verse-430316")).not.toBeNull()
  })

  it("shows a new translation while Search is away", async () => {
    await open()
    goPlain()
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    expect(useBibleStore.getState().currentChapter[0]).toMatchObject({
      book_number: 1,
      translation_id: 2,
    })
  })

  it("finishes a navigation in a translation picked while it was loading", async () => {
    await open()
    goPlain()

    let release = () => {}
    held.set(43, new Promise<void>((r) => (release = r)))
    act(() => bibleActions.navigateToVerse(43, 3, 16))
    await settle()
    // The operator switches to ESV before John 3 arrives.
    act(() => useBibleStore.getState().setActiveTranslation(2))
    await settle()
    release()
    await settle()

    const s = useBibleStore.getState()
    expect(s.currentChapter[0]).toMatchObject({ book_number: 43, chapter: 3, translation_id: 2 })
    expect(s.selectedVerse).toMatchObject({ book_number: 43, chapter: 3, verse: 16 })
    expect(s.landed).toMatchObject({ chapter: 3, verseId: 430316 })
    expect(s.pendingNavigation).toBeNull()
  })

  it("drops a navigation still loading when the operator turns a chapter by hand after it", async () => {
    await open()
    let releaseJohn = () => {}
    let releaseGenesis = () => {}
    held.set(43, new Promise<void>((r) => (releaseJohn = r)))
    held.set(1, new Promise<void>((r) => (releaseGenesis = r)))

    // A detection heads for John 3:16, then the operator turns to Genesis 2,
    // then picks ESV, all before either chapter arrives.
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: true }),
    )
    act(() => void bibleActions.loadChapter(1, 2))
    act(() => useBibleStore.getState().setActiveTranslation(2))
    expect(useBibleStore.getState().pendingNavigation).toBeNull()
    releaseJohn()
    releaseGenesis()
    await settle()

    const s = useBibleStore.getState()
    expect(s.currentChapter[0]).toMatchObject({ book_number: 1, chapter: 2, translation_id: 2 })
    expect(s.selectedVerse?.book_number).not.toBe(43)
    expect(s.pendingNavigation).toBeNull()
    expect(useScheduleStore.getState().cuedItem).toBeNull()
  })

  it("lands a navigation made after a hand turn when the translation changes", async () => {
    await open()
    let releaseJohn = () => {}
    let releaseGenesis = () => {}
    held.set(43, new Promise<void>((r) => (releaseJohn = r)))
    held.set(1, new Promise<void>((r) => (releaseGenesis = r)))

    act(() => void bibleActions.loadChapter(1, 2))
    act(() =>
      useBibleStore
        .getState()
        .setPendingNavigation({ bookNumber: 43, chapter: 3, verse: 16, cue: false }),
    )
    act(() => useBibleStore.getState().setActiveTranslation(2))
    releaseJohn()
    releaseGenesis()
    await settle()

    const s = useBibleStore.getState()
    expect(s.currentChapter[0]).toMatchObject({ book_number: 43, chapter: 3, translation_id: 2 })
    expect(s.selectedVerse).toMatchObject({ book_number: 43, chapter: 3, verse: 16 })
    expect(s.pendingNavigation).toBeNull()
  })

  it("keeps the hymn search and its results when Search comes back", async () => {
    await open()
    act(() => tab("Hymns").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")

    const field = host.querySelector<HTMLInputElement>('input[placeholder^="Search hymns"]')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    act(() => {
      set.call(field, "amazing")
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => new Promise<void>((r) => setTimeout(r, 250)))
    expect(host.textContent).not.toContain("Browse hymn")

    goPlain()
    await settle()
    act(() => desks.switchTo("main"))
    await settle()

    expect(field.value).toBe("amazing")
    expect(host.textContent).toContain("Amazing Grace")
    expect(host.textContent).not.toContain("Browse hymn")
  })

  it("runs a hymn search typed just before Search left the desk", async () => {
    await open()
    act(() => tab("Hymns").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")

    const field = host.querySelector<HTMLInputElement>('input[placeholder^="Search hymns"]')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    act(() => {
      set.call(field, "amazing")
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })
    // The desk changes before the search fires.
    goPlain()
    await act(() => new Promise<void>((r) => setTimeout(r, 250)))
    act(() => desks.switchTo("main"))
    await settle()

    expect(field.value).toBe("amazing")
    expect(host.textContent).toContain("Amazing Grace")
    expect(host.textContent).not.toContain("Browse hymn")
  })

  it("does not search again when it comes back to the same context search", async () => {
    await open()
    act(() => tab("Context search").click())
    const field = host.querySelector<HTMLInputElement>('input[placeholder="Search verse text..."]')!
    const searches = () => calls.filter((c) => c === "semantic_search").length
    const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 300)))
    type(field, "love one another")
    await wait()
    expect(searches()).toBe(1)

    goPlain()
    await settle()
    act(() => desks.switchTo("main"))
    await wait()
    expect(searches()).toBe(1)

    // A short query clears the results, so the same query typed again searches again.
    type(field, "love")
    type(field, "love one another")
    await wait()
    expect(searches()).toBe(2)
  })

  it("does not load the quick box chapter again when it comes back", async () => {
    await open()
    const quick = host.querySelector<HTMLInputElement>('input[placeholder^="Type: J"]')!
    // The quick list under the box, not the Book search verses.
    const listed = () => host.querySelectorAll(".top-full button").length
    // "John 3" also points the Bible at John 3:1, which loads the chapter once more.
    const johnLoads = () => calls.filter((c) => c === "get_chapter 43:3").length
    type(quick, "John 3")
    await settle()
    expect(listed()).toBe(20)
    const loads = johnLoads()

    goPlain()
    await settle()
    act(() => desks.switchTo("main"))
    await settle()
    expect(johnLoads()).toBe(loads)
    expect(listed()).toBe(20)

    // Esc closes the list, and typing the same chapter again opens it again.
    act(() => {
      quick.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(listed()).toBe(0)
    type(quick, "John 3")
    await settle()
    expect(listed()).toBe(20)
  })

  it("browses again when the Hymns tab opens with an empty field", async () => {
    await open()
    act(() => useSongStore.getState().setResults([hymn(2, "Amazing Grace")]))
    act(() => tab("Hymns").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")
  })
})
