import { describe, it, expect } from "vitest"
import {
  cssFamily,
  flattenParagraphs,
  plainToParagraphs,
  hasRichText,
  effectiveParagraphs,
  runStyle,
  stripRunProp,
  mergeRuns,
} from "@/lib/rich-text"
import type { TextElement } from "@/types/presentation"

function textEl(overrides: Partial<TextElement> = {}): TextElement {
  return {
    id: "t1",
    type: "text",
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    text: "",
    fontFamily: "Inter, sans-serif",
    fontSize: 72,
    fontWeight: 400,
    color: "#ffffff",
    italic: false,
    underline: false,
    align: "left",
    vAlign: "top",
    lineHeight: 1.2,
    letterSpacing: 0,
    ...overrides,
  }
}

describe("rich-text helpers", () => {
  it("flattens paragraphs: runs concatenated, paragraphs joined by newline", () => {
    const out = flattenParagraphs([
      { runs: [{ text: "Give thanks to " }, { text: "the LORD" }] },
      { runs: [{ text: "for he is good" }] },
    ])
    expect(out).toBe("Give thanks to the LORD\nfor he is good")
  })

  it("round-trips plain text through paragraphs", () => {
    const text = "line one\nline two\n\nline four"
    expect(flattenParagraphs(plainToParagraphs(text))).toBe(text)
  })

  it("plainToParagraphs makes one single-run paragraph per line", () => {
    const paras = plainToParagraphs("a\nb")
    expect(paras).toHaveLength(2)
    expect(paras[0].runs).toEqual([{ text: "a" }])
  })

  it("detects rich vs plain elements", () => {
    expect(hasRichText(textEl())).toBe(false)
    expect(hasRichText(textEl({ paragraphs: [] }))).toBe(false)
    expect(hasRichText(textEl({ paragraphs: [{ runs: [{ text: "x" }] }] }))).toBe(true)
  })

  it("effectiveParagraphs prefers rich content, else derives from text", () => {
    const rich = textEl({ paragraphs: [{ runs: [{ text: "hi" }] }], text: "hi" })
    expect(effectiveParagraphs(rich)).toBe(rich.paragraphs)
    expect(effectiveParagraphs(textEl({ text: "a\nb" }))).toEqual([
      { runs: [{ text: "a" }] },
      { runs: [{ text: "b" }] },
    ])
  })

  it("stripRunProp removes one override from every run", () => {
    const paras = [
      {
        runs: [
          { text: "a", color: "#ff0000", fontWeight: 700 },
          { text: "b", color: "#00ff00" },
        ],
      },
    ]
    const out = stripRunProp(paras, "color")
    expect(out[0].runs[0]).toEqual({ text: "a", fontWeight: 700 })
    expect(out[0].runs[1]).toEqual({ text: "b" })
    // Original is not mutated.
    expect(paras[0].runs[0].color).toBe("#ff0000")
  })

  it("stripRunProp drops a paragraph's own size along with its runs' sizes", () => {
    const paras = [{ runs: [{ text: "a", fontSize: 20 }], fontSize: 20, align: "center" as const }]
    expect(stripRunProp(paras, "fontSize")).toEqual([{ runs: [{ text: "a" }], align: "center" }])
    expect(stripRunProp(paras, "color")[0].fontSize).toBe(20)
  })

  it("mergeRuns coalesces adjacent runs with identical styling", () => {
    expect(mergeRuns([{ text: "Hello " }, { text: "world" }])).toEqual([{ text: "Hello world" }])
    expect(
      mergeRuns([
        { text: "a", color: "#ff0000" },
        { text: "b", color: "#ff0000" },
        { text: "c", fontWeight: 700 },
      ]),
    ).toEqual([
      { text: "ab", color: "#ff0000" },
      { text: "c", fontWeight: 700 },
    ])
    // Never returns an empty list.
    expect(mergeRuns([])).toEqual([{ text: "" }])
  })

  it("runStyle overrides box defaults only where the run specifies them", () => {
    const el = textEl({ color: "#ffffff", fontWeight: 400, fontSize: 72 })
    // Bare run inherits everything from the box.
    expect(runStyle({ text: "x" }, el)).toMatchObject({
      color: "#ffffff",
      fontWeight: 400,
      fontSize: 72,
      fontStyle: "normal",
      textDecoration: "none",
    })
    // Overriding run wins on the specified props.
    expect(
      runStyle({ text: "y", color: "#d4af37", fontWeight: 700, italic: true }, el),
    ).toMatchObject({
      color: "#d4af37",
      fontWeight: 700,
      fontSize: 72,
      fontStyle: "italic",
    })
  })
})

describe("cssFamily", () => {
  it("quotes a name CSS can't take bare and leaves the rest alone", () => {
    expect(cssFamily("Source Serif 4 Variable")).toBe('"Source Serif 4 Variable"')
    expect(cssFamily("Source Serif 4 Variable", "'")).toBe("'Source Serif 4 Variable'")
    expect(cssFamily("Arial")).toBe("Arial")
    expect(cssFamily("Barlow Condensed")).toBe("Barlow Condensed")
    expect(cssFamily('"Inter", sans-serif')).toBe('"Inter", sans-serif')
    expect(cssFamily('"Source Serif 4 Display"')).toBe('"Source Serif 4 Display"')
    expect(cssFamily("")).toBe("")
  })
})
