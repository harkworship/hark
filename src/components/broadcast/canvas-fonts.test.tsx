// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BroadcastTheme } from "@/types"

const drawn = vi.hoisted(() => ({ themes: [] as string[], ndi: 0 }))
vi.mock("@/lib/verse-renderer", () => ({
  renderVerse: vi.fn((ctx: CanvasRenderingContext2D, theme: { id: string }) => {
    // The output's hidden NDI mirror is the only aria-hidden canvas.
    if (ctx.canvas.getAttribute("aria-hidden")) drawn.ndi++
    else drawn.themes.push(theme.id)
    return {}
  }),
}))
// The live output follows one payload, straight away.
const live = vi.hoisted(() => ({ payload: null as unknown }))
vi.mock("@/lib/screens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/screens")>()),
  followState: (_e: string, _c: string, apply: (v: unknown) => void) => {
    apply(live.payload)
    return () => {}
  },
  hideSelf: vi.fn(),
}))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))
vi.mock("@/lib/ndi-status", () => ({
  getNdiStatus: vi.fn(() => Promise.resolve({ active: true, width: 1920, height: 1080, fps: 30 })),
  NDI_CONFIG_EVENT: "ndi-config-changed",
  NDI_OUTPUT_IDS: { audience: "audience" },
}))
vi.mock("@/lib/ndi-capture", () => ({
  NdiCanvasCapturer: class {
    start() {}
    stop() {}
  },
}))

import { SONG_LOOKS } from "@/components/studio/theme/song-looks"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { TILE_ONE } from "@/components/studio/theme/tiles"
import { CanvasFrame } from "./transition-compositor"
import { LiveOutputView } from "./live-output-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const chalk = SONG_LOOKS.find((l) => l.name === "Chalkboard")!.source
const night = SONG_LOOKS.find((l) => l.name === "Night sky")!.source

let finish: () => void = () => {}
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  drawn.themes = []
  drawn.ndi = 0
  // Caveat is still loading. Every other face is ready.
  let ready = false
  const arrived = new Promise<void>((r) => (finish = r))
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: {
      check: (f: string) => ready || !f.includes("Caveat"),
      load: async () => {
        await arrived
        ready = true
        return []
      },
    },
  })
  globalThis.ResizeObserver = class {
    private cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe(el: Element) {
      this.cb([{ contentRect: { width: 640 }, target: el } as ResizeObserverEntry], this)
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Reflect.deleteProperty(document, "fonts")
})

const fontsArrive = async () => {
  await act(async () => {
    finish()
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe("output canvases and web fonts", () => {
  it("paints the output frame again once the hand-drawn face loads", async () => {
    act(() => root.render(<CanvasFrame theme={chalk} verse={null} />))
    expect(drawn.themes).toEqual([chalk.id])
    await fontsArrive()
    expect(drawn.themes).toEqual([chalk.id, chalk.id])
  })

  it("does not paint an old theme over a new one when the face arrives late", async () => {
    act(() => root.render(<CanvasFrame theme={chalk} verse={null} />))
    act(() => root.render(<CanvasFrame theme={night} verse={null} />))
    drawn.themes = []
    await fontsArrive()
    expect(drawn.themes).not.toContain(chalk.id)
  })

  it("paints the NDI mirror again once the face loads", async () => {
    live.payload = { theme: chalk, verse: TILE_ONE }
    await act(async () => root.render(<LiveOutputView />))
    expect(drawn.ndi).toBe(1)
    await fontsArrive()
    expect(drawn.ndi).toBe(2)
  })

  it("paints the monitor canvas again once the face loads", async () => {
    act(() => root.render(<CanvasVerse theme={chalk} verse={null} />))
    const before = drawn.themes.length
    expect(before).toBeGreaterThan(0)
    await fontsArrive()
    expect(drawn.themes.length).toBe(before + 1)
  })

  it("does not paint an old theme over a new one when its picture arrives late", async () => {
    const pictures = new Map<string, HTMLImageElement>()
    vi.stubGlobal(
      "Image",
      class {
        constructor() {
          const img = document.createElement("img")
          Object.defineProperties(img, {
            src: { set: (url: string) => void pictures.set(url, img) },
            complete: { value: false },
          })
          return img
        }
      },
    )
    const withPicture = (id: string): BroadcastTheme => ({
      ...night,
      id,
      background: {
        ...night.background,
        type: "image",
        image: { url: `${id}.jpg`, fit: "cover", blur: 0, brightness: 100, tint: "#00000000" },
      },
    })
    const arrive = (id: string) =>
      act(() => void pictures.get(`${id}.jpg`)!.dispatchEvent(new Event("load")))
    act(() => root.render(<CanvasVerse theme={withPicture("old")} verse={null} />))
    act(() => root.render(<CanvasVerse theme={withPicture("new")} verse={null} />))
    arrive("new")
    arrive("old")
    expect(drawn.themes.at(-1)).toBe("new")
    vi.unstubAllGlobals()
  })
})
