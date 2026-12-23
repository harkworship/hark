/**
 * Pure geometry for the Studio canvas. Everything here works in design pixels
 * (the 1920×1080 slide space), so the canvas only converts pointer deltas once.
 * No DOM, no React, so it is easy to test.
 */

import { EDGE_INSET } from "@/lib/screen-geometry"

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface RotBox extends Box {
  /** Clockwise degrees. */
  rotation?: number
}

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"

export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"]

/** Where each handle sits on its box, across and down, from 0 to 1. */
export const HANDLE_AT: Record<Handle, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
}

const RAD = Math.PI / 180

function rotate(px: number, py: number, deg: number): [number, number] {
  if (!deg) return [px, py]
  const c = Math.cos(deg * RAD)
  const s = Math.sin(deg * RAD)
  return [px * c - py * s, px * s + py * c]
}

/** The axis-aligned box that holds a rotated box. */
export function aabb(b: RotBox): Box {
  const deg = b.rotation ?? 0
  if (!deg || deg % 180 === 0) return { x: b.x, y: b.y, w: b.w, h: b.h }
  const cx = b.x + b.w / 2
  const cy = b.y + b.h / 2
  const c = Math.abs(Math.cos(deg * RAD))
  const s = Math.abs(Math.sin(deg * RAD))
  const w = b.w * c + b.h * s
  const h = b.w * s + b.h * c
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}

/** Union of the outer boxes of several (possibly rotated) boxes. */
export function bounds(boxes: RotBox[]): Box | null {
  if (boxes.length === 0) return null
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const b of boxes) {
    const a = aabb(b)
    x1 = Math.min(x1, a.x)
    y1 = Math.min(y1, a.y)
    x2 = Math.max(x2, a.x + a.w)
    y2 = Math.max(y2, a.y + a.h)
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

/** Normalise a drag from (x1, y1) to (x2, y2) into a box with positive size. */
export function rectFromPoints(x1: number, y1: number, x2: number, y2: number): Box {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

/** Ids of the items a marquee touches. Locked and hidden items are left out by the caller. */
export function marqueeHits<T extends RotBox & { id: string }>(marquee: Box, items: T[]): string[] {
  if (marquee.w < 1 && marquee.h < 1) return []
  return items.filter((it) => intersects(marquee, aabb(it))).map((it) => it.id)
}

// Snapping

export interface Guide {
  axis: "x" | "y"
  /** Position of the line on its axis. */
  at: number
  /** Extent of the line along the other axis. */
  from: number
  to: number
}

/** A gap between the moving box and a neighbour, drawn as a small number. */
export interface DistanceChip {
  axis: "x" | "y"
  /** Gap start and end on `axis`. */
  from: number
  to: number
  /** Where the chip sits on the other axis. */
  cross: number
  value: number
}

export interface SnapResult {
  dx: number
  dy: number
  guides: Guide[]
  chips: DistanceChip[]
}

function stops(b: Box, axis: "x" | "y"): number[] {
  return axis === "x" ? [b.x, b.x + b.w / 2, b.x + b.w] : [b.y, b.y + b.h / 2, b.y + b.h]
}

function snapAxis(
  moving: Box,
  targets: Box[],
  axis: "x" | "y",
  threshold: number,
): { delta: number; lines: number[] } {
  const mine = stops(moving, axis)
  let best = threshold + 1
  let delta = 0
  for (const t of targets) {
    for (const ts of stops(t, axis)) {
      for (const ms of mine) {
        const d = ts - ms
        if (Math.abs(d) < Math.abs(best)) {
          best = d
          delta = d
        }
      }
    }
  }
  if (Math.abs(best) > threshold) return { delta: 0, lines: [] }
  // Every stop that lines up after the snap gets a guide, not just the first.
  const snapped = mine.map((m) => m + delta)
  const lines = new Set<number>()
  for (const t of targets) {
    for (const ts of stops(t, axis)) {
      if (snapped.some((m) => Math.abs(m - ts) < 0.5)) lines.add(ts)
    }
  }
  return { delta, lines: [...lines] }
}

function guideFor(at: number, axis: "x" | "y", moving: Box, targets: Box[]): Guide {
  const touching = [moving, ...targets].filter((b) =>
    stops(b, axis).some((s) => Math.abs(s - at) < 0.5),
  )
  const cross = axis === "x" ? "y" : "x"
  const size = cross === "x" ? "w" : "h"
  const from = Math.min(...touching.map((b) => b[cross]))
  const to = Math.max(...touching.map((b) => b[cross] + b[size]))
  return { axis, at, from, to }
}

/**
 * Gaps from the moving box to its nearest neighbour on each side, for
 * neighbours that overlap it on the other axis. Slide edges count too.
 */
export function distanceChips(
  moving: Box,
  others: Box[],
  slide: { w: number; h: number },
): DistanceChip[] {
  const chips: DistanceChip[] = []
  const overlapY = (o: Box) => o.y < moving.y + moving.h && o.y + o.h > moving.y
  const overlapX = (o: Box) => o.x < moving.x + moving.w && o.x + o.w > moving.x
  const midY = moving.y + moving.h / 2
  const midX = moving.x + moving.w / 2

  let left = 0
  let right = slide.w
  let top = 0
  let bottom = slide.h
  for (const o of others) {
    if (overlapY(o)) {
      if (o.x + o.w <= moving.x) left = Math.max(left, o.x + o.w)
      if (o.x >= moving.x + moving.w) right = Math.min(right, o.x)
    }
    if (overlapX(o)) {
      if (o.y + o.h <= moving.y) top = Math.max(top, o.y + o.h)
      if (o.y >= moving.y + moving.h) bottom = Math.min(bottom, o.y)
    }
  }
  const push = (axis: "x" | "y", from: number, to: number, cross: number) => {
    const value = Math.round(to - from)
    if (value > 0) chips.push({ axis, from, to, cross, value })
  }
  push("x", left, moving.x, midY)
  push("x", moving.x + moving.w, right, midY)
  push("y", top, moving.y, midX)
  push("y", moving.y + moving.h, bottom, midX)
  return chips
}

/**
 * Snap a moving box to the slide edges and centre and to other boxes' edges
 * and centres. `threshold` is in design pixels, so the caller divides its
 * screen threshold by the zoom.
 */
export function snapMove(
  moving: Box,
  others: Box[],
  slide: { w: number; h: number },
  threshold: number,
  { edgeGuide, hold }: { edgeGuide?: boolean; hold?: "x" | "y" } = {},
): SnapResult {
  const page: Box = { x: 0, y: 0, w: slide.w, h: slide.h }
  const targets = [page, ...others]
  if (edgeGuide) {
    const x = slide.w * EDGE_INSET
    const y = slide.h * EDGE_INSET
    targets.push({ x, y, w: slide.w - 2 * x, h: slide.h - 2 * y })
  }
  const fixed = { delta: 0, lines: [] }
  const sx = hold === "x" ? fixed : snapAxis(moving, targets, "x", threshold)
  const sy = hold === "y" ? fixed : snapAxis(moving, targets, "y", threshold)
  const moved = { ...moving, x: moving.x + sx.delta, y: moving.y + sy.delta }
  const guides = [
    ...sx.lines.map((at) => guideFor(at, "x", moved, targets)),
    ...sy.lines.map((at) => guideFor(at, "y", moved, targets)),
  ]
  return { dx: sx.delta, dy: sy.delta, guides, chips: distanceChips(moved, others, slide) }
}

// Resize

export interface ResizeOpts {
  /** Keep the width to height ratio. */
  keepAspect?: boolean
  /** Grow from the centre instead of the opposite edge. */
  fromCenter?: boolean
  /** Smallest width or height, in design pixels. */
  min?: number
}

/** Which way each handle moves the edges it holds. */
export const HANDLE_DIR: Record<Handle, [number, number]> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
}

/**
 * Resize a box by dragging one handle by (dx, dy) screen-aligned design
 * pixels. Works for rotated boxes: the delta is turned into the box's own
 * frame and the opposite handle stays put on the page.
 */
export function resizeBox(
  start: RotBox,
  handle: Handle,
  dx: number,
  dy: number,
  opts: ResizeOpts = {},
): Box {
  const min = opts.min ?? 8
  const deg = start.rotation ?? 0
  const [sx, sy] = HANDLE_DIR[handle]
  const [lx, ly] = rotate(dx, dy, -deg)
  const k = opts.fromCenter ? 2 : 1

  let w = start.w + sx * lx * k
  let h = start.h + sy * ly * k

  if (opts.keepAspect && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h
    if (sx !== 0 && sy !== 0) {
      // A corner moves along the box's diagonal. The drag is projected onto
      // it, so the size changes smoothly whichever way the pointer leans.
      const gw = w - start.w
      const gh = h - start.h
      const t = (gw * start.w + gh * start.h) / (start.w * start.w + start.h * start.h)
      w = start.w * (1 + t)
      h = start.h * (1 + t)
    } else if (sx !== 0) {
      h = w / ratio
    } else {
      w = h * ratio
    }
  }

  if (opts.keepAspect && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h
    if (w < min || h < min) {
      if (ratio >= 1) {
        h = min
        w = min * ratio
      } else {
        w = min
        h = min / ratio
      }
    }
  } else {
    w = Math.max(min, w)
    h = Math.max(min, h)
  }

  const cx0 = start.x + start.w / 2
  const cy0 = start.y + start.h / 2
  if (opts.fromCenter) return { x: cx0 - w / 2, y: cy0 - h / 2, w, h }

  // The anchor is the point opposite the handle. For an edge handle it is the
  // middle of the opposite edge, so the box grows evenly on the free axis.
  const [ax0, ay0] = rotate((-sx * start.w) / 2, (-sy * start.h) / 2, deg)
  const anchorX = cx0 + ax0
  const anchorY = cy0 + ay0
  const [ax1, ay1] = rotate((-sx * w) / 2, (-sy * h) / 2, deg)
  const cx1 = anchorX - ax1
  const cy1 = anchorY - ay1
  return { x: cx1 - w / 2, y: cy1 - h / 2, w, h }
}

// Rotate

/** Pointer angle around a centre in clockwise degrees, 0 pointing up. */
export function pointerAngle(cx: number, cy: number, px: number, py: number): number {
  return Math.atan2(px - cx, -(py - cy)) / RAD
}

export function normalizeDeg(deg: number): number {
  let d = deg % 360
  if (d > 180) d -= 360
  if (d <= -180) d += 360
  return Object.is(d, -0) ? 0 : d
}

/**
 * The new rotation for a rotate drag. With `step` (Shift) it snaps to 15°
 * steps. Without it, it still clicks onto the four right angles when it gets
 * within 3°, so straight is easy to hit.
 */
export function rotateTo(
  startRotation: number,
  startAngle: number,
  angle: number,
  step = false,
): number {
  const raw = normalizeDeg(startRotation + angle - startAngle)
  if (step) return normalizeDeg(Math.round(raw / 15) * 15)
  for (const right of [-180, -90, 0, 90, 180]) {
    if (Math.abs(raw - right) <= 3) return normalizeDeg(right)
  }
  return Math.round(raw * 10) / 10
}

// Align and distribute

export type AlignMode = "left" | "center" | "right" | "top" | "middle" | "bottom"

/**
 * Where each box should move to line up. With one box, or when `to` is
 * given, it lines up with that frame (usually the slide). Otherwise with the
 * selection's bounds. Rotated boxes line up by their outer box.
 */
export function align<T extends RotBox & { id: string }>(
  items: T[],
  mode: AlignMode,
  to?: Box,
): Record<string, { x: number; y: number }> {
  const frame = to ?? (items.length > 1 ? bounds(items) : null)
  const out: Record<string, { x: number; y: number }> = {}
  if (!frame) return out
  for (const it of items) {
    const a = aabb(it)
    let dx = 0
    let dy = 0
    if (mode === "left") dx = frame.x - a.x
    if (mode === "center") dx = frame.x + frame.w / 2 - (a.x + a.w / 2)
    if (mode === "right") dx = frame.x + frame.w - (a.x + a.w)
    if (mode === "top") dy = frame.y - a.y
    if (mode === "middle") dy = frame.y + frame.h / 2 - (a.y + a.h / 2)
    if (mode === "bottom") dy = frame.y + frame.h - (a.y + a.h)
    out[it.id] = { x: Math.round(it.x + dx), y: Math.round(it.y + dy) }
  }
  return out
}

/**
 * Spread three or more boxes so the gaps between them are equal. The first
 * and last stay where they are.
 */
export function distribute<T extends RotBox & { id: string }>(
  items: T[],
  axis: "x" | "y",
): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {}
  if (items.length < 3) return out
  const pos = axis === "x" ? "x" : "y"
  const size = axis === "x" ? "w" : "h"
  const sorted = items.map((it) => ({ it, a: aabb(it) })).sort((p, q) => p.a[pos] - q.a[pos])
  const first = sorted[0]!.a
  const last = sorted[sorted.length - 1]!.a
  const span = last[pos] + last[size] - first[pos]
  const used = sorted.reduce((sum, p) => sum + p.a[size], 0)
  const gap = (span - used) / (sorted.length - 1)
  let cursor = first[pos]
  for (const { it, a } of sorted) {
    const shift = cursor - a[pos]
    out[it.id] =
      axis === "x"
        ? { x: Math.round(it.x + shift), y: it.y }
        : { x: it.x, y: Math.round(it.y + shift) }
    cursor += a[size] + gap
  }
  return out
}

/** Nudge distance for an arrow key: 1 px, or 10 px with Shift. */
export function nudgeDelta(key: string, shift: boolean): [number, number] | null {
  const n = shift ? 10 : 1
  if (key === "ArrowLeft") return [-n, 0]
  if (key === "ArrowRight") return [n, 0]
  if (key === "ArrowUp") return [0, -n]
  if (key === "ArrowDown") return [0, n]
  return null
}
