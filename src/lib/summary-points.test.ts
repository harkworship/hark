import { describe, expect, it } from "vitest"
import {
  deckMeta,
  deckPoints,
  followPoints,
  pointLabel,
  sameStale,
  slidePoint,
  staleNote,
  summaryPill,
  updatedAgo,
  type Tracked,
} from "./summary-points"

const tr = (id: string, text: string, key = id): Tracked => ({ id, key, text })

describe("followPoints", () => {
  it("keeps a key while the id stays", () => {
    const prev = [tr("a", "Grace comes first."), tr("b", "Prayer keeps us close.")]
    const { keys, gone } = followPoints(
      prev,
      ["Grace comes first.", "Prayer keeps us close."],
      ["a", "b"],
      [],
    )
    expect(keys).toEqual(["a", "b"])
    expect(gone).toEqual([])
  })

  it("gives a reworded point its old key, so its slide id stays", () => {
    const prev = [tr("a", "Grace comes first before anything we do.")]
    const { keys } = followPoints(
      prev,
      ["Grace comes first, before anything that we do."],
      ["new"],
      [],
    )
    expect(keys).toEqual(["a"])
  })

  it("keeps a key when a point is renumbered", () => {
    const prev = [tr("a", "Grace comes first."), tr("b", "Prayer keeps us close.")]
    const { keys } = followPoints(
      prev,
      ["Courage matters most today.", "Prayer keeps us close.", "Grace comes first."],
      ["x", "b", "a"],
      [],
    )
    expect(keys).toEqual(["x", "b", "a"])
  })

  it("says a point was merged when its words went into another", () => {
    const prev = [
      tr("a", "Grace comes first and saves us."),
      tr("b", "Prayer keeps us close to God."),
    ]
    const { keys, gone } = followPoints(
      prev,
      ["Prayer keeps us close to God, and grace comes first and saves us."],
      ["n"],
      [],
    )
    expect(keys).toHaveLength(1)
    expect(gone).toHaveLength(1)
    expect(gone[0]!.reason).toBe("merged")
    expect(gone[0]!.into).toBe(keys[0])
  })

  it("says a point was dropped when the operator dropped it", () => {
    const prev = [tr("a", "Grace comes first."), tr("b", "Prayer keeps us close.")]
    const { gone } = followPoints(prev, ["Prayer keeps us close."], ["b"], ["Grace comes first."])
    expect(gone).toEqual([{ key: "a", reason: "dropped", into: null }])
  })
})

describe("slide ids and labels", () => {
  const ids = ["d-a", "d-b", "d-b-part2", "d-c"]
  it("reads the key and part of a slide id", () => {
    expect(slidePoint("d", "d-b-part2")).toEqual({ key: "b", part: 2 })
    expect(slidePoint("d", "other-b")).toBeNull()
  })
  it("counts points, not slides", () => {
    expect(deckPoints("d", ids).keys).toEqual(["a", "b", "c"])
    expect(deckPoints("d", ids).parts.get("b")).toBe(2)
  })
  it("labels parts of a point and plain points", () => {
    expect(pointLabel("d", ids, "d-a")).toBe("Point 1")
    expect(pointLabel("d", ids, "d-b")).toBe("Point 2 · part 1 of 2")
    expect(pointLabel("d", ids, "d-b-part2")).toBe("Point 2 · part 2 of 2")
    expect(pointLabel("d", ids, "d-c")).toBe("Point 3")
    expect(pointLabel("d", ids, "zzz")).toBeNull()
  })
})

describe("what the footer and the island say", () => {
  it("names a merged point and where Next goes", () => {
    expect(staleNote({ slideId: "s", reason: "merged", into: 2, next: 3 })).toBe(
      "Merged into point 2. Next shows point 3.",
    )
  })
  it("names a dropped point", () => {
    expect(staleNote({ slideId: "s", reason: "dropped", into: null, next: 1 })).toBe(
      "Point dropped. Next shows point 1.",
    )
  })
  it("names older wording and an end", () => {
    expect(staleNote({ slideId: "s", reason: "older", into: null, next: null })).toBe(
      "Older wording. Nothing comes after it.",
    )
  })
  it("sets the pill", () => {
    expect(summaryPill(3, null)).toBe("Summary · point 3")
    expect(summaryPill(3, { slideId: "s", reason: "merged", into: 1, next: 2 })).toBe(
      "Summary · merged",
    )
    expect(summaryPill(3, { slideId: "s", reason: "dropped", into: null, next: 2 })).toBe(
      "Summary · dropped",
    )
    expect(summaryPill(3, { slideId: "s", reason: "older", into: null, next: 2 })).toBe(
      "Summary · older wording",
    )
  })
  it("compares stale notes", () => {
    const a = { slideId: "s", reason: "older", into: null, next: 2 } as const
    expect(sameStale(a, { ...a })).toBe(true)
    expect(sameStale(a, { ...a, next: 3 })).toBe(false)
    expect(sameStale(null, null)).toBe(true)
    expect(sameStale(a, null)).toBe(false)
  })
})

describe("the schedule row's meta", () => {
  const now = new Date(2026, 11, 15, 14, 0).getTime()
  const base = { points: 4, startedAt: null, earlier: false, now, locale: "en-GB" }
  it("says Updating with a Glacier dot while attached", () => {
    expect(deckMeta({ ...base, state: "updating" })).toEqual({
      text: "4 points · Updating",
      dot: "glacier",
    })
  })
  it("says Not updating with an amber dot in a cloud problem", () => {
    expect(deckMeta({ ...base, state: "problem" })).toEqual({
      text: "4 points · Not updating",
      dot: "amber",
    })
  })
  it("says only the count after End", () => {
    expect(deckMeta({ ...base, points: 1, state: "plain" })).toEqual({ text: "1 point", dot: null })
  })
  it("puts an earlier sermon's start first: the time today, else the date", () => {
    const today = new Date(2026, 11, 15, 9, 30).getTime()
    const before = new Date(2026, 11, 8, 9, 30).getTime()
    expect(deckMeta({ ...base, state: "plain", earlier: true, startedAt: today }).text).toMatch(
      /^0?9:30 · 4 points$/,
    )
    expect(deckMeta({ ...base, state: "plain", earlier: true, startedAt: before }).text).toBe(
      "8 Dec · 4 points",
    )
  })
})

describe("updatedAgo", () => {
  it("counts seconds, minutes and hours", () => {
    expect(updatedAgo(0, 40_000)).toBe("Updated 40 s ago")
    expect(updatedAgo(0, 180_000)).toBe("Updated 3 min ago")
    expect(updatedAgo(0, 2 * 3_600_000)).toBe("Updated 2 h ago")
  })
})
