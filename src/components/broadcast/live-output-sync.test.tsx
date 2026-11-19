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

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {})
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
  })

  it("lands a seek made during the hold in both players", async () => {
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    // The fade is still running, so the output has no player yet.
    useBroadcastStore.getState().setProgramMedia({ seekToken: 1, seekTime: 8 })
    expect(engine().currentTime).toBe(8)

    await deliver()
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

    // Black, then back. The restored clip still carries seek token 1.
    useBroadcastStore.getState().toggleBlack()
    await deliver()
    useBroadcastStore.getState().toggleBlack()
    expect(useBroadcastStore.getState().programMedia?.seekToken).toBe(1)
    await deliver()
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
    player.currentTime = 6

    // Cut away and back before the exit ends. The output only sees the same
    // frame key come back with a new take, so the same player stays mounted.
    useBroadcastStore.getState().clearProgram()
    useBroadcastStore.getState().setProgram(null, clip({ onEnd: "next" }))
    play().mockClear()
    await deliver()

    expect(output()).toBe(player)
    expect(player.currentTime).toBe(2)
    // No new playing event, yet the engine stops holding at once.
    expect(enginePlayed()).toBe(true)
    engine().currentTime = 0
    engine().dispatchEvent(new Event("loadedmetadata"))
    expect(engine().currentTime).toBe(2)
  })
})
