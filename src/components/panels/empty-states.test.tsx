// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(() => Promise.resolve([])),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { setup } from "@/engine/first-launch"
import { search } from "@/search/store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useSongStore } from "@/stores/song-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { until } from "@/test/clock"
import type { MediaItem, VerseRenderData } from "@/types"
import { DetectionsPanel } from "./detections-panel"
import { MediaTab } from "./media-tab"
import { PresentationsTab } from "./presentations-tab"
import { PreviewPanel } from "./preview-panel"
import { ProgramPanel } from "./program-panel"
import { SchedulePanel } from "./schedule-panel"
import { SlideStrip } from "./slide-strip"
import { SongsTab } from "./songs-tab"
import { TranscriptPanel } from "./transcript-panel"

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

beforeEach(() => {
  invoke.mockClear()
  setup.reset()
  search.reset()
  useSettingsStore.setState({ setupDone: true })
  useScheduleStore.setState({ items: [], liveItem: null })
  useMediaStore.setState({ items: [] })
  useSongStore.setState({ results: [], listed: false })
  useTranscriptStore.setState({ isTranscribing: false, connectionStatus: "disconnected" })
  useBroadcastStore.setState({
    preview: null,
    previewMedia: null,
    previewSlide: null,
    program: null,
    programMedia: null,
    programSlide: null,
    programCountdown: null,
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function show(ui: ReactNode) {
  await act(async () => root.render(ui))
  for (let i = 0; i < 3; i++) await act(async () => {})
}

/** The empty state's heading, detail and buttons. */
function empty() {
  const el = host.querySelector('[data-slot="empty-state"]')
  return {
    el,
    title: el?.querySelector("h3, p")?.textContent,
    text: el?.textContent ?? "",
    buttons: [...(el?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim()),
  }
}

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)

/** Which chrome object the empty state shows. */
const object = () =>
  host.querySelector('[data-slot="empty-state"] img')?.getAttribute("data-object")

describe("empty states show a chrome object, not a line icon", () => {
  it.each([
    ["Schedule", <SchedulePanel key="s" />, "schedule"],
    ["Preview", <PreviewPanel key="p" />, "empty"],
    ["On screen", <ProgramPanel key="o" />, "screen"],
    ["Heard today", <DetectionsPanel key="d" />, "found"],
    ["Transcript", <TranscriptPanel key="t" />, "sound"],
    ["Media", <MediaTab key="m" />, "media"],
  ])("%s", async (_, ui, name) => {
    await show(ui)
    expect(object()).toBe(name)
    expect(host.querySelector('[data-slot="empty-state"] > svg')).toBeNull()
  })

  it("Transcript puts its object beside the words, as it is short", async () => {
    await show(<TranscriptPanel />)
    expect(empty().el!.className).toContain("flex-row")
  })

  it("Slides shows its object beside the title", async () => {
    await show(<SlideStrip />)
    const alone = host.querySelector('[data-slot="slides-alone"]')!
    expect(alone.querySelector("img")!.getAttribute("data-object")).toBe("slides")
  })
})

describe("empty service states", () => {
  it("Schedule offers one way to add the first item", async () => {
    await show(<SchedulePanel />)
    const e = empty()
    expect(e.title).toBe("Nothing planned yet")
    expect(e.buttons).toEqual(["Add item"])
    await act(async () => button("Add item")!.click())
    expect(search.get().open).toBe("finder")
  })

  it("Preview says what to do with no button", async () => {
    await show(<PreviewPanel />)
    expect(empty().title).toBe("Nothing in Preview")
    expect(empty().text).toContain("Add something to the schedule, or search for a verse.")
    expect(empty().buttons).toEqual([])
  })

  it("On screen says nothing is showing", async () => {
    await show(<ProgramPanel />)
    expect(empty().title).toBe("Nothing on screen")
    expect(empty().buttons).toEqual([])
  })

  it("On screen keeps its stage through Black, so the fades play", async () => {
    const verse: VerseRenderData = {
      reference: "John 3:16",
      segments: [{ text: "For God so loved", verseNumber: 16 }],
    }
    useBroadcastStore.setState({ preview: verse })
    useBroadcastStore.getState().take()
    await show(<ProgramPanel />)
    const stage = host.querySelector(".aspect-video")!
    expect(stage).not.toBeNull()
    expect(empty().el).toBeNull()

    await act(async () => useBroadcastStore.getState().clearProgram())
    // The old frame fades out on the same stage. The empty state waits for it.
    expect(stage.isConnected).toBe(true)
    expect(empty().title).toBe("Nothing on screen")
    expect((empty().el!.parentElement as HTMLElement).style.animationDelay).toBe("0.25s")

    useBroadcastStore.setState({ preview: verse })
    await act(async () => useBroadcastStore.getState().take())
    expect(stage.isConnected).toBe(true)
    expect(empty().el).toBeNull()
  })

  it("Heard today is waiting for verses", async () => {
    await show(<DetectionsPanel />)
    expect(empty().title).toBe("No verses yet")
    expect(empty().buttons).toEqual([])
  })

  it("Slides says nothing is cued or on screen, in one line under its title", async () => {
    await show(<SlideStrip />)
    const alone = host.querySelector('[data-slot="slides-alone"]')!
    expect(alone.querySelector("h3")!.textContent).toBe("Nothing cued, nothing on screen")
    expect(alone.querySelector("p")!.textContent).toBe(
      "Pick something from the Schedule, Search or a Heard card. Enter puts it on screen.",
    )
  })

  it("Transcript says whether Hark is listening, and points to setup first", async () => {
    await show(<TranscriptPanel />)
    expect(empty().title).toBe("Not listening")

    act(() => useTranscriptStore.setState({ isTranscribing: true }))
    expect(empty().title).toBe("Waiting for words")

    act(() => {
      useTranscriptStore.setState({ isTranscribing: false })
      useSettingsStore.setState({ setupDone: false })
    })
    expect(empty().title).toBe("Not listening yet")
    expect(empty().text).toContain("Finish setup to begin.")
  })
})

describe("narrow panel headers", () => {
  // Below a set header width the words collapse to sr-only spans. The buttons
  // must keep their names for screen readers and a tooltip for the mouse.
  it("On screen keeps the name of Clear slide", async () => {
    await show(<ProgramPanel />)
    const b = button("Clear slide")!
    expect(b.title).toBe("Clear slide")
    expect(b.querySelector("span")!.className).toContain("@max-[304px]/controls:sr-only")
  })

  it("Transcript has only its title and More, with Sermon mode in More", async () => {
    await show(<TranscriptPanel />)
    const header = host.querySelector('[data-slot="panel-header"]')!
    expect(Array.from(header.querySelectorAll("button")).map((b) => b.ariaLabel)).toEqual([
      "Transcript options",
    ])
    act(() => {
      header
        .querySelector("button")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map(
      (el) => el.textContent,
    )
    expect(items).toEqual(["Start transcribing", "Turn sermon mode on"])
  })
})

describe("empty library", () => {
  // The Presentations tab loads its composer on first use. Loading it here
  // keeps that test from racing the first import when the suite is busy.
  beforeAll(async () => {
    await import("@/components/panels/builder/composer")
  })

  it("Songs offers to import a hymnal, and no Add song", async () => {
    useSongStore.getState().setResults([], "")
    await show(<SongsTab />)
    const e = empty()
    expect(e.title).toBe("No songs yet")
    expect(e.buttons).toEqual(["Import hymnal"])
    expect(button("Add song")).toBeUndefined()
  })

  it("Songs says nothing about the library until the first browse answers", async () => {
    // The engine loads songs at startup, so the store says when the first list landed.
    await show(<SongsTab />)
    expect(empty().el).toBeNull()
    expect(host.textContent).not.toContain("No songs yet")
    await act(async () => useSongStore.getState().setResults([], ""))
    expect(empty().title).toBe("No songs yet")
  })

  it("Songs with no results offers Clear search", async () => {
    vi.useFakeTimers()
    try {
      await show(<SongsTab />)
      const input = host.querySelector<HTMLInputElement>('input[placeholder^="Search hymns"]')!
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      await act(async () => {
        set.call(input, "zzz")
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await act(() => vi.advanceTimersByTimeAsync(250))
      expect(empty().title).toBe("Nothing found for “zzz”")
      expect(empty().buttons).toEqual(["Clear search"])

      await act(async () => button("Clear search")!.click())
      expect(input.value).toBe("")
      // The button went with the empty state, so focus is on the search field.
      expect(document.activeElement).toBe(input)
      expect(empty().title).toBe("No songs yet")
    } finally {
      vi.useRealTimers()
    }
  })

  it("Media offers to add some", async () => {
    await show(<MediaTab />)
    expect(empty().title).toBe("No media yet")
    expect(empty().buttons).toEqual(["Add media"])
  })

  it("Media filtered to nothing offers to show all", async () => {
    const image: MediaItem = {
      id: "m1",
      kind: "image",
      src: "a.png",
      path: "/a.png",
      name: "Welcome",
      fit: "cover",
      loop: false,
      mute: false,
    } as MediaItem
    useMediaStore.setState({ items: [image] })
    await show(<MediaTab />)
    const videos = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Videos"),
    )!
    await act(async () => videos.click())
    expect(empty().title).toBe("No videos yet")
    await act(async () => button("Show all media")!.click())
    expect(empty().el).toBeNull()
    // The button went with the empty state, so focus is on the All filter.
    const all = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("All"))
    expect(document.activeElement).toBe(all)
    expect(host.textContent).toContain("Welcome")
  })

  it("Presentations offers the Hark Builder, a blank deck and an import", async () => {
    // A fresh install has the sample deck. This is after it was deleted.
    usePresentationStore.setState({ items: [] })
    await show(<PresentationsTab />)
    // The composer loads the first time the tab shows it.
    await until(() =>
      expect(host.querySelector("h2")?.textContent).toBe("Make your first presentation"),
    )
    // The big composer takes the place of a plain empty state.
    expect(empty().el).toBeNull()
    expect(button("Build")).toBeTruthy()
    const tiles = [...host.querySelectorAll("button")].map((b) => b.textContent ?? "")
    expect(tiles.some((t) => t.startsWith("Start blank"))).toBe(true)
    expect(tiles.some((t) => t.startsWith("Import a deck"))).toBe(true)
  })
})
