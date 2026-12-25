// @vitest-environment jsdom
/**
 * Hymns on the live output. Each test takes content live through the real
 * stores, hands the payload the store sends to Rust to the output window, and
 * reads the pixels the real renderer paints on its canvases.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// What the app sends to the output, and the themes file on disk.
const live = vi.hoisted(() => ({ payload: null as unknown, disk: new Map<string, unknown>() }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: { payload?: unknown }) => {
    if (cmd === "set_live_output") live.payload = args?.payload ?? null
    return Promise.resolve(undefined)
  }),
  convertFileSrc: (p: string) => p,
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(() =>
    Promise.resolve({
      get: vi.fn((k: string) => Promise.resolve(live.disk.get(k))),
      set: vi.fn((k: string, v: unknown) => {
        live.disk.set(k, v)
        return Promise.resolve()
      }),
      save: vi.fn(() => Promise.resolve()),
    }),
  ),
}))
// The output window follows the payload the store sent last.
vi.mock("@/lib/screens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/screens")>()),
  followState: (_e: string, _c: string, apply: (v: unknown) => void) => {
    apply(live.payload)
    return () => {}
  },
  hideSelf: vi.fn(),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))
vi.mock("@/lib/ndi-status", () => ({
  getNdiStatus: vi.fn(() => Promise.resolve(null)),
  NDI_CONFIG_EVENT: "ndi-config-changed",
  NDI_OUTPUT_IDS: { audience: "audience" },
}))

import type { Song } from "@/types"
import type { BroadcastTheme, ThemeImageOverlay } from "@/types/broadcast"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { defaultSongDesign, keepOwnArea, ownAreaBox, songBoxesFor } from "@/lib/song-style"
import {
  hydrateBroadcastThemes,
  saveBroadcastThemes,
  useBroadcastStore,
} from "@/stores/broadcast-store"
import { scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import { LiveOutputView } from "./live-output-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const SONG: Song = {
  id: 633,
  number: 633,
  title: "When We All Get to Heaven",
  collection: "SDA Hymnal",
  hymnalSlug: "sda",
  sections: [
    {
      position: 0,
      label: "Verse 1",
      kind: "verse",
      text: "Sing the wondrous love of Jesus\nSing His mercy and His grace",
    },
    {
      position: 1,
      label: "Chorus",
      kind: "chorus",
      text: "When we all get to heaven\nWhat a day of rejoicing that will be",
    },
  ],
}

/**
 * Pictures in jsdom never load. These are small solid canvases that arrive
 * when the test says, the way a decoded data URL does in the app.
 */
const pending: (() => void)[] = []
/** Every URL a picture was asked to load, in order. */
const requested: string[] = []
const RealImage = globalThis.Image
function fakeImages(colour: string) {
  globalThis.Image = class {
    constructor() {
      const el = document.createElement("canvas")
      el.width = 8
      el.height = 8
      const g = el.getContext("2d")!
      g.fillStyle = colour
      g.fillRect(0, 0, 8, 8)
      let loaded = false
      let src = ""
      Object.defineProperties(el, {
        complete: { get: () => loaded },
        naturalWidth: { get: () => (loaded ? 8 : 0) },
        naturalHeight: { get: () => (loaded ? 8 : 0) },
        src: {
          get: () => src,
          set: (v: string) => {
            src = v
            requested.push(v)
            pending.push(() => {
              loaded = true
              el.dispatchEvent(new Event("load"))
            })
          },
        },
      })
      return el
    }
  } as unknown as typeof Image
}
async function imagesArrive() {
  await act(async () => {
    for (const load of pending.splice(0)) load()
  })
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  live.payload = null
  live.disk.clear()
  pending.length = 0
  requested.length = 0
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  useScheduleStore.setState({ liveItem: null, cuedItem: null, cuedIndex: 0, liveSlideIndex: 0 })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  globalThis.Image = RealImage
})

/** Take a hymn slide live through the schedule, then open the output on what was sent. */
function takeLive(theme: BroadcastTheme, slide: number) {
  useBroadcastStore.setState({
    themes: [...BUILTIN_THEMES.filter((t) => t.id !== theme.id), theme],
    songThemeId: theme.id,
  })
  scheduleActions.cueSong(SONG, slide)
  scheduleActions.commitLive()
  act(() => root.render(<LiveOutputView />))
}

/**
 * The output's two layers: the background, painted on black, and the words,
 * on a clear canvas over it. The hidden NDI copy takes no part.
 */
function layers(): (HTMLCanvasElement | null)[] {
  const all = [...host.querySelectorAll("canvas")].filter((c) => !c.getAttribute("aria-hidden"))
  const clear = (c: HTMLCanvasElement) => c.style.background === "transparent"
  return [all.find((c) => !clear(c)) ?? null, all.find(clear) ?? null]
}

function pixel(c: HTMLCanvasElement, x: number, y: number): number[] {
  return [...c.getContext("2d")!.getImageData(x, y, 1, 1).data]
}

/** The box around every painted pixel above `bottom`, in canvas pixels. */
function inkBox(c: HTMLCanvasElement, bottom = c.height) {
  const { data, width } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height)
  const height = Math.min(bottom, c.height)
  let x0 = width
  let y0 = height
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 0) {
        x0 = Math.min(x0, x)
        y0 = Math.min(y0, y)
        x1 = Math.max(x1, x)
        y1 = Math.max(y1, y)
      }
  return x1 < 0 ? null : { x0, y0, x1, y1 }
}

const base = BUILTIN_THEMES[1]
const songTheme = (patch: Partial<BroadcastTheme> = {}): BroadcastTheme => ({
  ...base,
  id: "hymns",
  builtin: false,
  overlays: [],
  label: null,
  song: { ...defaultSongDesign(base), footer: false },
  ...patch,
})

describe("hymns on the live output", () => {
  it("draws a hymn's title slide on the output", () => {
    const theme = songTheme({
      song: { ...defaultSongDesign(base), footer: false, titleSlide: true },
    })
    takeLive(theme, 0)
    const payload = live.payload as {
      verse: { song: { kind: string } }
      foregroundKey: string | null
    }
    expect(payload.verse.song.kind).toBe("title")
    // The title is words on the slide, so it gets a words layer.
    expect(payload.foregroundKey).toBeTruthy()
    const [, words] = layers()
    // And the words layer paints the number and title.
    expect(inkBox(words!)).not.toBeNull()
  })

  it("draws a logo added in the Studio on the output once it loads", async () => {
    fakeImages("#ff0000")
    const logo: ThemeImageOverlay = {
      id: "logo",
      type: "image",
      role: "logo",
      src: "data:image/png;base64,bG9nbw==",
      fit: "stretch",
      x: 1600,
      y: 60,
      w: 200,
      h: 200,
      rotation: 0,
      opacity: 1,
      layer: "front",
      zIndex: 1,
    }
    takeLive(songTheme({ overlays: [logo] }), 0)
    const [, words] = layers()
    expect(pixel(words!, 1700, 160)[3]).toBe(0)
    await imagesArrive()
    // The words layer loaded the logo and painted again.
    expect(pixel(words!, 1700, 160)).toEqual([255, 0, 0, 255])
  })

  it("draws a photo uploaded in the Studio behind a live hymn", async () => {
    fakeImages("#00ff00")
    const photo = songTheme({
      background: {
        ...base.background,
        type: "image",
        image: {
          url: "data:image/png;base64,cGhvdG8=",
          fit: "cover",
          blur: 0,
          brightness: 100,
          tint: null,
        },
        adjust: null,
        filter: null,
      },
      textBox: { ...base.textBox, enabled: false },
    })
    takeLive(photo, 0)
    await imagesArrive()
    const [back] = layers()
    expect(pixel(back!, 20, 20)).toEqual([0, 255, 0, 255])
  })

  it("loads the photo behind a hymn only for the layers that draw it", async () => {
    fakeImages("#00ff00")
    const url = "data:image/png;base64,YmVoaW5k"
    const photo = songTheme({
      background: {
        ...base.background,
        type: "image",
        image: { url, fit: "cover", blur: 0, brightness: 100, tint: null },
        adjust: null,
        filter: null,
      },
    })
    takeLive(photo, 0)
    await imagesArrive()
    // Each background canvas loads the photo once. The words layer, painted
    // over it on a clear canvas, never does.
    const backs = [...host.querySelectorAll("canvas")].filter(
      (c) => c.style.background !== "transparent",
    )
    expect(backs.length).toBeGreaterThan(0)
    expect(requested.filter((u) => u === url)).toHaveLength(backs.length)
  })

  describe("a theme saved before the Song designer", () => {
    // A scripture theme the operator made with a narrow text area in the top left.
    const old: BroadcastTheme = {
      ...BUILTIN_THEMES[0],
      id: "old",
      name: "Old hymns",
      builtin: false,
      overlays: [],
      label: null,
      // The words come up over black, rather than after it has left.
      transition: { type: "crossfade", durationMs: 300, easing: "linear", direction: "up" },
      layout: {
        ...BUILTIN_THEMES[0].layout,
        anchor: "top-left",
        textAlign: "left",
        textAreaWidth: 40,
        textAreaHeight: 50,
        padding: { top: 40, right: 40, bottom: 40, left: 80 },
        offsetX: 0,
        offsetY: 0,
      },
    }
    delete (old as { song?: unknown }).song

    it("keeps its own text area for hymns, on the output too", async () => {
      live.disk.set("customThemes", [old])
      live.disk.set("songThemeId", old.id)
      await hydrateBroadcastThemes()
      const loaded = useBroadcastStore.getState().themes.find((t) => t.id === old.id)!
      expect(loaded.song?.ownArea).toBe(true)

      takeLive(loaded, 0)
      const [, words] = layers()
      // The lyrics, above the hymn's footer line.
      const footer = songBoxesFor(loaded, null).footer
      const ink = inkBox(words!, footer.y)!
      const area = ownAreaBox(loaded)
      // The words sit inside the theme's own area, not the preset's centre box.
      expect(ink.x0).toBeGreaterThanOrEqual(area.x - 2)
      expect(ink.x1).toBeLessThanOrEqual(area.x + area.width + 2)
      expect(ink.y0).toBeGreaterThanOrEqual(area.y - 2)
      expect(ink.y1).toBeLessThanOrEqual(area.y + area.height + 2)
      expect(area.x + area.width).toBeLessThan(1920 * 0.45)

      // Saving writes the new format, so a theme made from now on is not marked.
      await saveBroadcastThemes()
      expect(live.disk.get("themeFormat")).toBe(2)
    })

    it("places the lyrics by the theme's text alignment, not its anchor", () => {
      // A tall area in the middle of the screen, with the words set to its top.
      const mid = keepOwnArea({
        ...old,
        layout: { ...old.layout, anchor: "center", textAreaHeight: 80 },
      })
      expect(mid.song?.ownArea).toBe(true)
      expect(mid.verseText.verticalAlign).toBe("top")

      takeLive(mid, 0)
      const [, words] = layers()
      const area = ownAreaBox(mid)
      expect(area.y + area.height).toBeLessThan(songBoxesFor(mid, null).footer.y)
      const ink = inkBox(words!, area.y + area.height)!
      // The words start at the top of the area, with the spare room below them.
      expect(ink.y0).toBeGreaterThanOrEqual(area.y - 2)
      expect(ink.y0 - area.y).toBeLessThan(area.y + area.height - ink.y1)
    })
  })
})
