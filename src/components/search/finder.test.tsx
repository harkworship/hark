// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { island } from "@/engine/island"
import { answer, GRACE } from "@/search/fixtures"
import { search, TYPE_MS } from "@/search/store"
import { useBibleStore } from "@/stores/bible-store"
import { useMediaStore } from "@/stores/media-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import type { MediaItem } from "@/types"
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
  search.reset()
  island.reset()
  invoke.mockReset()
  invoke.mockImplementation(answer)
  useBibleStore.setState({ activeTranslationId: 1, selectedVerse: null })
  useScheduleStore.setState({ items: [] })
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Finder />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => {})
}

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
  await act(() => new Promise((r) => setTimeout(r, TYPE_MS + 10)))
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

describe("Finder", () => {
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

  it("says nothing was found and clears the search", async () => {
    await open()
    await type("xyzzy")
    const empty = document.querySelector('[data-slot="empty-state"]')!
    expect(empty.textContent).toContain("Nothing found for “xyzzy”")
    expect(empty.textContent).toContain("Check the spelling or try another search.")
    expect(document.getElementById("finder-list")!.hidden).toBe(true)

    const clear = [...empty.querySelectorAll("button")].find(
      (b) => b.textContent === "Clear search",
    )!
    await act(async () => clear.click())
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
    expect(document.querySelector('[data-slot="empty-state"]')?.textContent).toContain(
      "This looked in Songs only. Check the spelling, or look in All.",
    )
  })
})
