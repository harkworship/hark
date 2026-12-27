/**
 * Whatever the model sends back, valid or not, the new deck holds every piece
 * of the old one exactly once and nothing falls off the slide. Random plans are
 * made from a seeded generator, so a failure repeats.
 */
import { describe, expect, it } from "vitest"
import type { SlideElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { buildNewLook } from "./new-look"
import { extract, type Extracted } from "./extract"
import { BACKDROPS, FONTS, LAYOUTS, cleanPlan } from "./look-plan"
import { TEST_DECKS } from "./test-decks"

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

const SLOT_KEYS = ["title", "body", "second", "picture", "table", "chart", "notes"] as const

const junkHex = (r: R) =>
  pick(r, [
    "#000000",
    "#FFFFFF",
    "#777777",
    "#0E1A2B",
    "#F4F1EA",
    "#ff00ff",
    "#abc",
    "red",
    "",
    "#12",
    7,
    null,
    "#0E1A2B80",
  ])

const junkLook = (r: R) =>
  chance(r, 0.15)
    ? pick(r, [null, "dark", 4, [], {}])
    : {
        background: junkHex(r),
        surface: junkHex(r),
        text: junkHex(r),
        muted: junkHex(r),
        accent: junkHex(r),
        heading_font: chance(r, 0.8) ? pick(r, FONTS) : "Wingdings",
        body_font: chance(r, 0.8) ? pick(r, FONTS) : 12,
        backdrop: chance(r, 0.8) ? pick(r, BACKDROPS) : "video",
      }

/** A reply that ranges from a careful plan to nonsense. */
function junkReply(r: R, ex: Extracted) {
  const everyId = [...ex.pieces.map((p) => p.id), ...ex.notes.map((n) => n.id)]
  const n = Math.floor(r() * (everyId.length + 3))
  const slides: unknown[] = []
  for (let i = 0; i < n; i++) {
    if (chance(r, 0.05)) {
      slides.push(pick(r, [null, "slide", 3, [], undefined]))
      continue
    }
    const s: Record<string, unknown> = { layout: chance(r, 0.9) ? pick(r, LAYOUTS) : "carousel" }
    for (const key of SLOT_KEYS) {
      if (chance(r, 0.1)) {
        s[key] = pick(r, [undefined, null, "P1", 5, {}])
        continue
      }
      const list: unknown[] = []
      const count = chance(r, 0.5) ? 0 : Math.floor(r() * 4)
      for (let k = 0; k < count; k++) {
        list.push(chance(r, 0.1) ? pick(r, ["P99", "", "I0", 7, null]) : pick(r, everyId))
      }
      s[key] = list
    }
    slides.push(s)
  }
  return { look: junkLook(r), slides }
}

const inside = (el: SlideElement) =>
  el.x >= -0.5 && el.y >= -0.5 && el.x + el.w <= SLIDE_W + 0.5 && el.y + el.h <= SLIDE_H + 0.5

/** The words of every paragraph in the elements of the slides that aren't hidden copies. */
function countOf(slides: { hidden?: boolean; elements: SlideElement[]; notes?: string[] }[]) {
  const live = slides.filter((s) => !s.hidden)
  const els = live.flatMap((s) => s.elements)
  return {
    paragraphs: els.flatMap((e) =>
      e.type === "text" ? (e.paragraphs ?? []).map((p) => p.runs.map((x) => x.text).join("")) : [],
    ),
    pictures: els.filter((e) => e.type === "image" || e.type === "video").length,
    tables: els.filter((e) => e.type === "table").length,
    charts: els.filter((e) => e.type === "chart").length,
    notes: live.flatMap((s) => s.notes ?? []),
  }
}

describe.each(TEST_DECKS)("New look over the %s deck", (_, make) => {
  const source = make()
  const ex = extract(source)
  const before = JSON.stringify(source)

  it("holds every piece once for 300 random replies, valid or not, and fits the slide", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed * 7919)
      const { plan } = cleanPlan(junkReply(r, ex), ex)

      // The plan places every id exactly once. Carried titles are kept apart in `again`.
      const placed = plan.slides.flatMap((s) => [
        ...s.title,
        ...s.body,
        ...s.second,
        ...s.picture,
        ...s.table,
        ...s.chart,
        ...s.notes,
      ])
      expect(new Set(placed).size, `seed ${seed}`).toBe(placed.length)
      expect([...placed].sort(), `seed ${seed}`).toEqual(
        [...ex.pieces.map((p) => p.id), ...ex.notes.map((n) => n.id)].sort(),
      )

      // The deck shows every piece once.
      const out = buildNewLook(source, ex, plan, { now: 1, newId: counter() })
      const c = countOf(out.slides)
      // A carried title shows a second time on the slide that carries on.
      const text = (id: string) => {
        const p = ex.pieces.find((x) => x.id === id)
        return p?.kind === "paragraph" ? p.runs.map((x) => x.text).join("") : ""
      }
      const want = {
        paragraphs: [
          ...ex.pieces.filter((p) => p.kind === "paragraph").map((p) => text(p.id)),
          ...plan.slides.flatMap((s) => s.again).map(text),
        ],
        pictures: ex.pieces.filter((p) => p.kind === "picture").length,
        tables: ex.pieces.filter((p) => p.kind === "table").length,
        charts: ex.pieces.filter((p) => p.kind === "chart").length,
        notes: ex.notes.flatMap((n) => n.paragraphs),
      }
      expect([...c.paragraphs].sort(), `seed ${seed}`).toEqual([...want.paragraphs].sort())
      expect(c.pictures, `seed ${seed}`).toBe(want.pictures)
      expect(c.tables, `seed ${seed}`).toBe(want.tables)
      expect(c.charts, `seed ${seed}`).toBe(want.charts)
      expect([...c.notes].sort(), `seed ${seed}`).toEqual([...want.notes].sort())

      // Everything fits, ids are unique, hidden slides came along.
      const all = out.slides.flatMap((s) => s.elements)
      expect(all.every(inside), `seed ${seed}`).toBe(true)
      const ids = all.map((e) => e.id)
      expect(new Set(ids).size, `seed ${seed}`).toBe(ids.length)
      expect(
        out.slides.filter((s) => s.hidden),
        `seed ${seed}`,
      ).toHaveLength(ex.hidden.length)
      // Every slide has something on it.
      expect(
        out.slides.filter((s) => !s.hidden).every((s) => s.elements.length > 0),
        `seed ${seed}`,
      ).toBe(true)
    }
  })

  it("builds from an empty or broken plan too, by placing everything at the end", () => {
    for (const reply of [{ slides: [] }, { slides: [null, 1, "x"] }, { look: 3, slides: [{}] }]) {
      const { plan, leftover } = cleanPlan(reply, ex)
      expect(leftover).toBeGreaterThan(0)
      const out = buildNewLook(source, ex, plan, { now: 1, newId: counter() })
      expect(countOf(out.slides).paragraphs).toHaveLength(
        ex.pieces.filter((p) => p.kind === "paragraph").length,
      )
    }
  })

  it("never changes the source deck", () => {
    expect(JSON.stringify(source)).toBe(before)
  })
})

function counter() {
  let n = 0
  return () => `id${++n}`
}
