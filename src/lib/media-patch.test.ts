import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

import { useMediaStore } from "@/stores/media-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { MediaItem } from "@/types"
import { keepOnItem, stickyPatch } from "./media-patch"

const photo: MediaItem = {
  id: "p1",
  kind: "image",
  src: "asset://photo.jpg",
  path: "/photo.jpg",
  name: "photo",
  fit: "contain",
  loop: false,
  mute: false,
  frame: { zoom: 2, x: 0.5, y: 0.5, flip: false, brightness: 0, contrast: 0 },
}

describe("sticky media patches", () => {
  beforeEach(() => {
    useMediaStore.setState({ items: [photo] })
    useScheduleStore.setState({ items: [] })
  })

  it("saves a framing change and a framing reset to the library item", () => {
    const onPatch = vi.fn()
    const apply = stickyPatch(photo, onPatch)
    apply({ frame: { ...photo.frame!, zoom: 3 } })
    expect(useMediaStore.getState().items[0].frame?.zoom).toBe(3)
    apply({ frame: undefined })
    expect(onPatch).toHaveBeenLastCalledWith({ frame: undefined })
    expect(useMediaStore.getState().items[0].frame).toBeUndefined()
  })

  it("does not save a pause", () => {
    stickyPatch(photo, vi.fn())({ paused: true })
    expect(useMediaStore.getState().items[0]).toEqual(photo)
  })

  describe("on a clip that is in the schedule", () => {
    const clip: MediaItem = { ...photo, id: "v1", kind: "video", path: "/clip.mp4", name: "clip" }
    const rows = () => useScheduleStore.getState().items
    const mediaOf = (at: number) => {
      const row = rows()[at]!
      return row.kind === "media" ? row.media : null
    }

    beforeEach(() => {
      useMediaStore.setState({ items: [photo, clip] })
      useScheduleStore.setState({ cuedItem: null, liveItem: null })
      useScheduleStore.getState().addMedia(photo)
      useScheduleStore.getState().addMedia(clip)
    })

    it("keeps its settings on the row, so they are there when it is picked again", () => {
      stickyPatch(clip, vi.fn())({ loop: true, onEnd: "next", volume: 0.4 })
      expect(mediaOf(1)).toMatchObject({ loop: true, onEnd: "next", volume: 0.4 })
      expect(mediaOf(0)).toBe(photo)
    })

    it("keeps a trim on the row, and takes it off again", () => {
      keepOnItem(clip.id, { inPoint: 4, outPoint: 9 })
      expect(mediaOf(1)).toMatchObject({ inPoint: 4, outPoint: 9 })
      keepOnItem(clip.id, { inPoint: undefined, outPoint: undefined })
      expect(mediaOf(1)?.inPoint).toBeUndefined()
      expect(mediaOf(1)?.outPoint).toBeUndefined()
    })

    it("keeps them on the copies in Preview and on screen, from the library too", () => {
      const other = { ...clip, id: "v2" }
      const held = (media: MediaItem) =>
        ({
          kind: "media",
          id: media.id,
          media,
          source: "manual",
          confidence: 1,
          addedAt: 0,
        }) as const
      useScheduleStore.setState({ cuedItem: held(other), liveItem: held(clip) })
      keepOnItem("v2", { mute: true })
      keepOnItem(clip.id, { inPoint: 4 })
      const { cuedItem, liveItem } = useScheduleStore.getState()
      expect(cuedItem).toEqual(held({ ...other, mute: true }))
      expect(liveItem).toEqual(held({ ...clip, inPoint: 4 }))
    })

    it("leaves the schedule alone for a clip that isn't in it", () => {
      const before = useScheduleStore.getState()
      keepOnItem("another", { loop: true })
      expect(useScheduleStore.getState()).toBe(before)
    })
  })
})
