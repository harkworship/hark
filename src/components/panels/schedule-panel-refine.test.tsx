// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Verse lookups find nothing, so detection uses the text it heard.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { handleDetections } from "@/engine/detection"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import type { DetectionResult } from "@/types"
import { SchedulePanel } from "./schedule-panel"

const heard = (verse: number, chapterOnly: boolean): DetectionResult => ({
  verse_ref: chapterOnly ? "John 3" : `John 3:${verse}`,
  verse_text: `verse ${verse}`,
  book_name: "John",
  book_number: 43,
  chapter: 3,
  verse,
  confidence: 0.95,
  source: "direct",
  auto_queued: true,
  transcript_snippet: "",
  is_chapter_only: chapterOnly,
  translation_id: 1,
})

describe("schedule row on air", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Element.prototype.scrollIntoView = () => {}
    document.body.innerHTML = ""
    // Set up, so first launch isn't showing and heard verses reach the schedule.
    useSettingsStore.setState({ autoTake: false, setupDone: true })
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null, highlightedId: null })
    // The room sees it only while a screen is on.
    useOutputStore.setState({ outputOpen: true })
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("is not red once detection refines a taken chapter into another verse", async () => {
    // Hark hears "John 3" and queues a chapter-only row. The operator takes it.
    await handleDetections([heard(1, true)])
    const [row] = useScheduleStore.getState().items
    scheduleActions.takeItem(row.id)
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("verse 1")

    await act(async () => root.render(<SchedulePanel />))
    const el = () => document.querySelector('[data-schedule-idx="0"]')!
    expect(el().querySelector('[data-slot="on-air-tag"]')).not.toBeNull()

    // Auto Take is off, so refining the row to 3:16 leaves 3:1 on Program.
    await act(() => handleDetections([heard(16, false)]))
    const refined = useScheduleStore.getState().items[0]
    expect(refined.id).toBe(row.id)
    expect(refined.kind === "scripture" && refined.reference).toBe("John 3:16")
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("verse 1")
    expect(el().textContent).toContain("John 3:16")
    expect(el().querySelector('[data-slot="on-air-tag"]')).toBeNull()

    // Taking the refined row puts it on air.
    await act(async () => scheduleActions.takeItem(row.id))
    expect(useBroadcastStore.getState().program?.segments[0].text).toBe("verse 16")
    expect(el().querySelector('[data-slot="on-air-tag"]')).not.toBeNull()
  })
})
