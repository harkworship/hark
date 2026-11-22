// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBibleStore } from "@/stores/bible-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult } from "@/types"
import { DetectionsPanel } from "./detections-panel"

const det = (ref: string, source: DetectionResult["source"] = "direct"): DetectionResult => ({
  verse_ref: ref,
  verse_text: `${ref} words`,
  book_name: "John",
  book_number: 43,
  chapter: 3,
  verse: 16,
  confidence: 0.9,
  source,
  auto_queued: false,
  transcript_snippet: "",
  is_chapter_only: false,
  translation_id: 1,
})

describe("heard rows", () => {
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.body.innerHTML = ""
    useBibleStore.getState().setTranslations([
      {
        id: 1,
        abbreviation: "KJV",
        title: "King James",
        language: "en",
        is_copyrighted: false,
        is_downloaded: true,
      },
    ])
    useBroadcastStore.getState().clearProgram()
    useScheduleStore.setState({ items: [], liveItem: null, cuedItem: null })
    useSongDetectionStore.getState().clearSongDetections()
    useDetectionStore.getState().clearDetections()
    root = createRoot(document.body.appendChild(document.createElement("div")))
  })

  afterEach(() => act(() => root.unmount()))

  it("is an inset card with one Dark Show pill, and no Glacier button", async () => {
    useDetectionStore.getState().addDetections([det("John 3:16")])
    await act(async () => root.render(<DetectionsPanel />))
    const row = document.querySelector<HTMLElement>('[data-slot="heard-row"]')!
    expect(row.className).toContain("bg-inset")
    expect(row.className).toContain("rounded-chip")
    const show = row.querySelector<HTMLElement>('button[aria-label="Show John 3:16"]')!
    expect(show.dataset.variant).toBe("secondary")
    expect(document.querySelector('[data-variant="default"]')).toBeNull()
    expect(row.querySelector("p")!.className).toContain("line-clamp-3")
  })

  it("says how the verse was heard only when it is not plain", async () => {
    useDetectionStore.getState().addDetections([det("John 3:16", "quote"), det("John 3:3")])
    await act(async () => root.render(<DetectionsPanel />))
    const rows = [...document.querySelectorAll('[data-slot="heard-row"]')].map((r) => r.textContent)
    expect(rows.find((t) => t!.includes("John 3:16"))).toContain("KJV · Quote")
    expect(rows.find((t) => t!.includes("John 3:3"))).not.toMatch(/Quote|Match/)
    expect(rows.every((t) => t!.includes("Just now · KJV"))).toBe(true)
  })

  it("keeps Add to schedule on every row", async () => {
    useDetectionStore.getState().addDetections([det("John 3:16")])
    await act(async () => root.render(<DetectionsPanel />))
    const add = document.querySelector<HTMLButtonElement>('button[aria-label^="Add John 3:16"]')!
    await act(async () => add.click())
    expect(useScheduleStore.getState().items).toHaveLength(1)
  })

  it("keeps Clear all in the piece menu", async () => {
    await act(async () => root.render(<DetectionsPanel />))
    const menu = document.querySelector<HTMLElement>('button[aria-label="Heard today options"]')!
    expect(menu.dataset.slot).toBe("piece-menu")
    expect(document.body.textContent).not.toContain("Clear all")
  })
})
