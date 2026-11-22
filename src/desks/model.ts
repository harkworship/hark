/**
 * Desks: layouts the operator makes. A desk places some of the pieces on a
 * 12 by 12 snap grid. The cells are not all the same size: the desk view sizes
 * the tracks so Main lands on the Live screen's Figma grid (see GRID_COLUMNS
 * and GRID_ROWS in desk-view.tsx). Everything here is plain data and pure
 * functions, so the store, the views and the tests share one set of rules.
 */

export const COLS = 12
export const ROWS = 12

/** Every piece Hark has. Each piece appears at most once per desk. */
export const PIECES = [
  "schedule",
  "transcript",
  "preview",
  "program",
  "search",
  "slides",
  "heard",
  "summary",
  "timer",
  "captions",
] as const

export type PieceId = (typeof PIECES)[number]

export const PIECE_NAME: Record<PieceId, string> = {
  schedule: "Schedule",
  transcript: "Transcript",
  preview: "Preview",
  program: "On screen",
  search: "Search",
  slides: "Slides",
  heard: "Heard today",
  summary: "Sermon summary",
  timer: "Sermon timer",
  captions: "Live captions",
}

/** Taking these off a desk asks first, since they are how the operator sees the output. */
export const ASK_BEFORE_REMOVING: ReadonlySet<PieceId> = new Set(["preview", "program"])

/** A spot on the grid, in cells. x and y count from the top left. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Layout = Partial<Record<PieceId, Rect>>

/** Same spot and size, or both off the desk. */
export function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  if (!a || !b) return a === b
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
}

export interface Desk {
  id: string
  name: string
  pieces: Layout
}

/** The smallest a piece can be, in cells. */
export const MIN_W = 2
export const MIN_H = 2

export type Template = "main" | "worship" | "sermon"

export const TEMPLATE_NAME: Record<Template, string> = {
  main: "Main",
  worship: "Worship",
  sermon: "Sermon",
}

// Rows 0 and 1 are the captions strip and rows 6 and 7 the search strip, so
// a piece there stays short at any window height. See GRID_ROWS.
const TEMPLATES: Record<Template, Layout> = {
  main: {
    schedule: { x: 0, y: 0, w: 3, h: 8 },
    transcript: { x: 0, y: 8, w: 3, h: 4 },
    captions: { x: 3, y: 0, w: 6, h: 2 },
    preview: { x: 3, y: 2, w: 3, h: 4 },
    program: { x: 6, y: 2, w: 3, h: 4 },
    search: { x: 3, y: 6, w: 6, h: 2 },
    slides: { x: 3, y: 8, w: 6, h: 4 },
    heard: { x: 9, y: 0, w: 3, h: 12 },
  },
  // Songs lead: the schedule runs down the side, the middle runs wide, and
  // the transcript and heard today are put away.
  worship: {
    schedule: { x: 0, y: 0, w: 3, h: 12 },
    captions: { x: 3, y: 0, w: 9, h: 2 },
    preview: { x: 3, y: 2, w: 4, h: 4 },
    program: { x: 7, y: 2, w: 5, h: 4 },
    search: { x: 3, y: 6, w: 9, h: 2 },
    slides: { x: 3, y: 8, w: 9, h: 4 },
  },
  // The sermon leads: what Hark hears runs down the left over the timer,
  // the summary sits under the screens and the schedule runs down the right.
  // Heard verses still come through the island and search through ⌘K.
  sermon: {
    transcript: { x: 0, y: 0, w: 3, h: 6 },
    timer: { x: 0, y: 6, w: 3, h: 6 },
    preview: { x: 3, y: 0, w: 3, h: 6 },
    program: { x: 6, y: 0, w: 3, h: 6 },
    summary: { x: 3, y: 6, w: 6, h: 6 },
    schedule: { x: 9, y: 0, w: 3, h: 12 },
  },
}

/**
 * The built-in desks before the Live screen took the Figma grid. A saved desk
 * still laid out exactly like one of these was never changed by hand, so it
 * moves to the new layout when it loads. Any other desk is left as it is.
 */
const OLD_TEMPLATES: Record<Template, Layout> = {
  main: {
    schedule: { x: 0, y: 0, w: 3, h: 6 },
    transcript: { x: 0, y: 6, w: 3, h: 6 },
    preview: { x: 3, y: 0, w: 3, h: 5 },
    program: { x: 6, y: 0, w: 3, h: 5 },
    slides: { x: 3, y: 5, w: 6, h: 2 },
    search: { x: 3, y: 7, w: 6, h: 5 },
    heard: { x: 9, y: 0, w: 3, h: 12 },
  },
  worship: {
    schedule: { x: 0, y: 0, w: 3, h: 12 },
    preview: { x: 3, y: 0, w: 4, h: 5 },
    program: { x: 7, y: 0, w: 5, h: 5 },
    slides: { x: 3, y: 5, w: 9, h: 2 },
    search: { x: 3, y: 7, w: 9, h: 5 },
  },
  sermon: {
    transcript: { x: 0, y: 0, w: 3, h: 7 },
    timer: { x: 0, y: 7, w: 3, h: 5 },
    preview: { x: 3, y: 0, w: 3, h: 5 },
    program: { x: 6, y: 0, w: 3, h: 5 },
    summary: { x: 3, y: 5, w: 6, h: 7 },
    schedule: { x: 9, y: 0, w: 3, h: 12 },
  },
}

/** Same pieces in the same spots. */
export function sameLayout(a: Layout, b: Layout): boolean {
  return PIECES.every((id) => sameRect(a[id], b[id]))
}

/** A built-in desk saved before the new grid gets the new layout. Anything else comes back as is. */
export function upgradeLayout(layout: Layout): Layout {
  for (const t of Object.keys(OLD_TEMPLATES) as Template[]) {
    if (sameLayout(layout, OLD_TEMPLATES[t])) return templateLayout(t)
  }
  return layout
}

export function templateLayout(t: Template): Layout {
  return copyLayout(TEMPLATES[t])
}

export function copyLayout(layout: Layout): Layout {
  const out: Layout = {}
  for (const id of PIECES) {
    const r = layout[id]
    if (r) out[id] = { ...r }
  }
  return out
}

/** The pieces on a desk, in a fixed order. */
export function piecesOn(layout: Layout): PieceId[] {
  return PIECES.filter((id) => layout[id] !== undefined)
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

export function inBounds(r: Rect): boolean {
  return (
    Number.isInteger(r.x) &&
    Number.isInteger(r.y) &&
    Number.isInteger(r.w) &&
    Number.isInteger(r.h) &&
    r.x >= 0 &&
    r.y >= 0 &&
    r.w >= MIN_W &&
    r.h >= MIN_H &&
    r.x + r.w <= COLS &&
    r.y + r.h <= ROWS
  )
}

/** Whether a piece can sit at `r` without leaving the grid or covering another piece. */
export function fits(layout: Layout, id: PieceId, r: Rect): boolean {
  if (!inBounds(r)) return false
  return piecesOn(layout).every((other) => other === id || !overlaps(r, layout[other]!))
}

/** Which edges a resize pulls. A move pulls none and shifts the whole rect. */
export interface Edges {
  left?: boolean
  right?: boolean
  top?: boolean
  bottom?: boolean
}

/**
 * Where a piece lands after moving or resizing by whole cells. Moves stay on
 * the grid, and resizes stop at the grid edge and the minimum size, so the
 * result is always in bounds. It may still cover another piece; check `fits`.
 */
export function shift(r: Rect, dx: number, dy: number, edges?: Edges): Rect {
  if (!edges) {
    return {
      ...r,
      x: clamp(r.x + dx, 0, COLS - r.w),
      y: clamp(r.y + dy, 0, ROWS - r.h),
    }
  }
  let { x, y, w, h } = r
  if (edges.left) {
    const nx = clamp(x + dx, 0, x + w - MIN_W)
    w += x - nx
    x = nx
  }
  if (edges.right) w = clamp(w + dx, MIN_W, COLS - x)
  if (edges.top) {
    const ny = clamp(y + dy, 0, y + h - MIN_H)
    h += y - ny
    y = ny
  }
  if (edges.bottom) h = clamp(h + dy, MIN_H, ROWS - y)
  return { x, y, w, h }
}

/**
 * The first free spot for a new piece, top left first. It tries a usual size,
 * then smaller ones down to the minimum. Null when the desk is full.
 */
export function freeSpot(layout: Layout): Rect | null {
  const sizes: [number, number][] = [
    [4, 4],
    [3, 4],
    [4, 3],
    [3, 3],
    [2, 3],
    [3, 2],
    [MIN_W, MIN_H],
  ]
  for (const [w, h] of sizes) {
    for (let y = 0; y + h <= ROWS; y++) {
      for (let x = 0; x + w <= COLS; x++) {
        const r = { x, y, w, h }
        if (piecesOn(layout).every((id) => !overlaps(r, layout[id]!))) return r
      }
    }
  }
  return null
}

/** The pieces a desk does not have yet, for Add piece. */
export function missingPieces(layout: Layout): PieceId[] {
  return PIECES.filter((id) => layout[id] === undefined)
}

/**
 * Turn saved data into a layout Hark can trust. Unknown pieces, spots off the
 * grid and pieces that cover an earlier one are dropped, so a hand-edited or
 * old desks.json can never break the window.
 */
export function cleanLayout(raw: unknown): Layout {
  const out: Layout = {}
  if (!raw || typeof raw !== "object") return out
  const src = raw as Record<string, unknown>
  for (const id of PIECES) {
    const r = src[id] as Record<keyof Rect, unknown> | undefined
    if (!r || typeof r !== "object") continue
    // Check the types before using them. Coercing a hand-made object can throw.
    const { x, y, w, h } = r
    if (typeof x !== "number" || typeof y !== "number") continue
    if (typeof w !== "number" || typeof h !== "number") continue
    const rect = { x, y, w, h }
    if (fits(out, id, rect)) out[id] = rect
  }
  return out
}

/** The desk key for a desk at this position, or null past the ninth. */
export function shortcutFor(index: number): string | null {
  return index >= 0 && index < 9 ? altKey(`${index + 1}`) : null
}

/** A key held with Alt, written the way the keyboard labels it: ⌥1 on a Mac, Alt+1 elsewhere. */
export function altKey(key: string): string {
  return onMac() ? `⌥${key}` : `Alt+${key}`
}

function onMac(): boolean {
  if (typeof navigator === "undefined") return false
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  return /mac/i.test(nav.userAgentData?.platform || nav.platform || "")
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi)
}

export const NAME_MAX = 40

/**
 * The first `n` characters of `s`. Cut by code point, not by UTF-16 unit, so
 * an emoji is never split. Half an emoji does not survive JSON on its way to
 * Rust, and every save would fail.
 */
export function cut(s: string, n: number): string {
  return [...s].slice(0, n).join("")
}

export function cleanName(name: string): string {
  return cut(name.trim(), NAME_MAX)
}
