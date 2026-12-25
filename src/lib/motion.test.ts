import { afterEach, expect, it, vi } from "vitest"
import { reducedMotion, scrollBehavior } from "./motion"

afterEach(() => vi.unstubAllGlobals())

it.each([
  [true, "auto"],
  [false, "smooth"],
] as const)("asked for less motion: %s, scrolls %s", (less, how) => {
  vi.stubGlobal("window", {
    matchMedia: (q: string) => ({ matches: less && q === "(prefers-reduced-motion: reduce)" }),
  })
  expect(reducedMotion()).toBe(less)
  expect(scrollBehavior()).toBe(how)
})

it("moves as usual where the computer can't be asked", () => {
  vi.stubGlobal("window", {})
  expect(reducedMotion()).toBe(false)
})
