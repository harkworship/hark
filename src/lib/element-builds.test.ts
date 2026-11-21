import { describe, it, expect } from "vitest"
import {
  clickBuildSequence,
  clickRevealMap,
  clickStepsFor,
  paragraphCount,
  totalClickSteps,
} from "@/lib/element-builds"
import type {
  ElementAnimation,
  ShapeElement,
  SlideElement,
  TextElement,
} from "@/types/presentation"

const NL = String.fromCharCode(10)

const base = { x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1, zIndex: 1 }

function shape(id: string, animation?: ElementAnimation): ShapeElement {
  return {
    ...base,
    id,
    type: "shape",
    shape: "rect",
    fill: "#fff",
    stroke: "#000",
    strokeWidth: 0,
    radius: 0,
    ...(animation ? { animation } : {}),
  }
}

function text(id: string, t: string, animation?: ElementAnimation): TextElement {
  return {
    ...base,
    id,
    type: "text",
    text: t,
    fontFamily: "x",
    fontSize: 10,
    fontWeight: 400,
    color: "#fff",
    italic: false,
    underline: false,
    align: "left",
    vAlign: "top",
    lineHeight: 1,
    letterSpacing: 0,
    ...(animation ? { animation } : {}),
  }
}

const click = (extra: Partial<ElementAnimation> = {}): ElementAnimation => ({
  type: "fade",
  durationMs: 300,
  delayMs: 0,
  trigger: "click",
  ...extra,
})

describe("paragraphCount", () => {
  it("counts newline-split flat text", () => {
    expect(paragraphCount(text("t", `a${NL}b${NL}c`))).toBe(3)
    expect(paragraphCount(text("t", "single"))).toBe(1)
  })

  it("prefers rich paragraphs when present", () => {
    const el = text("t", "a b")
    el.paragraphs = [{ runs: [{ text: "a" }] }, { runs: [{ text: "b" }] }]
    expect(paragraphCount(el)).toBe(2)
  })
})

describe("clickStepsFor", () => {
  it("is 0 for no animation, type none, or auto trigger", () => {
    expect(clickStepsFor(shape("a"))).toBe(0)
    expect(clickStepsFor(shape("b", click({ type: "none" })))).toBe(0)
    expect(clickStepsFor(shape("c", click({ trigger: "auto" })))).toBe(0)
    expect(clickStepsFor(shape("d", { type: "fade", durationMs: 1, delayMs: 0 }))).toBe(0)
  })

  it("is 1 for a click build", () => {
    expect(clickStepsFor(shape("a", click()))).toBe(1)
  })

  it("is the paragraph count for a click by-paragraph text", () => {
    expect(clickStepsFor(text("t", `1${NL}2${NL}3`, click({ byParagraph: true })))).toBe(3)
    // byParagraph on a non-text element is still one step
    expect(clickStepsFor(shape("s", click({ byParagraph: true })))).toBe(1)
  })
})

describe("totalClickSteps / clickBuildSequence", () => {
  const elements: SlideElement[] = [
    shape("plain"),
    shape("auto", { type: "fade", durationMs: 1, delayMs: 0 }),
    shape("late", click({ order: 10 })),
    text("bullets", `a${NL}b`, click({ byParagraph: true, order: 5 })),
  ]

  it("sums steps across click builds only", () => {
    expect(totalClickSteps({ elements })).toBe(3)
    expect(totalClickSteps(null)).toBe(0)
    expect(totalClickSteps({ elements: [shape("x")] })).toBe(0)
  })

  it("orders the sequence by animation.order", () => {
    expect(clickBuildSequence(elements).map((e) => e.id)).toEqual(["bullets", "late"])
  })
})

describe("clickRevealMap", () => {
  const elements: SlideElement[] = [
    shape("first", click({ order: 0 })),
    text("bullets", `a${NL}b${NL}c`, click({ byParagraph: true, order: 1 })),
  ]

  it("reveals nothing at step 0", () => {
    const m = clickRevealMap(elements, 0)
    expect(m.get("first")).toEqual({ revealed: 0, steps: 1 })
    expect(m.get("bullets")).toEqual({ revealed: 0, steps: 3 })
  })

  it("consumes steps in order, then through the paragraphs", () => {
    expect(clickRevealMap(elements, 1).get("first")?.revealed).toBe(1)
    expect(clickRevealMap(elements, 1).get("bullets")?.revealed).toBe(0)
    expect(clickRevealMap(elements, 2).get("bullets")?.revealed).toBe(1)
    expect(clickRevealMap(elements, 4).get("bullets")?.revealed).toBe(3)
  })

  it("caps beyond the total", () => {
    const m = clickRevealMap(elements, 99)
    expect(m.get("first")?.revealed).toBe(1)
    expect(m.get("bullets")?.revealed).toBe(3)
  })
})
