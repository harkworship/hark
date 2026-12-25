/**
 * Pure edits on a gradient's stops. Each one returns the new gradient with its
 * stops sorted by position, and the index the selected stop now sits at.
 */
import type { SlideGradient } from "@/types/presentation"
import { hexToHsv, hsvToHex, normalizeHex } from "./colour"

export interface Edit {
  gradient: SlideGradient
  /** Where the stop you were working on ended up after sorting. */
  selected: number
}

export const MIN_STOPS = 2

const clampPos = (p: number) => Math.min(100, Math.max(0, Math.round(p)))

function sorted(g: SlideGradient, selected: number): Edit {
  const order = g.stops
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.position - b.s.position || a.i - b.i)
  return {
    gradient: { ...g, stops: order.map((o) => o.s) },
    selected: Math.max(
      0,
      order.findIndex((o) => o.i === selected),
    ),
  }
}

function rgb(hex: string): [number, number, number] {
  const n = normalizeHex(hex) ?? "#000000"
  return [1, 3, 5].map((i) => parseInt(n.slice(i, i + 2), 16)) as [number, number, number]
}

/** How opaque a `#rrggbbaa` colour is, 0..1. Any other colour is opaque. */
function alphaOf(hex: string): number {
  const v = hex.trim().replace(/^#/, "")
  return /^[0-9a-f]{8}$/i.test(v) ? parseInt(v.slice(6), 16) / 255 : 1
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0")

/**
 * The colour `t` (0..1) of the way from `a` to `b`. A see-through stop, as an
 * imported deck can have, blends the way CSS draws it and comes back as
 * `#rrggbbaa`.
 */
export function mixHex(a: string, b: string, t: number): string {
  const [aa, ba] = [alphaOf(a), alphaOf(b)]
  const alpha = aa + (ba - aa) * t
  const [x, y] = [rgb(a), rgb(b)]
  const ch = (i: number) => hex2(alpha === 0 ? 0 : (x[i]! * aa * (1 - t) + y[i]! * ba * t) / alpha)
  const solid = `#${ch(0)}${ch(1)}${ch(2)}`
  const end = Math.round(alpha * 255)
  return end === 255 ? solid : `${solid}${hex2(end)}`
}

/** The gradient's colour at `position`, from the stops either side of it. */
export function colourAt(g: SlideGradient, position: number): string {
  const stops = sorted(g, 0).gradient.stops
  if (position <= stops[0]!.position) return stops[0]!.color
  const last = stops[stops.length - 1]!
  if (position >= last.position) return last.color
  const hi = stops.findIndex((s) => s.position >= position)
  const a = stops[hi - 1]!
  const b = stops[hi]!
  const span = b.position - a.position
  return mixHex(a.color, b.color, span === 0 ? 0 : (position - a.position) / span)
}

export function moveStop(g: SlideGradient, index: number, position: number): Edit {
  const stops = g.stops.map((s, i) => (i === index ? { ...s, position: clampPos(position) } : s))
  return sorted({ ...g, stops }, index)
}

export function setStopColour(g: SlideGradient, index: number, color: string): Edit {
  const stops = g.stops.map((s, i) => (i === index ? { ...s, color } : s))
  return { gradient: { ...g, stops }, selected: index }
}

export function addStop(g: SlideGradient, position: number): Edit {
  const at = clampPos(position)
  const stops = [...g.stops, { color: colourAt(g, at), position: at }]
  return sorted({ ...g, stops }, stops.length - 1)
}

export function canRemove(g: SlideGradient): boolean {
  return g.stops.length > MIN_STOPS
}

export function removeStop(g: SlideGradient, index: number): Edit {
  if (!canRemove(g)) return { gradient: g, selected: index }
  const stops = g.stops.filter((_, i) => i !== index)
  return { gradient: { ...g, stops }, selected: Math.min(index, stops.length - 1) }
}

export function reverseStops(g: SlideGradient, selected: number): Edit {
  // Walked from the end, so stops that share a position swap places too.
  const stops = g.stops.map((s) => ({ ...s, position: 100 - s.position })).reverse()
  return sorted({ ...g, stops }, stops.length - 1 - selected)
}

/**
 * A gradient with at least two stops, for the editor. A saved file can hold
 * fewer, which draws as `colour`, so the stops it gains draw the same.
 */
export function withStops(g: SlideGradient, colour: string): SlideGradient {
  // A slide's saved gradient can leave its stops out altogether.
  const saved = g.stops ?? []
  if (saved.length >= MIN_STOPS) return g
  const c = saved[0]?.color ?? colour
  return {
    ...g,
    stops: [
      { color: c, position: 0 },
      { color: c, position: 100 },
    ],
  }
}

/** A linear gradient that starts at `colour` and fades to a darker one, or a lighter one for a near black. */
export function gradientFrom(colour: string): SlideGradient {
  const hsv = hexToHsv(colour)
  const end =
    hsv.v < 0.2
      ? hsvToHex({ ...hsv, v: Math.min(1, hsv.v + 0.45) })
      : hsvToHex({ ...hsv, v: hsv.v * 0.35 })
  return {
    type: "linear",
    angle: 180,
    stops: [
      { color: normalizeHex(colour) ?? "#000000", position: 0 },
      { color: end, position: 100 },
    ],
  }
}

/** True when two gradients paint the same thing. A saved one may have no stops. */
export function sameGradient(a: SlideGradient, b: SlideGradient): boolean {
  const as = a.stops ?? []
  const bs = b.stops ?? []
  return (
    a.type === b.type &&
    (a.type === "radial" || a.angle === b.angle) &&
    as.length === bs.length &&
    as.every(
      (s, i) =>
        s.position === bs[i]!.position && s.color.toLowerCase() === bs[i]!.color.toLowerCase(),
    )
  )
}
