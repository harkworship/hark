// @vitest-environment jsdom
/**
 * Preview and On screen show what the room shows. Each test mounts the room's
 * own frame and the two tiles for the same content, and compares every word
 * and shape they draw as a share of their own width.
 */
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BroadcastTheme, SongLayoutId, VerseRenderData } from "@/types/broadcast"
import { CanvasFrame } from "@/components/broadcast/transition-compositor"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { defaultSongDesign } from "@/lib/song-style"
import { DEFAULT_TRANSITION } from "@/types/transition"
import { StagePreview } from "./stage-preview"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/** One thing drawn, its numbers as a share of the canvas width. */
interface Mark {
  what: string
  at: number[]
}

let root: Root
let host: HTMLDivElement
let tileWidth: number
let marks: Mark[]

const sizeIn = (font: string) => parseFloat(/([\d.]+)px/.exec(font)![1]!)

/**
 * Keeps what a canvas is asked to draw. Its letters are a whole number of
 * pixels wide, as they are in a webview on an ordinary screen, so small type
 * runs wider than its share of big type.
 */
function watch(ctx: CanvasRenderingContext2D) {
  ctx.measureText = (text) => {
    const letter = Math.max(1, Math.round(sizeIn(ctx.font) * 0.5))
    return { width: text.length * letter } as TextMetrics
  }
  // The test canvas rounds a blur down to whole pixels. Webviews don't.
  const blurs = [0]
  const save = ctx.save.bind(ctx)
  const restore = ctx.restore.bind(ctx)
  ctx.save = () => {
    blurs.push(blurs.at(-1)!)
    save()
  }
  ctx.restore = () => {
    blurs.pop()
    restore()
  }
  Object.defineProperty(ctx, "shadowBlur", {
    get: () => blurs.at(-1),
    set: (px: number) => (blurs[blurs.length - 1] = px),
  })
  const keep = (what: string, x: number, y: number, ...sizes: number[]) => {
    const { a, b, c, d, e, f } = ctx.getTransform()
    const spot = [a * x + c * y + e, b * x + d * y + f, ...sizes.map((s) => s * a)]
    // A shadow is in the canvas's own pixels, whatever the transform.
    const shadow = [ctx.shadowBlur, ctx.shadowOffsetX, ctx.shadowOffsetY]
    marks.push({ what, at: [...spot, ...shadow].map((n) => n / ctx.canvas.width) })
  }
  ctx.fillText = (text, x, y) => keep(text, x, y, sizeIn(ctx.font))
  ctx.strokeText = (text, x, y) => keep(`outline ${text}`, x, y, sizeIn(ctx.font), ctx.lineWidth)
  ctx.fillRect = (x, y, w, h) => keep("box", x, y, w, h)
  ctx.moveTo = (x, y) => keep("shape", x, y)
  ctx.stroke = () => keep("line", 0, 0, ctx.lineWidth)
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const real = HTMLCanvasElement.prototype.getContext as (kind: string) => unknown
  const watched = new WeakSet<object>()
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
  ) {
    const ctx = real.call(this, kind) as CanvasRenderingContext2D
    if (!watched.has(ctx)) {
      watched.add(ctx)
      watch(ctx)
    }
    return ctx
  } as never)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private cb: (entries: unknown[]) => void
      constructor(cb: (entries: unknown[]) => void) {
        this.cb = cb
      }
      observe() {
        this.cb([{ contentRect: { width: tileWidth, height: (tileWidth * 9) / 16 } }])
      }
      unobserve() {}
      disconnect() {}
    },
  )
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** What `screen` draws, each mark once however often it is painted. */
function drawnBy(screen: ReactElement): Mark[] {
  marks = []
  act(() => root.render(screen))
  act(() => root.render(null))
  const seen = new Set<string>()
  return marks.filter((m) => {
    const key = JSON.stringify(m)
    return !seen.has(key) && !!seen.add(key)
  })
}

function expectSame(tile: Mark[], room: Mark[], which: string) {
  expect(
    tile.map((m) => m.what),
    which,
  ).toEqual(room.map((m) => m.what))
  room.forEach((m, i) =>
    m.at.forEach((n, j) => expect(tile[i]!.at[j], `${which}: ${m.what} (${j})`).toBeCloseTo(n, 4)),
  )
}

const [DARK, LIGHT, OVERLAY] = BUILTIN_THEMES as [BroadcastTheme, BroadcastTheme, BroadcastTheme]
const VERSE: VerseRenderData = {
  reference: "John 3:16",
  segments: [
    {
      verseNumber: 16,
      text: "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.",
    },
  ],
}
const LONG: VerseRenderData = {
  reference: "Psalm 119:1-8",
  segments: Array.from({ length: 5 }, () => VERSE.segments[0]!),
}
const TWO_LANGUAGES: VerseRenderData = {
  ...VERSE,
  secondary: {
    segments: [{ text: "Na sɛnea Onyankopɔn dɔ wiase ni, sɛ ɔde ne Ba a ɔwoo no koro mae" }],
  },
}
const HYMN: VerseRenderData = {
  reference: "",
  segments: [{ text: "Sing the wondrous love of Jesus\nSing His mercy and His grace" }],
  song: {
    kind: "verse",
    label: "Verse 1",
    title: "When We All Get to Heaven and See Him Face to Face",
    number: 633,
    credit: "Words: Eliza E. Hewitt, 1898 · Music: Emily D. Wilson · Public domain",
  },
}
const hymnTheme = (layout: SongLayoutId): BroadcastTheme => ({
  ...DARK,
  song: { ...defaultSongDesign(DARK), layout, chorusLayout: layout, verseTag: true },
})
/** A shape, a line and a label of the theme's own, and an effect on the words. */
const DECORATED: BroadcastTheme = {
  ...DARK,
  overlays: [
    {
      id: "card",
      type: "shape",
      shape: "rect",
      fillType: "solid",
      fill: "#102030",
      fillGradient: null,
      stroke: "#ffffff",
      strokeWidth: 4,
      radius: 24,
      shadow: { color: "#000000", blur: 40, x: 0, y: 12 },
      x: 100,
      y: 80,
      w: 900,
      h: 300,
      rotation: 0,
      opacity: 1,
      layer: "front",
      zIndex: 1,
    },
    {
      id: "rule",
      type: "shape",
      shape: "line",
      fillType: "solid",
      fill: "#ffffff",
      fillGradient: null,
      stroke: "#ffffff",
      strokeWidth: 6,
      radius: 0,
      shadow: null,
      x: 100,
      y: 900,
      w: 600,
      h: 6,
      rotation: 0,
      opacity: 1,
      layer: "front",
      zIndex: 2,
    },
  ],
  label: {
    text: "Grace Chapel",
    fontFamily: "Geist Variable",
    fontSize: 28,
    fontWeight: 500,
    color: "#ffffff",
    x: 80,
    y: 980,
  },
  textEffect: {
    kind: "lift",
    color: "#000000",
    intensity: 70,
    softness: 32,
    distance: 14,
    reference: true,
  },
}

describe.each([
  ["a small", 200],
  ["a big", 640],
])("%s tile", (_, width) => {
  it.each<[string, BroadcastTheme, VerseRenderData]>([
    ["a verse in the lower third", OVERLAY, VERSE],
    ["a verse on Classic Dark", DARK, VERSE],
    ["a verse on Modern Light", LIGHT, VERSE],
    ["a verse shrunk to fit", OVERLAY, LONG],
    ["a verse in two languages", DARK, TWO_LANGUAGES],
    ["a centred hymn", hymnTheme("centred"), HYMN],
    ["a hymn in the lower third", hymnTheme("lower-third"), HYMN],
    ["a hymn beside its title", hymnTheme("split-title"), HYMN],
    ["a hymn with a bar beside it", hymnTheme("left-aligned"), HYMN],
    ["a hymn in two columns", hymnTheme("two-columns"), HYMN],
    ["a hymn's title slide", DARK, { ...HYMN, song: { ...HYMN.song!, kind: "title" } }],
    ["a verse with shapes, a label and lifted words", DECORATED, VERSE],
  ])("draws %s where the room has it", (_name, theme, verse) => {
    tileWidth = width
    const shared = { theme, verse, media: null, slide: null }
    const room = drawnBy(<CanvasFrame theme={theme} verse={verse} />)
    expect(room.length).toBeGreaterThan(2)
    expectSame(drawnBy(<StagePreview {...shared} />), room, "Preview")

    const layers = drawnBy(
      <>
        <CanvasFrame theme={theme} verse={verse} layer="background" />
        <CanvasFrame theme={theme} verse={verse} layer="foreground" />
      </>,
    )
    const onScreen = drawnBy(
      <StagePreview
        {...shared}
        program
        transition={DEFAULT_TRANSITION}
        backgroundKey="back"
        foregroundKey="words"
      />,
    )
    expectSame(onScreen, layers, "On screen")
  })
})
