import { describe, expect, it } from "vitest"
import type { ImageElement } from "@/types/presentation"
import { flipPatch, imageCropStyle, imageFilter, textEffectStyle } from "./element-look"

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

describe("imageCropStyle", () => {
  it.each([
    ["cover", "cover"],
    ["contain", "contain"],
    ["stretch", "fill"],
  ] as const)("fills the box with an uncropped photo set to %s", (fit, objectFit) => {
    const box = { width: "100%", height: "100%", objectFit }
    expect(imageCropStyle({ fit })).toMatchObject(box)
    expect(imageCropStyle({ fit, crop: { x: 0, y: 0, w: 1, h: 1 }, flipX: true })).toMatchObject({
      ...box,
      transform: "scale(-1, 1)",
    })
  })
})

describe("imageFilter", () => {
  it.each([
    ["brightness", 40, "brightness(1.4)"],
    ["brightness", -40, "brightness(0.6)"],
    ["contrast", 40, "contrast(1.4)"],
    ["contrast", -40, "contrast(0.6)"],
  ] as const)("turns a photo's %s the way its slider goes, at %d", (name, at, css) => {
    const adjust = { brightness: 0, contrast: 0, blur: 0, vignette: 0, [name]: at }
    expect(imageFilter({ adjust })).toBe(css)
  })
})

describe("textEffectStyle", () => {
  it("drops a lifted word's shadow lower and softer the higher it is lifted", () => {
    const shadow = (intensity: number) =>
      String(textEffectStyle({ type: "lift", intensity }, "#ffffff", 72).textShadow)
        .split(" ")
        .slice(1, 3)
        .map(parseFloat)
    const [low, half, high] = [0, 50, 100].map(shadow)
    expect(low).toEqual([6, 16])
    expect(half[0]).toBeGreaterThan(low[0])
    expect(half[1]).toBeGreaterThan(low[1])
    expect(high[0]).toBeGreaterThan(half[0])
    expect(high[1]).toBeGreaterThan(half[1])
  })
})
