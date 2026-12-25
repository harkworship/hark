import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { pressedAt } from "./pressed-at"

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "performance"] }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The press being handled carries this time on its own clock. */
const handling = (timeStamp: number) => vi.stubGlobal("event", { timeStamp })

it("is when the press was made, not when the page got round to it", () => {
  handling(performance.now() - 700)
  expect(pressedAt()).toBe(Date.now() - 700)
})

it("is now when nothing was pressed, as for a command from the phone", () => {
  expect(pressedAt()).toBe(Date.now())
})

it.each([
  ["ahead of the page's", 5_000],
  ["minutes behind it", -600_000],
])("is now when the press's clock is %s", (_, off) => {
  handling(performance.now() + off)
  expect(pressedAt()).toBe(Date.now())
})
