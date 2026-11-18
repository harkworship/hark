import { describe, it, expect } from "vitest"
import { formatRemaining } from "@/lib/countdown"

describe("formatRemaining", () => {
  it("formats sub-hour durations as m:ss", () => {
    expect(formatRemaining(5 * 60_000)).toBe("5:00")
    expect(formatRemaining(90_000)).toBe("1:30")
    expect(formatRemaining(9_000)).toBe("0:09")
  })

  it("rounds up partial seconds so a fresh 5:00 reads 5:00, not 4:59", () => {
    expect(formatRemaining(5 * 60_000 - 1)).toBe("5:00")
    expect(formatRemaining(500)).toBe("0:01")
  })

  it("clamps negatives to 0:00", () => {
    expect(formatRemaining(0)).toBe("0:00")
    expect(formatRemaining(-5000)).toBe("0:00")
  })

  it("formats durations of an hour or more as h:mm:ss", () => {
    expect(formatRemaining(3_600_000)).toBe("1:00:00")
    expect(formatRemaining(3_661_000)).toBe("1:01:01")
  })
})
