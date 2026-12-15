import { describe, expect, it, vi } from "vitest"
import type { ImageElement, SlideElement, TextElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { KIT_IDS } from "@/lib/kits"
import { MODEL, buildFromBrief, buildFromBriefInSteps } from "./build-kit"
import { BUILDER_ROLES, cleanBuilderPlan, type BuilderPlan, type BuilderSlide } from "./plan"

const counter = () => {
  let n = 0
  return () => `id${++n}`
}
const opts = () => ({ now: 1_700_000_000_000, newId: counter() })
const inside = (el: SlideElement) =>
  el.x >= -1 && el.y >= -1 && el.x + el.w <= SLIDE_W + 1 && el.y + el.h <= SLIDE_H + 1

const slide = (over: Partial<BuilderSlide>): BuilderSlide => ({
  role: "point",
  title: "",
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
const texts = (els: SlideElement[]) => els.filter((e): e is TextElement => e.type === "text")
const words = (els: SlideElement[]) => texts(els).map((t) => t.text)

const plan = (kit: BuilderPlan["kit"] = "linocut"): BuilderPlan => ({
  kit,
  series: "Easter Sunday",
  slides: [
    slide({
      role: "title",
      title: "Easter Sunday",
      sub: "He is risen",
      notes: "Open with a greeting.",
    }),
    slide({ role: "point", kicker: "One", title: "Look" }),
    slide({ role: "picture", picture: "Y1", title: "The garden" }),
    slide({ role: "scripture", reference: "John 20:1" }),
    slide({ role: "closing", title: "Go in peace", sub: "Amen" }),
  ],
})

const PICS = { Y1: { src: "media/yyyyyyyyyyyyyyyy.jpg", natural: { w: 4000, h: 3000 } } }

describe("buildFromBriefInSteps", () => {
  it("builds the same deck, and gives the main thread back while it works", async () => {
    const whole = buildFromBrief(plan(), { ...opts(), pictures: PICS })
    // Every slide looks slow, so the build pauses between them.
    let t = 0
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (t += 20))
    const pause = vi.fn(() => Promise.resolve())
    try {
      const stepped = await buildFromBriefInSteps(plan(), { ...opts(), pictures: PICS }, pause)
      expect(stepped).toEqual(whole)
      expect(pause.mock.calls.length).toBeGreaterThanOrEqual(4)
    } finally {
      clock.mockRestore()
    }
  })

  it("stops at the next pause once it is told to", async () => {
    let t = 0
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (t += 20))
    let calls = 0
    try {
      const deck = await buildFromBriefInSteps(
        plan(),
        { ...opts(), pictures: PICS },
        () => Promise.resolve(),
        () => ++calls > 1,
      )
      expect(deck).toBeNull()
      expect(calls).toBe(2)
    } finally {
      clock.mockRestore()
    }
  })

  it("gives the main thread back between the verses of a long range", async () => {
    const range = Array.from({ length: 40 }, (_, n) => ({
      text: `Verse ${n + 1}`,
      reference: `Psalm 119:${n + 1}`,
    }))
    const long: BuilderPlan = {
      kit: "linocut",
      series: "",
      slides: [slide({ role: "scripture", reference: "Psalm 119:1-40" })],
    }
    let t = 0
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (t += 20))
    const pause = vi.fn(() => Promise.resolve())
    try {
      const deck = await buildFromBriefInSteps(
        long,
        { ...opts(), pictures: {}, verses: { 0: range } },
        pause,
      )
      expect(deck?.slides).toHaveLength(40)
      expect(pause.mock.calls.length).toBeGreaterThanOrEqual(40)
    } finally {
      clock.mockRestore()
    }
  })
})

describe("buildFromBrief", () => {
  it("builds one slide per planned slide, titled by the series, with notes on the first", () => {
    const out = buildFromBrief(plan(), { ...opts(), pictures: PICS })
    expect(out.title).toBe("Easter Sunday")
    expect(out.slides).toHaveLength(5)
    expect(out.origin).toEqual({ kind: "claude", model: MODEL, at: 1_700_000_000_000 })
    expect(out.slides[0].notes).toEqual(["Open with a greeting."])
    expect(out.slides.flatMap((s) => s.elements).every(inside)).toBe(true)
  })

  it("puts the operator's photo on a picture slide", () => {
    const out = buildFromBrief(plan(), { ...opts(), pictures: PICS })
    const img = out.slides[2].elements.find(
      (e): e is ImageElement => e.type === "image" && e.src === "media/yyyyyyyyyyyyyyyy.jpg",
    )
    expect(img).toMatchObject({ src: "media/yyyyyyyyyyyyyyyy.jpg", natural: { w: 4000, h: 3000 } })
  })

  it("fills both caption lines and keeps the full caption with the speaker notes", () => {
    const sub = "one two six ten red fox dog cat hat bee bat"
    const photo = slide({ role: "picture", picture: "Y1", sub, notes: "Look here." })
    const out = buildFromBrief(
      { kit: "collage", series: "", slides: [photo] },
      { ...opts(), pictures: PICS, meter: (text) => text.length * 100 },
    )
    const [made] = out.slides
    expect(words(made.elements)).toEqual(["one two six ten red fox dog cat…"])
    expect(made.notes).toEqual(["Look here.", sub])
  })

  it("shows only the reference on a scripture slide when the verse wasn't found", () => {
    const out = buildFromBrief(plan(), { ...opts(), pictures: PICS })
    expect(words(out.slides[3].elements).map((w) => w.toLowerCase())).toEqual(["john 20:1"])
  })

  it("shows the Bible's words and its own reference when the verse was found", () => {
    const out = buildFromBrief(plan(), {
      ...opts(),
      pictures: PICS,
      verses: { 3: [{ text: "Early on the first day of the week.", reference: "John 20:1" }] },
    })
    expect(words(out.slides[3].elements).join(" ")).toMatch(/early on the first day/i)
    expect(words(out.slides[3].elements).join(" ")).toMatch(/John 20:1/i)
  })

  it("makes one slide for each verse a reference gave", () => {
    const out = buildFromBrief(plan(), {
      ...opts(),
      pictures: PICS,
      verses: {
        3: [
          { text: "Verse one.", reference: "John 20:1" },
          { text: "Verse two.", reference: "John 20:2" },
          { text: "Verse three.", reference: "John 20:3" },
        ],
      },
    })
    expect(out.slides).toHaveLength(7)
  })

  it("treats a picture it has no file for as a point slide, and names a deck with no title New deck", () => {
    const out = buildFromBrief(
      {
        kit: "collage",
        series: "",
        slides: [slide({ role: "picture", picture: "Y7", title: "Garden" })],
      },
      { ...opts(), pictures: {} },
    )
    expect(out.title).toBe("New deck")
    expect(out.slides).toHaveLength(1)
    expect(
      out.slides[0].elements.some((e) => e.type === "image" && e.src.startsWith("media/")),
    ).toBe(false)
  })

  it.each(KIT_IDS)("keeps point numbers and announcement details as %s rotates frames", (kit) => {
    const slides = [
      slide({ kicker: "Point 1", title: "Listen" }),
      slide({ kicker: "Point 2", title: "Act" }),
      slide({
        role: "announcement",
        kicker: "Youth",
        what: "Picnic",
        when: "Sunday",
        where: "Park",
      }),
    ]
    const out = buildFromBrief({ kit, slides, series: "Hope" }, { ...opts(), pictures: {} })
    const labels = out.slides.map((s) => words(s.elements).join(" ").toLowerCase())
    expect(labels[0]).toContain("point 1")
    expect(labels[1]).toContain("point 2")
    for (const word of ["youth", "picnic", "sunday", "park"]) expect(labels[2]).toContain(word)
  })

  it.each(KIT_IDS)("builds every role in the %s kit, inside the slide", (kit) => {
    const slides = BUILDER_ROLES.map((role) => ({
      role,
      title: "Grace and Truth",
      sub: "Sub line",
      kicker: "Part one",
      lyric: "Amazing grace\nHow sweet the sound",
      reference: "John 3:16",
      what: "Picnic",
      when: "Sunday",
      where: "The park",
      picture: "Y1",
      notes: "",
    }))
    const clean = cleanBuilderPlan({ kit, series: "Grace", slides }, { pictures: ["Y1"] })
    const out = buildFromBrief(clean, { ...opts(), pictures: PICS })
    expect(out.slides.length).toBeGreaterThanOrEqual(clean.slides.length)
    expect(out.slides.flatMap((s) => s.elements).every(inside)).toBe(true)
  })
})
