import { describe, expect, it, beforeEach } from "vitest"
import {
  guidance,
  samePoint,
  shouldRefresh,
  REFRESH_MIN_NEW_WORDS,
  REFRESH_MIN_INTERVAL_MS,
  useSermonSummaryStore,
} from "./sermon-summary-store"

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
      shouldRefresh({ status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 300 }, now, 449),
    ).toBe(false)
  })

  it("counts new words relative to wordCountAtLastRun (450 - 300 = 150 → true)", () => {
    expect(
      shouldRefresh({ status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 300 }, now, 450),
    ).toBe(true)
  })
})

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
    // The previous summary must survive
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

describe("the operator's points", () => {
  const store = () => useSermonSummaryStore.getState()
  const theirs = () => store().mine.map((m) => m !== null)
  const snapshot = () => ({
    paragraphs: store().paragraphs,
    mine: store().mine,
    dropped: store().dropped,
  })

  beforeEach(() => {
    store().reset()
    store().applyResult("one\n\ntwo\n\nthree", ["one", "two", "three"], 300, 1)
  })

  it("edits a point and marks it as the operator's", () => {
    const before = store().revision
    expect(store().editPoint(1, "two", "  Two, in my words  ")).toBe(true)
    expect(store().paragraphs).toEqual(["one", "Two, in my words", "three"])
    expect(store().mine).toEqual([null, { replaced: "two" }, null])
    expect(store().summaryText).toBe("one\n\nTwo, in my words\n\nthree")
    expect(store().revision).toBe(before + 1)
  })

  it("refuses an edit to a point that changed, or an empty one", () => {
    expect(store().editPoint(1, "old two", "mine")).toBe(false)
    expect(store().editPoint(1, "two", "   ")).toBe(false)
    expect(store().paragraphs).toEqual(["one", "two", "three"])
  })

  it("keeps the operator's wording through a rewrite", () => {
    store().editPoint(0, "one", "First, mine")
    store().applyResult("x", ["ONE", "TWO", "THREE", "FOUR"], 500, 2)
    expect(store().paragraphs).toEqual(["First, mine", "TWO", "THREE", "FOUR"])
    expect(theirs()).toEqual([true, false, false, false])
    expect(store().summaryText).toBe("First, mine\n\nTWO\n\nTHREE\n\nFOUR")
  })

  it("keeps an edited point a shorter rewrite left out, at the end", () => {
    store().editPoint(2, "three", "Third, mine")
    store().applyResult("x", ["ONE"], 500, 2)
    expect(store().paragraphs).toEqual(["ONE", "Third, mine"])
    expect(theirs()).toEqual([false, true])
  })

  it("keeps an edit with its own point when a rewrite adds one in front of it", () => {
    store().applyResult(
      "x",
      ["Grace comes first", "Faith answers grace", "Love follows faith"],
      300,
      1,
    )
    store().editPoint(1, "Faith answers grace", "Faith is our answer to grace")
    store().applyResult(
      "x",
      [
        "Grace comes first",
        "Prayer keeps us close to God",
        "Faith answers grace",
        "Love follows faith",
      ],
      500,
      2,
    )
    expect(store().paragraphs).toEqual([
      "Grace comes first",
      "Prayer keeps us close to God",
      "Faith is our answer to grace",
      "Love follows faith",
    ])
    expect(theirs()).toEqual([false, false, true, false])
  })

  it("puts back an edited point the rewrite left out without overwriting a new one", () => {
    store().editPoint(1, "two", "Second, mine")
    store().applyResult("x", ["ONE", "NEW", "THREE"], 500, 2)
    expect(store().paragraphs).toEqual(["ONE", "Second, mine", "NEW", "THREE"])
    expect(theirs()).toEqual([false, true, false, false])
  })

  it("keeps a dropped point out when a rewrite writes it back", () => {
    store().applyResult(
      "x",
      ["Grace comes first", "The offering supports the building fund this month", "Love wins"],
      300,
      1,
    )
    store().dropPoint(1, "The offering supports the building fund this month")
    store().applyResult(
      "x",
      ["Grace comes first", "This month the offering supports our building fund", "Love wins"],
      500,
      2,
    )
    expect(store().paragraphs).toEqual(["Grace comes first", "Love wins"])
    // The prior summary sent next time leaves it out too.
    expect(store().summaryText).toBe("Grace comes first\n\nLove wins")
  })

  it("keeps out Hark's wording under an edited point that was dropped", () => {
    store().editPoint(0, "one", "First, mine")
    store().dropPoint(0, "First, mine")
    expect(store().dropped).toEqual(["First, mine", "one"])
    store().applyResult("x", ["ONE", "TWO"], 500, 2)
    expect(store().paragraphs).toEqual(["TWO"])
  })

  it("tells the model which points to keep and which to leave out", () => {
    store().editPoint(0, "one", "First, mine")
    store().dropPoint(1, "two")
    store().addPoint("A closing word")
    expect(guidance(store())).toEqual({
      keep: ["First, mine", "A closing word"],
      leaveOut: ["two"],
    })
  })

  it("takes the rewrite as is when nothing was edited", () => {
    store().applyResult("ONE\n\nTWO", ["ONE", "TWO"], 500, 2)
    expect(store().summaryText).toBe("ONE\n\nTWO")
    expect(store().mine).toEqual([null, null])
  })

  it("drops a point and puts it back on Undo", () => {
    store().editPoint(2, "three", "Third, mine")
    const before = snapshot()
    expect(store().dropPoint(0, "one")).toBe(true)
    expect(store().paragraphs).toEqual(["two", "Third, mine"])
    expect(theirs()).toEqual([false, true])
    expect(store().dropped).toEqual(["one"])

    expect(store().restorePoints(before, store().paragraphs)).toBe(true)
    expect(store().paragraphs).toEqual(["one", "two", "Third, mine"])
    expect(theirs()).toEqual([false, false, true])
    expect(store().dropped).toEqual([])
  })

  it("will not undo over a rewrite that landed since", () => {
    const before = snapshot()
    store().dropPoint(0, "one")
    const after = store().paragraphs
    store().applyResult("x", ["NEW"], 500, 2)
    expect(store().restorePoints(before, after)).toBe(false)
    expect(store().paragraphs).toEqual(["NEW"])
  })

  it("adds the operator's own point at the end", () => {
    expect(store().addPoint("  A closing word ")).toBe(true)
    expect(store().addPoint(" ")).toBe(false)
    expect(store().paragraphs.at(-1)).toBe("A closing word")
    expect(store().mine.at(-1)).toEqual({ replaced: null })
  })

  it("forgets whose points were whose, and what was dropped, on reset", () => {
    store().editPoint(0, "one", "mine")
    store().dropPoint(1, "two")
    store().reset()
    expect(store().mine).toEqual([])
    expect(store().dropped).toEqual([])
  })
})

describe("samePoint", () => {
  it("matches a point written back in other words", () => {
    expect(
      samePoint(
        "The offering supports the building fund this month",
        "This month the offering supports our building fund",
      ),
    ).toBe(true)
    expect(samePoint("ONE", "one")).toBe(true)
  })

  it("tells apart two points of the same sermon", () => {
    expect(
      samePoint(
        "God's grace comes before anything we do, and it is free.",
        "Faith is how we answer God's grace, and it shows in what we do.",
      ),
    ).toBe(false)
    expect(samePoint("one", "two")).toBe(false)
  })
})
