import { describe, expect, it } from "vitest"
import { filterPixels, filterSteps } from "./css-filter"

/** One solid pixel through a CSS filter. */
function through(css: string, ...rgb: readonly number[]) {
  const px = Uint8ClampedArray.from([...rgb, 255])
  filterPixels(px, 1, 1, filterSteps(css)!)
  return [...px.slice(0, 3)]
}

describe("CSS filters by hand", () => {
  // Each result is what Chrome draws for the same colour and filter.
  it.each([
    ["grayscale(1)", [255, 0, 0], [54, 54, 54]],
    ["grayscale(50%)", [255, 0, 0], [155, 27, 27]],
    ["sepia(1)", [255, 255, 255], [255, 255, 239]],
    ["sepia(1)", [0, 0, 255], [48, 43, 33]],
    ["saturate(0)", [0, 255, 0], [182, 182, 182]],
    ["saturate(2)", [200, 100, 100], [255, 79, 79]],
    ["hue-rotate(180deg)", [255, 0, 0], [0, 109, 109]],
    ["hue-rotate(90deg)", [0, 0, 255], [255, 0, 37]],
    ["brightness(1.2)", [100, 250, 0], [120, 255, 0]],
    ["brightness(50%)", [200, 100, 0], [100, 50, 0]],
    ["contrast(1.5)", [120, 10, 250], [116, 0, 255]],
    ["contrast(0)", [255, 0, 90], [128, 128, 128]],
  ] as const)("%s", (css, from, to) => {
    through(css, ...from).forEach((c, i) => expect(Math.abs(c - to[i]!)).toBeLessThanOrEqual(1))
  })

  it("takes the steps in order, and holds each to what a colour can be", () => {
    // Too bright is white before the contrast sees it.
    expect(through("brightness(2) contrast(0.5)", 200, 200, 200)).toEqual([191, 191, 191])
    expect(through("contrast(0.5) brightness(2)", 200, 200, 200)).toEqual([255, 255, 255])
  })

  it("won't guess at a filter it doesn't know", () => {
    expect(filterSteps("brightness(1.2) invert(1)")).toBeNull()
    expect(filterSteps("none")).toEqual([])
  })

  it("blurs an edge evenly, and fades a photo's sides without darkening them", () => {
    // A band of one colour, 20 px wide, with 20 clear px on each side.
    const colour = [255, 180, 90] as const
    const size = 60
    const px = new Uint8ClampedArray(size * size * 4)
    for (let y = 0; y < size; y++) {
      for (let x = 20; x < 40; x++) px.set([...colour, 255], (y * size + x) * 4)
    }
    filterPixels(px, size, size, [{ kind: "blur", px: 3 }])
    const row = (size / 2) * size * 4
    const alpha = Array.from({ length: size }, (_, x) => px[row + x * 4 + 3]!)
    // Half gone at the edge, whole in the middle, nothing past three times the blur.
    expect((alpha[19]! + alpha[20]!) / 2).toBeCloseTo(127.5, -1)
    expect(alpha[30]).toBe(255)
    expect(alpha[9]).toBeLessThan(2)
    for (let i = 0; i < 30; i++) expect(Math.abs(alpha[i]! - alpha[59 - i]!)).toBeLessThanOrEqual(2)
    for (let x = 14; x < 46; x++) expect(px[row + x * 4]).toBeGreaterThan(240)
    // Every part of the colour comes through, not only the red.
    for (let x = 18; x < 42; x++) {
      colour.forEach((c, i) => expect(Math.abs(px[row + x * 4 + i]! - c)).toBeLessThanOrEqual(4))
    }
  })
})
