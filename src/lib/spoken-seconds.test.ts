import { describe, expect, it } from "vitest"
import { MAX_GAP_MS, spokenSeconds } from "./spoken-seconds"

describe("spokenSeconds", () => {
  it("is nothing for no words", () => {
    expect(spokenSeconds([])).toBe(0)
  })

  it("counts a single segment as one second", () => {
    expect(spokenSeconds([5_000])).toBe(1)
  })

  it("adds the gaps between segments", () => {
    expect(spokenSeconds([0, 4_000, 9_000, 10_000])).toBe(10)
  })

  it("caps a long silence, so a break in the service is not speech", () => {
    expect(spokenSeconds([0, 5 * 60_000, 5 * 60_000 + 2_000])).toBe((MAX_GAP_MS + 2_000) / 1000)
  })

  it("ignores a segment stamped before the one ahead of it", () => {
    expect(spokenSeconds([10_000, 4_000, 6_000])).toBe(2)
  })

  it("never rounds spoken words down to nothing", () => {
    expect(spokenSeconds([0, 100])).toBe(1)
  })
})
