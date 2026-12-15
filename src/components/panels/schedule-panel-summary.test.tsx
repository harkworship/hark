// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { island } from "@/engine/island"
import { startSummaryDeck, summaryDeck } from "@/engine/summary-deck"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useCloudStore } from "@/stores/cloud-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, startDeckFollow, useScheduleStore } from "@/stores/schedule-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import type { Slide } from "@/types"
import { SchedulePanel } from "./schedule-panel"

const POINTS = [
  "Grace comes first in every story we tell.",
  "Prayer keeps us close to God each day.",
  "Love shows how real our faith has become.",
]
const air = () => {
  const el = (useBroadcastStore.getState().programSlide as Slide | null)?.elements.find(
    (e) => e.type === "text",
  )
  return el?.type === "text" ? el.text : undefined
}

let root: Root
let stops: Array<() => void> = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  document.body.innerHTML = ""
  island.reset()
  useCloudStore.setState({ phase: "signedIn", offline: false })
  useScheduleStore.setState({ items: [], cuedItem: null, liveItem: null, liveGap: null })
  usePresentationStore.setState({ items: [] })
  useBroadcastStore.getState().clearProgram()
  scheduleActions.clearCue()
  const sum = useSermonSummaryStore.getState()
  sum.reset()
  stops = [startDeckFollow(), startSummaryDeck()]
  useSermonSummaryStore.getState().setEnabled(true)
  useSermonSummaryStore
    .getState()
    .applyResult(POINTS.join("\n\n"), POINTS, 200, Date.now(), "Sermon")
  summaryDeck.add()
  root = createRoot(document.body.appendChild(document.createElement("div")))
})

afterEach(() => {
  act(() => root.unmount())
  for (const stop of stops) stop()
  useSermonSummaryStore.getState().reset()
})

it("a double-click on the summary row airs the point after the one on air, not point 1", async () => {
  const id = useScheduleStore.getState().items[0]!.id
  scheduleActions.selectItem(id, 1)
  scheduleActions.commitLive()
  expect(air()).toBe(POINTS[1])

  await act(async () => root.render(<SchedulePanel />))
  const row = document.querySelector<HTMLElement>('[data-schedule-idx="0"]')!
  await act(async () => {
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
  })
  expect(air()).toBe(POINTS[2])
})
