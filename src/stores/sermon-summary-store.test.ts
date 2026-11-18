import { describe, expect, it, beforeEach } from "vitest"
import {
  shouldRefresh,
  REFRESH_MIN_NEW_WORDS,
  REFRESH_MIN_INTERVAL_MS,
} from "./sermon-summary-store"

/* -------------------------------------------------------------------------- */
/*  shouldRefresh — pure gate                                                  */
/* -------------------------------------------------------------------------- */

describe("shouldRefresh", () => {
  const now = 1_000_000

  it("returns false while a refresh is already in flight, even when both gates pass", () => {
    expect(
      shouldRefresh(
        { status: "updating", lastUpdatedAt: null, wordCountAtLastRun: 0 },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(false)
  })

  it("returns false at 149 new words (one below the minimum)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 0 },
        now,
        REFRESH_MIN_NEW_WORDS - 1,
      ),
    ).toBe(false)
  })

  it("returns true at exactly 150 new words on the first run (lastUpdatedAt null)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 0 },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(true)
  })

  it("returns false 59 seconds after the last run even when word count is sufficient", () => {
    const lastUpdatedAt = now - (REFRESH_MIN_INTERVAL_MS - 1_000)
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt, wordCountAtLastRun: 0 },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(false)
  })

  it("returns true 60 seconds or more after the last run with sufficient new words", () => {
    const lastUpdatedAt = now - REFRESH_MIN_INTERVAL_MS
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt, wordCountAtLastRun: 0 },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(true)
  })

  it("counts new words relative to wordCountAtLastRun (449 - 300 = 149 → false)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 300 },
        now,
        449,
      ),
    ).toBe(false)
  })

  it("counts new words relative to wordCountAtLastRun (450 - 300 = 150 → true)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 300 },
        now,
        450,
      ),
    ).toBe(true)
  })
})

/* -------------------------------------------------------------------------- */
/*  store actions                                                              */
/* -------------------------------------------------------------------------- */

describe("useSermonSummaryStore", () => {
  beforeEach(async () => {
    // Re-import fresh module state for each test
    const { useSermonSummaryStore } = await import("./sermon-summary-store")
    useSermonSummaryStore.getState().reset()
    // Also force enabled back to default for isolation
    useSermonSummaryStore.getState().setEnabled(false)
  })

  it("applyResult transitions status to idle and fills all content fields", async () => {
    const { useSermonSummaryStore } = await import("./sermon-summary-store")
    const store = useSermonSummaryStore.getState()

    store.setStatus("updating")
    store.applyResult("A great sermon.", ["A great sermon."], 250, 9_999_999)

    const s = useSermonSummaryStore.getState()
    expect(s.status).toBe("idle")
    expect(s.summaryText).toBe("A great sermon.")
    expect(s.paragraphs).toEqual(["A great sermon."])
    expect(s.wordCountAtLastRun).toBe(250)
    expect(s.lastUpdatedAt).toBe(9_999_999)
    expect(s.errorMessage).toBeNull()
  })

  it("setError keeps the prior summaryText and paragraphs, sets status to error", async () => {
    const { useSermonSummaryStore } = await import("./sermon-summary-store")
    const store = useSermonSummaryStore.getState()

    store.applyResult("Prior summary.", ["Prior summary."], 100, 1_000)
    store.setError("No OpenRouter API key")

    const s = useSermonSummaryStore.getState()
    expect(s.status).toBe("error")
    expect(s.errorMessage).toBe("No OpenRouter API key")
    // Previous summary must NOT be wiped
    expect(s.summaryText).toBe("Prior summary.")
    expect(s.paragraphs).toEqual(["Prior summary."])
  })

  it("reset clears content fields but preserves enabled and presentationId", async () => {
    const { useSermonSummaryStore } = await import("./sermon-summary-store")
    const store = useSermonSummaryStore.getState()

    store.setEnabled(true)
    const idBefore = useSermonSummaryStore.getState().presentationId

    store.applyResult("Some text.", ["Some text."], 200, 5_000)
    store.reset()

    const s = useSermonSummaryStore.getState()
    expect(s.summaryText).toBe("")
    expect(s.paragraphs).toEqual([])
    expect(s.wordCountAtLastRun).toBe(0)
    expect(s.lastUpdatedAt).toBeNull()
    expect(s.errorMessage).toBeNull()
    expect(s.status).toBe("idle")
    // Preserved
    expect(s.enabled).toBe(true)
    expect(s.presentationId).toBe(idBefore)
  })
})
