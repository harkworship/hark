import { describe, expect, it } from "vitest"
import type { ImageElement } from "@/types/presentation"
import { flipPatch, imageCropStyle } from "./element-look"

type Look = Pick<ImageElement, "crop" | "fit" | "flipX" | "flipY">

/** The part of the source picture the box shows from top to bottom. */
function shownY(el: Look): [number, number] {
  const s = imageCropStyle(el)
  const T = parseFloat(String(s.top)) / 100
  const H = parseFloat(String(s.height)) / 100
  if (String(s.transform).includes(", -1)")) return [(T + H) / H, (T + H - 1) / H]
  return [-T / H, (1 - T) / H]
}

describe("flipPatch", () => {
  it("keeps a cropped top quarter in the box when flipped upside down", () => {
    const el: Look = { fit: "stretch", crop: { x: 0, y: 0, w: 1, h: 0.25 } }
    expect(shownY(el)[0]).toBeCloseTo(0)
    expect(shownY(el)[1]).toBeCloseTo(0.25)
    const flipped = { ...el, ...flipPatch(el, "y") }
    expect(flipped.flipY).toBe(true)
    expect(shownY(flipped)[0]).toBeCloseTo(0.25)
    expect(shownY(flipped)[1]).toBeCloseTo(0)
    // Flipping back puts the crop where it was.
    expect({ ...flipped, ...flipPatch(flipped, "y") }.crop).toEqual(el.crop)
  })

  it("leaves an uncropped photo's crop alone", () => {
    expect(flipPatch({ crop: null }, "x")).toEqual({ flipX: true })
  })
})
