import { describe, expect, it } from "vitest"
import type { BroadcastTheme, ThemeOverlay, VerseRenderData } from "@/types/broadcast"
import { adaptThemeToScreen } from "./screen-geometry"
import { BUILTIN_THEMES } from "./builtin-themes"
import { SONG_MIN_PT, songBoxes, songDesignOf } from "./song-style"
import { makeEffect } from "./text-effects"
import {
  combineColumnHeights,
  computeVerseLayoutMetrics,
  renderVerse,
  wrapText,
} from "./verse-renderer"

// `combineColumnHeights` is the canvas-free part of verse-height measurement.
// It takes the measured primary block and an optional bilingual secondary
// block, each measured at its column's half-width with equal font size, and
// returns the combined geometry the auto-fit and centering math use. In
// bilingual "Both" mode the stanzas render as side-by-side columns, so the
// combined height is the taller column and the combined extent is the full
// text width. The gap between columns is horizontal, so no vertical gap is
// added. Vitest runs in `node` with no DOM or canvas, so we test the
// arithmetic directly instead of a real CanvasRenderingContext2D.

describe("combineColumnHeights", () => {
  const primary = { height: 200, maxLineWidth: 800 }
  const fullTextWidth = 1000

  it("returns the primary unchanged when there is no secondary block", () => {
    // Single-language rendering must measure the same as the primary block alone.
    const result = combineColumnHeights(primary, null, fullTextWidth)
    expect(result).toEqual(primary)
    // Same object contents and identical fields. Full width is not imposed.
    expect(result.height).toBe(primary.height)
    expect(result.maxLineWidth).toBe(primary.maxLineWidth)
  })

  it("uses the taller column's height and adds no vertical gap", () => {
    const secondary = { height: 120, maxLineWidth: 600 }
    const result = combineColumnHeights(primary, secondary, fullTextWidth)
    // Columns are top-aligned: combined height is just the max of the two, with
    // nothing added between them vertically.
    expect(result.height).toBe(Math.max(primary.height, secondary.height))
    expect(result.height).toBe(200)
    expect(result.height).toBeLessThan(primary.height + secondary.height)
  })

  it("lets the secondary column win when it is the taller one", () => {
    const tallerSecondary = { height: 350, maxLineWidth: 600 }
    expect(combineColumnHeights(primary, tallerSecondary, fullTextWidth).height).toBe(350)
  })

  it("reports the full text width as the combined extent (columns span it)", () => {
    // Each column's own line width is at most a half-width; the combined verse
    // rect must still span the full width so centering / hit-boxes are correct.
    const narrowSecondary = { height: 120, maxLineWidth: 300 }
    expect(combineColumnHeights(primary, narrowSecondary, fullTextWidth).maxLineWidth).toBe(
      fullTextWidth,
    )

    const widerSecondary = { height: 120, maxLineWidth: 9999 }
    expect(combineColumnHeights(primary, widerSecondary, fullTextWidth).maxLineWidth).toBe(
      fullTextWidth,
    )
  })

  it("never reports less height than its taller column (monotonic)", () => {
    const shortSecondary = { height: 1, maxLineWidth: 1 }
    const combined = combineColumnHeights(primary, shortSecondary, fullTextWidth)
    // Primary is the taller column here, so the combined height equals it.
    expect(combined.height).toBe(primary.height)
    expect(combined.height).toBeGreaterThanOrEqual(shortSecondary.height)
  })
})

describe("theme gradient background", () => {
  /** A context that records gradients and their stops and, like a real canvas, rejects an offset outside 0 to 1. */
  function recordingContext() {
    const offsets: number[] = []
    const made: string[] = []
    const gradient = {
      addColorStop(offset: number, color: string) {
        if (!(offset >= 0 && offset <= 1)) throw new RangeError("IndexSizeError")
        if (!color.startsWith("#")) throw new SyntaxError("SyntaxError")
        offsets.push(offset)
      },
    }
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get(target, key) {
        if (key in target) return target[key]
        if (key === "createLinearGradient" || key === "createRadialGradient")
          return (...at: number[]) => {
            made.push(`${key} ${at.map(Math.round).join(" ")}`)
            return gradient
          }
        if (key === "measureText") return () => ({ width: 0 })
        return () => {}
      },
      set(target, key, value) {
        target[key] = value
        return true
      },
    })
    return { ctx: ctx as unknown as CanvasRenderingContext2D, offsets, made }
  }

  it("draws a stop past 100 at the end instead of failing the frame", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    theme.background = {
      ...theme.background,
      type: "gradient",
      gradient: {
        type: "linear",
        angle: 90,
        stops: [
          { position: 0, color: "#000000" },
          { position: 150, color: "#ffffff" },
        ],
      },
    }
    const { ctx, offsets } = recordingContext()
    expect(renderVerse(ctx, theme, null, { layer: "background" })).not.toBeNull()
    expect(offsets).toEqual([0, 1])
  })

  it("skips a stop colour the canvas cannot read and draws the rest", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    theme.background = {
      ...theme.background,
      type: "gradient",
      gradient: {
        type: "linear",
        angle: 90,
        stops: [
          { position: 0, color: "nope" },
          { position: 100, color: "#ffffff" },
        ],
      },
    }
    const { ctx, offsets } = recordingContext()
    expect(renderVerse(ctx, theme, null, { layer: "background" })).not.toBeNull()
    expect(offsets).toEqual([1])
  })

  it("runs a straight gradient along its angle and a round one out from the middle", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    const stops = [{ position: 0, color: "#000000" }]
    const drawn = () => {
      const { ctx, made } = recordingContext()
      renderVerse(ctx, theme, null)
      return made
    }
    const background = (type: "linear" | "radial") => {
      const gradient = { type, angle: 90, stops }
      theme.background = { ...theme.background, type: "gradient", gradient }
      return drawn()
    }
    expect(background("linear")).toEqual(["createLinearGradient 960 -561 960 1641"])
    expect(background("radial")).toEqual(["createRadialGradient 960 540 0 960 540 960"])

    theme.background = { ...theme.background, type: "solid" }
    theme.overlays = [
      {
        ...{ id: "panel", type: "shape", shape: "rect", layer: "behind", zIndex: 1 },
        ...{ x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1, radius: 0 },
        ...{ fill: "#ffffff", stroke: "#ffffff", strokeWidth: 0, fillType: "gradient" },
        fillGradient: { type: "linear", angle: 90, stops },
      } as ThemeOverlay,
    ]
    expect(drawn()).toEqual(["createLinearGradient 50 -21 50 121"])
  })
})

describe("theme overlays", () => {
  /** A context that lists what is drawn, and how many saves are still open. */
  function listingContext() {
    const drawn: string[] = []
    const open = { saves: 0 }
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get(target, key) {
        if (key in target) return target[key]
        if (key === "measureText") return (text: string) => ({ width: text.length * 10 })
        return (...args: unknown[]) => {
          if (key === "save") open.saves++
          if (key === "restore") open.saves--
          if (key === "fillText") drawn.push("words")
          if (key === "ellipse") drawn.push(`circle at ${String(args[0])}`)
          if (key === "drawImage") drawn.push(`picture ${args.slice(1).join(" ")}`)
        }
      },
      set(target, key, value) {
        target[key] = value
        return true
      },
    })
    return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn, open }
  }

  const shape = (layer: "behind" | "front", x: number, zIndex: number): ThemeOverlay => ({
    id: `${layer}-${x}`,
    type: "shape",
    shape: "ellipse",
    layer,
    x,
    y: 0,
    w: 0,
    h: 0,
    zIndex,
    rotation: 0,
    opacity: 1,
    fill: "#ffffff",
    stroke: "#ffffff",
    strokeWidth: 0,
    radius: 0,
  })
  const verse = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }

  it("go behind the words and in front of them, lowest first, and leave the canvas as it was", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    theme.overlays = [shape("front", 30, 2), shape("front", 20, 1), shape("behind", 10, 3)]
    const { ctx, drawn, open } = listingContext()
    expect(renderVerse(ctx, theme, verse)).not.toBeNull()
    expect(drawn.filter((d, i) => d !== drawn[i - 1])).toEqual([
      "circle at 10",
      "words",
      "circle at 20",
      "circle at 30",
    ])
    expect(open.saves).toBe(0)
  })

  it.each([
    ["cover", "a tall", 100, 200, "0 -50 100 200"],
    ["cover", "a wide", 200, 100, "-50 0 200 100"],
    ["contain", "a tall", 100, 200, "25 0 50 100"],
    ["contain", "a wide", 200, 100, "0 25 100 50"],
    ["stretch", "a wide", 200, 100, "0 0 100 100"],
  ] as const)("%s puts %s picture in the middle of its box", (fit, _, width, height, where) => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    const box = { ...shape("front", 0, 1), w: 100, h: 100 }
    theme.overlays = [{ ...box, type: "image", src: "logo", fit } as ThemeOverlay]
    const picture = { complete: true, naturalWidth: width, naturalHeight: height }
    const { ctx, drawn } = listingContext()
    renderVerse(ctx, theme, null, {
      imageCache: new Map([["logo", picture as HTMLImageElement]]),
    })
    expect(drawn).toEqual([`picture ${where}`])
  })
})

describe("part of a long verse", () => {
  /** A context where a character is half the font size wide. */
  function measuringContext() {
    let font = ""
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get(target, key) {
        if (key === "font") return font
        if (key in target) return target[key]
        if (key === "measureText")
          return (text: string) => ({
            width: text.length * 0.5 * parseFloat(/([\d.]+)px/.exec(font)![1]),
          })
        return () => {}
      },
      set(target, key, value) {
        if (key === "font") font = value
        else target[key] = value
        return true
      },
    })
    return ctx as unknown as CanvasRenderingContext2D
  }

  const theme = structuredClone(BUILTIN_THEMES[0])
  const size = theme.verseText.fontSize

  it("draws at the size it was cut at when it fits there", () => {
    const verse = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }
    const ctx = measuringContext()
    expect(computeVerseLayoutMetrics(ctx, theme, verse).verseFontSize).toBe(size)
    const part = { ...verse, textScale: 0.75 }
    expect(computeVerseLayoutMetrics(ctx, theme, part).verseFontSize).toBe(size * 0.75)
    // A thumbnail draws the same share of its own size.
    expect(computeVerseLayoutMetrics(ctx, theme, part, { scale: 0.5 }).verseFontSize).toBe(
      size * 0.5 * 0.75,
    )
  })

  it("puts the reference over the verse or under it, whichever the theme asks", () => {
    const verse = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }
    const at = (position: "above" | "below" | "inline") => {
      const t = { ...theme, reference: { ...theme.reference, position } }
      const m = computeVerseLayoutMetrics(measuringContext(), t, verse)
      const [ref, words] = [m.referenceRect!, m.verseRect!]
      return { ref, words }
    }
    const above = at("above")
    expect(above.ref.y + above.ref.height).toBeLessThanOrEqual(above.words.y)
    const below = at("below")
    expect(below.words.y + below.words.height).toBeLessThan(below.ref.y)
    // Straight after the verse, with no gap of its own.
    const inline = at("inline")
    expect(inline.words.y + inline.words.height).toBe(inline.ref.y)
  })

  it.each(["above", "below", "inline"] as const)(
    "centres the verse and a reference %s it as one block",
    (position) => {
      const verse = { reference: "John 3:16", segments: [{ text: "For God so loved the world" }] }
      const t = {
        ...theme,
        reference: { ...theme.reference, position, verticalAlign: undefined },
        verseText: { ...theme.verseText, verticalAlign: "middle" as const },
      }
      const m = computeVerseLayoutMetrics(measuringContext(), t, verse)
      const [ref, words, box] = [m.referenceRect!, m.verseRect!, m.textRect]
      const top = Math.min(ref.y, words.y) - box.y
      const bottom = box.y + box.height - Math.max(ref.y + ref.height, words.y + words.height)
      expect(top).toBeCloseTo(bottom)
    },
  )

  it("still shrinks when it doesn't fit at that size", () => {
    const words = Array.from({ length: 400 }, () => "word").join(" ")
    const part = { reference: "John 3:16", segments: [{ text: words }], textScale: 0.75 }
    const drawn = computeVerseLayoutMetrics(measuringContext(), theme, part).verseFontSize!
    expect(drawn).toBeLessThan(size * 0.75)
    expect(drawn).toBeGreaterThan(0)
  })

  it("shrinks a word wider than the box until it fits across", () => {
    const ctx = measuringContext()
    const square = adaptThemeToScreen(theme, { width: 1080, height: 1080 })
    const size = square.verseText.fontSize
    const verse = {
      reference: "Isaiah 8:3",
      segments: [{ text: "Call his name Mahershalalhashbaz" }],
      textScale: 2,
    }
    const { verseFontSize, textRect } = computeVerseLayoutMetrics(ctx, square, verse)
    expect(verseFontSize).toBeLessThan(size * 2)
    expect("Mahershalalhashbaz".length * 0.5 * verseFontSize!).toBeLessThanOrEqual(textRect.width)
    // Short words at that size keep it.
    const short = { ...verse, segments: [{ text: "Call his name" }] }
    expect(computeVerseLayoutMetrics(ctx, square, short).verseFontSize).toBe(size * 2)
  })

  it("shrinks a hymn word wider than its box, at a fixed size too", () => {
    const ctx = measuringContext()
    const square = adaptThemeToScreen(structuredClone(BUILTIN_THEMES[1]), {
      width: 1024,
      height: 768,
    })
    const fixed = { ...square, song: { ...songDesignOf(square), autoFit: false } }
    const word = "Hallelujahhallelujahhallelujah"
    const verse = {
      reference: "Hymn 1",
      segments: [{ text: `Sing ${word}` }],
      song: { kind: "verse", label: "Verse 1", title: "Sing", number: 1 },
      textScale: 2,
    }
    for (const theme of [square, fixed]) {
      const { song, textRect } = computeVerseLayoutMetrics(ctx, theme, verse)
      expect(word.length * 0.5 * song!.fit!.size).toBeLessThanOrEqual(textRect.width + 0.5)
    }
  })

  it("shrinks a fixed-size hymn that runs past the bottom of a square screen", () => {
    const ctx = measuringContext()
    const base = structuredClone(BUILTIN_THEMES[1])
    const theme = {
      ...base,
      verseText: { ...base.verseText, fontSize: 68 },
      song: { ...songDesignOf(base), autoFit: false },
    }
    // Lines that each fit across a wide screen and wrap on a square one.
    const line = "Amazing grace how sweet the sound"
    const verse = (lines: number) => ({
      reference: "Hymn 1",
      segments: [{ text: Array.from({ length: lines }, () => line).join("\n") }],
      song: { kind: "verse", label: "Verse 1", title: "Sing", number: 1 },
    })
    const on = (width: number, height: number, lines = 7) =>
      computeVerseLayoutMetrics(ctx, adaptThemeToScreen(theme, { width, height }), verse(lines))
        .song!.fit!
    const wide = on(1920, 1080)
    expect(wide.overflow).toBe(false)
    expect(wide.size).toBe(wide.layout)
    // Square: the seven lines draw smaller rather than run off the screen.
    const square = on(1080, 1080)
    expect(square.overflow).toBe(false)
    expect(square.size).toBeLessThan(square.layout)
    expect(square.size).toBeGreaterThanOrEqual(SONG_MIN_PT)
    // Too many for even the smallest size: it says so.
    const long = on(1080, 1080, 60)
    expect(long.overflow).toBe(true)
    expect(long.size).toBe(SONG_MIN_PT)
  })

  it("draws a passage too long for its box at its smallest size, not its full one", () => {
    const words = Array.from({ length: 4000 }, () => "word").join(" ")
    const verse = { reference: "Esther 8:9", segments: [{ text: words }] }
    const metrics = computeVerseLayoutMetrics(measuringContext(), theme, verse)
    expect(metrics.verseOverflow).toBe(true)
    expect(metrics.verseFontSize).toBeLessThan(size / 2)
    const short = { reference: "John 11:35", segments: [{ text: "Jesus wept." }] }
    expect(computeVerseLayoutMetrics(measuringContext(), theme, short).verseOverflow).toBe(false)
  })
})

describe("where words and lines land", () => {
  interface Words {
    text: string
    left: number
    right: number
    top: number
    size: number
    alpha: number
  }

  /** A canvas that notes where each piece of text, line and filled box went. A character is half its size wide. */
  function sheet() {
    const words: Words[] = []
    const rules: { from: number; to: number; y: number }[] = []
    const plates: { left: number; right: number; top: number; bottom: number }[] = []
    let at = { font: "10px serif", textAlign: "left", globalAlpha: 1 }
    const kept: (typeof at)[] = []
    let start = { x: 0, y: 0 }
    const size = () => parseFloat(/([\d.]+)px/.exec(at.font)![1])
    const widthOf = (text: string) => text.length * 0.5 * size()
    const tools: Record<string | symbol, unknown> = {
      measureText: (text: string) => ({ width: widthOf(text) }),
      save: () => kept.push({ ...at }),
      restore: () => (at = kept.pop() ?? at),
      moveTo: (x: number, y: number) => (start = { x, y }),
      lineTo: (x: number, y: number) => rules.push({ from: start.x, to: x, y }),
      fillRect: (x: number, y: number, width: number, height: number) =>
        plates.push({ left: x, right: x + width, top: y, bottom: y + height }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      fillText: (text: string, x: number, top: number) => {
        const width = widthOf(text)
        const share = at.textAlign === "center" ? 0.5 : at.textAlign === "right" ? 1 : 0
        const left = x - width * share
        words.push({ text, left, right: left + width, top, size: size(), alpha: at.globalAlpha })
      },
    }
    const ctx = new Proxy(tools, {
      get: (_, key) => (key in at ? at[key as keyof typeof at] : (tools[key] ?? (() => {}))),
      set: (_, key, value) => {
        if (key in at) at = { ...at, [key]: value }
        return true
      },
    })
    return { ctx: ctx as unknown as CanvasRenderingContext2D, words, rules, plates }
  }

  type Align = "left" | "center" | "right" | "justify"
  const base = BUILTIN_THEMES[0]
  const themed = (
    horizontalAlign: Align,
    textDecoration: "none" | "underline" | "line-through" = "none",
  ) => ({
    ...base,
    verseText: { ...base.verseText, horizontalAlign, textDecoration },
    reference: { ...base.reference, horizontalAlign, textDecoration },
  })
  const long = "For God so loved the world that he gave his only begotten Son"
  const passage = { reference: "John 3:16", segments: [{ text: long }] }
  const box = computeVerseLayoutMetrics(sheet().ctx, base, passage).textRect

  it.each(["left", "center", "right"] as const)(
    "underlines each line of a verse aligned %s, and its reference, from end to end",
    (align) => {
      const { ctx, words, rules } = sheet()
      renderVerse(ctx, themed(align, "underline"), passage)
      expect(words.length).toBeGreaterThan(2)
      expect(rules).toHaveLength(words.length)
      rules.forEach((rule, i) => {
        expect(rule.from).toBeCloseTo(words[i].left)
        expect(rule.to).toBeCloseTo(words[i].right)
      })
    },
  )

  it("strikes a line through its middle and underlines it at its foot", () => {
    const share = (decoration: "underline" | "line-through") => {
      const { ctx, words, rules } = sheet()
      renderVerse(ctx, themed("center", decoration), passage)
      return rules.map((rule, i) => (rule.y - words[i].top) / words[i].size)
    }
    for (const s of share("line-through")) expect(Math.abs(s - 0.5)).toBeLessThan(0.1)
    for (const s of share("underline")) expect(Math.abs(s - 0.95)).toBeLessThan(0.1)
  })

  it.each([
    ["a verse too long for its full size", undefined, undefined],
    ["both languages of one", { segments: [{ text: "mot ".repeat(200) }] }, undefined],
    ["a verse at a bigger Word size", undefined, 1.5],
  ])("keeps the underline under its own line in %s", (_, secondary, textScale) => {
    const text = textScale ? long : "word ".repeat(200)
    const verse = { ...passage, segments: [{ text }], secondary, textScale }
    const { ctx, words, rules } = sheet()
    renderVerse(ctx, themed("center", "underline"), verse as typeof passage)
    const drawn = words.find((w) => w.text !== "JOHN 3:16")!.size
    expect(drawn / base.verseText.fontSize).not.toBeCloseTo(1)
    expect(rules).toHaveLength(words.length)
    rules.forEach((rule, i) => {
      expect(Math.abs((rule.y - words[i].top) / words[i].size - 0.95)).toBeLessThan(0.1)
    })
  })

  it.each(["left", "center", "right"] as const)(
    "says where the words of a slide aligned %s are, for the Studio's boxes",
    (align) => {
      const { ctx, words } = sheet()
      const metrics = renderVerse(ctx, themed(align), passage)!
      const isReference = (w: Words) => w.text === "JOHN 3:16"
      for (const [rect, inside] of [
        [metrics.referenceRect!, words.filter(isReference)],
        [metrics.verseRect!, words.filter((w) => !isReference(w))],
      ] as const) {
        expect(rect.x).toBeCloseTo(Math.min(...inside.map((w) => w.left)))
        expect(rect.x + rect.width).toBeCloseTo(Math.max(...inside.map((w) => w.right)))
        expect(rect.y).toBeCloseTo(Math.min(...inside.map((w) => w.top)))
        expect(rect.y + rect.height).toBeGreaterThan(Math.max(...inside.map((w) => w.top + w.size)))
      }
    },
  )

  it("spreads a justified verse from edge to edge, all but its last line", () => {
    const { ctx, words } = sheet()
    renderVerse(ctx, themed("justify"), passage)
    const verse = words.filter((w) => w.text !== "JOHN 3:16")
    // Every word is there, in order.
    expect(verse.map((w) => w.text).join(" ")).toBe(long)
    const tops = [...new Set(verse.map((w) => w.top))]
    expect(tops.length).toBeGreaterThan(1)
    for (const top of tops) {
      const line = verse.filter((w) => w.top === top)
      expect(line[0].left).toBeCloseTo(box.x)
      const end = line.at(-1)!.right
      if (top === tops.at(-1)) expect(end).toBeLessThan(box.x + box.width - 1)
      else expect(end).toBeCloseTo(box.x + box.width)
      // The gaps between the words of a line are all the same.
      const gaps = line.slice(1).map((w, i) => w.left - line[i].right)
      for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0])
    }
  })

  it("brings a verse in line by line, and its reference after it's half way", () => {
    const at = (progress: number) => {
      const { ctx, words } = sheet()
      renderVerse(ctx, themed("center"), passage, { reveal: { progress } })
      const shown = words.filter((w) => w.alpha > 0)
      return {
        lines: shown.filter((w) => w.text !== "JOHN 3:16").length,
        reference: shown.some((w) => w.text === "JOHN 3:16"),
      }
    }
    const all = at(1).lines
    expect(all).toBeGreaterThan(1)
    expect(at(0)).toEqual({ lines: 0, reference: false })
    expect(at(0.5 / all)).toEqual({ lines: 1, reference: false })
    expect(at(1)).toEqual({ lines: all, reference: true })
  })

  const hymn = (
    kind: string,
    title: string,
    number: number | null = 633,
    text = "Amazing grace how sweet the sound",
  ) => ({
    reference: "Hymn 633",
    segments: [{ text: kind === "title" ? "" : text }],
    song: { kind, label: "Verse 1", title, number },
  })

  it.each(["left", "center", "right"] as const)(
    "puts a highlight behind each line of a verse aligned %s, a little wider than its words",
    (align) => {
      const { ctx, words, plates } = sheet()
      renderVerse(ctx, { ...themed(align), textEffect: makeEffect("highlight") }, passage)
      const verse = words.filter((w) => w.text !== "JOHN 3:16")
      expect(verse.length).toBeGreaterThan(1)
      for (const { text, left, right, top, size } of verse) {
        const behind = plates.filter(
          (p) =>
            p.top <= top &&
            p.bottom >= top + size &&
            p.left < left &&
            p.left > left - size &&
            p.right > right &&
            p.right < right + size,
        )
        expect(behind, text).toHaveLength(1)
      }
    },
  )

  it("keeps a long title inside its own column in Split with title", () => {
    const title = "When we all get to heaven what a day of rejoicing that will be"
    const theme = { ...base, song: { ...songDesignOf(base), layout: "split-title" as const } }
    const { width: w, height: h } = base.resolution
    const { column } = songBoxes("split-title", w, h, true)
    const { ctx, words } = sheet()
    renderVerse(ctx, theme, hymn("verse", title))
    const lines = words.filter((x) => title.toUpperCase().includes(x.text))
    expect(lines.map((l) => l.text).join(" ")).toBe(title.toUpperCase())
    for (const line of lines) expect(line.right).toBeLessThan(column!.x + column!.width)
  })

  it("never leaves the last word of a verse or a hymn line alone under the rest", () => {
    const lonely = (verse: VerseRenderData) => {
      const { ctx, words } = sheet()
      renderVerse(ctx, themed("center"), verse)
      const lines = words.filter((w) => verse.segments[0].text.includes(w.text))
      return lines.filter((w, i) => i > 0 && !w.text.includes(" ")).map((w) => w.text)
    }
    // One word more each time, so some lengths leave exactly one over.
    const words = `${long} that whosoever believeth in him should not perish`.split(" ")
    for (let n = 2; n <= words.length; n++) {
      const text = words.slice(0, n).join(" ")
      expect(lonely({ ...passage, segments: [{ text }] }), text).toEqual([])
      const sung = hymn("verse", "Amazing Grace", 633, `${text}\nIs here`)
      expect(lonely(sung), text).toEqual([])
    }
  })

  it("leaves a long last word alone when the one before it wouldn't fit beside it", () => {
    const wrap = (text: string) =>
      wrapText({} as CanvasRenderingContext2D, text, 14, (t) => t.length)
    expect(wrap("he said to all men")).toEqual(["he said to", "all men"])
    expect(wrap("he is called Mesopotamia")).toEqual(["he is called", "Mesopotamia"])
  })

  describe("a hymn line too long for the screen", () => {
    const line = "Amazing grace! How sweet the sound"
    /** The rows it is drawn on, from the top. A justified row is drawn a word at a time. */
    const rows = (theme: BroadcastTheme, verse: VerseRenderData) => {
      const { ctx, words } = sheet()
      renderVerse(ctx, theme, verse)
      const drawn = words.filter((w) => line.includes(w.text))
      return [...new Set(drawn.map((w) => w.top))].map((top) =>
        drawn
          .filter((w) => w.top === top)
          .map((w) => w.text)
          .join(" "),
      )
    }
    const big = (theme: BroadcastTheme): BroadcastTheme => ({
      ...theme,
      verseText: { ...theme.verseText, fontSize: 130 },
    })

    it("breaks where a singer would pause", () => {
      expect(rows(big(base), hymn("verse", "Amazing Grace", 108, line))).toEqual([
        "Amazing grace!",
        "How sweet the sound",
      ])
    })

    it("still fills each row first when the rows are justified", () => {
      const filled = ["Amazing grace! How", "sweet the sound"]
      expect(rows(big(themed("justify")), hymn("verse", "Amazing Grace", 108, line))).toEqual(
        filled,
      )
    })

    it("leaves scripture to fill each row", () => {
      const filled = ["Amazing grace! How", "sweet the sound"]
      expect(rows(big(base), { ...passage, segments: [{ text: line }] })).toEqual(filled)
    })
  })

  it("centres a hymn's number and title as one block on its title slide", () => {
    for (const title of ["Amazing Grace", "When we all get to heaven what a day of rejoicing"]) {
      const { ctx, words } = sheet()
      const m = renderVerse(ctx, base, hymn("title", title))!
      const [number, ...lines] = words
      expect(number.text).toBe("HYMN 633")
      expect(lines.map((l) => l.text).join(" ")).toBe(title.toUpperCase())
      const { x, y, width, height } = m.textRect
      for (const w of words) {
        expect((w.left + w.right) / 2).toBeCloseTo(x + width / 2)
        expect(w.left).toBeGreaterThanOrEqual(x)
      }
      expect(number.top + number.size).toBeLessThan(lines[0].top)
      const foot = m.referenceRect!.y + m.referenceRect!.height
      expect(number.top - y).toBeCloseTo(y + height - foot)
      expect(lines.at(-1)!.top + lines.at(-1)!.size).toBeLessThanOrEqual(foot)
    }
  })

  it("says just HYMN over the title of one with no number", () => {
    const { ctx, words } = sheet()
    renderVerse(ctx, base, hymn("title", "Amazing Grace", null))
    expect(words[0].text).toBe("HYMN")
  })

  it.each([
    ["a passage", passage],
    ["a hymn verse", hymn("verse", "Amazing Grace")],
    ["a hymn's title slide", hymn("title", "Amazing Grace")],
  ])("leaves the canvas as it found it after %s", (_, verse) => {
    const { ctx } = sheet()
    // A fade draws the slide over another, between its own save and restore.
    ctx.globalAlpha = 0.5
    ctx.save()
    ctx.globalAlpha = 0.25
    renderVerse(ctx, base, verse)
    expect(ctx.globalAlpha).toBe(0.25)
    ctx.restore()
    expect(ctx.globalAlpha).toBe(0.5)
  })
})
