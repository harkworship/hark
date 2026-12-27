import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}))

import { PIECE_NAME, type PieceId } from "@/desks/model"
import { TOUR_STEPS } from "./tour"

describe("the tour's stops", () => {
  it("has six, ending in the middle of the screen", () => {
    expect(TOUR_STEPS.map((s) => s.id)).toEqual([
      "schedule",
      "preview",
      "heard",
      "finder",
      "slides",
      "keys",
    ])
    const last = TOUR_STEPS.at(-1)!
    expect(last.target).toBeNull()
    expect(last.keep).toBe(true)
  })

  it("calls each single piece by the name its desk gives it", () => {
    for (const step of TOUR_STEPS) {
      // The finder stop is about the keys, not the piece.
      if (step.id === "finder" || step.target?.length !== 1) continue
      const id = /^\[data-piece="(\w+)"\]$/.exec(step.target[0])?.[1] as PieceId | undefined
      if (id) expect(step.title).toBe(PIECE_NAME[id])
    }
    expect(TOUR_STEPS.find((s) => s.id === "heard")!.title).toBe("Heard today")
    expect(TOUR_STEPS.find((s) => s.id === "preview")!.title).toBe("Preview and On screen")
  })

  it("lists the keys each stop is about, with the default labels", () => {
    const keys = (id: string) => TOUR_STEPS.find((s) => s.id === id)!.keys!().flatMap((r) => r.keys)
    expect(keys("schedule")).toEqual(["PgUp", "PgDn"])
    expect(keys("preview")).toEqual(["Space", "B", "C"])
    expect(keys("heard")).toEqual(["Shift Enter", "Alt Enter"])
    expect(keys("finder")).toEqual(["Ctrl K", "Ctrl J", "Ctrl L"])
    expect(keys("slides")).toEqual(["←", "→", "↑", "↓", "Home", "End"])
    expect(keys("keys")).toEqual(["?", "Alt 1–9", "Alt E"])
  })
})
