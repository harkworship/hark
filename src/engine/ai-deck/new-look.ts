/**
 * Builds the New look deck from a cleaned plan with Hark's own layout code. The model's
 * look becomes the master, each planned slide takes its layout's boxes, and
 * every picture, table, chart and run from the old deck is copied by
 * reference, so a redesign makes no new media files. Nothing here touches the
 * source deck: it is read, never written. Fitting the words to their boxes is
 * `fit.ts`, which needs a real layout to measure with.
 */
import type {
  ChartElement,
  ImageElement,
  Presentation,
  ShapeElement,
  Slide,
  SlideBackground,
  SlideElement,
  SlideMaster,
  TableElement,
  TextBody,
  TextElement,
  TextParagraph,
  TextRun,
  VideoElement,
} from "@/types/presentation"
import { PRESENTATION_VERSION, SLIDE_H, SLIDE_W } from "@/types/presentation"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { MODEL } from "./build-kit"
import type { Extracted, ParagraphPiece, KeptRun, NotePiece, PicturePiece } from "./extract"
import { byId } from "./extract"
import { PHOTO_BOX, PHOTO_OVERLAY, besideSpec, layoutSpec, type Box, type Decor } from "./layouts"
import {
  parseHex,
  ratio,
  toHex,
  type FontName,
  type Layout,
  type Look,
  type Plan,
  type Rgb,
} from "./look-plan"

/** The name each shipped font has in CSS. */
export const CSS_FONT: Record<FontName, string> = {
  Inter: "Inter Variable",
  "Source Serif": "Source Serif 4 Variable",
  Geist: "Geist Variable",
  "Barlow Condensed": "Barlow Condensed",
  Carlito: "Carlito",
  Caladea: "Caladea",
  Arimo: "Arimo",
  Tinos: "Tinos",
}

export interface BuildOptions {
  now: number
  /** Makes ids. Defaults to random UUIDs. Tests pass a counter. */
  newId?: () => string
}

// ─── What goes in a slide ──────────────────────────────────────────────────

type FilledPara = Pick<ParagraphPiece, "runs" | "level" | "number">

interface PictureFill {
  media: "image" | "video"
  /** The element the picture came from, copied by reference. */
  element?: ImageElement | VideoElement | PicturePiece["element"]
  src: string
}

interface FilledSlide {
  layout: Layout
  title: FilledPara[]
  body: FilledPara[]
  second: FilledPara[]
  picture?: PictureFill
  table?: TableElement
  chart?: ChartElement
  notes: string[]
  /** 1-based source slides this slide shows, for remapping slide links. */
  from: number[]
}

// ─── Colour ─────────────────────────────────────────────────────────────────

const rgb = (hex: string): Rgb => parseHex(hex) ?? [0, 0, 0]

/** Black or white text, whichever reads better on `fill`. */
function inkOn(fill: string, look: Look): string {
  const f = rgb(fill)
  const light = rgb(look.text)
  const dark = rgb(look.background)
  return ratio(light, f) >= ratio(dark, f) ? look.text : look.background
}

function hslOf([r, g, b]: Rgb): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255]
  const max = Math.max(R, G, B)
  const min = Math.min(R, G, B)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h =
    max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  return [h * 60, s, l]
}

function fromHsl(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [f(0) * 255, f(8) * 255, f(4) * 255]
}

/** Series colours that read on the look's background: the accent's hue, stepped round the wheel. */
function chartPalette(look: Look, n: number): string[] {
  const bg = rgb(look.background)
  const [h, s] = hslOf(rgb(look.accent))
  const dark = ratio(bg, [0, 0, 0]) < ratio(bg, [255, 255, 255])
  const out = [look.accent]
  for (let i = 1; i < Math.max(n, 1); i++) {
    out.push(toHex(fromHsl((h + i * 47) % 360, Math.max(0.45, s), dark ? 0.62 : 0.38)))
  }
  return out.slice(0, Math.max(n, 1))
}

// ─── Elements ───────────────────────────────────────────────────────────────

const colourOf = (look: Look, c: Box["colour"]) => look[c]
const fontOf = (look: Look, f: Box["font"]) =>
  CSS_FONT[f === "heading" ? look.headingFont : look.bodyFont]

function runsOf(runs: KeptRun[], boxWeight: number): TextRun[] {
  return runs.map((r) => {
    const out: TextRun = { text: r.text }
    if (r.bold && boxWeight < 700) out.fontWeight = 700
    if (r.italic) out.italic = true
    if (r.underline) out.underline = true
    if (r.strike) out.strike = true
    if (r.baseline) out.baseline = r.baseline
    if (r.link) out.link = r.link
    return out
  })
}

/** Room for the bullet or number, one step further in for each level. */
const hung = (level: number, size: number): Partial<TextParagraph> => ({
  indent: size * 1.3 * (level + 1),
  hanging: -size * 1.3,
})

function textElement(
  id: string,
  box: Box,
  paras: FilledPara[],
  look: Look,
  z: number,
): TextElement {
  const paragraphs: TextParagraph[] = paras.map((p) => ({
    runs: runsOf(p.runs, box.weight),
    ...(p.level > 0 ? { level: p.level } : {}),
    ...(p.number || (box.list && p.level > 0) ? hung(p.level, box.size) : {}),
    // The item keeps the number it had, so a list split over two slides carries on counting.
    ...(p.number ? { bullet: { auto: p.number.auto, start: p.number.n } } : {}),
    ...(box.list ? { spaceAfter: 18 } : {}),
  }))
  return {
    id,
    type: "text",
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rotation: 0,
    opacity: 1,
    zIndex: z,
    role: box.role,
    text: paras.map((p) => p.runs.map((r) => r.text).join("")).join("\n"),
    paragraphs,
    fontFamily: fontOf(look, box.font),
    fontSize: box.size,
    fontWeight: box.weight,
    color: colourOf(look, box.colour),
    italic: box.italic ?? false,
    underline: false,
    align: box.align,
    vAlign: box.vAlign,
    lineHeight: 1.25,
    letterSpacing: 0,
    list: box.list ? "bullet" : "none",
    shadow: null,
    outline: null,
  }
}

function rectElement(id: string, d: Decor, look: Look, z: number): ShapeElement {
  return {
    id,
    type: "shape",
    shape: "rect",
    x: d.x,
    y: d.y,
    w: d.w,
    h: d.h,
    rotation: 0,
    opacity: d.opacity,
    zIndex: z,
    role: "decor",
    fill: d.fill === "accent" ? look.accent : look.background,
    fillType: "solid",
    fillGradient: null,
    stroke: "transparent",
    strokeWidth: 0,
    radius: 0,
    shadow: null,
  }
}

/** Drops what belongs to the old slide: builds, locks, groups, names. */
function strip<T extends SlideElement>(el: T): T {
  const copy = structuredClone(el)
  delete copy.animation
  delete copy.locked
  delete copy.hidden
  delete copy.groupId
  delete copy.name
  delete copy.role
  return copy
}

/** The least of a picture its box may show before the picture is fitted whole instead. */
const LEAST_KEPT = 0.6

function pictureElement(
  id: string,
  box: Box,
  pic: PictureFill,
  z: number,
  backdrop = false,
): SlideElement {
  const frame = { id, x: box.x, y: box.y, w: box.w, h: box.h, rotation: 0, opacity: 1, zIndex: z }
  const el = pic.element
  if (el && el.type === "video") {
    return { ...strip(el), ...frame, fit: "cover" }
  }
  const natural = el && el.type === "image" ? el.natural : undefined
  // Filling the box is the look, unless it would cut away much of what the old
  // slide showed, as with a wide diagram or an equation. Those show whole.
  const shown = el ? el.w / el.h : box.w / box.h
  const kept = Math.min(shown / (box.w / box.h), box.w / box.h / shown)
  const whole = !backdrop && (el?.type === "preview" || kept < LEAST_KEPT)
  const base: ImageElement = {
    type: "image",
    src: pic.src,
    fit: whole ? "contain" : "cover",
    ...(natural ? { natural } : {}),
    ...frame,
  }
  if (el && el.type === "image") {
    // The crop is the focus the old deck chose. Flips come along. Filters and frames are the old design.
    if (el.crop) base.crop = structuredClone(el.crop)
    if (el.flipX) base.flipX = true
    if (el.flipY) base.flipY = true
  }
  if (el?.alt) base.alt = el.alt
  return base
}

/** Table text before it is fitted. `fit.ts` picks the size the rows leave room for. */
const TABLE_FONT = 48

function tableElement(
  id: string,
  box: Box,
  source: TableElement,
  look: Look,
  z: number,
): TableElement {
  const t = strip(source)
  const widths = t.cols.reduce((a, b) => a + b, 0) || 1
  const headerFill = look.accent
  const headerInk = inkOn(headerFill, look)
  const line = { color: look.muted, width: 2 }
  t.cells = t.cells.map((row, r) =>
    row.map((cell) => {
      if (!cell) return cell
      const header = r === 0 && t.style?.firstRow !== false
      return {
        ...cell,
        text: {
          ...cell.text,
          ...(cell.text.paragraphs ? { paragraphs: cell.text.paragraphs.map(plainCell) } : {}),
          fontFamily: CSS_FONT[look.bodyFont],
          fontSize: TABLE_FONT,
          fontWeight: header ? 700 : cell.text.fontWeight,
          color: header ? headerInk : look.text,
          lineHeight: 1.2,
          letterSpacing: 0,
          shadow: null,
          outline: null,
          effect: null,
          fit: "none" as const,
          inset: CELL_INSET,
        },
        fill: header ? headerFill : r % 2 === 1 ? look.surface : look.background,
        borders: { b: line },
      }
    }),
  )
  return {
    ...t,
    id,
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    cols: t.cols.map((c) => (c * box.w) / widths),
    rows: t.rows.map(() => box.h / Math.max(1, t.rows.length)),
    rotation: 0,
    opacity: 1,
    zIndex: z,
  }
}

const CELL_INSET = { l: 24, t: 14, r: 24, b: 14 }

/** A cell's paragraph with the old deck's sizes, colours and spacing taken off. */
function plainCell(p: TextParagraph): TextParagraph {
  return {
    ...(p.align ? { align: p.align } : {}),
    ...(p.list ? { list: p.list } : {}),
    ...(p.level ? { level: p.level } : {}),
    ...(p.bullet?.char ? { list: "bullet" as const } : {}),
    ...(p.bullet?.auto ? { list: "number" as const } : {}),
    runs: p.runs.map((run) => {
      const rest = { ...run }
      delete rest.fontFamily
      delete rest.fontSize
      delete rest.color
      delete rest.highlight
      delete rest.letterSpacing
      return rest
    }),
  }
}

/** Labels the back row can read, without crowding a chart that fills the slide. */
const CHART_FONT = 36

function chartElement(
  id: string,
  box: Box,
  source: ChartElement,
  look: Look,
  z: number,
): ChartElement {
  const c = strip(source)
  const slices = c.kind === "pie" || c.kind === "doughnut"
  const colours = chartPalette(look, slices ? c.categories.length : c.series.length)
  return {
    ...c,
    id,
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rotation: 0,
    opacity: 1,
    zIndex: z,
    // One colour per series, or per slice for a pie. A pie's slices read off the first series.
    series: c.series.map((s, i) => ({
      ...s,
      color: colours[slices ? 0 : i % colours.length] ?? look.accent,
      pointColors: slices ? colours : undefined,
    })),
    font: { family: CSS_FONT[look.bodyFont], size: CHART_FONT, color: look.text },
  }
}

// ─── Slide links ─────────────────────────────────────────────────────────

/** The slide with its slide links pointed where `to` says. A link with nowhere to go becomes plain words. */
export function mapLinks(slide: Slide, to: (index: number) => number | null): Slide {
  const run = (r: TextRun): TextRun => {
    if (!r.link || !("slide" in r.link)) return r
    const { link, ...rest } = r
    const slide = to(link.slide)
    return slide === null ? rest : { ...rest, link: { slide } }
  }
  const body = <T extends TextBody>(t: T): T =>
    t.paragraphs
      ? { ...t, paragraphs: t.paragraphs.map((p) => ({ ...p, runs: p.runs.map(run) })) }
      : t
  return {
    ...slide,
    elements: slide.elements.map((el) => {
      if (el.type === "text") return body(el)
      if (el.type === "shape" && el.text) return { ...el, text: body(el.text) }
      if (el.type === "table") {
        const cells = el.cells.map((row) => row.map((c) => c && { ...c, text: body(c.text) }))
        return { ...el, cells }
      }
      return el
    }),
  }
}

// ─── Slides ─────────────────────────────────────────────────────────────────

function masterOf(look: Look): SlideMaster {
  const background: SlideBackground =
    look.backdrop === "solid"
      ? { type: "solid", color: look.background, gradient: null, image: null }
      : {
          type: "gradient",
          color: look.background,
          gradient: {
            type: "linear",
            angle: 135,
            stops: [
              { color: look.background, position: 0 },
              { color: look.surface, position: 100 },
            ],
          },
          image: null,
        }
  return {
    background,
    elements: [],
    textDefaults: { fontFamily: CSS_FONT[look.bodyFont], color: look.text },
    shapeDefaults: { fill: look.accent },
  }
}

function slideOf(f: FilledSlide, look: Look, master: SlideMaster, newId: () => string): Slide {
  const opener = f.layout === "title" || f.layout === "section" ? f.layout : null
  // A title or section slide with a photo backdrop shows its picture full bleed under a dark overlay.
  // Otherwise its picture sits beside the words.
  const photo = opener && f.picture && look.backdrop === "photo"
  const spec =
    opener && f.picture && !photo ? besideSpec(opener) : layoutSpec(f.layout, f.body.length > 0)
  const elements: SlideElement[] = []
  let z = 1

  if (photo && f.picture) {
    elements.push(pictureElement(newId(), PHOTO_BOX, f.picture, z++, true))
    elements.push(rectElement(newId(), PHOTO_OVERLAY, look, z++))
  }
  const pictureBox = spec.boxes.find((b) => b.slot === "picture")
  if (f.picture && pictureBox && !photo)
    elements.push(pictureElement(newId(), pictureBox, f.picture, z++))
  for (const d of spec.decor) elements.push(rectElement(newId(), d, look, z++))

  for (const box of spec.boxes) {
    if (box.slot === "title" || box.slot === "body" || box.slot === "second") {
      const paras = f[box.slot]
      if (paras.length > 0) elements.push(textElement(newId(), box, paras, look, z++))
    } else if (box.slot === "table" && f.table) {
      elements.push(tableElement(newId(), box, f.table, look, z++))
    } else if (box.slot === "chart" && f.chart) {
      elements.push(chartElement(newId(), box, f.chart, look, z++))
    }
  }

  return {
    id: newId(),
    background: structuredClone(master.background),
    elements,
    ...(f.notes.length > 0 ? { notes: f.notes } : {}),
  }
}

function assemble(
  filled: FilledSlide[],
  look: Look,
  opts: BuildOptions,
  hidden: { slide: Slide; index: number }[],
  from: Presentation,
): { slides: Slide[]; master: SlideMaster } {
  const newId = opts.newId ?? (() => crypto.randomUUID())
  const master = masterOf(look)

  // A slide link pointed at a place in the old deck. It follows the first new slide that shows that slide's content.
  const home = new Map<number, number>()
  filled.forEach((f, i) => {
    for (const n of f.from) if (!home.has(n)) home.set(n, i)
  })
  hidden.forEach((h, i) => home.set(h.index + 1, filled.length + i))
  const links = (slide: number) => home.get(slide + 1) ?? null

  const slides = filled.map((f) => slideOf(f, look, master, newId))
  for (const h of hidden) {
    // The new deck has its own master and size, so the old ones come along on the slide.
    const copy = structuredClone(flattenForDisplay(h.slide, from.master, from.size))
    delete copy.origin
    slides.push({ ...copy, hidden: true })
  }
  return { slides: slides.map((s) => mapLinks(s, links)), master }
}

/**
 * New look: the old deck's content in the plan's layouts and look. Every
 * piece is copied by reference. Hidden slides go to the end, still hidden.
 */
export function buildNewLook(
  source: Presentation,
  ex: Extracted,
  plan: Plan,
  opts: BuildOptions,
): Presentation {
  const lookup = byId(ex)
  const filled: FilledSlide[] = plan.slides.map((s) => {
    const f: FilledSlide = {
      layout: s.layout,
      title: [],
      body: [],
      second: [],
      notes: [],
      from: [],
    }
    const seen = new Set<number>()
    const note = (n: number) => {
      if (!seen.has(n)) {
        seen.add(n)
        f.from.push(n)
      }
    }
    for (const slot of ["title", "body", "second"] as const) {
      for (const id of s[slot]) {
        const p = lookup.get(id)
        if (p?.kind === "paragraph") {
          f[slot].push(p)
          note(p.slide)
        }
      }
    }
    // A slide that carries on from the one before shows the same title again.
    if (f.title.length === 0) {
      for (const id of s.again ?? []) {
        const p = lookup.get(id)
        if (p?.kind === "paragraph") f.title.push(p)
      }
    }
    const pic = lookup.get(s.picture[0] ?? "")
    if (pic?.kind === "picture") {
      f.picture = { media: pic.media, element: pic.element, src: pic.src }
      note(pic.slide)
    }
    const table = lookup.get(s.table[0] ?? "")
    if (table?.kind === "table") {
      f.table = table.element
      note(table.slide)
    }
    const chart = lookup.get(s.chart[0] ?? "")
    if (chart?.kind === "chart") {
      f.chart = chart.element
      note(chart.slide)
    }
    for (const id of s.notes) {
      const n = lookup.get(id) as NotePiece | undefined
      if (n?.kind === "note") f.notes.push(...n.paragraphs)
    }
    return f
  })

  const hidden = source.slides.flatMap((slide, index) => (slide.hidden ? [{ slide, index }] : []))
  const { slides, master } = assemble(filled, plan.look, opts, hidden, source)
  return deck({
    id: (opts.newId ?? (() => crypto.randomUUID()))(),
    title: `${source.title} (new look)`,
    master,
    slides,
    from: source.id,
    now: opts.now,
  })
}

export function deck(d: {
  id: string
  title: string
  master: SlideMaster
  slides: Slide[]
  from?: string
  now: number
}): Presentation {
  return {
    id: d.id,
    title: d.title,
    size: { w: SLIDE_W, h: SLIDE_H },
    master: d.master,
    slides: d.slides,
    createdAt: d.now,
    updatedAt: d.now,
    version: PRESENTATION_VERSION,
    origin: { kind: "claude", ...(d.from ? { from: d.from } : {}), model: MODEL, at: d.now },
  }
}
