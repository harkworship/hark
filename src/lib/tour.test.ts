import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { PIECE_NAME, type PieceId } from "@/desks/model"
import { TOUR_STEPS } from "./tour"

describe("the tour's timer line", () => {
  it("says the timer starts when Sermon starts listening, as the timer piece does", () => {
    const body = TOUR_STEPS.find((s) => s.id === "timer")!.body
    expect(body).toContain("when Sermon starts listening")
    expect(body).not.toContain("turned on")
  })
})

describe("the tour's piece names", () => {
  it("call each piece by the name its desk gives it", () => {
    for (const step of TOUR_STEPS) {
      // The finder step is about the shortcut, not the piece.
      if (step.id === "finder") continue
      const id = /^\[data-piece="(\w+)"\]$/.exec(step.target)?.[1] as PieceId | undefined
      if (id) expect(step.title).toBe(PIECE_NAME[id])
    }
    expect(TOUR_STEPS.find((s) => s.id === "heard")!.title).toBe("Heard today")
  })
})
