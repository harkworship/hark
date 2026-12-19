import type { CSSProperties } from "react"
import type { TextBody, TextParagraph, TextRun } from "@/types/presentation"
import { fontStack } from "@/lib/font-stack"

/** Flatten rich paragraphs to a plain string (paragraphs joined by newlines). */
export function flattenParagraphs(paragraphs: TextParagraph[]): string {
  return paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join("\n")
}

/** Build single-run paragraphs from a plain string (one paragraph per line). */
export function plainToParagraphs(text: string): TextParagraph[] {
  return text.split("\n").map((line) => ({ runs: [{ text: line }] }))
}

/** True when an element carries rich (potentially multi-style) content. */
export function hasRichText(el: Pick<TextBody, "paragraphs">): boolean {
  return Array.isArray(el.paragraphs) && el.paragraphs.length > 0
}

/**
 * The effective paragraphs for rendering/editing: the element's own
 * `paragraphs` if present, otherwise a single-run-per-line view of `text` so
 * callers can treat every text element uniformly.
 */
export function effectiveParagraphs(el: Pick<TextBody, "paragraphs" | "text">): TextParagraph[] {
  return hasRichText(el) ? el.paragraphs! : plainToParagraphs(el.text)
}

/** Per-run style override keys (everything on a run except its `text`). */
export const RUN_STYLE_KEYS = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "color",
  "italic",
  "underline",
  "letterSpacing",
] as const

export type RunStyleKey = (typeof RUN_STYLE_KEYS)[number]

/**
 * Remove a style override from every run, so the element's box-level default
 * wins for that property. Used when an inspector control restyles the whole box.
 */
export function stripRunProp(paragraphs: TextParagraph[], prop: RunStyleKey): TextParagraph[] {
  return paragraphs.map(({ fontSize, ...p }) => ({
    ...p,
    // The paragraph's size only stands while its runs are all that small.
    ...(prop !== "fontSize" && fontSize !== undefined ? { fontSize } : {}),
    runs: p.runs.map((r) => {
      if (!(prop in r)) return r
      const next = { ...r }
      delete next[prop]
      return next
    }),
  }))
}

/** True when two runs carry identical styling (ignoring their text). */
function sameRunStyle(a: TextRun, b: TextRun): boolean {
  return (
    RUN_STYLE_KEYS.every((k) => a[k] === b[k]) &&
    a.strike === b.strike &&
    a.baseline === b.baseline &&
    a.highlight === b.highlight &&
    JSON.stringify(a.link) === JSON.stringify(b.link)
  )
}

/** Coalesce adjacent runs that share identical styling (keeps the model lean). */
export function mergeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = []
  for (const run of runs) {
    const prev = out[out.length - 1]
    if (prev && sameRunStyle(prev, run)) {
      prev.text += run.text
    } else {
      out.push({ ...run })
    }
  }
  return out.length > 0 ? out : [{ text: "" }]
}

/**
 * A deck's font name as a CSS font-family. Unquoted, a name with a word that
 * starts with a digit, like "Source Serif 4 Variable", is invalid CSS and the
 * browser drops it for the inherited font. Lists and quoted names pass through.
 */
export function cssFamily(family: string, quote = '"'): string {
  const bare = /^-?[A-Za-z_][\w-]*(\s+-?[A-Za-z_][\w-]*)*$/
  if (!family || family.includes(",") || /^["']/.test(family) || bare.test(family)) return family
  return `${quote}${family}${quote}`
}

/** PowerPoint draws super and subscript at about two thirds of the size. */
const SCRIPT_SCALE = 0.66

/** Merge a run's overrides over the element's box-level defaults → CSS style. */
export function runStyle(run: TextRun, el: TextBody): CSSProperties {
  const size = run.fontSize ?? el.fontSize
  const underline = run.underline ?? el.underline
  const lines = [underline && "underline", run.strike && "line-through"].filter(Boolean).join(" ")
  const style: CSSProperties = {
    fontFamily: fontStack(run.fontFamily ?? el.fontFamily),
    fontSize: size,
    fontWeight: run.fontWeight ?? el.fontWeight,
    color: run.color ?? el.color,
    fontStyle: (run.italic ?? el.italic) ? "italic" : "normal",
    textDecoration: lines || "none",
    letterSpacing: run.letterSpacing ?? el.letterSpacing,
  }
  if (run.baseline) {
    style.fontSize = size * SCRIPT_SCALE
    style.position = "relative"
    style.top = -(run.baseline / 100) * size
  }
  if (run.highlight) style.backgroundColor = run.highlight
  return style
}
