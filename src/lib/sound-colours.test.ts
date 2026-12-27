import { describe, expect, it } from "vitest"
import { colourLuminance } from "@/lib/readability"
import {
  backgroundColours,
  chosenColours,
  DEFAULT_SOUND_COLOURS,
  matchColours,
  pictureColours,
} from "./sound-colours"

const pixels = (...colours: [number, number, number, number][]) =>
  new Uint8ClampedArray(colours.flat())

describe("sound colours", () => {
  it("makes four bright colours from a dark background, and keeps its hue first", () => {
    const [first, ...rest] = matchColours(["#0a1a3f"], false)
    expect(rest).toHaveLength(3)
    expect(new Set([first, ...rest]).size).toBe(4)
    expect(colourLuminance(first!)).toBeGreaterThan(colourLuminance("#0a1a3f") * 4)
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(first!.slice(i, i + 2), 16))
    expect(b).toBeGreaterThan(g!)
    expect(g).toBeGreaterThan(r!)
  })

  it("uses Hark's own colours over a background with no colour in it", () => {
    expect(matchColours(["#000000", "#777777", "#ffffff"], false)).toEqual(DEFAULT_SOUND_COLOURS)
    expect(matchColours([], false)).toEqual(DEFAULT_SOUND_COLOURS)
  })

  it("repeats a church's few colours up to four, and lifts one too dark to see", () => {
    const [navy, gold, navyAgain, goldAgain] = chosenColours(["#001040", "#ffcc33"])
    expect(gold).toBe("#ffcc33")
    expect([navyAgain, goldAgain]).toEqual([navy, gold])
    expect(colourLuminance(navy!)).toBeGreaterThan(colourLuminance("#001040"))
    expect(chosenColours([])).toEqual(DEFAULT_SOUND_COLOURS)
  })

  it("leaves black out of a church's colours unless it is all there is", () => {
    expect(chosenColours(["#000000", "#ff0000"])).toEqual(Array(4).fill("#ff0000"))
    expect(chosenColours(["#000000"])).toHaveLength(4)
  })

  it("reads a background's own colours, or names the picture to take them from", () => {
    expect(backgroundColours({ type: "solid", color: "#123456" }, "p.png")).toEqual({
      colours: ["#123456"],
      picture: null,
    })
    expect(backgroundColours({ type: "image", color: "#000000" }, "p.png").picture).toBe("p.png")
    expect(backgroundColours({ type: "video", color: "#000000" }, "p.png").picture).toBeNull()
  })

  it("finds the strongest colour in a picture and passes over greys and clear parts", () => {
    const found = pictureColours(
      pixels(
        [200, 30, 30, 255],
        [200, 30, 30, 255],
        [30, 30, 200, 255],
        [90, 90, 90, 255],
        [0, 255, 0, 0],
      ),
    )
    expect(found).toEqual(["#c81e1e", "#1e1ec8"])
    expect(pictureColours(pixels([90, 90, 90, 255]))).toEqual([])
  })
})
