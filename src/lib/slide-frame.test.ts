import { describe, expect, it } from "vitest"
import type { Slide, SlideBackground } from "@/types/presentation"
import { slideFrameKeys } from "./slide-frame"

const keys = (background: Partial<SlideBackground>, id = "one") =>
  slideFrameKeys({
    id,
    background: { type: "solid", color: "#000", ...background },
    elements: [],
  } as Slide)
const picture = (src: string) =>
  keys({ type: "image", image: { src, fit: "contain" } }).backgroundKey
const video = (from: { path?: string; src?: string }) =>
  keys({
    type: "video",
    video: { src: "", ...from, fit: "cover", loop: true, mute: true },
  }).backgroundKey

describe("the keys that say what changed between two slides", () => {
  it("keeps the background still while only the words change", () => {
    const [one, two] = [keys({ color: "#123" }, "one"), keys({ color: "#123" }, "two")]
    expect(one.backgroundKey).toBe(two.backgroundKey)
    expect(one.foregroundKey).not.toBe(two.foregroundKey)
  })

  it("tells two slides PowerPoint drew apart, and one it drew again", () => {
    const drawn = (slide: string, version: number) =>
      picture(`asset://localhost/%2Fdecks%2Feaster%2Fslide${slide}.png?v=${version}`)
    expect(drawn("001", 1)).not.toBe(drawn("002", 1))
    expect(drawn("001", 1)).not.toBe(drawn("001", 2))
    expect(drawn("001", 1)).toBe(drawn("001", 1))
  })

  it("tells pictures held in the deck itself apart without copying them", () => {
    const held = (end: string) => picture(`data:image/png;base64,${"A".repeat(50_000)}${end}`)
    expect(held("one=")).not.toBe(held("two="))
    expect(held("one=").length).toBeLessThan(1000)
  })

  it("tells two background videos apart, by their file or their address", () => {
    expect(video({ path: "/media/sea.mp4" })).not.toBe(video({ path: "/media/sky.mp4" }))
    expect(video({ src: "sea.mp4" })).not.toBe(video({ src: "sky.mp4" }))
  })

  it("tells one colour from another, and a colour from a gradient", () => {
    const gradient = { type: "linear", angle: 0, stops: [] } as SlideBackground["gradient"]
    const all = [
      keys({ color: "#123" }),
      keys({ color: "#456" }),
      keys({ type: "gradient", gradient }),
      keys({ type: "gradient", gradient: { ...gradient!, angle: 90 } }),
    ]
    expect(new Set(all.map((k) => k.backgroundKey)).size).toBe(all.length)
  })
})
