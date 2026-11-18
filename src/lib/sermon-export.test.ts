import { describe, expect, it } from "vitest"
import { formatForPath, pathWithExtension, summaryFile, summaryFileName } from "./sermon-export"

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

  it("picks the format from the file name the dialog gave back", () => {
    expect(formatForPath("/home/a/Sermon summary.txt")).toBe("text")
    expect(formatForPath("C:\\Notes\\SUMMARY.TXT")).toBe("text")
    expect(formatForPath("/home/a/Sermon summary.md")).toBe("markdown")
    expect(formatForPath("/home/a/no extension")).toBe("markdown")
  })

  it("adds .md to a name without .md or .txt, so the name matches the contents", () => {
    expect(pathWithExtension("/home/a/Sermon summary")).toBe("/home/a/Sermon summary.md")
    expect(pathWithExtension("/home/a/Sermon 2.0")).toBe("/home/a/Sermon 2.0.md")
    expect(pathWithExtension("/home/a/notes.txt")).toBe("/home/a/notes.txt")
    expect(pathWithExtension("C:\\Notes\\SUMMARY.MD")).toBe("C:\\Notes\\SUMMARY.MD")
  })

  it("names the file for the local date", () => {
    expect(summaryFileName(new Date(2026, 0, 4, 23, 30))).toBe("Sermon summary 2026-01-04")
  })
})
