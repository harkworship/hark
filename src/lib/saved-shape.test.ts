import { describe, expect, it } from "vitest"
import { BUILTIN_PRESENTATION_THEMES } from "./builtin-presentation-themes"
import { BUILTIN_THEMES } from "./builtin-themes"
import { SAMPLE_PRESENTATION } from "./sample-presentation"
import { FIXTURE_DECK } from "./__fixtures__/render-deck"
import {
  isBroadcastTheme,
  isPresentation,
  isPresentationTheme,
  isSlideElement,
} from "./saved-shape"
import type { Presentation } from "@/types"

/** Saved files hold copies of these, so the checks must never reject them. */
describe("saved shape checks", () => {
  it("accept the built-in decks and themes", () => {
    expect(isPresentation(SAMPLE_PRESENTATION)).toBe(true)
    expect(BUILTIN_PRESENTATION_THEMES.every(isPresentationTheme)).toBe(true)
    expect(BUILTIN_THEMES.every(isBroadcastTheme)).toBe(true)
  })

  it("rejects theme layout padding that is missing a side", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    expect(isBroadcastTheme({ ...theme, layout: { ...theme.layout, padding: { top: 1 } } })).toBe(
      false,
    )
    expect(
      isBroadcastTheme({
        ...theme,
        layout: { ...theme.layout, padding: { ...theme.layout.padding, left: Number.NaN } },
      }),
    ).toBe(false)
  })

  it("rejects a theme background with a bad gradient stop", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    const withStops = (stops: unknown[]) => ({
      ...theme,
      background: { ...theme.background, gradient: { type: "linear", angle: 90, stops } },
    })
    expect(isBroadcastTheme(withStops([{ position: 0, color: "#000" }]))).toBe(true)
    expect(isBroadcastTheme(withStops([null]))).toBe(false)
    expect(isBroadcastTheme(withStops([{ position: 0 }]))).toBe(false)
  })

  it("rejects a theme overlay with a negative or non-finite size", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    const ellipse = { id: "o1", type: "shape", shape: "ellipse", x: -20, y: 0, w: 100, h: 50 }
    const withOverlay = (patch: object) => ({ ...theme, overlays: [{ ...ellipse, ...patch }] })
    expect(isBroadcastTheme(withOverlay({}))).toBe(true)
    expect(isBroadcastTheme(withOverlay({ w: 0, h: 0 }))).toBe(true)
    expect(isBroadcastTheme(withOverlay({ w: -1 }))).toBe(false)
    expect(isBroadcastTheme(withOverlay({ h: -1 }))).toBe(false)
    expect(isBroadcastTheme(withOverlay({ w: Number.POSITIVE_INFINITY }))).toBe(false)
  })

  it("rejects a theme gradient with no stops or no angle", () => {
    const theme = structuredClone(BUILTIN_THEMES[0])
    const withGradient = (gradient: unknown) => ({
      ...theme,
      background: { ...theme.background, type: "gradient", gradient },
    })
    expect(isBroadcastTheme(withGradient({ type: "linear", angle: 90, stops: [] }))).toBe(true)
    expect(isBroadcastTheme(withGradient(null))).toBe(true)
    expect(isBroadcastTheme(withGradient({ type: "linear", angle: 90 }))).toBe(false)
    expect(isBroadcastTheme(withGradient({ type: "linear", angle: "90", stops: [] }))).toBe(false)
    expect(isBroadcastTheme(withGradient({ type: "radial", stops: [] }))).toBe(false)
  })

  it("rejects a deck with a gradient stop the shape view cannot read", () => {
    const deck = structuredClone(SAMPLE_PRESENTATION) as Presentation
    const withStops = (stops: unknown[]) => ({
      ...deck,
      slides: [
        {
          ...deck.slides[0],
          elements: [{ id: "e", type: "shape", fillGradient: { type: "linear", stops } }],
        },
      ],
    })
    expect(isPresentation(withStops([{ position: 0, color: "#000" }]))).toBe(true)
    expect(isPresentation(withStops([null]))).toBe(false)
    expect(isPresentation(withStops([{ position: "0", color: "#000" }]))).toBe(false)
    expect(isPresentation(withStops([{ position: 0 }]))).toBe(false)
  })

  it("rejects a slide background with a bad gradient stop", () => {
    const deck = structuredClone(SAMPLE_PRESENTATION) as Presentation
    const slide = deck.slides[0]
    const background = { ...slide.background, type: "gradient", gradient: { stops: [null] } }
    expect(isPresentation({ ...deck, slides: [{ ...slide, background }] })).toBe(false)
  })

  it("accepts a converted deck with tables, charts, sound, previews and drawn shapes", () => {
    expect(isPresentation(FIXTURE_DECK)).toBe(true)
  })

  it("accepts text saved before italic and underline became optional, and after", () => {
    const text = {
      ...{ id: "t", type: "text", x: 0, y: 0, w: 10, h: 10, rotation: 0, opacity: 1, zIndex: 0 },
      ...{ text: "Hi", fontFamily: "Arial", fontSize: 40, fontWeight: 400, color: "#fff" },
      ...{ align: "left", vAlign: "top", lineHeight: 1.2, letterSpacing: 0 },
    }
    expect(isSlideElement({ ...text, italic: false, underline: false })).toBe(true)
    expect(isSlideElement(text)).toBe(true)
  })

  it("rejects a table or chart the view would throw on", () => {
    const [table] = FIXTURE_DECK.slides[2].elements
    const [chart] = FIXTURE_DECK.slides[3].elements
    expect(isSlideElement(table)).toBe(true)
    expect(isSlideElement({ ...table, rows: undefined })).toBe(false)
    expect(isSlideElement({ ...table, cells: [[{ text: null }]] })).toBe(false)
    expect(isSlideElement(chart)).toBe(true)
    expect(isSlideElement({ ...chart, series: [{ name: "x" }] })).toBe(false)
    expect(isSlideElement({ ...chart, font: undefined })).toBe(false)
  })

  it("rejects shape text with no words and a sound whose path is not a string", () => {
    const [chevron] = FIXTURE_DECK.slides[1].elements
    expect(isSlideElement({ ...chevron, text: { paragraphs: [] } })).toBe(false)
    expect(isSlideElement({ id: "a", type: "audio", path: 3 })).toBe(false)
  })
})
