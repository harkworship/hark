import { describe, expect, it, vi } from "vitest"
import type { Slide, SlideElement, TableElement, TextElement } from "@/types/presentation"
import { SLIDE_H } from "@/types/presentation"
import { extract } from "./extract"
import { fitDeck, fitSlide } from "./fit"
import { LAYOUTS, cleanPlan } from "./look-plan"
import {
  bullets,
  deck,
  fakeMeasurer as m,
  image,
  shape,
  slide,
  table,
  text,
} from "./look-test-helpers"
import { naturalSize } from "./measure"
import { buildNewLook } from "./new-look"
import { TEST_DECKS } from "./test-decks"

const ids = () => {
  let n = 0
  return () => `new${++n}`
}
const texts = (s: Slide) => s.elements.filter((e): e is TextElement => e.type === "text")
const role = (s: Slide, r: string) => texts(s).filter((t) => t.role === r)
const tables = (s: Slide) => s.elements.filter((e): e is TableElement => e.type === "table")
/** The words with no spaces, so a cut between two words changes nothing. */
const words = (els: TextElement[]) =>
  els
    .flatMap((e) => e.paragraphs?.flatMap((p) => p.runs.map((r) => r.text)) ?? [e.text])
    .join("")
    .replace(/\s+/g, "")

const heading = (over: Partial<TextElement> = {}) =>
  bullets("t", ["Our year"], { role: "title", y: 80, w: 1680, h: 168, fontSize: 88, ...over })
const lines = (n: number, each = "A line that goes on for most of the width of the slide") =>
  Array.from({ length: n }, (_, i) => `${i + 1} ${each}`)
const body = (rows: (string | [string, number])[], over: Partial<TextElement> = {}) =>
  bullets("b", rows, { role: "body", y: 288, w: 1680, h: 712, fontSize: 72, ...over })

describe("fitSlide", () => {
  it("leaves a slide that fits as it was", () => {
    const s = slide("s", [heading(), body(["One", "Two"])], { notes: ["Say hello."] })
    expect(fitSlide(s, m, ids())).toEqual([s])
  })

  it("splits a long list, under the same title, with every word and the notes once", () => {
    const list = body(lines(20))
    const parts = fitSlide(slide("s", [heading(), list], { notes: ["Say hello."] }), m, ids())
    expect(parts.length).toBeGreaterThan(1)
    expect(words(parts.flatMap((p) => role(p, "body")))).toBe(words([list]))
    for (const p of parts) {
      for (const b of role(p, "body")) {
        expect(naturalSize(m, b).h).toBeLessThanOrEqual(b.h)
        expect(b.fontSize).toBeGreaterThanOrEqual(64)
      }
    }
    expect(parts.map((p) => role(p, "title")[0]!.text)).toEqual([
      "Our year",
      ...parts.slice(1).map(() => "Our year (continued)"),
    ])
    expect(parts.map((p) => p.notes)).toEqual([
      ["Say hello."],
      ...parts.slice(1).map(() => undefined),
    ])
    const all = parts.flatMap((p) => [p.id, ...p.elements.map((e) => e.id)])
    expect(new Set(all).size).toBe(all.length)
  })

  it("keeps an item and what hangs from it together, and shares the lines out evenly", () => {
    const rows = Array.from({ length: 8 }, (_, i): (string | [string, number])[] => [
      `Item ${i}`,
      [`Under ${i}`, 1],
    ]).flat()
    const parts = fitSlide(slide("s", [heading(), body(rows)]), m, ids())
    const counts = parts.map((p) => role(p, "body")[0]!.paragraphs!.length)
    expect(counts.length).toBeGreaterThan(1)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(2)
    for (const p of parts) expect(role(p, "body")[0]!.paragraphs![0]!.level ?? 0).toBe(0)
  })

  it("cuts one long paragraph where a sentence ends, and the rest gets no bullet of its own", () => {
    const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i} of many.`)
    const list = body([long.join(" ")])
    const parts = fitSlide(slide("s", [heading(), list]), m, ids())
    expect(parts.length).toBeGreaterThan(1)
    expect(words(parts.flatMap((p) => role(p, "body")))).toBe(words([list]))
    for (const p of parts) expect(role(p, "body")[0]!.text).toMatch(/\.$/)
    expect(role(parts[1]!, "body")[0]!.paragraphs![0]!.list).toBe("none")
  })

  it("keeps the number an item had when a numbered list goes over two slides", () => {
    const list = body(lines(20))
    list.paragraphs = list.paragraphs!.map((p, i) => ({
      ...p,
      bullet: { auto: "arabicPeriod", start: i + 1 },
    }))
    const starts = fitSlide(slide("s", [list]), m, ids()).flatMap((p) =>
      role(p, "body")[0]!.paragraphs!.map((q) => q.bullet?.start),
    )
    expect(starts).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })

  it("repeats a picture and a rule beside a list that goes on, but not a column that ended", () => {
    const s = slide("s", [
      image("pic", { x: 960, w: 960 }),
      shape("rule", { role: "decor", x: 100, y: 1040, w: 160, h: 8 }),
      body(lines(20), { w: 780 }),
      bullets("short", ["Only here"], { role: "body", x: 960, y: 288, w: 780, h: 712 }),
    ])
    const [, second] = fitSlide(s, m, ids())
    expect(second!.elements.some((e) => e.type === "image")).toBe(true)
    expect(second!.elements.some((e) => e.type === "shape")).toBe(true)
    expect(words(texts(second!))).not.toContain("Onlyhere")
  })

  it("splits a long table by rows, with its header on every slide", () => {
    const rows = [["Item", "Cost"], ...Array.from({ length: 40 }, (_, i) => [`Row ${i}`, `${i}`])]
    const s = slide("s", [heading(), table("tb", rows, 48, { y: 288, w: 1680, h: 712 })])
    const parts = fitSlide(s, m, ids()).flatMap(tables)
    expect(parts.length).toBeGreaterThan(1)
    for (const t of parts) {
      expect(t.cells[0]!.map((c) => c?.text.text)).toEqual(["Item", "Cost"])
      expect(t.h).toBeLessThanOrEqual(712.5)
      expect(t.rows.reduce((a, b) => a + b, 0)).toBeCloseTo(t.h)
      expect(t.cells[1]![0]!.text.fontSize).toBeGreaterThanOrEqual(40)
    }
    expect(parts.flatMap((t) => t.cells.slice(1).map((r) => r[0]?.text.text))).toEqual(
      rows.slice(1).map((r) => r[0]),
    )
  })

  it("makes a small table's words big", () => {
    const rows = [
      ["Item", "Cost"],
      ["Roof", "12000"],
    ]
    const [only] = fitSlide(slide("s", [table("tb", rows, 48, { h: 712 })]), m, ids())
    expect(tables(only!)[0]!.cells[1]![0]!.text.fontSize).toBe(64)
  })
})

describe("fitDeck", () => {
  const linked = () => {
    const link = text("l", { role: "body", h: 200 })
    link.paragraphs = [{ runs: [{ text: "Go", link: { slide: 2 } }] }]
    return deck([
      slide("a", [link]),
      slide("b", [heading(), body(lines(20))]),
      slide("c", [heading({ id: "ct" })]),
      slide("d", [text("old", { text: "x ".repeat(4000), role: "body" })], { hidden: true }),
    ])
  }

  it("points slide links past the slides it added, and leaves hidden slides alone", async () => {
    const source = linked()
    const before = JSON.stringify(source)
    const out = (await fitDeck(source, m, { newId: ids() }))!
    const at = out.slides.findIndex((s) => s.id === "c")
    expect(at).toBeGreaterThan(2)
    expect(texts(out.slides[0]!)[0]!.paragraphs![0]!.runs[0]!.link).toEqual({ slide: at })
    expect(out.slides.at(-1)).toEqual(source.slides.at(-1))
    expect(JSON.stringify(source)).toBe(before)
  })

  it("gives the main thread back on a slow deck, and stops when told to", async () => {
    let clock = 0
    const now = vi.spyOn(performance, "now").mockImplementation(() => (clock += 20))
    const pause = vi.fn(async () => {})
    expect(await fitDeck(linked(), m, { newId: ids(), pause })).not.toBeNull()
    expect(pause).toHaveBeenCalled()
    expect(await fitDeck(linked(), m, { pause, stopped: () => true })).toBeNull()
    now.mockRestore()
  })
})

describe.each(TEST_DECKS)("every layout filled from the %s deck", (_, make) => {
  const source = make()
  const ex = extract(source)
  const paragraphs = ex.pieces.filter((p) => p.kind === "paragraph").map((p) => p.id)
  const pics = ex.pieces.filter((p) => p.kind === "picture").map((p) => p.id)

  it.each(LAYOUTS)("%s: fits, inside the slide, with every word", async (layout) => {
    const reply = {
      look: {},
      slides: [{ layout, title: paragraphs.slice(0, 1), body: paragraphs, picture: pics }],
    }
    const { plan } = cleanPlan(reply, ex)
    const built = buildNewLook(source, ex, plan, { now: 1, newId: ids() })
    const out = (await fitDeck(built, m, { newId: ids() }))!
    const shown = (slides: Slide[]) => slides.filter((s) => !s.hidden)
    const bodies = (slides: Slide[]) =>
      words(shown(slides).flatMap((s) => texts(s).filter((t) => t.role === "body")))
    // Two columns can go on side by side, so the letters are compared and not their order.
    const letters = (s: string) => [...s].sort().join("")
    expect(letters(bodies(out.slides))).toBe(letters(bodies(built.slides)))
    const low = (e: SlideElement) => e.y + e.h
    for (const s of shown(out.slides)) {
      for (const e of s.elements) expect(low(e)).toBeLessThanOrEqual(SLIDE_H + 0.5)
      for (const t of texts(s)) expect(naturalSize(m, t).h).toBeLessThanOrEqual(t.h + 0.5)
    }
  })
})
