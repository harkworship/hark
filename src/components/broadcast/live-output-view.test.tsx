// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const handlers = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>())
const emit = vi.hoisted(() =>
  vi.fn<(event: string, payload?: unknown) => Promise<void>>(() => Promise.resolve()),
)

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => new Promise(() => {}) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
  emit,
}))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { MEDIA_ENDED, MEDIA_STARTED } from "@/lib/screens"
import { LiveOutputView } from "./live-output-view"
import type { MediaItem } from "@/types"

const clip: MediaItem = {
  id: "v1",
  kind: "video",
  src: "asset://clip.mp4",
  path: "/clip.mp4",
  name: "clip",
  fit: "cover",
  loop: false,
  mute: false,
}

async function push(media: MediaItem, mediaTake: number) {
  await act(async () => {
    handlers.get("live-output-changed")?.({
      payload: {
        theme: BUILTIN_THEMES[0],
        verse: null,
        media,
        mediaTake,
        backgroundKey: `media:${media.id}`,
        // Crossfade mounts the new frame at once, beside the old one.
        transition: { type: "crossfade", durationMs: 0, easing: "linear", direction: "up" },
      },
    })
  })
}

function playing() {
  const v = document.querySelector("video")
  if (!v) throw new Error("no output video")
  v.dispatchEvent(new Event("playing"))
}

describe("live output media", () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
    emit.mockClear()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(<LiveOutputView />))
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  it("tells the main window once when a take of a clip starts playing", async () => {
    await push(clip, 7)
    playing()
    playing()
    const started = emit.mock.calls.filter(([event]) => event === MEDIA_STARTED)
    expect(started).toEqual([[MEDIA_STARTED, { id: "v1", take: 7, at: 0 }]])

    await push({ ...clip, src: "asset://other.mp4" }, 8)
    playing()
    expect(emit).toHaveBeenLastCalledWith(MEDIA_STARTED, { id: "v1", take: 8, at: 0 })
  })

  it("waits for a seek to land before telling the main window a take started", async () => {
    await push(clip, 3)
    const v = document.querySelector("video")!
    Object.defineProperty(v, "seeking", { value: true, configurable: true })
    playing()
    expect(emit.mock.calls.filter(([event]) => event === MEDIA_STARTED)).toEqual([])
    Object.defineProperty(v, "seeking", { value: false, configurable: true })
    playing()
    expect(emit).toHaveBeenLastCalledWith(MEDIA_STARTED, { id: "v1", take: 3, at: 0 })
  })

  it("tells the main window when a clip plays to its own end", async () => {
    await push(clip, 4)
    await act(async () => {
      document.querySelector("video")!.dispatchEvent(new Event("ended"))
    })
    expect(emit).toHaveBeenLastCalledWith(MEDIA_ENDED, { id: "v1", take: 4 })
  })
})
