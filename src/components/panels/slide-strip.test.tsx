// @vitest-environment jsdom
import { Activity, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useScheduleStore } from "@/stores/schedule-store"
import type { ScheduleItem } from "@/types"
import { SlideStrip } from "./slide-strip"

function song(id: string, title: string): ScheduleItem {
  return {
    id,
    kind: "song",
    source: "manual",
    songId: 1,
    hymnalSlug: "sda",
    number: 1,
    title,
    sections: [1, 2, 3].map((n) => ({
      position: n,
      label: `Verse ${n}`,
      kind: "verse",
      text: `${title} ${n}`,
    })),
  } as unknown as ScheduleItem
}

describe("slide strip scroll", () => {
  let root: Root
  const hymn = song("s1", "Holy")
  const centred: string[] = []

  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
  const show = (on: boolean) =>
    act(() =>
      root.render(
        <Activity mode={on ? "visible" : "hidden"}>
          <SlideStrip />
        </Activity>,
      ),
    )

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    centred.length = 0
    Element.prototype.scrollIntoView = function (this: Element) {
      centred.push(this.textContent ?? "")
    }
    document.body.innerHTML = ""
    useScheduleStore.setState({ items: [hymn], liveItem: hymn, liveSlideIndex: 0 })
    root = createRoot(document.body.appendChild(document.createElement("div")))
    show(true)
    await frame()
  })

  afterEach(() => act(() => root.unmount()))

  it("centres the live slide when it moves", async () => {
    expect(centred).toEqual([expect.stringContaining("Holy 1")])
    act(() => useScheduleStore.setState({ liveSlideIndex: 2 }))
    await frame()
    expect(centred.at(-1)).toContain("Holy 3")
  })

  it("leaves a scrolled strip alone on renders that change neither", async () => {
    centred.length = 0
    // The same item again, as a refreshed deck sends it.
    act(() => useScheduleStore.setState({ liveItem: { ...hymn } }))
    await frame()
    show(false)
    show(true)
    await frame()
    expect(centred).toEqual([])
  })

  it("does not centre when the live slide moves and comes back before the frame", async () => {
    centred.length = 0
    act(() => {
      useScheduleStore.setState({ liveSlideIndex: 2 })
      useScheduleStore.setState({ liveSlideIndex: 0 })
    })
    await frame()
    expect(centred).toEqual([])
  })

  it("centres a slide that went live while the strip was away", async () => {
    centred.length = 0
    show(false)
    act(() => useScheduleStore.setState({ liveSlideIndex: 1 }))
    await frame()
    show(true)
    await frame()
    expect(centred).toEqual([expect.stringContaining("Holy 2")])
  })
})
