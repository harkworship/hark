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

/** The lines a page's segments wrap to at a given font size, as they draw. */
export type LineMeasurer = (segments: VerseSegment[], fontSize: number) => string[]

/** The largest size, up to `fontSize`, at which each word of a verse fits across the box. */
export type AcrossSize = (seg: VerseSegment, fontSize: number) => number

/** One presentable slide of a passage. */
export interface VersePage {
  segments: VerseSegment[]
  startVerse: number
  endVerse: number
  /** Set on the parts of a long verse cut below the target size: that size as a share of the target. */
  textScale?: number
}

/** Whether `lines` lines at `fontSize` fit the box. */
function roomFor(lines: number, fontSize: number, cfg: ReflowConfig): boolean {
  return lines * cfg.lineHeight * fontSize <= cfg.boxHeight
}

function fits(
  segments: VerseSegment[],
  fontSize: number,
  cfg: ReflowConfig,
  measure: LineMeasurer,
): boolean {
  return roomFor(measure(segments, fontSize).length, fontSize, cfg)
}

/** The most lines that fit the box at `fontSize`, at least one. */
function mostLines(fontSize: number, cfg: ReflowConfig): number {
  let most = Math.max(1, Math.floor(cfg.boxHeight / (cfg.lineHeight * fontSize)))
  while (most > 1 && !roomFor(most, fontSize, cfg)) most--
  return most
}

/** How many parts a verse needs at `fontSize`. */
function partsAt(
  seg: VerseSegment,
  fontSize: number,
  cfg: ReflowConfig,
  measure: LineMeasurer,
): number {
  return Math.ceil(measure([seg], fontSize).length / mostLines(fontSize, cfg))
}

/**
 * The size to cut a verse too long for one slide at: the largest from the
 * minimum up to the target that needs no more parts than the minimum does.
 */
function cutSize(seg: VerseSegment, cfg: ReflowConfig, measure: LineMeasurer): number {
  if (cfg.minFontSize >= cfg.targetFontSize) return cfg.minFontSize
  const fewest = partsAt(seg, cfg.minFontSize, cfg, measure)
  // A target bigger than the theme's, such as at a Word size of 130%, can
  // fall between whole sizes. Try it first so the words aren't cut a hair small.
  if (partsAt(seg, cfg.targetFontSize, cfg, measure) <= fewest) return cfg.targetFontSize
  let low = cfg.minFontSize
  let high = Math.floor(cfg.targetFontSize)
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (partsAt(seg, mid, cfg, measure) <= fewest) low = mid
    else high = mid - 1
  }
  return low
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
 * What a break after this word costs. A sentence end is free, then a clause
 * (; or :), then a comma or dash. Breaking mid-phrase costs most. Closing
 * quotes and brackets don't hide the mark before them.
 */
export function breakCost(word: string): number {
  const end = word.replace(/["'’”)\]]+$/, "")
  if (/[.?!]$/.test(end)) return 0
  if (/[;:]$/.test(end)) return 1
  if (/[,—–]$/.test(end)) return 2
  return 5
}

/** How much uneven parts cost, per squared share away from an even split. */
export const UNEVEN = 4

/**
 * The cheapest way to cut `count` things in a row into exactly `parts` runs
 * of at most `most` each, where `cost(from, to)` prices the run from `from`
 * up to `to`. The run ends, from 0 to `count`.
 */
export function cheapestCuts(
  count: number,
  parts: number,
  most: number,
  cost: (from: number, to: number) => number,
): number[] {
  let best = Array.from({ length: count + 1 }, (_, to) => (to === 0 ? 0 : Infinity))
  const from: number[][] = []
  for (let p = 0; p < parts; p++) {
    const next = Array<number>(count + 1).fill(Infinity)
    const back = Array<number>(count + 1).fill(-1)
    for (let i = 0; i < count; i++) {
      if (best[i] === Infinity) continue
      for (let to = i + 1; to <= Math.min(count, i + most); to++) {
        const c = best[i]! + cost(i, to)
        if (c < next[to]!) {
          next[to] = c
          back[to] = i
        }
      }
    }
    from.push(back)
    best = next
  }
  const cuts = [count]
  for (let p = parts - 1; p >= 0; p--) cuts.unshift(from[p]![cuts[0]!]!)
  return cuts
}

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean)

/**
 * Split a verse too long for one slide at `fontSize` into parts made of its
 * own lines. The verse wraps once at that size, and each part takes whole
 * lines from it in order, so every part reads at the same size and its lines
 * break where they did. It uses the fewest parts the box allows, keeps them
 * close in line count, and prefers a part that ends a sentence or a clause.
 * The verse number is on the first part only; continuations have no number.
 */
function splitVerse(
  seg: VerseSegment,
  fontSize: number,
  cfg: ReflowConfig,
  measure: LineMeasurer,
): VersePage[] {
  const words = wordsOf(seg.text)
  const verse = seg.verseNumber!
  const page = (from: number, to: number): VersePage => ({
    segments: [
      {
        verseNumber: from === 0 ? seg.verseNumber : undefined,
        text: words.slice(from, to).join(" "),
      },
    ],
    startVerse: verse,
    endVerse: verse,
  })

  // Words on each drawn line. The first line also holds the verse number
  // when it shows, which is not one of the verse's words.
  const perLine = measure([seg], fontSize).map((line) => wordsOf(line).length)
  perLine[0]! -= perLine.reduce((sum, n) => sum + n, 0) - words.length
  const counts = perLine.filter((n) => n > 0)
  if (counts.reduce((sum, n) => sum + n, 0) !== words.length) return [page(0, words.length)]
  const ends = [0]
  for (const n of counts) ends.push(ends[ends.length - 1]! + n)

  const lines = counts.length
  const most = mostLines(fontSize, cfg)
  const parts = Math.ceil(lines / most)
  if (parts <= 1) return [page(0, words.length)]

  const even = lines / parts
  const cuts = cheapestCuts(lines, parts, most, (from, to) => {
    const off = (to - from - even) / even
    return UNEVEN * off * off + (to < lines ? breakCost(words[ends[to]! - 1]!) : 0)
  })
  const pages = cuts.slice(1).map((to, c) => page(ends[cuts[c]!]!, ends[to]!))
  if (fontSize < cfg.targetFontSize) {
    for (const p of pages) p.textScale = fontSize / cfg.targetFontSize
  }
  return pages
}

/**
 * Paginate a passage into readable slides: fill each slide with whole verses,
 * breaking at verse boundaries. A verse that won't fit at the target font gets
 * its own slide, shrunk by the renderer but never below the minimum font. A
 * verse too long even at the minimum font is cut into parts of whole lines,
 * at the largest size that needs no more parts than the minimum does, and
 * every part draws at that size, or smaller if one of its words is wider than
 * the box there. With the minimum at the target, words otherwise never shrink.
 * Verses are paginated in the given order.
 */
export function paginatePassage(
  verses: Verse[],
  cfg: ReflowConfig,
  measure: LineMeasurer,
  across: AcrossSize = (_, fontSize) => fontSize,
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
    } else if (fits([seg], cfg.minFontSize, cfg, measure)) {
      pages.push(pageFromSegments([seg]))
    } else {
      // A word wider than the box, such as a long name on a square screen at a
      // big Word size, would shrink only the part it lands in. Cut at the size
      // it fits across instead, so every part keeps one size and its lines.
      pages.push(...splitVerse(seg, across(seg, cutSize(seg, cfg, measure)), cfg, measure))
    }
  }

  flush()
  return pages
}
