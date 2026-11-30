import { describe, expect, it } from "vitest"
import { formatForPath, summaryFile, summaryFileName } from "./sermon-export"

const input = {
  paragraphs: ["  Grace comes first. ", "", "Then we answer it."],
  dateLabel: "Sunday, 15 November 2026",
  wordsHeard: 4210,
}

describe("summary file", () => {
  it("writes Markdown with the title as a heading", () => {
    expect(summaryFile({ ...input, format: "markdown" })).toBe(
      [
        "# Sermon summary",
        "",
        "_Sunday, 15 November 2026 · 4,210 words heard_",
        "",
        "Grace comes first.",
        "",
        "Then we answer it.",
        "",
      ].join("\n"),
    )
  })

  it("heads the file with the sermon's title and keeps the plain name on the next line", () => {
    expect(summaryFile({ ...input, title: "Grace alone", format: "markdown" })).toBe(
      [
        "# Grace alone",
        "",
        "_Sermon summary · Sunday, 15 November 2026 · 4,210 words heard_",
        "",
        "Grace comes first.",
        "",
        "Then we answer it.",
        "",
      ].join("\n"),
    )
    expect(summaryFile({ ...input, title: "  ", format: "text" })).toMatch(/^Sermon summary\n/)
  })

  it("writes plain text with no Markdown marks", () => {
    const text = summaryFile({ ...input, format: "text" })
    expect(text).toBe(
      [
        "Sermon summary",
        "Sunday, 15 November 2026 · 4,210 words heard",
        "",
        "Grace comes first.",
        "",
        "Then we answer it.",
        "",
      ].join("\n"),
    )
    expect(text).not.toMatch(/[#_]/)
  })

  it("says a draft misses the end of the sermon, in both formats", () => {
    expect(summaryFile({ ...input, draft: true, format: "markdown" })).toContain(
      "_\n\n**Draft:** it misses the end of the sermon, after the last rewrite.\n\nGrace",
    )
    expect(summaryFile({ ...input, draft: true, format: "text" })).toContain(
      "words heard\n\nDraft: it misses the end of the sermon, after the last rewrite.\n\nGrace",
    )
  })

  it("picks the format from the file name the dialog gave back", () => {
    expect(formatForPath("/home/a/Sermon summary.txt")).toBe("text")
    expect(formatForPath("C:\\Notes\\SUMMARY.TXT")).toBe("text")
    expect(formatForPath("/home/a/Sermon summary.md")).toBe("markdown")
    expect(formatForPath("/home/a/no extension")).toBe("markdown")
  })

  it("names the file for the local date", () => {
    expect(summaryFileName(new Date(2026, 0, 4, 23, 30))).toBe("Sermon summary 2026-01-04")
  })
})
