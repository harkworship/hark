// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@/lib/context-search", () => ({ searchContextWithFuse: vi.fn(async () => []) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { SchedulePanel } from "@/components/panels/schedule-panel"
import { startKeymap } from "@/engine/keymap"
import { answer } from "@/search/fixtures"
import { library } from "@/search/library"
import { search, TYPE_MS } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { pass } from "@/test/clock"
import { press } from "@/test/keys"
import { BiblePicker } from "./bible-picker"
import { Finder } from "./finder"
import { LibraryWindow } from "./library-window"
import { SearchPiece } from "./search-piece"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stopKeys: () => void
const take = vi.fn<() => boolean>(() => true)
const blank = vi.fn<() => void>()
const toggleBlank = useBroadcastStore.getState().toggleBlack

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  vi.useFakeTimers()
  search.reset()
  library.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  take.mockClear()
  blank.mockClear()
  vi.spyOn(scheduleActions, "commitLive").mockImplementation(take)
  useBroadcastStore.setState({ toggleBlack: blank, isDesignerOpen: false })
  useBibleStore.setState({ activeTranslationId: 1, selectedVerse: null })
  useScheduleStore.setState({ items: [] })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  stopKeys = startKeymap()
  await act(async () =>
    root.render(
      <>
        <SearchPiece />
        <SchedulePanel />
        <Finder />
        <BiblePicker />
        <LibraryWindow />
      </>,
    ),
  )
  place(box(), 40)
  place(addItem(), 400)
})

afterEach(() => {
  act(() => root.unmount())
  stopKeys()
  host.remove()
  document.body.innerHTML = ""
  useBroadcastStore.setState({ toggleBlack: toggleBlank })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const box = () => host.querySelector<HTMLElement>('[data-slot="search-field"]')!
const addItem = () =>
  [...host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Add item")!
const field = () => document.querySelector<HTMLInputElement>('[aria-controls="finder-list"]')

/** jsdom lays nothing out, so say where a control sits. */
function place(el: HTMLElement, left: number) {
  el.getBoundingClientRect = () => new DOMRect(left, 600, 200, 44)
}

/**
 * What the webview does for a mouse press at a point: the dimmed layer over
 * the desk takes it, focus drops to the page, then the press is let go.
 */
async function pressAt(x: number, y = 620) {
  const over = document.querySelector('[data-slot="dialog-overlay"]')!
  const at = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }
  await act(async () => {
    over.dispatchEvent(new MouseEvent("pointerdown", at))
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
  await pass(0)
  await act(async () => over.dispatchEvent(new MouseEvent("click", at)))
  await pass(TYPE_MS)
}

/** Open a window, and give Radix the moment it takes to watch for presses outside. */
async function show(open: () => void) {
  await act(async () => open())
  await pass(TYPE_MS)
}

/** The next words typed go over the old ones in the finder, and none reach the room. */
function typesInFinder(words: string) {
  expect(search.get()).toMatchObject({ open: "finder", scope: "all", query: words })
  expect(document.activeElement).toBe(field())
  expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, words.length])
  press(document.activeElement!, " ")
  press(document.activeElement!, "b", { code: "KeyB" })
  expect(take).not.toHaveBeenCalled()
  expect(blank).not.toHaveBeenCalled()
}

describe("a press on the Search box behind a window", () => {
  it("keeps the finder open to type again when nothing was found", async () => {
    await show(() => search.openFinder({ query: "zzzz", scope: "songs" }))
    expect(document.body.textContent).toContain("Nothing found")
    await pressAt(100)
    typesInFinder("zzzz")
  })

  it("keeps the finder open on the second press of a double click", async () => {
    await show(() => box().click())
    await pressAt(100)
    typesInFinder("")
  })

  it("goes back from a song's verses to the words that found it", async () => {
    await show(() => search.openFinder({ query: "amazing" }))
    await act(async () => press(field()!, "Tab"))
    await pass(0)
    expect(document.body.textContent).toContain("Select all")
    await pressAt(100)
    typesInFinder("amazing")
  })

  it("goes from the Bible picker to the finder", async () => {
    await show(() => search.openPicker())
    await pressAt(100)
    typesInFinder("")
  })

  it("goes from the Library to the finder", async () => {
    await show(() => library.open())
    await pressAt(100)
    expect(library.get().open).toBe(false)
    typesInFinder("")
  })

  it("does the same for the schedule's Add item", async () => {
    await show(() => search.openFinder({ query: "zzzz" }))
    await pressAt(450)
    typesInFinder("zzzz")
  })

  it("still closes the window on a press anywhere else", async () => {
    await show(() => search.openFinder({ query: "zzzz" }))
    await pressAt(300)
    expect(search.get().open).toBeNull()
    await show(() => search.openPicker())
    await pressAt(100, 700)
    expect(search.get().open).toBeNull()
  })
})
