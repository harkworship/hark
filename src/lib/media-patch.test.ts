import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))

import { useMediaStore } from "@/stores/media-store"
import type { MediaItem } from "@/types"
import { stickyPatch } from "./media-patch"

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
  beforeEach(() => useMediaStore.setState({ items: [photo] }))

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
})
