// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { handlers, emitted } = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  /** Each answer the window sent, with the images up when it sent it. */
  emitted: [] as { event: string; payload: unknown; images: string[] }[],
}))

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  }),
  emit: vi.fn((event: string, payload: unknown) => {
    emitted.push({ event, payload, images: images() })
    return Promise.resolve()
  }),
}))

import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type { MediaItem } from "@/types/media"
import type { Slide } from "@/types"
import { LiveOutputView } from "./live-output-view"

const images = () => [...document.querySelectorAll("img")].map((i) => i.getAttribute("src")!)

const image = (name: string): MediaItem => ({
  id: name,
  kind: "image",
  src: `${name}.png`,
  path: `/media/${name}.png`,
  name,
  fit: "cover",
  loop: false,
  mute: true,
})

/** A transition that keeps the old frame up while the new one comes in. */
const crossfade = { type: "crossfade", durationMs: 500, easing: "linear", direction: "up" }

const push = (payload: Record<string, unknown>) =>
  act(() =>
    handlers.get("live-output-changed")!({
      payload: { theme: BUILTIN_THEMES[0], verse: null, transition: crossfade, ...payload },
    }),
  )

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // Slides lay out at the room window's size.
  globalThis.ResizeObserver ??= class {
    report: ResizeObserverCallback
    constructor(report: ResizeObserverCallback) {
      this.report = report
    }
    observe() {
      const contentRect = { width: 1920, height: 1080 } as DOMRectReadOnly
      this.report([{ contentRect } as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(async () => {
  emitted.length = 0
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root.render(<LiveOutputView />))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe("the room window", () => {
  it("drops the old frame at once for a cut, then answers", () => {
    push({ media: image("old"), backgroundKey: "old" })
    expect(images()).toEqual(["old.png"])

    push({ media: image("new"), backgroundKey: "new", cut: 7 })
    // The answer goes out only once the old frame is gone, so the control
    // window can show this window without the old frame in the room.
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 7, images: ["new.png"] }])
    expect(images()).toEqual(["new.png"])
  })

  it("puts up an empty Program as black for a cut", () => {
    push({ media: image("old"), backgroundKey: "old" })
    push({ media: null, backgroundKey: undefined, cut: 8 })
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 8, images: [] }])
  })

  it("crossfades a push without a cut, and answers nothing", () => {
    push({ media: image("old"), backgroundKey: "old" })
    push({ media: image("new"), backgroundKey: "new" })
    expect(emitted).toEqual([])
    // The old frame is still going out.
    expect(images()).toContain("old.png")
  })
})

describe("a cut while a video is on air", () => {
  const video = (name: string): MediaItem => ({ ...image(name), kind: "video", src: `${name}.mp4` })
  const videoEl = () => document.querySelector("video")
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  })

  it("keeps the video playing when the cut brings the same frame", () => {
    push({ media: video("intro"), backgroundKey: "intro" })
    const before = videoEl()
    expect(before).not.toBeNull()

    push({ media: video("intro"), backgroundKey: "intro", cut: 9 })
    expect(videoEl()).toBe(before)
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 9, images: [] }])
  })

  it("replaces the video when the cut brings a different frame", () => {
    push({ media: video("intro"), backgroundKey: "intro" })
    const before = videoEl()

    push({ media: video("next"), backgroundKey: "next", cut: 10 })
    expect(document.querySelectorAll("video")).toHaveLength(1)
    expect(videoEl()).not.toBe(before)
    expect(videoEl()?.getAttribute("src")).toBe("next.mp4")
  })
})

describe("a cut on a slide over a video background", () => {
  const videoEl = () => document.querySelector("video")
  /** A slide with a video background and one picture in front of it. */
  const slide = (picture: string): Slide => ({
    id: picture,
    background: {
      type: "video",
      color: "#000",
      video: { src: "loop.mp4", fit: "cover", loop: true, mute: true },
    },
    elements: [
      {
        id: picture,
        type: "image",
        src: `${picture}.png`,
        fit: "cover",
        x: 0,
        y: 0,
        w: 1920,
        h: 1080,
        rotation: 0,
        opacity: 1,
        zIndex: 1,
      },
    ],
  })
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
  })

  it("puts up a new foreground at once over the same background", () => {
    push({ slide: slide("one"), backgroundKey: "loop", foregroundKey: "one" })
    expect(images()).toEqual(["one.png"])

    push({ slide: slide("two"), backgroundKey: "loop", foregroundKey: "two", cut: 11 })
    // A crossfade would keep the old picture going out. A cut drops it.
    expect(images()).toEqual(["two.png"])
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 11, images: ["two.png"] }])
  })

  it("keeps the background video when the cut brings the same frame", () => {
    push({ slide: slide("one"), backgroundKey: "loop", foregroundKey: "one" })
    const before = videoEl()
    expect(before).not.toBeNull()

    push({ slide: slide("one"), backgroundKey: "loop", foregroundKey: "one", cut: 12 })
    expect(videoEl()).toBe(before)
    expect(images()).toEqual(["one.png"])
  })
})
