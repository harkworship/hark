import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useDetectionStore } from "@/stores/detection-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { useSongDetectionStore } from "@/stores/song-detection-store"
import type { DetectionResult, MediaItem, Presentation, SongDetectionResult } from "@/types"
import { island } from "./island"
import { clearHeardToday, clearSchedule } from "./undo-clear"

const picture = (id: string): MediaItem =>
  ({ id, kind: "image", src: "", path: `/${id}.png`, name: id, fit: "cover" }) as MediaItem

const deck = (id: string) => ({ id, title: id, slides: [{ id: `${id}-1` }] }) as Presentation

const add = (...ids: string[]) =>
  ids.forEach((id) => useScheduleStore.getState().addMedia(picture(id)))
const rows = () =>
  useScheduleStore.getState().items.map((i) => (i.kind === "media" ? i.media.id : i.kind))
const rowId = (n: number) => useScheduleStore.getState().items[n]!.id
const undo = () => {
  const { notice } = island.get()
  expect(notice?.action?.label).toBe("Undo")
  notice!.action!.run()
}

beforeEach(() => {
  island.reset()
  useBroadcastStore.getState().clearProgram()
  useBroadcastStore.getState().setPreview(null)
  useScheduleStore.setState({ items: [], activeItemId: null, cuedItem: null, liveItem: null })
})

describe("clearing the schedule", () => {
  it("offers Undo, which puts the rows, the pick and Preview back", () => {
    add("a", "b")
    scheduleActions.selectItem(rowId(1))
    const before = useScheduleStore.getState()
    const { preview, previewMedia } = useBroadcastStore.getState()
    clearSchedule()
    expect(rows()).toEqual([])
    expect(useBroadcastStore.getState().preview).toBeNull()

    undo()
    const now = useScheduleStore.getState()
    expect(now.items).toEqual(before.items)
    expect(now.activeItemId).toBe(before.activeItemId)
    expect(now.cuedItem).toBe(before.cuedItem)
    expect(useBroadcastStore.getState().preview).toBe(preview)
    expect(useBroadcastStore.getState().previewMedia).toBe(previewMedia)
  })

  it("puts the first row back in Preview too", () => {
    add("a", "b")
    scheduleActions.selectItem(rowId(0))
    clearSchedule()
    expect(useBroadcastStore.getState().previewMedia).toBeNull()
    undo()
    expect(useBroadcastStore.getState().previewMedia).toMatchObject({ id: "a" })
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ media: { id: "a" } })
  })

  it("keeps what was added since, after the rows that came back", () => {
    add("a", "b")
    clearSchedule()
    add("b", "c")
    undo()
    expect(rows()).toEqual(["a", "b", "c"])
  })

  it("leaves the screen and a newer Preview alone", () => {
    add("a", "b", "c")
    scheduleActions.takeItem(rowId(0))
    scheduleActions.selectItem(rowId(1))
    clearSchedule()
    const air = useBroadcastStore.getState().programSource
    scheduleActions.cueMedia(picture("new"))
    const { previewMedia } = useBroadcastStore.getState()
    undo()
    expect(rows()).toEqual(["a", "b", "c"])
    expect(useBroadcastStore.getState().programSource).toBe(air)
    expect(useBroadcastStore.getState().previewMedia).toBe(previewMedia)
    expect(useScheduleStore.getState().cuedItem).toMatchObject({ media: { id: "new" } })
  })

  it("puts a deck back next to another one added since", () => {
    useScheduleStore.getState().addPresentation(deck("first"))
    clearSchedule()
    useScheduleStore.getState().addPresentation(deck("second"))
    undo()
    expect(useScheduleStore.getState().items).toMatchObject([
      { presentationId: "first" },
      { presentationId: "second" },
    ])
  })

  it("leaves out a deck deleted since the clear", () => {
    const before = usePresentationStore.getState()
    onTestFinished(() => usePresentationStore.setState(before, true))
    for (const d of [deck("kept"), deck("deleted")]) {
      usePresentationStore.setState((s) => ({ items: [...s.items, d] }))
      useScheduleStore.getState().addPresentation(d)
    }
    clearSchedule()
    usePresentationStore.setState((s) => ({ items: s.items.filter((d) => d.id !== "deleted") }))
    undo()
    expect(useScheduleStore.getState().items).toMatchObject([{ presentationId: "kept" }])
  })

  it("says nothing when there was nothing to clear", () => {
    clearSchedule()
    expect(island.get().notice).toBeNull()
  })
})

describe("clearing Heard today", () => {
  const verse = (ref: string) => ({ verse_ref: ref, confidence: 0.9 }) as DetectionResult
  const song = (id: number) =>
    ({ hymnalSlug: "sda", songId: id, title: `Song ${id}`, confidence: 0.9 }) as SongDetectionResult
  const verses = () => useDetectionStore.getState().detections.map((d) => d.verse_ref)
  const songs = () => useSongDetectionStore.getState().songDetections.map((d) => d.songId)

  beforeEach(() => {
    useDetectionStore.getState().clearDetections()
    useSongDetectionStore.getState().clearSongDetections()
  })

  it("offers Undo, which keeps what was heard since on top", () => {
    useDetectionStore.getState().addDetections([verse("John 3:16")])
    useDetectionStore.getState().addDetections([verse("Mark 1:1")])
    useDetectionStore.getState().markShown("John 3:16")
    useSongDetectionStore.getState().addSongDetections([song(7)])
    const { heardAt, shownAt } = useDetectionStore.getState()
    clearHeardToday()
    expect(verses()).toEqual([])
    expect(songs()).toEqual([])

    useDetectionStore.getState().addDetections([verse("Mark 1:1")])
    useSongDetectionStore.getState().addSongDetections([song(8)])
    const again = useDetectionStore.getState().heardAt["Mark 1:1"]
    undo()
    expect(verses()).toEqual(["Mark 1:1", "John 3:16"])
    expect(songs()).toEqual([8, 7])
    expect(useDetectionStore.getState().heardAt).toEqual({ ...heardAt, "Mark 1:1": again })
    expect(useDetectionStore.getState().shownAt).toEqual(shownAt)
  })

  it.each([
    ["verse", () => useDetectionStore.getState().addDetections([verse("John 3:16")])],
    ["song", () => useSongDetectionStore.getState().addSongDetections([song(7)])],
  ])("clears a single %s", (_, hear) => {
    hear()
    expect([...verses(), ...songs()]).toHaveLength(1)
    clearHeardToday()
    expect([...verses(), ...songs()]).toEqual([])
    undo()
    expect([...verses(), ...songs()]).toHaveLength(1)
  })
})
