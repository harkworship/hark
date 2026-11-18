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
import { useScheduleStore } from "@/stores/schedule-store"
import type { MediaItem, ScheduleItem } from "@/types"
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
    useScheduleStore.setState({ items: [item], liveItem: item, highlightedId: null })
    useBroadcastStore.setState({ programMedia: media, programCountdown: null })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("keeps the on-air red when the item on air is heard", async () => {
    await act(async () => root.render(<SchedulePanel />))
    const row = document.querySelector('[data-schedule-idx="0"]')!
    expect(row.className).toContain("border-live")

    await act(async () => useScheduleStore.setState({ highlightedId: "i1" }))
    expect(row.className).toContain("border-live")
    expect(row.className).toContain("bg-live/10")
    expect(row.className).toContain("ring-hear/50")
    expect(row.className).not.toContain("bg-hear")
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
