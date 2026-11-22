import { describe, expect, it } from "vitest"
import { frameOf, isFramed, mediaStyle, NO_FRAME, stepZoom, zoomLabel } from "./media-frame"

const frame = (change: Partial<typeof NO_FRAME>) => ({ ...NO_FRAME, ...change })

describe("media framing", () => {
  it("leaves an unframed picture as fitted", () => {
    expect(mediaStyle({ fit: "stretch" })).toEqual({
      objectFit: "fill",
      objectPosition: "50% 50%",
      transform: "none",
      filter: "none",
    })
    expect(isFramed({})).toBe(false)
  })

  it("zooms about the chosen point, so x 0 at 200% shows the left half", () => {
    expect(mediaStyle({ fit: "contain", frame: frame({ zoom: 2, x: 0 }) }).transform).toBe(
      "translate(50%, 0%) scale(2)",
    )
    expect(mediaStyle({ fit: "contain", frame: frame({ zoom: 2 }) }).transform).toBe("scale(2)")
  })

  it("mirrors about the middle and sits a mirrored picture from the other side", () => {
    const s = mediaStyle({ fit: "cover", frame: frame({ flip: true, x: 0.2 }) })
    expect(s.transform).toBe("scaleX(-1)")
    expect(s.objectPosition).toBe("80% 50%")
  })

  it("turns brightness and contrast into filters", () => {
    expect(
      mediaStyle({ fit: "cover", frame: frame({ brightness: 20, contrast: -50 }) }).filter,
    ).toBe("brightness(1.2) contrast(0.5)")
  })

  it("keeps a bad saved frame in range", () => {
    const bad = { zoom: 99, x: -3, y: Number.NaN, flip: "yes", brightness: 500, contrast: 0 }
    expect(frameOf({ frame: bad as never })).toEqual({
      zoom: 4,
      x: 0,
      y: 0.5,
      flip: false,
      brightness: 100,
      contrast: 0,
    })
  })

  it("steps the zoom in quarters between 100% and 400%", () => {
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1.1, 1)).toBe(1.25)
    expect(stepZoom(1.1, -1)).toBe(1)
    expect(stepZoom(1.25, -1)).toBe(1)
    expect(stepZoom(4, 1)).toBe(4)
    expect(zoomLabel(1.25)).toBe("125%")
  })
})
