// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The main window's engine and the output window run in one document here.
// Frames the store sends wait in `sent` until the test delivers them, as the
// output mounts its player late. Events the output emits reach the engine.
const handlers = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>())
const sent = vi.hoisted(() => [] as unknown[])

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { payload?: unknown }) => {
    if (cmd === "set_live_output") sent.push(args?.payload)
    return Promise.resolve(null)
  },
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
  emit: (event: string, payload?: unknown) => {
    handlers.get(event)?.({ payload })
    return Promise.resolve()
  },
}))

import { useBroadcastStore } from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { startProgramVideo } from "@/engine/program-video"
import { scheduleActions } from "@/stores/schedule-store"
import { clipsLoaded, setMediaState } from "@/test/media-element"
import { LiveOutputView } from "./live-output-view"
import type { MediaItem } from "@/types"

const clip = (patch: Partial<MediaItem> = {}): MediaItem => ({
  id: "v1",
  kind: "video",
  src: "asset://clip.mp4",
  path: "/clip.mp4",
  name: "clip",
  fit: "cover",
  loop: false,
  mute: false,
  inPoint: 2,
  ...patch,
})

/** Hand the output window the last frame the store sent. */
async function deliver() {
  const payload = sent.at(-1)
  await act(async () => {
    handlers.get("live-output-changed")?.({ payload })
  })
}

describe("program video and output player together", () => {
  let root: Root
  let host: HTMLDivElement
  let stop: () => void
  const play = () => vi.mocked(HTMLMediaElement.prototype.play)

  /** The engine's copy, in its hidden holder. */
  const engine = () => {
    const v = document.querySelector<HTMLVideoElement>("body > div[aria-hidden] > video")
    if (!v) throw new Error("no program video")
    return v
  }
  /** The output's newest player. */
  const output = () => {
    const v = Array.from(host.querySelectorAll("video")).at(-1)
    if (!v) throw new Error("no output video")
    return v
  }
  const enginePlayed = () => play().mock.contexts.includes(engine())
  /** Set what jsdom's media element cannot change by itself. */
  const set = setMediaState

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
    clipsLoaded()
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
    sent.length = 0
    // A crossfade mounts the new frame beside the old one at once, where a
    // fade in jsdom would wait for animation frames that never come.
    useSettingsStore.setState({
      defaultTransition: { type: "crossfade", durationMs: 0, easing: "linear", direction: "up" },
    })
    useOutputStore.setState({ outputOpen: true })
    useBroadcastStore.setState({ programMedia: null })
    stop = startProgramVideo()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(<LiveOutputView />))
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    stop()
    useBroadcastStore.getState().clearProgram()
    useOutputStore.setState({ outputOpen: false })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("lands a seek made during the hold in both players", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    // The fade is still running, so the output has no player yet.
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 8 })
    expect(engine().currentTime).toBe(8)

    await deliver()
    expect(output().currentTime).toBe(8)
    // A seek only counts once the clip has loaded, so it is made again then.
    output().currentTime = 0
    output().dispatchEvent(new Event("loadedmetadata"))
    expect(output().currentTime).toBe(8)

    output().dispatchEvent(new Event("playing"))
    expect(enginePlayed()).toBe(true)
    expect(engine().currentTime).toBe(8)
  })

  it("starts a later take of the same clip without the last take's seek", async () => {
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    output().dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 8 })
    await deliver()
    expect(output().currentTime).toBe(8)

    useBroadcastStore.getState().clearProgram()
    await deliver()
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    // Whether the old player is still leaving and comes back, or has gone and
    // a new one mounts, depends on when the exit finishes. A new player sits at
    // 0 until its clip loads, so load it before checking where it starts.
    expect(output().currentTime).not.toBe(8)
    output().dispatchEvent(new Event("loadedmetadata"))
    expect(output().currentTime).toBe(2)
  })

  it.each([false, true])("comes back from Blank where it was, paused: %s", async (paused) => {
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    output().dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 8 })
    useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused })
    await deliver()
    // Both played on since the restart.
    for (const v of [engine(), output()]) {
      v.currentTime = 6.5
      set(v, { duration: 10 })
    }

    useBroadcastStore.getState().toggleBlack()
    await deliver()
    useBroadcastStore.getState().toggleBlack()
    play().mockClear()
    await deliver()
    expect(useBroadcastStore.getState().programMedia?.paused).toBe(paused)
    for (const v of [engine(), output()]) {
      // A new clip sits at 0 until it loads, and may drop a seek made before.
      v.currentTime = 0
      v.dispatchEvent(new Event("loadedmetadata"))
      expect(v.currentTime).toBe(6.5)
    }
    expect(play().mock.contexts.includes(output())).toBe(!paused)
    output().dispatchEvent(new Event("playing"))
    expect(enginePlayed()).toBe(!paused)
    expect(engine().currentTime).toBe(6.5)

    // It is one seek. The next take of the clip starts from the top.
    useBroadcastStore.getState().setProgramMedia({ restartToken: 1 })
    await deliver()
    expect(engine().currentTime).toBe(2)
    expect(output().currentTime).toBe(2)
  })

  // WebKitGTK plays a clip that stands at its end from the top again.
  it.each([
    ["Play again", { restartToken: 1, paused: false }, 2],
    ["a seek back", { seekToken: 1, seekTime: 4 }, 4],
    ["Loop", { loop: true }, 9.95],
  ] as const)(
    "keeps a clip that had ended still after Blank in both players, until %s",
    async (_, patch, from) => {
      useBroadcastStore.getState().setProgram(null, clip())
      await deliver()
      output().dispatchEvent(new Event("playing"))
      for (const v of [engine(), output()]) {
        v.currentTime = 10
        set(v, { duration: 10 })
      }
      output().dispatchEvent(new Event("ended"))

      useBroadcastStore.getState().toggleBlack()
      await deliver()
      useBroadcastStore.getState().toggleBlack()
      play().mockClear()
      await deliver()
      for (const v of [engine(), output()]) {
        v.currentTime = 0
        // The output's player is a new one, which jsdom gives no length.
        set(v, { duration: 10 })
        v.dispatchEvent(new Event("loadstart"))
        expect(v.style.visibility).toBe("hidden")
        v.dispatchEvent(new Event("loadedmetadata"))
        expect(v.currentTime).toBeCloseTo(9.95)
        v.dispatchEvent(new Event("seeked"))
        expect(v.style.visibility).toBe("")
      }
      expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toContain(output())
      expect(play()).not.toHaveBeenCalled()

      // Both set off at once, so they stay together.
      useBroadcastStore.getState().setProgramMedia(patch)
      expect(enginePlayed()).toBe(true)
      await deliver()
      expect(play().mock.contexts).toContain(output())
      for (const v of [engine(), output()]) expect(v.currentTime).toBeCloseTo(from)
    },
  )

  it("lands the first seek after black, back and taking the live clip again", async () => {
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    output().dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 8 })
    await deliver()
    useBroadcastStore.getState().toggleBlack()
    await deliver()
    useBroadcastStore.getState().toggleBlack()
    await deliver()

    // Taken again in place: a fresh copy of the clip with no seek, the same take.
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 5 })
    await deliver()
    expect(engine().currentTime).toBe(5)
    expect(output().currentTime).toBe(5)
  })

  it("lands a scrub after an in-place retake when the frame between never reached the output", async () => {
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    output().dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 4 })
    await deliver()
    expect(output().currentTime).toBe(4)

    // A fresh copy of the clip is taken in place, so the controls count its
    // first seek from 1 again. The output gets only the frame after it.
    useBroadcastStore.getState().setProgram(null, clip())
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 5 })
    await deliver()
    expect(output().currentTime).toBe(5)
  })

  it("restarts both players after an in-place retake when the frame between never reached the output", async () => {
    // The Restart button counts from the live clip's own token.
    const restart = () =>
      useBroadcastStore.getState().setProgramMedia({
        restartToken: (useBroadcastStore.getState().programMedia?.restartToken ?? 0) + 1,
        paused: false,
      })
    useBroadcastStore.getState().setProgram(null, clip())
    await deliver()
    output().dispatchEvent(new Event("playing"))
    restart()
    await deliver()
    expect(output().currentTime).toBe(2)

    output().currentTime = 6
    engine().currentTime = 6
    // A fresh copy of the clip is taken in place, so it has no restart token.
    // The output gets only the frame after the next restart.
    useBroadcastStore.getState().setProgram(null, clip())
    restart()
    await deliver()
    expect(engine().currentTime).toBe(2)
    expect(output().currentTime).toBe(2)
  })

  it("starts from the trim start when a restart came after the seek", async () => {
    useBroadcastStore.getState().setProgram(null, clip())
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 8 })
    useBroadcastStore.getState().setProgramMedia({ restartToken: 1 })
    expect(engine().currentTime).toBe(2)

    await deliver()
    expect(output().currentTime).not.toBe(8)
  })

  it("restarts a clip taken again while its last take is still leaving", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    Object.defineProperty(player, "paused", { value: false, configurable: true })
    Object.defineProperty(player, "readyState", { value: 4, configurable: true })
    player.currentTime = 6

    // Cut away and back before the exit ends. The output only sees the same
    // frame key come back with a new take, so the same player stays mounted.
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    play().mockClear()
    await deliver()

    expect(output()).toBe(player)
    expect(player.currentTime).toBe(2)
    // It plays on from the start with no new playing event, so the engine
    // stops holding once the seek lands.
    expect(enginePlayed()).toBe(false)
    player.dispatchEvent(new Event("seeked"))
    expect(enginePlayed()).toBe(true)
    engine().currentTime = 0
    engine().dispatchEvent(new Event("loadedmetadata"))
    expect(engine().currentTime).toBe(2)
  })

  it("waits for a retaken player to finish buffering at the start", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: false, readyState: 4 })
    // The start is not buffered, so the rewind has to wait for data.
    let time = 6
    Object.defineProperty(player, "currentTime", {
      configurable: true,
      get: () => time,
      set: (t: number) => {
        time = t
        set(player, { seeking: true, readyState: 1 })
      },
    })

    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    play().mockClear()
    await deliver()
    expect(output()).toBe(player)
    expect(enginePlayed()).toBe(false)

    set(player, { seeking: false })
    player.dispatchEvent(new Event("seeked"))
    expect(enginePlayed()).toBe(false)

    set(player, { readyState: 4 })
    player.dispatchEvent(new Event("playing"))
    expect(enginePlayed()).toBe(true)
  })

  it("starts a retake of a clip that ended and holds its last frame", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: false, ended: true, readyState: 4 })

    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold" }))
    play().mockClear()
    await deliver()
    expect(output()).toBe(player)
    expect(player.currentTime).toBe(2)
    expect(play().mock.contexts).toContain(player)
    expect(enginePlayed()).toBe(false)

    // No playing event comes, but the rewind lands.
    set(player, { ended: false })
    player.dispatchEvent(new Event("seeked"))
    expect(enginePlayed()).toBe(true)
  })

  it("plays a retake of a clip the webview paused at its end while `ended` stays true", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    // The webview paused the player at its natural end.
    set(player, { paused: true, ended: true, readyState: 4 })

    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold" }))
    play().mockClear()
    await deliver()
    expect(output()).toBe(player)
    expect(player.currentTime).toBe(2)
    // `ended` is still true after the seek, and the player must play anyway.
    expect(player.ended).toBe(true)
    expect(play().mock.contexts).toContain(player)
    set(player, { paused: false, ended: false })
    player.dispatchEvent(new Event("playing"))
    expect(enginePlayed()).toBe(true)
  })

  it("loops in the room when the output reaches its end just before the Loop frame", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    // The engine's copy reaches the out-point first and waits.
    engine().currentTime = 9
    engine().dispatchEvent(new Event("timeupdate"))

    // Loop goes on. The output reaches its out-point and pauses itself
    // before that frame reaches it, and its end lands after Loop.
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    expect(engine().currentTime).toBe(2)
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    set(player, { paused: true })
    expect(advance).not.toHaveBeenCalled()

    play().mockClear()
    await deliver()
    expect(player.currentTime).toBe(2)
    expect(play().mock.contexts).toContain(player)
    expect(useBroadcastStore.getState().programMedia).not.toBeNull()
  })

  it("loops in the room when Loop goes on at a clip's natural end", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: true, ended: true })
    player.dispatchEvent(new Event("ended"))
    set(engine(), { ended: true })
    engine().dispatchEvent(new Event("ended"))

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    await deliver()
    expect(player.currentTime).toBe(2)
    expect(play().mock.contexts).toContain(player)
    expect(engine().currentTime).toBe(2)
    expect(enginePlayed()).toBe(true)
  })

  it("loops in the room when Loop goes on at an untrimmed clip's natural end", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", inPoint: undefined }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    // Browsers report the end as currentTime === duration, and `ended` turns
    // false once native loop goes on.
    for (const v of [player, engine()]) {
      v.currentTime = 10
      set(v, { duration: 10, paused: true, ended: true })
      v.dispatchEvent(new Event("ended"))
    }

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    await deliver()
    expect(player.loop).toBe(true)
    expect(player.currentTime).toBe(0)
    expect(play().mock.contexts).toContain(player)
    expect(engine().loop).toBe(true)
    expect(engine().currentTime).toBe(0)
    expect(enginePlayed()).toBe(true)
  })

  it("plays the monitor's copy again when Loop goes on while it waits for a lagging output", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", inPoint: undefined }))
    await deliver()
    output().dispatchEvent(new Event("playing"))
    // Only the engine's copy has reached the end. The output still plays.
    engine().currentTime = 10
    set(engine(), { duration: 10, paused: true, ended: true })
    engine().dispatchEvent(new Event("ended"))

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    await deliver()
    expect(output().loop).toBe(true)
    expect(engine().currentTime).toBe(0)
    expect(enginePlayed()).toBe(true)
  })

  it("frees both players when a loop leaves them standing still", async () => {
    vi.stubGlobal("__HARK_MEDIA__", "http://127.0.0.1:1/t")
    vi.useFakeTimers()
    useBroadcastStore.getState().setProgram(null, clip({ loop: true }))
    await deliver()
    output().dispatchEvent(new Event("playing"))
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    for (const v of [output(), engine()]) {
      set(v, { paused: false })
      v.dispatchEvent(new Event("ended"))
      expect(v.currentTime).toBe(2)
      pause.mockClear()
      play().mockClear()
      vi.advanceTimersByTime(1000)
      expect(pause.mock.contexts).toContain(v)
      expect(play().mock.contexts).toContain(v)
    }
  })

  it("keeps a last frame the operator paused when Loop goes on", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    set(player, { paused: true })
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    await deliver()

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ loop: true })
    await deliver()
    expect(player.currentTime).toBe(9)
    expect(play()).not.toHaveBeenCalled()
  })

  it("plays on in both players when the out-point moves later during a pause at the end", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    engine().currentTime = 8.9

    // Paused as the output reaches its out-point, which it says first.
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    set(player, { paused: true })
    await deliver()

    // The operator drags the out-point later, then resumes.
    useBroadcastStore.getState().setProgramMedia({ outPoint: 20 })
    await deliver()
    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ paused: false })
    await deliver()
    expect(advance).not.toHaveBeenCalled()
    expect(play().mock.contexts).toContain(player)
    expect(enginePlayed()).toBe(true)

    // The output plays on to the new out-point, and the clip ends there.
    set(player, { paused: false })
    player.currentTime = 20
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("ends the clip when the output shown late reaches the end", async () => {
    vi.useFakeTimers()
    try {
      const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
      // Taken while the output is hidden, so the engine plays at once.
      useOutputStore.setState({ outputOpen: false })
      useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
      expect(enginePlayed()).toBe(true)
      engine().currentTime = 7

      // Shown again: the same frame is sent and the output's player starts it.
      useOutputStore.setState({ outputOpen: true })
      useBroadcastStore.getState().syncProgramToOutput()
      await deliver()
      const player = output()
      player.dispatchEvent(new Event("loadedmetadata"))
      player.dispatchEvent(new Event("playing"))
      expect(engine().currentTime).toBe(2)

      // The engine's copy reaches the out point a little before the room.
      engine().currentTime = 9
      engine().dispatchEvent(new Event("timeupdate"))
      vi.advanceTimersByTime(1000)
      expect(advance).not.toHaveBeenCalled()

      set(player, { paused: false })
      player.currentTime = 9
      player.dispatchEvent(new Event("timeupdate"))
      expect(advance).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("drops the end the output sent before a seek back reached it", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    expect(enginePlayed()).toBe(true)

    // The operator seeks back, and the output reaches its out-point before
    // the seek's frame reaches it.
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 3 })
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).not.toHaveBeenCalled()

    // The seek lands, and the output plays to the out-point again.
    await deliver()
    expect(player.currentTime).toBe(3)
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("plays the output again when the operator seeks back from a held last frame", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(player.pause).toHaveBeenCalled()
    set(player, { paused: true })

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 4 })
    await deliver()
    expect(player.currentTime).toBe(4)
    expect(play().mock.contexts).toContain(player)
  })

  it("keeps a held last frame paused when the volume changes", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    set(player, { paused: true })

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ volume: 0.5 })
    await deliver()
    expect(play().mock.contexts).not.toContain(player)
  })

  it("keeps a held last frame paused when the operator paused before seeking back", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "hold", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    set(player, { paused: true })
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    await deliver()

    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 4 })
    await deliver()
    expect(player.currentTime).toBe(4)
    expect(play().mock.contexts).not.toContain(player)
  })

  it("drops the end the output reached before the operator's pause reached it", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))

    // Paused just before the out-point. The output plays on to it and says
    // so before the pause reaches it.
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).not.toHaveBeenCalled()

    // Resumed, the output plays to its out-point again and the end counts.
    await deliver()
    useBroadcastStore.getState().setProgramMedia({ paused: false })
    await deliver()
    set(player, { paused: false })
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("ends a clip resumed at its out-point without playing past it", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    await deliver()
    set(player, { paused: true })

    // Scrubbed past the out-point while paused, both players land on it.
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 9.5 })
    await deliver()
    player.dispatchEvent(new Event("timeupdate"))
    engine().dispatchEvent(new Event("timeupdate"))
    expect(player.currentTime).toBe(9)
    expect(advance).not.toHaveBeenCalled()

    // Play has nothing left to play, so the clip ends there.
    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ paused: false })
    await deliver()
    expect(play().mock.contexts).not.toContain(player)
    expect(enginePlayed()).toBe(false)
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("does not end a clip the Restart button resumes from its end", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    await deliver()
    // Both players are at their end, and `ended` stays true until the
    // restart's seek lands.
    set(player, { paused: true, ended: true })
    set(engine(), { ended: true })

    useBroadcastStore.getState().setProgramMedia({ restartToken: 1, paused: false })
    await deliver()
    expect(player.currentTime).toBe(2)
    expect(advance).not.toHaveBeenCalled()
  })

  it("does not end a clip at its end when one frame brings a seek back and Play", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    await deliver()
    set(player, { paused: true, ended: true })
    // A browser's play() clears `paused` at once, while `ended` stays true
    // until the seek lands.
    play().mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { value: false, configurable: true })
      return Promise.resolve()
    })

    // The seek and the Play reach the output in one frame.
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 3 })
    useBroadcastStore.getState().setProgramMedia({ paused: false })
    await deliver()
    expect(player.currentTime).toBe(3)
    expect(advance).not.toHaveBeenCalled()
  })

  it("drops an end sent before the live clip was taken again in place", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 4 })
    await deliver()

    // A fresh copy of the clip is taken while it is live: the same take, with
    // no seek. The operator scrubs it, and its first seek token is 1 again.
    // The output reaches the end before either frame reaches it, and that end
    // lands after both.
    const pending = sent.length
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 5 })
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).not.toHaveBeenCalled()

    for (const payload of sent.slice(pending)) {
      await act(async () => {
        handlers.get("live-output-changed")?.({ payload })
      })
    }
    expect(player.currentTime).toBe(5)
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("keeps an end sent while the live clip was taken again in place without a seek", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 4 })
    await deliver()

    // A fresh copy drops the seek token, which moves neither player. The
    // output reaches its end before that frame reaches it.
    const before = sent.at(-1) as { mediaRev: number }
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next", outPoint: 9 }))
    expect((sent.at(-1) as { mediaRev: number }).mediaRev).toBe(before.mediaRev)
    set(player, { paused: false })
    player.currentTime = 9
    player.dispatchEvent(new Event("timeupdate"))
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("runs the end on resume when the output reached the natural end as the pause was sent", async () => {
    const advance = vi.spyOn(scheduleActions, "liveNextItem").mockImplementation(() => {})
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    await deliver()
    const player = output()
    player.dispatchEvent(new Event("playing"))

    // Paused just before the end. The output's player reaches its end first.
    useBroadcastStore.getState().setProgramMedia({ paused: true })
    set(player, { ended: true })
    player.dispatchEvent(new Event("ended"))
    await deliver()
    expect(advance).not.toHaveBeenCalled()

    // Resumed. play() on an ended player would start it again from 0 (the
    // HTML spec, not jsdom), so the output must not call it.
    play().mockClear()
    useBroadcastStore.getState().setProgramMedia({ paused: false })
    await deliver()
    expect(play().mock.contexts).not.toContain(player)
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it("waits for a retaken player that is still loading to start", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    await deliver()
    const player = output()
    // play() was called, but no frame has loaded yet.
    Object.defineProperty(player, "paused", { value: false, configurable: true })

    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    play().mockClear()
    await deliver()
    expect(output()).toBe(player)
    expect(enginePlayed()).toBe(false)

    player.dispatchEvent(new Event("playing"))
    expect(enginePlayed()).toBe(true)
  })
})
