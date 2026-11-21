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
import { useMediaStore } from "@/stores/media-store"
import { blankPresentation, usePresentationStore } from "@/stores/presentation-store"
import { useSongStore } from "@/stores/song-store"
import { DeskView } from "./desk-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void

/** Counts tests, so a test that ran past its time can tell it was stopped. */
let test = 0
/** The async act still open, if any. */
let openAct = Promise.resolve()

/**
 * An async act. A test that runs past its timeout keeps running after
 * Vitest moves on, and its open act would overlap the next test's acts,
 * which breaks React's act queue for every test after it. So teardown waits
 * for the open act to close, and the stopped test throws at its next wait.
 */
async function during(body: () => Promise<void>) {
  const mine = test
  const done = Promise.resolve(act(body))
  openAct = done.catch(() => {})
  await done
  if (mine !== test) throw new Error("Stopped: this test ran past its time")
}

// Let chapter loads finish, then wait out the frame the panel scrolls and
// takes focus in. A frame asked for earlier runs before this one, so the
// wait does not depend on how fast the machine is.
const settle = async () => {
  await during(() => new Promise<void>((r) => setTimeout(r, 0)))
  await during(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

/** Wait out a search's debounce. */
const pause = (ms: number) => during(() => new Promise<void>((r) => setTimeout(r, ms)))

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  // The media and slide tiles watch their size. jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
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

afterEach(async () => {
  test++
  await openAct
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

// These render the whole desk and wait on real timers, which can take
// seconds on a loaded machine.
describe("Search in a short piece", { timeout: 15_000 }, () => {
  // jsdom has no layout, so this works out sizes from the classes and the
  // grid's own row math. Tailwind's spacing step is 4 px, so min-h-130 is 520 px.
  const px = (el: Element, prefix: string) => {
    const hit = [...el.classList].find((c) => new RegExp(`^${prefix}-[\\d.]+$`).test(c))
    expect(hit, `${prefix} on ${el.getAttribute("data-slot") ?? el.className}`).toBeDefined()
    return Number(hit!.slice(prefix.length + 1)) * 4
  }
  /** A piece's size along one axis, from the number of cells it spans. */
  const span = (total: number, gap: number, cells: number, n: number) =>
    ((total - gap * (cells - 1)) / cells) * n + gap * (n - 1)
  const lists = () =>
    [...host.querySelectorAll('[data-slot="search-panel"] .overflow-y-auto')].filter(
      (el) => !el.parentElement?.closest(".overflow-y-auto:not([data-slot=search-scroll])"),
    )

  it("keeps the header and a 48 px list in a five-row piece, and scrolls a shorter one whole", async () => {
    await open()
    const piece = host.querySelector('[data-piece="search"]')!
    const grid = piece.parentElement!
    const desk = grid.parentElement!
    const scroll = piece.firstElementChild!
    const panel = scroll.firstElementChild!
    expect(panel.getAttribute("data-slot")).toBe("search-panel")

    // The panel is never shorter than what is in it, with each tab's list at
    // its 48 px basis. A fixed floor taller than that would cut narrow pieces.
    expect(panel.classList).toContain("min-h-min")
    expect([...panel.classList].some((c) => /^min-h-\d/.test(c))).toBe(false)
    const header = panel.firstElementChild!
    const chapterBar = header.nextElementSibling!
    // One item each, so Media and Slides show their lists.
    act(() => {
      useMediaStore.setState({
        items: [
          {
            id: "m",
            kind: "image",
            src: "",
            path: "/m.png",
            name: "m",
            fit: "cover",
            loop: false,
            mute: false,
          },
        ],
      })
      usePresentationStore.setState({ items: [blankPresentation()] })
    })
    for (const name of ["Book search", "Context search", "Hymns", "Media", "Slides"]) {
      act(() => tab(name).click())
      await settle()
      const shown = lists()
      expect(shown.length, name).toBeGreaterThan(0)
      for (const list of shown) {
        expect(list.classList, name).toContain("grow")
        expect(px(list, "basis"), name).toBe(48)
        expect(list.classList, name).not.toContain("flex-1")
      }
    }
    act(() => tab("Book search").click())
    await settle()

    // The desk is at its 520 px floor in the 1024x600 window.
    const deskHeight = px(desk, "min-h")
    expect(deskHeight).toBe(520)
    const gap = px(grid, "gap")
    const pieceHeight = (h: number) => span(deskHeight, gap, ROWS, h)
    // One line of tabs and field (see the next test), the chapter bar, a list.
    const panelMin = px(header, "min-h") + px(chapterBar, "min-h") + 48
    for (const t of ["main", "worship", "sermon"] as const) {
      const h = templateLayout(t).search!.h
      expect(panelMin, t).toBeLessThanOrEqual(pieceHeight(h))
    }
    // Main's verse list gets the rest of its five rows.
    expect(pieceHeight(5) - panelMin + 48).toBeGreaterThanOrEqual(120)
    // A two-row piece is shorter, so there the piece scrolls as a whole.
    expect(panelMin).toBeGreaterThan(pieceHeight(2))
    expect(scroll.classList).toContain("overflow-y-auto")
    expect(scroll.classList).toContain("min-h-0")
  })

  it("puts the tabs and the field on one line in Main at 1024x600", async () => {
    await open()
    const tabs = tab("Book search").parentElement!
    const header = tabs.parentElement!
    const fields = tabs.nextElementSibling!
    expect(header.classList).toContain("@container")

    // The desk is the 1024 px window less its side padding, in 12 columns.
    const piece = host.querySelector('[data-piece="search"]')!
    const grid = piece.parentElement!
    const main = host.querySelector('[data-slot="desk"]')!
    const width = span(
      1024 - 2 * px(main, "px"),
      px(grid, "gap"),
      12,
      templateLayout("main").search!.w,
    )
    // Under 48 rem the labels are for screen readers only, so a tab is its icon.
    expect(width).toBeLessThan(48 * 16)
    const buttons = [...tabs.querySelectorAll("button")]
    expect(buttons).toHaveLength(5)
    let row = px(tabs, "pl") + px(tabs, "gap") * (buttons.length - 1)
    for (const b of buttons) {
      const label = b.querySelector("span")!
      expect(label.classList).toContain("@max-3xl:sr-only")
      expect(b.title).toBe(label.textContent)
      // Border, padding and the icon.
      row += 2 + 2 * px(b, "px") + px(b.querySelector("svg")!, "size")
    }
    row += px(fields, "basis") + 2 * px(fields, "px")
    expect(row).toBeLessThanOrEqual(width)
  })

  it("shows the quick verse list outside the piece, capped to the window, and hides it with the piece", async () => {
    await open()
    const field = host.querySelector<HTMLInputElement>('input[placeholder^="Type:"]')!
    act(() => field.focus())
    type(field, "John 3")
    await settle()
    const list = document.querySelector<HTMLElement>('[data-slot="quick-verses"]')!
    expect(list.textContent).toContain("John 3:16")
    // In a portal, so the piece's overflow does not clip it.
    expect(host.querySelector('[data-piece="search"]')!.contains(list)).toBe(false)
    expect(document.body.contains(list)).toBe(true)
    expect(list.classList).toContain(
      "max-h-[min(16rem,var(--radix-popover-content-available-height))]",
    )
    expect(list.classList).toContain("overflow-y-auto")
    expect(document.activeElement).toBe(field)

    // A desk without Search hides the piece, and the list with it.
    goPlain()
    expect(list.style.display).toBe("none")
    act(() => desks.switchTo("main"))
    expect(list.style.display).toBe("")
  })
})

describe("Search off the desk", { timeout: 15_000 }, () => {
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
    await pause(250)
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
    await pause(250)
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
    const wait = () => pause(300)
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
    const listed = () => document.querySelectorAll('[data-slot="quick-verses"] button').length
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

  // Cut off on purpose. It keeps running after Vitest moves on, and then
  // reaches for the desk while the next test runs.
  it.fails(
    "stops a test that runs past its time",
    async () => {
      await open()
      await pause(300)
      goPlain()
      await settle()
    },
    100,
  )

  it("is not reached by a test cut off before it", async () => {
    await open()
    await pause(400)
    expect(searchShown()).toBe(true)
    act(() => tab("Hymns").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")
  })

  it("browses again when the Hymns tab opens with an empty field", async () => {
    await open()
    act(() => useSongStore.getState().setResults([hymn(2, "Amazing Grace")]))
    act(() => tab("Hymns").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")
  })
})
