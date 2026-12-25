// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
const handlers = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>())
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  }),
  emit: vi.fn(() => Promise.resolve()),
}))

import { invoke } from "@tauri-apps/api/core"
import { currentMediaRev, currentMediaTake, useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { MEDIA_ENDED, MEDIA_STARTED, ROOM_ANSWERED } from "@/lib/screens"
import { scheduleActions } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"
import { mountProgramVideo, startProgramVideo } from "./program-video"
import { getProgress, programEnded } from "./program-progress"
import { island } from "./island"
import { restartRoom, watchRoomPage } from "./room-page"
import { startUnhandledWatch } from "./unhandled"
import { clipsLoaded, setMediaState } from "@/test/media-element"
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

/** The live clip's playback revision now. */
const rev = currentMediaRev

/** The output window says its player for this take of a clip has started. */
function outputStarted(id = "v1", take = currentMediaTake(), at = 0, r = rev()) {
  handlers.get(MEDIA_STARTED)?.({ payload: { id, take, rev: r, at } })
}

/** The output window says its player played this take of a clip to the end. */
function outputEnded(id = "v1", take = currentMediaTake(), r = rev()) {
  handlers.get(MEDIA_ENDED)?.({ payload: { id, take, rev: r } })
}

/** The room's page starts again, and answers with the newest frame. */
async function roomStartsAgain() {
  onTestFinished(watchRoomPage())
  const back = restartRoom()
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("restart_live_output"))
  handlers.get(ROOM_ANSWERED)?.({ payload: Infinity })
  await expect(back).resolves.toBe(true)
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
    clipsLoaded()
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
    // The next clip starts at nothing, not at the last one's place.
    useBroadcastStore.setState({ programMedia: clip({ id: "v2", src: "asset://two.mp4" }) })
    expect(getProgress()).toEqual({ currentTime: 0, duration: 0 })
    playTo(4)
    useBroadcastStore.setState({ programMedia: null })
    expect(getProgress()).toEqual({ currentTime: 0, duration: 0 })
  })

  it("takes a late tick from a clip that just left the screen without a word", () => {
    island.reset()
    const stopWatch = startUnhandledWatch()
    onTestFinished(() => {
      stopWatch()
      island.reset()
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ outPoint: 8 }) })
    playTo(4)
    useBroadcastStore.setState({ programMedia: null })
    // The browser queued this one before the clip was taken down.
    playTo(4.2)
    expect(island.get().notice).toBeNull()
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
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "next", outPoint: 5 }) })
    playTo(5)
    playTo(5.2)
    expect(advance).toHaveBeenCalledTimes(1)
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  })

  it("holds a blanked clip's place, and the same place when Blank is pressed again at once", () => {
    const { setProgram, toggleBlack } = useBroadcastStore.getState()
    const place = () => useBroadcastStore.getState().programMedia?.seekTime
    setProgram(null, clip({ inPoint: 2 }))
    // Its length isn't known yet, so nor is its place.
    toggleBlack()
    toggleBlack()
    expect(place()).toBeUndefined()
    playTo(7)
    toggleBlack()
    toggleBlack()
    expect(place()).toBe(7)

    // The clip loads again, so it has no length and stands at 0.
    setMediaState(el(), { duration: NaN })
    el().currentTime = 0
    toggleBlack()
    toggleBlack()
    expect(place()).toBe(7)
  })

  it("brings a clip that stopped at its out-point back there, not past it", () => {
    const { setProgram, toggleBlack } = useBroadcastStore.getState()
    setProgram(null, clip({ outPoint: 5 }))
    playTo(5.2)
    toggleBlack()
    toggleBlack()
    expect(useBroadcastStore.getState().programMedia?.seekTime).toBe(5)
  })

  it("has a room page that starts again go on from where the clip is", async () => {
    vi.mocked(invoke).mockClear()
    useBroadcastStore.getState().setProgram(null, clip({ inPoint: 2 }))
    playTo(7)
    await roomStartsAgain()
    const [frame, restart] = vi.mocked(invoke).mock.calls.slice(-2)
    expect(frame).toMatchObject([
      "set_live_output",
      { payload: { media: { seekTime: 7, seekToken: expect.any(Number) as number } } },
    ])
    expect(restart).toEqual(["restart_live_output"])
    expect(useBroadcastStore.getState().programMedia?.paused).toBeFalsy()
  })

  it("has a room page that starts again keep a clip that had ended on its last picture", async () => {
    vi.mocked(invoke).mockClear()
    useBroadcastStore.getState().setProgram(null, clip())
    playTo(10)
    el().dispatchEvent(new Event("ended"))
    await roomStartsAgain()
    expect(useBroadcastStore.getState().programMedia).toMatchObject({
      paused: true,
      ended: true,
      seekTime: 10,
    })
    expect(programEnded()).toBe(true)
  })

  it("starts a clip put on screen after Blank from its start", () => {
    const { setProgram, toggleBlack } = useBroadcastStore.getState()
    setProgram(null, clip({ inPoint: 2 }))
    playTo(7)
    toggleBlack()
    setProgram(null, clip({ inPoint: 2 }))
    el().currentTime = 0
    el().dispatchEvent(new Event("loadedmetadata"))
    expect(el().currentTime).toBe(2)
  })

  it.each(["next", "black"] as const)(
    "brings a clip that had ended back on its last frame, without running its end (%s) again",
    (onEnd) => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      const { setProgram, toggleBlack } = useBroadcastStore.getState()
      setProgram(null, clip({ onEnd: "next" }))
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      expect(advance).toHaveBeenCalledTimes(1)
      useBroadcastStore.getState().setProgramMedia({ onEnd })

      // Twice, since the second Blank holds a clip that came back ended.
      for (let press = 0; press < 2; press++) {
        toggleBlack()
        toggleBlack()
        expect(programEnded()).toBe(true)
        // It loads, goes back to where it was and ends there.
        el().dispatchEvent(new Event("loadedmetadata"))
        // A seek to the end itself draws no picture, so it stops just before.
        expect(el().currentTime).toBeCloseTo(9.95)
        el().dispatchEvent(new Event("seeking"))
        el().dispatchEvent(new Event("ended"))
        expect(advance).toHaveBeenCalledTimes(1)
        expect(useBroadcastStore.getState().programMedia).not.toBeNull()
        expect(programEnded()).toBe(true)
      }

      // Play again runs the clip, so its end counts again.
      useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
      el().dispatchEvent(new Event("seeking"))
      expect(programEnded()).toBe(false)
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      expect(advance).toHaveBeenCalledTimes(onEnd === "next" ? 2 : 1)
      expect(useBroadcastStore.getState().programMedia === null).toBe(onEnd === "black")
    },
  )

  it.each(["Play again", "Show"])(
    "runs the end again after %s sets a clip going that Blank brought back ended, before it has loaded",
    async (press) => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      const { setProgram, toggleBlack } = useBroadcastStore.getState()
      setProgram(null, clip())
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore.getState().setProgramMedia({ onEnd: "next" })
      toggleBlack()
      toggleBlack()
      // Not loaded yet, so going back to the start is no seek.
      if (press === "Show") {
        setProgram(null, clip({ onEnd: "next" }))
        await Promise.resolve()
      } else useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
      expect(programEnded()).toBe(false)
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      expect(advance).toHaveBeenCalledTimes(1)
      expect(programEnded()).toBe(true)
    },
  )

  it("offers Pause once Loop sets a clip going that came back from Blank ended", () => {
    useBroadcastStore.getState().setProgram(null, clip({ outPoint: 5 }))
    playTo(5)
    useBroadcastStore.getState().toggleBlack()
    useBroadcastStore.getState().toggleBlack()
    useBroadcastStore.getState().setProgramMedia({ outPoint: 8 })
    expect(programEnded()).toBe(true)
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    expect(programEnded()).toBe(false)
  })

  describe("Show of the clip that is already on screen", () => {
    const showAgain = () => {
      useBroadcastStore.getState().setPreview(null, clip({ inPoint: 2 }))
      useBroadcastStore.getState().take()
      return Promise.resolve()
    }

    it("plays it again from the start once it has ended", async () => {
      useBroadcastStore.getState().setProgram(null, clip({ inPoint: 2 }))
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      await showAgain()
      expect(useBroadcastStore.getState().programMedia?.restartToken).toBeGreaterThan(0)
      expect(el().currentTime).toBe(2)
      expect(programEnded()).toBe(false)
    })

    it("plays the very same item again too", async () => {
      const same = clip({ inPoint: 2 })
      useBroadcastStore.getState().setProgram(null, same)
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore.getState().setProgram(null, same)
      await Promise.resolve()
      expect(el().currentTime).toBe(2)
    })

    it("leaves one that is still playing where it is", async () => {
      useBroadcastStore.getState().setProgram(null, clip({ inPoint: 2 }))
      playTo(7)
      await showAgain()
      expect(el().currentTime).toBe(7)
    })

    it("does not bring it back when something else was shown right after", async () => {
      useBroadcastStore.getState().setProgram(null, clip())
      playTo(10)
      el().dispatchEvent(new Event("ended"))
      const shown = showAgain()
      useBroadcastStore.getState().clearProgram()
      await shown
      expect(useBroadcastStore.getState().programMedia).toBeNull()
    })
  })

  it("comes back from Blank ended when its out-point had moved later, so nothing runs on", () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ outPoint: 5 }))
    playTo(5)
    useBroadcastStore.getState().setProgramMedia({ outPoint: 8, onEnd: "next" })
    useBroadcastStore.getState().toggleBlack()
    useBroadcastStore.getState().toggleBlack()
    expect(programEnded()).toBe(true)
    el().dispatchEvent(new Event("ended"))
    expect(advance).not.toHaveBeenCalled()
  })

  it("frees the clip when it stands still while it says it plays", () => {
    vi.stubGlobal("__HARK_MEDIA__", "http://127.0.0.1:1/t")
    vi.useFakeTimers()
    try {
      useBroadcastStore.getState().setProgram(null, clip())
      setMediaState(el(), { paused: false })
      el().dispatchEvent(new Event("playing"))
      const pause = vi.mocked(HTMLMediaElement.prototype.pause)
      pause.mockClear()
      vi.advanceTimersByTime(1000)
      expect(pause).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it("marks a held clip ended at its end, and clears it on a seek back", () => {
    useBroadcastStore.setState({ programMedia: clip() })
    expect(programEnded()).toBe(false)
    el().dispatchEvent(new Event("ended"))
    expect(programEnded()).toBe(true)
    el().dispatchEvent(new Event("seeking"))
    expect(programEnded()).toBe(false)
  })

  it("offers Pause again as soon as Play again restarts a held clip", () => {
    useBroadcastStore.setState({ programMedia: clip() })
    el().dispatchEvent(new Event("ended"))
    expect(programEnded()).toBe(true)
    useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
    expect(programEnded()).toBe(false)
  })

  it("keeps a held clip ended when its out-point moves later, since nothing plays", () => {
    useBroadcastStore.setState({ programMedia: clip({ outPoint: 5 }) })
    playTo(5)
    expect(programEnded()).toBe(true)
    useBroadcastStore.getState().setProgramMedia({ outPoint: 8 })
    expect(programEnded()).toBe(true)
  })

  it("keeps a held clip ended when Loop goes on after its out-point moved, since nothing plays", () => {
    useBroadcastStore.setState({ programMedia: clip({ outPoint: 5 }) })
    playTo(5)
    useBroadcastStore.getState().setProgramMedia({ outPoint: 8 })
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    expect(programEnded()).toBe(true)
    // Play again still clears it.
    useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
    expect(programEnded()).toBe(false)
  })

  it("clears the end when Loop goes on, even with this copy short of its end", () => {
    useBroadcastStore.setState({ programMedia: clip() })
    el().dispatchEvent(new Event("ended"))
    playTo(4)
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    expect(programEnded()).toBe(false)
  })

  it("runs the end behavior again after a seek back", () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "next" }) })
    el().dispatchEvent(new Event("ended"))
    el().dispatchEvent(new Event("seeking"))
    el().dispatchEvent(new Event("ended"))
    expect(advance).toHaveBeenCalledTimes(2)
  })

  it("ends a clip resumed at its out-point without playing past it", () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "next", outPoint: 5 }) })
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    // Scrubbed past the out-point while paused.
    playTo(8)
    expect(advance).not.toHaveBeenCalled()
    vi.mocked(HTMLMediaElement.prototype.play).mockClear()
    useBroadcastStore.getState().setProgramMedia({ paused: false })
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("does not end a clip the Restart button resumes from its end", () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.setState({ programMedia: clip({ onEnd: "next" }) })
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    // `ended` stays true until the restart's seek lands.
    setMediaState(el(), { ended: true })
    useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
    expect(advance).not.toHaveBeenCalled()
  })

  it("wraps a trimmed loop instead of ending", () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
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

  describe("with the output open", () => {
    const fade = (durationMs: number): TransitionSpec => ({
      type: "fade",
      durationMs,
      easing: "ease-in-out",
      direction: "up",
    })
    const play = () => vi.mocked(HTMLMediaElement.prototype.play)

    beforeEach(() => {
      vi.useFakeTimers()
      useOutputStore.setState({ outputOpen: true })
      useSettingsStore.setState({ defaultTransition: fade(2000) })
      useBroadcastStore.setState({ programTransition: fade(2000) })
    })

    afterEach(() => {
      useOutputStore.setState({ outputOpen: false })
      vi.useRealTimers()
    })

    it("holds a short clip on its start frame until the output starts it", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setPreview(null, clip({ onEnd: "next" }))
      useBroadcastStore.getState().take()
      vi.advanceTimersByTime(4000)
      expect(play()).not.toHaveBeenCalled()
      outputStarted()
      expect(play()).toHaveBeenCalledTimes(1)
      expect(advance).not.toHaveBeenCalled()
      el().dispatchEvent(new Event("ended"))
      outputEnded()
      el().dispatchEvent(new Event("ended"))
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("keeps holding when the seek to the in-point lands during the hold", () => {
      useBroadcastStore.getState().setPreview(null, clip({ inPoint: 3 }))
      useBroadcastStore.getState().take()
      // Loading the clip seeks it to its in-point while it waits for the output.
      el().dispatchEvent(new Event("loadedmetadata"))
      el().dispatchEvent(new Event("seeking"))
      expect(play()).not.toHaveBeenCalled()
      outputStarted()
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("runs the end behavior when the output's player ends, not this copy", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      // The output's player buffered on the way, so this copy ends first.
      el().dispatchEvent(new Event("ended"))
      vi.advanceTimersByTime(9_999)
      expect(advance).not.toHaveBeenCalled()
      outputEnded("v1", currentMediaTake() - 1)
      outputEnded("other")
      expect(advance).not.toHaveBeenCalled()
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(10_000)
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("falls back to this copy's end when the output's end never comes", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      playTo(5)
      playTo(5.2)
      vi.advanceTimersByTime(9_999)
      expect(advance).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("still ends when Mute is pressed while it waits for the output's end", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore.getState().setProgramMedia({ mute: true })
      expect(advance).not.toHaveBeenCalled()
      vi.advanceTimersByTime(10_000)
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("lets the next clip play through when it airs while the last one waits for its end", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore
        .getState()
        .setProgram(null, clip({ id: "v2", src: "asset://two.mp4", onEnd: "next" }))
      outputStarted("v2")
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
      outputEnded("v2")
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("stops waiting for the output's end after a seek back", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      el().dispatchEvent(new Event("ended"))
      el().dispatchEvent(new Event("seeking"))
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
    })

    it("drops an output end sent before a seek back", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      // The output's player reaches the end and sends it.
      const sent = rev()
      // Before it lands, the operator seeks back.
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 2 })
      el().dispatchEvent(new Event("seeking"))
      outputEnded("v1", currentMediaTake(), sent)
      expect(advance).not.toHaveBeenCalled()
      // The same after a restart.
      const beforeRestart = rev()
      useBroadcastStore.getState().setProgramMedia({ restartToken: 1 })
      el().dispatchEvent(new Event("seeking"))
      outputEnded("v1", currentMediaTake(), beforeRestart)
      expect(advance).not.toHaveBeenCalled()
      // The output plays to the end again after the restart.
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("plays again after a seek back from the out-point", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      // This copy reaches the out-point first and pauses itself.
      playTo(5)
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 2 })
      el().dispatchEvent(new Event("seeking"))
      expect(play()).toHaveBeenCalled()
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
    })

    it("stays paused after a seek back when the operator paused it", () => {
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 2 })
      el().dispatchEvent(new Event("seeking"))
      expect(play()).not.toHaveBeenCalled()
    })

    it("ignores the output's player while the output is hidden", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      // Hidden during the transition, so this copy plays at once.
      useOutputStore.setState({ outputOpen: false })
      expect(play()).toHaveBeenCalledTimes(1)
      playTo(6)
      // The hidden player finishes the transition later and starts at 0.
      outputStarted("v1", currentMediaTake(), 0)
      expect(el().currentTime).toBe(6)
      expect(play()).toHaveBeenCalledTimes(1)
      outputEnded()
      expect(advance).not.toHaveBeenCalled()
    })

    it("keeps where it is when a start sent before a seek lands late", () => {
      useOutputStore.setState({ outputOpen: false })
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      playTo(7)
      useOutputStore.setState({ outputOpen: true })
      const sent = rev()
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 5 })
      outputStarted("v1", currentMediaTake(), 0, sent)
      expect(el().currentTime).toBe(5)
    })

    it("does not end a paused clip scrubbed past its out-point", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      playTo(8)
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
      // Played again, it ends as normal.
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      playTo(8.2)
      vi.advanceTimersByTime(10_000)
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("plays from the trim start when Loop goes on while it waits for the output's end", () => {
      useBroadcastStore
        .getState()
        .setProgram(null, clip({ onEnd: "black", inPoint: 2, outPoint: 5 }))
      outputStarted()
      // This copy reaches its out-point while the output's player is still playing.
      playTo(5)
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      expect(el().currentTime).toBe(2)
      expect(play().mock.contexts).toContain(el())
    })

    it("plays again when Loop goes on after this copy ended and waits for the output's end", () => {
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "black" }))
      outputStarted()
      // Browsers report the end as currentTime === duration, and `ended`
      // turns false once native loop goes on.
      playTo(10)
      setMediaState(el(), { ended: true, paused: true })
      el().dispatchEvent(new Event("ended"))
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      expect(el().loop).toBe(true)
      expect(el().currentTime).toBe(0)
      expect(play().mock.contexts).toContain(el())
    })

    it("plays a held last frame of an untrimmed clip again when Loop goes on", () => {
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold" }))
      outputStarted()
      playTo(10)
      setMediaState(el(), { ended: true, paused: true })
      el().dispatchEvent(new Event("ended"))
      outputEnded()
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      expect(el().currentTime).toBe(0)
      expect(play().mock.contexts).toContain(el())
    })

    it("does not play a clip paused in the same change that turns Loop on while it waits", () => {
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "black", outPoint: 5 }))
      outputStarted()
      playTo(5)
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ loop: true, paused: true })
      expect(play()).not.toHaveBeenCalled()
    })

    it("plays a held last frame from the trim start when Loop goes on, as the output does", () => {
      useBroadcastStore
        .getState()
        .setProgram(null, clip({ onEnd: "hold", inPoint: 2, outPoint: 5 }))
      outputStarted()
      playTo(5)
      outputEnded()
      play().mockClear()
      // The output's player wraps from its end, so the monitor does too.
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      expect(el().currentTime).toBe(2)
      expect(play().mock.contexts).toContain(el())
    })

    it("keeps a held last frame the operator paused when Loop goes on", () => {
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", outPoint: 5 }))
      outputStarted()
      playTo(5)
      outputEnded()
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      expect(el().currentTime).toBe(5)
      expect(play()).not.toHaveBeenCalled()
    })

    it("does not play ahead of the room when Loop goes on at the out-point during the hold", () => {
      useBroadcastStore.getState().setPreview(null, clip({ onEnd: "black", outPoint: 5 }))
      useBroadcastStore.getState().take()
      // Scrubbed to the out-point before the output's player has started.
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 5 })
      playTo(5)
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      expect(play()).not.toHaveBeenCalled()
      expect(el().currentTime).toBe(5)
    })

    it("plays on when the out-point moves later while it waits for the output's end", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      // This copy reaches the out-point while the output's player lags.
      playTo(5)
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ outPoint: 20 })
      expect(play().mock.contexts).toContain(el())
      // The old fallback would cut the room's clip short.
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
      playTo(20, 30)
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("plays on when the trim is cleared while it waits for the output's end", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore
        .getState()
        .setProgram(null, clip({ onEnd: "next", inPoint: 1, outPoint: 5 }))
      outputStarted()
      playTo(5)
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ inPoint: undefined, outPoint: undefined })
      expect(play().mock.contexts).toContain(el())
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
    })

    it("does not end on resume when the out-point moved later during the pause", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      playTo(4.9)
      // Paused as the output's player reaches the out-point.
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      useBroadcastStore.getState().setProgramMedia({ outPoint: 20 })
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      await Promise.resolve()
      expect(advance).not.toHaveBeenCalled()
      expect(play().mock.contexts).toContain(el())
      // The output plays on to the new out-point and ends there.
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("does not end on resume when the trim was cleared during the pause", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      playTo(4.9)
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      useBroadcastStore.getState().setProgramMedia({ inPoint: undefined, outPoint: undefined })
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      await Promise.resolve()
      expect(advance).not.toHaveBeenCalled()
    })

    it("still ends on resume when the out-point moved earlier during the pause", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 5 }))
      outputStarted()
      playTo(4.9)
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      // The output's player is past the new out-point, so it has nothing left.
      useBroadcastStore.getState().setProgramMedia({ outPoint: 4 })
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      await Promise.resolve()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("stays on a natural end when an out-point past it is cleared", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      // The out-point sits past the file's real end.
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 12 }))
      outputStarted()
      playTo(10)
      setMediaState(el(), { ended: true })
      el().dispatchEvent(new Event("ended"))
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ outPoint: undefined })
      // Play on an ended player would start the clip again from 0.
      expect(play()).not.toHaveBeenCalled()
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("does not play ahead of the room when the out-point moves later during the hold", () => {
      useBroadcastStore.getState().setPreview(null, clip({ onEnd: "black", outPoint: 5 }))
      useBroadcastStore.getState().take()
      // Scrubbed to the out-point before the output's player has started.
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 5 })
      playTo(5)
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ outPoint: 20 })
      expect(play()).not.toHaveBeenCalled()
    })

    it("runs a new end behavior at a later out-point after the old end held", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", outPoint: 5 }))
      outputStarted()
      playTo(5)
      outputEnded()
      // The last frame holds. The operator pauses, extends the clip, sets Next, and plays on.
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      useBroadcastStore.getState().setProgramMedia({ outPoint: 8, onEnd: "next" })
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      await Promise.resolve()
      expect(advance).not.toHaveBeenCalled()
      playTo(8)
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("stops waiting for the output's end while the operator has it paused", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      // This copy ended while the output's player buffers.
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
      // Played again, the output reaches its end.
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      outputEnded()
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("does not run an output end that lands after Loop is turned on", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      // The output sends its end just before the operator turns Loop on.
      const sent = rev()
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      outputEnded("v1", currentMediaTake(), sent)
      expect(advance).not.toHaveBeenCalled()
    })

    it("stops waiting for the output's end when Loop is turned on", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "black" }))
      outputStarted()
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      vi.advanceTimersByTime(20_000)
      expect(advance).not.toHaveBeenCalled()
      expect(useBroadcastStore.getState().programMedia).not.toBeNull()
    })

    it("drops this copy's fallback end when Loop goes on and off before the output ends", () => {
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "black" }))
      outputStarted()
      // This copy ends while the output's player is still playing.
      el().dispatchEvent(new Event("ended"))
      vi.advanceTimersByTime(3_000)
      useBroadcastStore.getState().setProgramMedia({ loop: true })
      vi.advanceTimersByTime(3_000)
      useBroadcastStore.getState().setProgramMedia({ loop: false })
      // The fallback from before Loop went on would cut the room's clip short.
      vi.advanceTimersByTime(20_000)
      expect(useBroadcastStore.getState().programMedia).not.toBeNull()
      outputEnded()
      expect(useBroadcastStore.getState().programMedia).toBeNull()
    })

    it("does not run the last clip's paused end for the next clip taken", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      // The operator takes another clip, which plays.
      useBroadcastStore
        .getState()
        .setPreview(null, clip({ id: "v2", src: "asset://other.mp4", onEnd: "next" }))
      useBroadcastStore.getState().take()
      await Promise.resolve()
      expect(advance).not.toHaveBeenCalled()
      outputStarted("v2")
      outputEnded("v2")
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("runs an output end that came while paused when the operator resumes", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      expect(advance).not.toHaveBeenCalled()
      // This copy reached its end too, and play() would start it again.
      setMediaState(el(), { ended: true })
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      await Promise.resolve()
      expect(advance).toHaveBeenCalledTimes(1)
      expect(play()).not.toHaveBeenCalled()
    })

    it("drops an output end that came while paused once the operator seeks", async () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 2 })
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      await Promise.resolve()
      expect(advance).not.toHaveBeenCalled()
      // The restart button resumes in the same change.
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputEnded()
      useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
      await Promise.resolve()
      expect(advance).not.toHaveBeenCalled()
    })

    it("falls back to this copy's end when resumed at its end with no output end", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      el().dispatchEvent(new Event("ended"))
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      setMediaState(el(), { ended: true })
      play().mockClear()
      useBroadcastStore.getState().setProgramMedia({ paused: false })
      expect(play()).not.toHaveBeenCalled()
      vi.advanceTimersByTime(9_999)
      expect(advance).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("runs the end behavior at once when the output closes while it waits", () => {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
      outputStarted()
      el().dispatchEvent(new Event("ended"))
      useOutputStore.setState({ outputOpen: false })
      expect(advance).toHaveBeenCalledTimes(1)
    })

    it("goes to where the output started when the output starts late", () => {
      // Taken while the output was hidden, so this copy played at once.
      useOutputStore.setState({ outputOpen: false })
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", inPoint: 2 }))
      playTo(7)
      useOutputStore.setState({ outputOpen: true })
      play().mockClear()
      // Shown again, the output's player starts the take at its in-point.
      outputStarted("v1", currentMediaTake(), 2)
      expect(el().currentTime).toBe(2)
      expect(play()).toHaveBeenCalledTimes(1)
      // A start close to this copy's time leaves it alone.
      outputStarted("v1", currentMediaTake(), 2.3)
      expect(el().currentTime).toBe(2)
    })

    it("waits for the start event with a cut too", () => {
      useSettingsStore.setState({ defaultTransition: { ...fade(0), type: "none" } })
      useBroadcastStore.setState({ programTransition: { ...fade(0), type: "none" } })
      useBroadcastStore.getState().setProgram(null, clip())
      vi.advanceTimersByTime(1000)
      expect(play()).not.toHaveBeenCalled()
      outputStarted()
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("waits through a long exit when a short cue came between", () => {
      // A 5 s fade is still exiting on the output, a cue with a 100 ms fade
      // came between, and now a one second clip is taken.
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      useSettingsStore.setState({ defaultTransition: fade(100) })
      useBroadcastStore.setState({ programTransition: fade(100) })
      useBroadcastStore.getState().setPreview(null, clip({ onEnd: "next" }))
      useBroadcastStore.getState().take()
      vi.advanceTimersByTime(5100)
      expect(play()).not.toHaveBeenCalled()
      expect(advance).not.toHaveBeenCalled()
      outputStarted()
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("ignores a start event from an earlier take of the same clip", () => {
      useBroadcastStore.getState().setProgram(null, clip())
      const first = currentMediaTake()
      outputStarted("v1", first)
      useBroadcastStore.getState().clearProgram()
      play().mockClear()
      useBroadcastStore.getState().setProgram(null, clip())
      expect(currentMediaTake()).toBe(first + 1)
      outputStarted("v1", first)
      expect(play()).not.toHaveBeenCalled()
      outputStarted("other", first + 1)
      expect(play()).not.toHaveBeenCalled()
      outputStarted("v1", first + 1)
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("keeps holding through a settings change, then plays", () => {
      useBroadcastStore.getState().setProgram(null, clip())
      useBroadcastStore.getState().setProgramMedia({ volume: 0.5, restartToken: 1 })
      expect(play()).not.toHaveBeenCalled()
      outputStarted()
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("stays paused after the hold when the operator paused during it", () => {
      useBroadcastStore.getState().setProgram(null, clip())
      useBroadcastStore.getState().setProgramMedia({ paused: true })
      outputStarted()
      expect(play()).not.toHaveBeenCalled()
    })

    it("gives up waiting after the transitions plus ten seconds", () => {
      useBroadcastStore.getState().setProgram(null, clip())
      // The 2 s exit, the 2 s enter, then the margin.
      vi.advanceTimersByTime(13_999)
      expect(play()).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("gives the next clip its own wait, not what was left of the one before", () => {
      useBroadcastStore.getState().setProgram(null, clip())
      vi.advanceTimersByTime(12_000)
      useBroadcastStore.getState().setProgram(null, clip({ id: "v2" }))
      play().mockClear()
      // The first clip would have given up by now. The output is still
      // fading to the second, so this copy must not run ahead of the room.
      vi.advanceTimersByTime(3_000)
      expect(play()).not.toHaveBeenCalled()
      outputStarted("v2")
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("plays at once when the output closes during the hold", () => {
      useBroadcastStore.getState().setProgram(null, clip())
      useOutputStore.setState({ outputOpen: false })
      expect(play()).toHaveBeenCalledTimes(1)
    })

    it("plays at once with no output open, whatever the transitions", () => {
      useOutputStore.setState({ outputOpen: false })
      useBroadcastStore.setState({ programTransition: fade(5000) })
      useBroadcastStore.getState().setProgram(null, clip())
      expect(play()).toHaveBeenCalledTimes(1)
    })
  })

  it("ignores images", () => {
    useBroadcastStore.setState({ programMedia: clip({ kind: "image" }) })
    expect(el().hasAttribute("src")).toBe(false)
  })
})
