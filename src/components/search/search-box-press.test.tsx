// @vitest-environment jsdom
import { act, useState } from "react"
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
import { ShortcutsOverlay } from "@/components/shortcuts-overlay"
import { StudioConfirm } from "@/components/ui/confirm"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { startKeymap } from "@/engine/keymap"
import { answer } from "@/search/fixtures"
import { library } from "@/search/library"
import { search, TYPE_MS } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useUiStore } from "@/stores/ui-store"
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
/** A place for one more window. */
let spare: HTMLElement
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
  useUiStore.setState({ helpOpen: false })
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
        <ShortcutsOverlay />
        <div ref={(el) => void (spare = el!)} />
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

const overlay = () => [...document.querySelectorAll('[data-slot="dialog-overlay"]')].at(-1)!

/** jsdom lays nothing out, so say where a control sits. */
function place(el: HTMLElement, left: number) {
  el.getBoundingClientRect = () => new DOMRect(left, 600, 200, 44)
}

/**
 * What the webview does for a mouse press at a point: the dimmed layer over
 * the desk takes it, focus drops to the page, then the press is let go.
 */
async function pressAt(x: number, y = 620, over = overlay()) {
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

  it("goes from any other window that closes to the finder", async () => {
    await show(() => useUiStore.getState().setHelpOpen(true))
    await pressAt(100)
    expect(useUiStore.getState().helpOpen).toBe(false)
    typesInFinder("")
  })

  it("only closes such a window on a press anywhere else", async () => {
    await show(() => useUiStore.getState().setHelpOpen(true))
    await pressAt(300)
    expect(useUiStore.getState().helpOpen).toBe(false)
    expect(search.get().open).toBeNull()
  })

  it("leaves a window's own button alone when it sits over the box", async () => {
    await show(() => useUiStore.getState().setHelpOpen(true))
    await pressAt(100, 620, document.querySelector('[data-slot="dialog-close"]')!)
    expect(useUiStore.getState().helpOpen).toBe(false)
    expect(search.get().open).toBeNull()
  })
})

describe("a press on the Search box behind one more window", () => {
  let more: Root
  const open = async (what: React.ReactNode) => {
    more = createRoot(spare)
    await show(() => more.render(what))
  }
  afterEach(() => act(() => more.unmount()))

  it("does not open the finder over a window that stays", async () => {
    await open(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Stays</DialogTitle>
        </DialogContent>
      </Dialog>,
    )
    await pressAt(100)
    expect(search.get().open).toBeNull()
  })

  it("does not open the finder over the window a small one was opened from", async () => {
    await open(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Stays</DialogTitle>
        </DialogContent>
      </Dialog>,
    )
    await show(() => useUiStore.getState().setHelpOpen(true))
    await pressAt(100)
    expect(useUiStore.getState().helpOpen).toBe(false)
    expect(search.get().open).toBeNull()
  })

  it("goes from a question to the finder", async () => {
    function Ask() {
      const [asking, setAsking] = useState(true)
      return (
        <StudioConfirm open={asking} title="Sure?" body="" onCancel={() => setAsking(false)}>
          <button>Yes</button>
        </StudioConfirm>
      )
    }
    await open(<Ask />)
    const dim = document.querySelector('[role="alertdialog"]')!.previousElementSibling!
    await pressAt(100, 620, dim)
    typesInFinder("")
  })

  it("goes from an open menu to the finder", async () => {
    await open(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>One</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    // An open menu lets no press through, so the page itself gets it.
    await pressAt(100, 620, document.documentElement)
    expect(document.querySelector('[role="menu"][data-state="open"]')).toBeNull()
    typesInFinder("")
  })

  it("keeps a letter typed before a slow computer has settled", async () => {
    await open(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>One</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    const at = { bubbles: true, clientX: 100, clientY: 620, button: 0 }
    await act(async () => {
      document.documentElement.dispatchEvent(new MouseEvent("pointerdown", at))
    })
    while (document.activeElement !== field()) await act(() => vi.advanceTimersToNextTimerAsync())
    field()!.setRangeText("j", 0, field()!.selectionEnd!, "end")
    await pass(TYPE_MS)
    expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([1, 1])
  })
})
