import { shownText } from "@/lib/stage-text"
import type { SlideElement } from "@/types/presentation"

/** Kit text boxes that together make one series title, read as one caption. */
const LOCKUP_NAMES = new Set(["Series title", "Series title connector"])

/** The caption for a slide in the strip and grid: its first line of text. */
export function slideTitle(elements: SlideElement[]): string {
  const texts = shownText(elements)
    .filter((e) => e.text.trim().length > 0)
    .sort((a, b) => a.y - b.y || b.fontSize - a.fontSize)
  const lockup = texts.filter((e) => e.name && LOCKUP_NAMES.has(e.name))
  if (lockup.length > 1) {
    const ordered = [...lockup].sort((a, b) => (Math.abs(a.y - b.y) < 30 ? a.x - b.x : a.y - b.y))
    const raw = ordered.map((e) => e.text.trim()).join(" ")
    const titled = raw.replace(/^[a-z]/, (c) => c.toUpperCase())
    return titled.length > 24 ? `${titled.slice(0, 23)}…` : titled
  }
  // The biggest text near the top usually names the slide.
  const best = [...texts].sort((a, b) => b.fontSize - a.fontSize)[0] ?? texts[0]
  if (!best) return "Untitled"
  const line = best.text.trim().split("\n")[0]!
  return line.length > 24 ? `${line.slice(0, 23)}…` : line
}
