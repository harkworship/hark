import { describe, it, expect } from "vitest"
import { trimStart, nativeLoop, reachedOut } from "@/lib/media-trim"
import type { MediaItem } from "@/types"

function video(patch: Partial<MediaItem> = {}): MediaItem {
  return {
    id: "v1",
    kind: "video",
    src: "asset://x",
    path: "/x.mp4",
    name: "x",
    fit: "contain",
    loop: false,
    mute: true,
    ...patch,
  }
}

describe("media-trim", () => {
  it("trimStart defaults to 0 and honors inPoint", () => {
    expect(trimStart(video())).toBe(0)
    expect(trimStart(video({ inPoint: 3 }))).toBe(3)
  })

  it("uses native loop only for an untrimmed looping clip", () => {
    expect(nativeLoop(video({ loop: true }))).toBe(true)
    expect(nativeLoop(video({ loop: false }))).toBe(false)
    // Trimmed clips must wrap the segment manually, so native loop is off.
    expect(nativeLoop(video({ loop: true, inPoint: 2 }))).toBe(false)
    expect(nativeLoop(video({ loop: true, outPoint: 8 }))).toBe(false)
  })

  it("reachedOut triggers at/after the out point only when one is set", () => {
    const fakeEl = (t: number) => ({ currentTime: t }) as HTMLVideoElement
    expect(reachedOut(fakeEl(5), video())).toBe(false) // no outPoint
    expect(reachedOut(fakeEl(5), video({ outPoint: 8 }))).toBe(false)
    expect(reachedOut(fakeEl(8), video({ outPoint: 8 }))).toBe(true)
    expect(reachedOut(fakeEl(9), video({ outPoint: 8 }))).toBe(true)
  })
})
