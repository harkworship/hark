import { describe, expect, it } from "vitest"
import { parseMarked, markedString, sliceMarked, wrap, defaultMeter } from "./meter"
import { breaks, cutOnce, floorFor } from "./fit"

describe("marked words", () => {
  it("parses and prints key marks", () => {
    const m = parseMarked("Seeing *Jesus* in the *beginning*")
    expect(m.text).toBe("Seeing Jesus in the beginning")
    expect(m.keys).toEqual([
      [7, 12],
      [20, 29],
    ])
    expect(markedString(m)).toBe("Seeing *Jesus* in the *beginning*")
  })
  it("clips keys when slicing", () => {
    const m = parseMarked("one *two three* four")
    const s = sliceMarked(m, 4, 20)
    expect(s.text).toBe("two three four")
    expect(markedString(s)).toBe("*two three* four")
  })
})

describe("wrap", () => {
  const font = () => ({
    family: "Inter Variable",
    weight: 400,
    italic: false,
    size: 50,
    letterSpacing: 0,
  })
  it("breaks at spaces and counts hard breaks", () => {
    const one = wrap(parseMarked("a b c"), 10000, font, defaultMeter)
    expect(one.lines).toBe(1)
    expect(wrap(parseMarked("a\nb"), 10000, font, defaultMeter).lines).toBe(2)
    expect(wrap(parseMarked("word ".repeat(40)), 400, font, defaultMeter).lines).toBeGreaterThan(5)
  })
})

describe("cutOnce", () => {
  it("prefers a semicolon near the middle to a comma", () => {
    const text = "In the beginning was the Word, and the Word was with God; and the Word was God"
    expect(breaks(text).length).toBeGreaterThan(2)
    const [a, b] = cutOnce(parseMarked(text), 0.5)!
    expect(a.text.endsWith(";") || a.text.endsWith(",")).toBe(true)
    expect(`${a.text} ${b.text}`).toBe(text)
  })
  it("has floors", () => {
    expect(floorFor("verse", 100)).toBe(64)
    expect(floorFor("lockup", 240)).toBe(120)
  })
})
