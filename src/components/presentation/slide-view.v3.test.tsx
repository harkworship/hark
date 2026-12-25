// @vitest-environment jsdom
import { act, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  convertFileSrc: (p: string) => p,
}))

import { FIXTURE_DECK, FIXTURE_ELEMENTS } from "@/lib/__fixtures__/render-deck"
import { totalClickSteps } from "@/lib/element-builds"
import { until } from "@/test/clock"
import { clipsLoaded } from "@/test/media-element"
import type { ElementAnimation, Slide } from "@/types/presentation"
// Loaded up front, where there is no time limit.
import "./chart-view"
import { SlideView } from "./slide-view"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null
let host: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  vi.restoreAllMocks()
})

function draw(slide: Slide, props: Partial<ComponentProps<typeof SlideView>> = {}) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<SlideView slide={slide} videos="play" {...props} />))
  return host
}

describe("SlideView with version 3 elements", () => {
  it.each(FIXTURE_DECK.slides.map((s) => [s.id, s] as const))(
    "draws %s without throwing",
    (_id, slide) => {
      const el = draw(slide)
      expect(el.childElementCount).toBeGreaterThan(0)
    },
  )

  it("marks the text flow node for text, shape text and table cells", () => {
    const text = draw({ ...FIXTURE_DECK.slides[0] })
    expect(text.querySelectorAll("[data-text-flow]").length).toBeGreaterThanOrEqual(3)
    act(() => root?.unmount())
    host?.remove()
    const shape = draw(FIXTURE_DECK.slides[1])
    expect(shape.querySelectorAll("[data-text-flow]").length).toBe(1)
    act(() => root?.unmount())
    host?.remove()
    const table = draw(FIXTURE_DECK.slides[2])
    expect(table.querySelectorAll("[data-text-flow]").length).toBe(11)
  })

  it("draws a cell's side borders on their own sides, centred on the edge", () => {
    const slide = structuredClone(FIXTURE_DECK.slides[2]!)
    const table = slide.elements.find((e) => e.type === "table")!
    const line = { color: "#888888", width: 4 }
    table.cells[0]![0]!.borders = { l: line, r: line }
    const el = draw(slide)
    const edge = (side: string) => el.querySelector<HTMLElement>(`[data-edge="${side}"]`)!.style
    expect([edge("l").left, edge("l").right]).toEqual(["-2px", ""])
    expect([edge("r").left, edge("r").right]).toEqual(["", "-2px"])
  })

  it("lets upright words run the whole height of their box", () => {
    const el = draw(FIXTURE_DECK.slides[0]!)
    const flow = [...el.querySelectorAll<HTMLElement>("[data-text-flow]")]
    const upright = flow.filter((n) => n.textContent === "Vertical")
    expect(upright.map((n) => n.style.inlineSize)).toEqual(["100%"])
  })

  it("skips the cell a span covers", () => {
    const el = draw(FIXTURE_DECK.slides[2])
    expect(el.textContent).toContain("Header spanning two")
    expect(el.textContent).toContain("Third")
  })

  it("draws one svg per chart once the chart code loads", async () => {
    const el = draw(FIXTURE_DECK.slides[3])
    await until(() => expect(el.querySelector("svg")).toBeTruthy())
    expect(el.querySelectorAll("svg").length).toBeGreaterThanOrEqual(FIXTURE_ELEMENTS.charts.length)
  })

  it("plays audio only when asked and shows the speaker only when visible", () => {
    const slide: Slide = { ...FIXTURE_DECK.slides[4] }
    const quiet = draw(slide)
    expect(quiet.querySelectorAll("audio").length).toBe(0)
    act(() => root?.unmount())
    host?.remove()
    const loud = draw(slide, { playAudio: true })
    // The click-started sound stays silent, so it gets no player at all.
    expect(loud.querySelectorAll("audio").length).toBe(1)
    expect(loud.querySelectorAll("[data-audio-icon]").length).toBe(1)
  })

  it("loops a slide's sound by hand on Linux, where native loop cuts its end off", () => {
    vi.stubGlobal("__HARK_MEDIA__", "http://127.0.0.1:41234/tok")
    clipsLoaded()
    try {
      const slide = structuredClone(FIXTURE_DECK.slides[4]!)
      for (const el of slide.elements) if (el.type === "audio") el.loop = true
      const sound = draw(slide, { playAudio: true }).querySelector("audio")!
      const play = vi.spyOn(sound, "play").mockResolvedValue()
      expect(sound.loop).toBe(false)
      Object.defineProperty(sound, "currentTime", { value: 12, writable: true })
      act(() => void sound.dispatchEvent(new Event("ended")))
      expect(sound.currentTime).toBe(0)
      expect(play).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("mirrors a picture fill that asks for it", () => {
    const shape = (id: string, flip: { flipX?: boolean; flipY?: boolean }) => ({
      ...{ id, x: 0, y: 0, w: 200, h: 100, rotation: 0, opacity: 1, zIndex: 1 },
      type: "shape" as const,
      shape: "rect" as const,
      fill: "#00000000",
      stroke: "#000000",
      strokeWidth: 0,
      radius: 0,
      imageFill: { src: "media/a.png", fit: "stretch" as const, ...flip },
    })
    const el = draw({
      id: "flip",
      background: { type: "solid", color: "#000000", gradient: null, image: null },
      elements: [shape("x", { flipX: true }), shape("y", { flipY: true }), shape("n", {})],
    } as Slide)
    const images = [...el.querySelectorAll("image")]
    expect(images.map((i) => i.getAttribute("transform"))).toEqual([
      "translate(200 0) scale(-1 1)",
      "translate(0 100) scale(1 -1)",
      null,
    ])
  })

  it("stretches a picture fill over its box when the outline is smaller than the shape", () => {
    const el = draw({
      id: "box",
      background: { type: "solid", color: "#000000", gradient: null, image: null },
      elements: [
        {
          ...{ id: "p", x: 0, y: 0, w: 200, h: 100, rotation: 0, opacity: 1, zIndex: 1 },
          type: "shape",
          shape: "path",
          path: "M20 10 L180 10 L180 90 L20 90 Z",
          fill: "#00000000",
          stroke: "#000000",
          strokeWidth: 0,
          radius: 0,
          imageFill: { src: "media/a.png", fit: "stretch", box: [0.1, 0.1, 0.8, 0.8] },
        },
      ],
    } as Slide)
    const image = el.querySelector("image")!
    expect(["x", "y", "width", "height"].map((a) => image.getAttribute(a))).toEqual([
      "20",
      "10",
      "160",
      "80",
    ])
  })

  it("puts a shape's words in its text box", () => {
    const el = draw({
      id: "star",
      background: { type: "solid", color: "#000000", gradient: null, image: null },
      elements: [
        {
          ...{ id: "s", x: 0, y: 0, w: 200, h: 200, rotation: 0, opacity: 1, zIndex: 1 },
          type: "shape",
          shape: "path",
          path: "M100 0 L200 200 L0 200 Z",
          fill: "#8064a2",
          stroke: "#000000",
          strokeWidth: 0,
          radius: 0,
          textBox: [0.25, 0.5, 0.5, 0.25],
          text: {
            ...{ text: "Five", fontFamily: "Calibri", fontSize: 32, fontWeight: 400 },
            ...{ color: "#ffffff", italic: false, underline: false, align: "center" },
            ...{ vAlign: "middle", lineHeight: 1.2, letterSpacing: 0 },
          },
        },
      ],
    } as Slide)
    const flow = el.querySelector("[data-text-flow]")!.closest("[style*='left']") as HTMLElement
    expect([flow.style.left, flow.style.top, flow.style.width, flow.style.height]).toEqual([
      "25%",
      "50%",
      "50%",
      "25%",
    ])
  })

  it("draws a line whose box has no width or no height", () => {
    const base = { rotation: 0, opacity: 1, type: "shape", shape: "path", fill: "transparent" }
    const el = draw({
      ...FIXTURE_DECK.slides[0],
      elements: [
        { ...base, id: "v", x: 50, y: 40, w: 0, h: 600, zIndex: 1, path: "M 0 0 L 0 600" },
        { ...base, id: "h", x: 50, y: 40, w: 600, h: 0, zIndex: 2, path: "M 0 0 L 600 0" },
      ].map((e) => ({ ...e, stroke: "#ffffff", strokeWidth: 6 })),
    } as Slide)
    const [v, h] = [...el.querySelectorAll("svg")]
    // A percentage of a 0 px box is nothing, and the stroke goes with it.
    expect(v.getAttribute("width")).toBe("1")
    expect(v.getAttribute("height")).toBe("100%")
    expect(h.getAttribute("width")).toBe("100%")
    expect(h.getAttribute("height")).toBe("1")
  })

  it.each(["rect", "ellipse", "path"])("draws a dashed outline on a %s", (shape) => {
    const el = draw({
      ...FIXTURE_DECK.slides[0],
      elements: [
        { type: "shape", shape, path: "M 0 0 L 200 0 L 0 90 Z", id: "a", zIndex: 1 },
        { type: "shape", shape, path: "M 0 0 L 200 0 L 0 90 Z", id: "b", zIndex: 2, dash: "dash" },
      ].map((e) => ({
        ...e,
        ...{ x: 40, y: 40, w: 200, h: 90, rotation: 0, opacity: 1, fill: "#102030" },
        ...{ stroke: "#ffffff", strokeWidth: 4 },
      })),
    } as Slide)
    const [solid, dashed] = [...el.querySelectorAll(`svg ${shape}`)]
    expect(solid.getAttribute("stroke-dasharray")).toBeNull()
    expect(dashed.getAttribute("stroke-dasharray")).toBe("16 12")
    expect(dashed.getAttribute("stroke")).toBe("#ffffff")
  })

  it("sizes a paragraph's line by its own text when the converter says so", () => {
    const el = draw({
      ...FIXTURE_DECK.slides[0],
      elements: [
        {
          ...{ id: "t", x: 0, y: 0, w: 900, h: 400, rotation: 0, opacity: 1, zIndex: 1 },
          type: "text",
          text: "Big\n\nSmall",
          fontFamily: "Arial",
          fontSize: 128,
          fontWeight: 400,
          color: "#ffffff",
          italic: false,
          underline: false,
          align: "left",
          vAlign: "top",
          lineHeight: 1.2,
          letterSpacing: 0,
          paragraphs: [
            { runs: [{ text: "Big" }] },
            { runs: [{ text: "", fontSize: 53 }], fontSize: 53 },
            { runs: [{ text: "Small", fontSize: 88 }], fontSize: 88 },
          ],
        },
      ],
    } as Slide)
    const flow = el.querySelector<HTMLElement>("[data-text-flow]")!
    const [big, gap, small] = [...flow.children] as HTMLElement[]
    expect(flow.style.fontSize).toBe("128px")
    expect(big.style.fontSize).toBe("")
    expect(gap.style.fontSize).toBe("53px")
    expect(small.style.fontSize).toBe("88px")
  })

  it("draws a deck saved before the converter as it did", () => {
    // The shape older Hark saved: italic and underline always set, lists by name.
    const old = {
      id: "old",
      background: { type: "solid", color: "#102030", gradient: null, image: null },
      elements: [
        {
          ...{ id: "t", x: 100, y: 100, w: 900, h: 400, rotation: 0, opacity: 1, zIndex: 1 },
          type: "text",
          text: "Point one\nPoint two",
          fontFamily: "Arial",
          fontSize: 48,
          fontWeight: 700,
          color: "#ffffff",
          italic: true,
          underline: false,
          align: "left",
          vAlign: "middle",
          lineHeight: 1.3,
          letterSpacing: 1,
          paragraphs: [
            {
              runs: [{ text: "Point " }, { text: "one", italic: false, underline: true }],
              list: "bullet",
            },
            { runs: [{ text: "Point two" }], list: "number" },
          ],
        },
        {
          ...{ id: "s", x: 1000, y: 100, w: 400, h: 300, rotation: 0, opacity: 1, zIndex: 2 },
          type: "shape",
          shape: "rect",
          fill: "#38d6ff",
          stroke: "#000000",
          strokeWidth: 4,
          radius: 12,
        },
      ],
    } as Slide
    const el = draw(old)
    const flow = el.querySelector<HTMLElement>("[data-text-flow]")!
    // No inset: the text sits flush in its box as before.
    expect(flow.parentElement!.style.padding).toBe("")
    expect(flow.style.fontStyle).toBe("italic")
    expect(flow.style.fontFamily.startsWith('"Arial"')).toBe(true)
    expect(el.textContent).toBe("•  Point one1. Point two")
    const one = [...el.querySelectorAll<HTMLElement>("span")].find((n) => n.textContent === "one")!
    expect(one.style.fontStyle).toBe("normal")
    expect(one.style.textDecoration).toBe("underline")
    const rect = el.querySelector("rect")!
    expect(rect.getAttribute("rx")).toBe("12")
    expect(rect.getAttribute("fill")).toBe("#38d6ff")
  })
})

describe("how a slide's elements come in", () => {
  /** A slide of plain boxes, each with its own build, the first at the back. */
  const boxes = (...builds: Partial<ElementAnimation>[]) => ({
    ...FIXTURE_DECK.slides[0],
    elements: builds.map((build, i) => ({
      ...{ id: `b${i}`, x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1, zIndex: i },
      ...{ type: "shape" as const, shape: "rect" as const, radius: 0 },
      ...{ fill: "#ffffff", stroke: "#ffffff", strokeWidth: 0 },
      animation: { type: "fade" as const, durationMs: 0, delayMs: 0, ...build },
    })),
  })
  /** How far each part has come in, from 0 to 1, the back or top one first. */
  const shown = (el: HTMLElement, parts = "[data-slide-layer] > *") =>
    [...el.querySelectorAll<HTMLElement>(parts)].map((n) => Number(n.style.opacity))
  /** Draw as the main screen does after so many clicks. */
  const clicks = (slide: Slide, buildStep: number) =>
    act(async () =>
      root!.render(<SlideView {...{ slide, buildStep }} videos="play" animateBuilds />),
    )

  it("brings them in by the order set, not by which one is in front", async () => {
    // Slow enough that both are still on their way in when they are looked at.
    const slow = { durationMs: 600_000 }
    const el = draw(boxes({ ...slow, order: 2 }, { ...slow, order: 1 }), { animateBuilds: true })
    await until(() => expect(shown(el)[0]).toBeGreaterThan(0))
    const [second, first] = shown(el)
    expect(first).toBeGreaterThan(second)
  })

  it("keeps an element that waits for a click off the screen until its click", async () => {
    const slide = boxes({ trigger: "click", order: 1 }, { trigger: "click", order: 2 })
    const el = draw(slide, { animateBuilds: true, buildStep: 0 })
    expect(shown(el)).toEqual([0, 0])
    await clicks(slide, 1)
    await until(() => expect(shown(el)).toEqual([1, 0]))
    await clicks(slide, 2)
    await until(() => expect(shown(el)).toEqual([1, 1]))
    await clicks(slide, 1)
    await until(() => expect(shown(el)).toEqual([1, 0]))
  })

  it("flies an element in from just past the edge it comes from", () => {
    const [box] = boxes({ type: "fly", trigger: "click", order: 1 }).elements
    const at = (["up", "down", "left", "right"] as const).map((direction, i) => ({
      ...{ ...box, id: direction, x: 300, y: 200, w: 100, h: 50 },
      animation: { ...box.animation, direction, order: i + 1 },
    }))
    const slide = { ...FIXTURE_DECK.slides[0], elements: at }
    const el = draw(slide, { animateBuilds: true, buildStep: 0 })
    expect(
      [...el.querySelectorAll<HTMLElement>("[data-slide-layer] > *")].map((n) => n.style.transform),
    ).toEqual([
      "translateY(880px)",
      "translateY(-250px)",
      "translateX(1620px)",
      "translateX(-400px)",
    ])
  })

  it("has every part there at once on a slide that comes up already built", () => {
    const slow = { trigger: "click" as const, durationMs: 600_000 }
    const list = {
      ...FIXTURE_ELEMENTS.text![0],
      animation: { ...slow, type: "fade" as const, delayMs: 0, byParagraph: true },
    }
    const slide = { ...boxes(slow), elements: [...boxes(slow).elements, list] }
    const el = draw(slide, { animateBuilds: true, buildStep: totalClickSteps(slide) })
    expect(shown(el)[0]).toBe(1)
    expect(shown(el, "[data-text-flow] > *").slice(0, 3)).toEqual([1, 1, 1])
  })

  it("doesn't cut off a shape's outline or shadow while it comes in", () => {
    // Both are drawn past the shape's own box.
    const el = draw(boxes({ trigger: "click", order: 1 }, { order: 2, durationMs: 600_000 }), {
      animateBuilds: true,
      buildStep: 0,
    })
    const parts = [...el.querySelectorAll<HTMLElement>("[data-slide-layer] > *")]
    expect(parts).toHaveLength(2)
    for (const part of parts) expect(part.style.overflow).not.toBe("hidden")
  })

  it("brings a list in one point a click", async () => {
    const [box] = boxes({ trigger: "click", byParagraph: true }).elements
    const list = { ...FIXTURE_ELEMENTS.text![0], animation: box.animation }
    const slide = { ...FIXTURE_DECK.slides[0], elements: [list] }
    const el = draw(slide, { animateBuilds: true, buildStep: 0 })
    const points = () => shown(el, "[data-text-flow] > *").slice(0, 3)
    expect(points()).toEqual([0, 0, 0])
    await clicks(slide, 1)
    await until(() => expect(points()).toEqual([1, 0, 0]))
    await clicks(slide, 2)
    await until(() => expect(points()).toEqual([1, 1, 0]))
    // Points that came in by themselves would not go back.
    await clicks(slide, 1)
    await until(() => expect(points()).toEqual([1, 0, 0]))
  })
})
