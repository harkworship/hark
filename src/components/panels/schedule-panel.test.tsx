// @vitest-environment jsdom
import { act } from "react"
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

    await act(async () => useScheduleStore.setState({ highlightedId: "i1" }))
    expect(row.className).toContain("border-live")
    expect(row.className).toContain("bg-live/10")
    expect(row.className).toContain("ring-hear/50")
    expect(row.className).not.toContain("bg-hear")
  })
})
