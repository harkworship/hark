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
  /** The points miss the end of the sermon, since its last rewrite did not land. */
  draft?: boolean
  format: SummaryFormat
}

const DRAFT_NOTE = "it misses the end of the sermon, after the last rewrite."

export function summaryFile({
  paragraphs,
  dateLabel,
  wordsHeard,
  draft = false,
  format,
}: SummaryFileInput): string {
  const about = `${dateLabel} · ${wordsHeard.toLocaleString()} words heard`
  const body = paragraphs.map((p) => p.trim()).filter(Boolean)
  const head =
    format === "markdown" ? ["# Sermon summary", "", `_${about}_`] : ["Sermon summary", about]
  const note = format === "markdown" ? `**Draft:** ${DRAFT_NOTE}` : `Draft: ${DRAFT_NOTE}`
  return [...head, ...(draft ? ["", note] : []), "", body.join("\n\n"), ""].join("\n")
}
