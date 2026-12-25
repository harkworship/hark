import { describe, expect, it } from "vitest"
import {
  FULL_CROP,
  applyCrop,
  clampRect,
  cropRect,
  fitRatio,
  fullBox,
  moveRect,
  resizeRect,
  startCropBoxes,
} from "./crop"

const full = { x: 100, y: 100, w: 800, h: 400 }

describe("crop boxes", () => {
  it("fullBox and cropRect round trip a crop", () => {
    const crop = { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }
    const el = { x: 300, y: 300, w: 400, h: 100 }
    const f = fullBox(el, crop)
    expect(f).toEqual({ x: 100, y: 100, w: 800, h: 400 })
    expect(cropRect(f, crop)).toEqual({ x: 200, y: 200, w: 400, h: 100 })
    expect(fullBox(el, null)).toEqual(el)
  })

  it("clampRect keeps the rectangle inside and above the minimum", () => {
    expect(clampRect({ x: -20, y: 390, w: 5, h: 50 }, full)).toEqual({
      x: 0,
      y: 350,
      w: 16,
      h: 50,
    })
    expect(clampRect({ x: 0, y: 0, w: 2000, h: 2000 }, full)).toEqual({
      x: 0,
      y: 0,
      w: 800,
      h: 400,
    })
  })

  it("moveRect slides but never leaves the picture", () => {
    expect(moveRect({ x: 700, y: 0, w: 100, h: 100 }, 50, -10, full)).toEqual({
      x: 700,
      y: 0,
      w: 100,
      h: 100,
    })
  })
})

describe("resizeRect", () => {
  it("free resizing pins edges at the picture border", () => {
    const r = resizeRect({ x: 100, y: 100, w: 200, h: 100 }, "nw", -500, -500, full, null)
    expect(r).toEqual({ x: 0, y: 0, w: 300, h: 200 })
  })

  it("keeps the ratio while dragging a corner", () => {
    const r = resizeRect({ x: 0, y: 0, w: 160, h: 90 }, "se", 160, 90, full, 16 / 9)
    expect(r.w).toBeCloseTo(320)
    expect(r.h).toBeCloseTo(180)
    // A drag off the diagonal lands on its nearest point.
    const side = resizeRect({ x: 0, y: 0, w: 160, h: 90 }, "se", 160, 0, full, 16 / 9)
    const t = (160 * 160) / (160 * 160 + 90 * 90)
    expect(side.w).toBeCloseTo(160 * (1 + t))
    expect(side.h).toBeCloseTo(90 * (1 + t))
  })

  it("stops a ratio drag at the picture edge at the largest size that fits", () => {
    const start = { x: 0, y: 0, w: 160, h: 90 }
    const r = resizeRect(start, "se", 2000, 0, full, 16 / 9)
    // 400 high is the most a 16:9 rectangle can be here; it grows from the top left.
    expect(r.x).toBeCloseTo(0)
    expect(r.y).toBeCloseTo(0)
    expect(r.h).toBeCloseTo(400)
    expect(r.w).toBeCloseTo(400 * (16 / 9))
  })

  it("keeps the opposite corner still when the ratio drag stops", () => {
    // Bottom right corner at (700, 300); the top left handle goes far past the edge.
    const start = { x: 540, y: 210, w: 160, h: 90 }
    const r = resizeRect(start, "nw", -2000, -2000, full, 16 / 9)
    expect(r.x + r.w).toBeCloseTo(700)
    expect(r.y + r.h).toBeCloseTo(300)
    expect(r.h).toBeCloseTo(300)
    expect(r.w).toBeCloseTo(300 * (16 / 9))
    expect(r.x).toBeGreaterThanOrEqual(0)
  })

  it.each([
    // A 16:9 rectangle beside one edge, dragged over that edge alone.
    ["left", { x: 40, y: 200 }, "nw", -100, 0, { x: 0, y: 177.5, w: 200, h: 112.5 }],
    ["top", { x: 400, y: 27 }, "nw", 0, -200, { x: 352, y: 0, w: 208, h: 117 }],
    ["right", { x: 600, y: 0 }, "se", 100, 0, { x: 600, y: 0, w: 200, h: 112.5 }],
    ["bottom", { x: 0, y: 283 }, "se", 0, 200, { x: 0, y: 283, w: 208, h: 117 }],
  ] as const)(
    "stops a ratio drag over just the %s edge there, with the far corner still",
    (_, at, handle, dx, dy, stops) => {
      const r = resizeRect({ ...at, w: 160, h: 90 }, handle, dx, dy, full, 16 / 9)
      for (const side of ["x", "y", "w", "h"] as const) expect(r[side]).toBeCloseTo(stops[side])
    },
  )

  it("grows an edge handle evenly until a side runs out of room", () => {
    // The right edge handle: the left edge stays, the height grows about the middle.
    const start = { x: 100, y: 100, w: 160, h: 90 }
    const r = resizeRect(start, "e", 2000, 0, full, 16 / 9)
    expect(r.x).toBeCloseTo(100)
    expect(r.y + r.h / 2).toBeCloseTo(145)
    // The middle sits 145 from the top, so the height can reach 290.
    expect(r.h).toBeCloseTo(290)
    expect(r.y).toBeGreaterThanOrEqual(0)
  })
})

describe("fitRatio", () => {
  it("reshapes to the ratio around the same centre", () => {
    const r = fitRatio({ x: 200, y: 100, w: 400, h: 200 }, 1, full)
    expect(r.w).toBeCloseTo(r.h)
    expect(r.x + r.w / 2).toBeCloseTo(400)
    expect(r.y + r.h / 2).toBeCloseTo(200)
  })

  it("never grows past the picture", () => {
    const r = fitRatio({ x: 0, y: 0, w: 800, h: 400 }, 4 / 5, full)
    expect(r.h).toBeCloseTo(400)
    expect(r.w).toBeCloseTo(320)
    expect(r.x).toBeGreaterThanOrEqual(0)
  })
})

describe("applyCrop", () => {
  it("turns the rectangle into the new box and stores fractions", () => {
    const { box, crop } = applyCrop(full, { x: 200, y: 100, w: 400, h: 200 })
    expect(box).toEqual({ x: 300, y: 200, w: 400, h: 200 })
    expect(crop).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 })
  })

  it("stores the full crop when nothing was cut", () => {
    expect(applyCrop(full, { x: 0, y: 0, w: 800, h: 400 }).crop).toBe(FULL_CROP)
  })

  it("keeps a rotated photo still by turning the new centre", () => {
    const el = { x: 100, y: 100, w: 800, h: 400, rotation: 180 }
    // Keep the left half. Turned 180°, that half shows on the right of the page.
    const { box } = applyCrop(full, { x: 0, y: 0, w: 400, h: 400 }, el)
    expect(box.x).toBeCloseTo(500)
    expect(box.y).toBeCloseTo(100)
  })
})

describe("startCropBoxes", () => {
  const el = { x: 0, y: 0, w: 400, h: 400 }

  it("starts a contained wide photo as the visible picture", () => {
    const { full: f, rect } = startCropBoxes({ ...el, fit: "contain", natural: { w: 200, h: 100 } })
    expect(f).toEqual({ x: 0, y: 100, w: 400, h: 200 })
    expect(rect).toEqual({ x: 0, y: 0, w: 400, h: 200 })
  })

  it("starts a covered wide photo with the overflow outside", () => {
    const { full: f, rect } = startCropBoxes({ ...el, fit: "cover", natural: { w: 200, h: 100 } })
    expect(f).toEqual({ x: -200, y: 0, w: 800, h: 400 })
    expect(rect).toEqual({ x: 200, y: 0, w: 400, h: 400 })
  })

  it("uses the stored crop when there is one", () => {
    const crop = { x: 0.5, y: 0, w: 0.5, h: 1 }
    const { full: f, rect } = startCropBoxes({ ...el, fit: "cover", crop })
    expect(f).toEqual({ x: -400, y: 0, w: 800, h: 400 })
    expect(rect).toEqual({ x: 400, y: 0, w: 400, h: 400 })
  })

  it("falls back to the box without a natural size", () => {
    expect(startCropBoxes({ ...el, fit: "contain" })).toEqual({ full: el, rect: el })
  })
})
