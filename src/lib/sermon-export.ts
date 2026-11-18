/**
 * The sermon summary as a file. Markdown keeps the title as a heading, plain
 * text keeps it as a line. Both are the summary prose, one paragraph after
 * another, so the file reads the same as the piece. Pure, so the caller
 * passes the date.
 */

export type SummaryFormat = "markdown" | "text"

export const SUMMARY_FILTERS = [
  { name: "Markdown", extensions: ["md"] },
  { name: "Plain text", extensions: ["txt"] },
]

/** The format the operator picked, read from the file name the save dialog gave back. */
export function formatForPath(path: string): SummaryFormat {
  return /\.txt$/i.test(path) ? "text" : "markdown"
}

/**
 * The path to write. The save dialog does not say which type was picked, and
 * some systems leave the extension off, so a name without .md or .txt gets
 * .md and is written as Markdown. The name then always matches the contents.
 */
export function pathWithExtension(path: string): string {
  return /\.(md|txt)$/i.test(path) ? path : `${path}.md`
}

/** "Sermon summary 2026-11-18", from the local date. */
export function summaryFileName(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `Sermon summary ${y}-${m}-${d}`
}

export interface SummaryFileInput {
  paragraphs: string[]
  /** How the date reads in the file, such as "Sunday, 15 November 2026". */
  dateLabel: string
  wordsHeard: number
  format: SummaryFormat
}

export function summaryFile({
  paragraphs,
  dateLabel,
  wordsHeard,
  format,
}: SummaryFileInput): string {
  const about = `${dateLabel} · ${wordsHeard.toLocaleString()} words heard`
  const body = paragraphs.map((p) => p.trim()).filter(Boolean)
  const head =
    format === "markdown" ? ["# Sermon summary", "", `_${about}_`] : ["Sermon summary", about]
  return [...head, "", body.join("\n\n"), ""].join("\n")
}
