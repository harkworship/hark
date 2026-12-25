/**
 * Making slides and decks from a kit: the words per slide, which frame each
 * slide takes, and the one frame the kits do not draw, a full-bleed picture
 * with a caption band. The Builder and, later, the slide editor call this.
 */
import type {
  ImageElement,
  Presentation,
  ShapeElement,
  Slide,
  TextElement,
} from "@/types/presentation"
import { PRESENTATION_VERSION, SLIDE_H, SLIDE_W } from "@/types/presentation"
import { chooseTitleFrame, isConnector } from "./lockup"
import { KITS, frameById, framesOf } from "./index"
import { defaultMeter, parseMarked, wrap } from "./meter"
import type { Meter } from "./meter"
import { renderAll, renderFrame } from "./render"
import type { FrameContent, RenderOptions } from "./render"
import type { Frame, FrameRole, Kit, KitId, SlotName } from "./types"

/**
 * The words a slide carries, named for what they are and not for the slot
 * they land in. `title` becomes the lockup on a title frame, the heading on a
 * point-sub or closing frame and so on. `sub` becomes the sub line or the
 * detail line. A frame has no place for words it has no slot for.
 */
export interface SlideWords {
  title?: string
  sub?: string
  kicker?: string
  lyric?: string
  verse?: string
  reference?: string
  what?: string
  when?: string
  where?: string
}

const hasSlot = (frame: Frame, slot: SlotName): boolean =>
  frame.layers.some((l) => l.type === "text" && l.slot === slot)

/** The words for a frame's own slots. */
export function contentFor(frame: Frame, w: SlideWords): FrameContent {
  const out: FrameContent = {}
  const put = (slot: SlotName, v: string | undefined) => {
    const t = v?.trim()
    if (t && hasSlot(frame, slot)) out[slot] = t
  }
  if (w.title?.trim()) {
    const slot = (["lockup", "title", "heading", "what"] as const).find((s) => hasSlot(frame, s))
    // A title slot that is the series title takes plain words, never key marks.
    if (slot) put(slot, slot === "lockup" ? w.title.replace(/\*/g, "") : w.title)
  }
  const sub = w.sub?.trim()
  if (sub) put(hasSlot(frame, "sub") ? "sub" : "line", sub)
  put("kicker", w.kicker)
  put("lyric", w.lyric)
  put("verse", w.verse)
  put("reference", w.reference)
  put("what", w.what)
  // Alternate point frames use a subtitle. Some announcements only have the event line.
  const label = w.kicker?.trim()
  if (label && !out.kicker) {
    if (out.what) out.what = `${label} · ${out.what}`
    else if (!out.sub) put("sub", label)
  }
  put("when", w.when)
  put("where", w.where)
  return out
}

// ─── Frame choice ───────────────────────────────────────────────────────────

const bgKey = (f: Frame): string => {
  const b = f.background
  return b.kind === "art" ? `${b.art}${b.flipX ? "~" : ""}` : b.kind === "solid" ? b.colour : "none"
}

const hasSide = (f: Frame): boolean => f.layers.some((l) => l.type === "image" && l.art === "side")

/** How many slides in a row may share a background. */
export const MAX_SAME_BACKGROUND = 3
/** After this many slides without one, a frame with the side panel is preferred. */
const SIDE_EVERY = 4

/**
 * Picks the frame variant for each slide in turn so a deck does not repeat
 * itself. The same frame is never used twice in a row while another variant
 * exists, no background shows more than three times in a row where the role
 * allows it, and a frame with the side panel comes up every few slides, as it
 * does in the designer's sample services.
 */
export class Rotation {
  private last: Frame | null = null
  private run = 0
  private since = SIDE_EVERY
  private used = new Map<Frame, number>()
  private turn = 0

  next(candidates: Frame[]): Frame {
    const last = this.last
    const lastKey = last ? bgKey(last) : ""
    let pool = candidates.filter((f) => f !== last)
    const apart = pool.filter((f) => !(bgKey(f) === lastKey && this.run >= MAX_SAME_BACKGROUND))
    if (apart.length) pool = apart
    if (!pool.length) pool = candidates
    const wantSide = this.since >= SIDE_EVERY
    const sided = pool.filter((f) => hasSide(f) === wantSide)
    if (sided.length) pool = sided
    // The one used longest ago, never-used first, in the kit's own order.
    const pick = pool.reduce((a, b) =>
      (this.used.get(b) ?? -1) < (this.used.get(a) ?? -1) ? b : a,
    )
    this.used.set(pick, this.turn++)
    this.run = bgKey(pick) === lastKey ? this.run + 1 : 1
    this.since = hasSide(pick) ? 0 : this.since + 1
    this.last = pick
    return pick
  }
}

/** The frames a role may use, and `scripture-long` frames too when the verse is long. */
export function candidatesFor(kit: Kit, role: FrameRole, long: boolean): Frame[] {
  const own = framesOf(kit, role)
  if (role === "scripture" && long) {
    const more = framesOf(kit, "scripture-long")
    if (more.length) return more
  }
  if (own.length) return own
  // A kit without the role falls back the way the spec says.
  const fallback: Partial<Record<FrameRole, FrameRole>> = {
    "title-2": "title",
    statement: "point",
    "point-sub": "point",
    "scripture-long": "scripture",
    announcement: "point-sub",
    closing: "title",
    lyrics: "scripture",
  }
  const via = fallback[role]
  return via ? candidatesFor(kit, via, long) : []
}

// ─── Slides ─────────────────────────────────────────────────────────────────

export interface KitOptions extends RenderOptions {
  /** Called before a frame is drawn, with the words, to choose among its variants. */
  rotation?: Rotation
  /** The series title, for the corner bug on the picture slide. */
  series?: string
}

let counter = 0
const idOf = (o: KitOptions) =>
  o.newId ?? (() => `kit-${Date.now().toString(36)}-${(counter++).toString(36)}`)

/** Whether a verse is long enough to start in a scripture-long frame. */
const LONG_VERSE_CHARS = 150

function slidesFrom(kit: Kit, frame: Frame, content: FrameContent, o: KitOptions): Slide[] {
  const id = idOf(o)
  return renderAll(kit, frame, content, { ...o, newId: id }).map((r) => ({
    id: id(),
    background: r.background,
    elements: r.elements,
  }))
}

/**
 * The slides for one role with these words: one, or more when the words do
 * not fit the frame and split. The title role picks the title frame that
 * holds the series title biggest.
 */
export function kitSlide(
  kitId: KitId,
  role: FrameRole,
  words: SlideWords,
  options: KitOptions = {},
): Slide[] {
  const kit = KITS[kitId]
  const long = (words.verse?.length ?? 0) > LONG_VERSE_CHARS
  const cands = candidatesFor(kit, role, long)
  if (!cands.length) return []
  let frame = options.rotation ? options.rotation.next(cands) : cands[0]!
  if ((role === "title" || role === "title-2") && words.title) {
    frame = chooseTitleFrame(kit, words.title.replace(/\*/g, ""), frame, { meter: options.meter })
  }
  const made = slidesFrom(kit, frame, contentFor(frame, words), options)
  if (made.length === 0) return made
  if (made.length === 1) {
    // A heading shrunk well below its design size reads as a smaller, less
    // important point than the one before it. A wider frame often keeps it.
    let best = made
    let bestKept = keptSize(frame, made[0]!)
    for (const f of bestKept < SHRUNK ? cands : []) {
      if (f === frame) continue
      const other = slidesFrom(kit, f, contentFor(f, words), options)
      const k = other.length === 1 ? keptSize(f, other[0]!) : 0
      if (k > bestKept) [best, bestKept] = [other, k]
    }
    return best
  }
  // Words are cut only when none of the kit's frames for the role holds them
  // whole. The narrow variants split verses and explanations the wide ones
  // fit, which reads as a broken verse or half a sentence.
  const more = role === "scripture" ? framesOf(kit, "scripture-long") : []
  const others = [...new Set([...cands, ...more])].filter((f) => f !== frame)
  for (const f of others) {
    const whole = slidesFrom(kit, f, contentFor(f, words), options)
    if (whole.length === 1) return whole
  }
  return made
}

/** Below this share of its design size, a heading looks demoted. */
const SHRUNK = 0.8

const HEADINGS: ReadonlySet<string> = new Set<SlotName>(["title", "heading", "what"])

/** The smallest share of its design size any heading on the slide kept. */
function keptSize(frame: Frame, slide: Slide): number {
  let kept = 1
  for (const e of slide.elements) {
    if (e.type !== "text" || !e.name || !HEADINGS.has(e.name)) continue
    const layer = frame.layers.find((l) => l.type === "text" && l.slot === e.name)
    if (layer?.type === "text") kept = Math.min(kept, e.fontSize / layer.style.size)
  }
  return kept
}

/** The series title as the corner bug writes it: connectors in the key style. */
export function bugLabel(title: string): string {
  return title
    .replace(/\*/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, _i, all) =>
      isConnector(w) && all.some((x) => !isConnector(x)) ? `*${w.toLowerCase()}*` : w,
    )
    .join(" ")
}

/** The notes-bg frame's bug: its elements without its background. */
function bugElements(
  kit: Kit,
  series: string,
  o: KitOptions,
): { els: Slide["elements"]; w: number } {
  const frame = frameById(kit, "notes-bg")
  if (!frame || !series.trim()) return { els: [], w: 0 }
  const r = renderFrame(kit, frame, { label: bugLabel(series) }, o)
  const label = r.elements.find((e): e is TextElement => e.type === "text")
  return { els: r.elements, w: label ? label.x + measureWidth(label, o.meter ?? defaultMeter) : 0 }
}

function measureWidth(el: TextElement, meter: Meter): number {
  const key = el.paragraphs?.flatMap((p) => p.runs).find((r) => r.fontSize)
  const w = wrap(
    parseMarked(el.text),
    1e6,
    (k) => ({
      family: k && key?.fontFamily ? key.fontFamily : el.fontFamily,
      weight: el.fontWeight,
      italic: !!el.italic,
      size: k && key?.fontSize ? key.fontSize : el.fontSize,
      letterSpacing: el.letterSpacing,
    }),
    meter,
  )
  return w.widest
}

const BAND_TOP = 860
const CAPTION_FLOOR = 48

/**
 * A full-bleed picture with the kit's type: a paper band along the bottom
 * with the caption in the kit's line font, and the kit's corner bug top left
 * on a small paper tab so it reads on any photo.
 */
export function pictureSlide(
  kitId: KitId,
  src: string,
  caption: string,
  options: KitOptions & { natural?: { w: number; h: number } } = {},
): Slide {
  const kit = KITS[kitId]
  const id = idOf(options)
  const meter = options.meter ?? defaultMeter
  const paper = frameById(kit, "notes-bg")?.background
  const paperColour = paper && paper.kind === "art" ? paper.fallback : "#FFFFFF"
  const line = kit.fonts.line!
  const ink =
    kit.frames
      .flatMap((f) => f.layers)
      .find((l): l is Extract<typeof l, { type: "text" }> => l.type === "text" && l.slot === "line")
      ?.style.colour ?? "#111111"
  let z = 0
  const elements: Slide["elements"] = []
  const photo: ImageElement = {
    id: id(),
    type: "image",
    x: 0,
    y: 0,
    w: SLIDE_W,
    h: SLIDE_H,
    rotation: 0,
    opacity: 1,
    zIndex: z++,
    src,
    fit: "cover",
    name: "Picture",
    ...(options.natural ? { natural: options.natural } : {}),
  }
  elements.push(photo)

  const text = caption.replace(/\*/g, "").trim()
  let shown = text
  if (text) {
    const w = 1728
    const family = line.family
    let size = line.size[1]
    const lines = (value: string) =>
      wrap(
        parseMarked(value),
        w,
        () => ({ family, weight: line.weight, italic: line.italic, size, letterSpacing: 0 }),
        meter,
      ).lines
    while (size > CAPTION_FLOOR && lines(text) > 2) size = Math.max(CAPTION_FLOOR, size - 4)
    if (lines(text) > 2) {
      // Find the longest prefix that still leaves room for the ellipsis.
      const words = text.split(/\s+/)
      let low = 1
      let high = words.length - 1
      while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        if (lines(words.slice(0, mid).join(" ") + "…") <= 2) low = mid
        else high = mid - 1
      }
      shown = words.slice(0, low).join(" ") + "…"
    }
    const n = lines(shown)
    const h = Math.ceil(n * size * 1.25)
    const top = Math.min(BAND_TOP, SLIDE_H - h - 120)
    const band: ShapeElement = {
      id: id(),
      type: "shape",
      shape: "rect",
      x: 0,
      y: top,
      w: SLIDE_W,
      h: SLIDE_H - top,
      rotation: 0,
      opacity: 0.94,
      zIndex: z++,
      fill: paperColour,
      stroke: "transparent",
      strokeWidth: 0,
      radius: 0,
      role: "decor",
      name: "Caption band",
    }
    elements.push(band)
    const caption1: TextElement = {
      id: id(),
      type: "text",
      x: 96,
      y: top + (SLIDE_H - top - h) / 2,
      w,
      h,
      rotation: 0,
      opacity: 1,
      zIndex: z++,
      role: "caption",
      name: "Caption",
      text: shown,
      paragraphs: [{ runs: [{ text: shown }] }],
      fontFamily: family,
      fontSize: size,
      fontWeight: line.weight,
      color: ink,
      italic: line.italic,
      underline: false,
      align: "left",
      vAlign: "middle",
      lineHeight: 1.25,
      letterSpacing: 0,
      shadow: null,
      outline: null,
    }
    elements.push(caption1)
  }

  const series = options.series?.trim()
  if (series) {
    const { els, w } = bugElements(kit, series, { ...options, newId: id })
    if (els.length) {
      const tab: ShapeElement = {
        id: id(),
        type: "shape",
        shape: "rect",
        x: 64,
        y: 72,
        w: Math.min(SLIDE_W - 128, Math.max(w, 400) - 64 + 56),
        h: 100,
        rotation: 0,
        opacity: 0.94,
        zIndex: z++,
        fill: paperColour,
        stroke: "transparent",
        strokeWidth: 0,
        radius: 12,
        role: "decor",
        name: "Corner bug tab",
      }
      elements.push(tab)
      for (const e of els) elements.push({ ...e, zIndex: z++ })
    }
  }
  return {
    id: id(),
    background: { type: "solid", color: paperColour },
    elements,
    ...(shown === text ? {} : { notes: [text] }),
  }
}

/** A deck master in the kit's ground colour, with the kit's body type as the default. */
export function kitMaster(kit: Kit): Presentation["master"] {
  const paper = frameById(kit, "notes-bg")?.background
  const colour = paper && paper.kind === "art" ? paper.fallback : "#FFFFFF"
  return {
    background: { type: "solid", color: colour },
    elements: [],
    textDefaults: { fontFamily: kit.fonts.line!.family },
    shapeDefaults: {},
  }
}

/** A deck in a kit with its title slide, for the editor to add to. */
export function newKitDeck(
  kitId: KitId,
  title: string,
  options: KitOptions & { now?: number; deckId?: string } = {},
): Presentation {
  const kit = KITS[kitId]
  const now = options.now ?? Date.now()
  const slides = kitSlide(kitId, "title", { title }, options)
  return {
    id: options.deckId ?? options.newId?.() ?? crypto.randomUUID(),
    title,
    size: { w: SLIDE_W, h: SLIDE_H },
    master: kitMaster(kit),
    slides,
    createdAt: now,
    updatedAt: now,
    version: PRESENTATION_VERSION,
  }
}
