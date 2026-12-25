// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve([])),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { MOD } from "@/lib/keys"
import { library } from "@/search/library"
import { search } from "@/search/store"
import { useSettingsStore } from "@/stores/settings-store"
import { LibraryWindow } from "./library-window"
import { SearchPiece } from "./search-piece"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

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
  library.reset()
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () =>
    root.render(
      <>
        <SearchPiece />
        <LibraryWindow />
      </>,
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const piece = () => host.querySelector<HTMLElement>('[data-slot="search-piece"]')!
const field = () => host.querySelector<HTMLButtonElement>('[data-slot="search-field"]')!

async function more(item: string) {
  const trigger = host.querySelector<HTMLElement>('[aria-label="Search options"]')!
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  })
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent === item,
  )
  expect(found, item).toBeDefined()
  await act(async () => found!.click())
}

describe("Search piece", () => {
  it("holds the title and the field, with the libraries out of the way", () => {
    expect(piece().querySelector('[data-slot="panel-header"]')?.textContent).toContain("Search")
    expect(field().textContent).toBe(`Search verses, hymns, media${MOD}K`)
    // The libraries show only when a desk makes the piece tall enough.
    const library = piece().querySelector('[data-slot="search-library"]')!
    expect(library.className).toContain("hidden")
    expect(library.className).toContain("[@container_search-piece_(min-height:256px)]:flex")
    expect(piece().className).toContain("[container-type:size]")
    expect(piece().textContent).not.toContain("Bible")
  })

  it("shows the find key the operator chose on the field", () => {
    act(() => useSettingsStore.setState({ hotkeys: { findSong: "Mod+KeyF" } }))
    try {
      const chip = host.querySelector('[data-slot="search-field"] kbd')!
      expect(chip.textContent).toBe(`${MOD}F`)
    } finally {
      act(() => useSettingsStore.setState({ hotkeys: {} }))
    }
  })

  it("opens the finder from the field", async () => {
    await act(async () => field().click())
    expect(search.get().open).toBe("finder")
  })

  it("opens the finder and the Bible picker from More", async () => {
    await more(`Find${MOD}K`)
    expect(search.get().open).toBe("finder")
    act(() => search.close())
    await more("Choose a Bible verse")
    expect(search.get().open).toBe("picker")
  })

  it.each([
    ["Browse slides", "Slides", "Import a deck"],
    ["Browse songs", "Songs", "No songs"],
    ["Browse media", "Media", "No media"],
  ])("%s opens the library window on that tab", async (item, tab, own) => {
    await more(item)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain("Library")
    const picked = dialog.querySelector('[role="radio"][aria-checked="true"]')
    expect(picked?.textContent).toBe(tab)
    // Its own library is under the tabs, and only that one.
    const shown = ["Import a deck", "No songs", "No media"].filter((t) =>
      dialog.querySelector('[data-slot="search-library"]')!.textContent.includes(t),
    )
    expect(shown).toEqual([own])
    // One library at a time: the one under the field leaves while the window is up.
    expect(piece().querySelector('[data-slot="search-library"]')).toBeNull()
  })

  it("opens the library window on Slides from Library, like its key", async () => {
    await more("Browse media")
    act(() => library.close())
    await more(`Library${MOD}L`)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const tabs = [...dialog.querySelectorAll('[role="radio"]')].map((t) => t.textContent)
    expect(tabs).toEqual(["Slides", "Songs", "Media"])
    expect(dialog.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe("Slides")
  })
})
