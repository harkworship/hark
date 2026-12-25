import { describe, expect, it } from "vitest"
import { sameValue } from "./same-value"

describe("sameValue", () => {
  it("compares what is inside, at any depth", () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe(false)
    expect(sameValue([1, 2], [1, 2, 3])).toBe(false)
    expect(sameValue({ a: 1 }, null)).toBe(false)
    expect(sameValue(null, null)).toBe(true)
  })

  it("takes a value left out and one set to undefined as the same, as saving does", () => {
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(true)
    expect(sameValue({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(true)
    expect(sameValue({ a: 1, b: undefined }, { a: 1, c: 2 })).toBe(false)
    expect(sameValue({ a: 1, b: 2 }, { a: 1 })).toBe(false)
  })
})
