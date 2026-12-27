// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

const { handlers, emitted } = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  /** Each answer the window sent, with the images up when it sent it. */
  emitted: [] as { event: string; payload: unknown; images: string[] }[],
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
  convertFileSrc: (path: string) => path,
}))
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
// Reads the canvas for the feed, over and over. What is drawn on it is tested here.
vi.mock("@/lib/ndi-capture", () => ({
  NdiCanvasCapturer: class {
    running = false
    start = () => (this.running = true)
    stop = () => (this.running = false)
  },
}))

import { MotionGlobalConfig } from "motion"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import type { MediaItem } from "@/types/media"
import type { BroadcastTheme, Slide } from "@/types"
import { invoke } from "@tauri-apps/api/core"
import { emit, listen } from "@tauri-apps/api/event"
import { ASK_MS, MEDIA_ENDED, MEDIA_STARTED, ROOM_ANSWERED } from "@/lib/screens"
import { clipsLoaded, setMediaState } from "@/test/media-element"
import { pass, until } from "@/test/clock"
import { LiveOutputView } from "./live-output-view"
import { PICTURE_WAIT_MS } from "./slide-picture"
import { StageDisplayView } from "./stage-display-view"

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

/** Turn the NDI feeds on or off, as the operator does under Screens. */
const feeds = async (active: boolean, seeThrough = false) => {
  vi.mocked(invoke).mockImplementation((command) =>
    Promise.resolve(
      command === "get_ndi_status"
        ? { active, width: 1920, height: 1080, fps: 30, seeThrough }
        : null,
    ),
  )
  await act(async () => handlers.get("ndi-config-changed")!({ payload: null }))
}

/**
 * Put a frame up with nothing going out, as one on air for a while is. A cut
 * does that here, since transitions don't finish in jsdom.
 */
const settle = (payload: Record<string, unknown>) => {
  push({ ...payload, cut: 0 })
  emitted.length = 0
}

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

describe("the words cleared off the screen", () => {
  const verse = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }
  const words = (what: Record<string, unknown>) => ({
    ...what,
    backgroundKey: "b",
    foregroundKey: "w",
  })
  const cleared = (what: Record<string, unknown>) => ({
    ...what,
    cleared: true,
    backgroundKey: "b",
    foregroundKey: null,
  })
  const slide = {
    id: "s1",
    size: { w: 1920, h: 1080 },
    background: { type: "video", color: "#000", video: { path: "/media/clouds.mp4", src: "" } },
    elements: [
      {
        id: "t",
        type: "text",
        text: "Welcome to church",
        x: 200,
        y: 300,
        w: 900,
        h: 200,
        rotation: 0,
        opacity: 1,
        zIndex: 1,
        fontFamily: "Geist",
        fontSize: 80,
        fontWeight: 600,
        color: "#fff",
        align: "left",
        vAlign: "top",
        lineHeight: 1.2,
      },
    ],
  }
  const loop = {
    ...BUILTIN_THEMES[0],
    background: {
      ...BUILTIN_THEMES[0].background,
      type: "video",
      video: { path: "/media/sea.mp4" },
    },
  }

  it.each([
    ["a slide", { slide }],
    ["a verse", { verse, theme: loop }],
  ])("leave the moving background of %s playing, there and back", (_, what) => {
    const over = () => host.querySelectorAll("[data-frame-layer=foreground]").length
    settle(words(what))
    const clip = document.querySelector("video")
    expect(clip).not.toBeNull()
    expect(over()).toBe(1)

    push(cleared(what))
    expect(document.querySelector("video")).toBe(clip)
    // The words are still fading. A cut drops them alone.
    settle(cleared(what))
    expect(over()).toBe(0)
    expect(document.querySelector("video")).toBe(clip)

    push(words(what))
    expect(over()).toBe(1)
    expect(document.querySelector("video")).toBe(clip)
  })

  it("hide a countdown's numbers and message, and let it run on", () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const countdown = {
      endsAtEpochMs: Date.now() + 65_000,
      message: "Starting soon",
      onZero: "hold",
    }
    const seen = () =>
      [...host.querySelectorAll<HTMLElement>("div")].find((d) => d.style.textShadow)!
    settle({ countdown, backgroundKey: "c" })
    const shown = seen()
    expect(shown.style.opacity).toBe("1")
    expect(shown.textContent).toContain("1:05")

    settle({ countdown, backgroundKey: "c", cleared: true })
    expect(seen()).toBe(shown)
    expect(shown.style.opacity).toBe("0")
    act(() => vi.advanceTimersByTime(5000))
    settle({ countdown, backgroundKey: "c" })
    expect(shown.style.opacity).toBe("1")
    expect(shown.textContent).toContain("1:00")
  })

  describe("on the NDI feed", () => {
    /** What the last picture for the feed was drawn with. */
    let drawn: string[] = []
    beforeEach(() => {
      const ctx: Record<string, unknown> = new Proxy(
        {},
        {
          get: (_, name: string) =>
            name === "measureText"
              ? (t: string) => ({ width: t.length * 20 })
              : (...args: unknown[]) => {
                  if (name !== "clearRect")
                    drawn.push(name === "fillText" ? `words: ${String(args[0])}` : name)
                  return { addColorStop: () => {} }
                },
          set: () => true,
        },
      )
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
        this: HTMLCanvasElement,
      ) {
        return (this.ariaHidden ?? this.getAttribute("aria-hidden")) ? (ctx as never) : null
      })
    })
    afterEach(() => feeds(false))
    const send = (payload: Record<string, unknown>) => {
      drawn = []
      push(payload)
    }
    const drawnWords = () => drawn.filter((d) => d.startsWith("words"))

    it("leave the background alone in a full picture", async () => {
      await feeds(true)
      send(words({ verse }))
      expect(drawnWords()).not.toEqual([])
      send(cleared({ verse }))
      expect(drawnWords()).toEqual([])
      expect(drawn).toContain("fillRect")
    })

    it("leave nothing in a see-through one", async () => {
      await feeds(true, true)
      send(words({ verse }))
      expect(drawnWords()).not.toEqual([])
      send(cleared({ verse }))
      expect(drawn).toEqual([])
    })
  })
})

describe("the answer that says the room is still going", () => {
  it("names the newest frame, including the one the page found as it started", async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
      vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
    })
    const answers = () => emitted.filter((e) => e.event === ROOM_ANSWERED).map((e) => e.payload)
    push({ media: image("one"), backgroundKey: "one", push: 1 })
    push({ media: image("two"), backgroundKey: "two", push: 2 })
    await pass(1000)
    expect(answers()).toEqual([2])

    // The page is started again, and reads what is on screen from the backend.
    act(() => root.unmount())
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "get_live_output"
          ? { theme: BUILTIN_THEMES[0], verse: null, media: image("two"), push: 2 }
          : null,
      ),
    )
    root = createRoot(host)
    await act(async () => root.render(<LiveOutputView />))
    expect(images()).toEqual(["two.png"])
    await pass(1000)
    expect(answers()).toEqual([2, 2])
  })
})

describe("a cut to the frame a push without a cut just brought", () => {
  const fade = { ...crossfade, type: "fade" }

  it("drops the crossfade's old frame before it answers", () => {
    push({ media: image("old"), backgroundKey: "old" })
    // The room is hidden. A Take crossfades, and the old frame is still going out.
    push({ media: image("new"), backgroundKey: "new" })
    expect(images()).toEqual(["old.png", "new.png"])

    // Show sends the same frame as a cut.
    push({ media: image("new"), backgroundKey: "new", cut: 13 })
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 13, images: ["new.png"] }])
    expect(images()).toEqual(["new.png"])
  })

  it("puts up the new frame before it answers when a fade still waits on the old one", () => {
    settle({ media: image("old"), backgroundKey: "old", transition: fade })
    push({ media: image("new"), backgroundKey: "new", transition: fade })
    // A fade lets the old frame out before the new one comes in.
    expect(images()).toEqual(["old.png"])

    push({ media: image("new"), backgroundKey: "new", transition: fade, cut: 14 })
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 14, images: ["new.png"] }])
    expect(images()).toEqual(["new.png"])
  })

  it("drops an old foreground still going out over the same background", () => {
    const verse = (text: string) => ({ reference: text, segments: [{ verse: 1, text }] })
    settle({ verse: verse("old"), backgroundKey: "bg", foregroundKey: "old" })
    const back = document.querySelectorAll("canvas")[1]
    push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new" })
    expect(document.querySelectorAll("canvas")).toHaveLength(4)

    push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new", cut: 15 })
    // The NDI canvas, the background and the new foreground.
    expect(document.querySelectorAll("canvas")).toHaveLength(3)
    expect(document.querySelectorAll("canvas")[1]).toBe(back)
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 15, images: [] }])
  })

  const verse = (text: string) => ({ reference: text, segments: [{ verse: 1, text }] })
  const canvases = () => [...document.querySelectorAll("canvas")]

  it("still drops an old foreground after the new one is pushed again", () => {
    settle({ verse: verse("old"), backgroundKey: "bg", foregroundKey: "old" })
    push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new" })
    // The same frame again, say for a theme tweak. The old one is still going out.
    push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new" })
    push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new", cut: 17 })
    expect(canvases()).toHaveLength(3)
  })

  it("keeps the frame for a cut after the frame up is pushed again", () => {
    settle({ verse: verse("one"), backgroundKey: "bg", foregroundKey: "one" })
    const [, back, front] = canvases()
    push({ verse: verse("one"), backgroundKey: "bg", foregroundKey: "one" })
    push({ verse: verse("one"), backgroundKey: "bg", foregroundKey: "one", cut: 18 })
    const [, backNow, frontNow] = canvases()
    expect(backNow).toBe(back)
    expect(frontNow).toBe(front)
  })

  it("keeps the background for a cut once the foreground going out has unmounted", () => {
    settle({ verse: verse("old"), backgroundKey: "bg", foregroundKey: "old" })
    const back = canvases()[1]
    push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new" })
    // The foreground goes away, the one going out with it.
    push({ verse: verse("new"), backgroundKey: "bg" })
    push({ verse: verse("new"), backgroundKey: "bg", cut: 19 })
    expect(canvases()[1]).toBe(back)
    expect(canvases()).toHaveLength(2)
  })

  it("forgets what was going out once a cut has put a frame up alone", () => {
    push({ media: image("old"), backgroundKey: "old" })
    push({ media: image("new"), backgroundKey: "new" })
    push({ media: image("next"), backgroundKey: "next", cut: 20 })
    const before = document.querySelector("img")
    push({ media: image("next"), backgroundKey: "next", cut: 21 })
    expect(document.querySelector("img")).toBe(before)
  })

  it("keeps the frame once the old foreground is gone", async () => {
    MotionGlobalConfig.skipAnimations = true
    try {
      settle({ verse: verse("old"), backgroundKey: "bg", foregroundKey: "old" })
      push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new" })
      await until(() => expect(canvases()).toHaveLength(3))
      const before = canvases()
      push({ verse: verse("new"), backgroundKey: "bg", foregroundKey: "new", cut: 22 })
      expect(canvases().every((c, i) => c === before[i])).toBe(true)
    } finally {
      MotionGlobalConfig.skipAnimations = false
    }
  })

  it("keeps the frame mounted once the old one is gone", async () => {
    // Transitions don't run in jsdom unless motion skips them.
    MotionGlobalConfig.skipAnimations = true
    try {
      push({ media: image("old"), backgroundKey: "old" })
      push({ media: image("new"), backgroundKey: "new" })
      await until(() => expect(images()).toEqual(["new.png"]))
      const before = document.querySelector("img")

      push({ media: image("new"), backgroundKey: "new", cut: 16 })
      expect(document.querySelector("img")).toBe(before)
      expect(emitted).toEqual([{ event: "live-output-applied", payload: 16, images: ["new.png"] }])
    } finally {
      MotionGlobalConfig.skipAnimations = false
    }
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
    settle({ media: video("intro"), backgroundKey: "intro" })
    const before = videoEl()
    expect(before).not.toBeNull()

    push({ media: video("intro"), backgroundKey: "intro", cut: 9 })
    expect(videoEl()).toBe(before)
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 9, images: [] }])
  })

  it("keeps the video when a fade goes back to it before the frame going out has gone", () => {
    const fade = { ...crossfade, type: "fade" }
    settle({ media: video("intro"), backgroundKey: "intro", transition: fade })
    const before = videoEl()
    // A Take starts the fade out, and the operator goes back inside it.
    push({ media: video("next"), backgroundKey: "next", transition: fade })
    push({ media: video("intro"), backgroundKey: "intro", transition: fade })
    expect(document.querySelectorAll("video")).toHaveLength(1)

    // Hide, then Show, cuts to the same frame.
    push({ media: video("intro"), backgroundKey: "intro", transition: fade, cut: 23 })
    expect(videoEl()).toBe(before)
    expect(emitted).toEqual([{ event: "live-output-applied", payload: 23, images: [] }])
  })

  it("keeps the video once the verse it replaced has gone, foreground and all", async () => {
    // Transitions don't run in jsdom unless motion skips them.
    MotionGlobalConfig.skipAnimations = true
    try {
      const verse = { reference: "John 3:16", segments: [{ verse: 16, text: "For God" }] }
      settle({ verse, backgroundKey: "bg", foregroundKey: "john" })
      push({ media: video("intro"), backgroundKey: "intro" })
      // Only the NDI canvas is left, so the verse has gone.
      await until(() => expect(document.querySelectorAll("canvas")).toHaveLength(1))
      const before = videoEl()
      expect(before).not.toBeNull()

      push({ media: video("intro"), backgroundKey: "intro", cut: 24 })
      expect(videoEl()).toBe(before)
    } finally {
      MotionGlobalConfig.skipAnimations = false
    }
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
    settle({ slide: slide("one"), backgroundKey: "loop", foregroundKey: "one" })
    const before = videoEl()
    expect(before).not.toBeNull()

    push({ slide: slide("one"), backgroundKey: "loop", foregroundKey: "one", cut: 12 })
    expect(videoEl()).toBe(before)
    expect(images()).toEqual(["one.png"])
  })
})

describe("a verse over its theme's video", () => {
  type ThemeVideo = NonNullable<BroadcastTheme["background"]["video"]>
  const loop: ThemeVideo = { path: "/media/loop.mp4", fit: "cover", loop: true, mute: true }
  const verse = { reference: "John 3:16", segments: [{ verse: 16, text: "For God" }] }
  /** Put the verse in the room over this video, and give back the player. */
  const show = (video: Partial<ThemeVideo> = {}, more: Partial<BroadcastTheme> = {}) => {
    const [base] = BUILTIN_THEMES
    const background = { ...base.background, type: "video", video: { ...loop, ...video } }
    settle({
      theme: { ...base, background, ...more },
      verse,
      backgroundKey: "bg",
      foregroundKey: "john",
    })
    return document.querySelector("video")!
  }
  const at = (v: HTMLVideoElement, seconds: number, event: string) => {
    v.currentTime = seconds
    act(() => void v.dispatchEvent(new Event(event)))
  }
  const play = () => vi.mocked(HTMLMediaElement.prototype.play)
  const pause = () => vi.mocked(HTMLMediaElement.prototype.pause)

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
    clipsLoaded()
  })

  it.each([
    ["cover", "cover"],
    ["contain", "contain"],
    ["stretch", "fill"],
  ] as const)("fits it as the theme asks, %s", (fit, drawn) => {
    const v = show({ fit })
    expect(v.getAttribute("src")).toBe("/media/loop.mp4")
    expect(v.style.objectFit).toBe(drawn)
  })

  it("plays only the part between its in and out points, round and round", () => {
    const v = show({ inPoint: 2, outPoint: 6 })
    // The browser's own loop would play the whole file.
    expect(v.loop).toBe(false)
    at(v, 0, "loadedmetadata")
    expect(v.currentTime).toBe(2)
    at(v, 5.9, "timeupdate")
    expect(v.currentTime).toBe(5.9)
    at(v, 6, "timeupdate")
    expect(v.currentTime).toBe(2)
    expect(pause()).not.toHaveBeenCalled()
    // An out point past the end of the file is never reached.
    at(v, 5, "ended")
    expect(v.currentTime).toBe(2)
    expect(play()).toHaveBeenCalled()
  })

  it("stands still at its out point, or its end, when it doesn't loop", () => {
    const v = show({ loop: false, inPoint: 2, outPoint: 6 })
    expect(v.loop).toBe(false)
    at(v, 6, "timeupdate")
    expect(pause()).toHaveBeenCalled()
    expect(v.currentTime).toBe(6)
    at(v, 6, "ended")
    expect(v.currentTime).toBe(6)
    expect(play()).not.toHaveBeenCalled()
  })

  it("lets the browser loop a video that plays whole, which has no gap", () => {
    expect(show().loop).toBe(true)
  })

  it("keeps a background the operator hid out of the room", () => {
    expect(show({}, { layers: { background: { hidden: true } } })).toBeNull()
  })
})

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

async function pushClip(media: MediaItem, mediaTake: number, mediaRev = 0) {
  await act(async () => {
    handlers.get("live-output-changed")?.({
      payload: {
        theme: BUILTIN_THEMES[0],
        verse: null,
        media,
        mediaTake,
        mediaRev,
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
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
    vi.mocked(emit).mockClear()
    clipsLoaded()
  })

  it("tells the main window once when a take of a clip starts playing", async () => {
    await pushClip(clip, 7)
    playing()
    playing()
    const started = vi.mocked(emit).mock.calls.filter(([event]) => event === MEDIA_STARTED)
    expect(started).toEqual([[MEDIA_STARTED, { id: "v1", take: 7, rev: 0, at: 0 }]])

    await pushClip({ ...clip, src: "asset://other.mp4" }, 8)
    playing()
    expect(emit).toHaveBeenLastCalledWith(MEDIA_STARTED, { id: "v1", take: 8, rev: 0, at: 0 })
  })

  // WebKitGTK stands still for good, while it says it plays, once a seek was set too early.
  it("makes no seek before the clip has loaded", async () => {
    clipsLoaded(false)
    await pushClip({ ...clip, seekToken: 1, seekTime: 6 }, 1)
    const v = document.querySelector("video")!
    expect(v.currentTime).toBe(0)
    // A new take of the same clip, before it has loaded, goes to its start then too.
    await pushClip({ ...clip, inPoint: 3 }, 2)
    expect(v.currentTime).toBe(0)
    clipsLoaded()
    v.dispatchEvent(new Event("loadedmetadata"))
    expect(v.currentTime).toBe(3)
  })

  it("keeps the first picture from the room until the clip is where it was", async () => {
    await pushClip({ ...clip, seekToken: 1, seekTime: 6 }, 1)
    const v = document.querySelector("video")!
    // The player can draw its first picture before it says that it has loaded.
    v.dispatchEvent(new Event("loadstart"))
    expect(v.style.visibility).toBe("hidden")
    v.dispatchEvent(new Event("loadedmetadata"))
    expect(v.currentTime).toBe(6)
    expect(v.style.visibility).toBe("hidden")
    // The operator turns the volume down while the seek is on its way.
    await pushClip({ ...clip, seekToken: 1, seekTime: 6, volume: 0.5 }, 1)
    expect(v.style.visibility).toBe("hidden")
    v.dispatchEvent(new Event("seeked"))
    expect(v.style.visibility).toBe("")
  })

  it("shows a clip that starts at its first picture at once", async () => {
    await pushClip(clip, 1)
    const v = document.querySelector("video")!
    v.dispatchEvent(new Event("loadstart"))
    expect(v.style.visibility).toBe("")
    v.style.visibility = "hidden"
    v.dispatchEvent(new Event("loadedmetadata"))
    expect(v.style.visibility).toBe("")
  })

  it("frees a clip that stands still in the room for as long as it plays", async () => {
    vi.stubGlobal("__HARK_MEDIA__", "http://127.0.0.1:1/t")
    vi.useFakeTimers()
    try {
      await pushClip(clip, 1)
      const v = document.querySelector("video")!
      setMediaState(v, { paused: false })
      playing()
      const pause = vi.mocked(HTMLMediaElement.prototype.pause)
      for (let second = 0; second < 20; second++) {
        v.currentTime++
        vi.advanceTimersByTime(1000)
      }
      expect(pause).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1000)
      expect(pause).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it("waits for a seek to land before telling the main window a take started", async () => {
    await pushClip(clip, 3)
    const v = document.querySelector("video")!
    Object.defineProperty(v, "seeking", { value: true, configurable: true })
    playing()
    expect(vi.mocked(emit).mock.calls.filter(([event]) => event === MEDIA_STARTED)).toEqual([])
    Object.defineProperty(v, "seeking", { value: false, configurable: true })
    playing()
    expect(emit).toHaveBeenLastCalledWith(MEDIA_STARTED, { id: "v1", take: 3, rev: 0, at: 0 })
  })

  it("tells the main window when a clip plays to its own end", async () => {
    await pushClip(clip, 4)
    await act(async () => {
      document.querySelector("video")!.dispatchEvent(new Event("ended"))
    })
    expect(emit).toHaveBeenLastCalledWith(MEDIA_ENDED, { id: "v1", take: 4, rev: 0 })
  })

  it("sends the playback revision it has applied with its end", async () => {
    await pushClip({ ...clip, seekToken: 2, seekTime: 3, restartToken: 1 }, 4, 3)
    await act(async () => {
      document.querySelector("video")!.dispatchEvent(new Event("ended"))
    })
    expect(emit).toHaveBeenLastCalledWith(MEDIA_ENDED, { id: "v1", take: 4, rev: 3 })
  })

  it("holds a paused scrub past the out-point at the out-point without ending", async () => {
    await pushClip({ ...clip, outPoint: 5, paused: true }, 5)
    const v = document.querySelector("video")!
    const ended = () => vi.mocked(emit).mock.calls.filter(([event]) => event === MEDIA_ENDED)
    // jsdom's player is paused. The operator scrubs to 8 s.
    v.currentTime = 8
    v.dispatchEvent(new Event("timeupdate"))
    expect(v.currentTime).toBe(5)
    expect(ended()).toEqual([])

    // A playing player that reaches the out-point has ended.
    Object.defineProperty(v, "paused", { value: false, configurable: true })
    v.currentTime = 5.2
    v.dispatchEvent(new Event("timeupdate"))
    expect(v.currentTime).toBe(5)
    expect(ended()).toEqual([[MEDIA_ENDED, { id: "v1", take: 5, rev: 0 }]])
  })
})

it("says the service is starting when a countdown with no end message runs out", async () => {
  // The clock stands still, or a slow computer reads 0:59.
  vi.setSystemTime(Date.now())
  onTestFinished(() => void vi.useRealTimers())
  const countdown = { endsAtEpochMs: Date.now() + 60_000, message: "Welcome", onZero: "message" }
  await push({ countdown })
  expect(host.textContent).toContain("Welcome")

  await push({ countdown: { ...countdown, endsAtEpochMs: Date.now() - 1000 } })
  expect(host.textContent).toBe("Starting now")

  // The next countdown counts. It doesn't open on the last one's end message.
  await push({ countdown })
  expect(host.textContent).not.toContain("Starting now")
  expect(host.textContent).toContain("1:00")
})

describe("a slide with a picture behind it", () => {
  /** The pictures the window has asked for, newest last. */
  let asked: HTMLImageElement[]
  const drawn = (name: string) => ({
    slide: {
      id: name,
      background: { type: "image", image: { src: `${name}.png`, fit: "contain" } },
      elements: [],
    } as unknown as Slide,
    backgroundKey: `slidebg:${name}`,
    foregroundKey: `slidefg:${name}`,
  })
  /** The slides up, and the one still going out. */
  const up = () =>
    [...host.querySelectorAll<HTMLElement>('[data-frame-layer="foreground"]')].map((el) =>
      el.dataset.frameKey!.replace("slidefg:", ""),
    )
  const finish = (how: "load" | "error", img = asked.at(-1)!) =>
    act(async () => img.dispatchEvent(new Event(how)))
  const missing = () =>
    emitted.filter((e) => e.event === "screen-trouble").map((e) => e.payload as { what: string })

  beforeEach(() => {
    asked = []
    vi.useFakeTimers()
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.stubGlobal("Image", function () {
      const img = document.createElement("img")
      asked.push(img)
      return img
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("keeps the slide before it up until its picture is ready, so the room sees no black", async () => {
    push(drawn("one"))
    await finish("load")
    expect(up()).toEqual(["one"])

    push(drawn("two"))
    expect(asked.map((img) => img.getAttribute("src"))).toEqual(["one.png", "two.png"])
    expect(up()).toEqual(["one"])
    await finish("load")
    expect(up()).toContain("two")
  })

  it("waits for a picture laid over the whole slide just the same", async () => {
    const laid = (name: string) => {
      const { slide } = drawn(name)
      const whole = { id: "p", type: "image", src: `${name}.png`, fit: "cover", zIndex: 1 }
      const box = { x: 0, y: 0, w: 1920, h: 1080, rotation: 0, opacity: 1 }
      const background = { type: "solid", color: "#ffffff" }
      return {
        ...drawn(name),
        slide: { ...slide, background, elements: [{ ...whole, ...box }] } as Slide,
      }
    }
    push(laid("one"))
    await finish("load")
    expect(up()).toEqual(["one"])

    push(laid("two"))
    expect(up()).toEqual(["one"])
    await finish("load")
    expect(up()).toContain("two")
  })

  it("takes a slow picture's slide to the room anyway after a moment", async () => {
    push(drawn("one"))
    await pass(PICTURE_WAIT_MS - 1)
    expect(up()).toEqual([])
    await pass(1)
    expect(up()).toEqual(["one"])
    // Its next build has waited long enough already.
    push({ ...drawn("one"), foregroundKey: "slidefg:one again" })
    expect(up()).toContain("one again")
  })

  it("shows the next build of a slide whose picture is up at once", async () => {
    push(drawn("one"))
    await finish("load")
    push({ ...drawn("one"), foregroundKey: "slidefg:one again" })
    expect(up()).toContain("one again")
    expect(asked).toHaveLength(1)
  })

  it("lets Blank and anything newer win over a slide still waiting", async () => {
    push({ media: image("clip"), backgroundKey: "clip" })
    push(drawn("one"))
    push({ backgroundKey: "__black__", foregroundKey: null })
    await finish("load")
    await pass(PICTURE_WAIT_MS)
    expect(up()).toEqual([])

    push(drawn("two"))
    push(drawn("three"))
    await finish("load", asked[1])
    expect(up()).toEqual([])
    await finish("load", asked[2])
    expect(up()).toEqual(["three"])
  })

  it("never waits when the window is about to be shown", () => {
    push({ ...drawn("one"), cut: 3 })
    expect(up()).toEqual(["one"])
    expect(emitted.map((e) => e.payload)).toEqual([3])
  })

  it("has the main window say when the picture won't load, once for each slide", async () => {
    push(drawn("one"))
    await finish("error")
    // The words still go up.
    expect(up()).toEqual(["one"])
    expect(missing()).toEqual([{ screen: "live", what: "media" }])

    // Its next build is not news. The next slide on the same picture is, as
    // the main window has let the first notice go by then.
    push({ ...drawn("one"), buildStep: 1 })
    await act(async () => {})
    expect(missing()).toHaveLength(1)
    push({ ...drawn("one"), foregroundKey: "slidefg:two" })
    await finish("error")
    expect(missing()).toHaveLength(2)
  })

  it("says nothing about a picture that fails once its slide has gone", async () => {
    push(drawn("one"))
    push({ backgroundKey: "__black__", foregroundKey: null })
    await finish("error")
    expect(missing()).toEqual([])

    // Shown again, it is tried again.
    push(drawn("one"))
    await finish("error")
    expect(missing()).toEqual([{ screen: "live", what: "media" }])
  })
})

describe("a screen window that can't get what it should show", () => {
  const troubles = (what: "content" | "media" | "theme" | "ndi" = "content") =>
    emitted
      .filter((e) => e.event === "screen-trouble")
      .map((e) => e.payload)
      .filter((p) => (p as { what: string }).what === what)

  beforeEach(() => {
    act(() => root.unmount())
    emitted.length = 0
    vi.spyOn(console, "error").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(invoke).mockImplementation(() => Promise.resolve(null))
  })

  const views = [
    ["live", <LiveOutputView />],
    ["stage", <StageDisplayView />],
  ] as const

  it.each(views)(
    "has the main window say so for the %s screen, and shows nothing",
    async (screen, view) => {
      vi.mocked(invoke).mockImplementation(() => Promise.reject("no answer"))
      root = createRoot(host)
      await act(async () => root.render(view))
      expect(troubles()[0]).toEqual({ screen, what: "content" })
      expect(host.textContent).not.toMatch(/no answer|error/i)
    },
  )

  it("has the main window say so when a theme's own picture won't load", async () => {
    const pictures: HTMLImageElement[] = []
    vi.stubGlobal("Image", function () {
      const img = document.createElement("img")
      pictures.push(img)
      return img
    })
    const [base] = BUILTIN_THEMES
    const theme = {
      ...base,
      background: {
        ...base.background,
        type: "image",
        image: { url: "asset://localhost/gone.jpg" },
      },
    }
    const verse = { reference: "John 3:16", segments: [{ text: "For God so loved" }] }
    root = createRoot(host)
    await act(async () => root.render(<LiveOutputView />))
    // A clip covers the theme, so its picture is not missed yet.
    await act(async () => push({ theme, media: image("Baptism"), backgroundKey: "m" }))
    expect(pictures).not.toHaveLength(0)

    await act(async () =>
      pictures.forEach((img) => {
        Object.defineProperty(img, "complete", { value: true })
        img.dispatchEvent(new Event("error"))
      }),
    )
    expect(troubles("theme")).toEqual([])

    await act(async () => push({ theme, verse, backgroundKey: "a", foregroundKey: "b" }))
    expect(troubles("theme")).toEqual([{ screen: "live", what: "theme" }])

    // The next verse in the same look is not news.
    await act(async () => push({ theme, verse, backgroundKey: "a", foregroundKey: "c" }))
    expect(troubles("theme")).toHaveLength(1)

    // A verse in another look lets the main window's notice go, so it is news again after one.
    await act(async () => push({ theme: base, verse, backgroundKey: "d", foregroundKey: "c" }))
    await act(async () => push({ theme, verse, backgroundKey: "a", foregroundKey: "c" }))
    expect(troubles("theme")).toHaveLength(2)
  })

  it.each(views)("asks for changes when the %s screen can't listen for them", async (_, view) => {
    vi.useFakeTimers()
    const works = vi.mocked(listen).getMockImplementation()!
    vi.mocked(listen).mockImplementation((event, handler) =>
      event === "live-output-changed" ? Promise.reject("no event bus") : works(event, handler),
    )
    const shown = { theme: BUILTIN_THEMES[0], verse: null, media: image("Baptism") }
    root = createRoot(host)
    await act(async () => root.render(view))
    vi.mocked(listen).mockImplementation(works)
    expect(host.innerHTML).not.toContain("Baptism")
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(command === "get_live_output" ? shown : null),
    )
    await act(async () => vi.advanceTimersByTimeAsync(ASK_MS))
    expect(host.innerHTML).toContain("Baptism")
    expect(troubles()).toEqual([])
    vi.useRealTimers()
  })

  it.each(views)(
    "blames NDI, once, when only the %s picture for NDI can't be drawn",
    async (screen, view) => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
        throw new Error("no memory for a canvas")
      })
      root = createRoot(host)
      await act(async () => root.render(view))
      await feeds(true)
      push({ media: image("first"), backgroundKey: "first" })
      push({ media: image("next"), backgroundKey: "next" })
      expect(troubles("ndi")).toEqual([{ screen, what: "ndi" }])
      expect(troubles()).toEqual([])
    },
  )

  it.each(views)("draws the %s picture for NDI only while a feed is on", async (_, view) => {
    // The canvas a feed reads is the hidden one.
    let drawn = 0
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      if (this.getAttribute("aria-hidden")) drawn++
      return null
    })
    const change = () => push({ media: image("next"), backgroundKey: "next" })
    root = createRoot(host)
    await act(async () => root.render(view))
    change()
    expect(drawn).toBe(0)

    await feeds(true)
    // At once, not at the next change.
    expect(drawn).toBe(1)
    change()
    expect(drawn).toBeGreaterThan(1)

    await feeds(false)
    drawn = 0
    change()
    expect(drawn).toBe(0)
  })
})
