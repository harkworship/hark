import { describe, expect, it } from "vitest"
import { extract, type Extracted } from "./extract"
import { PlanError } from "./plan"
import {
  DEFAULT_LOOK,
  cleanLook,
  cleanPlan,
  parseHex,
  ratio,
  type Look,
  type Plan,
} from "./look-plan"
import { numbersDeck, photoDeck, sermonDeck } from "./test-decks"

/** How readable the look's text is on the background and the surface, the lower of the two. */
const textContrast = (look: Look) =>
  Math.min(...[look.background, look.surface].map((c) => ratio(parseHex(look.text)!, parseHex(c)!)))

const GOOD_LOOK = {
  background: "#0E1A2B",
  surface: "#16263D",
  text: "#F4F1EA",
  muted: "#A9B4C2",
  accent: "#E8B04B",
  heading_font: "Inter",
  body_font: "Source Serif",
  backdrop: "solid",
}

/** Every id the plan places, notes included. */
const placed = (p: Plan) =>
  p.slides.flatMap((s) => [
    ...s.title,
    ...s.body,
    ...s.second,
    ...s.picture,
    ...s.table,
    ...s.chart,
    ...s.notes,
  ])

const everyId = (ex: Extracted) =>
  [...ex.pieces.map((p) => p.id), ...ex.notes.map((n) => n.id)].sort()

describe("cleanLook", () => {
  it("keeps a good look as it is, with the colours upper-cased", () => {
    const look = cleanLook({ ...GOOD_LOOK, background: "#0e1a2b" })
    expect(look).toMatchObject({
      background: "#0E1A2B",
      text: "#F4F1EA",
      headingFont: "Inter",
      bodyFont: "Source Serif",
      backdrop: "solid",
    })
  })

  it("falls back to the default look when a colour isn't a hex", () => {
    expect(cleanLook({ ...GOOD_LOOK, accent: "teal" })).toEqual(DEFAULT_LOOK)
    expect(cleanLook({ ...GOOD_LOOK, text: "#12345678" })).toEqual(DEFAULT_LOOK)
    expect(cleanLook(null)).toEqual(DEFAULT_LOOK)
    expect(cleanLook("dark and warm")).toEqual(DEFAULT_LOOK)
  })

  it("replaces a font or backdrop it doesn't know", () => {
    const look = cleanLook({ ...GOOD_LOOK, heading_font: "Comic Sans", backdrop: "video" })
    expect(look.headingFont).toBe(DEFAULT_LOOK.headingFont)
    expect(look.backdrop).toBe(DEFAULT_LOOK.backdrop)
  })

  it("fixes text that can't be read on the background", () => {
    const look = cleanLook({ ...GOOD_LOOK, text: "#1A2A3F" })
    expect(textContrast(look)).toBeGreaterThanOrEqual(4.5)
    expect(look.text).not.toBe("#1A2A3F")
  })

  it("fixes text that is too faint on a light background", () => {
    const look = cleanLook({
      ...GOOD_LOOK,
      background: "#FFFFFF",
      surface: "#F2F2F2",
      text: "#DDDDDD",
      muted: "#EEEEEE",
      accent: "#FAFAFA",
    })
    expect(textContrast(look)).toBeGreaterThanOrEqual(4.5)
  })

  it("survives a mid-grey surface that neither black nor white can read on", () => {
    const look = cleanLook({
      ...GOOD_LOOK,
      background: "#FFFFFF",
      surface: "#777777",
      text: "#888888",
    })
    expect(textContrast(look)).toBeGreaterThanOrEqual(4.5)
  })
})

describe("cleanPlan: New look", () => {
  const ex = extract(sermonDeck())

  it("throws when the reply has no slide list", () => {
    expect(() => cleanPlan(null, ex)).toThrow(PlanError)
    expect(() => cleanPlan({ look: GOOD_LOOK }, ex)).toThrow(PlanError)
    expect(() => cleanPlan("hello", ex)).toThrow(PlanError)
  })

  it("keeps a good plan as it was, in the same order", () => {
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "title",
          title: ["P1"],
          body: ["P2"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: ["N1"],
        },
        {
          layout: "bullets",
          title: ["P3"],
          body: ["P4", "P5", "P6", "P7"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        {
          layout: "verse",
          title: [],
          body: ["P9"],
          second: ["P8"],
          picture: [],
          table: [],
          chart: [],
          notes: ["N2"],
        },
        {
          layout: "bullets",
          title: ["P10"],
          body: ["P11", "P12", "P13"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan, leftover } = cleanPlan(reply, ex)
    expect(leftover).toBe(0)
    expect(plan.slides.map((s) => s.layout)).toEqual(["title", "bullets", "verse", "bullets"])
    expect(plan.slides[0]).toMatchObject({ title: ["P1"], body: ["P2"], notes: ["N1"] })
    expect(plan.slides[2].second).toEqual(["P8"])
    expect(placed(plan).sort()).toEqual(everyId(ex))
  })

  it("drops ids that don't exist and ids used twice", () => {
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "bullets",
          title: ["P1", "P99"],
          body: ["P2", "P2"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        {
          layout: "bullets",
          title: ["P1"],
          body: ["P3"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, ex)
    const all = placed(plan)
    expect(all.filter((id) => id === "P1")).toHaveLength(1)
    expect(all.filter((id) => id === "P2")).toHaveLength(1)
    expect(all).not.toContain("P99")
    expect(all.sort()).toEqual(everyId(ex))
  })

  it("routes an id to the slot for its kind when the model puts it in the wrong one", () => {
    const pics = extract(photoDeck())
    const reply = {
      look: GOOD_LOOK,
      slides: [
        // A picture in body, a paragraph in picture.
        {
          layout: "picture-left",
          title: [],
          body: ["I2"],
          second: [],
          picture: ["P2"],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, pics)
    const s = plan.slides[0]
    expect(s.picture).toEqual(["I2"])
    expect(s.body).toContain("P2")
  })

  it("turns a picture layout with no picture into bullets", () => {
    const pics = extract(photoDeck())
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "full-picture",
          title: [],
          body: ["P1"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, pics)
    expect(plan.slides[0].layout).toBe("bullets")
    expect(plan.slides[0].body).toEqual(["P1"])
  })

  it("turns a table or chart layout with nothing in it into bullets", () => {
    const nums = extract(numbersDeck())
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "table",
          title: ["P2"],
          body: [],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        {
          layout: "chart",
          title: ["P3"],
          body: [],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, nums)
    const titled = (id: string) => plan.slides.find((s) => s.title.includes(id))
    expect(titled("P2")?.layout).toBe("bullets")
    expect(titled("P3")?.layout).toBe("bullets")
  })

  it("gives a second table or picture a slide of its own", () => {
    const nums = extract(numbersDeck())
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "table",
          title: ["P2"],
          body: [],
          second: [],
          picture: [],
          table: ["T1", "T2"],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, nums)
    expect(plan.slides[0]).toMatchObject({ layout: "table", table: ["T1"] })
    expect(plan.slides.some((s) => s.layout === "table" && s.table[0] === "T2")).toBe(true)
  })

  it("puts a table's stray paragraphs on a text slide after it", () => {
    const nums = extract(numbersDeck())
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "table",
          title: ["P2"],
          body: ["P4"],
          second: [],
          picture: [],
          table: ["T1"],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, nums)
    expect(plan.slides[0]).toMatchObject({
      layout: "table",
      title: ["P2"],
      body: [],
      table: ["T1"],
    })
    expect(plan.slides[1]).toMatchObject({ layout: "bullets", body: ["P4"] })
  })

  it("folds paragraphs into the slots a layout has", () => {
    const reply = {
      look: GOOD_LOOK,
      slides: [
        // A statement has only body. A section with body text becomes a title slide.
        {
          layout: "statement",
          title: ["P1"],
          body: ["P2"],
          second: ["P3"],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        {
          layout: "section",
          title: ["P4"],
          body: ["P5"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, ex)
    expect(plan.slides[0]).toMatchObject({
      layout: "statement",
      title: [],
      body: ["P1", "P2", "P3"],
      second: [],
    })
    expect(plan.slides[1].layout).toBe("title")
  })

  it("drops empty slides and invents no layout for an unknown one", () => {
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "bullets",
          title: [],
          body: [],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        {
          layout: "carousel",
          title: ["P1"],
          body: [],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        null,
        "oops",
      ],
    }
    const { plan } = cleanPlan(reply, ex)
    expect(plan.slides[0].layout).toBe("bullets")
    expect(plan.slides[0].title).toEqual(["P1"])
    expect(plan.slides.every((s) => s.title.length + s.body.length + s.second.length > 0)).toBe(
      true,
    )
  })

  it("puts pieces the model left out beside their neighbour, or at the end, and counts them", () => {
    const reply = {
      look: GOOD_LOOK,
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
      ],
    }
    const { plan, leftover } = cleanPlan(reply, ex)
    expect(leftover).toBe(ex.pieces.length - 1)
    expect(placed(plan).sort()).toEqual(everyId(ex))
    // P2 shared a source slide with P1, so it joins P1's slide as the subtitle.
    expect(plan.slides[0]).toMatchObject({ title: ["P1"], body: ["P2"] })
    // The rest had no placed neighbour. They keep source order, no more than six to a slide.
    const tail = plan.slides.slice(1)
    expect(tail.every((s) => s.body.length <= 6)).toBe(true)
    expect(tail.flatMap((s) => s.body)).toEqual(
      ex.pieces.filter((p) => p.slide > 1).map((p) => p.id),
    )
  })

  it("puts a label the model left out after its title, and a footer after the last line", () => {
    // Source slide 2 reads: title, then four body lines.
    const two = ex.pieces.filter((p) => p.slide === 2).map((p) => p.id)
    const [title, label, a, b, footer] = two
    const slide = (layout: string, t: string[], body: string[]) => ({
      layout,
      title: t,
      body,
      second: [],
      picture: [],
      table: [],
      chart: [],
      notes: [],
    })
    const rest = ex.pieces.filter((p) => p.slide !== 2).map((p) => p.id)
    const { plan } = cleanPlan(
      {
        look: GOOD_LOOK,
        slides: [slide("bullets", [title], [a, b]), slide("bullets", [], rest)],
      },
      ex,
    )
    expect(plan.slides[0]).toMatchObject({ title: [title], body: [label, a, b, footer] })
  })

  it("gives a left-out line its own slide straight after a layout with no room for it", () => {
    const two = ex.pieces.filter((p) => p.slide === 2).map((p) => p.id)
    const rest = ex.pieces.filter((p) => p.slide !== 2).map((p) => p.id)
    const { plan } = cleanPlan(
      {
        look: GOOD_LOOK,
        slides: [
          {
            layout: "statement",
            title: [],
            body: [two[1]],
            second: [],
            picture: [],
            table: [],
            chart: [],
            notes: [],
          },
          {
            layout: "bullets",
            title: [],
            body: rest,
            second: [],
            picture: [],
            table: [],
            chart: [],
            notes: [],
          },
        ],
      },
      ex,
    )
    expect(plan.slides[0]).toMatchObject({ layout: "statement", body: [two[1]] })
    expect(plan.slides[1]).toMatchObject({ layout: "bullets" })
    expect(plan.slides[1].body).toEqual(two.filter((id) => id !== two[1]))
  })

  it("gives a leftover picture, table or chart a slide of its own", () => {
    const pics = extract(photoDeck())
    const { plan } = cleanPlan(
      { look: GOOD_LOOK, slides: [{ layout: "bullets", title: ["P1"] }] },
      pics,
    )
    const full = plan.slides.filter((s) => s.layout === "full-picture")
    expect(full.length).toBe(pics.pieces.filter((p) => p.kind === "picture").length)
    const nums = extract(numbersDeck())
    const n = cleanPlan(
      { look: GOOD_LOOK, slides: [{ layout: "bullets", title: ["P1"] }] },
      nums,
    ).plan
    expect(n.slides.filter((s) => s.layout === "table")).toHaveLength(2)
    expect(n.slides.filter((s) => s.layout === "chart")).toHaveLength(1)
  })

  it("reattaches notes the model dropped to the slide of the same source slide", () => {
    // P1 and P2 are on source slide 1 with N1. The reply leaves out every note.
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "title",
          title: ["P1"],
          body: ["P2"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
        {
          layout: "bullets",
          title: ["P3"],
          body: ["P4", "P5", "P6", "P7"],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    }
    const { plan } = cleanPlan(reply, ex)
    const holder = (id: string) => plan.slides.findIndex((s) => s.notes.includes(id))
    expect(holder("N1")).toBe(0)
    expect(holder("N2")).toBeGreaterThanOrEqual(0)
    const verseSlide = plan.slides.findIndex((s) => [...s.body, ...s.second].includes("P8"))
    expect(holder("N2")).toBe(verseSlide)
  })

  it("keeps a note where the model put it, and never twice", () => {
    const reply = {
      look: GOOD_LOOK,
      slides: [
        {
          layout: "title",
          title: ["P1"],
          body: [],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: ["N2", "N2"],
        },
        {
          layout: "bullets",
          title: ["P3"],
          body: [],
          second: [],
          picture: [],
          table: [],
          chart: [],
          notes: ["N2"],
        },
      ],
    }
    const { plan } = cleanPlan(reply, ex)
    expect(placed(plan).filter((id) => id === "N2")).toHaveLength(1)
    expect(plan.slides[0].notes).toContain("N2")
  })

  it("keeps a title slide's picture whatever the backdrop", () => {
    const pics = extract(photoDeck())
    const reply = (backdrop: string) => ({
      look: { ...GOOD_LOOK, backdrop },
      slides: [
        {
          layout: "title",
          title: ["P2"],
          body: [],
          second: [],
          picture: ["I1"],
          table: [],
          chart: [],
          notes: [],
        },
      ],
    })
    for (const backdrop of ["photo", "solid"]) {
      const plan = cleanPlan(reply(backdrop), pics).plan
      expect(plan.slides[0]).toMatchObject({ layout: "title", title: ["P2"], picture: ["I1"] })
      expect(placed(plan).filter((id) => id === "I1")).toHaveLength(1)
    }
  })

  it("shows a title again on the slide that carries on from it, without counting it twice", () => {
    const ex = extract(sermonDeck())
    const title = ex.pieces.find((p) => p.kind === "paragraph" && p.role === "title")!.id
    const body = ex.pieces
      .filter((p) => p.kind === "paragraph" && p.role === "body")
      .map((p) => p.id)
    const slide = (layout: string, t: string[], b: string[]) => ({
      layout,
      title: t,
      body: b,
      second: [],
      picture: [],
      table: [],
      chart: [],
      notes: [],
    })
    const { plan } = cleanPlan(
      {
        look: GOOD_LOOK,
        slides: [
          slide("bullets", [title], body.slice(0, 1)),
          slide("bullets", [title], body.slice(1, 2)),
          // Two slides on, it is a plain repeat and drops.
          slide("statement", [], body.slice(2, 3)),
          slide("bullets", [title], body.slice(3, 4)),
        ],
      },
      ex,
    )
    expect(plan.slides[0]).toMatchObject({ title: [title], again: [] })
    expect(plan.slides[1]).toMatchObject({ title: [], again: [title] })
    expect(plan.slides[3]).toMatchObject({ title: [], again: [] })
    expect(placed(plan).filter((id) => id === title)).toHaveLength(1)
  })

  it("drops a carried title on a layout with no title", () => {
    const ex = extract(sermonDeck())
    const title = ex.pieces.find((p) => p.kind === "paragraph" && p.role === "title")!.id
    const body = ex.pieces
      .filter((p) => p.kind === "paragraph" && p.role === "body")
      .map((p) => p.id)
    const { plan } = cleanPlan(
      {
        look: GOOD_LOOK,
        slides: [
          {
            layout: "bullets",
            title: [title],
            body: body.slice(0, 1),
            second: [],
            picture: [],
            table: [],
            chart: [],
            notes: [],
          },
          {
            layout: "statement",
            title: [title],
            body: body.slice(1, 2),
            second: [],
            picture: [],
            table: [],
            chart: [],
            notes: [],
          },
        ],
      },
      ex,
    )
    expect(plan.slides[1]).toMatchObject({ layout: "statement", again: [] })
  })
})
