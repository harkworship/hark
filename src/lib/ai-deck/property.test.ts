/**
 * Whatever the model sends back, valid or not, the Hark Builder makes a deck
 * that fits the slide and keeps to the slide limit. Random plans are made from
 * a seeded generator, so a failure repeats.
 */
import { describe, expect, it } from "vitest"
import type { SlideElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { buildFromBrief } from "./build-kit"
import { KIT_IDS } from "@/lib/kits"
import { BUILDER_ROLES, MAX_BUILDER_SLIDES, cleanBuilderPlan } from "./plan"

/** mulberry32: small, seeded, good enough to shuffle test data. */
function rng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type R = () => number
const pick = <T>(r: R, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
const chance = (r: R, p: number) => r() < p

const inside = (el: SlideElement) =>
  el.x >= -0.5 && el.y >= -0.5 && el.x + el.w <= SLIDE_W + 0.5 && el.y + el.h <= SLIDE_H + 0.5

describe("Hark Builder over random replies", () => {
  const text = (r: R) =>
    pick(r, ["", "Hope", "  Grace and Truth  ", "A *key* word", 4, null, "x ".repeat(60)])

  it("always builds a deck that fits the slide, within the slide limit", () => {
    for (let seed = 1; seed <= 120; seed++) {
      const r = rng(seed * 104729)
      const n = Math.floor(r() * 35)
      const slides = Array.from({ length: n }, () =>
        chance(r, 0.05)
          ? pick(r, [null, 5, "x"])
          : {
              role: chance(r, 0.9) ? pick(r, BUILDER_ROLES) : "gallery",
              title: text(r),
              sub: text(r),
              kicker: text(r),
              lyric: chance(r, 0.5) ? "line one\nline two" : text(r),
              reference: pick(r, ["", "John 3:16", "nonsense", 3]),
              what: text(r),
              when: text(r),
              where: text(r),
              picture: pick(r, ["", "Y1", "Y2", "Y9", 1]),
              notes: pick(r, ["", "say hi", null]),
            },
      )
      const asked = chance(r, 0.5) ? Math.floor(r() * 80) : undefined
      const plan = cleanBuilderPlan(
        { kit: chance(r, 0.9) ? pick(r, KIT_IDS) : "neon", series: text(r), slides },
        { pictures: ["Y1", "Y2"], slides: asked },
      )
      expect(plan.slides.length, `seed ${seed}`).toBeLessThanOrEqual(
        Math.min(MAX_BUILDER_SLIDES, Math.max(1, asked ?? MAX_BUILDER_SLIDES)),
      )
      const out = buildFromBrief(plan, {
        now: 1,
        newId: counter(),
        pictures: {
          Y1: { src: "media/y1y1y1y1y1y1y1y1.jpg" },
          Y2: { src: "media/y2y2y2y2y2y2y2y2.jpg" },
        },
      })
      // A long text can split a slide in two, so there are never fewer slides than planned.
      expect(out.slides.length, `seed ${seed}`).toBeGreaterThanOrEqual(plan.slides.length)
      const all = out.slides.flatMap((s) => s.elements)
      expect(all.every(inside), `seed ${seed}`).toBe(true)
      expect(
        // A blank slide holds only its background.
        out.slides.every((s) => s.background),
        `seed ${seed}`,
      ).toBe(true)
    }
  }, 20_000)
})

function counter() {
  let n = 0
  return () => `id${++n}`
}
