import type { Arrowhead, LineDash, SlideElement } from "@/types/presentation"

/** PowerPoint's dash patterns as multiples of the line width. */
const PATTERNS: Record<Exclude<LineDash, "solid">, number[]> = {
  dash: [4, 3],
  dot: [1, 3],
  dashDot: [4, 3, 1, 3],
  longDash: [8, 3],
}

/** The stroke-dasharray for a dash style, scaled to the stroke width. Undefined for a solid line. */
export function dashArray(dash: LineDash | undefined, width: number): string | undefined {
  if (!dash || dash === "solid") return undefined
  const w = Math.max(1, width)
  return PATTERNS[dash].map((n) => Math.round(n * w * 100) / 100).join(" ")
}

const SIZE = { sm: 2, med: 3, lg: 5 }

/** Arrowhead size in px for a line of this width. PowerPoint uses 2, 3 and 5 line widths, never under 2 px wide at the small end. */
export function arrowSize(a: Arrowhead, strokeWidth: number): { w: number; len: number } {
  const t = Math.max(strokeWidth, 2)
  return { w: SIZE[a.w] * t, len: SIZE[a.len] * t }
}

/** The marker content for an arrowhead, drawn in a box `w` wide and `len` long pointing along +x with its tip at x = len. */
export function arrowShape(a: Arrowhead, size: { w: number; len: number }): string {
  const { w, len } = size
  const mid = w / 2
  switch (a.type) {
    case "stealth":
      return `M0 0 L${len} ${mid} L0 ${w} L${len * 0.3} ${mid} Z`
    case "diamond":
      return `M0 ${mid} L${len / 2} 0 L${len} ${mid} L${len / 2} ${w} Z`
    case "oval":
      return `M0 ${mid} A${len / 2} ${mid} 0 1 0 ${len} ${mid} A${len / 2} ${mid} 0 1 0 0 ${mid} Z`
    case "arrow":
      return `M0 0 L${len} ${mid} L0 ${w}`
    default:
      return `M0 0 L${len} ${mid} L0 ${w} Z`
  }
}

const round = (n: number) => Math.round(n * 100) / 100

/** Which way each number of a path command stretches. Arc flags and the arc turn stay as they are. */
const AXES: Record<string, string> = {
  M: "xy",
  L: "xy",
  T: "xy",
  H: "x",
  V: "y",
  C: "xyxyxy",
  S: "xyxy",
  Q: "xyxy",
  A: "xy___xy",
}

/** Path data stretched by `sx` across and `sy` down. */
export function scalePath(d: string, sx: number, sy: number): string {
  if (sx === 1 && sy === 1) return d
  return d
    .replace(/([a-zA-Z])([^a-zA-Z]*)/g, (_, cmd: string, rest: string) => {
      const axes = AXES[cmd.toUpperCase()]
      const nums = rest.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)
      if (!axes || !nums) return cmd + rest.trim() + " "
      const out = nums.map((n, i) => {
        const axis = axes[i % axes.length]
        return axis === "x" ? round(+n * sx) : axis === "y" ? round(+n * sy) : +n
      })
      return `${cmd}${out.join(" ")} `
    })
    .trim()
}

/**
 * A path shape's outline is drawn for its box, so a new box size needs the
 * outline redrawn. Returns `next` itself when nothing has to change.
 */
export function fitShapePath(prev: SlideElement, next: SlideElement): SlideElement {
  if (next.type !== "shape" || next.shape !== "path" || !next.path) return next
  if (prev.type !== "shape" || prev.path !== next.path) return next
  if ((prev.w === next.w && prev.h === next.h) || prev.w <= 0 || prev.h <= 0) return next
  return { ...next, path: scalePath(next.path, next.w / prev.w, next.h / prev.h) }
}
