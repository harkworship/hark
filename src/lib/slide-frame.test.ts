import { describe, expect, it } from "vitest"
import type { ImageElement, Slide, SlideBackground, SlideElement } from "@/types/presentation"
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

describe("a slide that is one picture from edge to edge", () => {
  const whole: ImageElement = {
    id: "p",
    type: "image",
    src: "deck-media/a.png",
    fit: "cover",
    x: 0,
    y: 0,
    w: 1920,
    h: 1080,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
  }
  const words = { id: "w", type: "text", text: "Hope", zIndex: 2 } as SlideElement
  const paper: SlideBackground = { type: "solid", color: "#fff" }
  const background = (elements: SlideElement[], on: Partial<SlideBackground> = {}) =>
    slideFrameKeys({ id: "s", background: { ...paper, ...on }, elements }).backgroundKey
  const bare = background([])

  it("fades into the next one as a background does, with no bare paper in between", () => {
    const next = background([{ ...whole, src: "deck-media/b.png" }])
    expect(background([whole])).not.toBe(bare)
    expect(background([whole])).not.toBe(next)
  })

  it("keeps the picture still while only the words over it change", () => {
    const next = [
      { ...words, text: "Peace" },
      { ...whole, id: "another", zIndex: 0 },
    ]
    expect(background([whole, words])).toBe(background(next as SlideElement[]))
  })

  it("tells the same picture apart once it is cut, filtered or turned over", () => {
    const looks: Partial<ImageElement>[] = [
      {},
      { crop: { x: 0.1, y: 0, w: 0.5, h: 1 } },
      { filter: { type: "mono", strength: 1 } } as Partial<ImageElement>,
      { flipX: true },
      { fit: "contain" },
      { x: -10, w: 1940 },
    ]
    const all = looks.map((look) => background([{ ...whole, ...look }]))
    expect(new Set(all).size).toBe(looks.length)
  })

  it.each<[string, SlideElement[]]>([
    ["that leaves an edge free", [{ ...whole, w: 1800 }]],
    ["that is see-through", [{ ...whole, opacity: 0.5 }]],
    ["that is turned", [{ ...whole, rotation: 10 }]],
    ["that is hidden", [{ ...whole, hidden: true }]],
    ["with something under it", [whole, { ...words, zIndex: 0 }]],
    [
      "that builds in",
      [{ ...whole, animation: { type: "fade", durationMs: 1, delayMs: 0, order: 0 } }],
    ],
  ])("leaves a picture %s with the slide's other items", (_, elements) => {
    expect(background(elements)).toBe(bare)
  })

  // A see-through frame over any of these must not start it again at every step.
  it.each<[string, Partial<SlideBackground>]>([
    [
      "a video",
      { type: "video", video: { path: "/sea.mp4", fit: "cover", loop: true, mute: true } },
    ],
    ["another picture", { type: "image", image: { src: "sea.png", fit: "cover" } }],
    ["a moving background", { motion: { type: "drift", durationMs: 9000, intensity: 6 } }],
  ])("leaves a picture over %s with the slide's other items", (_, on) => {
    expect(background([whole], on)).toBe(background([], on))
  })

  it("treats a background set to keep still as plain paper", () => {
    const still = { motion: { type: "none", durationMs: 9000, intensity: 6 } } as const
    expect(background([whole], still)).toBe(background([whole]))
  })
})
