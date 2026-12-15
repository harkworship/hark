import { describe, expect, it } from "vitest"
import type { SlideMaster } from "@/types"
import { BUILTIN_SUMMARY_THEMES } from "./builtin-presentation-themes"
import { darkenSummary, judgeSummary, shadeOf } from "./summary-readability"
import { roleElement } from "./summary-theme"

const notes = BUILTIN_SUMMARY_THEMES.find((t) => t.id === "builtin-sum-notes")!.master
const fill = { text: "Grace comes first.", fontSize: 52, number: 1, title: "Rest" }
const onColour = (colour: string): SlideMaster => ({
  ...notes,
  background: { type: "solid", color: colour, gradient: null, image: null },
  elements: notes.elements.map((e) => (e.type === "text" ? { ...e, color: "#ffffff" } : e)),
})

describe("summary readability", () => {
  it("passes the built-in Notes theme", () => {
    expect(judgeSummary(notes, fill)?.ok).toBe(true)
  })

  it("calls white text on a mid grey hard to read", () => {
    expect(judgeSummary(onColour("#909090"), fill)?.ok).toBe(false)
  })

  it("darkening lays a 30% shade first, then 20% more each press, and stops at 80%", () => {
    let m = onColour("#909090")
    expect(shadeOf(m)).toBe(0)
    m = darkenSummary(m)
    expect(shadeOf(m)).toBeCloseTo(0.3)
    for (let i = 0; i < 10; i++) m = darkenSummary(m)
    expect(shadeOf(m)).toBeCloseTo(0.8)
    expect(roleElement(m, "summaryPoint")).not.toBeNull()
  })

  it("a darker shade can make a hard sample readable", () => {
    let m = onColour("#909090")
    expect(judgeSummary(m, fill)?.ok).toBe(false)
    for (let i = 0; i < 4; i++) m = darkenSummary(m)
    expect(judgeSummary(m, fill)?.ok).toBe(true)
  })

  it("can't judge a picture that has not loaded", () => {
    const m: SlideMaster = {
      ...notes,
      background: {
        type: "image",
        color: "#000000",
        gradient: null,
        image: { src: "x.png", fit: "cover" },
      } as never,
    }
    expect(judgeSummary(m, fill, null)).toBeNull()
  })
})
