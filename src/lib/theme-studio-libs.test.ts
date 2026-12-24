// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import type {
  BroadcastTheme,
  ThemeOverlay,
  ThemeShapeOverlay,
  VerseRenderData,
} from "@/types/broadcast"
import { BUILTIN_THEMES } from "./builtin-themes"
import {
  colourLuminance,
  contrastRatio,
  judgeReadability,
  luminance,
  measureReadability,
  parseColour,
  pixelsContrast,
  READABLE_RATIO,
  sampleRect,
  verdict,
  type PixelImage,
} from "./readability"
import {
  adjustOf,
  filterOf,
  focusOf,
  imageFilter,
  NO_ADJUST,
  objectPosition,
  placePicture,
  videoFilter,
} from "./background-adjust"
import { filterCss } from "./element-look"
import { renderVerse } from "./verse-renderer"
import { defaultSongDesign } from "./song-style"
import {
  effectKindOf,
  effectStyle,
  makeEffect,
  referenceEffect,
  verseStyleOf,
  withAlpha,
} from "./text-effects"
import { normalizeTheme } from "./theme-normalize"
import { BUNDLED_FONTS } from "@/components/studio/theme/fonts"

const base = BUILTIN_THEMES[0]
const verse: VerseRenderData = {
  reference: "John 3:16",
  segments: [{ verseNumber: 16, text: "For God so loved the world." }],
}

function withBg(colour: string, text: string): BroadcastTheme {
  return {
    ...base,
    background: { ...base.background, type: "solid", color: colour, image: null, gradient: null },
    textBox: { ...base.textBox, enabled: false },
    verseText: { ...base.verseText, color: text },
    reference: { ...base.reference, color: text },
    overlays: [],
  }
}

describe("readability maths", () => {
  it("matches the WCAG luminance and contrast figures", () => {
    expect(luminance(0, 0, 0)).toBe(0)
    expect(luminance(255, 255, 255)).toBeCloseTo(1, 5)
    expect(contrastRatio(1, 0)).toBeCloseTo(21, 5)
    expect(contrastRatio(0, 1)).toBeCloseTo(21, 5)
    // #767676 on white is the classic 4.54:1 pass.
    expect(contrastRatio(colourLuminance("#767676"), 1)).toBeCloseTo(4.54, 1)
  })

  it("reads hex and rgb colours", () => {
    expect(parseColour("#fff")).toEqual([255, 255, 255])
    expect(parseColour("#102030")).toEqual([16, 32, 48])
    expect(parseColour("rgb(1, 2, 3)")).toEqual([1, 2, 3])
    expect(parseColour("rgba(1, 2, 3, 0.5)")).toEqual([1, 2, 3])
    // One it can't read counts as white, a part it can't read too.
    expect(parseColour("tomato")).toEqual([255, 255, 255])
    expect(parseColour("rgb(1, x, 3)")).toEqual([255, 255, 255])
  })

  it("takes the worst tenth of the pixels, and reads see-through as black", () => {
    // Ninety white pixels and ten black ones, under white text.
    const px: number[] = []
    for (let i = 0; i < 90; i++) px.push(255, 255, 255, 255)
    for (let i = 0; i < 10; i++) px.push(0, 0, 0, 255)
    expect(pixelsContrast(px, 1)).toBeCloseTo(1, 5)
    // A fully see-through pixel counts as black behind white text.
    expect(pixelsContrast([255, 255, 255, 0], 1)).toBeCloseTo(21, 5)
    expect(pixelsContrast([], 1)).toBe(21)
  })

  it("passes at 4.5:1 and rounds the ratio", () => {
    expect(verdict(READABLE_RATIO)).toEqual({ ratio: 4.5, ok: true })
    expect(verdict(4.49)).toEqual({ ratio: 4.5, ok: false })
    expect(verdict(12.345).ratio).toBe(12.3)
  })
})

describe("readability on a photo", () => {
  // A made-up 40 x 20 photo with the words over its middle 20 x 10.
  const W = 40
  const H = 20
  const words = { x: 10, y: 5, width: 20, height: 10 }
  function photo(at: (x: number, y: number) => number): PixelImage {
    const data = new Uint8ClampedArray(W * H * 4)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const v = at(x, y)
        data.set([v, v, v, 255], (y * W + x) * 4)
      }
    return { data, width: W, height: H }
  }
  const white = [{ rect: words, colour: "#ffffff" }]

  it("fails a bright photo under white words", () => {
    const r = judgeReadability(
      photo(() => 235),
      white,
    )
    expect(r.ok).toBe(false)
    expect(r.ratio).toBeLessThan(1.5)
  })

  it("passes the same photo darkened", () => {
    // Darken at 70 % leaves 30 % of each channel.
    const r = judgeReadability(
      photo(() => Math.round(235 * 0.3)),
      white,
    )
    expect(r.ok).toBe(true)
    expect(r.ratio).toBeGreaterThan(READABLE_RATIO)
  })

  it("fails a dark, busy photo when a tenth of it under the words is bright", () => {
    // Every tenth pixel under the words is bright sky.
    const busy = (share: number) =>
      photo((x, y) => {
        const i = (y - words.y) * words.width + (x - words.x)
        return i % Math.round(1 / share) === 0 ? 250 : 20
      })
    expect(judgeReadability(busy(0.1), white).ok).toBe(false)
    // The average of that photo would pass, which is why the check uses the worst tenth.
    expect(judgeReadability(busy(0.05), white).ok).toBe(true)
  })

  it("only reads the pixels under the words", () => {
    const sky = photo((_x, y) => (y < words.y ? 255 : 10))
    expect(sampleRect(sky, words)).toHaveLength(words.width * words.height * 4)
    expect(judgeReadability(sky, white).ok).toBe(true)
    // A box that runs off the photo is clipped, not wrapped.
    expect(sampleRect(sky, { x: 30, y: 15, width: 50, height: 50 })).toHaveLength(10 * 5 * 4)
    expect(sampleRect(sky, { x: 50, y: 0, width: 5, height: 5 })).toEqual([])
  })

  it("rests on the hardest area to read", () => {
    const img = photo(() => 20)
    const r = judgeReadability(img, [
      { rect: words, colour: "#ffffff" },
      { rect: { x: 0, y: 0, width: 5, height: 5 }, colour: "#222222" },
    ])
    expect(r.ok).toBe(false)
    // Listed first, the hard area still decides.
    const first = judgeReadability(img, [
      { rect: { x: 0, y: 0, width: 5, height: 5 }, colour: "#222222" },
      { rect: words, colour: "#ffffff" },
    ])
    expect(first).toEqual(r)
  })
})

describe("measureReadability", () => {
  it("passes white words on a dark background", () => {
    const r = measureReadability(withBg("#101010", "#ffffff"), verse)
    expect(r?.ok).toBe(true)
    expect(r!.ratio).toBeGreaterThan(15)
  })

  it("fails white words on a light background", () => {
    const r = measureReadability(withBg("#f4efe2", "#ffffff"), verse)
    expect(r?.ok).toBe(false)
    expect(r!.ratio).toBeLessThan(1.5)
  })

  it("counts a shade behind the words", () => {
    const shaded = withBg("#f4efe2", "#ffffff")
    shaded.textBox = { ...shaded.textBox, enabled: true, color: "#000000", opacity: 0.85 }
    expect(measureReadability(shaded, verse)?.ok).toBe(true)
  })

  it("ignores a hidden reference", () => {
    const t = withBg("#101010", "#ffffff")
    t.reference = { ...t.reference, color: "#151515" }
    expect(measureReadability(t, verse)?.ok).toBe(false)
    t.layers = { reference: { hidden: true } }
    expect(measureReadability(t, verse)?.ok).toBe(true)
  })
})

describe("background adjust", () => {
  const photo: BroadcastTheme = {
    ...base,
    background: {
      ...base.background,
      type: "image",
      image: { url: "data:x", fit: "cover", blur: 0, brightness: 100, tint: null },
      adjust: { ...NO_ADJUST, blur: 50, brightness: 20, contrast: -20, darken: 30 },
    },
  }

  it("only applies to photos and videos", () => {
    expect(adjustOf(photo)?.darken).toBe(30)
    expect(adjustOf({ ...photo, background: { ...photo.background, type: "solid" } })).toBeNull()
  })

  it("builds the same blur for the canvas and the video", () => {
    const a = adjustOf(photo)
    expect(imageFilter(0, 100, a, 1)).toBe("blur(15px) brightness(1.1) contrast(0.9)")
    // Half the size, half the blur.
    expect(imageFilter(0, 100, a, 0.5)).toBe("blur(7.5px) brightness(1.1) contrast(0.9)")
    // 15 px of 1920 is 0.78125 % of the width.
    expect(videoFilter(a)).toMatch(/^blur\(0\.78\d*cqw\) brightness\(1\.1\) contrast\(0\.9\)$/)
    expect(imageFilter(0, 100, NO_ADJUST, 1)).toBeNull()
    expect(videoFilter(null)).toBeUndefined()
  })

  it("keeps an old theme's blur and brightness", () => {
    expect(imageFilter(4, 80, null, 1)).toBe("blur(4px) brightness(0.8)")
  })

  it("puts the filter first, the same for the canvas and the video", () => {
    const f = { type: "mono" as const, strength: 60 }
    const t = { ...photo, background: { ...photo.background, filter: f } }
    expect(filterOf(t)).toEqual(f)
    const a = adjustOf(t)
    expect(imageFilter(0, 100, a, 1, filterOf(t))).toBe(
      `${filterCss("mono", 60)} blur(15px) brightness(1.1) contrast(0.9)`,
    )
    expect(videoFilter(a, filterOf(t))?.startsWith(`${filterCss("mono", 60)} blur(`)).toBe(true)
    expect(videoFilter(null, filterOf(t))).toBe(filterCss("mono", 60))
    // No filter on a colour, at zero strength, or for Original.
    expect(filterOf({ ...t, background: { ...t.background, type: "solid" } })).toBeNull()
    expect(
      filterOf({ ...t, background: { ...t.background, filter: { ...f, strength: 0 } } }),
    ).toBeNull()
    expect(
      filterOf({ ...t, background: { ...t.background, filter: { type: "none", strength: 100 } } }),
    ).toBeNull()
  })
})

describe("photo position", () => {
  it("places a picture the way CSS object-fit and object-position do", () => {
    // A 4:3 picture covering a 16:9 frame overflows by 360 px top to bottom.
    expect(placePicture(1440, 1080, 1920, 1080, "cover")).toEqual({
      x: 0,
      y: -180,
      w: 1920,
      h: 1440,
    })
    expect(placePicture(1440, 1080, 1920, 1080, "cover", { x: 0.5, y: 0 }).y).toBeCloseTo(0)
    expect(placePicture(1440, 1080, 1920, 1080, "cover", { x: 0.5, y: 1 }).y).toBe(-360)
    // Contain leaves a gap at the sides, and the focus moves it.
    expect(placePicture(1440, 1080, 1920, 1080, "contain", { x: 0, y: 0.5 })).toEqual({
      x: 0,
      y: 0,
      w: 1440,
      h: 1080,
    })
    expect(placePicture(1440, 1080, 1920, 1080, "stretch", { x: 0, y: 0 })).toEqual({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
    })
    expect(objectPosition({ x: 0.25, y: 1 })).toBe("25% 100%")
    expect(focusOf(base)).toEqual({ x: 0.5, y: 0.5 })
  })

  it("draws the photo at its focus in the output", () => {
    // A picture that is red on top and blue below, taller than the frame.
    const pic = document.createElement("canvas")
    pic.width = 40
    pic.height = 60
    const pc = pic.getContext("2d")!
    pc.fillStyle = "#ff0000"
    pc.fillRect(0, 0, 40, 30)
    pc.fillStyle = "#0000ff"
    pc.fillRect(0, 30, 40, 30)
    Object.defineProperties(pic, {
      complete: { value: true },
      naturalWidth: { value: 40 },
      naturalHeight: { value: 60 },
    })
    const cache = new Map([["pic", pic as unknown as HTMLImageElement]])
    const topLeft = (y: number) => {
      const t: BroadcastTheme = {
        ...base,
        resolution: { width: 160, height: 90 },
        background: {
          ...base.background,
          type: "image",
          image: { url: "pic", fit: "cover", blur: 0, brightness: 100, tint: null },
          focus: { x: 0.5, y },
        },
        textBox: { ...base.textBox, enabled: false },
        overlays: [],
      }
      const c = document.createElement("canvas")
      c.width = 160
      c.height = 90
      const ctx = c.getContext("2d")!
      renderVerse(ctx, t, null, { scale: 1, imageCache: cache, layer: "background" })
      return [...ctx.getImageData(2, 2, 1, 1).data.slice(0, 3)]
    }
    // Focus at the top shows the red half; at the bottom, the blue half.
    expect(topLeft(0)).toEqual([255, 0, 0])
    expect(topLeft(1)).toEqual([0, 0, 255])
  })
})

describe("shapes and pictures on a theme", () => {
  const box = { x: 60, y: 20, w: 40, h: 40, zIndex: 1, rotation: 0, opacity: 1 }
  const shape: ThemeShapeOverlay = {
    ...box,
    id: "s",
    type: "shape",
    shape: "rect",
    layer: "front",
    fill: "#0000ff",
    stroke: "#ff0000",
    strokeWidth: 0,
    radius: 0,
  }
  const [RED, GREEN, BLUE, BLACK] = ["255,0,0", "0,255,0", "0,0,255", "0,0,0"]

  /** The colour at a point of a black slide with these on it. */
  function drawn(
    overlays: ThemeOverlay[],
    cache?: Map<string, HTMLImageElement>,
    layers?: BroadcastTheme["layers"],
  ) {
    const c = document.createElement("canvas")
    c.width = 160
    c.height = 90
    const ctx = c.getContext("2d")!
    const resolution = { width: 160, height: 90 }
    const t = { ...withBg("#000000", "#ffffff"), resolution, overlays, layers }
    renderVerse(ctx, t, null, { imageCache: cache })
    return (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data.slice(0, 3).join()
  }

  it("puts an outline round a shape only when it has one", () => {
    const plain = drawn([shape])
    expect([plain(59, 40), plain(60, 40), plain(80, 40)]).toEqual([BLACK, BLUE, BLUE])
    const outlined = drawn([{ ...shape, strokeWidth: 6 }])
    expect([outlined(58, 40), outlined(61, 40), outlined(80, 40)]).toEqual([RED, RED, BLUE])
  })

  it("fills a shape with its colour once it's set back from a gradient", () => {
    const fillGradient = {
      type: "linear" as const,
      angle: 0,
      stops: [
        { position: 0, color: "#ff0000" },
        { position: 30, color: "#ff0000" },
        { position: 70, color: "#00ff00" },
        { position: 100, color: "#00ff00" },
      ],
    }
    const blend = drawn([{ ...shape, fillType: "gradient", fillGradient }])
    expect([blend(62, 40), blend(97, 40)]).toEqual([RED, GREEN])
    // The Studio keeps the gradient, so picking it again brings it back.
    const solid = drawn([{ ...shape, fillType: "solid", fillGradient }])
    expect([solid(62, 40), solid(97, 40)]).toEqual([BLUE, BLUE])
  })

  it("turns a shape about its own middle", () => {
    const bar = { ...shape, y: 35, h: 10 }
    const flat = drawn([bar])
    expect([flat(62, 40), flat(80, 25)]).toEqual([BLUE, BLACK])
    const upright = drawn([{ ...bar, rotation: 90 }])
    expect([upright(62, 40), upright(80, 25)]).toEqual([BLACK, BLUE])
  })

  it("draws a line across the middle of its box, and never so thin it's gone", () => {
    const line = drawn([{ ...shape, shape: "line", strokeWidth: 4 }])
    expect([line(80, 40), line(80, 30), line(80, 50)]).toEqual([RED, BLACK, BLACK])
    const thin = drawn([{ ...shape, y: 20.5, shape: "line", strokeWidth: 0.1 }])
    expect(thin(80, 40)).toBe(RED)
  })

  it("leaves out a shape hidden in the Studio", () => {
    const at = (hidden: boolean) => drawn([shape], undefined, { s: { hidden } })(80, 40)
    expect(at(false)).toBe(BLUE)
    expect(at(true)).toBe(BLACK)
  })

  it("mirrors a flipped picture where it stands", () => {
    // Red on the left half, blue on the right.
    const pic = document.createElement("canvas")
    pic.width = 40
    pic.height = 40
    const pc = pic.getContext("2d")!
    pc.fillStyle = "#ff0000"
    pc.fillRect(0, 0, 20, 40)
    pc.fillStyle = "#0000ff"
    pc.fillRect(20, 0, 20, 40)
    Object.defineProperties(pic, {
      complete: { value: true },
      naturalWidth: { value: 40 },
      naturalHeight: { value: 40 },
    })
    const cache = new Map([["pic", pic as unknown as HTMLImageElement]])
    const across = (flip: boolean) => {
      const at = drawn(
        [{ ...box, id: "p", type: "image", layer: "front", src: "pic", fit: "cover", flip }],
        cache,
      )
      return [at(50, 40), at(65, 40), at(95, 40), at(110, 40)]
    }
    expect(across(false)).toEqual([BLACK, RED, BLUE, BLACK])
    expect(across(true)).toEqual([BLACK, BLUE, RED, BLACK])
  })
})

describe("theme label", () => {
  const dark: BroadcastTheme = {
    ...base,
    resolution: { width: 320, height: 180 },
    background: { ...base.background, type: "solid", color: "#000000", image: null },
    textBox: { ...base.textBox, enabled: false },
    overlays: [],
    label: {
      text: "Evening service",
      fontFamily: "sans-serif",
      fontSize: 24,
      fontWeight: 700,
      color: "#ffffff",
      x: 10,
      y: 10,
    },
  }
  function draw(t: BroadcastTheme): Uint8ClampedArray {
    const c = document.createElement("canvas")
    c.width = 320
    c.height = 180
    const ctx = c.getContext("2d")!
    renderVerse(ctx, t, verse, { scale: 1 })
    return ctx.getImageData(0, 0, 320, 60).data
  }
  const lit = (px: Uint8ClampedArray) => px.filter((v, i) => i % 4 === 0 && v > 128).length

  it("draws on every verse in the output, and not when hidden", () => {
    expect(lit(draw(dark))).toBeGreaterThan(20)
    expect(lit(draw({ ...dark, label: null }))).toBe(0)
    expect(lit(draw({ ...dark, layers: { label: { hidden: true } } }))).toBe(0)
  })

  it("counts toward readability", () => {
    const t = withBg("#101010", "#ffffff")
    expect(measureReadability(t, verse)?.ok).toBe(true)
    const label = { ...dark.label!, x: 96, y: 72, fontSize: 60, color: "#202020" }
    expect(measureReadability({ ...t, label }, verse)?.ok).toBe(false)
    expect(
      measureReadability({ ...t, label, layers: { label: { hidden: true } } }, verse)?.ok,
    ).toBe(true)
  })
})

describe("song bar", () => {
  it("fades in with the lines on a Left aligned slide", () => {
    const t: BroadcastTheme = {
      ...withBg("#000000", "#ffffff"),
      resolution: { width: 640, height: 360 },
      song: { ...defaultSongDesign(base), layout: "left-aligned", chorusLayout: "left-aligned" },
    }
    const hymn: VerseRenderData = {
      reference: "x",
      segments: [{ text: "Sing the wondrous love of Jesus\nSing His mercy and His grace" }],
      song: { kind: "verse", label: "Verse 1", title: "Hymn", number: 633 },
    }
    const barAt = (progress?: number, opacity?: number) => {
      const c = document.createElement("canvas")
      c.width = 640
      c.height = 360
      const ctx = c.getContext("2d")!
      const m = renderVerse(ctx, t, hymn, {
        scale: 1,
        opacity,
        reveal: progress === undefined ? undefined : { progress },
      })
      const bar = m!.song!.bar!
      const px = ctx.getImageData(
        Math.floor(bar.x + bar.width / 2),
        Math.floor(bar.y + bar.height / 2),
        1,
        1,
      )
      return px.data[0]
    }
    expect(barAt()).toBeGreaterThan(200)
    expect(barAt(1)).toBeGreaterThan(200)
    expect(barAt(0)).toBe(0)
    const half = barAt(0.5)
    expect(half).toBeGreaterThan(60)
    expect(half).toBeLessThan(200)
    // The reveal joins the frame's own fade, never replaces it.
    const faded = barAt(1, 0.5)
    expect(faded).toBeGreaterThan(100)
    expect(faded).toBeLessThan(220)
  })

  it("fades the Box plate in with the lines, like Highlight's", () => {
    // Black words on black, so only the white plate shows.
    const t: BroadcastTheme = {
      ...withBg("#000000", "#000000"),
      resolution: { width: 640, height: 360 },
      song: defaultSongDesign(base),
      textEffect: { ...makeEffect("box"), color: "#ffffff", intensity: 100 },
    }
    const hymn: VerseRenderData = {
      reference: "x",
      segments: [{ text: "Sing the wondrous love of Jesus\nSing His mercy and His grace" }],
      song: { kind: "verse", label: "Verse 1", title: "Hymn", number: 633 },
    }
    const plateAt = (progress?: number, opacity?: number) => {
      const c = document.createElement("canvas")
      c.width = 640
      c.height = 360
      const ctx = c.getContext("2d")!
      const m = renderVerse(ctx, t, hymn, {
        scale: 1,
        opacity,
        reveal: progress === undefined ? undefined : { progress },
      })
      // In the plate's padding just above the first line, clear of the words.
      const r = m!.verseRect!
      const px = ctx.getImageData(
        Math.floor(r.x + r.width / 2),
        Math.floor(r.y - t.verseText.fontSize * 0.17),
        1,
        1,
      )
      return px.data[0]
    }
    expect(plateAt()).toBeGreaterThan(240)
    expect(plateAt(1)).toBeGreaterThan(240)
    expect(plateAt(0)).toBe(0)
    const early = plateAt(0.25)
    expect(early).toBeGreaterThan(30)
    expect(early).toBeLessThan(100)
    const half = plateAt(0.5)
    expect(half).toBeGreaterThan(100)
    expect(half).toBeLessThan(160)
    // The reveal joins the frame's own fade, never replaces it. The black
    // behind is half faded too, so the half plate over it reads 170.
    const faded = plateAt(1, 0.5)
    expect(faded).toBeGreaterThan(150)
    expect(faded).toBeLessThan(190)
    expect(plateAt(0.5, 0.5)).toBeLessThan(faded - 30)
    // Progress past either end is held there.
    expect(plateAt(-1)).toBe(0)
    expect(plateAt(2, 0.5)).toBe(faded)
  })

  it("keeps the Box plate's fade off the words", () => {
    // White words on black with a clear plate: a line that is in is at full strength.
    const t: BroadcastTheme = {
      ...withBg("#000000", "#ffffff"),
      resolution: { width: 640, height: 360 },
      song: defaultSongDesign(base),
      textEffect: { ...makeEffect("box"), color: "#000000", intensity: 0 },
    }
    const hymn: VerseRenderData = {
      reference: "x",
      segments: [{ text: "Sing the wondrous love of Jesus\nSing His mercy and His grace" }],
      song: { kind: "verse", label: "Verse 1", title: "Hymn", number: 633 },
    }
    const firstLine = (progress?: number) => {
      const c = document.createElement("canvas")
      c.width = 640
      c.height = 360
      const ctx = c.getContext("2d")!
      const m = renderVerse(ctx, t, hymn, {
        scale: 1,
        reveal: progress === undefined ? undefined : { progress },
      })
      const r = m!.verseRect!
      const px = ctx.getImageData(r.x, r.y, r.width, t.verseText.fontSize).data
      let brightest = 0
      for (let i = 0; i < px.length; i += 4) brightest = Math.max(brightest, px[i])
      return brightest
    }
    expect(firstLine()).toBeGreaterThan(240)
    expect(firstLine(0.5)).toBe(firstLine())
  })
})

describe("text effects", () => {
  it("scales with the render size", () => {
    const fx = makeEffect("shadow")
    const big = effectStyle(fx, "#fff", 1)
    const small = effectStyle(fx, "#fff", 0.5)
    expect(small.shadow!.blur).toBe(big.shadow!.blur / 2)
    expect(small.shadow!.x).toBe(big.shadow!.x / 2)
    expect(big.shadow!.color).toBe("rgba(0,0,0,0.4)")
  })

  it("draws hollow letters in the text colour, without a fill", () => {
    const s = effectStyle(makeEffect("hollow"), "#abcdef")
    expect(s.fill).toBe(false)
    expect(s.stroke?.color).toBe("#abcdef")
  })

  it("puts plates behind Box and Highlight", () => {
    expect(effectStyle(makeEffect("box"), "#fff").plate?.kind).toBe("block")
    expect(effectStyle(makeEffect("highlight"), "#fff").plate?.kind).toBe("line")
  })

  it("makes the reference a little lighter, only when asked", () => {
    expect(referenceEffect(makeEffect("glow"))).toBeNull()
    const fx = { ...makeEffect("glow"), reference: true }
    expect(referenceEffect(fx)!.intensity).toBeCloseTo(fx.intensity * 0.7)
  })

  it("keeps an old theme's shadow and outline", () => {
    const old = { ...base, textEffect: undefined }
    expect(effectKindOf({ ...old, verseText: { ...old.verseText, outline: null } })).toBe(
      old.verseText.shadow ? "shadow" : "none",
    )
    const outlined = {
      ...old,
      verseText: { ...old.verseText, outline: { color: "#000000", width: 2 } },
    }
    expect(effectKindOf(outlined)).toBe("outline")
    expect(verseStyleOf(outlined, 1).stroke).not.toBeNull()
  })

  it("passes colours it can't read through", () => {
    expect(withAlpha("#fff", 0.5)).toBe("rgba(255,255,255,0.5)")
    expect(withAlpha("red", 0.5)).toBe("red")
  })
})

describe("old theme files", () => {
  // A theme saved before the Theme Studio, as it sits in the store file.
  const OLD = JSON.parse(
    JSON.stringify({ ...base, id: "old", builtin: false, textEffect: undefined }),
  ) as BroadcastTheme
  delete (OLD as Partial<BroadcastTheme>).layers
  delete (OLD.background as Partial<BroadcastTheme["background"]>).adjust

  it("loads unchanged in look", () => {
    const t = normalizeTheme(OLD)
    expect(t.background.adjust).toBeNull()
    // No filter, a centred photo and no label, as before.
    expect(t.background.filter).toBeNull()
    expect(t.background.focus).toBeNull()
    expect(focusOf(t)).toEqual({ x: 0.5, y: 0.5 })
    expect("label" in t).toBe(false)
    expect(t.layers).toBeUndefined()
    expect("textEffect" in t).toBe(false)
    expect(t.verseText.fontFamily).toBe(OLD.verseText.fontFamily)
    expect(t.verseText.shadow).toEqual(OLD.verseText.shadow)
    expect(effectKindOf(t)).toBe(effectKindOf(OLD))
  })

  it("drops values the Studio can't use", () => {
    const broken = {
      ...OLD,
      textEffect: { kind: "sparkle", intensity: 50 },
      layers: { verse: "yes", logo: { hidden: 1, locked: true } },
      background: { ...OLD.background, adjust: { darken: 500, blur: "lots" } },
      verseText: { ...OLD.verseText, fontStyle: "oblique" },
    } as unknown as BroadcastTheme
    const t = normalizeTheme(broken)
    expect(t.textEffect).toBeNull()
    expect(t.layers).toEqual({ logo: { hidden: false, locked: true } })
    expect(t.background.adjust).toEqual({ ...NO_ADJUST, darken: 100 })
    expect(t.verseText.fontStyle).toBeUndefined()
  })

  it("gives a label with no font a family Hark bundles", () => {
    for (const fontFamily of [undefined, "", 7]) {
      const t = normalizeTheme({
        ...OLD,
        label: { text: "Evening service", fontFamily },
      } as unknown as BroadcastTheme)
      expect(BUNDLED_FONTS.map((f) => f.family)).toContain(t.label!.fontFamily)
    }
  })

  it("cleans the filter, the photo position and the label", () => {
    const t = normalizeTheme({
      ...OLD,
      background: {
        ...OLD.background,
        filter: { type: "glitter", strength: 50 },
        focus: { x: 4, y: "top" },
      },
      label: { text: 42 },
    } as unknown as BroadcastTheme)
    expect(t.background.filter).toBeNull()
    expect(t.background.focus).toEqual({ x: 1, y: 0.5 })
    expect(t.label).toBeNull()

    const ok = normalizeTheme({
      ...OLD,
      background: { ...OLD.background, filter: { type: "warm", strength: 300 } },
      label: { text: "Evening service", fontSize: 9999 },
    } as unknown as BroadcastTheme)
    expect(ok.background.filter).toEqual({ type: "warm", strength: 100 })
    expect(ok.label).toEqual({
      text: "Evening service",
      fontFamily: "Inter Variable",
      fontSize: 400,
      fontWeight: 600,
      color: "#ffffff",
      x: 96,
      y: 72,
    })
  })
})
