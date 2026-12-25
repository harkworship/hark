import { describe, expect, it } from "vitest"
import type { TextElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { KITS, KIT_IDS, frameById } from "./index"
import { sampleService } from "./sample-service"
import { FLOORS } from "./fit"
import { renderAll, renderFrame } from "./render"

const texts = (els: { type: string }[]) => els.filter((e): e is TextElement => e.type === "text")

describe("a frame's background", () => {
  const words = { title: "Grace", verse: "Jesus wept.", reference: "John 11:35", sub: "One" }
  const drawn = KIT_IDS.flatMap((id) =>
    KITS[id].frames.map((frame) => ({ id, frame, made: renderFrame(KITS[id], frame, words) })),
  )

  it("mirrors the art behind the words on a frame that turns it round", () => {
    const turned = drawn.filter(({ frame: f }) => f.background.kind === "art" && f.background.flipX)
    expect(turned.length).toBeGreaterThan(0)
    for (const { id, frame, made } of turned) {
      const pictures = made.elements.filter((e) => e.name === "Background")
      expect(pictures, `${id} ${frame.id}`).toHaveLength(1)
      const [art] = pictures
      expect(art).toMatchObject({ type: "image", x: 0, y: 0, w: SLIDE_W, h: SLIDE_H, flipX: true })
      for (const e of made.elements) if (e !== art) expect(e.zIndex).toBeGreaterThan(art.zIndex)
      // The colour under it, in case the art can't load.
      expect(made.background).toMatchObject({ type: "solid" })
    }
  })

  it("puts art drawn as it is straight on the slide", () => {
    const plain = drawn.filter(({ frame: f }) => f.background.kind === "art" && !f.background.flipX)
    expect(plain.length).toBeGreaterThan(0)
    for (const { id, frame, made } of plain) {
      expect(made.background.type, `${id} ${frame.id}`).toBe("image")
      expect(made.elements.some((e) => e.name === "Background")).toBe(false)
    }
  })

  it("leaves a lower third clear, for the camera behind it", () => {
    const clear = drawn.filter(({ frame: f }) => f.background.kind === "none")
    expect(clear.length).toBeGreaterThan(0)
    for (const { made } of clear) expect(made.background.type).toBe("none")
  })
})

describe("renderFrame", () => {
  for (const id of KIT_IDS) {
    it(`renders the ${id} sample service`, () => {
      const kit = KITS[id]
      for (const s of sampleService(id)) {
        const frame = frameById(kit, s.frame)!
        const r = renderFrame(kit, frame, s.slots)
        expect(r.elements.length, `${s.n} ${s.frame}`).toBeGreaterThan(0)
        for (const t of texts(r.elements)) {
          expect(t.x).toBeGreaterThanOrEqual(-1)
          expect(t.x + t.w).toBeLessThanOrEqual(1921)
          expect(t.y + t.h).toBeLessThanOrEqual(1081)
        }
      }
    })
  }

  it("leaves the line along the edge of a third where it was drawn", () => {
    for (const id of KIT_IDS) {
      for (const frame of KITS[id].frames) {
        const edges = frame.layers
          .filter((l) => l.type === "shape")
          .filter((l) => l.box.w === SLIDE_W || l.box.h === SLIDE_H)
        const { elements } = renderFrame(KITS[id], frame, {
          verse: "Jesus wept.",
          reference: "John 11:35",
          lyric: "Holy, holy, holy",
        })
        for (const { name, box } of edges)
          expect(
            elements.find((e) => e.name === name),
            `${id} ${frame.id} ${name}`,
          ).toMatchObject(box)
      }
    }
  })

  it("starts words with room to grow where the design starts them", () => {
    let seen = 0
    for (const id of KIT_IDS) {
      for (const frame of KITS[id].frames) {
        for (const l of frame.layers) {
          if (l.type !== "text" || !l.tight || l.style.align !== "left") continue
          if (l.slot === null || l.slot === "lockup") continue
          const { elements } = renderFrame(KITS[id], frame, { [l.slot]: "Sunday morning" })
          const el = texts(elements).find((e) => e.name === l.slot)!
          expect(el.x, `${id} ${frame.id} ${l.slot}`).toBeCloseTo(l.box.x, 0)
          expect(el.w).toBeGreaterThanOrEqual(l.box.w)
          expect(el.x + el.w).toBeLessThan(SLIDE_W)
          seen++
        }
      }
    }
    expect(seen).toBeGreaterThan(0)
  })

  it("keeps key words as styled runs", () => {
    const kit = KITS.linocut
    const frame = frameById(kit, "statement")!
    const r = renderFrame(kit, frame, { title: "Grace is *free*" })
    const t = texts(r.elements).find((e) => e.name === "title")!
    expect(t.text).toBe(
      frame.layers.some((l) => l.type === "text" && l.style.upper)
        ? "GRACE IS FREE"
        : "Grace is free",
    )
    expect(t.paragraphs![0].runs.length).toBeGreaterThan(1)
  })

  it("shrinks to the floor and then splits at a natural break", () => {
    const kit = KITS.linocut
    const frame = kit.frames.find((f) => f.role === "scripture")!
    const verse =
      "For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life; for God sent not his Son into the world to condemn the world, but that the world through him might be saved; he that believeth on him is not condemned, but he that believeth not is condemned already."
    const all = renderAll(kit, frame, { verse, reference: "John 3:16" })
    expect(all.length).toBeGreaterThan(1)
    for (const r of all) {
      expect(r.sizes.verse).toBeGreaterThanOrEqual(FLOORS.verse)
      const ref = texts(r.elements).find((e) => e.name === "reference")
      expect(ref?.text.toLowerCase()).toContain("john 3:16")
    }
    const joined = all.map((r) => texts(r.elements).find((e) => e.name === "verse")!.text).join(" ")
    expect(joined.replace(/\s+/g, " ").toLowerCase()).toBe(verse.toLowerCase())
  })

  it("draws the lockup on title frames without overlapping subtitle or reference", () => {
    const overlap = (a: TextElement, b: TextElement) =>
      a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1
    for (const id of KIT_IDS) {
      const kit = KITS[id]
      const frame = kit.frames.find((f) => f.role === "title")!
      for (const sample of [
        { lockup: "Fruit of the Spirit", sub: "A SERIES", reference: "Galatians 5:22–23" },
        { lockup: "Hope in All Things", sub: "A Sunday sermon on Hope", reference: "Romans 8:28" },
        { lockup: "The Lantern on the Path", sub: "Sunday morning", reference: "Psalm 119:105" },
      ]) {
        const r = renderFrame(kit, frame, sample)
        const all = texts(r.elements)
        const lockup = all.filter(
          (e) => e.name === "Series title" || e.name === "Series title connector",
        )
        const meta = all.filter((e) => e.name === "sub" || e.name === "reference")
        expect(lockup.length, `${id} ${sample.lockup}`).toBeGreaterThan(0)
        expect(r.sizes.lockup).toBeGreaterThan(0)
        for (const l of lockup) {
          for (const m of meta) {
            expect(overlap(l, m), `${id} "${sample.lockup}": "${l.text}" vs "${m.text}"`).toBe(
              false,
            )
          }
        }
        if (meta.length === 2) {
          expect(overlap(meta[0], meta[1]), `${id} sub vs reference`).toBe(false)
        }
      }
    }
  })
})
