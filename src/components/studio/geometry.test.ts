import { describe, expect, it } from "vitest"
import {
  aabb,
  align,
  bounds,
  distanceChips,
  distribute,
  marqueeHits,
  normalizeDeg,
  pointerAngle,
  rectFromPoints,
  resizeBox,
  rotateTo,
  snapMove,
} from "./geometry"

const SLIDE = { w: 1920, h: 1080 }

describe("snapMove", () => {
  it("snaps a box's centre to the slide centre within the threshold", () => {
    const r = snapMove({ x: 857, y: 100, w: 200, h: 100 }, [], SLIDE, 6)
    expect(r.dx).toBe(3)
    expect(r.guides).toContainEqual(expect.objectContaining({ axis: "x", at: 960 }))
  })

  it("snaps to visible safe edges without measuring them as neighbouring elements", () => {
    const box = { x: 100, y: 50, w: 300, h: 200 }
    expect(snapMove(box, [], SLIDE, 6)).toMatchObject({ dx: 0, dy: 0 })
    const snap = snapMove(box, [], SLIDE, 6, { edgeGuide: true })
    expect(snap).toMatchObject({ dx: -4, dy: 4 })
    expect(snap.chips.map((c) => c.value)).toEqual([96, 1524, 54, 826])
    const held = snapMove(box, [], SLIDE, 6, { edgeGuide: true, hold: "y" })
    expect(held.dy).toBe(0)
    expect(held.guides.every((g) => g.axis === "x")).toBe(true)
    expect(held.chips.map((c) => c.value)).toEqual([96, 1524, 50, 830])
  })

  it("leaves a box alone outside the threshold", () => {
    const r = snapMove({ x: 500, y: 400, w: 200, h: 100 }, [], SLIDE, 6)
    expect(r).toMatchObject({ dx: 0, dy: 0, guides: [] })
  })

  it("snaps edges to a neighbour's edges and draws the guide across both", () => {
    const other = { x: 1000, y: 600, w: 300, h: 200 }
    const r = snapMove({ x: 1004, y: 200, w: 100, h: 100 }, [other], SLIDE, 6)
    expect(r.dx).toBe(-4)
    const guide = r.guides.find((g) => g.axis === "x" && g.at === 1000)!
    // From the top of the moving box to the bottom of the neighbour.
    expect(guide.from).toBe(200)
    expect(guide.to).toBe(800)
  })

  it("picks the nearest stop when several are in reach", () => {
    const other = { x: 300, y: 0, w: 100, h: 10 }
    // Left edge is 2 past the other's left, right edge is 3 short of its centre.
    const r = snapMove({ x: 302, y: 500, w: 45, h: 10 }, [other], SLIDE, 6)
    expect(r.dx).toBe(-2)
  })
})

describe("distanceChips", () => {
  it("measures gaps to the nearest neighbour and to the slide edges", () => {
    const moving = { x: 400, y: 400, w: 100, h: 100 }
    const left = { x: 100, y: 420, w: 200, h: 50 }
    const chips = distanceChips(moving, [left], SLIDE)
    expect(chips).toContainEqual(
      expect.objectContaining({ axis: "x", from: 300, to: 400, value: 100 }),
    )
    expect(chips).toContainEqual(expect.objectContaining({ axis: "x", from: 500, to: 1920 }))
    expect(chips).toContainEqual(expect.objectContaining({ axis: "y", from: 0, to: 400 }))
    expect(chips).toContainEqual(expect.objectContaining({ axis: "y", from: 500, to: 1080 }))
    // Each number sits level with the middle of the box being moved.
    expect(chips.map((c) => c.cross)).toEqual([450, 450, 450, 450])
  })

  it("ignores neighbours that do not overlap on the other axis", () => {
    const moving = { x: 400, y: 400, w: 100, h: 100 }
    const far = { x: 100, y: 800, w: 200, h: 50 }
    const chips = distanceChips(moving, [far], SLIDE)
    expect(chips.find((c) => c.axis === "x" && c.to === 400)?.from).toBe(0)
  })

  it("measures up and down to neighbours that sit partly over or under", () => {
    const moving = { x: 400, y: 400, w: 100, h: 100 }
    const above = { x: 420, y: 100, w: 50, h: 200 }
    const below = { x: 450, y: 700, w: 200, h: 50 }
    const chips = distanceChips(moving, [above, below], SLIDE)
    expect(chips.filter((c) => c.axis === "y")).toEqual([
      expect.objectContaining({ from: 300, to: 400, value: 100 }),
      expect.objectContaining({ from: 500, to: 700, value: 200 }),
    ])
  })
})

describe("resizeBox", () => {
  const start = { x: 100, y: 100, w: 200, h: 100 }

  it("drags the south east corner and keeps the north west corner", () => {
    expect(resizeBox(start, "se", 50, 20)).toEqual({ x: 100, y: 100, w: 250, h: 120 })
  })

  it("drags the north west corner and keeps the south east corner", () => {
    expect(resizeBox(start, "nw", -50, -20)).toEqual({ x: 50, y: 80, w: 250, h: 120 })
  })

  it("edge handles only change one side", () => {
    expect(resizeBox(start, "e", 40, 999)).toEqual({ x: 100, y: 100, w: 240, h: 100 })
    expect(resizeBox(start, "n", 999, -30)).toEqual({ x: 100, y: 70, w: 200, h: 130 })
  })

  it("keeps the ratio on a corner, following the drag along the diagonal", () => {
    // 200x100 dragged (100, 10): the drag projects onto the (200, 100) diagonal.
    const b = resizeBox(start, "se", 100, 10, { keepAspect: true })
    expect(b.w).toBeCloseTo(284)
    expect(b.h).toBeCloseTo(142)
    expect(b.x).toBe(100)
    expect(b.y).toBe(100)
    // Straight along the diagonal it follows the pointer exactly.
    expect(resizeBox(start, "se", 100, 50, { keepAspect: true })).toEqual({
      x: 100,
      y: 100,
      w: 300,
      h: 150,
    })
  })

  it("shrinks with the ratio kept when a corner moves inward on one axis only", () => {
    // 200x100: dragging the south-east corner 80 px left and not down at all.
    const b = resizeBox(start, "se", -80, 0, { keepAspect: true })
    expect(b.w).toBeCloseTo(136)
    expect(b.h).toBeCloseTo(68)
    expect(b.x).toBe(100)
    expect(b.y).toBe(100)
    // And the same straight up.
    const up = resizeBox(start, "se", 0, -40, { keepAspect: true })
    expect(up.w).toBeCloseTo(184)
    expect(up.h).toBeCloseTo(92)
  })

  it("changes size smoothly when the corner drag leans across the diagonal", () => {
    // A 200 px square, dragged out on x and in on y by about the same amount.
    const square = { x: 0, y: 0, w: 200, h: 200 }
    const sizes = [-78, -79, -80, -81, -82].map(
      (dy) => resizeBox(square, "se", 80, dy, { keepAspect: true }).w,
    )
    for (let i = 1; i < sizes.length; i++) expect(Math.abs(sizes[i] - sizes[i - 1])).toBeLessThan(1)
    expect(sizes[2]).toBeCloseTo(200)
  })

  it("keeps the ratio on an edge and grows evenly on the other axis", () => {
    const b = resizeBox(start, "e", 100, 0, { keepAspect: true })
    expect(b).toEqual({ x: 100, y: 75, w: 300, h: 150 })
  })

  it("grows from the centre with fromCenter", () => {
    expect(resizeBox(start, "e", 20, 0, { fromCenter: true })).toEqual({
      x: 80,
      y: 100,
      w: 240,
      h: 100,
    })
  })

  it("never goes below the minimum size", () => {
    const b = resizeBox(start, "se", -500, -500, { min: 10 })
    expect(b.w).toBe(10)
    expect(b.h).toBe(10)
    const locked = resizeBox(start, "se", -500, -500, { min: 10, keepAspect: true })
    expect(locked.w / locked.h).toBeCloseTo(2)
    expect(locked.h).toBe(10)
  })

  it("keeps the opposite corner still on a rotated box", () => {
    const rot = { ...start, rotation: 90 }
    // Turned 90° clockwise, the box's own east points down the page.
    const b = resizeBox(rot, "e", 0, 40)
    expect(b.w).toBeCloseTo(240)
    expect(b.h).toBeCloseTo(100)
    // The west edge's middle is the anchor: page point (200, 50) before and after.
    const westMid = (box: { x: number; y: number; w: number; h: number }) => {
      const cx = box.x + box.w / 2
      const cy = box.y + box.h / 2
      return [cx, cy - box.w / 2]
    }
    const [ax, ay] = westMid(start)
    const [bx, by] = westMid(b)
    expect(bx).toBeCloseTo(ax)
    expect(by).toBeCloseTo(ay)
  })
})

describe("rotate", () => {
  it("measures pointer angles clockwise from up", () => {
    expect(pointerAngle(0, 0, 0, -10)).toBeCloseTo(0)
    expect(pointerAngle(0, 0, 10, 0)).toBeCloseTo(90)
    expect(pointerAngle(0, 0, -10, 0)).toBeCloseTo(-90)
  })

  it("normalizes into (-180, 180]", () => {
    expect(normalizeDeg(190)).toBe(-170)
    expect(normalizeDeg(-190)).toBe(170)
    expect(normalizeDeg(180)).toBe(180)
    expect(normalizeDeg(-180)).toBe(180)
    expect(normalizeDeg(-360)).toBe(0)
    expect(Object.is(normalizeDeg(-0), 0)).toBe(true)
  })

  it("adds the pointer's turn to the starting rotation", () => {
    expect(rotateTo(10, 0, 30)).toBe(40)
  })

  it("clicks onto right angles within 3°", () => {
    expect(rotateTo(0, 0, 88)).toBe(90)
    expect(rotateTo(0, 0, 2.5)).toBe(0)
    expect(rotateTo(0, 0, 85)).toBe(85)
  })

  it("steps by 15° with Shift", () => {
    expect(rotateTo(0, 0, 37, true)).toBe(30)
    expect(rotateTo(0, 0, 38, true)).toBe(45)
  })
})

describe("marquee", () => {
  const items = [
    { id: "a", x: 0, y: 0, w: 100, h: 100 },
    { id: "b", x: 300, y: 300, w: 100, h: 100 },
    { id: "c", x: 600, y: 0, w: 100, h: 100, rotation: 45 },
  ]

  it("normalizes a backwards drag", () => {
    expect(rectFromPoints(50, 60, 10, 20)).toEqual({ x: 10, y: 20, w: 40, h: 40 })
  })

  it("picks every item the marquee touches", () => {
    expect(marqueeHits(rectFromPoints(-10, -10, 350, 350), items)).toEqual(["a", "b"])
  })

  it("uses a rotated item's outer box", () => {
    // The rotated square's corners reach past its unrotated left edge at x 600.
    expect(marqueeHits({ x: 585, y: 40, w: 5, h: 20 }, items)).toEqual(["c"])
  })

  it("ignores a click without a drag", () => {
    expect(marqueeHits({ x: 10, y: 10, w: 0, h: 0 }, items)).toEqual([])
  })

  it("bounds unions outer boxes", () => {
    expect(bounds([])).toBeNull()
    expect(bounds(items.slice(0, 2))).toEqual({ x: 0, y: 0, w: 400, h: 400 })
    const a = aabb({ x: 0, y: 0, w: 100, h: 100, rotation: 45 })
    expect(a.w).toBeCloseTo(100 * Math.SQRT2)
  })
})

describe("align and distribute", () => {
  const items = [
    { id: "a", x: 10, y: 10, w: 100, h: 50 },
    { id: "b", x: 200, y: 100, w: 50, h: 50 },
  ]

  it("aligns to the selection's bounds", () => {
    expect(align(items, "left")).toEqual({ a: { x: 10, y: 10 }, b: { x: 10, y: 100 } })
    expect(align(items, "right")).toEqual({ a: { x: 150, y: 10 }, b: { x: 200, y: 100 } })
    expect(align(items, "bottom")).toEqual({ a: { x: 10, y: 100 }, b: { x: 200, y: 100 } })
  })

  it("aligns a single item to the given frame", () => {
    const frame = { x: 0, y: 0, ...SLIDE }
    expect(align([items[0]], "center", frame)).toEqual({ a: { x: 910, y: 10 } })
    expect(align([items[0]], "middle", frame)).toEqual({ a: { x: 10, y: 515 } })
    expect(align([items[0]], "center")).toEqual({})
  })

  it("aligns rotated items by their outer box", () => {
    const rot = { id: "r", x: 0, y: 0, w: 100, h: 20, rotation: 90 }
    // Turned upright, the outer box starts at x 40, so lining up left moves it by -40.
    expect(align([rot], "left", { x: 0, y: 0, ...SLIDE }).r.x).toBe(-40)
  })

  it("spreads three or more with equal gaps, ends fixed", () => {
    const row = [
      { id: "a", x: 0, y: 0, w: 100, h: 10 },
      { id: "c", x: 900, y: 0, w: 100, h: 10 },
      { id: "b", x: 120, y: 0, w: 200, h: 10 },
    ]
    const out = distribute(row, "x")
    expect(out).toEqual({ a: { x: 0, y: 0 }, b: { x: 400, y: 0 }, c: { x: 900, y: 0 } })
    expect(distribute(row.slice(0, 2), "x")).toEqual({})
  })

  it("spreads on the vertical axis too", () => {
    const col = [
      { id: "a", x: 0, y: 0, w: 10, h: 10 },
      { id: "b", x: 5, y: 15, w: 10, h: 10 },
      { id: "c", x: 0, y: 90, w: 10, h: 10 },
    ]
    expect(distribute(col, "y").b).toEqual({ x: 5, y: 45 })
  })
})
