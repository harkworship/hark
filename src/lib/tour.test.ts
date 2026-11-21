import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { TOUR_STEPS } from "./tour"

describe("the tour's timer line", () => {
  it("says the timer starts when Sermon starts listening, as the timer piece does", () => {
    const body = TOUR_STEPS.find((s) => s.id === "timer")!.body
    expect(body).toContain("when Sermon starts listening")
    expect(body).not.toContain("turned on")
  })
})
