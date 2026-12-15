import { describe, expect, it, beforeEach } from "vitest"
import {
  guidance,
  closestPoint,
  shouldRefresh,
  capTranscript,
  retryDelayMs,
  MAX_TRANSCRIPT_CHARS,
  REFRESH_MIN_NEW_WORDS,
  REFRESH_MIN_INTERVAL_MS,
  useSermonSummaryStore,
} from "./sermon-summary-store"

describe("shouldRefresh", () => {
  const now = 1_000_000

  it("returns false while a refresh is already in flight, even when both gates pass", () => {
    expect(
      shouldRefresh(
        { status: "updating", lastUpdatedAt: null, wordCountAtLastRun: 0, failedAt: null },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(false)
  })

  it("returns false at 149 new words (one below the minimum)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 0, failedAt: null },
        now,
        REFRESH_MIN_NEW_WORDS - 1,
      ),
    ).toBe(false)
  })

  it("returns true at exactly 150 new words on the first run (lastUpdatedAt null)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 0, failedAt: null },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(true)
  })

  it("returns false 59 seconds after the last run even when word count is sufficient", () => {
    const lastUpdatedAt = now - (REFRESH_MIN_INTERVAL_MS - 1_000)
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt, wordCountAtLastRun: 0, failedAt: null },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(false)
  })

  it("returns true 60 seconds or more after the last run with sufficient new words", () => {
    const lastUpdatedAt = now - REFRESH_MIN_INTERVAL_MS
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt, wordCountAtLastRun: 0, failedAt: null },
        now,
        REFRESH_MIN_NEW_WORDS,
      ),
    ).toBe(true)
  })

  it("counts new words relative to wordCountAtLastRun (449 - 300 = 149 → false)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 300, failedAt: null },
        now,
        449,
      ),
    ).toBe(false)
  })

  it("waits a minute after a failed rewrite before it tries by itself", () => {
    const s = { status: "error", lastUpdatedAt: null, wordCountAtLastRun: 0 } as const
    const words = REFRESH_MIN_NEW_WORDS
    expect(shouldRefresh({ ...s, failedAt: now - REFRESH_MIN_INTERVAL_MS + 1 }, now, words)).toBe(
      false,
    )
    expect(shouldRefresh({ ...s, failedAt: now - REFRESH_MIN_INTERVAL_MS }, now, words)).toBe(true)
  })

  it("counts new words relative to wordCountAtLastRun (450 - 300 = 150 → true)", () => {
    expect(
      shouldRefresh(
        { status: "idle", lastUpdatedAt: null, wordCountAtLastRun: 300, failedAt: null },
        now,
        450,
      ),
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
    store.setError("Hark Cloud is down")

    const s = useSermonSummaryStore.getState()
    expect(s.status).toBe("error")
    expect(s.errorMessage).toBe("Hark Cloud is down")
    // The previous summary must survive
    expect(s.summaryText).toBe("Prior summary.")
    expect(s.paragraphs).toEqual(["Prior summary."])
  })

  it("reset clears content fields, keeps enabled and gives the next sermon its own deck id", async () => {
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
    // A second sermon's deck must not replace the first one's.
    expect(s.presentationId).not.toBe(idBefore)
    expect(s.presentationId).toBeTruthy()
  })
})

describe("the operator's points", () => {
  const store = () => useSermonSummaryStore.getState()
  const theirs = () => store().mine.map((m) => m !== null)
  const snapshot = () => ({
    paragraphs: store().paragraphs,
    mine: store().mine,
    dropped: store().dropped,
    ids: store().ids,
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
      ["Grace comes first", "The offering supports the building fund, this month.", "Love wins"],
      500,
      2,
    )
    expect(store().paragraphs).toEqual(["Grace comes first", "Love wins"])
    // The prior summary sent next time leaves it out too.
    expect(store().summaryText).toBe("Grace comes first\n\nLove wins")
  })

  it("does not take an unrelated point for one the operator edited", () => {
    store().applyResult("x", ["Jesus heals Susan's daughter", "Faith answers grace"], 300, 1)
    store().editPoint(
      0,
      "Jesus heals Susan's daughter",
      "Jesus heals Susan\u2019s daughter at home",
    )
    store().applyResult(
      "x",
      [
        "Jesus heals James's daughter",
        "Jesus heals Susan's daughter at home",
        "Faith answers grace",
      ],
      500,
      2,
    )
    expect(store().paragraphs).toEqual([
      "Jesus heals James's daughter",
      "Jesus heals Susan\u2019s daughter at home",
      "Faith answers grace",
    ])
    expect(theirs()).toEqual([false, true, false])
  })

  it("does not hide an unrelated point like one the operator dropped", () => {
    store().applyResult("x", ["Jesus heals Susan's daughter", "Faith answers grace"], 300, 1)
    store().dropPoint(0, "Jesus heals Susan's daughter")
    store().applyResult("x", ["Jesus heals James's daughter", "Faith answers grace"], 500, 2)
    expect(store().paragraphs).toEqual(["Jesus heals James's daughter", "Faith answers grace"])
  })

  it("leaves out a second copy of the wording the operator replaced", () => {
    store().editPoint(0, "one", "First, mine")
    store().applyResult("x", ["First, mine", "One.", "TWO"], 500, 2)
    expect(store().paragraphs).toEqual(["First, mine", "TWO"])
    expect(theirs()).toEqual([true, false])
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
    expect(store().ids).toEqual(before.ids)
    expect(theirs()).toEqual([false, false, true])
    expect(store().dropped).toEqual([])
  })

  it("keeps each point's id through edits, drops, adds and rewrites", () => {
    const [one, two, three] = store().ids
    expect(new Set([one, two, three]).size).toBe(3)
    store().editPoint(2, "three", "Third, mine")
    expect(store().ids).toEqual([one, two, three])
    store().dropPoint(0, "one")
    expect(store().ids).toEqual([two, three])
    store().addPoint("Last")
    const last = store().ids[2]
    expect([one, two, three]).not.toContain(last)
    // A rewrite keeps the id of a point with the same words, and a kept point
    // of the operator's keeps its own.
    store().applyResult("x", ["two"], 500, 2)
    expect(store().paragraphs).toEqual(["two", "Third, mine", "Last"])
    expect(store().ids).toEqual([two, three, last])
  })

  it("matches ids to points by their words, not their place", () => {
    const [one, two, three] = store().ids
    store().applyResult("x", ["one", "new", "two", "three"], 500, 2)
    const ids = store().ids
    expect([ids[0], ids[2], ids[3]]).toEqual([one, two, three])
    expect([one, two, three]).not.toContain(ids[1])
    // Reworded words take a new id rather than the old one at their place.
    store().applyResult("x", ["one", "new", "Two, reworded", "three"], 700, 3)
    expect(store().ids[2]).not.toBe(two)
  })

  it("gives words more than one point shares a new id", () => {
    const [one, , three] = store().ids
    store().applyResult("x", ["one", "one", "three"], 500, 2)
    const ids = store().ids
    expect(ids).not.toContain(one)
    expect(ids[0]).not.toBe(ids[1])
    expect(ids[2]).toBe(three)
  })

  it("keeps the operator's point id when a rewrite holds it, by its words or the ones it replaced", () => {
    const [one, , three] = store().ids
    store().editPoint(2, "three", "Third, mine")
    store().applyResult("x", ["one", "Third, mine", "new"], 500, 2)
    expect(store().paragraphs).toEqual(["one", "Third, mine", "new"])
    expect(store().ids.slice(0, 2)).toEqual([one, three])
    expect([one, three]).not.toContain(store().ids[2])

    // The rewrite wrote Hark's old wording back. It is still their point.
    store().applyResult("x", ["one", "three", "newer"], 700, 3)
    expect(store().paragraphs).toEqual(["one", "Third, mine", "newer"])
    expect(store().ids.slice(0, 2)).toEqual([one, three])
  })

  it("keeps the operator's point id when it is put back after a rewrite left it out", () => {
    const [one, , three] = store().ids
    store().editPoint(2, "three", "Third, mine")
    store().applyResult("x", ["one", "new"], 500, 2)
    expect(store().paragraphs).toEqual(["one", "new", "Third, mine"])
    expect(store().ids[0]).toBe(one)
    expect(store().ids[2]).toBe(three)
    expect([one, three]).not.toContain(store().ids[1])
  })

  it("keeps the id of Hark's point whose text matches one of the operator's with no words in it", () => {
    // Text with no words is never taken for the operator's wording, so both
    // can stand side by side, and each keeps its own id.
    store().reset()
    store().applyResult("x", ["\u2014", "two"], 300, 1)
    const [hark, other] = store().ids
    store().editPoint(1, "two", "\u2014")
    expect(store().mine).toEqual([null, { replaced: "two" }])
    store().applyResult("x", ["\u2014", "new"], 500, 2)
    expect(store().paragraphs).toEqual(["\u2014", "\u2014", "new"])
    expect(store().mine).toEqual([null, { replaced: "two" }, null])
    expect(store().ids.slice(0, 2)).toEqual([hark, other])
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

describe("bringBackDropped", () => {
  const store = () => useSermonSummaryStore.getState()
  const first = "Grace comes first in every story we tell."
  const second = "Prayer keeps us close to God each day."

  beforeEach(() => {
    store().reset()
    store().applyResult(`${first}\n\n${second}`, [first, second], 300, 1)
  })

  it("puts dropped points back at the end as Hark's own, and forgets the drops", () => {
    store().dropPoint(0, first)
    expect(store().bringBackDropped()).toBe(1)
    expect(store().paragraphs).toEqual([second, first])
    expect(store().dropped).toEqual([])
    expect(store().ids).toHaveLength(2)
  })

  it("brings only the operator's wording back for a dropped edit", () => {
    const mine = "Grace comes first in every story we tell, always."
    store().editPoint(0, first, mine)
    store().dropPoint(0, mine)
    expect(store().bringBackDropped()).toBe(1)
    expect(store().paragraphs).toEqual([second, mine])
  })

  it("returns 0 when nothing was dropped", () => {
    expect(store().bringBackDropped()).toBe(0)
    expect(store().paragraphs).toEqual([first, second])
  })
})

describe("closestPoint", () => {
  const sermon = [
    "God's grace comes before anything we do, and it is free.",
    "Faith is how we answer God's grace, and it shows in what we do.",
    "This month the offering supports our building fund",
  ]

  it("finds a point written back in other words", () => {
    expect(closestPoint("The offering supports the building fund this month", sermon)).toBe(2)
    expect(
      closestPoint("Faith is how we answer God's grace, and it shows in what we do.", sermon),
    ).toBe(1)
  })

  it("finds nothing for a point that is not there", () => {
    expect(closestPoint("Prayer keeps us close", sermon)).toBe(-1)
  })

  it("takes the closest of two alike points, not the first", () => {
    expect(
      closestPoint("Jesus heals Susan's daughter", [
        "Jesus heals James's daughter",
        "Jesus heals Susan's daughter at home",
        "Jesus heals Susan's son",
      ]),
    ).toBe(1)
  })
})

describe("capTranscript", () => {
  it("leaves a short transcript whole", () => {
    expect(capTranscript("grace comes first")).toBe("grace comes first")
  })

  it("keeps the most recent part, starting at a word", () => {
    const text = Array.from({ length: 6000 }, (_, i) => `word${i}`).join(" ")
    const capped = capTranscript(text)
    expect(capped.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    expect(capped.length).toBeGreaterThan(MAX_TRANSCRIPT_CHARS - 12)
    expect(capped.endsWith("word5999")).toBe(true)
    // The cut never leaves half a word at the start.
    expect(capped).toMatch(/^word\d+ /)
    expect(text.endsWith(` ${capped}`)).toBe(true)
  })

  it("keeps a whole word that the cut lands right before", () => {
    expect(capTranscript("aaaa bbbb cccc", 9)).toBe("bbbb cccc")
  })
})

describe("retryDelayMs", () => {
  it("backs off 1, 2, 4 and then 8 minutes", () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => retryDelayMs(n) / 60_000)).toEqual([1, 2, 4, 8, 8, 8])
  })

  it("holds a rewrite back for the back-off after a failure", () => {
    const failedAt = 1_000_000
    const s = { status: "error" as const, lastUpdatedAt: null, wordCountAtLastRun: 0, failedAt }
    expect(shouldRefresh({ ...s, failures: 3 }, failedAt + 3 * 60_000, 200)).toBe(false)
    expect(shouldRefresh({ ...s, failures: 3 }, failedAt + 4 * 60_000, 200)).toBe(true)
  })
})
