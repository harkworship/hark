// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke, fuzzy } = vi.hoisted(() => ({ invoke: vi.fn(), fuzzy: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@/lib/context-search", () => ({ searchContextWithFuse: fuzzy }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
// Each picture's row draws one of these, so it counts the rows drawn.
const { pictureDrawn } = vi.hoisted(() => ({ pictureDrawn: vi.fn() }))
vi.mock("lucide-react", async () => {
  const actual = await vi.importActual<typeof import("lucide-react")>("lucide-react")
  return {
    ...actual,
    ImageIcon: (props: React.ComponentProps<typeof actual.ImageIcon>) => {
      pictureDrawn()
      return <actual.ImageIcon {...props} />
    },
  }
})

import { island } from "@/engine/island"
import { startKeymap } from "@/engine/keymap"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { songDesignOf } from "@/lib/song-style"
import { sendSong } from "@/search/actions"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { answer, BOOKS, GRACE, GRACE_HIT, verse } from "@/search/fixtures"
import { search, TYPE_MS } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { pass } from "@/test/clock"
import { doubleClick } from "@/test/keys"
import type { MediaItem, Presentation, Song, Verse } from "@/types"
import { BiblePicker } from "./bible-picker"
import { Finder } from "./finder"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(() => {
  vi.useFakeTimers()
  search.reset()
  island.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  fuzzy.mockReset()
  fuzzy.mockResolvedValue([])
  useBibleStore.setState({ activeTranslationId: 1, selectedVerse: null })
  useScheduleStore.setState({ items: [] })
  useSongStore.setState({ selectedSong: null, familySibling: null })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Finder />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => {})
}

/** Radix moves focus on close from a timer. */
const afterClose = () => pass(0)

async function open(query = "") {
  await act(async () => search.openFinder({ query }))
  await settle()
}

const field = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!
const options = () => [...document.querySelectorAll('[role="option"]')]
const picked = () => document.querySelector('[role="option"][aria-selected="true"]')

async function type(text: string) {
  const input = field()
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    set.call(input, text)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await pass(TYPE_MS)
  await settle()
}

async function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? field()
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    )
  })
  await settle()
}

/** Type and press Enter before the pause that starts the lookup. */
async function typeAndEnter(text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    set.call(field(), text)
    field().dispatchEvent(new Event("input", { bubbles: true }))
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    )
  })
}

/** Holds each call `late` picks until the function this returns is called. */
function hold(late: (cmd: string, args: Record<string, unknown>) => boolean, reply = answer) {
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
    if (late(cmd, args)) await gate
    return reply(cmd, args)
  })
  return async () => {
    await act(async () => release())
    await settle()
  }
}

/** The library's answers, with one more hymn in it that no other test has read. */
const withHymn =
  (id: number): typeof answer =>
  async (cmd, args) => {
    if (cmd === "find_songs" && args?.query === String(id))
      return [{ ...GRACE_HIT, id, number: id, title: `Hymn ${id}` }]
    if (cmd === "get_song" && args?.id === id)
      return { ...GRACE, id, number: id, title: `Hymn ${id}` }
    return answer(cmd, args)
  }

describe("Finder", () => {
  it("swaps between Songs and All on the key that opened it, and the hint says which", async () => {
    await act(async () => search.openFinder({ scope: "songs" }))
    await settle()
    const hint = () => document.body.textContent ?? ""
    expect(hint()).toMatch(/Ctrl K\s*All/)
    await press("k", { code: "KeyK", ctrlKey: true })
    expect(search.get().scope).toBe("all")
    expect(hint()).toMatch(/Ctrl K\s*Songs/)
    await press("k", { code: "KeyK", metaKey: true })
    expect(search.get().scope).toBe("songs")
  })

  it("offers the Bible on an empty field and opens it on Enter", async () => {
    await open()
    expect(picked()?.textContent).toContain("Open the Bible")
    await press("Enter")
    expect(search.get().open).toBe("picker")
  })

  it("finds a hymn and sends it to Preview on Enter", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    await open()
    await type("amazing")
    expect(picked()?.textContent).toContain("Amazing Grace")
    expect(picked()?.textContent).toContain("No. 108 · SDA Hymnal · 4 verses")
    expect(document.body.textContent).toContain("Send song to Preview")
    await press("Enter")
    await settle()
    expect(cue).toHaveBeenCalledWith(
      expect.objectContaining({ id: GRACE.id }),
      0,
      expect.objectContaining({ only: undefined }),
    )
    expect(search.get().open).toBeNull()
  })

  it("adds with the command key, stays open and then offers to add again", async () => {
    await open("amazing")
    await press("Enter", { ctrlKey: true })
    await settle()
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(island.get().notice?.title).toBe("Added to the schedule")
    expect(search.get().open).toBe("finder")
    expect(picked()?.textContent).toContain("In schedule")
    expect(picked()?.textContent).toContain("Add again")
  })

  it("counts no verses for a song that is only a chorus", async () => {
    invoke.mockImplementation(async (cmd, args) =>
      cmd === "find_songs"
        ? [{ ...GRACE_HIT, id: 239, number: 239, title: "Gloria", verses: 0 }]
        : answer(cmd, args),
    )
    await open()
    await type("gloria")
    expect(picked()?.textContent).toContain("No. 239 · SDA Hymnal")
    expect(picked()?.textContent).not.toContain("verse")
  })

  it("opens a hymn's verses with Tab and sends the ticked ones together", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    await open("amazing")
    await press("Tab")
    expect(document.body.textContent).toContain("1 of 4 ticked")
    await press("ArrowDown")
    await press(" ")
    expect(document.body.textContent).toContain("2 of 4 ticked")
    expect(document.body.textContent).toContain("Send 2 verses to Preview")
    await press("Enter")
    await settle()
    expect(cue).toHaveBeenCalledWith(
      expect.objectContaining({ id: GRACE.id }),
      0,
      expect.objectContaining({ only: [0, 1] }),
    )
  })

  it("sends nothing and says so when the song was edited after its verses were ticked", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    await open("amazing")
    await press("Tab")
    await press("ArrowDown")
    await press(" ")
    const edited = { ...GRACE, sections: [...GRACE.sections] }
    edited.sections[1] = { ...edited.sections[1]!, text: "A new stanza" }
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
      cmd === "get_song" ? edited : answer(cmd, args),
    )
    await press("Enter")
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(island.get().notice?.title).toBe("That song changed. Open its verses again.")
    expect(search.get().open).toBe("finder")
  })

  it("ignores arrow keys while an IME composition is open", async () => {
    await open("amazing")
    await press("Tab")
    await press("ArrowDown", { isComposing: true })
    await press(" ", { isComposing: true })
    expect(document.body.textContent).toContain("1 of 4 ticked")
    await press("ArrowDown")
    await press(" ")
    expect(document.body.textContent).toContain("2 of 4 ticked")
  })

  describe("ticking a hymn's verses", () => {
    const all = () => document.querySelector<HTMLElement>('[role="checkbox"]')!
    const ticked = () => options().map((o) => o.getAttribute("aria-selected") === "true")
    /** The boxes with a tick drawn in them, Select all's first. */
    const drawn = () => [all(), ...options()].map((o) => o.querySelector("svg") !== null)
    const send = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        /to Preview|Tick a verse/.test(b.textContent!),
      )!

    beforeEach(async () => {
      await open("amazing")
      await press("Tab")
    })

    it("ticks every verse from Select all, and none from it once all are", async () => {
      expect(all().getAttribute("aria-checked")).toBe("mixed")
      expect(drawn()).toEqual([false, ...ticked()])
      await act(async () => all().click())
      expect(ticked()).toEqual([true, true, true, true])
      expect(drawn()).toEqual([true, true, true, true, true])
      expect(all().getAttribute("aria-checked")).toBe("true")
      expect(send().textContent).toContain("Send 4 verses to Preview")
      await act(async () => all().click())
      expect(ticked()).toEqual([false, false, false, false])
      expect(drawn()).toEqual([false, false, false, false, false])
      expect(all().getAttribute("aria-checked")).toBe("false")
      await press("a")
      expect(ticked()).toEqual([false, false, false, false])
      await press("c", { ctrlKey: true })
      expect(ticked()).toEqual([false, false, false, false])
      await press("a", { ctrlKey: true })
      expect(ticked()).toEqual([true, true, true, true])
    })

    it("sends nothing with no verse ticked, and says to tick one", async () => {
      const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
      await press(" ")
      expect(ticked()).toEqual([false, false, false, false])
      expect(send().textContent).toContain("Tick a verse to send")
      expect(send().disabled).toBe(true)
      await press("Enter")
      expect(cue).not.toHaveBeenCalled()
      expect(search.get().open).toBe("finder")
    })

    it("goes to the last verse on End and the first on Home, and names the one it sends", async () => {
      const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
      await press(" ")
      await press("End")
      await press("ArrowDown")
      await press(" ")
      expect(ticked()).toEqual([false, false, false, true])
      expect(send().textContent).toContain("Send Verse 4 to Preview")
      await press(" ")
      await press("Home")
      await press("ArrowUp")
      await press(" ")
      expect(ticked()).toEqual([true, false, false, false])
      await press("Enter")
      expect(cue).toHaveBeenCalledWith(
        expect.objectContaining({ id: GRACE.id }),
        0,
        expect.objectContaining({ only: [0] }),
      )
    })
  })

  it("goes back from the verses to the results", async () => {
    await open("amazing")
    await press("Tab")
    await press("Backspace")
    expect(field().value).toBe("amazing")
    expect(picked()?.textContent).toContain("Amazing Grace")
  })

  it("puts a typed reference first and sends that verse", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    await open()
    await type("joh 3:16")
    expect(options()[0]?.textContent).toContain("John 3:16")
    await press("Enter")
    await settle()
    expect(cue).toHaveBeenCalledWith(expect.objectContaining({ verse: 16 }), "John 3:16")
  })

  it("marks a typed reference and sends it on Enter while the hymn lookup is held", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "find_songs") await gate
      return answer(cmd, args)
    })
    await open()
    await type("joh 3:16")
    expect(search.get().loading).toBe(true)
    expect(picked()?.textContent).toContain("John 3:16")
    const sendButton = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Send"),
    )!
    expect(sendButton.textContent).toContain("Send John 3:16 to Preview")
    expect(sendButton.disabled).toBe(false)
    await press("Enter")
    expect(cue).toHaveBeenCalledTimes(1)
    expect(cue).toHaveBeenCalledWith(expect.objectContaining({ verse: 16 }), "John 3:16")
    expect(search.get().open).toBeNull()
    await act(async () => release())
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
  })

  it("sends a row the operator moved to at once while the hymn lookup is held", async () => {
    const media = vi.spyOn(scheduleActions, "cueMedia").mockImplementation(() => {})
    useMediaStore.setState({
      items: [{ id: "m", name: "Amazing sunrise", kind: "image" }] as MediaItem[],
    })
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "find_songs") await gate
      return answer(cmd, args)
    })
    try {
      await open()
      await type("amazing")
      expect(search.get().loading).toBe(true)
      await press("ArrowDown")
      expect(picked()?.textContent).toContain("Amazing sunrise")
      await press("Enter")
      expect(media).toHaveBeenCalledTimes(1)
      expect(search.get().open).toBeNull()
    } finally {
      await act(async () => release())
      await settle()
      useMediaStore.setState({ items: [] })
    }
    expect(media).toHaveBeenCalledTimes(1)
  })

  it("draws only the row the cursor leaves and the one it lands on when an arrow moves it", async () => {
    const media = vi.spyOn(scheduleActions, "cueMedia").mockImplementation(() => {})
    useMediaStore.setState({
      items: Array.from({ length: 60 }, (_, i) => ({
        id: `m${i}`,
        name: `Picture ${i}`,
        kind: "image",
      })) as MediaItem[],
    })
    try {
      await act(async () => search.openFinder({ scope: "media" }))
      await settle()
      expect(options()).toHaveLength(60)
      pictureDrawn.mockClear()
      await press("ArrowDown")
      expect(picked()?.textContent).toContain("Picture 1")
      expect(pictureDrawn).toHaveBeenCalledTimes(2)

      // A row that wasn't drawn again still picks and sends itself.
      act(() => (options()[40] as HTMLElement).click())
      expect(picked()?.textContent).toContain("Picture 40")
      await act(async () => doubleClick(options()[50]!))
      expect(media).toHaveBeenCalledWith(expect.objectContaining({ id: "m50" }))
      expect(search.get().open).toBeNull()
    } finally {
      useMediaStore.setState({ items: [] })
    }
  })

  it("keeps the rows still between the two presses of a double click", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {})
    await open()
    await type("amazing love")
    vi.useFakeTimers()
    try {
      const row = options()[1] as HTMLElement
      act(() => void row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })))
      expect(picked()).toBe(row)
      act(() => vi.advanceTimersByTime(490))
      expect(scrolled).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(20))
      expect(scrolled.mock.contexts).toEqual([row])
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the row the arrows move to in view", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {})
    await open()
    await type("amazing love")
    const before = picked()
    await press("ArrowDown")
    expect(picked()).not.toBe(before)
    expect(scrolled.mock.contexts).toEqual([picked()])
  })

  it("shows the Add key only on a row it can add", async () => {
    /** The labels in the footer's key hints. */
    const hints = () =>
      [...document.querySelectorAll("kbd")].map((k) =>
        k.parentElement!.textContent!.slice(k.textContent!.length).trim(),
      )
    await open()
    expect(picked()?.textContent).toContain("Open the Bible")
    expect(hints()).not.toContain("Add")
    await type("john 3")
    expect(picked()?.textContent).toContain("John 3")
    expect(hints()).not.toContain("Add")
    await press("Enter", { ctrlKey: true })
    expect(useScheduleStore.getState().items).toHaveLength(0)
    await type("john 3:16")
    expect(hints()).toContain("Add")
  })

  it("shows verse word hits while the meaning search is held, and keeps the cursor when it lands", async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "semantic_search") {
        await gate
        return {
          hits: [{ ...verse(1, 1, 1), verse_ref: "", verse_text: "meaning", similarity: 0.9 }],
          words_failed: false,
        }
      }
      return answer(cmd, args)
    })
    await act(async () => search.openFinder({ scope: "bible", query: "god so love" }))
    await settle()
    expect(search.get().loading).toBe(true)
    expect(options()[0]?.textContent).toContain("John 3:16")
    expect(picked()?.textContent).toContain("John 3:16")
    await act(async () => release())
    await settle()
    expect(search.get().loading).toBe(false)
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining("John 3:16"),
      expect.stringContaining("Genesis 1:1"),
      expect.stringContaining("Open the Bible"),
    ])
    expect(picked()?.textContent).toContain("John 3:16")
  })

  it("finds verse words and opens one in the Bible picker with Tab", async () => {
    await open()
    await type("god so love")
    expect(picked()?.textContent).toContain("John 3:16")
    await press("Tab")
    expect(search.get()).toMatchObject({ open: "picker", reference: "John 3:16" })
  })

  it("lists all media in the Media scope", async () => {
    useMediaStore.setState({
      items: [
        { id: "a", name: "Welcome loop", kind: "video" },
        { id: "b", name: "Offering", kind: "image" },
      ] as MediaItem[],
    })
    await open()
    const media = [...document.querySelectorAll('[role="radio"]')].find(
      (b) => b.textContent === "Media",
    )!
    await act(async () => (media as HTMLElement).click())
    await settle()
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining("Welcome loop"),
      expect.stringContaining("Offering"),
    ])
    expect(document.body.textContent).toContain("2 items")
  })

  it("waits for the answer to the text just typed before Enter sends", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    const SONG_235: Song = { ...GRACE, id: 235, number: 235, title: "Hymn 235" }
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "find_songs" && args.query === "235") {
        await gate
        return [{ ...GRACE_HIT, id: 235, number: 235, title: "Hymn 235" }]
      }
      if (cmd === "get_song" && args.id === 235) return SONG_235
      return answer(cmd, args)
    })
    await open()
    await type("amazing")
    expect(picked()?.textContent).toContain("Amazing Grace")
    await typeAndEnter("235")
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(picked()?.textContent ?? "").not.toContain("Amazing Grace")
    await act(async () => release())
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(cue).toHaveBeenCalledWith(expect.objectContaining({ id: 235 }), 0, expect.anything())
    expect(search.get().open).toBeNull()
  })

  it("marks no row and keeps the send button off until the rows answer the text", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    const media = vi.spyOn(scheduleActions, "cueMedia").mockImplementation(() => {})
    useMediaStore.setState({
      items: [{ id: "m", name: "Amazing sunrise", kind: "image" }] as MediaItem[],
    })
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "find_songs") await gate
      return answer(cmd, args)
    })
    await open()
    await type("amazing")
    const sendButton = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Send"))
    // Only the image is listed while the hymn lookup is held.
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining("Amazing sunrise"),
    ])
    expect(picked()).toBeNull()
    expect(field().getAttribute("aria-activedescendant")).toBeNull()
    expect(sendButton()?.disabled ?? true).toBe(true)
    await act(async () => release())
    await settle()
    expect(picked()?.textContent).toContain("Amazing Grace")
    await act(async () => sendButton()!.click())
    await settle()
    expect(cue).toHaveBeenCalledWith(
      expect.objectContaining({ id: GRACE.id }),
      0,
      expect.anything(),
    )
    expect(media).not.toHaveBeenCalled()
  })

  it("keeps focus in the field when a scope is clicked", async () => {
    await open()
    const songs = [...document.querySelectorAll('[role="radio"]')].find(
      (b) => b.textContent === "Songs",
    )!
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
    songs.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
  })

  it("holds only options in the results list, each read as one name", async () => {
    await open()
    await type("amazing")
    const list = document.getElementById("finder-list")!
    expect([...list.children].map((c) => c.getAttribute("role"))).toEqual(
      expect.arrayContaining(["option"]),
    )
    expect([...list.children].every((c) => c.getAttribute("role") === "option")).toBe(true)
    const buttons = [...picked()!.querySelectorAll("button")]
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons.every((b) => b.getAttribute("aria-hidden") === "true")).toBe(true)
    await type("zzzz")
    expect(list.querySelector("p")).toBeNull()
    expect(document.body.textContent).toContain("Nothing found for “zzzz”")
  })
  it("drops a waiting Enter once the finder closes, even if it opens on the same text", async () => {
    // A verse goes out with no second load, so only the Enter's own check can stop it.
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "search_verses") await gate
      return answer(cmd, args)
    })
    await open()
    await typeAndEnter("god so love")
    // Esc, then Ctrl+K again with the same text, while the verses still load.
    await act(async () => search.close())
    await open("god so love")
    await act(async () => release())
    await settle()
    expect(search.get().verses).toHaveLength(1)
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().open).toBe("finder")
  })

  it("sends the deck with exactly the typed name on Enter, not a song that only holds the words", async () => {
    const song = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    const cue = vi.spyOn(scheduleActions, "cuePresentation").mockImplementation(() => {})
    const deck = { id: "d", title: "Amaz", slides: [] } as unknown as Presentation
    usePresentationStore.setState({ items: [deck] })
    try {
      await open()
      await type("amaz")
      expect(options()[0].textContent).toContain("Slides")
      expect(options()[1].textContent).toContain("Amazing Grace")
      await press("Enter")
      expect(cue).toHaveBeenCalledTimes(1)
      // The same when Enter comes before the answer.
      await open("")
      await typeAndEnter("amaz")
      await settle()
      expect(cue).toHaveBeenCalledTimes(2)
      expect(song).not.toHaveBeenCalled()
    } finally {
      usePresentationStore.setState({ items: [] })
    }
  })

  it.each([
    ["a verse", "all", "god so love", "cueVerse"],
    ["a quote", "bible", "he gave up his only son", "cueVerse"],
    ["a hymn number", "all", "243", "cueSong"],
    ["a song title", "all", "amazing", "cueSong"],
    ["a deck", "all", "harvest", "cuePresentation"],
    ["a picture", "all", "sunrise", "cueMedia"],
  ] as const)(
    "drops a waiting Enter for %s once the text changes, even if it changes back",
    async (_, scope, text, cue) => {
      const cues = ["cueVerse", "cueSong", "cuePresentation", "cueMedia"] as const
      for (const c of cues) vi.spyOn(scheduleActions, c).mockImplementation(() => {})
      const sent = () => cues.flatMap((c) => vi.mocked(scheduleActions[c]).mock.calls.map(() => c))
      const deck = { id: "d", title: "Harvest", slides: [] } as unknown as Presentation
      usePresentationStore.setState({ items: [deck] })
      useMediaStore.setState({
        items: [{ id: "m", name: "Sunrise", kind: "image" }] as MediaItem[],
      })
      const quote = { ...verse(43, 3, 16), verse_ref: "", verse_text: "gave", similarity: 0.9 }
      const release = hold(
        (cmd) => ["find_songs", "search_verses", "semantic_search"].includes(cmd),
        async (cmd, args) =>
          cmd === "semantic_search"
            ? { hits: [quote], words_failed: false }
            : withHymn(243)(cmd, args),
      )
      try {
        await act(async () => search.openFinder({ scope }))
        await settle()
        await typeAndEnter(text)
        await type("psalm")
        await type(text)
        await release()
        expect(sent()).toEqual([])
        expect(search.get().open).toBe("finder")
        // The same row is there, and a new Enter sends it.
        await press("Enter")
        expect(sent()).toEqual([cue])
      } finally {
        usePresentationStore.setState({ items: [] })
        useMediaStore.setState({ items: [] })
      }
    },
  )

  it.each([
    ["a typed verse", "john 18:3", 0],
    ["a hymn", "238", 238],
  ])("adds nothing for %s that loads after the finder closed", async (_, text, id) => {
    const release = hold(
      (cmd, args) =>
        (cmd === "get_chapter" && args.chapter === 18) || (cmd === "get_song" && args.id === id),
      withHymn(id),
    )
    await open(text)
    await press("Enter", { ctrlKey: true })
    await act(async () => search.close())
    await release()
    expect(useScheduleStore.getState().items).toEqual([])
    expect(useSongStore.getState().selectedSong).toBeNull()
    expect(island.get().notice).toBeNull()
  })

  it.each([
    ["Enter", "going back to the results", 239],
    ["Enter", "closing", 240],
    ["Ctrl+Enter", "going back to the results", 241],
    ["Ctrl+Enter", "closing", 242],
  ])("drops a slow %s in a hymn's verses after %s", async (key, leaving, id) => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    let shown = false
    const release = hold((cmd) => shown && cmd === "get_song", withHymn(id))
    await open(String(id))
    await press("Tab")
    expect(document.body.textContent).toContain("1 of 4 ticked")
    // The verses are in. Only the fresh copy the key asks for is slow.
    shown = true
    const asked = invoke.mock.calls.length
    await press("Enter", { ctrlKey: key === "Ctrl+Enter" })
    expect(invoke.mock.calls.slice(asked).map(([cmd]) => cmd)).toContain("get_song")
    if (leaving === "closing") await act(async () => search.close())
    else await press("Backspace")
    await release()
    expect(cue).not.toHaveBeenCalled()
    expect(useScheduleStore.getState().items).toEqual([])
    expect(island.get().notice).toBeNull()
    expect(search.get().open).toBe(leaving === "closing" ? null : "finder")
  })

  it("drops a song send whose hymn loads after the finder closed", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "find_songs" && args.query === "236")
        return [{ ...GRACE_HIT, id: 236, number: 236, title: "Hymn 236" }]
      if (cmd === "get_song" && args.id === 236) {
        await gate
        return { ...GRACE, id: 236, number: 236 }
      }
      return answer(cmd, args)
    })
    await open("236")
    await press("Enter")
    expect(search.get().open).toBe("finder")
    await act(async () => search.close())
    await act(async () => release())
    await settle()
    expect(cue).not.toHaveBeenCalled()
    // The stale load leaves the Songs tab alone too.
    expect(useSongStore.getState().selectedSong).toBeNull()
  })

  it("drops a typed verse whose chapter loads after the text changed", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "get_chapter" && args.chapter === 17) await gate
      return answer(cmd, args)
    })
    await open("john 17:3")
    await press("Enter")
    await type("john 17:32")
    await act(async () => release())
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().open).toBe("finder")
  })

  it("drops a slow hymn Enter once Tab opens its verses", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let loads = 0
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "find_songs" && args.query === "237")
        return [{ ...GRACE_HIT, id: 237, number: 237, title: "Hymn 237" }]
      if (cmd === "get_song" && args.id === 237) {
        // Only the Enter's load is slow. The verses view loads at once.
        if (loads++ === 0) await gate
        return { ...GRACE, id: 237, number: 237, title: "Hymn 237" }
      }
      return answer(cmd, args)
    })
    await open("237")
    await press("Enter")
    await press("Tab")
    expect(document.body.textContent).toContain("1 of 4 ticked")
    await act(async () => release())
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().open).toBe("finder")
    expect(document.body.textContent).toContain("1 of 4 ticked")
    expect(useSongStore.getState().selectedSong).toBeNull()
  })

  it("puts the sent hymn in the Songs tab once the send goes", async () => {
    vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    await open("amazing")
    await press("Enter")
    await settle()
    expect(useSongStore.getState().selectedSong?.id).toBe(GRACE.id)
  })

  it("hides the old Bible's answer and drops a waiting Enter when the Bible changes", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "search_verses" && args.translationId === 1) {
        await gate
        return answer(cmd, args)
      }
      if (cmd === "search_verses" && args.translationId === 2) {
        const [hit] = (await answer(cmd, args)) as Verse[]
        return [{ ...hit!, translation_id: 2, text: "In the new Bible" }]
      }
      return answer(cmd, args)
    })
    await open()
    await typeAndEnter("god so love")
    // Settings or a spoken command switches the Bible while Enter waits.
    await act(async () => useBibleStore.setState({ activeTranslationId: 2 }))
    await settle()
    await act(async () => release())
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().verses.map((v) => v.translation_id)).toEqual([2])
    expect(picked()?.textContent).toContain("In the new Bible")
  })

  it("forgets the row moved to in the old Bible, so Enter waits for the new Bible's answer", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "search_verses" && args.translationId === 2) {
        await gate
        const [hit] = (await answer(cmd, args)) as Verse[]
        return [{ ...hit!, translation_id: 2, text: "In the new Bible" }]
      }
      return answer(cmd, args)
    })
    await act(async () => search.openFinder({ scope: "bible", query: "god so love" }))
    await settle()
    await press("ArrowDown")
    expect(picked()?.textContent).toContain("Open the Bible")
    await act(async () => useBibleStore.setState({ activeTranslationId: 2 }))
    await settle()
    expect(picked()).toBeNull()
    await press("Enter")
    expect(search.get().open).toBe("finder")
    await act(async () => release())
    await settle()
    expect(cue).toHaveBeenCalledTimes(1)
    expect(cue.mock.calls[0]![0]).toMatchObject({ translation_id: 2, text: "In the new Bible" })
  })

  it("shows no verse from the Bible in use before a switch", async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "search_verses" && args.translationId === 2) await gate
      return answer(cmd, args)
    })
    await open("god so love")
    expect(picked()?.textContent).toContain("John 3:16")
    await act(async () => useBibleStore.setState({ activeTranslationId: 2 }))
    await settle()
    expect(options().some((o) => o.textContent?.includes("John 3:16"))).toBe(false)
    await act(async () => release())
    await settle()
  })

  describe("focus on close", () => {
    let outside: HTMLInputElement
    beforeEach(() => {
      outside = document.createElement("input")
      document.body.appendChild(outside)
      outside.focus()
    })
    afterEach(() => outside.remove())

    it("goes back to the field that had it when Esc closes the finder", async () => {
      await open("amazing")
      expect(document.activeElement).toBe(field())
      await press("Escape")
      await afterClose()
      expect(search.get().open).toBeNull()
      expect(document.activeElement).toBe(outside)
    })

    it("stays with the picker when the finder hands over, and goes back when it closes", async () => {
      const other = document.createElement("div")
      document.body.appendChild(other)
      const pickerRoot = createRoot(other)
      act(() => pickerRoot.render(<BiblePicker />))
      try {
        await open()
        await press("Enter")
        await settle()
        await afterClose()
        expect(search.get().open).toBe("picker")
        const reference = document.querySelector('[aria-label="Reference"]')
        expect(document.activeElement).toBe(reference)
        await press("Escape")
        await afterClose()
        expect(search.get().open).toBeNull()
        expect(document.activeElement).toBe(outside)
      } finally {
        act(() => pickerRoot.unmount())
        other.remove()
      }
    })

    it("does not go back to a field that is no longer shown", async () => {
      outside.checkVisibility = () => false
      await open("amazing")
      await press("Escape")
      await afterClose()
      expect(document.activeElement).not.toBe(outside)
    })
  })

  it("stays open and says so when Enter names a verse the chapter lacks", async () => {
    const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
    await open()
    await type("john 3:99")
    expect(options()[0]?.textContent).toContain("John 3:99")
    await press("Enter")
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().open).toBe("finder")
    expect(island.get().notice?.title).toBe("John 3:99 isn't in this Bible")
  })

  it("sends nothing for a range that runs past the chapter", async () => {
    const cue = vi.spyOn(scheduleActions, "cuePassage").mockImplementation(() => {})
    await open()
    await type("John 3:16-999")
    await press("Enter")
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(search.get().open).toBe("finder")
  })

  it("offers no reference for chapter 0 or verse 0", async () => {
    await open()
    await type("john 3:0")
    expect(options().some((o) => o.textContent?.includes("John 3:0"))).toBe(false)
    await type("john 0")
    expect(options().some((o) => o.textContent?.includes("John 0"))).toBe(false)
  })

  it("offers no reference for a chapter the book does not have", async () => {
    usePresentationStore.setState({
      items: [{ id: "d", title: "John 25 notes", slides: [] }] as unknown as Presentation[],
    })
    try {
      await open()
      await type("john 25")
      expect(options().some((o) => o.textContent?.includes("John 25 ·"))).toBe(false)
      expect(options()[0]?.textContent).toContain("John 25 notes")
      expect(picked()?.textContent).toContain("John 25 notes")
    } finally {
      usePresentationStore.setState({ items: [] })
    }
  })

  it("does not send the row when its Add or Verses button is double-clicked", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    await open("amazing")
    for (const name of ["Add", "Verses"]) {
      const pill = [...picked()!.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(name),
      )!
      await act(async () => {
        pill.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }))
      })
      await settle()
    }
    expect(cue).not.toHaveBeenCalled()
  })

  it("adds the hymn with the command key from its verses and stays open", async () => {
    const cue = vi.spyOn(scheduleActions, "cueSong").mockImplementation(() => {})
    await open("amazing")
    await press("Tab")
    expect(document.body.textContent).toContain("1 of 4 ticked")
    await press("Enter", { ctrlKey: true })
    await settle()
    expect(cue).not.toHaveBeenCalled()
    expect(useScheduleStore.getState().items).toHaveLength(1)
    expect(search.get().open).toBe("finder")
  })

  it("opens a verse hit in the Bible picker by the active Bible's book name", async () => {
    const was = useBibleStore.getState().activeTranslationId
    // Translation 6 calls John "Juan". The hit still carries the English name.
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
      cmd === "list_books" && args.translationId === 6
        ? BOOKS.map((b) => ({
            ...b,
            translation_id: 6,
            name: b.book_number === 43 ? "Juan" : b.name,
          }))
        : answer(cmd, args),
    )
    useBibleStore.setState({ activeTranslationId: 6 })
    try {
      await open()
      await type("god so love")
      expect(picked()?.textContent).toContain("3:16")
      await press("Tab")
      expect(search.get()).toMatchObject({ open: "picker", reference: "Juan 3:16" })
    } finally {
      useBibleStore.setState({ activeTranslationId: was })
    }
  })
  describe("a misspelt line in the Bible scope", () => {
    const LINE = "lord is my shepard"
    /** Meaning finds only weak hits, so the fuzzy match runs. It waits for `release`. */
    let release: () => void
    beforeEach(() => {
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
        cmd === "semantic_search"
          ? {
              hits: [2, 3].map((n) => ({
                ...verse(1, 1, n),
                verse_ref: "",
                verse_text: `weak ${n}`,
                similarity: 0.6,
              })),
              words_failed: false,
            }
          : answer(cmd, args),
      )
      const gate = new Promise<void>((r) => (release = r))
      fuzzy.mockImplementation(async () => {
        await gate
        return [{ ...verse(43, 3, 16), verse_ref: "", verse_text: "fuzzy", similarity: 0.5 }]
      })
    })

    it("sends the shown row on Enter while the fuzzy match still runs", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      await act(async () => search.openFinder({ scope: "bible", query: LINE }))
      await settle()
      expect(search.get().loading).toBe(true)
      expect(picked()?.textContent).toContain("Genesis 1:2")
      expect(document.body.textContent).toContain("Send Genesis 1:2 to Preview")
      await press("Enter")
      expect(cue).toHaveBeenCalledTimes(1)
      expect(cue).toHaveBeenCalledWith(
        expect.objectContaining({ book_number: 1, chapter: 1, verse: 2 }),
        "Genesis 1:2",
      )
      expect(search.get().open).toBeNull()
      await act(async () => release())
      await settle()
      expect(cue).toHaveBeenCalledTimes(1)
    })

    it("sends the first answer's top row when Enter comes before it, not a later fuzzy hit", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      await act(async () => search.openFinder({ scope: "bible" }))
      await settle()
      // Type and press Enter before the pause that starts the lookup.
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      await act(async () => {
        set.call(field(), LINE)
        field().dispatchEvent(new Event("input", { bubbles: true }))
        field().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        )
      })
      await settle()
      expect(cue).toHaveBeenCalledWith(
        expect.objectContaining({ book_number: 1, chapter: 1, verse: 2 }),
        "Genesis 1:2",
      )
      await act(async () => release())
      await settle()
      expect(cue).toHaveBeenCalledTimes(1)
    })

    it("keeps the cursor on the row the operator moved to when fuzzy hits land above it", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      await act(async () => search.openFinder({ scope: "bible", query: LINE }))
      await settle()
      await press("ArrowDown")
      expect(picked()?.textContent).toContain("Genesis 1:3")
      await act(async () => release())
      await settle()
      expect(search.get().loading).toBe(false)
      expect(options()[0]?.textContent).toContain("John 3:16")
      expect(picked()?.textContent).toContain("Genesis 1:3")
      await press("Enter")
      expect(cue).toHaveBeenCalledWith(expect.objectContaining({ verse: 3 }), "Genesis 1:3")
    })

    it("keeps the first answer's top row highlighted when fuzzy hits land above it", async () => {
      await act(async () => search.openFinder({ scope: "bible", query: LINE }))
      await settle()
      expect(picked()?.textContent).toContain("Genesis 1:2")
      await act(async () => release())
      await settle()
      expect(options()[0]?.textContent).toContain("John 3:16")
      expect(picked()?.textContent).toContain("Genesis 1:2")
    })

    describe("when meaning finds nothing, so only the picker shows at first", () => {
      beforeEach(() => {
        const base = invoke.getMockImplementation()!
        invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
          cmd === "semantic_search" ? { hits: [], words_failed: false } : base(cmd, args),
        )
      })

      async function onlyPicker() {
        await act(async () => search.openFinder({ scope: "bible", query: LINE }))
        await settle()
        expect(search.get().loading).toBe(true)
        expect(options()).toHaveLength(1)
      }

      it("marks no row while only the fuzzy match can find the verse", async () => {
        await onlyPicker()
        expect(picked()).toBeNull()
        const send = [...document.querySelectorAll("button")].find((b) =>
          b.textContent?.startsWith("Send"),
        )
        expect(send?.disabled).toBe(true)
        await act(async () => release())
        await settle()
        expect(picked()?.textContent).toContain("John 3:16")
      })

      it("sends the fuzzy verse on Enter once it lands", async () => {
        const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
        await onlyPicker()
        await press("Enter")
        expect(search.get().open).toBe("finder")
        expect(cue).not.toHaveBeenCalled()
        await act(async () => release())
        await settle()
        expect(cue).toHaveBeenCalledTimes(1)
        expect(cue).toHaveBeenCalledWith(
          expect.objectContaining({ book_number: 43, chapter: 3, verse: 16 }),
          "John 3:16",
        )
      })

      it("adds the fuzzy verse on Ctrl+Enter once it lands", async () => {
        await onlyPicker()
        await press("Enter", { ctrlKey: true })
        expect(useScheduleStore.getState().items).toHaveLength(0)
        await act(async () => release())
        await settle()
        expect(useScheduleStore.getState().items).toHaveLength(1)
        expect(island.get().notice?.title).toBe("Added to the schedule")
        expect(search.get().open).toBe("finder")
      })

      it("opens the picker when the operator moved to it", async () => {
        await onlyPicker()
        await press("ArrowDown")
        await press("Enter")
        expect(search.get().open).toBe("picker")
        await act(async () => release())
        await settle()
        expect(search.get().open).toBe("picker")
      })
    })
  })

  describe("after a Bible switch, while the new Bible's books load", () => {
    /** Translation `id` calls John "Juan", and its books wait for `release`. */
    let release: () => void
    function slowBooks(id: number) {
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
    }
    afterEach(async () => {
      release()
      await settle()
      useBibleStore.setState({ activeTranslationId: 1 })
    })

    it("opens with the keys on no button of a notice, then in the field", async () => {
      const pressedIt = vi.fn()
      island.notify({
        tone: "warn",
        title: "Listening on this computer is slow",
        action: { label: "Timer only", run: pressedIt },
      })
      slowBooks(21)
      useBibleStore.setState({ activeTranslationId: 21 })
      await act(async () => search.openFinder())
      const dialog = document.querySelector('[role="dialog"]')!
      expect(dialog.textContent).toContain("Timer only")
      expect(field()).toBeNull()
      expect(document.activeElement).toBe(dialog)
      await act(async () => release())
      await settle()
      expect(document.activeElement).toBe(field())
      expect(pressedIt).not.toHaveBeenCalled()
    })

    it("opens a verse hit in the picker by its place, in the new Bible's names", async () => {
      slowBooks(11)
      await open()
      await act(async () => useBibleStore.setState({ activeTranslationId: 11 }))
      await type("god so love")
      expect(picked()?.textContent).toContain("3:16")
      await press("Tab")
      await act(async () => release())
      await settle()
      expect(search.get()).toMatchObject({ open: "picker", reference: "Juan 3:16" })
    })

    it("sends a reference typed in the new Bible's names on Enter once its books land", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      slowBooks(13)
      await act(async () => search.openFinder({ scope: "bible" }))
      await settle()
      await act(async () => useBibleStore.setState({ activeTranslationId: 13 }))
      await type("Juan 3:16")
      // No row reads the reference yet, so none is marked and Enter waits.
      expect(picked()).toBeNull()
      await press("Enter")
      expect(cue).not.toHaveBeenCalled()
      expect(search.get().open).toBe("finder")
      await act(async () => release())
      await settle()
      expect(cue).toHaveBeenCalledTimes(1)
      expect(cue).toHaveBeenCalledWith(
        expect.objectContaining({ book_number: 43, chapter: 3, verse: 16 }),
        expect.any(String),
      )
      expect(search.get().open).toBeNull()
    })

    it("sends the row the operator moved to, not the top one, once the books land", async () => {
      const cue = vi.spyOn(scheduleActions, "cueMedia").mockImplementation(() => {})
      const pictures = ["one", "two"].map((id) => ({ id, name: `Easter 24 ${id}`, kind: "image" }))
      useMediaStore.setState({ items: pictures as MediaItem[] })
      try {
        slowBooks(15)
        await open()
        await act(async () => useBibleStore.setState({ activeTranslationId: 15 }))
        await type("easter 24")
        await press("ArrowDown")
        await press("ArrowDown")
        expect(options()[0]).not.toBe(picked())
        const moved = pictures.find((m) => picked()?.textContent?.includes(m.name))
        await press("Enter")
        expect(cue).not.toHaveBeenCalled()
        await act(async () => release())
        await settle()
        expect(cue).toHaveBeenCalledTimes(1)
        expect(cue).toHaveBeenCalledWith(moved)
      } finally {
        useMediaStore.setState({ items: [] })
      }
    })

    it("drops the old Bible's marked row, so Enter sends a reference typed in the new names", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      const deck = vi.spyOn(scheduleActions, "cuePresentation").mockImplementation(() => {})
      usePresentationStore.setState({
        items: [{ id: "d", title: "Juan 3:16 sermon", slides: [] }] as unknown as Presentation[],
      })
      try {
        slowBooks(14)
        await open()
        await type("John 3:16")
        expect(picked()?.textContent).toContain("John 3:16")
        await act(async () => useBibleStore.setState({ activeTranslationId: 14 }))
        await settle()
        await type("Juan 3:16")
        // The new names are still on the way, so no row is marked.
        expect(picked()).toBeNull()
        await press("Enter")
        expect(cue).not.toHaveBeenCalled()
        await act(async () => release())
        await settle()
        expect(deck).not.toHaveBeenCalled()
        expect(cue).toHaveBeenCalledTimes(1)
        expect(cue).toHaveBeenCalledWith(
          expect.objectContaining({ book_number: 43, chapter: 3, verse: 16 }),
          expect.any(String),
        )
      } finally {
        usePresentationStore.setState({ items: [] })
      }
    })

    it("drops a verse handed to the picker once the finder's text changes", async () => {
      slowBooks(16)
      await open()
      await act(async () => useBibleStore.setState({ activeTranslationId: 16 }))
      await type("god so love")
      await press("Tab")
      await type("amazing")
      await act(async () => release())
      await settle()
      expect(search.get()).toMatchObject({ open: "finder", query: "amazing" })
    })

    it("drops a verse handed to the picker once the finder's scope changes", async () => {
      slowBooks(19)
      await open()
      await act(async () => useBibleStore.setState({ activeTranslationId: 19 }))
      await type("god so love")
      await press("Tab")
      await act(async () => search.setScope("bible"))
      await act(async () => release())
      await settle()
      expect(search.get()).toMatchObject({ open: "finder", scope: "bible" })
    })

    it("drops a verse handed to the picker once Tab opens a hymn's verses", async () => {
      slowBooks(18)
      await open()
      await act(async () => useBibleStore.setState({ activeTranslationId: 18 }))
      await type("amazing love")
      expect(options().map((o) => o.textContent)).toEqual([
        expect.stringContaining("Amazing Grace"),
        expect.stringContaining("3:16"),
      ])
      await press("ArrowDown")
      await press("Tab")
      await press("ArrowUp")
      await press("Tab")
      expect(document.body.textContent).toContain("Grace line 1")
      await act(async () => release())
      await settle()
      expect(search.get().open).toBe("finder")
      expect(document.body.textContent).toContain("Grace line 1")
    })

    it("sends a reference once the names arrive, without waiting for the hymn lookup", async () => {
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      let releaseSongs = () => {}
      const songs = new Promise<void>((r) => (releaseSongs = r))
      slowBooks(17)
      const books = invoke.getMockImplementation()!
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "find_songs") await songs
        return books(cmd, args)
      })
      try {
        await open()
        await act(async () => useBibleStore.setState({ activeTranslationId: 17 }))
        await type("Juan 3:16")
        await press("Enter")
        expect(cue).not.toHaveBeenCalled()
        await act(async () => release())
        await settle()
        // The hymn lookup is still held.
        expect(cue).toHaveBeenCalledTimes(1)
        expect(cue).toHaveBeenCalledWith(
          expect.objectContaining({ book_number: 43, chapter: 3, verse: 16 }),
          expect.any(String),
        )
      } finally {
        await act(async () => releaseSongs())
      }
    })

    it("reads a typed reference only in the new Bible's book names", async () => {
      slowBooks(12)
      await open()
      await act(async () => useBibleStore.setState({ activeTranslationId: 12 }))
      await type("john 3:16")
      expect(options().some((o) => o.textContent?.includes("John 3:16"))).toBe(false)
      await act(async () => release())
      await settle()
      await type("juan 3:16")
      expect(picked()?.textContent).toContain("Juan 3:16")
    })
  })

  it("keeps the field shown and focused while a new Bible's books load, so Space types", async () => {
    const take = vi.spyOn(scheduleActions, "commitLive").mockImplementation(() => true)
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd === "list_books" && args.translationId === 7) await gate
      return answer(cmd, args)
    })
    const stop = startKeymap()
    try {
      await open("amazing")
      expect(document.activeElement).toBe(field())
      // A spoken "read in NIV" switches the Bible with the finder open.
      await act(async () => useBibleStore.setState({ activeTranslationId: 7 }))
      await settle()
      const shown = (el: Element | null): boolean =>
        !el || ((el as HTMLElement).style?.display !== "none" && shown(el.parentElement))
      // jsdom keeps focus on a hidden field. The webview drops it to the page.
      if (!shown(field())) field().blur()
      expect(shown(field())).toBe(true)
      expect(document.activeElement).toBe(field())
      await press(" ", { code: "Space" })
      expect(take).not.toHaveBeenCalled()
    } finally {
      await act(async () => release())
      await settle()
      stop()
    }
  })

  it("says nothing was found and clears the search", async () => {
    await open()
    await type("zzzz")
    const empty = document.querySelector('[data-slot="empty-state"]')!
    expect(empty.textContent).toContain("Nothing found for “zzzz”")
    expect(empty.textContent).toContain("Check the spelling or try another search.")
    expect(document.getElementById("finder-list")!.hidden).toBe(true)

    // Too short to look for by meaning, so clearing is the only way on.
    const buttons = [...empty.querySelectorAll("button")]
    expect(buttons.map((b) => [b.textContent, b.dataset.variant])).toEqual([
      ["Clear search", "default"],
    ])
    await act(async () => buttons[0].click())
    await settle()
    expect(search.get().query).toBe("")
    expect(document.querySelector('[data-slot="empty-state"]')).toBeNull()
    expect(document.activeElement).toBe(field())
  })

  it("says which scope it looked in when nothing was found there", async () => {
    await open()
    const songs = [...document.querySelectorAll('[role="radio"]')].find(
      (b) => b.textContent === "Songs",
    )!
    await act(async () => (songs as HTMLElement).click())
    await type("xyzzy")
    const empty = document.querySelector('[data-slot="empty-state"]')!
    expect(empty.textContent).toContain(
      "This looked in Songs only. Check the spelling, or look in All.",
    )
    const buttons = [...empty.querySelectorAll("button")]
    expect(buttons.map((b) => [b.textContent, b.dataset.variant])).toEqual([
      ["Look in All", "default"],
      ["Clear search", "secondary"],
    ])

    await act(async () => buttons[0].click())
    await settle()
    expect(search.get().scope).toBe("all")
    expect(search.get().query).toBe("xyzzy")
    expect(document.activeElement).toBe(field())
  })

  it("hands a paraphrase All found nothing for to the Bible, which looks by meaning", async () => {
    await open()
    await type("dont worry about tomorrow")
    const empty = document.querySelector('[data-slot="empty-state"]')!
    expect(empty.textContent).toContain(
      "All looks for these exact words. The Bible search also finds a verse by its meaning.",
    )
    const buttons = [...empty.querySelectorAll("button")]
    expect(buttons.map((b) => [b.textContent, b.dataset.variant])).toEqual([
      ["Look in the Bible", "default"],
      ["Clear search", "secondary"],
    ])

    await act(async () => buttons[0].click())
    await settle()
    expect(search.get().scope).toBe("bible")
    expect(search.get().query).toBe("dont worry about tomorrow")
    expect(invoke).toHaveBeenCalledWith(
      "semantic_search",
      expect.objectContaining({ query: "dont worry about tomorrow" }),
    )
    expect(document.activeElement).toBe(field())
  })

  it("offers no Bible search for a reference or a short word", async () => {
    await open()
    for (const text of ["zzz 9", "zzzz"]) {
      await type(text)
      const empty = document.querySelector('[data-slot="empty-state"]')!
      expect([...empty.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
        "Clear search",
      ])
    }
  })
})

describe("sending a song stanza with a song theme", () => {
  const base = BUILTIN_THEMES[1]
  const withDesign = (id: string, song: Partial<ReturnType<typeof songDesignOf>>) => {
    const theme = { ...base, id, song: { ...songDesignOf(base), ...song } }
    useBroadcastStore.setState({ themes: [theme], songThemeId: id })
  }
  let before: ReturnType<typeof useBroadcastStore.getState>
  beforeEach(() => {
    before = useBroadcastStore.getState()
    useSongStore.setState({ activeSectionIndex: null, hymnals: [] })
  })
  afterEach(() => {
    useBroadcastStore.setState({ themes: before.themes, songThemeId: before.songThemeId })
  })

  it("marks the title slide, which is what was cued", async () => {
    withDesign("song-title", { titleSlide: true })
    await act(async () => void (await sendSong(GRACE_HIT, [1])))
    expect(useSongStore.getState().activeSectionIndex).toBe(0)
  })

  it("marks the first slide of the picked stanza when the theme splits stanzas", async () => {
    withDesign("song-split", { titleSlide: false, linesPerSlide: 1 })
    await act(async () => void (await sendSong(GRACE_HIT, [1])))
    // Stanza 1 has two lines, so it takes slides 2 and 3 after stanza 0's 0 and 1.
    expect(useSongStore.getState().activeSectionIndex).toBe(2)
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

    it("says it could not read the chapter, not that the verse is missing", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(211)
      const cue = vi.spyOn(scheduleActions, "cueVerse").mockImplementation(() => {})
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "get_chapter") throw new Error("database is locked")
        return answer(cmd, args)
      })
      await open()
      await type("john 3:16")
      await press("Enter")
      await settle()
      expect(cue).not.toHaveBeenCalled()
      expect(island.get().notice?.title).toBe("Hark couldn't read BROKE. Try again.")
    })

    describe("a search that throws", () => {
      const broken = (cmds: string[], down = { on: true }) =>
        invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
          if (down.on && cmds.includes(cmd)) throw new Error("database is locked")
          return answer(cmd, args)
        })
      const again = () =>
        [...document.querySelectorAll("button")].find((b) =>
          /Try again|Trying/.test(b.textContent ?? ""),
        )!

      it("says it could not search instead of nothing found, for songs and verses", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        for (const cmd of ["find_songs", "search_verses"]) {
          broken([cmd])
          search.reset()
          await open()
          await type("amazing love")
          expect(document.body.textContent).toContain("Hark couldn't search. Try again.")
          expect(document.body.textContent).not.toContain("Nothing found")
          expect(document.body.textContent).not.toContain("Check the spelling")
        }
      })

      it("clears the message once a search works, and Try again runs the same search", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const down = { on: true }
        broken(["find_songs"], down)
        await open()
        await type("amazing")
        expect(document.body.textContent).toContain("Hark couldn't search. Try again.")
        down.on = false
        await act(async () => again().click())
        await settle()
        expect(document.body.textContent).not.toContain("Hark couldn't search")
        expect(options().some((o) => o.textContent?.includes("Amazing Grace"))).toBe(true)
      })

      it("shows Trying while the second try is out, and keeps the failure when it fails again", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        broken(["find_songs"])
        await open()
        await type("amazing")
        let fail: (e: Error) => void = () => {}
        invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) =>
          cmd === "find_songs" ? new Promise((_, no) => (fail = no)) : answer(cmd, args),
        )
        await act(async () => again().click())
        expect(again().textContent).toBe("Trying…")
        expect((again() as HTMLButtonElement).disabled).toBe(true)
        await act(async () => fail(new Error("still locked")))
        await settle()
        expect(document.body.textContent).toContain("Hark couldn't search. Try again.")
        expect(again().textContent).toBe("Try again")
        expect((again() as HTMLButtonElement).disabled).toBe(false)
      })

      it("says it could not search when the meaning and fuzzy lookups both throw", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        broken(["semantic_search"])
        fuzzy.mockRejectedValue(new Error("worker died"))
        await open()
        const bible = [...document.querySelectorAll('[role="radio"]')].find(
          (b) => b.textContent === "Bible",
        )!
        await act(async () => (bible as HTMLElement).click())
        await type("zzzzq wwwwq")
        await act(async () => void (await search.settle()))
        await settle()
        expect(document.body.textContent).toContain("Hark couldn't search. Try again.")
        expect(document.body.textContent).not.toContain("Nothing found")
      })
    })

    it("says it could not read the book names and offers to try again", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      bible(212)
      let down = true
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "list_books" && down) throw new Error("database is locked")
        return answer(cmd, args)
      })
      await open()
      expect(document.body.textContent).toContain("Hark couldn't read the book names for BROKE")
      down = false
      const again = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Try again"),
      )!
      await act(async () => again.click())
      await settle()
      expect(document.body.textContent).not.toContain("Hark couldn't read")
    })

    it("says it could not read a song, not that it has no verses, and Try again opens it", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      let down = true
      invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === "find_songs" && args.query === "238")
          return [{ ...GRACE_HIT, id: 238, number: 238, title: "Hymn 238" }]
        if (cmd === "get_song" && args.id === 238) {
          if (down) throw new Error("database is locked")
          return { ...GRACE, id: 238, number: 238, title: "Hymn 238" }
        }
        return answer(cmd, args)
      })
      const again = () =>
        [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again")!
      await open("238")
      await press("Tab")
      expect(document.body.textContent).toContain("Hark couldn't read Hymn 238. Try again.")
      expect(document.body.textContent).not.toContain("no verses")

      await act(async () => again().click())
      await settle()
      expect(document.body.textContent).toContain("Hark couldn't read Hymn 238. Try again.")

      down = false
      await act(async () => again().click())
      await settle()
      expect(document.body.textContent).toContain("1 of 4 ticked")
      expect(document.body.textContent).not.toContain("couldn't read")
    })

    it("leaves an Enter that commits an IME composition alone", async () => {
      await open()
      await press("Enter", { isComposing: true })
      expect(search.get().open).toBe("finder")
    })
  })
})
