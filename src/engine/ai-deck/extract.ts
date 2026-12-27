/**
 * Turns a deck into a list of pieces with ids, for New look. The model sees the
 * words and where they sat, and answers with ids only, so it can't change a
 * word. Everything here is read only: the source deck is never touched.
 */
import type {
  ChartElement,
  ElementRole,
  ImageElement,
  PreviewElement,
  Presentation,
  Slide,
  SlideElement,
  TableElement,
  TextBody,
  TextParagraph,
  VideoElement,
} from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { autoNumbers } from "@/lib/bullets"
import { effectiveParagraphs } from "@/lib/rich-text"
import { isOrnament, textRoles } from "./text-roles"

/** A run with only what the look doesn't decide: the words, emphasis and links. */
export interface KeptRun {
  text: string
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  /** Raised or lowered text, like a verse number. */
  baseline?: number
  /** A slide link holds the 0-based index of the slide in the source deck. */
  link?: { slide: number } | { url: string }
}

export interface ItemNumber {
  auto: string
  n: number
}

export type PieceRole = "title" | "subtitle" | "body" | "caption"

interface Piece {
  id: string
  /** 1-based place of the source slide in the source deck, hidden slides counted. */
  slide: number
}

export interface ParagraphPiece extends Piece {
  kind: "paragraph"
  role: PieceRole
  runs: KeptRun[]
  /** Indent level, 0 to 3. */
  level: number
  /** The number a numbered item showed, and how it was written. */
  number?: ItemNumber
}

export interface PicturePiece extends Piece {
  kind: "picture"
  media: "image" | "video"
  /** The media ref, or a playable path for a video. */
  src: string
  /** Size on the slide, design px. */
  w: number
  h: number
  /** True when it covered most of the slide. */
  fullSlide: boolean
  /** The element it came from, kept so the new deck can reuse it by reference. */
  element: ImageElement | VideoElement | PreviewElement
}

export interface TablePiece extends Piece {
  kind: "table"
  element: TableElement
}

export interface ChartPiece extends Piece {
  kind: "chart"
  element: ChartElement
}

export type Content = ParagraphPiece | PicturePiece | TablePiece | ChartPiece

export interface NotePiece extends Piece {
  kind: "note"
  paragraphs: string[]
}

export interface Extracted {
  /** Everything the new deck must show, in source order. */
  pieces: Content[]
  notes: NotePiece[]
  /** Hidden slides, to copy to the end of the new deck as they were. */
  hidden: Slide[]
  /** How many slides of the source deck are not hidden. */
  shown: number
  /** Audio the layouts have no place for. They stay in the original deck. */
  audio: number
}

const SKIP_ROLES: ElementRole[] = ["decor", "footer", "date", "slideNumber"]
const FULL_SLIDE = 0.8
/** A picture with no side this long, in the 1920 by 1080 space, is an icon or a bullet glyph. */
const ICON = 160
/** A picture this thin is a rule or a bar. */
const SLIVER = 32

/** Icons, bullet glyphs and thin bars dress a slide up. The new look has its own, so they stay behind. */
const isDecoration = (w: number, h: number) => Math.max(w, h) < ICON || Math.min(w, h) < SLIVER

/**
 * A card or panel behind a picture can come in as a picture of its own. When
 * a picture on top hides all of it, none of it shows, so it stays behind too.
 * A PNG on top might be see-through, like a frame over a photo, so it doesn't count.
 */
const covered = (el: SlideElement, all: SlideElement[]) =>
  all.some(
    (o) =>
      (o.type === "image" || o.type === "video") &&
      o !== el &&
      !o.hidden &&
      o.opacity >= 1 &&
      o.zIndex > el.zIndex &&
      !(o.type === "image" && /\.png$|^data:image\/png/i.test(o.src)) &&
      o.x <= el.x + 1 &&
      o.y <= el.y + 1 &&
      o.x + o.w >= el.x + el.w - 1 &&
      o.y + o.h >= el.y + el.h - 1,
  )

/**
 * A shape filled with a picture is how a lot of decks crop their photos. The
 * photo counts as a picture of its own, behind whatever words the shape holds.
 */
function withPictureFill(el: SlideElement): SlideElement[] {
  if (el.type !== "shape" || !el.imageFill) return [el]
  const { src, fit, flipX, flipY } = el.imageFill
  const photo: ImageElement = {
    id: `${el.id}-fill`,
    type: "image",
    src,
    fit,
    x: el.x,
    y: el.y,
    w: el.w,
    h: el.h,
    rotation: el.rotation,
    opacity: el.opacity,
    zIndex: el.zIndex,
    ...(flipX ? { flipX } : {}),
    ...(flipY ? { flipY } : {}),
    ...(el.hidden ? { hidden: true } : {}),
    ...(el.role ? { role: el.role } : {}),
    ...(el.alt ? { alt: el.alt } : {}),
  }
  return el.text ? [photo, el] : [photo]
}

const blank = (text: string) => text.trim().length === 0

function keepRuns(p: TextParagraph, box: TextBody, role: PieceRole): KeptRun[] {
  const out: KeptRun[] = []
  // A title or subtitle takes its weight and slant from the look, not from the
  // old deck, where a bold title was the only title there was.
  const plain = role === "title" || role === "subtitle"
  for (const r of p.runs) {
    if (r.text === "") continue
    const kept: KeptRun = { text: r.text }
    if (!plain && (r.fontWeight ?? box.fontWeight) >= 600) kept.bold = true
    if (!plain && (r.italic ?? box.italic)) kept.italic = true
    if (r.underline ?? box.underline) kept.underline = true
    if (r.strike) kept.strike = true
    if (r.baseline) kept.baseline = r.baseline
    if (r.link) kept.link = r.link
    out.push(kept)
  }
  return out
}

type KeptParagraph = Pick<ParagraphPiece, "runs" | "level" | "number">

function paragraphsFrom(box: TextBody, role: PieceRole): KeptParagraph[] {
  const out: KeptParagraph[] = []
  const paragraphs = effectiveParagraphs(box)
  const numbers = autoNumbers(paragraphs)
  // Lists made in Hark count every numbered paragraph in the box, the way the slide draws them.
  let counted = 0
  paragraphs.forEach((p, i) => {
    const plain = !p.bullet && (p.list ?? box.list) === "number"
    if (plain) counted++
    if (blank(p.runs.map((r) => r.text).join(""))) return
    const n = plain ? counted : (numbers[i] ?? null)
    out.push({
      runs: keepRuns(p, box, role),
      level: Math.min(3, Math.max(0, p.level ?? 0)),
      ...(n === null ? {} : { number: { auto: p.bullet?.auto ?? "arabicPeriod", n } }),
    })
  })
  return out
}

const READING_ROW = 30

/** Title first, then top to bottom in rows, left to right inside a row. */
function readingOrder<T extends { x: number; y: number; role: PieceRole }>(items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const ta = a.it.role === "title" ? 0 : 1
      const tb = b.it.role === "title" ? 0 : 1
      if (ta !== tb) return ta - tb
      const ra = Math.round(a.it.y / READING_ROW)
      const rb = Math.round(b.it.y / READING_ROW)
      if (ra !== rb) return ra - rb
      if (a.it.x !== b.it.x) return a.it.x - b.it.x
      return a.i - b.i
    })
    .map((x) => x.it)
}

function tableHasText(t: TableElement): boolean {
  return t.cells.some((row) =>
    row.some((c) => c && c.text.text.trim().length + (c.text.paragraphs?.length ?? 0) > 0),
  )
}

/** Plain text of one table cell, for the prompt. */
function cellText(c: TableElement["cells"][number][number]): string {
  if (!c) return ""
  return effectiveParagraphs(c.text)
    .map((p) => p.runs.map((r) => r.text).join(""))
    .join(" ")
    .trim()
}

type Draft =
  | { x: number; y: number; role: PieceRole; piece: Omit<ParagraphPiece, "id" | "slide"> }
  | { x: number; y: number; role: PieceRole; piece: Omit<PicturePiece, "id" | "slide"> }
  | { x: number; y: number; role: PieceRole; piece: Omit<TablePiece, "id" | "slide"> }
  | { x: number; y: number; role: PieceRole; piece: Omit<ChartPiece, "id" | "slide"> }

const PREFIX = { paragraph: "P", picture: "I", table: "T", chart: "C", note: "N" } as const

/** Whether a speaker note has any words in it. */
const hasNotes = (s: Slide) => (s.notes ?? []).some((n) => !blank(n))

/**
 * Walks the deck. Hidden slides are set aside. Decoration, footers, empty text,
 * lines, plain shapes, icons and thin bars are left out. The rest gets ids in the order it reads.
 */
export function extract(deck: Presentation): Extracted {
  const pieces: Content[] = []
  const notes: NotePiece[] = []
  const hidden: Slide[] = []
  const counts = { paragraph: 0, picture: 0, table: 0, chart: 0, note: 0 }
  let audio = 0
  let shown = 0

  deck.slides.forEach((slide, index) => {
    if (slide.hidden) {
      hidden.push(slide)
      return
    }
    shown++
    const n = index + 1
    const size = slide.size ?? deck.size ?? { w: SLIDE_W, h: SLIDE_H }
    const kinds = textRoles(slide, size.h)
    const drafts: Draft[] = []

    const elements = slide.elements.flatMap(withPictureFill)
    for (const el of elements) {
      if (el.hidden || (el.role && SKIP_ROLES.includes(el.role))) continue
      switch (el.type) {
        case "text":
        case "shape": {
          const box = el.type === "text" ? el : el.text
          if (!box || (el.type === "text" && isOrnament(el))) break
          const kind = kinds.get(el.id)
          const role: PieceRole =
            kind === "title" || kind === "subtitle" || kind === "caption" ? kind : "body"
          for (const p of paragraphsFrom(box, role)) {
            drafts.push({ x: el.x, y: el.y, role, piece: { kind: "paragraph", role, ...p } })
          }
          break
        }
        case "image":
        case "video":
        case "preview": {
          const src = el.type === "video" ? (el.path ?? el.src ?? "") : el.src
          if (!src || isDecoration(el.w, el.h) || covered(el, elements)) break
          drafts.push({
            x: el.x,
            y: el.y,
            role: "body",
            piece: {
              kind: "picture",
              media: el.type === "video" ? "video" : "image",
              src,
              w: el.w,
              h: el.h,
              fullSlide: (el.w * el.h) / (size.w * size.h) >= FULL_SLIDE,
              element: el,
            },
          })
          break
        }
        case "table":
          if (tableHasText(el)) {
            drafts.push({ x: el.x, y: el.y, role: "body", piece: { kind: "table", element: el } })
          }
          break
        case "chart":
          drafts.push({ x: el.x, y: el.y, role: "body", piece: { kind: "chart", element: el } })
          break
        case "audio":
          audio++
          break
      }
    }

    for (const d of readingOrder(drafts)) {
      const k = d.piece.kind
      counts[k]++
      pieces.push({ ...d.piece, id: `${PREFIX[k]}${counts[k]}`, slide: n } as Content)
    }
    if (hasNotes(slide)) {
      counts.note++
      notes.push({
        kind: "note",
        id: `${PREFIX.note}${counts.note}`,
        slide: n,
        paragraphs: (slide.notes ?? []).filter((t) => !blank(t)),
      })
    }
  })

  return { pieces, notes, hidden, shown, audio }
}

/** Lookup by id across pieces and notes. */
export function byId(ex: Extracted): Map<string, Content | NotePiece> {
  const m = new Map<string, Content | NotePiece>()
  for (const p of ex.pieces) m.set(p.id, p)
  for (const n of ex.notes) m.set(n.id, n)
  return m
}

const runsText = (runs: KeptRun[]) => runs.map((r) => r.text).join("")

function chartText(c: ChartElement): string {
  const series = c.series.map((s) => s.name).join(", ")
  return `${c.kind} chart${c.title ? ` "${c.title}"` : ""}, series: ${series || "none"}`
}

const dims = (p: PicturePiece) => `${Math.round(p.w)}x${Math.round(p.h)}`

/**
 * What the model reads: each source slide with its pieces, as text. Tables go
 * as rows and charts as a title and series names, so the model sees what each
 * is without the data.
 */
export function describe(ex: Extracted): string {
  const lines: string[] = []
  const slides = new Set<number>([
    ...ex.pieces.map((p) => p.slide),
    ...ex.notes.map((n) => n.slide),
  ])
  for (const s of [...slides].sort((a, b) => a - b)) {
    lines.push(`Slide ${s}`)
    for (const p of ex.pieces.filter((x) => x.slide === s)) {
      switch (p.kind) {
        case "paragraph":
          lines.push(
            `  ${p.id} [${p.role}${p.number ? `, item ${p.number.n}` : ""}] ${runsText(p.runs)}`,
          )
          break
        case "picture":
          lines.push(`  ${p.id} [${p.media}${p.fullSlide ? ", fills the slide" : ""}, ${dims(p)}]`)
          break
        case "table":
          lines.push(`  ${p.id} [table]`)
          for (const row of p.element.cells) {
            lines.push(`    | ${row.map((c) => cellText(c)).join(" | ")} |`)
          }
          break
        case "chart":
          lines.push(`  ${p.id} [${chartText(p.element)}]`)
          break
      }
    }
    for (const n of ex.notes.filter((x) => x.slide === s)) {
      lines.push(`  ${n.id} [speaker notes] ${n.paragraphs.join(" ")}`)
    }
  }
  return lines.join("\n")
}

/** The pictures the model should see, for the request. Videos have no thumbnail to read. */
export function pictureRefs(ex: Extracted): { id: string; src: string }[] {
  return ex.pieces.flatMap((p) =>
    p.kind === "picture" && p.media === "image" ? [{ id: p.id, src: p.src }] : [],
  )
}
