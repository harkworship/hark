import { expect, it } from "vitest"
import { clockText } from "./clock-text"

it("reads as minutes, then hours, and never below zero", () => {
  expect(clockText(42 * 60_000 + 17_000)).toBe("42:17")
  expect(clockText(3600_000 + 5 * 60_000 + 3000)).toBe("1:05:03")
  expect(clockText(-5)).toBe("0:00")
})
