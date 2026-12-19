import { describe, expect, it } from "vitest"
import { autoNumbers, formatAutoNumber } from "./bullets"
import type { TextParagraph } from "@/types/presentation"

const p = (text: string, level: number, auto?: string, start?: number): TextParagraph => ({
  runs: [{ text }],
  level,
  bullet: auto ? { auto, start } : { char: "•" },
})

describe("formatAutoNumber", () => {
  it("covers the PowerPoint schemes", () => {
    expect(formatAutoNumber("arabicPeriod", 3)).toBe("3.")
    expect(formatAutoNumber("arabicParenR", 3)).toBe("3)")
    expect(formatAutoNumber("arabicParenBoth", 3)).toBe("(3)")
    expect(formatAutoNumber("arabicPlain", 3)).toBe("3")
    expect(formatAutoNumber("alphaLcPeriod", 2)).toBe("b.")
    expect(formatAutoNumber("alphaUcPeriod", 2)).toBe("B.")
    expect(formatAutoNumber("alphaLcParenR", 3)).toBe("c)")
    expect(formatAutoNumber("alphaUcParenR", 3)).toBe("C)")
    expect(formatAutoNumber("romanLcPeriod", 14)).toBe("xiv.")
    expect(formatAutoNumber("romanUcPeriod", 1994)).toBe("MCMXCIV.")
  })

  it("doubles letters after z the way PowerPoint does", () => {
    expect(formatAutoNumber("alphaLcPeriod", 26)).toBe("z.")
    expect(formatAutoNumber("alphaLcPeriod", 27)).toBe("aa.")
    expect(formatAutoNumber("alphaUcPeriod", 28)).toBe("BB.")
  })

  it("falls back to arabic with a period for a scheme it doesn't know", () => {
    expect(formatAutoNumber("thaiNumPeriod", 2)).toBe("2.")
  })
})

describe("autoNumbers", () => {
  it("continues across paragraphs at the same level", () => {
    const n = autoNumbers([
      p("a", 0, "arabicPeriod"),
      p("b", 0, "arabicPeriod"),
      p("c", 0, "arabicPeriod"),
    ])
    expect(n).toEqual([1, 2, 3])
  })

  it("restarts a nested list under each parent and keeps the parent count", () => {
    const n = autoNumbers([
      p("a", 0, "arabicPeriod"),
      p("a1", 1, "alphaLcPeriod"),
      p("a2", 1, "alphaLcPeriod"),
      p("b", 0, "arabicPeriod"),
      p("b1", 1, "alphaLcPeriod"),
    ])
    expect(n).toEqual([1, 1, 2, 2, 1])
  })

  it("restarts at `start` when the start changes, and after a plain paragraph at that level", () => {
    expect(autoNumbers([p("a", 0, "arabicPeriod"), p("b", 0, "arabicPeriod", 5)])).toEqual([1, 5])
    expect(autoNumbers([p("a", 0, "arabicPeriod"), p("x", 0), p("b", 0, "arabicPeriod")])).toEqual([
      1,
      null,
      1,
    ])
  })

  it("counts from a start above 1 and skips empty paragraphs", () => {
    const empty: TextParagraph = {
      runs: [{ text: "" }],
      level: 0,
      bullet: { auto: "arabicPeriod" },
    }
    expect(
      autoNumbers([p("a", 0, "arabicPeriod", 3), empty, p("b", 0, "arabicPeriod", 3)]),
    ).toEqual([3, null, 4])
  })
})
