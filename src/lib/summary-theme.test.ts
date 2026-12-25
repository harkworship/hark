import { describe, expect, it } from "vitest"
import type { PresentationTheme, SlideMaster, TextElement } from "@/types"
import { BUILTIN_SUMMARY_THEMES, ALL_BUILTIN_THEMES } from "./builtin-presentation-themes"
import { fitPoint, summaryToPresentation } from "./summary-presentation"
import { isPresentationTheme } from "./saved-shape"
import {
  copyThemeName,
  deckMaster,
  fillRoles,
  pickSummaryTheme,
  pointSizeOf,
  presentationThemes,
  resolveSummaryTheme,
  roleElement,
  rolesOf,
  summaryThemes,
  titleLine,
  withNumberMode,
  withTitleMode,
} from "./summary-theme"

const notes = BUILTIN_SUMMARY_THEMES.find((t) => t.id === "builtin-sum-notes")!
const NOTES: SlideMaster = notes.master
const fill = { text: "Grace first.", fontSize: 52, number: 3, title: "Rest" }
const textsOf = (els: { type: string }[]) => els.filter((e): e is TextElement => e.type === "text")

describe("summary roles", () => {
  it("fills the point, the title and the number, and leaves Off roles out", () => {
    const withTitle = withNumberMode(withTitleMode(NOTES, "top"), "with-title")
    const els = fillRoles(withTitle, "s1", fill)
    expect(els.map((e) => e.role).sort()).toEqual(["summaryPoint", "summaryTitle"])
    expect(els.find((e) => e.role === "summaryTitle")?.text.toLowerCase()).toBe("rest · point 3")

    const off = withNumberMode(withTitleMode(NOTES, "off"), "off")
    const bare = fillRoles(off, "s1", fill)
    expect(bare.map((e) => e.role)).toEqual(["summaryPoint"])
  })

  it("draws the big number behind the point at 8% opacity", () => {
    const big = withNumberMode(withTitleMode(NOTES, "top"), "big")
    const els = fillRoles(big, "s1", fill)
    const num = els.find((e) => e.role === "summaryNumber")!
    expect(num.text).toBe("3")
    expect(num.opacity).toBe(0.08)
    expect(els.indexOf(num)).toBeLessThan(els.findIndex((e) => e.role === "summaryPoint"))
  })

  it("needs the title on for With title", () => {
    const off = withTitleMode(NOTES, "off")
    expect(rolesOf(withNumberMode(off, "with-title")).number).toBe("off")
    const on = withTitleMode(NOTES, "bottom")
    expect(rolesOf(withNumberMode(on, "with-title")).number).toBe("with-title")
    expect(rolesOf(withTitleMode(withNumberMode(on, "with-title"), "off")).number).toBe("off")
  })

  it("says Point N with no 'of N'", () => {
    const line = titleLine({ title: "top", number: "with-title" }, "Rest", 2)
    expect(line).toBe("Rest · Point 2")
    expect(line).not.toMatch(/ of /)
    expect(titleLine({ title: "top", number: "with-title" }, "", 4)).toBe("Point 4")
  })

  it("keeps the same Point N on every part of a long point", () => {
    const master = withNumberMode(withTitleMode(NOTES, "top"), "with-title")
    const long = "A sentence that runs on and on to fill the slide. ".repeat(14).trim()
    const deck = summaryToPresentation("d", ["Short.", long], ["a", "b"], master, 1, "x", "Rest")
    const second = deck.slides.filter((s) => s.id.startsWith("d-b"))
    expect(second.length).toBeGreaterThan(1)
    for (const s of second) {
      const title = textsOf(s.elements).find((e) => e.role === "summaryTitle")
      expect(title?.text.toLowerCase()).toBe("rest · point 2")
    }
  })

  it("fits from the Point text role's size and keeps the same ratio", () => {
    const point = roleElement(NOTES, "summaryPoint")!
    const bigger: SlideMaster = {
      ...NOTES,
      elements: NOTES.elements.map((e) =>
        e.id === point.id && e.type === "text" ? { ...e, fontSize: 80 } : e,
      ),
    }
    expect(pointSizeOf(bigger, 52)).toBe(80)
    const long = "One very long sentence without any stop ".repeat(30).trim()
    const parts = fitPoint(long, 80)
    expect(parts[0].fontSize).toBeGreaterThanOrEqual(Math.round(80 * (36 / 52)))
    expect(parts[0].fontSize).toBeLessThanOrEqual(80)
  })

  it("keeps role boxes off the deck's master", () => {
    const church: TextElement = { ...roleElement(NOTES, "summaryPoint")!, role: "footer" }
    const signed = { ...NOTES, elements: [...NOTES.elements, { ...church, text: "Grace Chapel" }] }
    expect(textsOf(deckMaster(signed).elements).map((e) => e.text)).toEqual(["Grace Chapel"])
  })
})

describe("summary theme choice", () => {
  const custom: PresentationTheme = {
    ...notes,
    id: "mine",
    name: "Mine",
    builtin: false,
    kind: "summary",
  }
  const themes = [...ALL_BUILTIN_THEMES, custom]

  it("uses the pick, else the Settings pick, else Notes", () => {
    expect(pickSummaryTheme(themes, "mine", "")?.id).toBe("mine")
    expect(pickSummaryTheme(themes, null, "mine")?.id).toBe("mine")
    expect(pickSummaryTheme(themes, null, "")?.id).toBe("builtin-sum-notes")
    expect(pickSummaryTheme(themes, "gone", "gone")?.id).toBe("builtin-sum-notes")
  })

  it("does not take a slide theme as a summary theme", () => {
    const slide = ALL_BUILTIN_THEMES.find((t) => !t.kind || t.kind === "presentation")!
    expect(resolveSummaryTheme(themes, slide.id)?.id).toBe("builtin-sum-notes")
  })

  it("splits themes by kind and treats a theme with no kind as a slide theme", () => {
    const old = { ...custom, id: "old", kind: undefined }
    const all = [...themes, old]
    expect(summaryThemes(all).map((t) => t.id)).toContain("mine")
    expect(presentationThemes(all).map((t) => t.id)).toContain("old")
    expect(presentationThemes(all).map((t) => t.id)).not.toContain("mine")
  })

  it("names copies Notes copy, then Notes copy 2", () => {
    expect(copyThemeName("Notes", [])).toBe("Notes copy")
    expect(copyThemeName("Notes", [{ name: "Notes copy" }])).toBe("Notes copy 2")
  })

  it("loads an old theme file with no kind and no summary roles", () => {
    const old = { ...notes, kind: undefined, master: { ...notes.master, summary: undefined } }
    expect(isPresentationTheme(old)).toBe(true)
    expect(isPresentationTheme({ ...notes, kind: "summary" })).toBe(true)
    // A value this Hark doesn't know reads as off instead of losing the library.
    const odd = { ...notes, master: { ...notes.master, summary: { title: "side", number: 1 } } }
    expect(isPresentationTheme(odd)).toBe(true)
    expect(rolesOf(odd.master as never)).toMatchObject({ title: "off", number: "off" })
    expect(isPresentationTheme({ ...notes, master: { ...notes.master, summary: "top" } })).toBe(
      false,
    )
  })
})
