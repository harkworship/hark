import { describe, expect, it } from "vitest"
import type { ShapeElement } from "@/types/presentation"
import { arrowSize, dashArray, fitShapePath, scalePath } from "./shape-path"

describe("dashArray", () => {
  it("scales PowerPoint's patterns to the line width", () => {
    expect(dashArray("dash", 2)).toBe("8 6")
    expect(dashArray("dot", 4)).toBe("4 12")
    expect(dashArray("dashDot", 1)).toBe("4 3 1 3")
    expect(dashArray("longDash", 3)).toBe("24 9")
  })

  it("draws solid and unset lines unbroken", () => {
    expect(dashArray("solid", 3)).toBeUndefined()
    expect(dashArray(undefined, 3)).toBeUndefined()
  })

  it("never lets a hairline collapse the pattern to nothing", () => {
    expect(dashArray("dash", 0)).toBe("4 3")
  })
})

describe("arrowSize", () => {
  it("is 2, 3 or 5 line widths, with a floor on thin lines", () => {
    expect(arrowSize({ type: "triangle", w: "med", len: "lg" }, 4)).toEqual({ w: 12, len: 20 })
    expect(arrowSize({ type: "triangle", w: "sm", len: "sm" }, 1)).toEqual({ w: 4, len: 4 })
  })
})

describe("scalePath", () => {
  it("stretches every point and arc radius with the box", () => {
    expect(scalePath("M0 25 L150 25 L200 50 Z", 0.5, 2)).toBe("M0 50 L75 50 L100 100 Z")
    expect(scalePath("M0 50 A100 50 0 0 1 100 0", 2, 0.5)).toBe("M0 25 A200 25 0 0 1 200 0")
    expect(scalePath("M0 0 C10 20 30 40 50 60 Q1 2 3 4", 3, 1)).toBe(
      "M0 0 C30 20 90 40 150 60 Q3 2 9 4",
    )
  })

  it("leaves the path alone when the box keeps its size", () => {
    expect(scalePath("M0 16.67 A16.67 16.67 0 0 1 16.67 0", 1, 1)).toBe(
      "M0 16.67 A16.67 16.67 0 0 1 16.67 0",
    )
  })
})

describe("fitShapePath", () => {
  const arrow = { type: "shape", shape: "path", w: 200, h: 100, path: "M0 25 L200 50 Z" }

  it("redraws a path shape when its box changes size", () => {
    const next = fitShapePath(arrow as ShapeElement, { ...arrow, w: 100, h: 200 } as ShapeElement)
    expect((next as ShapeElement).path).toBe("M0 50 L100 100 Z")
  })

  it("keeps the same element when only the place changes", () => {
    const moved = { ...arrow, x: 40 } as unknown as ShapeElement
    expect(fitShapePath(arrow as ShapeElement, moved)).toBe(moved)
  })
})
