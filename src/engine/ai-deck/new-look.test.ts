import { describe, expect, it } from "vitest"
import type { SlideElement, TextElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { MODEL } from "./build-kit"
import { CSS_FONT, buildNewLook } from "./new-look"
import { extract } from "./extract"
import { BODY_FLOOR, TITLE_FLOOR, layoutSpec } from "./layouts"
import {
  FONTS,
  LAYOUTS,
  cleanLook,
  cleanPlan,
  ratio,
  parseHex,
  type Layout,
  type Plan,
  type PlannedSlide,
} from "./look-plan"
import { messyDeck, numbersDeck, photoDeck, sermonDeck } from "./test-decks"

const LOOK = cleanLook({
  background: "#0E1A2B",
  surface: "#16263D",
  text: "#F4F1EA",
  muted: "#A9B4C2",
  accent: "#E8B04B",
  heading_font: "Source Serif",
  body_font: "Inter",
  backdrop: "gradient",
})

const counter = () => {
  let n = 0
  return () => `id${++n}`
}
const opts = () => ({ now: 1_700_000_000_000, newId: counter() })

const empty = (layout: Layout, over: Partial<PlannedSlide> = {}): PlannedSlide => ({
  layout,
  title: [],
  body: [],
  second: [],
  picture: [],
  table: [],
  chart: [],
  notes: [],
  again: [],
  ...over,
})

const inside = (el: SlideElement) =>
  el.x >= 0 && el.y >= 0 && el.x + el.w <= SLIDE_W + 0.5 && el.y + el.h <= SLIDE_H + 0.5

describe("layouts", () => {
  it.each(LAYOUTS)(
    "%s keeps every box and decoration inside the slide, at or above the type floors",
    (layout) => {
      for (const caption of [true, false]) {
        const spec = layoutSpec(layout, caption)
        for (const b of [...spec.boxes, ...spec.decor]) {
          expect(b.x).toBeGreaterThanOrEqual(0)
          expect(b.y).toBeGreaterThanOrEqual(0)
          expect(b.x + b.w).toBeLessThanOrEqual(SLIDE_W)
          expect(b.y + b.h).toBeLessThanOrEqual(SLIDE_H)
        }
        for (const b of spec.boxes) {
          if (b.slot === "title") expect(b.size).toBeGreaterThanOrEqual(TITLE_FLOOR)
          if (b.slot === "body" || b.slot === "second")
            expect(b.size).toBeGreaterThanOrEqual(BODY_FLOOR - 8)
        }
      }
    },
  )

  it("lays out the same slots a plan can fill", () => {
    expect(layoutSpec("bullets").boxes.map((b) => b.slot)).toEqual(["title", "body"])
    expect(layoutSpec("two-columns").boxes.map((b) => b.slot)).toEqual(["title", "body", "second"])
    expect(layoutSpec("full-picture", false).boxes.map((b) => b.slot)).toEqual(["picture"])
  })
})

describe("buildNewLook", () => {
  const source = sermonDeck()
  const ex = extract(source)
  const plan: Plan = {
    look: LOOK,
    slides: [
      empty("title", { title: ["P1"], body: ["P2"], notes: ["N1"] }),
      empty("bullets", { title: ["P3"], body: ["P4", "P5", "P6", "P7"] }),
      empty("verse", { body: ["P9"], second: ["P8"], notes: ["N2"] }),
      empty("bullets", { title: ["P10"], body: ["P11", "P12", "P13"] }),
    ],
  }

  it("builds a deck with the plan's slides, the look as master and an origin of its own", () => {
    const out = buildNewLook(source, ex, plan, opts())
    expect(out.slides).toHaveLength(4)
    expect(out.title).toBe("Why We Give (new look)")
    expect(out.origin).toEqual({
      kind: "claude",
      from: "sermon",
      model: MODEL,
      at: 1_700_000_000_000,
    })
    expect(out.size).toEqual({ w: SLIDE_W, h: SLIDE_H })
    expect(out.master.background.type).toBe("gradient")
    expect(out.master.textDefaults).toMatchObject({ fontFamily: CSS_FONT.Inter, color: LOOK.text })
    expect(out.master.shapeDefaults).toMatchObject({ fill: LOOK.accent })
    expect(out.slides[0].background).toEqual(out.master.background)
    expect(out.slides[0].background).not.toBe(out.master.background)
  })

  it("uses a solid background when the look is solid", () => {
    const out = buildNewLook(source, ex, { ...plan, look: { ...LOOK, backdrop: "solid" } }, opts())
    expect(out.master.background).toMatchObject({ type: "solid", color: LOOK.background })
  })

  it("carries each paragraph's words and keeps notes with their slide", () => {
    const out = buildNewLook(source, ex, plan, opts())
    const texts = out.slides[1].elements.filter((e): e is TextElement => e.type === "text")
    expect(texts.map((t) => t.role)).toEqual(["title", "body"])
    expect(texts[0].text).toBe("Three reasons")
    expect(texts[1].text).toBe(
      "We were given much\nGiving frees us\nIt starts at home\nGod loves a cheerful giver",
    )
    expect(texts[1].paragraphs?.[2].level).toBe(1)
    expect(out.slides[0].notes).toEqual(["Welcome everyone.", "Pray first."])
    expect(out.slides[2].notes).toEqual(["Read slowly."])
    expect(out.slides[1].notes).toBeUndefined()
  })

  it("uses the look's fonts, mapped to the names Hark ships", () => {
    const out = buildNewLook(source, ex, plan, opts())
    const texts = out.slides
      .flatMap((s) => s.elements)
      .filter((e): e is TextElement => e.type === "text")
    const families = new Set(texts.map((t) => t.fontFamily))
    for (const f of families) expect(Object.values(CSS_FONT)).toContain(f)
    expect(families).toContain("Source Serif 4 Variable")
    expect(families).toContain("Inter Variable")
  })

  it.each([...FONTS])("maps the font %s to a shipped name", (font) => {
    const out = buildNewLook(
      source,
      ex,
      { ...plan, look: { ...LOOK, headingFont: font, bodyFont: font } },
      opts(),
    )
    const t = out.slides[1].elements.find((e): e is TextElement => e.type === "text")!
    expect(t.fontFamily).toBe(CSS_FONT[font])
  })

  it("never mutates the source deck or the extract", () => {
    const before = JSON.stringify(source)
    const exBefore = JSON.stringify(ex)
    buildNewLook(source, ex, plan, opts())
    expect(JSON.stringify(source)).toBe(before)
    expect(JSON.stringify(ex)).toBe(exBefore)
  })

  it("keeps every element inside the slide, with ids that are all different", () => {
    const out = buildNewLook(source, ex, plan, opts())
    const all = out.slides.flatMap((s) => s.elements)
    expect(all.every(inside)).toBe(true)
    const ids = [out.id, ...out.slides.map((s) => s.id), ...all.map((e) => e.id)]
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("keeps text colours readable on the look's background", () => {
    const out = buildNewLook(source, ex, plan, opts())
    const bg = parseHex(LOOK.background)!
    for (const t of out.slides
      .flatMap((s) => s.elements)
      .filter((e): e is TextElement => e.type === "text")) {
      if (t.role === "caption") continue
      expect(ratio(parseHex(t.color)!, bg)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("turns a bad text colour into one that reads, so the build never shows it", () => {
    const bad = cleanLook({
      ...LOOK,
      heading_font: "Inter",
      body_font: "Inter",
      text: "#0E1A2C",
      muted: "#0E1A2D",
      accent: "#0E1A2E",
    })
    const out = buildNewLook(source, ex, { ...plan, look: bad }, opts())
    const bg = parseHex(bad.background)!
    for (const t of out.slides
      .flatMap((s) => s.elements)
      .filter((e): e is TextElement => e.type === "text")) {
      expect(ratio(parseHex(t.color)!, bg)).toBeGreaterThanOrEqual(3)
    }
  })

  it("keeps bold, italic and links on runs, and remaps slide links to the new deck", () => {
    const m = messyDeck()
    const mex = extract(m)
    const p = cleanPlan(
      {
        look: {},
        slides: [
          {
            layout: "title",
            title: ["P1"],
            body: [],
            second: [],
            picture: [],
            table: [],
            chart: [],
            notes: [],
          },
          {
            layout: "bullets",
            title: ["P3"],
            body: ["P2"],
            second: [],
            picture: [],
            table: [],
            chart: [],
            notes: [],
          },
        ],
      },
      mex,
    ).plan
    const out = buildNewLook(m, mex, p, opts())
    const rich = out.slides
      .flatMap((s) => s.elements)
      .filter((e): e is TextElement => e.type === "text")
    const runs = rich.flatMap((t) => t.paragraphs?.flatMap((q) => q.runs) ?? [])
    expect(runs.find((r) => r.text === "Bold ")).toMatchObject({ fontWeight: 700 })
    expect(runs.find((r) => r.text === "italic ")).toMatchObject({ italic: true })
    const web = runs.find((r) => r.text === " web")
    expect(web?.link).toEqual({ url: "https://example.org" })
    // The link pointed at index 2 of the old deck, the "Plans" slide. The plan left Plans out, so it
    // landed on a new slide, and the link follows it there.
    const internal = runs.find((r) => r.text === "link")
    const plans = out.slides.findIndex((s) =>
      s.elements.some(
        (e) => e.type === "text" && e.text.split("\n").includes("Plans") && !s.hidden,
      ),
    )
    expect(plans).toBeGreaterThanOrEqual(0)
    expect(internal?.link).toEqual({ slide: plans })
    expect(out.slides[out.slides.length - 1].hidden).toBe(true)
    // No colour, size or font from the old run.
    expect(JSON.stringify(runs)).not.toMatch(/ff0000|Papyrus/)
  })

  it("appends hidden slides last, still hidden, without the old origin", () => {
    const m = messyDeck()
    const mex = extract(m)
    const p = cleanPlan({ look: {}, slides: [] }, mex).plan
    const out = buildNewLook(m, mex, p, opts())
    const last = out.slides[out.slides.length - 1]
    expect(last.hidden).toBe(true)
    expect(last.origin).toBeUndefined()
    expect(out.slides.filter((s) => s.hidden)).toHaveLength(1)
  })

  it("copies pictures by reference, with their crop, and makes no new files", () => {
    const src = photoDeck()
    const pex = extract(src)
    const p: Plan = {
      look: LOOK,
      slides: [
        empty("picture-right", { picture: ["I2"], title: ["P2"], body: ["P3", "P4"] }),
        empty("full-picture", { picture: ["I1"] }),
      ],
    }
    const out = buildNewLook(src, pex, p, opts())
    const imgs = out.slides.flatMap((s) => s.elements).filter((e) => e.type === "image")
    expect(imgs.map((i) => i.type === "image" && i.src)).toEqual([
      "deck-media/bbbbbbbbbbbbbbbb.jpg",
      "deck-media/aaaaaaaaaaaaaaaa.jpg",
    ])
    const first = imgs[0]
    expect(first.type === "image" && first.crop).toEqual({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 })
    expect(first.type === "image" && first.fit).toBe("cover")
    expect(out.slides.flatMap((s) => s.elements).every(inside)).toBe(true)
  })

  it("keeps a video as a video", () => {
    const src = photoDeck()
    const pex = extract(src)
    const out = buildNewLook(
      src,
      pex,
      { look: LOOK, slides: [empty("picture-left", { picture: ["I3"], title: ["P2"] })] },
      opts(),
    )
    expect(out.slides[0].elements.some((e) => e.type === "video")).toBe(true)
  })

  it("puts a title slide's picture full bleed under an overlay when the backdrop is a photo", () => {
    const src = photoDeck()
    const pex = extract(src)
    const look = { ...LOOK, backdrop: "photo" as const }
    const out = buildNewLook(
      src,
      pex,
      { look, slides: [empty("title", { title: ["P2"], picture: ["I1"] })] },
      opts(),
    )
    const els = out.slides[0].elements
    expect(els[0]).toMatchObject({ type: "image", x: 0, y: 0, w: SLIDE_W, h: SLIDE_H })
    expect(els[1]).toMatchObject({ type: "shape", role: "decor" })
    expect(els[1].opacity).toBeLessThan(1)
    // The picture and overlay sit under the text.
    const title = els.findIndex((e) => e.type === "text" && e.role === "title")
    expect(title).toBeGreaterThan(1)
  })

  it("puts a title slide's picture beside the words, with a subtitle that isn't a list, when the backdrop isn't a photo", () => {
    const src = photoDeck()
    const pex = extract(src)
    const out = buildNewLook(
      src,
      pex,
      { look: LOOK, slides: [empty("title", { title: ["P2"], body: ["P3"], picture: ["I1"] })] },
      opts(),
    )
    const els = out.slides[0].elements
    expect(els.find((e) => e.type === "image")).toMatchObject({ x: SLIDE_W / 2, w: SLIDE_W / 2 })
    expect(els.some((e) => e.type === "shape" && e.w === SLIDE_W)).toBe(false)
    const sub = els.find((e) => e.type === "text" && e.role === "subtitle")
    expect(sub).toMatchObject({ list: "none" })
    expect(sub!.x + sub!.w).toBeLessThanOrEqual(SLIDE_W / 2)
  })

  it("links to a hidden slide land on its copy at the end", () => {
    const m = messyDeck()
    // Point the link at index 1, the hidden slide.
    const rich = m.slides[0].elements.find((e) => e.id === "rich")
    if (rich?.type !== "text") throw new Error("fixture changed")
    rich.paragraphs![0].runs[2].link = { slide: 1 }
    const mex = extract(m)
    const p = cleanPlan({ look: {}, slides: [] }, mex).plan
    const out = buildNewLook(m, mex, p, opts())
    const runs = out.slides
      .flatMap((s) => s.elements)
      .flatMap((e) => (e.type === "text" ? (e.paragraphs?.flatMap((q) => q.runs) ?? []) : []))
    const hiddenAt = out.slides.length - 1
    expect(out.slides[hiddenAt].hidden).toBe(true)
    expect(runs.find((r) => r.text === "link")?.link).toEqual({ slide: hiddenAt })
  })

  it("restyles tables and charts from the look and fits them to the slide", () => {
    const src = numbersDeck()
    const nex = extract(src)
    const p: Plan = {
      look: LOOK,
      slides: [
        empty("table", { title: ["P2"], table: ["T1"] }),
        empty("chart", { title: ["P3"], chart: ["C1"] }),
      ],
    }
    const out = buildNewLook(src, nex, p, opts())
    const t = out.slides[0].elements.find((e) => e.type === "table")!
    const c = out.slides[1].elements.find((e) => e.type === "chart")!
    expect(inside(t)).toBe(true)
    expect(inside(c)).toBe(true)
    if (t.type === "table") {
      expect(t.cols.reduce((a, b) => a + b, 0)).toBeCloseTo(t.w)
      expect(t.cells[0][0]?.fill).toBe(LOOK.accent)
      expect(t.cells[0][0]?.text.fontFamily).toBe(CSS_FONT.Inter)
      // The old sizes and colours go. fit.ts picks the size the slide has room for.
      const sizes = t.cells.flatMap((row) => row.map((cell) => cell?.text.fontSize))
      expect(new Set(sizes)).toEqual(new Set([48]))
      expect(t.cells[1][0]?.text.color).toBe(LOOK.text)
    }
    if (c.type === "chart") {
      expect(c.font.family).toBe(CSS_FONT.Inter)
      expect(c.font.color).toBe(LOOK.text)
      expect(c.series[0].color).toBe(LOOK.accent)
      expect(new Set(c.series.map((s) => s.color)).size).toBe(c.series.length)
      // The numbers are the old deck's.
      expect(c.series[0].values).toEqual([10, 14, 18])
    }
  })

  it("leaves the original table and chart objects alone", () => {
    const src = numbersDeck()
    const nex = extract(src)
    const before = JSON.stringify(src)
    buildNewLook(
      src,
      nex,
      {
        look: LOOK,
        slides: [empty("table", { table: ["T1"] }), empty("chart", { chart: ["C1"] })],
      },
      opts(),
    )
    expect(JSON.stringify(src)).toBe(before)
  })

  it.each(LAYOUTS)("builds a slide for the %s layout from any plan that names it", (layout) => {
    const src = { ...photoDeck() }
    const pex = extract(src)
    const s = empty(layout, { title: ["P2"], body: ["P3"], second: ["P4"], picture: ["I2"] })
    const out = buildNewLook(src, pex, { look: LOOK, slides: [s] }, opts())
    expect(out.slides).toHaveLength(1)
    expect(out.slides[0].elements.every(inside)).toBe(true)
  })
})
