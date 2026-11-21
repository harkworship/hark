import { describe, expect, it } from "vitest"
import { primaryOfFamily, visibleHymnals } from "@/lib/hymnal-visibility"
import type { HymnalInfo } from "@/types"

const h = (
  slug: string,
  family: string | null,
  sortOrder: number,
  builtin = true,
): HymnalInfo => ({
  slug,
  name: slug,
  language: "en",
  family,
  builtin,
  sortOrder,
  songCount: 1,
})

// The backend sorts by builtin DESC, sortOrder, name. Tests pass lists in that order.
const HYMNALS = [
  h("sda", "sda", 0),
  h("popular", null, 1),
  h("sda-twi", "sda", 2),
  h("nkekaho", null, 3),
  h("user-x", null, 100, false),
]

describe("visibleHymnals", () => {
  it("hides non-primary family members, keeps everything else in order", () => {
    expect(visibleHymnals(HYMNALS).map((x) => x.slug)).toEqual([
      "sda",
      "popular",
      "nkekaho",
      "user-x",
    ])
  })

  it("a lone family member is its own primary and stays visible", () => {
    const lone = [h("solo", "fam-a", 5)]
    expect(visibleHymnals(lone).map((x) => x.slug)).toEqual(["solo"])
  })
})

describe("primaryOfFamily", () => {
  it("maps a shadow slug to its family primary", () => {
    expect(primaryOfFamily(HYMNALS, "sda-twi")).toBe("sda")
  })

  it("is identity for primaries, family-less, and unknown slugs", () => {
    expect(primaryOfFamily(HYMNALS, "sda")).toBe("sda")
    expect(primaryOfFamily(HYMNALS, "popular")).toBe("popular")
    expect(primaryOfFamily(HYMNALS, "ghost")).toBe("ghost")
  })
})
