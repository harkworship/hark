/**
 * Makes every word of a New look deck fit its slide. The layouts pick sizes
 * the back row can read, so text that runs over doesn't shrink past a floor:
 * the rest goes on a slide straight after, under the same title. A long table
 * splits by rows and repeats its header.
 */
import type {
  Presentation,
  Slide,
  SlideElement,
  TableElement,
  TextElement,
  TextParagraph,
  TextRun,
} from "@/types/presentation"
import { flattenParagraphs } from "@/lib/rich-text"
import { BODY_FLOOR } from "./layouts"
import { naturalSize, naturalSizes, type Measurer } from "./measure"
import { mapLinks } from "./new-look"
import { settleSlide } from "./settle"
import { chunkRows, tableRowsOf } from "./table-rows"

/** Captions and subtitles, which are short and matter less, may go smaller than the body. */
const CAPTION_FLOOR = 48
const TITLE_LEAST = 56
/** The tallest a title gets before it starts to shrink. */
const TITLE_ROOM = 420
/** How far a word too long for its box can take the size down. */
const WORD_LEAST = 24

/** The text at another size, with the indents that go with it. */
function sized(el: TextElement, size: number): TextElement {
  const k = size / el.fontSize
  if (k === 1) return el
  return {
    ...el,
    fontSize: size,
    paragraphs: el.paragraphs?.map((p) => ({
      ...p,
      ...(p.indent ? { indent: p.indent * k } : {}),
      ...(p.hanging ? { hanging: p.hanging * k } : {}),
      ...(p.spaceAfter ? { spaceAfter: p.spaceAfter * k } : {}),
    })),
  }
}

/** Small enough that its longest word isn't broken over two lines. */
function wholeWords(el: TextElement, m: Measurer): TextElement {
  const { w } = naturalSize(m, el)
  if (w <= el.w) return el
  return sized(el, Math.max(WORD_LEAST, Math.floor((el.fontSize * el.w * 0.97) / w)))
}

/** The biggest size, down to `least`, at which the text is no taller than `room`. */
function shrunk(el: TextElement, least: number, room: number, m: Measurer): TextElement {
  let out = el
  while (naturalSize(m, out).h > room && out.fontSize > least) {
    out = sized(out, Math.max(least, out.fontSize - 4))
  }
  return out
}

// ─── Splitting text ────────────────────────────────────────────────────────

const withParagraphs = (el: TextElement, paragraphs: TextParagraph[]): TextElement => ({
  ...el,
  paragraphs,
  text: flattenParagraphs(paragraphs),
})

/** Paragraphs that stay together: one on a deeper level stays with the one above it. */
function groupsOf(paragraphs: TextParagraph[]): TextParagraph[][] {
  const groups: TextParagraph[][] = []
  for (const p of paragraphs) {
    const last = groups.at(-1)
    if (last && (p.level ?? 0) > 0) last.push(p)
    else groups.push([p])
  }
  return groups
}

/** Cuts a paragraph after `at` characters. The space at the cut goes. */
function cutAt(p: TextParagraph, at: number): [TextParagraph, TextParagraph] {
  const head: TextRun[] = []
  const tail: TextRun[] = []
  let seen = 0
  for (const r of p.runs) {
    const n = Math.max(0, Math.min(r.text.length, at - seen))
    if (n > 0) head.push({ ...r, text: r.text.slice(0, n) })
    if (n < r.text.length) tail.push({ ...r, text: r.text.slice(n) })
    seen += r.text.length
  }
  const first = tail[0]
  if (first) tail[0] = { ...first, text: first.text.trimStart() }
  // The rest of an item isn't a new item, so it has no bullet or number, only the same indent.
  return [
    { ...p, runs: head },
    { ...p, list: "none", bullet: undefined, hanging: undefined, runs: tail },
  ]
}

/** The most items that fit, found by halving. At least 0. */
function most(n: number, fits: (k: number) => boolean): number {
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid)) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Cuts one long paragraph where a sentence ends, or between words when no sentence ends late enough. */
function cutParagraph(
  p: TextParagraph,
  fits: (paragraphs: TextParagraph[]) => boolean,
): [TextParagraph, TextParagraph] | null {
  const text = p.runs.map((r) => r.text).join("")
  const gaps = [...text.matchAll(/\s+/g)].map((g) => g.index).filter((i) => i > 0)
  const k = most(gaps.length, (n) => fits([cutAt(p, gaps[n - 1]!)[0]]))
  if (k === 0) return null
  const at = gaps[k - 1]!
  const sentence = gaps
    .slice(0, k)
    .filter((i) => /[.!?;:]["'”’)]*$/.test(text.slice(0, i)))
    .at(-1)
  return cutAt(p, sentence && sentence > at / 2 ? sentence : at)
}

/** The text in parts that are each no taller than `room`. Every word is in one of them. */
function partsOf(el: TextElement, room: number, m: Measurer): TextParagraph[][] {
  const fits = (ps: TextParagraph[]) => naturalSize(m, withParagraphs(el, ps)).h <= room
  const parts: TextParagraph[][] = []
  let groups = groupsOf(el.paragraphs ?? [])
  while (groups.length > 0) {
    const k = most(groups.length, (n) => fits(groups.slice(0, n).flat()))
    if (k > 0) {
      parts.push(groups.slice(0, k).flat())
      groups = groups.slice(k)
      continue
    }
    const [first = [], ...others] = groups
    if (first.length > 1) {
      // An item and what hangs from it are too much together.
      groups = [...first.map((p) => [p]), ...others]
      continue
    }
    const cut = first[0] && cutParagraph(first[0], fits)
    if (!cut) {
      parts.push(first)
      groups = others
    } else {
      parts.push([cut[0]])
      groups = [[cut[1]], ...others]
    }
  }
  return parts
}

/** Parts of about the same height, so the last slide isn't left with one line. */
function evenParts(el: TextElement, m: Measurer): TextParagraph[][] {
  const parts = partsOf(el, el.h, m)
  for (const share of [0.55, 0.65, 0.75, 0.85]) {
    const even = partsOf(el, el.h * share, m)
    if (even.length === parts.length) return even
  }
  return parts
}

function fitText(el: TextElement, m: Measurer): TextElement[] {
  const small = el.role === "caption" || el.role === "subtitle"
  const least = Math.min(el.fontSize, small ? CAPTION_FLOOR : BODY_FLOOR)
  const at = shrunk(el, least, el.h, m)
  if (!at.paragraphs || naturalSize(m, at).h <= at.h) return [at]
  return evenParts(at, m).map((ps) => withParagraphs(at, ps))
}

// ─── Tables ────────────────────────────────────────────────────────────────

const TABLE_SIZES = [64, 56, 48, 40, 36, 32, 28, 24]
/** Below this a table goes over more slides instead of smaller. */
const TABLE_FLOOR = 40
/** How much taller than their words rows may be made to fill the slide. */
const LOOSEST = 1.4

function tableAt(el: TableElement, fontSize: number): TableElement {
  const cells = el.cells.map((row) => row.map((c) => c && { ...c, text: { ...c.text, fontSize } }))
  return { ...el, cells }
}

/** The height each row needs, and whether a word is too wide for its column. */
function rowsOf(el: TableElement, m: Measurer): { rows: number[]; broken: boolean } {
  const cells = el.cells.flatMap((row, r) =>
    row.flatMap((cell, c) => {
      if (!cell) return []
      const { cols = 1, rows = 1 } = cell.span ?? {}
      const w = el.cols.slice(c, c + cols).reduce((a, b) => a + b, 0)
      return [{ body: cell.text, w, r, span: rows }]
    }),
  )
  const sizes = naturalSizes(m, cells)
  const rows = el.rows.map(() => 0)
  // Cells that cover one row set it first. Taller ones then share out what they still need.
  for (const tall of [false, true]) {
    cells.forEach(({ r, span }, i) => {
      if (span > 1 !== tall) return
      const own = rows.slice(r, r + span)
      const short = sizes[i]!.h - own.reduce((a, b) => a + b, 0)
      if (short > 0) own.forEach((h, k) => (rows[r + k] = h + short / own.length))
    })
  }
  return { rows, broken: cells.some(({ w }, i) => sizes[i]!.w > w + 1) }
}

const total = (rows: number[]) => rows.reduce((a, b) => a + b, 0)

/** The rows a little looser when there is room under them. */
function loosened(el: TableElement, room: number): TableElement {
  const k = Math.max(1, Math.min(LOOSEST, room / total(el.rows)))
  const rows = el.rows.map((r) => r * k)
  return { ...el, rows, h: total(rows) }
}

function fitTable(el: TableElement, m: Measurer): TableElement[] {
  const room = el.h
  const head = el.style?.firstRow !== false && el.cells.length > 1 ? 1 : 0
  let table = el
  let heights = el.rows
  for (const size of TABLE_SIZES) {
    table = tableAt(el, size)
    const { rows, broken } = rowsOf(table, m)
    heights = rows
    if (broken) continue
    if (total(rows) <= room) return [loosened({ ...table, rows }, room)]
    const split = size <= TABLE_FLOOR && chunkRows(table.cells, rows, head, room)
    if (split && split.every((c) => c.height <= room)) break
  }
  return chunkRows(table.cells, heights, head, room).map((c) =>
    loosened(tableRowsOf(table, c.rows, heights), room),
  )
}

// ─── Slides ────────────────────────────────────────────────────────────────

const CONTINUED = " (continued)"

function continued(title: TextElement): TextElement {
  const paragraphs = title.paragraphs ?? []
  const last = paragraphs.at(-1)
  if (!last || title.text.trimEnd().endsWith(CONTINUED.trim())) return title
  return withParagraphs(title, [
    ...paragraphs.slice(0, -1),
    { ...last, runs: [...last.runs, { text: CONTINUED }] },
  ])
}

/** One slide, or as many as its words need. Pictures and decor stay on each of them. */
export function fitSlide(slide: Slide, m: Measurer, newId: () => string): Slide[] {
  const whole = (el: SlideElement) => (el.type === "text" ? wholeWords(el, m) : el)
  const titled = (el: SlideElement) =>
    el.type === "text" && el.role === "title"
      ? shrunk(el, Math.min(el.fontSize, TITLE_LEAST), Math.max(el.h, TITLE_ROOM), m)
      : el
  const settled = settleSlide(
    { ...slide, elements: slide.elements.map((el) => titled(whole(el))) },
    m,
  )

  const parts = settled.elements.map((el): SlideElement[] => {
    if (el.type === "table") return fitTable(el, m)
    if (el.type === "text" && el.role !== "title") return fitText(el, m)
    return [el]
  })
  const count = Math.max(1, ...parts.map((p) => p.length))
  if (count === 1) return [{ ...settled, elements: parts.flat() }]

  const { notes, ...rest } = settled
  return Array.from({ length: count }, (_, i) => {
    const elements = parts.flatMap((p): SlideElement[] => {
      const el = p[i]
      if (el) return i === 0 ? [el] : [{ ...el, id: newId() }]
      const first = p[0]
      if (!first || p.length > 1) return []
      if (first.type === "text" && first.role === "title") {
        // The mark can take one more line, and the words under the title have to stay clear of it.
        const marked = continued(first)
        const fits = naturalSize(m, marked).h <= Math.max(first.h, naturalSize(m, first).h)
        return [{ ...(fits ? marked : first), id: newId() }]
      }
      // A column that ended stays behind. A picture, a panel or the reference of a verse comes along.
      const stays = first.type === "text" && first.role !== "caption"
      return stays || first.type === "chart" ? [] : [{ ...first, id: newId() }]
    })
    return i === 0
      ? { ...rest, elements, ...(notes ? { notes } : {}) }
      : { ...rest, id: newId(), elements }
  })
}

export interface FitOptions {
  newId?: () => string
  /** Gives the main thread back, so a Show pressed meanwhile doesn't wait. */
  pause?: () => Promise<void>
  stopped?: () => boolean
}

/** How long the fitting works before it gives the main thread back. */
const STEP_MS = 12

/** Fits every slide. Hidden ones, copied from the old deck, are left alone. Null when stopped. */
export async function fitDeck(
  deck: Presentation,
  m: Measurer,
  {
    newId = () => crypto.randomUUID(),
    pause = () => new Promise((r) => setTimeout(r, 0)),
    stopped = () => false,
  }: FitOptions = {},
): Promise<Presentation | null> {
  const slides: Slide[] = []
  /** Where each slide's first part ended up, for the links between slides. */
  const now: number[] = []
  let since = performance.now()
  for (const slide of deck.slides) {
    now.push(slides.length)
    slides.push(...(slide.hidden ? [slide] : fitSlide(slide, m, newId)))
    if (performance.now() - since > STEP_MS) {
      await pause()
      if (stopped()) return null
      since = performance.now()
    }
  }
  return { ...deck, slides: slides.map((s) => mapLinks(s, (i) => now[i] ?? null)) }
}
