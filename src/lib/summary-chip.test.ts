import { describe, expect, it } from "vitest"
import { BUSY_SHOWS_AFTER_MS, summaryChip, type ChipInput } from "./summary-chip"

const base: ChipInput = {
  sermonOn: true,
  summariesOn: true,
  signedOut: false,
  cloudProblem: null,
  accountOffline: false,
  busySince: null,
  now: 1_000_000,
  micProblem: false,
}
const kind = (over: Partial<ChipInput>) => summaryChip({ ...base, ...over })?.kind ?? null

describe("summaryChip", () => {
  it("shows nothing when all is well", () => {
    expect(kind({})).toBeNull()
  })

  it("picks signed out, then used up, then offline, then busy", () => {
    const all = {
      signedOut: true,
      cloudProblem: "free_hour_used" as const,
      accountOffline: true,
      busySince: 0,
    }
    expect(kind(all)).toBe("signedOut")
    expect(kind({ ...all, signedOut: false })).toBe("freeUsed")
    expect(kind({ ...all, signedOut: false, cloudProblem: "allowance_used" })).toBe("stopped")
    expect(kind({ ...all, signedOut: false, cloudProblem: null })).toBe("offline")
    expect(kind({ ...all, signedOut: false, cloudProblem: null, accountOffline: false })).toBe(
      "busy",
    )
  })

  it("counts a failed rewrite with no answer as offline", () => {
    expect(kind({ cloudProblem: "offline" })).toBe("offline")
  })

  it("waits three minutes of busy replies", () => {
    const since = base.now - BUSY_SHOWS_AFTER_MS
    expect(kind({ busySince: since + 1 })).toBeNull()
    expect(kind({ busySince: since })).toBe("busy")
  })

  it("says the short forms", () => {
    expect(summaryChip({ ...base, cloudProblem: "free_hour_used" })?.short).toBe("Summary paused")
    expect(summaryChip({ ...base, cloudProblem: "allowance_used" })?.short).toBe("Summary paused")
    expect(summaryChip({ ...base, busySince: 0 })?.short).toBe("Busy")
    expect(summaryChip({ ...base, signedOut: true })?.short).toBe("Signed out")
    expect(summaryChip({ ...base, accountOffline: true })?.short).toBe("Offline")
  })

  it("hides while the mic problem shows, Sermon is off, or summaries are off", () => {
    const bad = { signedOut: true }
    expect(kind({ ...bad, micProblem: true })).toBeNull()
    expect(kind({ ...bad, sermonOn: false })).toBeNull()
    expect(kind({ ...bad, summariesOn: false })).toBeNull()
  })
})
