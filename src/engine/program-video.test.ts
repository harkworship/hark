// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { scheduleActions } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { mountProgramVideo, startProgramVideo } from "./program-video"
import { getProgress } from "./program-progress"
import type { MediaItem } from "@/types"
import type { TransitionSpec } from "@/types/transition"

const clip = (patch: Partial<MediaItem> = {}): MediaItem => ({
  id: "v1",
  kind: "video",
  src: "asset://clip.mp4",
  path: "/clip.mp4",
  name: "clip",
  fit: "cover",
  loop: false,
  mute: false,
  ...patch,
})

/** jsdom has no media pipeline, so time and duration are set by hand. */
function el(): HTMLVideoElement {
  const v = document.querySelector("video")
  if (!v) throw new Error("no program video")
  return v
}

function playTo(seconds: number, duration = 10) {
  const v = el()
  Object.defineProperty(v, "currentTime", { value: seconds, writable: true, configurable: true })
  Object.defineProperty(v, "duration", { value: duration, configurable: true })
  v.dispatchEvent(new Event("timeupdate"))
}

describe("program video", () => {
  let stop: () => void

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: null })
    stop = startProgramVideo()
  })

  afterEach(() => {
    stop()
    vi.restoreAllMocks()
  })

  it("loads the live video and reports its progress", () => {
    useBroadcastStore.setState({ programMedia: clip() })
    expect(el().getAttribute("src")).toBe("asset://clip.mp4")
    playTo(3)
    expect(getProgress()).toEqual({ currentTime: 3, duration: 10 })
    useBroadcastStore.setState({ programMedia: null })
    expect(getProgress()).toEqual({ currentTime: 0, duration: 0 })
  })

  it("wraps a looping clip trimmed only at the start instead of ending it", () => {
    useBroadcastStore.setState({ programMedia: clip({ loop: true, inPoint: 2, onEnd: "black" }) })
    expect(el().loop).toBe(false)
    playTo(9.9)
    el().dispatchEvent(new Event("ended"))
    expect(el().currentTime).toBe(2)
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
    expect(useBroadcastStore.getState().programMedia).not.toBeNull()
  })

  it("blacks the screen at the end when asked, with no monitor mounted", () => {
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "black" }) })
    el().dispatchEvent(new Event("ended"))
    expect(useBroadcastStore.getState().programMedia).toBeNull()
    expect(el().hasAttribute("src")).toBe(false)
  })

  it("advances once at the trimmed out-point", () => {
    const advance = vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "next", outPoint: 5 }) })
    playTo(5)
    playTo(5.2)
    expect(advance).toHaveBeenCalledTimes(1)
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  })

  it("runs the end behavior again after a seek back", () => {
    const advance = vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "next" }) })
    el().dispatchEvent(new Event("ended"))
    el().dispatchEvent(new Event("seeking"))
    el().dispatchEvent(new Event("ended"))
    expect(advance).toHaveBeenCalledTimes(2)
  })

  it("wraps a trimmed loop instead of ending", () => {
    const advance = vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {})
    useBroadcastStore.setState({
      programMedia: clip({ loop: true, onEnd: "next", inPoint: 2, outPoint: 5 }),
    })
    playTo(5)
    expect(el().currentTime).toBe(2)
    expect(advance).not.toHaveBeenCalled()
  })

  it("keeps one element when the monitor mounts and unmounts", () => {
    useBroadcastStore.setState({ programMedia: clip() })
    const v = el()
    const box = document.createElement("div")
    document.body.appendChild(box)
    const unmount = mountProgramVideo(box)
    expect(v.parentElement).toBe(box)
    unmount?.()
    expect(v.parentElement).not.toBe(box)
    expect(v.isConnected).toBe(true)
    box.remove()
  })

  describe("with a fade", () => {
    const fade: TransitionSpec = {
      type: "fade",
      durationMs: 2000,
      easing: "ease-in-out",
      direction: "up",
    }

    beforeEach(() => {
      vi.useFakeTimers()
      useSettingsStore.setState({ defaultTransition: fade })
      useBroadcastStore.setState({ programTransition: fade })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it("holds a short clip on its start frame until the output has faded it in", () => {
      const advance = vi.spyOn(scheduleActions, "liveAdvance").mockImplementation(() => {})
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      // A one second clip behind a two second fade out and fade in.
      useBroadcastStore.getState().setPreview(null, clip({ onEnd: "next" }))
      useBroadcastStore.getState().take()
      expect(play).not.toHaveBeenCalled()
      vi.advanceTimersByTime(3999)
      expect(play).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(play).toHaveBeenCalledTimes(1)
      expect(advance).not.toHaveBeenCalled()
      el().dispatchEvent(new Event("ended"))
      el().dispatchEvent(new Event("ended"))
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("keeps holding through a settings change, then plays", () => {
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      useBroadcastStore.getState().setProgram(null, clip())
      useBroadcastStore.getState().setProgramMedia({ volume: 0.5, restartToken: 1 })
      vi.advanceTimersByTime(1000)
      expect(play).not.toHaveBeenCalled()
      vi.advanceTimersByTime(3000)
      expect(play).toHaveBeenCalledTimes(1)
    })

    it("stays paused after the hold when the operator paused during it", () => {
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      useBroadcastStore.getState().setProgram(null, clip())
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      vi.advanceTimersByTime(4000)
      expect(play).not.toHaveBeenCalled()
    })

    it("does not let an older clip's hold start a newer clip early", () => {
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      useBroadcastStore.getState().setProgram(null, clip())
      vi.advanceTimersByTime(1000)
      useBroadcastStore.getState().setProgram(null, clip({ id: "v2", src: "asset://two.mp4" }))
      vi.advanceTimersByTime(3000)
      expect(play).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(play).toHaveBeenCalledTimes(1)
      expect(el().getAttribute("src")).toBe("asset://two.mp4")
    })

    it("starts at once with no transition", () => {
      const cut: TransitionSpec = { ...fade, type: "none" }
      useSettingsStore.setState({ defaultTransition: cut })
      useBroadcastStore.setState({ programTransition: cut })
      useBroadcastStore.getState().setProgram(null, clip())
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
    })
  })

  it("ignores images", () => {
    useBroadcastStore.setState({ programMedia: clip({ kind: "image" }) })
    expect(el().hasAttribute("src")).toBe(false)
  })
})
