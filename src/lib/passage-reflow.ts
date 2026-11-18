import type { Verse } from "@/types/bible"
import type { VerseSegment } from "@/types/broadcast"

/** Geometry + font bounds a passage is paginated against (design px). */
export interface ReflowConfig {
  targetFontSize: number
  minFontSize: number
  lineHeight: number
  boxWidth: number
  boxHeight: number
}

/** Wrapped-line count for a page's segments at a given font size. */
export type LineMeasurer = (segments: VerseSegment[], fontSize: number) => number

/** One presentable slide of a passage. */
export interface VersePage {
  segments: VerseSegment[]
  startVerse: number
  endVerse: number
}

function fits(
  segments: VerseSegment[],
  fontSize: number,
  cfg: ReflowConfig,
  measure: LineMeasurer,
): boolean {
  const lines = measure(segments, fontSize)
  return lines * cfg.lineHeight * fontSize <= cfg.boxHeight
}

function pageFromSegments(segments: VerseSegment[]): VersePage {
  const nums = segments.map((s) => s.verseNumber).filter((n): n is number => n !== undefined)
  return {
    segments: [...segments],
    startVerse: Math.min(...nums),
    endVerse: Math.max(...nums),
  }
}

/**
 * Split a single verse that won't fit even at the minimum font into word-wrapped
 * sub-slides, each fitting at the minimum font. The verse number is carried on
 * the first sub-slide only; continuations have no number.
 */
function splitVerse(seg: VerseSegment, cfg: ReflowConfig, measure: LineMeasurer): VersePage[] {
  if (fits([seg], cfg.minFontSize, cfg, measure)) {
    return [pageFromSegments([seg])]
  }

  const words = seg.text.split(/\s+/).filter(Boolean)
  const pages: VersePage[] = []
  let chunk: string[] = []
  let first = true

  const flush = () => {
    const text = chunk.join(" ")
    const verseNumber = first ? seg.verseNumber : undefined
    pages.push({
      segments: [{ verseNumber, text }],
      startVerse: seg.verseNumber!,
      endVerse: seg.verseNumber!,
    })
    first = false
    chunk = []
  }

  for (const word of words) {
    const candidate = [...chunk, word]
    const candSeg: VerseSegment = { text: candidate.join(" ") }
    if (chunk.length === 0 || fits([candSeg], cfg.minFontSize, cfg, measure)) {
      chunk = candidate
    } else {
      flush()
      chunk = [word]
    }
  }
  if (chunk.length) flush()
  return pages
}

/**
 * Paginate a passage into readable slides: fill each slide with whole verses,
 * breaking at verse boundaries; a verse that won't fit at the target font gets
 * its own slide (shrunk by the renderer), and a verse too long even at the
 * minimum font is word-split. Verses are paginated in the given order.
 */
export function paginatePassage(
  verses: Verse[],
  cfg: ReflowConfig,
  measure: LineMeasurer,
): VersePage[] {
  const pages: VersePage[] = []
  let current: VerseSegment[] = []

  const flush = () => {
    if (current.length) {
      pages.push(pageFromSegments(current))
      current = []
    }
  }

  for (const verse of verses) {
    const seg: VerseSegment = { verseNumber: verse.verse, text: verse.text }

    if (current.length && fits([...current, seg], cfg.targetFontSize, cfg, measure)) {
      current.push(seg)
      continue
    }

    flush()
    if (fits([seg], cfg.targetFontSize, cfg, measure)) {
      current = [seg]
    } else {
      pages.push(...splitVerse(seg, cfg, measure))
    }
  }

  flush()
  return pages
}
