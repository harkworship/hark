import { describe, expect, it } from "vitest"
import { hiddenTiles } from "./strip-overflow"

const tiles = (count: number, size: number, scrolled = 0) =>
  Array.from({ length: count }, (_, i) => ({
    start: i * size - scrolled,
    end: (i + 1) * size - scrolled,
  }))

describe("hiddenTiles", () => {
  it("counts none when every tile is in view", () => {
    expect(hiddenTiles({ start: 0, end: 400 }, tiles(4, 100))).toEqual({ before: 0, after: 0 })
  })

  it("counts a tile the edge cuts as hidden", () => {
    expect(hiddenTiles({ start: 0, end: 250 }, tiles(4, 100))).toEqual({ before: 0, after: 2 })
  })

  it("counts both sides of a scrolled strip", () => {
    expect(hiddenTiles({ start: 0, end: 250 }, tiles(8, 100, 300))).toEqual({
      before: 3,
      after: 3,
    })
  })

  it("lets a tile sit a pixel or two over the edge", () => {
    expect(hiddenTiles({ start: 0, end: 399 }, tiles(4, 100, 1))).toEqual({ before: 0, after: 0 })
  })
})
