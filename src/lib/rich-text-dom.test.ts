// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import type { TextElement, TextParagraph } from "@/types/presentation"
import { buildHtml, markParagraphs, serialize, setHtml } from "@/lib/rich-text-dom"

const box = (paragraphs: TextParagraph[]): TextElement =>
  ({
    id: "t",
    type: "text",
    x: 0,
    y: 0,
    w: 800,
    h: 400,
    rotation: 0,
    opacity: 1,
    zIndex: 0,
    text: paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n"),
    paragraphs,
    fontFamily: "Inter",
    fontSize: 144,
    fontWeight: 400,
    color: "#ffffff",
    align: "left",
    vAlign: "top",
    lineHeight: 1.2,
    letterSpacing: 0,
  }) as TextElement

/** The open box, which carries the element's own look as it does on the canvas. */
function openBox(el: TextElement): HTMLElement {
  const root = document.createElement("div")
  root.style.color = el.color
  root.style.fontFamily = el.fontFamily
  root.style.fontSize = `${el.fontSize}px`
  root.style.fontWeight = String(el.fontWeight)
  root.innerHTML = buildHtml(el.paragraphs!, el)
  document.body.appendChild(root)
  return root
}

/** Open the box for typing and read it back, as one key press does. */
function roundTrip(el: TextElement, change?: (root: HTMLElement) => void): TextParagraph[] {
  const root = openBox(el)
  change?.(root)
  const out = serialize(root, el)
  root.remove()
  return out
}

describe("a paragraph's own settings in the open text box", () => {
  const converted: TextParagraph[] = [
    { runs: [{ text: "Big line" }] },
    { fontSize: 40, runs: [{ text: "", fontSize: 40 }] },
    {
      fontSize: 48,
      lineHeight: 0.9,
      spaceBefore: 12,
      spaceAfter: 6,
      level: 1,
      indent: 60,
      hanging: -30,
      bullet: { char: "•" },
      runs: [{ text: "Small line", fontSize: 48 }],
    },
    { list: "number", lineHeight: { px: 50 }, runs: [{ text: "Numbered" }] },
  ]

  it("come back unchanged when a word is typed", () => {
    const out = roundTrip(box(converted), (root) => {
      const span = root.children[2].querySelector("span")!
      span.textContent += " ok"
    })
    expect(out[0]).toEqual({ runs: [{ text: "Big line" }] })
    expect(out[1]).toEqual(converted[1])
    expect(out[2]).toEqual({ ...converted[2], runs: [{ text: "Small line ok", fontSize: 48 }] })
    expect(out[3]).toEqual(converted[3])
  })

  it("draw the small paragraph on its own line size, spacing and indent", () => {
    const root = document.createElement("div")
    root.innerHTML = buildHtml(converted, box(converted))
    const small = root.children[2] as HTMLElement
    expect(small.style.fontSize).toBe("48px")
    expect(small.style.lineHeight).toBe("0.9")
    expect(small.style.paddingTop).toBe("12px")
    expect(small.style.paddingBottom).toBe("6px")
    // The hanging bullet sits in the indent, as on the slide.
    expect(small.style.paddingLeft).toBe("60px")
    expect(small.style.textIndent).toBe("-30px")
    expect((root.children[3] as HTMLElement).style.lineHeight).toBe("50px")
    expect((root.children[0] as HTMLElement).style.fontSize).toBe("")
  })

  it("go to the new paragraph when Enter splits one", () => {
    const out = roundTrip(box(converted), (root) => {
      // The browser copies the paragraph's own element for the new line.
      const copy = root.children[2].cloneNode(true) as HTMLElement
      copy.querySelector("span")!.textContent = "Next"
      root.children[2].after(copy)
    })
    expect(out).toHaveLength(5)
    expect(out[3]).toEqual({ ...converted[2], runs: [{ text: "Next", fontSize: 48 }] })
  })

  it("drops the paragraph's size once a run is as big as the box", () => {
    const out = roundTrip(box(converted), (root) => {
      root.children[2].querySelector("span")!.style.fontSize = "144px"
    })
    expect(out[2].fontSize).toBeUndefined()
    expect(out[2].runs).toEqual([{ text: "Small line" }])
    expect(out[2].lineHeight).toBe(0.9)
  })

  it("follows the runs when they are made smaller or bigger, but still small", () => {
    const out = roundTrip(box(converted), (root) => {
      root.children[2].querySelector("span")!.style.fontSize = "60px"
    })
    expect(out[2].fontSize).toBe(60)
  })

  it("adds nothing to a paragraph that has no settings of its own", () => {
    const plain: TextParagraph[] = [{ runs: [{ text: "One" }] }, { runs: [{ text: "Two" }] }]
    const el = box(plain)
    expect(buildHtml(plain, el)).toBe('<div style="">One</div><div style="">Two</div>')
    expect(roundTrip(el)).toEqual([
      { runs: [{ text: "One" }], align: undefined },
      { runs: [{ text: "Two" }], align: undefined },
    ])
  })
})

describe("putting the editable HTML in the box", () => {
  it("sets each style through the element, as parsed style attributes can be left unapplied", () => {
    const html =
      '<div style="font-size:48px;"><span style="font-size:48px;color:#ff0000">Small</span></div><div>Plain</div>'
    const proto = Object.getPrototypeOf(document.createElement("div").style) as CSSStyleDeclaration
    const set = vi.spyOn(proto, "cssText", "set")
    // What parsing alone sets, which is what a browser may skip.
    document.createElement("div").innerHTML = html
    const parsed = set.mock.calls.length
    set.mockClear()
    const root = document.createElement("div")
    setHtml(root, html)
    expect(set.mock.calls.slice(parsed).map((c) => c[0])).toEqual([
      "font-size:48px;",
      "font-size:48px;color:#ff0000",
    ])
    set.mockRestore()
    expect(root.querySelector("span")!.style.fontSize).toBe("48px")
    expect(root.textContent).toBe("SmallPlain")
  })
})

describe("bullets and numbers in the open text box", () => {
  /** Open the box with marks, as the Studio does. */
  function open(paragraphs: TextParagraph[]) {
    const el = box(paragraphs)
    const root = openBox(el)
    markParagraphs(root, el)
    const marks = () => Array.from(root.children, (c) => (c as HTMLElement).dataset.mark ?? null)
    return { el, root, marks }
  }

  const numbered: TextParagraph[] = [
    { bullet: { auto: "arabicPeriod" }, hanging: -40, runs: [{ text: "One" }] },
    { bullet: { auto: "arabicPeriod" }, hanging: -40, runs: [{ text: "Two" }] },
    { bullet: { char: "–", color: "#ff0000", size: 0.5 }, runs: [{ text: "Dash" }] },
    { bullet: { char: "•" }, runs: [{ text: "" }] },
    { runs: [{ text: "Plain" }] },
  ]

  it("draws each bullet and number the slide draws", () => {
    const { root, marks } = open(numbered)
    expect(marks()).toEqual(["1.", "2.", "–", null, null])
    const first = root.children[0] as HTMLElement
    expect(first.style.getPropertyValue("--mark-w")).toBe("40px")
    const dash = root.children[2] as HTMLElement
    expect(dash.style.getPropertyValue("--mark-color")).toBe("#ff0000")
    expect(dash.style.getPropertyValue("--mark-gap")).toBe("0.3em")
    root.remove()
  })

  it("renumbers when Enter adds a line", () => {
    const { el, root, marks } = open(numbered)
    const copy = root.children[0].cloneNode(true) as HTMLElement
    copy.textContent = "Half"
    root.children[0].after(copy)
    markParagraphs(root, el)
    expect(marks().slice(0, 3)).toEqual(["1.", "2.", "3."])
    root.remove()
  })

  it("writes the same paragraphs back with the marks in", () => {
    const { el, root } = open(numbered)
    const marked = serialize(root, el)
    root.remove()
    expect(marked).toEqual(roundTrip(el))
  })

  it("marks an older list and leaves room for its marker", () => {
    const list: TextParagraph[] = [
      { list: "number", runs: [{ text: "First" }] },
      { list: "number", runs: [{ text: "Second" }] },
      { list: "bullet", runs: [{ text: "Dot" }] },
    ]
    const { root, marks } = open(list)
    expect(marks()).toEqual(["1. ", "2. ", "• "])
    const first = root.children[0] as HTMLElement
    expect(first.style.paddingLeft).toBe("1.3em")
    expect(first.style.textIndent).toBe("-1.3em")
    root.remove()
  })
})
