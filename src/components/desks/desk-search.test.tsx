// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// The real Search piece, under the same hidden Activity the desk uses. The
// other pieces are stand-ins.

function hymn(id: number, title: string) {
  return { id, number: id, title, collection: "SDA Hymnal", hymnalSlug: "sda" }
}

/** Every backend command, in order. */
const calls = vi.hoisted(() => [] as string[])

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { query: string }) => {
    calls.push(cmd)
    if (cmd === "list_hymnals") {
      const sda = { slug: "sda", name: "SDA Hymnal", language: "en", family: null }
      return [{ ...sda, builtin: true, sortOrder: 0, songCount: 2 }]
    }
    if (cmd === "list_songs") return [hymn(1, "Browse hymn"), hymn(2, "Amazing Grace")]
    if (cmd === "search_songs") return args!.query === "amazing" ? [hymn(2, "Amazing Grace")] : []
    if (cmd.startsWith("list_") || cmd.startsWith("search_")) return []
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

import { desks } from "@/desks/store"
import { library } from "@/search/library"
import { startSongs } from "@/engine/songs"
import { island } from "@/engine/island"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSongStore } from "@/stores/song-store"
import { pass } from "@/test/clock"
import { DeskView } from "./desk-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement
let stop: () => void

/** Let backend replies land and a frame draw. */
const settle = () => pass(16)

/** Longer than the search waits after a key. */
const PAST_TYPING_MS = 250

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
  vi.useFakeTimers()
  library.reset()
  desks.reset()
  island.reset()
  useScheduleStore.setState({ cuedItem: null, cuedIndex: 0 })
  useSongStore.setState({ results: [], selectedSong: null, selectedHymnal: "sda" })
  calls.length = 0
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  stop()
  act(() => root.unmount())
  document.body.innerHTML = ""
  vi.useRealTimers()
})

/** Render the desk and start the engine parts, the order main.tsx uses. */
async function open() {
  act(() => root.render(<DeskView />))
  stop = startSongs()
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
  it("keeps the hymn search and its results when Search comes back", async () => {
    await open()
    act(() => tab("Songs").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")

    const field = host.querySelector<HTMLInputElement>('input[placeholder^="Search hymns"]')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    act(() => {
      set.call(field, "amazing")
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await pass(PAST_TYPING_MS)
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
    act(() => tab("Songs").click())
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
    await pass(PAST_TYPING_MS)
    act(() => desks.switchTo("main"))
    await settle()

    expect(field.value).toBe("amazing")
    expect(host.textContent).toContain("Amazing Grace")
    expect(host.textContent).not.toContain("Browse hymn")
  })

  it("keeps the library Search was on when the desk changes and comes back", async () => {
    await open()
    act(() => tab("Media").click())
    goPlain()
    await settle()
    expect(searchShown()).toBe(false)
    act(() => desks.switchTo("main"))
    await settle()
    expect(searchShown()).toBe(true)
    expect(tab("Media").getAttribute("aria-checked")).toBe("true")
  })

  it("browses again when the Songs tab opens with an empty field", async () => {
    await open()
    act(() => tab("Songs").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")
    act(() => tab("Media").click())
    act(() => useSongStore.getState().setResults([hymn(2, "Amazing Grace")], "amazing"))
    act(() => tab("Songs").click())
    await settle()
    expect(host.textContent).toContain("Browse hymn")
  })
})
