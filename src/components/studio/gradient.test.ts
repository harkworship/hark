import { describe, expect, it } from "vitest"
import type { SlideGradient } from "@/types/presentation"
import {
  addStop,
  canRemove,
  colourAt,
  gradientFrom,
  mixHex,
  moveStop,
  removeStop,
  reverseStops,
  sameGradient,
  setStopColour,
  withStops,
} from "./gradient"

const g = (...stops: [string, number][]): SlideGradient => ({
  type: "linear",
  angle: 90,
  stops: stops.map(([color, position]) => ({ color, position })),
})
const positions = (x: SlideGradient) => x.stops.map((s) => s.position)

describe("gradient edits", () => {
  it("mixes two colours", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080")
    expect(mixHex("#ff0000", "#0000ff", 0)).toBe("#ff0000")
    // A see-through stop blends the way CSS draws it, and keeps its see-through part.
    expect(mixHex("#00000000", "#ffffffff", 0.5)).toBe("#ffffff80")
    expect(mixHex("#ff000080", "#ff000080", 0.3)).toBe("#ff000080")
  })

  it("reads the colour at a position between stops", () => {
    const x = g(["#000000", 0], ["#ffffff", 100])
    expect(colourAt(x, 50)).toBe("#808080")
    expect(colourAt(x, 0)).toBe("#000000")
    expect(colourAt(g(["#112233", 20], ["#ffffff", 80]), 5)).toBe("#112233")
  })

  it("adds a stop with the colour already there and selects it", () => {
    const edit = addStop(g(["#000000", 0], ["#ffffff", 100]), 50)
    expect(positions(edit.gradient)).toEqual([0, 50, 100])
    expect(edit.selected).toBe(1)
    expect(edit.gradient.stops[1].color).toBe("#808080")
  })

  it("clamps and rounds a move, and sorts keeping the moved stop selected", () => {
    const x = g(["#111111", 0], ["#222222", 50], ["#333333", 100])
    const past = moveStop(x, 0, 75.4)
    expect(positions(past.gradient)).toEqual([50, 75, 100])
    expect(past.selected).toBe(1)
    expect(past.gradient.stops[1].color).toBe("#111111")
    expect(moveStop(x, 2, 400).gradient.stops[2].position).toBe(100)
    expect(positions(moveStop(x, 1, -20).gradient)).toEqual([0, 0, 100])
  })

  it("keeps at least two stops", () => {
    const two = g(["#000000", 0], ["#ffffff", 100])
    expect(canRemove(two)).toBe(false)
    expect(removeStop(two, 0).gradient).toBe(two)
    const three = g(["#000000", 0], ["#888888", 40], ["#ffffff", 100])
    expect(canRemove(three)).toBe(true)
    const edit = removeStop(three, 2)
    expect(edit.gradient.stops).toHaveLength(2)
    expect(edit.selected).toBe(1)
  })

  it("reverses positions and keeps the same stop selected", () => {
    const edit = reverseStops(g(["#111111", 0], ["#222222", 30], ["#333333", 100]), 1)
    expect(positions(edit.gradient)).toEqual([0, 70, 100])
    expect(edit.gradient.stops.map((s) => s.color)).toEqual(["#333333", "#222222", "#111111"])
    expect(edit.selected).toBe(1)
  })

  it("reverses a hard edge, where two stops share a position", () => {
    const edit = reverseStops(
      g(["#000000", 0], ["#ff0000", 50], ["#0000ff", 50], ["#ffffff", 100]),
      1,
    )
    expect(positions(edit.gradient)).toEqual([0, 50, 50, 100])
    expect(edit.gradient.stops.map((s) => s.color)).toEqual([
      "#ffffff",
      "#0000ff",
      "#ff0000",
      "#000000",
    ])
    // The red stop is still the one picked.
    expect(edit.selected).toBe(2)
  })

  it("gives a saved gradient with too few stops two that draw the same", () => {
    expect(withStops(g(), "#123456").stops).toEqual([
      { color: "#123456", position: 0 },
      { color: "#123456", position: 100 },
    ])
    expect(withStops(g(["#abcdef", 40]), "#000000").stops.map((s) => s.color)).toEqual([
      "#abcdef",
      "#abcdef",
    ])
    const ok = g(["#000000", 0], ["#ffffff", 100])
    expect(withStops(ok, "#123456")).toBe(ok)
  })

  it("changes one stop's colour without moving it", () => {
    const edit = setStopColour(g(["#000000", 0], ["#ffffff", 100]), 1, "#ff0000")
    expect(edit.gradient.stops[1]).toEqual({ color: "#ff0000", position: 100 })
    expect(edit.selected).toBe(1)
  })

  it("starts a gradient from a colour, darker unless it is nearly black", () => {
    const blue = gradientFrom("#38d6ff")
    expect(blue.angle).toBe(180)
    expect(blue.stops[0]).toEqual({ color: "#38d6ff", position: 0 })
    expect(blue.stops[1].position).toBe(100)
    expect(blue.stops[1].color).not.toBe("#38d6ff")
    expect(mixHex(blue.stops[1].color, "#000000", 0)).toMatch(/^#[0-3]/)
    expect(gradientFrom("#000000").stops[1].color).not.toBe("#000000")
  })

  it("compares gradients by what they paint", () => {
    expect(
      sameGradient(g(["#AABBCC", 0], ["#000000", 100]), g(["#aabbcc", 0], ["#000000", 100])),
    ).toBe(true)
    expect(
      sameGradient(g(["#aabbcc", 0], ["#000000", 100]), g(["#aabbcc", 10], ["#000000", 100])),
    ).toBe(false)
  })
})
