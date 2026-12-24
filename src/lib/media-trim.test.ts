import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import {
  atEnd,
  loopFromOut,
  loopFromStart,
  trimStart,
  nativeLoop,
  reachedOut,
  syncVideo,
} from "@/lib/media-trim"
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

  it("nativeLoop is off when videos come from the Linux loopback server", () => {
    // WebKitGTK's native loop cuts the end off an HTTP clip, so the players wrap on `ended`.
    vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
    try {
      expect(nativeLoop(video({ loop: true }))).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("reachedOut triggers at/after the out point only when one is set", () => {
    const fakeEl = (t: number) => ({ currentTime: t }) as HTMLVideoElement
    expect(reachedOut(fakeEl(5), video())).toBe(false) // no outPoint
    expect(reachedOut(fakeEl(5), video({ outPoint: 8 }))).toBe(false)
    expect(reachedOut(fakeEl(8), video({ outPoint: 8 }))).toBe(true)
    expect(reachedOut(fakeEl(9), video({ outPoint: 8 }))).toBe(true)
  })

  it("atEnd sees the real end while native loop is set", () => {
    // Chrome and WebKitGTK report `ended` false once `loop` is set.
    const at = (currentTime: number, duration: number) =>
      ({ currentTime, duration, ended: false, loop: true }) as HTMLVideoElement
    expect(atEnd(at(10, 10), video({ loop: true }))).toBe(true)
    expect(atEnd(at(9.9, 10), video({ loop: true }))).toBe(false)
    // No metadata yet: duration is NaN, or 0 before a source loads.
    expect(atEnd(at(0, NaN), video({ loop: true }))).toBe(false)
    expect(atEnd(at(0, 0), video({ loop: true }))).toBe(false)
  })
})

describe("syncVideo", () => {
  const video = () => {
    const v = { currentTime: 12, volume: 1, play: vi.fn(() => Promise.resolve()), pause: vi.fn() }
    return v as unknown as HTMLVideoElement & {
      play: ReturnType<typeof vi.fn>
      pause: ReturnType<typeof vi.fn>
    }
  }
  const base = {
    id: "m",
    kind: "video",
    src: "x.mp4",
    name: "x",
    loop: false,
    mute: false,
  } as unknown as MediaItem

  it("does not replay a restart that happened before mount", () => {
    const v = video()
    syncVideo(v, { ...base, restartToken: 3 }, null, true)
    expect(v.currentTime).toBe(12)
  })

  it("does not rewind when only the volume or pause changes after a restart", () => {
    const v = video()
    let applied = syncVideo(v, base, null, true)
    applied = syncVideo(v, { ...base, restartToken: 1 }, applied, true)
    expect(v.currentTime).toBe(0)
    v.currentTime = 40
    applied = syncVideo(v, { ...base, restartToken: 1, volume: 0.5 }, applied, true)
    syncVideo(v, { ...base, restartToken: 1, volume: 0.5, paused: true }, applied, true)
    expect(v.currentTime).toBe(40)
    expect(v.volume).toBe(0.5)
    expect(v.pause).toHaveBeenCalled()
  })

  it("plays from a seek or restart that unpauses a clip held at its end", () => {
    const v = video()
    const applied = syncVideo(v, { ...base, paused: true }, null, false)
    ;(v as { ended: boolean }).ended = true
    syncVideo(v, { ...base, paused: false, seekToken: 1, seekTime: 4 }, applied, false)
    expect(v.currentTime).toBe(4)
    expect(v.play).toHaveBeenCalledTimes(1)

    v.play.mockClear()
    v.currentTime = 12
    syncVideo(v, { ...base, inPoint: 1, paused: false, restartToken: 1 }, applied, false)
    expect(v.currentTime).toBe(1)
    expect(v.play).toHaveBeenCalled()
  })

  it("does not play past the out-point when resumed there", () => {
    const v = video()
    const applied = syncVideo(v, { ...base, outPoint: 12, paused: true }, null, false)
    syncVideo(v, { ...base, outPoint: 12, paused: false }, applied, false)
    expect(v.play).not.toHaveBeenCalled()
    expect(v.currentTime).toBe(12)
  })

  it("loops from the trim start when resumed at the end", () => {
    const v = video()
    let applied = syncVideo(
      v,
      { ...base, loop: true, inPoint: 3, outPoint: 12, paused: true },
      null,
      false,
    )
    syncVideo(v, { ...base, loop: true, inPoint: 3, outPoint: 12, paused: false }, applied, false)
    expect(v.currentTime).toBe(3)
    expect(v.play).toHaveBeenCalledTimes(1)

    v.play.mockClear()
    v.currentTime = 20
    ;(v as { ended: boolean }).ended = true
    applied = syncVideo(v, { ...base, loop: true, inPoint: 3, paused: true }, null, false)
    syncVideo(v, { ...base, loop: true, inPoint: 3, paused: false }, applied, false)
    expect(v.currentTime).toBe(3)
    expect(v.play).toHaveBeenCalledTimes(1)
  })

  it("makes no seek or restart before the clip has loaded", () => {
    const v = Object.assign(video(), { readyState: 0 })
    let applied = syncVideo(v, { ...base, inPoint: 5 }, null, false)
    applied = syncVideo(v, { ...base, inPoint: 5, restartToken: 1 }, applied, false)
    syncVideo(v, { ...base, restartToken: 1, seekToken: 2, seekTime: 30 }, applied, false)
    expect(v.currentTime).toBe(12)
    expect(v.play).toHaveBeenCalled()
  })

  it("stops a seek to the end just before it, where there is a picture to show", () => {
    const v = Object.assign(video(), { duration: 20 })
    const applied = syncVideo(v, base, null, false)
    syncVideo(v, { ...base, seekToken: 1, seekTime: 20 }, applied, false)
    expect(v.currentTime).toBeCloseTo(19.95)
    Object.assign(v, { duration: 0.01 })
    syncVideo(v, { ...base, seekToken: 2, seekTime: 20 }, applied, false)
    expect(v.currentTime).toBe(0)
  })

  it("restarts at the in-point and seeks on a new seek token", () => {
    const v = video()
    let applied = syncVideo(v, { ...base, inPoint: 5 }, null, false)
    applied = syncVideo(v, { ...base, inPoint: 5, restartToken: 1 }, applied, false)
    expect(v.currentTime).toBe(5)
    syncVideo(
      v,
      { ...base, inPoint: 5, restartToken: 1, seekToken: 1, seekTime: 30 },
      applied,
      false,
    )
    expect(v.currentTime).toBe(30)
  })
})

describe("a looping player that never starts again", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("window", { __HARK_MEDIA__: "http://127.0.0.1:41234/tok" })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /** A player that stopped at its end. */
  const player = () => {
    const v = {
      currentTime: 10,
      isConnected: true,
      paused: true,
      play: vi.fn(() => Promise.resolve(void (v.paused = false))),
      pause: vi.fn(() => void (v.paused = true)),
    }
    return v
  }
  type Player = ReturnType<typeof player>
  const el = (v: Player) => v as unknown as HTMLVideoElement
  /** Time goes by and the picture moves with it. */
  const plays = (v: Player, seconds: number) => {
    for (let i = 0; i < seconds * 10; i++) {
      v.currentTime += 0.1
      vi.advanceTimersByTime(100)
    }
  }
  /** Time goes by and the picture stands still. */
  const stands = (seconds: number) => void vi.advanceTimersByTime(seconds * 1000)
  const loop = video({ loop: true })
  const trimmed = video({ loop: true, inPoint: 2, outPoint: 8 })

  it("is paused and played again until it moves", () => {
    const v = player()
    loopFromStart(el(v), loop)
    v.play.mockClear()
    stands(1)
    expect(v.pause).toHaveBeenCalledTimes(1)
    expect(v.play).toHaveBeenCalledTimes(1)
    expect(v.paused).toBe(false)
    stands(1)
    expect(v.pause).toHaveBeenCalledTimes(2)
    plays(v, 5)
    expect(v.pause).toHaveBeenCalledTimes(2)
  })

  it("is freed again when it stands still long after the loop", () => {
    const v = player()
    loopFromStart(el(v), loop)
    plays(v, 60)
    expect(v.pause).not.toHaveBeenCalled()
    stands(2)
    expect(v.pause).toHaveBeenCalled()
  })

  it("is not watched where the fault is not", () => {
    vi.stubGlobal("window", {})
    const v = player()
    loopFromStart(el(v), loop)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("is freed when it stands still somewhere else than its start", () => {
    const v = player()
    loopFromStart(el(v), loop)
    v.currentTime = 10
    stands(2)
    expect(v.pause).toHaveBeenCalledTimes(1)
  })

  it("is freed at an out-point too", () => {
    const v = Object.assign(player(), { paused: false })
    loopFromOut(el(v), trimmed)
    expect(v.currentTime).toBe(2)
    expect(v.paused).toBe(false)
    v.pause.mockClear()
    v.play.mockClear()
    stands(1)
    expect(v.pause).toHaveBeenCalledTimes(1)
    expect(v.play).toHaveBeenCalledTimes(1)
  })

  it("is left alone once it has ended", () => {
    const v = Object.assign(player(), { ended: false })
    loopFromStart(el(v), loop)
    v.ended = true
    stands(60)
    expect(v.pause).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("is not touched when it plays on, however short the loop", () => {
    const v = player()
    for (let i = 0; i < 20; i++) {
      v.paused = true
      loopFromStart(el(v), loop)
      plays(v, 0.5)
    }
    plays(v, 5)
    expect(v.pause).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
  })

  it("stays paused when the operator pauses it, or when it was paused already", () => {
    const v = player()
    loopFromStart(el(v), loop)
    v.play.mockClear()
    v.pause()
    stands(60)
    expect(v.play).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    v.currentTime = 9
    loopFromOut(el(v), trimmed)
    expect(v.currentTime).toBe(2)
    expect(vi.getTimerCount()).toBe(0)
    expect(v.play).not.toHaveBeenCalled()
  })

  it("is let go once it is out of the page", () => {
    const v = player()
    loopFromStart(el(v), loop)
    v.isConnected = false
    stands(60)
    expect(v.pause).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
