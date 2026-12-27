import { describe, expect, it } from "vitest"
import type { TextElement } from "@/types/presentation"
import { deck, fakeMeasurer, shape, slide, text } from "./look-test-helpers"
import type { Presentation } from "@/types/presentation"
import type { Measurer } from "./measure"
import { settleSlide } from "./settle"

const settle = (d: Presentation, m: Measurer): Presentation => ({
  ...d,
  slides: d.slides.map((s) => settleSlide(s, m)),
})

const long = "A title long enough to need three lines in a narrow column"

const titleAt = (over: Partial<TextElement>) =>
  text("t", { role: "title", fontSize: 88, lineHeight: 1.25, text: long, ...over })

const at = (d: ReturnType<typeof settle>, id: string) =>
  d.slides[0].elements.find((e) => e.id === id)!

describe("settle", () => {
  it("leaves a title that fits alone", () => {
    const d = deck([slide("s", [titleAt({ text: "Short", w: 1680, h: 168 })])])
    expect(settle(d, fakeMeasurer)).toEqual(d)
  })

  it("grows a title down and moves the body under it, which gives up the same height", () => {
    // 58 characters at 44 px each is two lines of 110 px, plus 14.4 of inset: 235 high in a 168 box.
    const d = deck([
      slide("s", [
        titleAt({ x: 120, y: 80, w: 1680, h: 168, vAlign: "middle" }),
        text("b", { role: "body", x: 120, y: 288, w: 1680, h: 712 }),
        text("side", { role: "body", x: 1900, y: 288, w: 10, h: 100 }),
      ]),
    ])
    const out = settle(d, fakeMeasurer)
    expect(at(out, "t")).toMatchObject({ y: 80, h: 235 })
    expect(at(out, "b")).toMatchObject({ y: 355, h: 645 })
    // Not under the title, so it stays.
    expect(at(out, "side")).toMatchObject({ y: 288, h: 100 })
  })

  it("grows a bottom-aligned title up first, into the space above it, then down", () => {
    // Four lines in 780 px: 455 high in a 300 box. 60 of it comes from above, 95 from below.
    const d = deck([
      slide("s", [
        titleAt({ x: 1020, y: 120, w: 780, h: 300, vAlign: "bottom" }),
        text("b", { role: "body", x: 1020, y: 460, w: 780, h: 540 }),
      ]),
    ])
    const out = settle(d, fakeMeasurer)
    expect(at(out, "t")).toMatchObject({ y: 60, h: 455 })
    expect(at(out, "b")).toMatchObject({ y: 555, h: 445 })
  })

  it("lends a short title's spare height to the subtitle under it, and moves the rule up with it", () => {
    // A one-line title needs 135 of its 420. Six lines of subtitle need 495 of 388, so 107 comes from the title.
    const opener = (lines: number) =>
      deck([
        slide("s", [
          titleAt({
            text: "Short",
            x: 120,
            y: 120,
            w: 780,
            h: 420,
            fontSize: 96,
            vAlign: "bottom",
          }),
          shape("rule", { role: "decor", x: 120, y: 572, w: 160, h: 8 }),
          text("sub", {
            role: "subtitle",
            x: 120,
            y: 612,
            w: 780,
            h: 388,
            lineHeight: 1.25,
            text: Array.from({ length: lines }, (_, i) => `Line ${i}`).join("\n"),
          }),
        ]),
      ])
    const out = settle(opener(6), fakeMeasurer)
    expect(at(out, "t")).toMatchObject({ y: 120, h: 313 })
    expect(at(out, "rule")).toMatchObject({ y: 465 })
    expect(at(out, "sub")).toMatchObject({ y: 505, h: 495, role: "subtitle" })

    // Twelve lines don't fit even with all 285 spare and the 20 left above the bottom edge.
    // fit.ts then carries the rest to a new slide.
    const long = settle(opener(12), fakeMeasurer)
    expect(at(long, "t")).toMatchObject({ h: 135 })
    expect(at(long, "sub")).toMatchObject({ y: 327, h: 693, role: "subtitle" })
  })

  it("moves a rule under the title without shrinking it", () => {
    const rule = shape("rule", { role: "decor", x: 880, y: 588, w: 160, h: 8 })
    const s = slide("s", [titleAt({ x: 160, y: 300, w: 400, h: 260, vAlign: "middle" }), rule])
    const out = settle(deck([s]), fakeMeasurer)
    expect(out.slides[0].elements.find((e) => e.id === "rule")).toMatchObject({ h: 8 })
  })
})
