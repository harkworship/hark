import { beforeEach, describe, expect, it, vi } from "vitest"
import { island } from "@/engine/island"
import { saveOrReport } from "./saved-store"

describe("a save that fails", () => {
  beforeEach(() => {
    island.reset()
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  const detail = async (reason: string) => {
    await saveOrReport("decks", "presentations", () => Promise.reject(reason))
    return island.get().errors.map((n) => n.detail)
  }

  it.each([
    ["No space left on device", "No space left on device. Recent changes"],
    [
      "Hark couldn't save this deck: the disk is full. Free some space, then try again.",
      "Free some space, then try again. Recent changes",
    ],
  ])("ends the reason with one full stop: %s", async (reason, words) => {
    const said = await detail(reason)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain(words)
  })

  it("takes its message away once a save works, and leaves the other files' messages", async () => {
    const full = () => Promise.reject("No space left on device")
    await saveOrReport("decks", "presentations", full)
    await saveOrReport("schedule", "schedule", full)

    await saveOrReport("decks", "presentations", () => Promise.resolve())
    expect(island.get().errors.map((n) => n.title)).toEqual(["Could not save the schedule"])
  })
})
