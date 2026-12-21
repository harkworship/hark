import { describe, expect, it } from "vitest"
import { numberHymnalOn, primaryOfFamily, visibleHymnals } from "@/lib/hymnal-visibility"
import type { HymnalInfo } from "@/types"

const h = (slug: string, family: string | null, sortOrder: number, builtin = true): HymnalInfo => ({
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

describe("hymnals turned off", () => {
  it("leaves off hymnals out of the picker", () => {
    expect(visibleHymnals(HYMNALS, ["popular", "user-x"]).map((x) => x.slug)).toEqual([
      "sda",
      "nkekaho",
    ])
  })

  it("with the family primary off, the next member still on takes its place", () => {
    expect(visibleHymnals(HYMNALS, ["sda"]).map((x) => x.slug)).toEqual([
      "popular",
      "sda-twi",
      "nkekaho",
      "user-x",
    ])
    expect(primaryOfFamily(HYMNALS, "sda", ["sda"])).toBe("sda-twi")
  })

  it("numbers stay with the preferred hymnal while it is on", () => {
    expect(numberHymnalOn(HYMNALS, "sda", ["popular"])).toBe("sda")
  })

  it("numbers go to the preferred one's family when it is off", () => {
    expect(numberHymnalOn(HYMNALS, "sda", ["sda"])).toBe("sda-twi")
  })

  it("numbers go to the first hymnal still on when its family is off too", () => {
    expect(numberHymnalOn(HYMNALS, "sda", ["sda", "sda-twi"])).toBe("popular")
    expect(numberHymnalOn(HYMNALS, "popular", ["popular"])).toBe("sda")
  })

  it("with every hymnal off, numbers go nowhere", () => {
    expect(
      numberHymnalOn(
        HYMNALS,
        "sda",
        HYMNALS.map((x) => x.slug),
      ),
    ).toBeNull()
  })
})
