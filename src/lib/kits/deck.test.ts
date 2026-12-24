import { describe, expect, it } from "vitest"
import type { TextElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { KITS, KIT_IDS, framesOf } from "./index"
import {
  MAX_SAME_BACKGROUND,
  Rotation,
  bugLabel,
  candidatesFor,
  contentFor,
  kitMaster,
  kitSlide,
  newKitDeck,
  pictureSlide,
} from "./deck"
import { renderAll } from "./render"
import { fontMeter } from "@/test/font-meter"
import { SERMON_VERSES } from "@/test/sermon-verses"
import { READABLE_RATIO, contrastRatio, luminance, parseColour } from "../readability"

// Explanations from two real sermons, each one sentence or two under a heading.
const EXPLANATIONS: [string, string][] = [
  [
    "Responding to God's Call",
    "Each time we say yes to God's call, we allow His power and love to flow through us, making a difference in our lives and the lives of others.",
  ],
  [
    "Being a Light in the Dark",
    "Our ability to bring light and hope comes from allowing God's light to dwell within us. We are called to be a source of comfort, joy and guidance for those who are struggling.",
  ],
  [
    'We are given support to "Go": the role of prayer',
    "Prayer is a vital component of evangelism. Paul requested prayer for his evangelistic efforts.",
  ],
  [
    "Purity of Heart",
    "Living with sincerity and truth, reflecting God's nature in all actions and words.",
  ],
]

const texts = (els: { type: string }[]) => els.filter((e): e is TextElement => e.type === "text")

describe("contentFor", () => {
  it("sends the title to the lockup slot on a title frame, without key marks", () => {
    const frame = framesOf(KITS.linocut, "title")[0]
    const c = contentFor(frame, { title: "Jesus *the* Creator", sub: "Part one" })
    expect(c.lockup).toBe("Jesus the Creator")
  })

  it("drops words a frame has no slot for", () => {
    const frame = framesOf(KITS.linocut, "title")[0]
    expect(contentFor(frame, { lyric: "la la" })).toEqual({})
  })
})

describe("Rotation", () => {
  for (const id of KIT_IDS) {
    it(`never repeats a frame in a row and caps a background run in ${id}`, () => {
      const kit = KITS[id]
      const cands = candidatesFor(kit, "point", false)
      const rot = new Rotation()
      const picks = Array.from({ length: 24 }, () => rot.next(cands))
      for (let i = 1; i < picks.length; i++) {
        if (cands.length > 1) expect(picks[i]).not.toBe(picks[i - 1])
      }
      if (new Set(cands.map((f) => JSON.stringify(f.background))).size > 1) {
        let run = 1
        for (let i = 1; i < picks.length; i++) {
          run =
            JSON.stringify(picks[i].background) === JSON.stringify(picks[i - 1].background)
              ? run + 1
              : 1
          expect(run).toBeLessThanOrEqual(MAX_SAME_BACKGROUND)
        }
      }
    })
  }
})

describe("candidatesFor", () => {
  it("falls back to point for a statement when the kit has no statement frame", () => {
    for (const id of KIT_IDS) {
      expect(candidatesFor(KITS[id], "statement", false).length).toBeGreaterThan(0)
    }
  })
})

describe("kitSlide", () => {
  it("makes one slide for short words and more for words that cannot fit", () => {
    const one = kitSlide("linocut", "scripture", {
      verse: "For God so loved the world.",
      reference: "John 3:16",
    })
    expect(one).toHaveLength(1)
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ")
    const many = kitSlide("linocut", "scripture", { verse: long, reference: "John 3:16" })
    expect(many.length).toBeGreaterThan(1)
  })

  for (const id of KIT_IDS) {
    it(`keeps every ${id} title slide inside the slide`, () => {
      for (const t of ["Faith", "Jesus the Creator", "Unshakeable: Standing Firm in Hard Times"]) {
        for (const s of kitSlide(id, "title", { title: t, sub: "Sunday" })) {
          for (const e of s.elements) {
            expect(e.x).toBeGreaterThanOrEqual(-1)
            expect(e.x + e.w).toBeLessThanOrEqual(SLIDE_W + 1)
            expect(e.y + e.h).toBeLessThanOrEqual(SLIDE_H + 1)
          }
        }
      }
    })
  }
})

describe("bugLabel", () => {
  it("marks connectors as key words and leaves a title of connectors alone", () => {
    expect(bugLabel("Jesus the Creator")).toBe("Jesus *the* Creator")
    expect(bugLabel("Of The")).toBe("Of The")
  })
})

describe("pictureSlide", () => {
  it("fills the slide with the photo and sets the caption in the kit's type", () => {
    const s = pictureSlide("collage", "media/a.jpg", "The *garden*", {
      series: "Easter",
      natural: { w: 4000, h: 3000 },
    })
    const photo = s.elements.find((e) => e.type === "image")
    expect(photo).toMatchObject({
      src: "media/a.jpg",
      w: SLIDE_W,
      h: SLIDE_H,
      natural: { w: 4000, h: 3000 },
    })
    expect(texts(s.elements).some((t) => t.text.includes("garden"))).toBe(true)
  })

  it("shows a photo alone when there is no caption", () => {
    const s = pictureSlide("linocut", "media/a.jpg", "  ")
    expect(texts(s.elements).filter((t) => t.text.trim() === "")).toHaveLength(0)
  })

  it.each(KIT_IDS)("writes a %s caption in the ink of the kit's lines, clear on its band", (id) => {
    const s = pictureSlide(id, "media/a.jpg", "The garden")
    const caption = texts(s.elements).find((e) => e.name === "Caption")!
    const lines = KITS[id].frames
      .flatMap((f) => f.layers)
      .flatMap((l) => (l.type === "text" && l.slot === "line" ? [l.style.colour] : []))
    expect(lines).toContain(caption.color)
    const band = s.elements.find((e) => e.name === "Caption band")!
    const light = (colour: string) => luminance(...parseColour(colour))
    const paper = band.type === "shape" ? band.fill : ""
    expect(contrastRatio(light(caption.color), light(paper))).toBeGreaterThan(READABLE_RATIO)
    expect(band.zIndex).toBeLessThan(caption.zIndex)
    expect(caption.y).toBeGreaterThanOrEqual(band.y)
    expect(caption.y + caption.h).toBeLessThanOrEqual(SLIDE_H)
  })

  it("cuts a caption too long for its band at a word and keeps the whole of it in the notes", () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ")
    const s = pictureSlide("linocut", "media/a.jpg", long)
    const { text } = texts(s.elements).find((e) => e.name === "Caption")!
    expect(text.endsWith("…")).toBe(true)
    expect(long.startsWith(`${text.slice(0, -1)} `)).toBe(true)
    expect(s.notes).toEqual([long])
    expect(pictureSlide("linocut", "media/a.jpg", "The garden").notes).toBeUndefined()
  })

  it("puts the series name in the corner, on a tab over the photo", () => {
    const named = pictureSlide("linocut", "media/a.jpg", "", { series: "Easter" }).elements
    const [photo, tab, ...bug] = named
    expect([photo.name, tab.name]).toEqual(["Picture", "Corner bug tab"])
    expect(texts(bug).map((t) => t.text.toLowerCase())).toEqual(["easter"])
    for (const e of bug) {
      expect(e.zIndex).toBeGreaterThan(tab.zIndex)
      expect(e.x).toBeGreaterThanOrEqual(tab.x)
    }
    const [, wide, ...long] = pictureSlide("linocut", "media/a.jpg", "", {
      series: "Mountain Top Prayers",
      meter: fontMeter,
    }).elements
    const [label] = texts(long)
    const right =
      label.x +
      fontMeter(label.text, {
        family: label.fontFamily,
        weight: label.fontWeight,
        italic: !!label.italic,
        size: label.fontSize,
        letterSpacing: label.letterSpacing,
      })
    expect(wide.x + wide.w).toBeGreaterThan(right)
    const alone = pictureSlide("linocut", "media/a.jpg", "", { series: "  " }).elements
    expect(alone.map((e) => e.name)).toEqual(["Picture"])
  })
})

describe("newKitDeck", () => {
  for (const id of KIT_IDS) {
    it(`starts a ${id} deck with its title slide`, () => {
      const d = newKitDeck(id, "Jesus the Creator", { now: 5, deckId: "d1" })
      expect(d).toMatchObject({ id: "d1", title: "Jesus the Creator", createdAt: 5 })
      expect(d.slides.length).toBeGreaterThanOrEqual(1)
      expect(d.master).toEqual(kitMaster(KITS[id]))
    })
  }
})

describe("kitSlide with real font widths", () => {
  // Measured with the kits' own font files, so these wrap the way the app does.
  const forced = (f: unknown) => ({ next: () => f }) as unknown as Rotation

  for (const id of KIT_IDS) {
    it(`${id} keeps every sermon verse on one slide`, () => {
      const rotation = new Rotation()
      for (let turn = 0; turn < 4; turn++) {
        for (const [reference, verse] of SERMON_VERSES) {
          const made = kitSlide(
            id,
            "scripture",
            { verse, reference },
            { meter: fontMeter, rotation },
          )
          expect(made, `${reference}, turn ${turn}`).toHaveLength(1)
        }
      }
    })

    it(`${id} keeps a long explanation whole under its heading`, () => {
      const rotation = new Rotation()
      for (let turn = 0; turn < 4; turn++) {
        for (const [title, sub] of EXPLANATIONS) {
          const made = kitSlide(id, "point-sub", { title, sub }, { meter: fontMeter, rotation })
          expect(made, `${title}, turn ${turn}`).toHaveLength(1)
        }
      }
    })
  }

  it("needs the other frames: Linocut's narrow frames cut these on their own", () => {
    // Luke 15:9 came out as three slides in the operator's deck.
    const [reference, verse] = SERMON_VERSES.find(([r]) => r === "Luke 15:9")!
    const kit = KITS.linocut
    const narrow = framesOf(kit, "scripture").find((f) => f.id === "scripture.8")!
    expect(
      renderAll(kit, narrow, contentFor(narrow, { verse, reference }), { meter: fontMeter }),
    ).toHaveLength(3)
    expect(
      kitSlide(
        "linocut",
        "scripture",
        { verse, reference },
        { meter: fontMeter, rotation: forced(narrow) },
      ),
    ).toHaveLength(1)

    const [title, sub] = EXPLANATIONS[0]
    const tight = framesOf(kit, "point-sub")[0]
    expect(
      renderAll(kit, tight, contentFor(tight, { title, sub }), { meter: fontMeter }).length,
    ).toBeGreaterThan(1)
    expect(
      kitSlide(
        "linocut",
        "point-sub",
        { title, sub },
        { meter: fontMeter, rotation: forced(tight) },
      ),
    ).toHaveLength(1)
  })

  it("moves a heading the narrow frame would shrink to a frame that keeps it big", () => {
    // In the operator's Vessel deck this heading came out at 88 px between 128 px ones.
    const title = "Qualities of a vessel of honor"
    const sub =
      "To be a good vessel for Christ, one must embody certain qualities that reflect the character and purpose of Christ."
    const kit = KITS.linocut
    const narrow = framesOf(kit, "point-sub").find((f) => f.id === "point-sub")!
    const design = (f: typeof narrow) =>
      f.layers.find((l) => l.type === "text" && l.slot === "heading")!
    const heading = (els: { type: string }[]) => texts(els).find((e) => e.name === "heading")!
    const alone = renderAll(kit, narrow, contentFor(narrow, { title, sub }), { meter: fontMeter })
    const size = (d: ReturnType<typeof design>) => (d.type === "text" ? d.style.size : 0)
    expect(heading(alone[0].elements).fontSize / size(design(narrow))).toBeLessThan(0.8)

    const made = kitSlide(
      "linocut",
      "point-sub",
      { title, sub },
      { meter: fontMeter, rotation: forced(narrow) },
    )
    expect(made).toHaveLength(1)
    expect(heading(made[0].elements).fontSize).toBeGreaterThanOrEqual(0.8 * size(design(narrow)))
  })
})
