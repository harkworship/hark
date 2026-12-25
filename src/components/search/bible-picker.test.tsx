// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, heard } = vi.hoisted(() => ({
  invoke: vi.fn(),
  heard: new Map<string, (e: { payload: unknown }) => void>(),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    heard.set(event, handler)
    return Promise.resolve(() => heard.delete(event))
  }),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { startTranscriptionEvents, transcription } from "@/engine/transcription"
import { answer, BOOKS, rustBible, verse } from "@/search/fixtures"
import { search } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { BiblePicker } from "./bible-picker"
import { SearchPiece } from "./search-piece"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stopEvents: () => void

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(async () => {
  search.reset()
  island.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  useBibleStore.setState({
    activeTranslationId: 1,
    selectedVerse: null,
    translations: [
      {
        id: 1,
        abbreviation: "KJV",
        title: "King James",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
        built_in: true,
      },
    ],
  })
  useScheduleStore.setState({ items: [] })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<BiblePicker />))
  stopEvents = startTranscriptionEvents()
})

afterEach(() => {
  stopEvents()
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

/** Let the lookups settle and React show what they found. */
async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => {})
}

async function open(reference = "") {
  await act(async () => search.openPicker(reference))
  await settle()
}

const field = () => document.querySelector<HTMLInputElement>('[aria-label="Reference"]')!
const tiles = () => [...document.querySelectorAll('#picker-grid [role="option"]')]
const tileText = (on: boolean) =>
  tiles()
    .filter((t) => t.getAttribute("aria-selected") === String(on))
    .map((t) => t.textContent)

async function type(text: string) {
  const input = field()
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    set.call(input, text)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await settle()
}

async function press(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    )
  })
  await settle()
}

/** The event Rust sends once a spoken "read in ..." has switched the Bible. */
async function voiceEvent(won: { translation_id: number; revision: number }) {
  await act(async () =>
    heard.get("translation_command")!({
      payload: { session: transcription.session(), data: { ...won, abbreviation: "" } },
    }),
  )
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(name))!

describe("Bible picker", () => {
  it("lists the books by testament with digits for numbered books", async () => {
    await open()
    const groups = [...document.querySelectorAll('#picker-grid [role="group"]')]
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "Old Testament",
      "New Testament",
    ])
    const list = document.getElementById("picker-grid")!
    expect([...list.children].every((c) => c.getAttribute("role") === "group")).toBe(true)
    expect(tiles().map((t) => t.textContent)).toContain("1 Samuel")
    expect(tileText(true)).toEqual(["Genesis"])
  })

  it("narrows the books as a name is typed and opens one on Enter", async () => {
    await open()
    await type("cor")
    expect(tiles().map((t) => t.textContent)).toEqual(["1 Corinthians", "2 Corinthians"])
    await press("ArrowRight")
    await press("Enter")
    expect(field().value).toBe("2 Corinthians ")
    expect(document.body.textContent).toContain("13 chapters")
  })

  it("previews the chapter under the cursor", async () => {
    await open("John ")
    await press("ArrowRight")
    await press("ArrowRight")
    expect(tileText(true)).toEqual(["3"])
    const preview = document.querySelector('[aria-label="Chapter preview"]')!
    expect(preview.textContent).toContain("John 3")
    expect(preview.textContent).toContain("36 verses")
  })

  it("lets the words give way to the verse numbers in a short window, so only they scroll", async () => {
    await open("John 3:16")
    // jsdom lays nothing out, so this checks the classes. The body scrolls once its parts can't shrink.
    const words = document.querySelector('[aria-label="Verse preview"]')!
    const dock = words.parentElement!
    expect(dock.parentElement!.classList).toContain("overflow-y-auto")
    expect([...dock.classList]).toEqual(
      expect.arrayContaining(["flex", "flex-col", "min-h-43", "short:min-h-37"]),
    )
    expect([...words.classList]).toEqual(expect.arrayContaining(["flex", "flex-col", "min-h-0"]))
    expect(words.firstElementChild!.classList).toContain("overflow-y-auto")
    // Nor does the padding under the words count twice.
    expect([...dock.classList]).toEqual(expect.arrayContaining(["pb-4", "-mb-4", "-bottom-4"]))
  })

  it("has no second scroll bar beside the verse numbers before one is picked", async () => {
    await open("John 3:")
    const words = document.querySelector('[aria-label="Verse preview"]')!.firstElementChild!
    expect(words.textContent).toContain("John 3")
    expect(words.classList).not.toContain("overflow-y-auto")
  })

  it("sends a typed reference on Enter", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    await open()
    await type("John 3:16")
    expect(tileText(true)).toEqual(["16"])
    expect(button("Send John 3:16 to Preview")).toBeDefined()
    await press("Enter")
    expect(cue).toHaveBeenCalledWith(expect.objectContaining({ verse: 16 }), "John 3:16")
    expect(search.get().open).toBeNull()
  })

  it("stretches the pick with Shift and sends it as one passage", async () => {
    const cue = vi.spyOn(scheduleActions, "cuePassage").mockImplementation(() => {})
    await open("John 3:16")
    await press("ArrowRight", { shiftKey: true })
    await press("ArrowRight", { shiftKey: true })
    expect(field().value).toBe("John 3:16-18")
    expect(tileText(true)).toEqual(["16", "17", "18"])
    expect(document.body.textContent).toContain("Verses 16–18")
    // Shift back the other way shrinks from the end that moved.
    await press("ArrowLeft", { shiftKey: true })
    expect(field().value).toBe("John 3:16-17")
    await press("Enter")
    expect(cue).toHaveBeenCalledWith(
      [expect.objectContaining({ verse: 16 }), expect.objectContaining({ verse: 17 })],
      "John 3:16–17",
    )
  })

  it("stretches the pick backwards with Shift, and keeps moving that end", async () => {
    await open("John 3:16")
    await press("ArrowLeft", { shiftKey: true })
    await press("ArrowLeft", { shiftKey: true })
    expect(field().value).toBe("John 3:14-16")
    await press("ArrowRight", { shiftKey: true })
    expect(field().value).toBe("John 3:15-16")
  })

  it("moves to the verse below on Down and the one above on Up", async () => {
    await open("John 3:16")
    const columns = Number(
      /grid-cols-(\d+)/.exec(document.getElementById("picker-grid")!.className)![1],
    )
    await press("ArrowDown")
    expect(field().value).toBe(`John 3:${16 + columns}`)
    await press("ArrowUp")
    expect(field().value).toBe("John 3:16")
  })

  it("adds the pick to the schedule and stays open", async () => {
    await open("Genesis 1:1-2")
    await act(async () => button("Add to schedule").click())
    await settle()
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(search.get().open).toBe("picker")
  })

  it("goes back to the chapters with the cursor on the chapter it came from", async () => {
    await open("John 3:16")
    await act(async () => button("Chapters").click())
    await settle()
    expect(field().value).toBe("John ")
    expect(tileText(true)).toEqual(["3"])
  })

  it("goes back from the steps beside the field, and types on from there", async () => {
    await open("John 3:16")
    const steps = () => [
      ...document.querySelectorAll<HTMLButtonElement>('ol[aria-label="Step"] button'),
    ]
    expect(steps().map((b) => b.textContent)).toEqual(["Book", "Chapter"])
    steps()[1]!.focus()
    await act(async () => steps()[1]!.click())
    await settle()
    expect(field().value).toBe("John ")
    expect(tileText(true)).toEqual(["3"])
    expect(document.activeElement).toBe(field())
    expect(steps().map((b) => b.textContent)).toEqual(["Book"])
    await act(async () => steps()[0]!.click())
    await settle()
    expect(field().value).toBe("")
    expect(tileText(true)).toEqual(["John"])
    expect(steps()).toEqual([])
  })

  it("leaves the keys where they are when a step is pressed while a chapter loads", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      // The picker keeps the chapters it has read, so no other test opens this one.
      if (cmd === "get_chapter" && args.bookNumber === 2 && args.chapter === 11) await gate
      return answer(cmd, args)
    })
    await open("Exodus 10")
    await type("Exodus 11")
    const step = document.querySelector<HTMLButtonElement>('ol[aria-label="Step"] button')!
    expect(step.getAttribute("aria-disabled")).toBe("true")
    step.focus()
    await act(async () => step.click())
    expect(document.activeElement).toBe(step)
    expect(field().value).toBe("Exodus 11")
    await act(async () => release())
    await settle()
    await act(async () => step.click())
    expect(field().value).toBe("")
  })

  it("says so when the chapter is past the end of the book", async () => {
    await open("John 30")
    expect(document.body.textContent).toContain("John has 21 chapters in KJV")
    expect(button("Send to Preview").disabled).toBe(true)
  })

  it("moves by tile through a chapter that leaves a verse out", async () => {
    // Some translations have no John 8:37.
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
      cmd === "get_chapter" && args.bookNumber === 43 && args.chapter === 8
        ? [...Array(40).keys()].map((i) => verse(43, 8, i + 1)).filter((v) => v.verse !== 37)
        : answer(cmd, args),
    )
    await open("John 8:36")
    await press("ArrowRight")
    expect(field().value).toBe("John 8:38")
    expect(tileText(true)).toEqual(["38"])
    const active = field().getAttribute("aria-activedescendant")!
    expect(document.getElementById(active)?.textContent).toBe("38")
    await press("End")
    expect(field().value).toBe("John 8:40")
    // Typed into the gap, the arrows step onto the tiles either side of it.
    await type("John 8:37")
    await press("ArrowLeft")
    expect(field().value).toBe("John 8:36")
    await type("John 8:37")
    await press("ArrowRight")
    expect(field().value).toBe("John 8:38")
    // A chapter that leaves its last verse out has no tile after the gap.
    await type("John 8:41")
    await press("ArrowRight")
    expect(field().value).toBe("John 8:40")
  })

  it("points at the verse typed, not one picked before", async () => {
    await open("John 3:16")
    await press("ArrowRight")
    expect(field().value).toBe("John 3:17")
    await type("John 3:18")
    const active = field().getAttribute("aria-activedescendant")!
    expect(document.getElementById(active)?.textContent).toBe("18")
    await press("ArrowRight")
    expect(field().value).toBe("John 3:19")
  })

  it("points at no tile when the grid is empty", async () => {
    await open()
    await type("zzz")
    expect(tiles()).toHaveLength(0)
    expect(field().hasAttribute("aria-activedescendant")).toBe(false)
    await open("John 30")
    expect(field().hasAttribute("aria-activedescendant")).toBe(false)
  })

  it("does not point the field at a grid that is not there, and says why once", async () => {
    await open()
    const status = () => document.querySelector('[role="status"]')!.textContent
    await type("joh")
    expect(field().getAttribute("aria-expanded")).toBe("true")
    expect(document.getElementById(field().getAttribute("aria-controls")!)).not.toBeNull()
    expect(status()).toBe("")
    await type("zzz")
    expect(field().getAttribute("aria-expanded")).toBe("false")
    expect(field().hasAttribute("aria-controls")).toBe(false)
    expect(status()).toBe(
      "No book matches. Type a book, like John, or a reference, like John 3:16.",
    )
    await type("zzzz")
    expect(status()).toBe(
      "No book matches. Type a book, like John, or a reference, like John 3:16.",
    )
  })

  it("writes a reference typed while the new Bible's books load in the new names", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        ...[12, 13].map((id) => ({
          id,
          abbreviation: id === 12 ? "RVR" : "PART",
          title: String(id),
          language: "xx",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        })),
      ],
    })
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 12) {
        await gate
        return BOOKS.map((b) => ({
          ...b,
          translation_id: 12,
          name: b.book_number === 43 ? "Juan" : b.name,
        }))
      }
      // A Bible with no John.
      if (cmd === "list_books" && args.translationId === 13)
        return BOOKS.filter((b) => b.book_number !== 43).map((b) => ({ ...b, translation_id: 13 }))
      return answer(cmd, args)
    })
    const radio = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (b) => b.textContent === name,
      )!
    await open("John 3:16")
    await act(async () => radio("RVR").click())
    await type("John 3:17")
    release()
    await settle()
    expect(useBibleStore.getState().activeTranslationId).toBe(12)
    expect(field().value).toBe("Juan 3:17")
    await act(async () => radio("PART").click())
    await settle()
    expect(useBibleStore.getState().activeTranslationId).toBe(13)
    expect(field().value).toBe("")
  })

  describe("Enter typed while a switched Bible's book names load", () => {
    /** Translation `id` calls John "Juan", and its books wait for the returned release. */
    function slowBooks(id: number) {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && args.translationId === id) {
          await gate
          return BOOKS.map((b) => ({
            ...b,
            translation_id: id,
            name: b.book_number === 43 ? "Juan" : b.name,
          }))
        }
        return answer(cmd, args)
      })
      return release
    }

    it("sends the reference once the names arrive", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      const release = slowBooks(81)
      await open("John 3:16")
      // A spoken "read in RVR" switches the Bible with the picker open.
      await act(async () => useBibleStore.setState({ activeTranslationId: 81 }))
      await type("Juan 3:17")
      await press("Enter")
      expect(cue).not.toHaveBeenCalled()
      release()
      await settle()
      expect(cue).toHaveBeenCalledTimes(1)
      expect(cue).toHaveBeenCalledWith(
        expect.objectContaining({ book_number: 43, chapter: 3, verse: 17 }),
        expect.any(String),
      )
      expect(search.get().open).toBeNull()
    })

    it("keeps the arrow keys off the Bible choice until the books are there", async () => {
      const release = slowBooks(121)
      const [kjv] = useBibleStore.getState().translations
      useBibleStore.setState({
        activeTranslationId: 121,
        translations: [kjv!, { ...kjv!, id: 121, abbreviation: "RVR" }],
      })
      await act(async () => search.openPicker())
      expect(field()).toBeNull()
      expect(document.activeElement).toBe(document.querySelector('[role="dialog"]'))
      release()
      await settle()
      expect(document.activeElement).toBe(field())
    })

    it("opens a book named in the new names once they arrive", async () => {
      const release = slowBooks(83)
      await open("John 3:16")
      await act(async () => useBibleStore.setState({ activeTranslationId: 83 }))
      await type("Juan")
      await press("Enter")
      expect(field().value).toBe("Juan")
      release()
      await settle()
      expect(field().value).toBe("Juan 1:")
    })

    it("drops it if the operator types on before they arrive", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      const release = slowBooks(82)
      await open("John 3:16")
      await act(async () => useBibleStore.setState({ activeTranslationId: 82 }))
      await type("Juan 3:17")
      await press("Enter")
      await type("Juan 3:18")
      release()
      await settle()
      expect(cue).not.toHaveBeenCalled()
      expect(search.get()).toMatchObject({ open: "picker", reference: "Juan 3:18" })
    })

    it("opens the chapter under the grid cursor once they arrive", async () => {
      const release = slowBooks(87)
      await open("John ")
      await press("ArrowRight")
      await press("ArrowRight")
      expect(tileText(true)).toEqual(["3"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 87 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("Juan 3:")
    })

    it("opens the book under the grid cursor once they arrive", async () => {
      const release = slowBooks(88)
      await open()
      for (let i = 0; i < 3; i++) await press("ArrowRight")
      expect(tileText(true)).toEqual(["John"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 88 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("Juan ")
    })

    it("sends a picked verse whose chapter loads after the new names rename its book", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      let releaseBooks!: () => void
      let releaseChapter!: () => void
      const books = new Promise<void>((r) => (releaseBooks = r))
      const chapter = new Promise<void>((r) => (releaseChapter = r))
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && args.translationId === 89) {
          await books
          return BOOKS.map((b) => ({
            ...b,
            translation_id: 89,
            name: b.book_number === 43 ? "Juan" : b.name,
          }))
        }
        if (cmd === "get_chapter" && args.translationId === 89) await chapter
        return answer(cmd, args)
      })
      await open("John 3:16")
      await act(async () => useBibleStore.setState({ activeTranslationId: 89 }))
      await press("Enter")
      releaseBooks()
      await settle()
      expect(field().value).toBe("Juan 3:16")
      expect(cue).not.toHaveBeenCalled()
      releaseChapter()
      await settle()
      expect(cue).toHaveBeenCalledTimes(1)
      expect(cue).toHaveBeenCalledWith(
        expect.objectContaining({ book_number: 43, chapter: 3, verse: 16 }),
        expect.any(String),
      )
      expect(search.get().open).toBeNull()
    })

    /** Translation `id` has the books `edit` returns, and they wait for the returned release. */
    function slowBible(
      id: number,
      edit: (b: (typeof BOOKS)[number]) => (typeof BOOKS)[number] | null,
    ) {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && args.translationId === id) {
          await gate
          return BOOKS.flatMap((b) => edit({ ...b, translation_id: id }) ?? [])
        }
        if (cmd === "list_books" && args.translationId === 90)
          return BOOKS.map((b) => ({
            ...b,
            translation_id: 90,
            name: b.book_number === 43 ? "Juan" : b.name,
          }))
        return answer(cmd, args)
      })
      return release
    }

    it("opens the chapter of a book named only in the old names once the new ones arrive", async () => {
      const release = slowBible(91, (b) =>
        b.book_number === 43 ? { ...b, name: "Evangelium", abbreviation: "Ev" } : b,
      )
      await act(async () => useBibleStore.setState({ activeTranslationId: 90 }))
      await open("Juan ")
      await press("ArrowRight")
      await press("ArrowRight")
      expect(tileText(true)).toEqual(["3"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 91 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("Evangelium 3:")
    })

    it("opens nothing when the new Bible lacks the book", async () => {
      const release = slowBible(92, (b) => (b.book_number === 43 ? null : b))
      await open("John ")
      await act(async () => useBibleStore.setState({ activeTranslationId: 92 }))
      await press("Enter")
      release()
      await settle()
      expect(search.get()).toMatchObject({ open: "picker", reference: "" })
    })

    it("opens no chapter the new Bible's book lacks", async () => {
      const release = slowBible(93, (b) => (b.book_number === 43 ? { ...b, chapters: 3 } : b))
      await open("John ")
      for (let i = 0; i < 4; i++) await press("ArrowRight")
      expect(tileText(true)).toEqual(["5"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 93 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("John ")
    })

    it("opens the book under the cursor, not the one in its place, when the new Bible lacks an earlier book", async () => {
      const release = slowBible(94, (b) => (b.book_number === 2 ? null : b))
      await open()
      for (let i = 0; i < 3; i++) await press("ArrowRight")
      expect(tileText(true)).toEqual(["John"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 94 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("John ")
    })

    it("opens the book under the cursor in a filtered grid when the new Bible lacks an earlier match", async () => {
      const release = slowBible(95, (b) => (b.book_number === 9 ? null : b))
      await open("i")
      expect(tileText(false).concat(tileText(true))).toHaveLength(3)
      await press("ArrowRight")
      expect(tileText(true)).toEqual(["1 Corinthians"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 95 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("1 Corinthians ")
    })

    it("opens the book under the cursor when its new name no longer fits the letters typed", async () => {
      const release = slowBible(99, (b) =>
        b.book_number === 43 ? { ...b, name: "Evangelium", abbreviation: "Ev" } : b,
      )
      await act(async () => useBibleStore.setState({ activeTranslationId: 90 }))
      await open("Jua")
      expect(tileText(true)).toEqual(["Juan"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 99 }))
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("Evangelium ")
    })

    describe("opens the first book the letters typed match, not the frozen grid's cursor", () => {
      const cases = [
        { name: "on Genesis", from: "", moves: 0, under: "Genesis", typed: "Jo", opens: "John " },
        {
          name: "on Exodus",
          from: "",
          moves: 1,
          under: "Exodus",
          typed: "cor",
          opens: "1 Corinthians ",
        },
        {
          name: "from a chapters grid",
          from: "John ",
          moves: 0,
          under: "1",
          typed: "Gen",
          opens: "Genesis ",
        },
      ]
      for (const [n, c] of cases.entries()) {
        it(c.name, async () => {
          const release = slowBible(110 + n, (b) => b)
          await open(c.from)
          for (let i = 0; i < c.moves; i++) await press("ArrowRight")
          await act(async () => useBibleStore.setState({ activeTranslationId: 110 + n }))
          await type(c.typed)
          // The grid stays on the text from before the switch while the new books load.
          expect(tileText(true)).toEqual([c.under])
          await press("Enter")
          release()
          await settle()
          expect(field().value).toBe(c.opens)
        })
      }
    })

    describe("keeps the frozen grid's cursor when the letters typed only change case or spacing", () => {
      for (const [n, typed] of ["COR", "cor "].entries()) {
        it(JSON.stringify(typed), async () => {
          const release = slowBible(114 + n, (b) => b)
          await open("cor")
          await press("ArrowRight")
          await act(async () => useBibleStore.setState({ activeTranslationId: 114 + n }))
          await type(typed)
          expect(tileText(true)).toEqual(["2 Corinthians"])
          await press("Enter")
          release()
          await settle()
          expect(field().value).toBe("2 Corinthians ")
        })
      }
    })

    it("opens chapter 1 when the frozen grid is another book's chapters", async () => {
      const release = slowBible(116, (b) => b)
      await open("John ")
      for (let i = 0; i < 4; i++) await press("ArrowRight")
      expect(tileText(true)).toEqual(["5"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 116 }))
      await type("Genesis ")
      // John's chapters from before the switch are still up, with chapter 5 under the cursor.
      expect(tileText(true)).toEqual(["5"])
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("Genesis 1:")
    })

    it("opens chapter 1 when the frozen grid is not the typed book's chapters", async () => {
      const release = slowBible(113, (b) => b)
      await open("Genesis ")
      for (let i = 0; i < 5; i++) await press("ArrowRight")
      expect(tileText(true)).toEqual(["6"])
      await type("")
      await act(async () => useBibleStore.setState({ activeTranslationId: 113 }))
      await type("Genesis ")
      // The books grid from before the switch is up, so no chapter is under a cursor.
      expect(tileText(true)).toEqual(["Genesis"])
      await press("Enter")
      release()
      await settle()
      expect(field().value).toBe("Genesis 1:")
    })

    it("opens nothing when the new Bible lacks the book under the cursor", async () => {
      const release = slowBible(96, (b) => (b.book_number === 43 ? null : b))
      await open()
      for (let i = 0; i < 3; i++) await press("ArrowRight")
      expect(tileText(true)).toEqual(["John"])
      await act(async () => useBibleStore.setState({ activeTranslationId: 96 }))
      await press("Enter")
      release()
      await settle()
      expect(search.get()).toMatchObject({ open: "picker", reference: "" })
    })

    it("names the new Bible when a picked verse is not in it", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      useBibleStore.setState({
        translations: [
          ...useBibleStore.getState().translations,
          {
            id: 97,
            abbreviation: "SHORT",
            title: "Short",
            language: "xx",
            is_copyrighted: false,
            is_downloaded: true,
            built_in: true,
          },
        ],
      })
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && args.translationId === 97) {
          await gate
          return BOOKS.map((b) => ({ ...b, translation_id: 97 }))
        }
        // This Bible's John 3 stops at verse 15.
        if (cmd === "get_chapter" && args.translationId === 97)
          return ((await answer(cmd, args)) as { verse: number }[]).filter((v) => v.verse < 16)
        return answer(cmd, args)
      })
      await open("John 3:16")
      await act(async () => useBibleStore.setState({ activeTranslationId: 97 }))
      await press("Enter")
      expect(cue).not.toHaveBeenCalled()
      expect(island.get().notice?.title).toBe("John 3:16 isn't in SHORT")
      release()
      await settle()
    })

    it("leaves a book name typed on before they arrive", async () => {
      const release = slowBooks(84)
      await open("John 3:16")
      await act(async () => useBibleStore.setState({ activeTranslationId: 84 }))
      await type("Juan")
      await press("Enter")
      await type("Jua")
      release()
      await settle()
      expect(field().value).toBe("Jua")
    })
  })

  it("sends the range typed across a Bible switch, not one verse", async () => {
    const cue = vi.spyOn(scheduleActions, "cuePassage").mockImplementation(() => {})
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
      cmd === "list_books" && args.translationId === 98
        ? BOOKS.map((b) => ({ ...b, translation_id: 98 }))
        : answer(cmd, args),
    )
    await open("John 1:2-")
    // A spoken "read in" lands mid-reference. Both Bibles name the book John.
    await act(async () => useBibleStore.setState({ activeTranslationId: 98 }))
    await settle()
    expect(field().value).toBe("John 1:2-")
    await type(field().value + "5")
    await press("Enter")
    expect(cue).toHaveBeenCalledWith(
      [2, 3, 4, 5].map((verse) => expect.objectContaining({ chapter: 1, verse })),
      "John 1:2–5",
    )
  })

  it("says the list is open only when it opens or closes, not on each key", async () => {
    await open()
    const field0 = field()
    const flips: (string | null)[] = []
    const note = (records: MutationRecord[]) =>
      flips.push(...records.map((r) => (r.target as Element).getAttribute("aria-expanded")))
    const watch = new MutationObserver(note)
    watch.observe(field0, { attributes: true, attributeFilter: ["aria-expanded"] })
    for (const text of ["J", "Jo", "Joh", "John", "John 3", "John 3:1", "John 3:16"]) {
      await type(text)
    }
    note(watch.takeRecords())
    expect(flips).toEqual([])
    expect(field0.getAttribute("aria-expanded")).toBe("true")
    await type("Johz")
    note(watch.takeRecords())
    watch.disconnect()
    expect(field0.getAttribute("aria-expanded")).toBe("false")
    expect(flips.length).toBeGreaterThan(0)
  })

  it("keeps the place in the book's own name when the translation changes", async () => {
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        {
          id: 2,
          abbreviation: "SWA",
          title: "Swahili",
          language: "sw",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        },
      ],
    })
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
      cmd === "list_books" && args.translationId === 2
        ? BOOKS.map((b) => ({
            ...b,
            translation_id: 2,
            name: b.book_number === 43 ? "Yohana" : b.name,
          }))
        : answer(cmd, args),
    )
    await open("John 3:16")
    const swa = [...document.querySelectorAll('[role="radio"]')].find(
      (b) => b.textContent === "SWA",
    ) as HTMLElement
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    swa.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    await act(async () => swa.click())
    await settle()
    expect(invoke).toHaveBeenCalledWith("set_active_translation", { translationId: 2 })
    expect(useBibleStore.getState().activeTranslationId).toBe(2)
    expect(field().value).toBe("Yohana 3:16")
    expect(tileText(true)).toEqual(["16"])
  })
  it("moves the far end of a range typed after a verse was picked", async () => {
    await open("John 3:16")
    await press("ArrowRight")
    expect(field().value).toBe("John 3:17")
    await type("John 3:17-20")
    const active = field().getAttribute("aria-activedescendant")!
    expect(document.getElementById(active)?.textContent).toBe("20")
    await press("ArrowRight", { shiftKey: true })
    expect(field().value).toBe("John 3:17-21")
  })

  it("sends nothing for a range that runs past the chapter", async () => {
    const cue = vi.spyOn(scheduleActions, "cuePassage").mockImplementation(() => {})
    await open()
    await type("John 3:16-999")
    expect(tileText(true)).toEqual([])
    await press("Enter")
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().open).toBe("picker")
    expect(island.get().notice?.title).toBe("John 3:16–999 isn't in KJV")
  })

  it.each([
    ["Enter", 21, {}],
    ["Ctrl+Enter", 22, { ctrlKey: true }],
  ])("drops a slow %s once the picker closes, even if it opens again", async (_, slow, keys) => {
    const verseCue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    const passageCue = vi.spyOn(scheduleActions, "cuePassage").mockImplementation(() => {})
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "get_chapter" && args.bookNumber === 2 && args.chapter === slow) await gate
      return answer(cmd, args)
    })
    await open("Exodus 20:3")
    await type(`Exodus ${slow}:3`)
    // The key waits for the chapter. Esc closes the picker, and it opens again elsewhere.
    await press("Enter", keys)
    await act(async () => search.close())
    await open("John 3:16")
    release()
    await settle()
    expect(verseCue).not.toHaveBeenCalled()
    expect(passageCue).not.toHaveBeenCalled()
    expect(useScheduleStore.getState().items).toEqual([])
    expect(island.get().notice).toBeNull()
    expect(search.get()).toMatchObject({ open: "picker", reference: "John 3:16" })
  })

  it("ends on the last translation picked when two switches overlap", async () => {
    const named = (id: number, john: string) =>
      BOOKS.map((b) => ({ ...b, translation_id: id, name: b.book_number === 43 ? john : b.name }))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        ...[4, 5].map((id) => ({
          id,
          abbreviation: id === 4 ? "SWA" : "RVR",
          title: String(id),
          language: "xx",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        })),
      ],
    })
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 4) {
        await gate
        return named(4, "Yohana")
      }
      if (cmd === "list_books" && args.translationId === 5) return named(5, "Juan")
      return answer(cmd, args)
    })
    await open("John 3:16")
    const radio = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (b) => b.textContent === name,
      )!
    // SWA's books are slow. RVR is picked before they come.
    await act(async () => radio("SWA").click())
    await act(async () => radio("RVR").click())
    release()
    await settle()
    const switches = invoke.mock.calls.filter(([c]) => c === "set_active_translation")
    expect(switches.map(([, a]) => a)).toEqual([{ translationId: 4 }, { translationId: 5 }])
    expect(useBibleStore.getState().activeTranslationId).toBe(5)
    expect(field().value).toBe("Juan 3:16")
  })

  it("does not act on the grid while it lags behind the field", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "get_chapter" && args.bookNumber === 2 && args.chapter === 34) await gate
      return answer(cmd, args)
    })
    await open("Exodus 33:3")
    await type("Exodus 34:3")
    // Exodus 33 is still up while 34 loads. Its button and tiles do nothing.
    const stale = button("Send Exodus 33:3 to Preview")
    expect(stale.disabled).toBe(true)
    expect(button("Add to schedule").disabled).toBe(true)
    await act(async () => stale.click())
    await act(async () => (tiles().find((t) => t.textContent === "5") as HTMLElement).click())
    await act(async () => button("Chapters").click())
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(field().value).toBe("Exodus 34:3")
    release()
    await settle()
    await act(async () => button("Send Exodus 34:3 to Preview").click())
    await settle()
    expect(cue).toHaveBeenCalledWith(
      expect.objectContaining({ chapter: 34, verse: 3 }),
      "Exodus 34:3",
    )
  })

  it("points the field at no grid and says so while a chapter loads", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "get_chapter" && args.bookNumber === 2 && args.chapter === 36) await gate
      return answer(cmd, args)
    })
    // Exodus 36 is not cached by an earlier test, so it waits.
    const status = () => document.querySelector('[role="status"]')!
    await open("Exodus 35:3")
    expect(field().getAttribute("aria-expanded")).toBe("true")
    expect(field().getAttribute("aria-controls")).toBe("picker-grid")
    expect(field().getAttribute("aria-activedescendant")).not.toBeNull()
    await type("Exodus 36:3")
    // The old chapter's grid stays on screen, inert, so the list stays open.
    expect(field().getAttribute("aria-expanded")).toBe("true")
    expect(field().getAttribute("aria-controls")).toBe("picker-grid")
    expect(field().getAttribute("aria-activedescendant")).toBeNull()
    expect(status().textContent).toBe("Loading Exodus 36")
    release()
    await settle()
    expect(field().getAttribute("aria-expanded")).toBe("true")
    expect(field().getAttribute("aria-controls")).toBe("picker-grid")
    const active = field().getAttribute("aria-activedescendant")!
    expect(document.getElementById(active)?.textContent).toBe("3")
    expect(status().textContent).toBe("")
  })

  it("writes the field in the new names when a voice command switches the Bible", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 31) {
        await gate
        return BOOKS.map((b) => ({
          ...b,
          translation_id: 31,
          name: b.book_number === 43 ? "Jean" : b.name,
        }))
      }
      if (cmd === "list_books" && args.translationId === 32)
        return BOOKS.map((b) => ({
          ...b,
          translation_id: 32,
          name: b.book_number === 43 ? "Juan" : b.name,
        }))
      return answer(cmd, args)
    })
    await open("John 3:16")
    // The transcription engine sets the store when it hears "read in RVR".
    await act(async () => useBibleStore.setState({ activeTranslationId: 32 }))
    await settle()
    expect(field().value).toBe("Juan 3:16")
    expect(tileText(true)).toEqual(["16"])
    // A slow switch is overtaken by a quick one. The slow one lands last and changes nothing.
    await act(async () => useBibleStore.setState({ activeTranslationId: 31 }))
    await act(async () => useBibleStore.setState({ activeTranslationId: 1 }))
    await settle()
    expect(field().value).toBe("John 3:16")
    release()
    await settle()
    expect(field().value).toBe("John 3:16")
    expect(tileText(true)).toEqual(["16"])
  })

  it("lets a voice switch made while the picker's switch loads stand", async () => {
    const named = (id: number, john: string) =>
      BOOKS.map((b) => ({ ...b, translation_id: id, name: b.book_number === 43 ? john : b.name }))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        {
          id: 41,
          abbreviation: "RVR",
          title: "RVR",
          language: "es",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        },
      ],
    })
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 41) {
        await gate
        return named(41, "Juan")
      }
      if (cmd === "list_books" && args.translationId === 42) return named(42, "Yohana")
      return answer(cmd, args)
    })
    await open("John 3:16")
    const rvr = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (b) => b.textContent === "RVR",
    )!
    await act(async () => rvr.click())
    // Rust hears "read in" and switches after the picker's switch went in.
    await voiceEvent(rustBible.apply(rustBible.number(), 42))
    await settle()
    release()
    await settle()
    expect(useBibleStore.getState().activeTranslationId).toBe(42)
    expect(rustBible.id).toBe(42)
    expect(field().value).toBe("Yohana 3:16")
  })

  it("ends on Rust's Bible when a picker switch and a voice switch cross", async () => {
    const named = (id: number, john: string) =>
      BOOKS.map((b) => ({ ...b, translation_id: id, name: b.book_number === 43 ? john : b.name }))
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        ...[61, 63].map((id) => ({
          id,
          abbreviation: `T${id}`,
          title: String(id),
          language: "xx",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        })),
      ],
    })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let slow = false
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 61) return named(61, "Yohana")
      if (cmd === "list_books" && args.translationId === 62) return named(62, "Juan")
      if (cmd === "list_books" && args.translationId === 63) return named(63, "Jean")
      // The picker's switch is numbered on arrival. Its check can be slow.
      if (cmd === "set_active_translation" && slow) {
        const revision = rustBible.number()
        await gate
        return rustBible.apply(revision, args.translationId as number)
      }
      return answer(cmd, args)
    })
    const radio = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (b) => b.textContent === name,
      )!
    await open("John 3:16")

    // Rust applies a voice switch, but its event is still on the way when the
    // operator picks another Bible, which Rust applies after it.
    const voice = rustBible.apply(rustBible.number(), 62)
    await act(async () => radio("T61").click())
    await settle()
    await voiceEvent(voice)
    await settle()
    expect(rustBible.id).toBe(61)
    expect(useBibleStore.getState().activeTranslationId).toBe(61)
    expect(field().value).toBe("Yohana 3:16")

    // The picker's switch arrives first but its check is slow. A voice switch
    // goes in meanwhile, so the picker's switch finds it newer and keeps it.
    slow = true
    await act(async () => radio("T63").click())
    await voiceEvent(rustBible.apply(rustBible.number(), 1))
    await settle()
    release()
    await settle()
    expect(rustBible.id).toBe(1)
    expect(useBibleStore.getState().activeTranslationId).toBe(1)
    expect(field().value).toBe("John 3:16")
  })

  it("ends on a voice switch heard after two clicks, though the first click's books load last", async () => {
    const named = (id: number, john: string) =>
      BOOKS.map((b) => ({ ...b, translation_id: id, name: b.book_number === 43 ? john : b.name }))
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        ...[71, 72].map((id) => ({
          id,
          abbreviation: `T${id}`,
          title: String(id),
          language: "xx",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        })),
      ],
    })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 71) {
        await gate
        return named(71, "Yohana")
      }
      if (cmd === "list_books" && args.translationId === 72) return named(72, "Juan")
      if (cmd === "list_books" && args.translationId === 73) return named(73, "Jean")
      return answer(cmd, args)
    })
    const radio = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (b) => b.textContent === name,
      )!
    await open("John 3:16")
    // T71's books are slow. T72 is clicked while they load, then "read in"
    // a third Bible is heard, and Rust numbers it as it is heard.
    await act(async () => radio("T71").click())
    await act(async () => radio("T72").click())
    await settle()
    await voiceEvent(rustBible.apply(rustBible.number(), 73))
    await settle()
    release()
    await settle()
    expect(rustBible.id).toBe(73)
    expect(useBibleStore.getState().activeTranslationId).toBe(73)
    expect(field().value).toBe("Jean 3:16")
  })

  it("does nothing on Ctrl+Enter in the chapter grid", async () => {
    await open("John ")
    expect(tiles()).toHaveLength(21)
    await press("Enter", { ctrlKey: true })
    expect(field().value).toBe("John ")
    expect(useScheduleStore.getState().items).toHaveLength(0)
    await press("Enter")
    expect(field().value).toBe("John 1:")
  })

  it("goes back to the last chapter from one past the end of the book", async () => {
    await open("John 99")
    await act(async () => button("Chapters").click())
    await settle()
    expect(tileText(true)).toEqual(["21"])
    expect(document.querySelector('[aria-label="Chapter preview"]')!.textContent).toContain(
      "John 21",
    )
    await press("Enter")
    expect(field().value).toBe("John 21:")
  })

  it("moves two translations on for two quick arrow presses", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    useBibleStore.setState({
      translations: [
        ...useBibleStore.getState().translations,
        ...[51, 52].map((id) => ({
          id,
          abbreviation: `T${id}`,
          title: String(id),
          language: "xx",
          is_copyrighted: false,
          is_downloaded: true,
          built_in: true,
        })),
      ],
    })
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 51) await gate
      return answer(cmd, args)
    })
    await open("John 3:16")
    const kjv = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (b) => b.textContent === "KJV",
    )!
    kjv.focus()
    const right = () =>
      act(async () => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
        )
      })
    await right()
    expect(document.activeElement?.textContent).toBe("T51")
    await right()
    expect(document.activeElement?.textContent).toBe("T52")
    release()
    await settle()
    const switches = invoke.mock.calls.filter(([c]) => c === "set_active_translation")
    expect(switches.map(([, a]) => a)).toEqual([{ translationId: 51 }, { translationId: 52 }])
    expect(useBibleStore.getState().activeTranslationId).toBe(52)
  })

  describe("when a lookup fails", () => {
    const bible = (id: number) =>
      useBibleStore.setState({
        activeTranslationId: id,
        translations: [
          {
            id,
            abbreviation: "BROKE",
            title: "Broken",
            language: "en",
            is_copyrighted: false,
            is_downloaded: true,
            built_in: true,
          },
        ],
      })

    it("says it could not read the books, not that no Bible is installed, and tries again", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(201)
      let down = true
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && down) throw new Error("database is locked")
        return answer(cmd, args)
      })
      await open()
      expect(document.body.textContent).toContain("Hark couldn't read BROKE. Try again.")
      expect(document.body.textContent).not.toContain("No Bible is installed")
      down = false
      await act(async () => button("Try again").click())
      await settle()
      expect(tiles().map((t) => t.textContent)).toContain("John")
      expect(document.body.textContent).not.toContain("Hark couldn't read")
    })

    it("shows Trying while the second try is out, and keeps the failure when it fails again", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(209)
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books") throw new Error("database is locked")
        return answer(cmd, args)
      })
      await open()
      let fail: (e: Error) => void = () => {}
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
        cmd === "list_books" ? new Promise((_, no) => (fail = no)) : answer(cmd, args),
      )
      await act(async () => button("Try again").click())
      expect(button("Trying…").disabled).toBe(true)
      await act(async () => fail(new Error("still locked")))
      await settle()
      expect(document.body.textContent).toContain("Hark couldn't read BROKE. Try again.")
      expect(button("Try again").disabled).toBe(false)
    })

    it("says it could not read the chapter, not that the verse is missing", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(202)
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "get_chapter") throw new Error("database is locked")
        return answer(cmd, args)
      })
      await open("John 3:16")
      await press("Enter")
      expect(cue).not.toHaveBeenCalled()
      expect(island.get().notice?.title).toBe("Hark couldn't read BROKE. Try again.")
      expect(search.get().open).toBe("picker")
    })

    it("opens at the picked verse after a failed book list, trying the list once more", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(203)
      let lists = 0
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && ++lists === 1) throw new Error("database is locked")
        return answer(cmd, args)
      })
      await act(async () => search.openPicker({ book_number: 43, chapter: 3, verse: 16 }))
      await settle()
      expect(lists).toBe(2)
      expect(search.get().open).toBe("picker")
      expect(field().value).toBe("John 3:16")
      expect(document.body.textContent).not.toContain("Hark couldn't read")
    })

    it("opens and says the books could not be read when the second try fails too", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(204)
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books") throw new Error("database is locked")
        return answer(cmd, args)
      })
      await act(async () => search.openPicker({ book_number: 43, chapter: 3, verse: 16 }))
      await settle()
      expect(search.get().open).toBe("picker")
      expect(document.body.textContent).toContain("Hark couldn't read BROKE. Try again.")
      expect(document.body.textContent).not.toContain("No Bible is installed")
    })

    it("leaves arrow keys alone while an IME composition is open", async () => {
      await open("")
      const id = field().getAttribute("aria-activedescendant")
      await press("ArrowRight", { isComposing: true })
      await press("ArrowDown", { keyCode: 229 })
      expect(field().getAttribute("aria-activedescendant")).toBe(id)
      await press("ArrowRight")
      expect(field().getAttribute("aria-activedescendant")).not.toBe(id)
    })

    it("leaves an Enter that commits an IME composition alone", async () => {
      await open("John 3:16")
      await press("Enter", { isComposing: true })
      expect(search.get().open).toBe("picker")
      expect(useScheduleStore.getState().items).toHaveLength(0)
    })
  })
})

describe("opening the picker from the Search piece's More menu", () => {
  async function chooseFromMore() {
    const more = host.querySelector<HTMLElement>('[aria-label="Search options"]')!
    await act(async () => {
      more.focus()
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent === "Choose a Bible verse",
    )!
    await act(async () => item.click())
  }

  beforeEach(() => {
    act(() =>
      root.render(
        <>
          <SearchPiece />
          <BiblePicker />
        </>,
      ),
    )
  })

  it("leaves the first letters alone when the menu finishes closing", async () => {
    // The menu's last step runs on a timer, held here until something is typed.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      await chooseFromMore()
      await type("Jo")
      field().setSelectionRange(2, 2)
      await act(async () => void vi.runAllTimers())
      expect(document.activeElement).toBe(field())
      // Selected letters would be replaced by the next one typed.
      expect([field().selectionStart, field().selectionEnd]).toEqual([2, 2])
    } finally {
      vi.useRealTimers()
    }
  })

  it("puts the cursor in the Reference field every time, so typing is never lost", async () => {
    for (const time of ["first", "second", "third"]) {
      await chooseFromMore()
      await settle()
      expect(field(), time).toBeTruthy()
      expect(document.activeElement, time).toBe(field())
      await act(async () => search.close())
      await settle()
    }
  })
})
