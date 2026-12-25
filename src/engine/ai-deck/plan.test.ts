import { describe, expect, it } from "vitest"
import {
  DEFAULT_KIT,
  MAX_BUILDER_SLIDES,
  PlanError,
  cleanBuilderPlan,
  type BuilderOptions,
} from "./plan"

describe("cleanBuilderPlan", () => {
  const slideOf = (over: Record<string, unknown> = {}) => ({
    role: "point",
    title: "Grace",
    sub: "",
    kicker: "",
    lyric: "",
    reference: "",
    what: "",
    when: "",
    where: "",
    picture: "",
    notes: "",
    ...over,
  })
  const clean = (slides: unknown[], opts: Partial<BuilderOptions> = {}, kit?: unknown) =>
    cleanBuilderPlan({ kit, series: "", slides }, { pictures: [], ...opts })

  it("throws when there are no slides", () => {
    expect(() => cleanBuilderPlan({}, { pictures: [] })).toThrow(PlanError)
  })

  it("keeps good slides and trims text", () => {
    const plan = clean(
      [slideOf({ role: "title", title: "  Hope  ", sub: " Easter " })],
      {},
      "collage",
    )
    expect(plan.kit).toBe("collage")
    expect(plan.slides).toEqual([slideOf({ role: "title", title: "Hope", sub: "Easter" })])
    expect(plan.series).toBe("Hope")
  })

  it("uses the operator's kit over the model's, and the default for an unknown one", () => {
    expect(clean([slideOf()], { kit: "luminist" }, "collage").kit).toBe("luminist")
    expect(clean([slideOf()], { kit: "auto" }, "collage").kit).toBe("collage")
    expect(clean([slideOf()], {}, "neon").kit).toBe(DEFAULT_KIT)
  })

  it("turns an unknown role into a point slide", () => {
    expect(clean([slideOf({ role: "table" })]).slides[0].role).toBe("point")
  })

  it("drops words in fields the role does not show", () => {
    const [s] = clean([
      slideOf({ role: "statement", title: "Be still", sub: "x", kicker: "y" }),
    ]).slides
    expect(s).toMatchObject({ title: "Be still", sub: "", kicker: "" })
  })

  it("turns a heading with nothing under it, or only itself again, into a point slide", () => {
    const plan = clean([
      slideOf({ role: "point-sub", title: "The Reward" }),
      slideOf({ role: "point-sub", title: "The Reward", sub: "the reward " }),
      slideOf({ role: "point-sub", title: "Divine Favor", sub: "God honors the righteous." }),
    ])
    expect(plan.slides.map((s) => [s.role, s.sub])).toEqual([
      ["point", ""],
      ["point", ""],
      ["point-sub", "God honors the righteous."],
    ])
  })

  it("drops a picture id Hark didn't list, and a picture slide with no picture reads as a point", () => {
    const plan = clean(
      [
        slideOf({ role: "picture", picture: "Y9", title: "Look" }),
        slideOf({ role: "picture", picture: "Y2", title: "Sea" }),
        slideOf({ role: "point", picture: "Y1" }),
      ],
      { pictures: ["Y1", "Y2"] },
    )
    expect(plan.slides[0]).toMatchObject({ role: "point", picture: "", title: "Look" })
    expect(plan.slides[1]).toMatchObject({ role: "picture", picture: "Y2" })
    expect(plan.slides[2].picture).toBe("")
  })

  it("reads a song given as a title and lines, and an announcement with no event", () => {
    const plan = clean([
      slideOf({ role: "lyrics", title: "Amazing grace", sub: "how sweet the sound" }),
      slideOf({ role: "announcement", title: "Picnic", when: "Sunday" }),
      slideOf({ role: "announcement", title: "This week", what: "Choir practice" }),
    ])
    expect(plan.slides[0].lyric).toBe("Amazing grace\nhow sweet the sound")
    expect(plan.slides[1]).toMatchObject({ what: "Picnic", when: "Sunday" })
    // An event it was given stays.
    expect(plan.slides[2]).toMatchObject({ what: "Choir practice" })
  })

  it("drops empty slides, and a scripture slide with no reference", () => {
    const plan = clean([
      slideOf({ title: "" }),
      slideOf({ role: "scripture", reference: "John 3:16", title: "Love" }),
      slideOf({ role: "scripture", reference: "", title: "For God so loved the world" }),
      slideOf({ role: "blank", title: "" }),
    ])
    expect(plan.slides.map((s) => s.role)).toEqual(["scripture", "blank"])
    // Words beside the reference are cleared, since the Bible fills them.
    expect(plan.slides[0]).toMatchObject({ title: "", reference: "John 3:16" })
  })

  it("takes the series from the title slide when the model gives none", () => {
    expect(clean([slideOf({ role: "title", title: "Jesus the Creator" })]).series).toBe(
      "Jesus the Creator",
    )
    expect(
      cleanBuilderPlan({ series: " Hope ", slides: [slideOf()] }, { pictures: [] }).series,
    ).toBe("Hope")
  })

  it("stops at the number of slides asked for, and never goes past the cap", () => {
    const many = Array.from({ length: MAX_BUILDER_SLIDES + 20 }, (_, i) =>
      slideOf({ title: `S${i}` }),
    )
    expect(clean(many, { slides: 5 }).slides).toHaveLength(5)
    expect(clean(many).slides).toHaveLength(MAX_BUILDER_SLIDES)
    expect(clean(many, { slides: 99 }).slides).toHaveLength(MAX_BUILDER_SLIDES)
  })
})
