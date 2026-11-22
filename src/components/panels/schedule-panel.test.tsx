// @vitest-environment jsdom
import { Activity, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import type { MediaItem, ScheduleItem } from "@/types"
import { startFileDropGuard } from "@/engine/file-drop"
import { SchedulePanel } from "./schedule-panel"

const media: MediaItem = {
  id: "m1",
  kind: "image",
  src: "",
  path: "/tmp/m1.png",
  name: "Welcome",
  fit: "cover",
} as MediaItem
const item = { id: "i1", kind: "media", source: "manual", media } as unknown as ScheduleItem

describe("schedule row", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [item], liveItem: null, highlightedId: null })
    scheduleActions.takeItem("i1")
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("keeps the on-air red when the item on air is heard", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    expect(row.className).toContain("border-live")
    expect(row.textContent).toContain("On air")

    await act(async () => useScheduleStore.setState({ highlightedId: "i1" }))
    expect(row.className).toContain("border-live")
    expect(row.className).toContain("ring-hear/50")
    expect(row.className).not.toContain("bg-hear")
  })

  it("shows the Remove button when it has keyboard focus", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    const remove = row.querySelector<HTMLButtonElement>('button[aria-label="Remove Welcome"]')!
    expect(row.className).toMatch(/\bgroup\b/)
    // Hover alone would leave it invisible to a keyboard user who tabs to it.
    expect(remove.className).toContain("group-focus-within:opacity-100")
    expect(remove.className).toContain("focus-visible:shadow-focus")
  })

  it("pulses a dot, not the label, when Hark hears a row that is not on air", async () => {
    const heard = {
      id: "i2",
      kind: "media",
      source: "ai-direct",
      media: { ...media, id: "m2", name: "Offering" },
    } as unknown as ScheduleItem
    useScheduleStore.setState({ items: [item, heard], highlightedId: "i2" })
    await act(async () => root.render(<SchedulePanel />))

    const row = document.querySelector('[data-schedule-idx="1"]')!
    expect(row.className).toContain("border-hear/50")
    const label = [...row.querySelectorAll("p")].find((s) => s.textContent === "Offering")!
    const badge = row.querySelector(".sr-only")!
    expect(badge.textContent).toBe("Added by Hark, ")
    // Nothing that holds the label or the badge may fade.
    for (const el of [label, badge]) {
      for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
        expect(n.className, n.tagName).not.toMatch(/animate-/)
      }
    }
    expect(row.querySelector('[data-slot="heard-dot"]')!.className).toContain("animate-pulse")
  })
})

describe("schedule row text", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useBroadcastStore.getState().clearProgram()
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("puts the kind and size under the title, and the Hark mark where AI was", async () => {
    const hymn = {
      id: "h1",
      kind: "song",
      source: "ai-direct",
      songId: 1,
      number: 54,
      title: "Amazing Grace",
      sections: [{}, {}, {}, {}],
    } as unknown as ScheduleItem
    useScheduleStore.setState({ items: [hymn], liveItem: null, cuedItem: null, activeItemId: null })
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    const lines = [...row.querySelectorAll("p")].map((p) => p.textContent)
    expect(lines).toEqual(["54. Amazing Grace", "Added by Hark, Hymn · 4 verses"])
  })

  it("tags the cued item Next and the selected row white", async () => {
    const other = { ...item, id: "i2", media: { ...media, id: "m2", name: "Offering" } }
    useScheduleStore.setState({
      items: [item, other],
      liveItem: null,
      cuedItem: other as ScheduleItem,
      activeItemId: "i2",
    })
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="1"]')!
    expect(row.textContent).toContain("Next")
    expect(row.className).toContain("bg-sel")
    expect(row.className).toContain("text-sel-text")
    expect(document.querySelector('[data-schedule-idx="0"]')!.textContent).not.toContain("Next")
  })
})

describe("schedule scroll", () => {
  let root: Root
  const other = { ...item, id: "i2", media: { ...media, id: "m2", name: "Notices" } }
  const scrolled: string[] = []

  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SchedulePanel />
        </Activity>,
      ),
    )

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    scrolled.length = 0
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "")
    }
    document.body.innerHTML = ""
    useScheduleStore.setState({ items: [item, other], liveItem: item, highlightedId: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    show(true)
    await frame()
  })

  afterEach(() => act(() => root.unmount()))

  it("leaves a scrolled list alone when the piece comes back", async () => {
    expect(scrolled).toEqual([expect.stringContaining("Welcome")])
    scrolled.length = 0
    show(false)
    show(true)
    await frame()
    expect(scrolled).toEqual([])
  })

  it("shows the item that went live just before the piece was hidden", async () => {
    scrolled.length = 0
    act(() => useScheduleStore.setState({ liveItem: other }))
    // Hidden before the frame that scrolls.
    show(false)
    await frame()
    show(true)
    await frame()
    expect(scrolled).toEqual([expect.stringContaining("Notices")])
  })

  it("does not scroll when live goes to another item and back before the frame", async () => {
    scrolled.length = 0
    act(() => {
      useScheduleStore.setState({ liveItem: other })
      useScheduleStore.setState({ liveItem: item })
    })
    await frame()
    expect(scrolled).toEqual([])
  })

  it("shows the item that went live while the piece was away", async () => {
    scrolled.length = 0
    show(false)
    act(() => useScheduleStore.setState({ liveItem: other }))
    show(true)
    await frame()
    expect(scrolled).toEqual([expect.stringContaining("Notices")])
  })
})

describe("drops on the schedule panel with the file drop guard on", () => {
  let root: Root
  let stop: () => void

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    useScheduleStore.setState({ items: [], liveItem: null, highlightedId: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    stop = startFileDropGuard()
  })

  afterEach(() => {
    stop()
    act(() => root.unmount())
  })

  function dropOn(el: Element, types: string[], json = "") {
    const e = new Event("drop", { bubbles: true, cancelable: true })
    const dataTransfer = {
      types,
      dropEffect: "copy",
      getData: (type: string) => (type === "application/json" ? json : ""),
    }
    Object.defineProperty(e, "dataTransfer", { value: dataTransfer })
    act(() => void el.dispatchEvent(e))
    return e
  }

  it("still adds a dragged-in item, and a file dropped there does not leave Hark", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const panel = document.querySelector('[data-slot="schedule-panel"]')!
    const list = panel.querySelector(".overflow-y-auto")!

    const added = dropOn(list, ["application/json"], JSON.stringify({ kind: "media", media }))
    expect(added.defaultPrevented).toBe(true)
    expect(useScheduleStore.getState().items).toHaveLength(1)

    const file = dropOn(list, ["Files"])
    expect(file.defaultPrevented).toBe(true)
    expect(useScheduleStore.getState().items).toHaveLength(1)
  })

  it("prevents a file dropped on the header, which takes no drops", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const header = document.querySelector('[data-slot="schedule-panel"] button')!
    expect(dropOn(header, ["Files"]).defaultPrevented).toBe(true)
    expect(dropOn(header, ["text/plain"]).defaultPrevented).toBe(false)
  })
})
