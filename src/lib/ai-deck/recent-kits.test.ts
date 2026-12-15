// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import { recentKits, rememberKit } from "./recent-kits"

describe("recent kits", () => {
  beforeEach(() => localStorage.clear())

  it("keeps the last three kits, newest first", () => {
    for (const k of ["linocut", "collage", "luminist", "engraving"] as const) rememberKit(k)
    expect(recentKits()).toEqual(["engraving", "luminist", "collage"])
  })

  it("ignores storage it can't read", () => {
    localStorage.setItem("hark.builder.recentKits", "{not json")
    expect(recentKits()).toEqual([])
    localStorage.setItem("hark.builder.recentKits", JSON.stringify(["linocut", "gone", 3]))
    expect(recentKits()).toEqual(["linocut"])
  })
})
