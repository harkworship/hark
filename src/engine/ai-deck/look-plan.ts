/**
 * The New look plan the model returns, and how it is cleaned before anything
 * is built. The model is never trusted: unknown ids, repeats, ids in the wrong
 * slot, bad colours and layouts it made up are all repaired here, and every
 * piece of the old deck lands in the new one exactly once.
 */
import { contrastRatio, luminance } from "@/lib/readability"
import type { Content, Extracted, NotePiece } from "./extract"
import { PlanError } from "./plan"

export const LAYOUTS = [
  "title",
  "section",
  "statement",
  "bullets",
  "two-columns",
  "picture-left",
  "picture-right",
  "full-picture",
  "quote",
  "verse",
  "table",
  "chart",
] as const
export type Layout = (typeof LAYOUTS)[number]

/** Fonts Hark ships, so every output shows them with no download. */
export const FONTS = [
  "Inter",
  "Source Serif",
  "Geist",
  "Barlow Condensed",
  "Carlito",
  "Caladea",
  "Arimo",
  "Tinos",
] as const
export type FontName = (typeof FONTS)[number]

export const BACKDROPS = ["solid", "gradient", "photo"] as const
export type Backdrop = (typeof BACKDROPS)[number]

export interface Look {
  background: string
  surface: string
  text: string
  muted: string
  accent: string
  headingFont: FontName
  bodyFont: FontName
  backdrop: Backdrop
}

/** Used whenever the model's look can't be trusted. Dark, warm and high contrast. */
export const DEFAULT_LOOK: Look = {
  background: "#0E1A2B",
  surface: "#16263D",
  text: "#F4F1EA",
  muted: "#A9B4C2",
  accent: "#E8B04B",
  headingFont: "Source Serif",
  bodyFont: "Inter",
  backdrop: "gradient",
}

/** Text on the background and on the surface. */
export const TEXT_RATIO = 4.5
/** Muted text and accent text, which are used larger or less. */
export const MUTED_RATIO = 3

export type Rgb = [number, number, number]

/** `#rgb` or `#rrggbb` as numbers, or null. Anything else, alpha included, is not a colour here. */
export function parseHex(c: unknown): Rgb | null {
  if (typeof c !== "string") return null
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim())
  if (!m) return null
  let h = m[1]!
  if (h.length === 3) h = [...h].map((x) => x + x).join("")
  const n = parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export const toHex = ([r, g, b]: Rgb): string =>
  "#" +
  [r, g, b]
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()

const lum = (c: Rgb) => luminance(c[0], c[1], c[2])
export const ratio = (a: Rgb, b: Rgb) => contrastRatio(lum(a), lum(b))
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

const NEAR_WHITE: Rgb = [248, 248, 246]
const NEAR_BLACK: Rgb = [17, 17, 17]

const isFont = (f: unknown): f is FontName => (FONTS as readonly unknown[]).includes(f)
const isBackdrop = (f: unknown): f is Backdrop => (BACKDROPS as readonly unknown[]).includes(f)

/**
 * A look the room can read. A bad colour sends the whole look back to the
 * default. Text that can't reach 4.5 to 1 on the background and the surface
 * becomes near white or near black, whichever reads better. Muted text and the
 * accent, which carries the verse reference, are held to 3 to 1.
 */
export function cleanLook(raw: unknown): Look {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const bg = parseHex(r.background)
  const surface = parseHex(r.surface)
  const text = parseHex(r.text)
  const muted = parseHex(r.muted)
  const accent = parseHex(r.accent)
  if (!bg || !surface || !text || !muted || !accent) return { ...DEFAULT_LOOK }

  const out: Look = {
    background: toHex(bg),
    surface: toHex(surface),
    text: toHex(text),
    muted: toHex(muted),
    accent: toHex(accent),
    headingFont: isFont(r.heading_font) ? r.heading_font : DEFAULT_LOOK.headingFont,
    bodyFont: isFont(r.body_font) ? r.body_font : DEFAULT_LOOK.bodyFont,
    backdrop: isBackdrop(r.backdrop) ? r.backdrop : DEFAULT_LOOK.backdrop,
  }

  const worst = (c: Rgb, against: Rgb[]) => Math.min(...against.map((a) => ratio(c, a)))
  let ground: Rgb[] = [bg, surface]
  let ink = text
  if (worst(ink, ground) < TEXT_RATIO) {
    ink = [NEAR_WHITE, NEAR_BLACK].reduce((a, b) => (worst(a, ground) >= worst(b, ground) ? a : b))
    if (worst(ink, ground) < TEXT_RATIO) {
      // A mid-grey surface can defeat both. The background can always be read, so use it.
      out.surface = out.background
      ground = [bg]
    }
    out.text = toHex(ink)
  }

  if (worst(muted, ground) < MUTED_RATIO) {
    // Walk from muted back toward the text colour until it reads. The text colour itself always does.
    let found = ink
    for (const t of [0.25, 0.5, 0.75]) {
      const c = mix(muted, ink, t)
      if (worst(c, ground) >= MUTED_RATIO) {
        found = c
        break
      }
    }
    out.muted = toHex(found)
  }
  if (worst(accent, ground) < MUTED_RATIO) out.accent = out.text
  return out
}

// ─── New look plan ──────────────────────────────────────────────────────────

export type Slot = "title" | "body" | "second" | "picture" | "table" | "chart"

/** What each layout can show. A picture on a title or section slide fills it under a photo backdrop, and sits beside the words otherwise. */
export const SLOTS: Record<Layout, readonly Slot[]> = {
  title: ["title", "body", "picture"],
  section: ["title", "picture"],
  statement: ["body"],
  bullets: ["title", "body"],
  "two-columns": ["title", "body", "second"],
  "picture-left": ["picture", "title", "body"],
  "picture-right": ["picture", "title", "body"],
  "full-picture": ["picture", "body"],
  quote: ["body", "second"],
  verse: ["body", "second"],
  table: ["title", "table"],
  chart: ["title", "chart"],
}

/** One slide of the new deck, as lists of piece ids. */
export interface PlannedSlide {
  layout: Layout
  title: string[]
  body: string[]
  second: string[]
  picture: string[]
  table: string[]
  chart: string[]
  notes: string[]
  /** The title of the slide before, shown again because this slide carries on from it. Not counted as a placement. */
  again: string[]
}

export interface Plan {
  look: Look
  slides: PlannedSlide[]
}

export interface CleanedPlan {
  plan: Plan
  /** Pieces the model never placed, now on slides at the end. */
  leftover: number
}

const isLayout = (l: unknown): l is Layout => (LAYOUTS as readonly unknown[]).includes(l)

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []

const emptySlide = (layout: Layout): PlannedSlide => ({
  layout,
  title: [],
  body: [],
  second: [],
  picture: [],
  table: [],
  chart: [],
  notes: [],
  again: [],
})

const hasContent = (s: PlannedSlide) =>
  s.title.length +
    s.body.length +
    s.second.length +
    s.picture.length +
    s.table.length +
    s.chart.length >
  0

const PARAGRAPH_SLOTS = ["title", "body", "second"] as const

/** Paragraphs per leftover slide, so a long run of them doesn't make one crowded slide. */
const LEFTOVER_PARAGRAPHS = 6

/** The layout for a spilled piece, one slide each. */
function spillSlide(p: Content): PlannedSlide {
  const layout: Layout =
    p.kind === "picture"
      ? "full-picture"
      : p.kind === "table"
        ? "table"
        : p.kind === "chart"
          ? "chart"
          : "bullets"
  const s = emptySlide(layout)
  if (p.kind === "picture") s.picture = [p.id]
  else if (p.kind === "table") s.table = [p.id]
  else if (p.kind === "chart") s.chart = [p.id]
  else s.body = [p.id]
  return s
}

/**
 * Makes one slide hold only what its layout can show. A paragraph in a slot the
 * layout lacks moves to the nearest one that it has. A piece with no place
 * (a second table, a picture on a quote) spills onto a slide of its own after
 * this one, so it's still shown exactly once.
 */
function fit(s: PlannedSlide, piece: (id: string) => Content | undefined): PlannedSlide[] {
  const spilled: PlannedSlide[] = []
  const spill = (id: string) => {
    const p = piece(id)
    if (p) spilled.push(spillSlide(p))
  }

  // A picture layout with no picture, or a table or chart layout with nothing in it, is a text slide.
  const needs: Partial<Record<Layout, Slot>> = {
    "picture-left": "picture",
    "picture-right": "picture",
    "full-picture": "picture",
    table: "table",
    chart: "chart",
  }
  const need = needs[s.layout]
  if (need && s[need].length === 0) s.layout = "bullets"

  // A section with body text is a title slide: the text is its subtitle.
  if (s.layout === "section" && (s.body.length > 0 || s.second.length > 0)) s.layout = "title"

  const slots = SLOTS[s.layout]
  const has = (slot: Slot) => slots.includes(slot)

  // Single-item slots keep the first and spill the rest.
  for (const slot of ["picture", "table", "chart"] as const) {
    const list = s[slot]
    if (has(slot)) {
      for (const id of list.slice(1)) spill(id)
      s[slot] = list.slice(0, 1)
    } else {
      for (const id of list) spill(id)
      s[slot] = []
    }
  }

  const all = { title: s.title, body: s.body, second: s.second }
  if (s.layout === "table" || s.layout === "chart") {
    // Only a title fits above the table or chart. Other paragraphs go to a text slide after it.
    const extra = [...all.body, ...all.second]
    s.title = all.title
    s.body = []
    s.second = []
    if (s.title.length > 0) s.again = []
    if (extra.length > 0) {
      const after = emptySlide("bullets")
      after.body = extra
      spilled.unshift(after)
    }
    return [s, ...spilled]
  }

  // Paragraphs fold into the slots the layout has, in reading order: title, body, second.
  const here = PARAGRAPH_SLOTS.filter((x) => slots.includes(x))
  const home = here.includes("body") ? "body" : (here[0] ?? "body")
  const moved: typeof all = { title: [], body: [], second: [] }
  for (const slot of PARAGRAPH_SLOTS) moved[here.includes(slot) ? slot : home].push(...all[slot])
  s.title = moved.title
  s.body = moved.body
  s.second = moved.second
  // A carried title only shows where the layout has a title and the slide has none of its own.
  if (!here.includes("title") || s.title.length > 0) s.again = []
  return [s, ...spilled]
}

/** Layouts whose body can take a stray line without changing what the slide is. */
const TAKES_LINES: readonly Layout[] = [
  "title",
  "section",
  "bullets",
  "two-columns",
  "picture-left",
  "picture-right",
]

/**
 * Puts the pieces the model left out back in `fitted`, in place, and returns
 * how many there were. A paragraph goes into the slide that holds the piece
 * before it on the same source slide (or after, if it was the first), next to
 * that piece. Where the layout has no room for a line, or the piece is a
 * picture, table or chart, it goes on a slide of its own straight after.
 */
function rejoin(fitted: PlannedSlide[], ex: Extracted): number {
  const at = new Map<string, { slide: number; slot: (typeof PARAGRAPH_SLOTS)[number] | null }>()
  fitted.forEach((s, i) => {
    for (const slot of PARAGRAPH_SLOTS) for (const id of s[slot]) at.set(id, { slide: i, slot })
    for (const slot of ["picture", "table", "chart"] as const) {
      for (const id of s[slot]) at.set(id, { slide: i, slot: null })
    }
  })
  const unplaced = ex.pieces.filter((p) => !at.has(p.id))
  if (unplaced.length === 0) return 0

  // Slides to insert after an existing one, keyed by its index, and the tail.
  const after = new Map<number, PlannedSlide[]>()
  const tail: PlannedSlide[] = []
  const addLine = (list: PlannedSlide[], id: string) => {
    let last = list[list.length - 1]
    if (!last || last.layout !== "bullets" || last.body.length >= LEFTOVER_PARAGRAPHS) {
      last = emptySlide("bullets")
      list.push(last)
    }
    last.body.push(id)
  }
  const listAfter = (i: number) => {
    const list = after.get(i) ?? []
    after.set(i, list)
    return list
  }

  for (const p of unplaced) {
    const same = ex.pieces.filter((q) => q.slide === p.slide)
    const k = same.indexOf(p)
    const before = same
      .slice(0, k)
      .reverse()
      .find((q) => at.has(q.id))
    const next = same.slice(k + 1).find((q) => at.has(q.id))
    const near = before ?? next
    const where = near ? at.get(near.id) : undefined
    if (!where) {
      if (p.kind === "paragraph") addLine(tail, p.id)
      else tail.push(spillSlide(p))
      continue
    }
    const s = fitted[where.slide]!
    if (p.kind !== "paragraph") {
      listAfter(where.slide).push(spillSlide(p))
      continue
    }
    if (!TAKES_LINES.includes(s.layout)) {
      addLine(listAfter(where.slide), p.id)
      continue
    }
    // A section that gains a line is a title slide, with the line as its subtitle.
    if (s.layout === "section") s.layout = "title"
    // Next to the neighbour when it's in the body or second column, else at the top of the body.
    const slot = where.slot === "second" ? "second" : "body"
    const list = s[slot]
    const i = near && where.slot === slot ? list.indexOf(near.id) : -1
    if (i < 0) list.splice(near === before ? 0 : list.length, 0, p.id)
    else list.splice(near === before ? i + 1 : i, 0, p.id)
    at.set(p.id, { slide: where.slide, slot })
  }

  for (const i of [...after.keys()].sort((a, b) => b - a)) fitted.splice(i + 1, 0, ...after.get(i)!)
  fitted.push(...tail)
  return unplaced.length
}

/** Which piece a note goes with when the model didn't place it. */
function homeFor(note: NotePiece, ex: Extracted, slideOf: Map<string, number>): number | undefined {
  const same = ex.pieces.filter((p) => p.slide === note.slide)
  const first = same.find((p) => p.kind === "paragraph") ?? same[0]
  return first ? slideOf.get(first.id) : undefined
}

/**
 * Cleans the model's reply to a plan the builder can use, and checks it
 * against `ex` so that every piece of the old deck appears exactly once.
 * Throws `PlanError` only when the reply isn't an object with a slide list.
 */
export function cleanPlan(reply: unknown, ex: Extracted): CleanedPlan {
  if (
    !reply ||
    typeof reply !== "object" ||
    !Array.isArray((reply as { slides?: unknown }).slides)
  ) {
    throw new PlanError("The reply has no slides.")
  }
  const raw = reply as { look?: unknown; slides: unknown[] }
  const look = cleanLook(raw.look)

  const pieces = new Map<string, Content>(ex.pieces.map((p) => [p.id, p]))
  const noteById = new Map<string, NotePiece>(ex.notes.map((n) => [n.id, n]))
  const used = new Set<string>()

  // 1. Route ids by what they are. Unknown ids and repeats drop here, except
  // a title repeated from the slide before, which marks a slide that carries on.
  const routed: PlannedSlide[] = []
  let before: string[] = []
  for (const item of raw.slides) {
    if (!item || typeof item !== "object") continue
    const r = item as Record<string, unknown>
    const s = emptySlide(isLayout(r.layout) ? r.layout : "bullets")
    for (const slot of ["title", "body", "second", "picture", "table", "chart", "notes"] as const) {
      for (const id of ids(r[slot])) {
        if (used.has(id)) {
          if (slot === "title" && before.includes(id) && !s.again.includes(id)) s.again.push(id)
          continue
        }
        const p = pieces.get(id)
        const note = noteById.get(id)
        if (note) {
          used.add(id)
          s.notes.push(id)
        } else if (p) {
          used.add(id)
          if (p.kind === "paragraph") {
            s[slot === "title" || slot === "second" ? slot : "body"].push(id)
          } else {
            s[p.kind].push(id)
          }
        }
      }
    }
    routed.push(s)
    before = s.title.length > 0 ? s.title : s.again
  }

  // 2. Make each slide hold what its layout can show. Drop what's left empty.
  // Notes on a slide that goes are reattached in step 4.
  const fitted: PlannedSlide[] = []
  for (const s of routed) {
    if (!hasContent(s)) continue
    fitted.push(...fit(s, (id) => pieces.get(id)).filter(hasContent))
  }

  // 3. Anything never placed goes back beside its neighbour from the same
  // source slide: a label after its title, a footer after the last line. What
  // has no placed neighbour goes on slides at the end. No new words either way.
  const unplaced = rejoin(fitted, ex)

  // 4. Notes the model dropped, or put on a slide that went away, join the slide of the same source slide.
  const slideOf = new Map<string, number>()
  fitted.forEach((s, i) => {
    for (const slot of ["title", "body", "second", "picture", "table", "chart"] as const) {
      for (const id of s[slot]) slideOf.set(id, i)
    }
  })
  const onSlide = new Set<string>()
  for (const s of fitted) for (const id of s.notes) onSlide.add(id)
  for (const note of ex.notes) {
    if (onSlide.has(note.id)) continue
    const at = homeFor(note, ex, slideOf) ?? fitted.length - 1
    if (at >= 0) fitted[at]!.notes.push(note.id)
  }

  return { plan: { look, slides: fitted }, leftover: unplaced }
}
