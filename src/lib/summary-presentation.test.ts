import { describe, expect, it } from "vitest"
import type { SlideMaster, TextElement } from "@/types"
import { summaryToPresentation } from "./summary-presentation"

const PRESENTATION_ID = "stable-deck-id"
const NOW = 1_700_000_000_000
const DATE_LABEL = "6/5/2026"
/** A point id for each paragraph. */
const idsFor = (paragraphs: string[]) => paragraphs.map((_, i) => `p${i}`)

function baseMaster(overrides: Partial<SlideMaster> = {}): SlideMaster {
  return {
    background: { type: "solid", color: "#101820", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
    ...overrides,
  }
}

function textOf(slide: { elements: { type: string }[] }): TextElement {
  const el = slide.elements.find((e) => e.type === "text")
  expect(el).toBeDefined()
  return el as TextElement
}

describe("summaryToPresentation", () => {
  it("builds one slide per paragraph, each carrying its paragraph text", () => {
    const paragraphs = ["First point.", "Second point.", "Third point."]
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      paragraphs,
      idsFor(paragraphs),
      baseMaster(),
      NOW,
      DATE_LABEL,
    )

    expect(deck.slides).toHaveLength(3)
    deck.slides.forEach((slide, i) => {
      const el = textOf(slide)
      expect(el.text).toBe(paragraphs[i])
      expect(slide.elements).toHaveLength(1)
    })
  })

  it("produces one empty-text slide when there are no paragraphs", () => {
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      [],
      idsFor([]),
      baseMaster(),
      NOW,
      DATE_LABEL,
    )
    expect(deck.slides).toHaveLength(1)
    expect(textOf(deck.slides[0]).text).toBe("")
  })

  it("gives each slide its point's id, so a point keeps its slide id when others go", () => {
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["a", "b"],
      ["p1", "p2"],
      baseMaster(),
      NOW,
      DATE_LABEL,
    )
    const again = summaryToPresentation(
      PRESENTATION_ID,
      ["b"],
      ["p2"],
      baseMaster(),
      NOW,
      DATE_LABEL,
    )
    expect(again.slides[0].id).toBe(deck.slides[1].id)
    expect(new Set(deck.slides.map((x) => x.id)).size).toBe(2)
  })

  it("uses the caller's stable presentation id", () => {
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["a"],
      idsFor(["a"]),
      baseMaster(),
      NOW,
      DATE_LABEL,
    )
    expect(deck.id).toBe(PRESENTATION_ID)
  })

  it("titles the deck with the date label", () => {
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["a"],
      idsFor(["a"]),
      baseMaster(),
      NOW,
      DATE_LABEL,
    )
    expect(deck.title).toContain(DATE_LABEL)
    expect(deck.title).toBe(`Sermon Summary · ${DATE_LABEL}`)
  })

  it("lets master.textDefaults override the base style while the paragraph text wins", () => {
    const master = baseMaster({
      textDefaults: { fontFamily: "Georgia, serif", color: "#ffcc00" },
    })
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["Hello"],
      idsFor(["Hello"]),
      master,
      NOW,
      DATE_LABEL,
    )
    const el = textOf(deck.slides[0])
    expect(el.fontFamily).toBe("Georgia, serif")
    expect(el.color).toBe("#ffcc00")
    expect(el.text).toBe("Hello")
  })

  it("does not let textDefaults.text clobber the paragraph text", () => {
    const master = baseMaster({
      textDefaults: { text: "DEFAULT" } as Partial<TextElement>,
    })
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["real paragraph"],
      idsFor(["real paragraph"]),
      master,
      NOW,
      DATE_LABEL,
    )
    expect(textOf(deck.slides[0]).text).toBe("real paragraph")
  })

  it("clones backgrounds so mutating a slide does not affect the master", () => {
    const master = baseMaster()
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["a", "b"],
      idsFor(["a", "b"]),
      master,
      NOW,
      DATE_LABEL,
    )
    expect(deck.slides[0].background).not.toBe(master.background)
    expect(deck.slides[0].background).not.toBe(deck.slides[1].background)
    deck.slides[0].background.color = "#ff0000"
    expect(master.background.color).toBe("#101820")
    expect(deck.slides[1].background.color).toBe("#101820")
  })

  it("clones the master and stamps timestamps", () => {
    const master = baseMaster()
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      ["a"],
      idsFor(["a"]),
      master,
      NOW,
      DATE_LABEL,
    )
    expect(deck.master).not.toBe(master)
    expect(deck.createdAt).toBe(NOW)
    expect(deck.updatedAt).toBe(NOW)
    expect(deck.size).toEqual({ w: 1920, h: 1080 })
  })
})
