/**
 * What each text on a slide is for. A deck made in Hark says so itself. One
 * from PowerPoint may not, so the biggest text near the top is taken for the
 * title.
 */
import type { ElementRole, Slide, SlideElement, TextBody, TextElement } from "@/types/presentation"

const UNREAD: ElementRole[] = ["footer", "date", "slideNumber", "decor"]

/** Characters per font size, in the text's own box and run sizes. */
function sizeCounts(t: TextBody): Map<number, number> {
  const counts = new Map<number, number>()
  const add = (text: string, size: number) => {
    const n = text.replace(/\s/g, "").length
    if (n > 0) counts.set(size, (counts.get(size) ?? 0) + n)
  }
  if (t.paragraphs?.length) {
    for (const p of t.paragraphs)
      for (const r of p.runs) add(r.text, r.fontSize ?? p.fontSize ?? t.fontSize)
  } else add(t.text, t.fontSize)
  return counts
}

/** The size most of a text is set in, or null when it has no words. Ties go to the smaller. */
function dominantSize(t: TextBody): number | null {
  let best: number | null = null
  let most = 0
  for (const [size, n] of sizeCounts(t)) {
    if (n > most || (n === most && best !== null && size < best)) {
      best = size
      most = n
    }
  }
  return best
}

const ORNAMENT_PX = 200

/** A huge one- or two-character text with no role, like a faint quote mark. It's drawing, not reading. */
export function isOrnament(el: SlideElement): boolean {
  if (el.type !== "text" || el.role) return false
  const size = dominantSize(el)
  return size !== null && size >= ORNAMENT_PX && el.text.replace(/\s/g, "").length <= 2
}

/** Text elements by id. Footers, dates, numbers, decor and ornaments are left out. */
export function textRoles(
  slide: Slide,
  slideH: number,
): Map<string, "title" | "subtitle" | "body" | "caption"> {
  const out = new Map<string, "title" | "subtitle" | "body" | "caption">()
  const loose: { el: TextElement; size: number }[] = []
  for (const el of slide.elements) {
    if (el.type !== "text" || el.hidden || (el.role && UNREAD.includes(el.role))) continue
    if (isOrnament(el)) continue
    const size = dominantSize(el)
    if (size === null) continue
    switch (el.role) {
      case "title":
      case "subtitle":
      case "body":
      case "caption":
        out.set(el.id, el.role)
        break
      default:
        if (!el.vertical || el.vertical === "horz") loose.push({ el, size })
    }
  }
  let title: TextElement | null = null
  if (![...out.values()].includes("title")) {
    let best = 0
    for (const { el, size } of loose) {
      const near = el.y + el.h / 2 < slideH / 3
      if (near && (size > best || (size === best && title && el.y < title.y))) {
        best = size
        title = el
      }
    }
  }
  for (const { el } of loose) out.set(el.id, el === title ? "title" : "body")
  return out
}
