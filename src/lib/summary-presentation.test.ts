import { describe, expect, it } from "vitest"
import type { SlideMaster, TextElement } from "@/types"
import { charsThatFit, summaryToPresentation } from "./summary-presentation"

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

  it("puts the sermon's title in the deck name, or a plain name without one", () => {
    const named = summaryToPresentation(
      PRESENTATION_ID,
      ["a"],
      ["p1"],
      baseMaster(),
      NOW,
      DATE_LABEL,
      "  Grace alone  ",
    )
    const plain = summaryToPresentation(
      PRESENTATION_ID,
      ["a"],
      ["p1"],
      baseMaster(),
      NOW,
      DATE_LABEL,
    )
    expect(named.title).toBe("Grace alone · 6/5/2026")
    expect(plain.title).toBe("Sermon Summary · 6/5/2026")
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

describe("a long point on the room screen", () => {
  const sentence = (n: number) =>
    `Sentence ${n} says that grace comes before anything we do for it.`
  const deckOf = (paragraph: string) =>
    summaryToPresentation(PRESENTATION_ID, [paragraph], ["a"], baseMaster(), NOW, DATE_LABEL)

  it("fits one slide at 52 px when it is short", () => {
    const deck = deckOf(sentence(1))
    expect(deck.slides).toHaveLength(1)
    expect(textOf(deck.slides[0]!).fontSize).toBe(52)
  })

  it("splits at sentence breaks so no slide holds more than fits", () => {
    const long = Array.from({ length: 14 }, (_, i) => sentence(i + 1)).join(" ")
    const deck = deckOf(long)
    expect(deck.slides.length).toBeGreaterThan(1)
    for (const slide of deck.slides) {
      const t = textOf(slide)
      expect(t.text.length).toBeLessThanOrEqual(charsThatFit(52))
      expect(t.text).toMatch(/\.$/)
      expect(t.fontSize).toBe(52)
    }
    expect(deck.slides.map((s) => textOf(s).text).join(" ")).toBe(long)
    expect(new Set(deck.slides.map((s) => s.id)).size).toBe(deck.slides.length)
    expect(deck.slides[0]!.id).toBe(`${PRESENTATION_ID}-a`)
  })

  it("shrinks one long sentence, to 36 px at the smallest", () => {
    const words = Array.from({ length: 80 }, () => "grace").join(" ")
    const t = textOf(deckOf(words).slides[0]!)
    expect(words.length).toBeGreaterThan(charsThatFit(52))
    expect(t.fontSize).toBeLessThan(52)
    expect(t.fontSize).toBeGreaterThanOrEqual(36)
    expect(t.text.length).toBeLessThanOrEqual(charsThatFit(t.fontSize))
  })

  it("cuts a sentence that still does not fit at a word break with an ellipsis", () => {
    const words = Array.from({ length: 400 }, () => "grace").join(" ")
    const t = textOf(deckOf(words).slides[0]!)
    expect(t.fontSize).toBe(36)
    expect(t.text.endsWith("…")).toBe(true)
    expect(t.text.length).toBeLessThanOrEqual(charsThatFit(36))
    expect(t.text.slice(0, -1)).toMatch(/grace$/)
  })

  describe("with a theme font size", () => {
    const withSize = (fontSize: number | undefined, paragraph: string) =>
      summaryToPresentation(
        PRESENTATION_ID,
        [paragraph],
        ["a"],
        baseMaster({ textDefaults: fontSize === undefined ? {} : { fontSize } }),
        NOW,
        DATE_LABEL,
      )
    const sentences = Array.from({ length: 14 }, (_, i) => sentence(i + 1)).join(" ")

    it("splits for a theme size above 52 so no slide overflows", () => {
      const deck = withSize(90, sentences)
      expect(deck.slides.length).toBeGreaterThan(1)
      for (const slide of deck.slides) {
        const t = textOf(slide)
        expect(t.fontSize).toBeLessThanOrEqual(90)
        expect(t.text.length).toBeLessThanOrEqual(charsThatFit(t.fontSize))
      }
    })

    it("keeps a theme size below 52 instead of growing back to it", () => {
      const t = textOf(withSize(40, sentence(1)).slides[0]!)
      expect(t.fontSize).toBe(40)
      const words = Array.from({ length: 80 }, () => "grace").join(" ")
      const shrunk = textOf(withSize(40, words).slides[0]!)
      expect(shrunk.fontSize).toBeLessThanOrEqual(40)
      expect(shrunk.text.length).toBeLessThanOrEqual(charsThatFit(shrunk.fontSize))
    })

    it("uses 52 when the theme sets no size", () => {
      expect(textOf(withSize(undefined, sentence(1)).slides[0]!).fontSize).toBe(52)
    })
  })

  it("fits summary slides proportionally inside a square 1080×1080 projector", () => {
    const long = Array.from({ length: 10 }, (_, i) => sentence(i + 1)).join(" ")
    const deck = summaryToPresentation(
      PRESENTATION_ID,
      [long],
      ["a"],
      baseMaster(),
      NOW,
      DATE_LABEL,
      "",
      { w: 1080, h: 1080 },
    )
    expect(deck.size).toEqual({ w: 1080, h: 1080 })
    expect(deck.slides.length).toBeGreaterThan(1)
    for (const slide of deck.slides) {
      const t = textOf(slide)
      expect(t.x).toBeGreaterThan(0)
      expect(t.x + t.w).toBeLessThan(1080)
      expect(t.y + t.h).toBeLessThan(1080)
    }
  })
})
