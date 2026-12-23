// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(() => Promise.resolve(null)),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (p: string) => p }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() => Promise.resolve({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { startHeardShown } from "@/engine/heard-shown"
import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult } from "@/types"
import { DetectionsPanel } from "./detections-panel"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let root: Root
let host: HTMLElement

function detection(ref: string, verse: number, confidence = 0.92): DetectionResult {
  return {
    verse_ref: ref,
    verse_text: `Text of ${ref}`,
    book_name: "John",
    book_number: 43,
    chapter: 3,
    verse,
    confidence,
    source: "direct",
    auto_queued: false,
    transcript_snippet: "",
    is_chapter_only: false,
    translation_id: 1,
  }
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[data-slot="heard-row"]')]
const row = (ref: string) => rows().find((r) => r.getAttribute("aria-label") === ref)!
const meta = (ref: string) => row(ref).querySelector('[data-part="meta"]')!

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
  vi.setSystemTime(new Date(2026, 10, 22, 10, 42))
  invoke.mockClear()
  useBibleStore.setState({
    activeTranslationId: 1,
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
  useScheduleStore.setState({ items: [], liveItem: null })
  useBroadcastStore.setState({ program: null, preBlackProgram: null })
  useSongDetectionStore.getState().clearSongDetections()
  useDetectionStore.getState().clearDetections()
  useDetectionStore.getState().addDetections([detection("John 3:3", 3)])
  vi.setSystemTime(new Date(2026, 10, 22, 10, 44))
  useDetectionStore.getState().addDetections([detection("John 3:16", 16)])
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root.render(<DetectionsPanel />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe("Heard today rows", () => {
  let stopMarking: () => void
  beforeEach(() => void (stopMarking = startHeardShown()))
  afterEach(() => stopMarking())

  it("lists the newest first, as Just now in Glacier, and the rest by the time heard", () => {
    expect(rows().map((r) => r.getAttribute("aria-label"))).toEqual(["John 3:16", "John 3:3"])
    expect(meta("John 3:16").textContent).toBe("Just now · KJV")
    expect(meta("John 3:16").className).toContain("text-hear")
    expect(meta("John 3:3").textContent).toMatch(/^10:42 · KJV$/)
    expect(meta("John 3:3").className).toContain("text-text-2")
  })

  it("stops saying Just now a minute after the verse was heard", () => {
    act(() => vi.advanceTimersByTime(61_000))
    expect(meta("John 3:16").textContent).toBe("10:44 · KJV")
    expect(meta("John 3:16").className).toContain("text-text-2")
  })

  it("offers Show until the verse is on air, then says On air, then Shown", () => {
    const showButton = () => row("John 3:16").querySelector("button")
    expect(showButton()?.textContent).toBe("Show")
    expect(row("John 3:16").dataset.heard).toBe("show")

    act(() =>
      useBroadcastStore.setState({ program: { reference: "John 3:16 (KJV)", segments: [] } }),
    )
    expect(row("John 3:16").dataset.heard).toBe("on-air")
    expect(row("John 3:16").textContent).toContain("On air")
    expect(showButton()).toBeNull()

    act(() =>
      useBroadcastStore.setState({ program: { reference: "John 3:3 (KJV)", segments: [] } }),
    )
    expect(row("John 3:16").dataset.heard).toBe("shown")
    expect(row("John 3:16").textContent).toContain("Shown")
    expect(row("John 3:3").dataset.heard).toBe("on-air")
  })

  it("Show fetches the full verse and takes it live", async () => {
    invoke.mockImplementation((cmd) =>
      Promise.resolve(
        cmd === "get_verse"
          ? { ...detection("John 3:16", 16), id: 1, book_abbreviation: "Jn", text: "For God so" }
          : null,
      ),
    )
    const show = row("John 3:16").querySelector("button")!
    await act(async () => show.click())
    expect(invoke).toHaveBeenCalledWith("get_verse", {
      translationId: 1,
      bookNumber: 43,
      chapter: 3,
      verse: 16,
    })
    expect(useBroadcastStore.getState().program?.reference).toMatch(/^John 3:16/)
    expect(row("John 3:16").dataset.heard).toBe("on-air")
  })

  it("keeps Add to schedule and how it was heard in the row's menu", async () => {
    const r = row("John 3:16")
    // Detection source and confidence also stay in the reference's tooltip.
    expect(r.querySelector("[title]")!.getAttribute("title")).toBe(
      "John 3:16 · Said outright · 92% sure",
    )
    act(() => {
      r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }))
    })
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map((i) => i.textContent)).toEqual([
      "Show",
      "Add to schedule",
      "Said outright · 92% sure",
      "Remove from heard today",
    ])
    await act(async () => items[1].click())
    const added = useScheduleStore.getState().items
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ source: "ai-direct", confidence: 0.92 })
  })

  it("says how many rows are below the list and scrolls to them with See all", async () => {
    const list = host
      .querySelector<HTMLElement>('[data-slot="heard-row"]')!
      .closest(".overflow-y-auto") as HTMLElement
    list.getBoundingClientRect = () => ({ bottom: 200 }) as DOMRect
    const [first, second] = rows()
    first.getBoundingClientRect = () => ({ bottom: 180 }) as DOMRect
    second.getBoundingClientRect = () => ({ bottom: 360 }) as DOMRect
    const seen: Element[] = []
    second.scrollIntoView = function () {
      seen.push(this)
    }
    await act(async () => list.dispatchEvent(new Event("scroll")))
    const footer = host.querySelector('[data-part="footer"]')!
    expect(footer.textContent).toContain("1 earlier · scroll for more")
    const seeAll = [...footer.querySelectorAll("button")].find((b) => b.textContent === "See all")!
    act(() => seeAll.click())
    expect(seen).toEqual([second])
  })

  it("moves the cards sideways with a plain mouse wheel when they run past the edge", () => {
    const list = rows()[0].closest<HTMLElement>(".overflow-y-auto")!
    const wheel = (init: WheelEventInit) =>
      act(() => list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, ...init })))
    // A tall piece: nothing runs past the side, so the wheel is left alone.
    wheel({ deltaY: 100 })
    expect(list.scrollLeft).toBe(0)
    Object.defineProperty(list, "clientWidth", { value: 300, configurable: true })
    Object.defineProperty(list, "scrollWidth", { value: 900, configurable: true })
    wheel({ deltaY: 100 })
    expect(list.scrollLeft).toBe(100)
    // A sideways swipe already scrolls the list by itself.
    wheel({ deltaX: 80, deltaY: 10 })
    expect(list.scrollLeft).toBe(100)
  })
})
