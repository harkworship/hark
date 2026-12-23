/**
 * Pure element-list operations for the Slides designer. The store applies
 * them through `commitElements`, so every one is a single undo step.
 */
import type { SlideElement, TextElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { shownText } from "@/lib/stage-text"
import { align, distribute, normalizeDeg, type AlignMode } from "../geometry"

function newId(): string {
  return crypto.randomUUID()
}

/** Grow a selection to whole groups, so clicking one member picks the group. */
export function withGroups(els: SlideElement[], ids: string[]): string[] {
  const want = new Set(ids)
  const groups = new Set(els.filter((e) => want.has(e.id) && e.groupId).map((e) => e.groupId!))
  if (groups.size === 0) return ids
  const out = els
    .filter((e) => want.has(e.id) || (e.groupId && groups.has(e.groupId)))
    .map((e) => e.id)
  return out
}

/**
 * Tab stops on the canvas, in the order given (stacking order on the canvas).
 * A group is one stop where its first member sits; every other item is its own.
 */
export function focusStops(els: SlideElement[]): string[][] {
  const stops: string[][] = []
  const byGroup = new Map<string, string[]>()
  for (const e of els) {
    if (!e.groupId) {
      stops.push([e.id])
      continue
    }
    const stop = byGroup.get(e.groupId)
    if (stop) stop.push(e.id)
    else {
      const fresh = [e.id]
      byGroup.set(e.groupId, fresh)
      stops.push(fresh)
    }
  }
  return stops
}

export function groupEls(els: SlideElement[], ids: string[]): SlideElement[] {
  if (ids.length < 2) return els
  const gid = newId()
  const want = new Set(ids)
  return els.map((e) => (want.has(e.id) ? { ...e, groupId: gid } : e))
}

export function ungroupEls(els: SlideElement[], ids: string[]): SlideElement[] {
  const want = new Set(ids)
  return els.map((e) => {
    if (!want.has(e.id) || !e.groupId) return e
    const next = { ...e }
    delete next.groupId
    return next
  })
}

/** Lock the selection, or unlock it when every item is already locked. */
export function toggleLockEls(els: SlideElement[], ids: string[]): SlideElement[] {
  const want = new Set(ids)
  const lock = els.some((e) => want.has(e.id) && !e.locked)
  return els.map((e) => {
    if (!want.has(e.id)) return e
    const next = { ...e }
    if (lock) next.locked = true
    else delete next.locked
    return next
  })
}

export function toggleHiddenEls(els: SlideElement[], ids: string[]): SlideElement[] {
  const want = new Set(ids)
  const hide = els.some((e) => want.has(e.id) && !e.hidden)
  return els.map((e) => {
    if (!want.has(e.id)) return e
    const next = { ...e }
    if (hide) next.hidden = true
    else delete next.hidden
    return next
  })
}

export type StackMove = "forward" | "backward" | "front" | "back"

/**
 * Restack the selected items one step or all the way. Selected items keep
 * their order among themselves. Stacking numbers are rewritten 1..n.
 */
export function restackEls(els: SlideElement[], ids: string[], move: StackMove): SlideElement[] {
  const want = new Set(ids)
  const order = [...els].sort((a, b) => a.zIndex - b.zIndex)
  if (move === "front" || move === "back") {
    const picked = order.filter((e) => want.has(e.id))
    const rest = order.filter((e) => !want.has(e.id))
    const next = move === "front" ? [...rest, ...picked] : [...picked, ...rest]
    return renumber(els, next)
  }
  const next = [...order]
  if (move === "forward") {
    for (let i = next.length - 2; i >= 0; i--) {
      if (want.has(next[i]!.id) && !want.has(next[i + 1]!.id)) {
        ;[next[i], next[i + 1]] = [next[i + 1]!, next[i]!]
      }
    }
  } else {
    for (let i = 1; i < next.length; i++) {
      if (want.has(next[i]!.id) && !want.has(next[i - 1]!.id)) {
        ;[next[i], next[i - 1]] = [next[i - 1]!, next[i]!]
      }
    }
  }
  return renumber(els, next)
}

/** Move one item to a position in the top-first layer list. */
export function moveLayer(els: SlideElement[], id: string, toTopIndex: number): SlideElement[] {
  const topFirst = [...els].sort((a, b) => b.zIndex - a.zIndex)
  const from = topFirst.findIndex((e) => e.id === id)
  if (from === -1) return els
  const [moved] = topFirst.splice(from, 1)
  topFirst.splice(Math.max(0, Math.min(toTopIndex, topFirst.length)), 0, moved!)
  return renumber(els, topFirst.reverse())
}

function renumber(els: SlideElement[], bottomFirst: SlideElement[]): SlideElement[] {
  const z = new Map(bottomFirst.map((e, i) => [e.id, i + 1]))
  return els.map((e) => (e.zIndex === z.get(e.id) ? e : { ...e, zIndex: z.get(e.id)! }))
}

/** Copies with new ids, shifted by `offset`. Groups stay together under new group ids. */
export function cloneEls(source: SlideElement[], offset: number): SlideElement[] {
  const groups = new Map<string, string>()
  return source.map((e) => {
    const copy = structuredClone(e)
    copy.id = newId()
    copy.x += offset
    copy.y += offset
    if (copy.groupId) {
      if (!groups.has(copy.groupId)) groups.set(copy.groupId, newId())
      copy.groupId = groups.get(copy.groupId)
    }
    delete copy.locked
    return copy
  })
}

export function nudgeEls(
  els: SlideElement[],
  ids: string[],
  dx: number,
  dy: number,
): SlideElement[] {
  const want = new Set(ids)
  return els.map((e) => (want.has(e.id) && !e.locked ? { ...e, x: e.x + dx, y: e.y + dy } : e))
}

/** Keyboard resize from the top left corner, keeping a sensible minimum. */
export function resizeEls(
  els: SlideElement[],
  ids: string[],
  dw: number,
  dh: number,
): SlideElement[] {
  const want = new Set(ids)
  return els.map((e) =>
    want.has(e.id) && !e.locked ? { ...e, w: Math.max(8, e.w + dw), h: Math.max(8, e.h + dh) } : e,
  )
}

export function rotateEls(els: SlideElement[], ids: string[], deg: number): SlideElement[] {
  const want = new Set(ids)
  return els.map((e) =>
    want.has(e.id) && !e.locked
      ? { ...e, rotation: normalizeDeg(Math.round(e.rotation + deg)) }
      : e,
  )
}

/** Line up the selection. A single item lines up with the slide. */
export function alignEls(
  els: SlideElement[],
  ids: string[],
  mode: AlignMode,
  toSlide = false,
  size: { w: number; h: number } = { w: SLIDE_W, h: SLIDE_H },
): SlideElement[] {
  const want = new Set(ids)
  const picked = els.filter((e) => want.has(e.id) && !e.locked)
  const slide = { x: 0, y: 0, w: size.w, h: size.h }
  const pos = align(picked, mode, toSlide || picked.length === 1 ? slide : undefined)
  return els.map((e) => (pos[e.id] ? { ...e, ...pos[e.id] } : e))
}

export function distributeEls(els: SlideElement[], ids: string[], axis: "x" | "y"): SlideElement[] {
  const want = new Set(ids)
  const pos = distribute(
    els.filter((e) => want.has(e.id) && !e.locked),
    axis,
  )
  return els.map((e) => (pos[e.id] ? { ...e, ...pos[e.id] } : e))
}

/** Style keys "Copy style" carries from one item to another of the same kind. */
const TEXT_STYLE: (keyof TextElement)[] = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "color",
  "italic",
  "underline",
  "align",
  "lineHeight",
  "letterSpacing",
  "effect",
  "shadow",
  "outline",
]
const SHAPE_STYLE = [
  "fill",
  "fillType",
  "fillGradient",
  "stroke",
  "strokeWidth",
  "radius",
  "shadow",
] as const
const IMAGE_STYLE = ["filter", "adjust", "frame"] as const

export type CopiedStyle = { type: SlideElement["type"]; style: Record<string, unknown> }

export function copyStyle(el: SlideElement): CopiedStyle {
  const keys: readonly string[] =
    el.type === "text"
      ? TEXT_STYLE
      : el.type === "shape"
        ? SHAPE_STYLE
        : el.type === "image"
          ? IMAGE_STYLE
          : []
  const style: Record<string, unknown> = { opacity: el.opacity }
  for (const k of keys) style[k] = structuredClone((el as unknown as Record<string, unknown>)[k])
  return { type: el.type, style }
}

/** Paste a copied style onto every selected item of the same kind. Opacity goes to all. */
export function pasteStyleEls(
  els: SlideElement[],
  ids: string[],
  copied: CopiedStyle,
): SlideElement[] {
  const want = new Set(ids)
  return els.map((e) => {
    if (!want.has(e.id)) return e
    if (e.type !== copied.type) return { ...e, opacity: copied.style.opacity as number }
    const next = { ...e, ...structuredClone(copied.style) } as SlideElement
    if (next.type === "text" && next.paragraphs) {
      // The pasted style wins over any per-word styling.
      next.paragraphs = next.paragraphs.map((p) => ({
        ...p,
        fontSize: undefined,
        runs: p.runs.map((r) => ({ text: r.text })),
      }))
    }
    return next
  })
}

/** A short name for an item in the layer list and menus. */
export function elementLabel(el: SlideElement): string {
  if (el.name) return el.name
  if (el.type === "text") {
    const first = el.text.trim().split("\n")[0] ?? ""
    return first ? (first.length > 28 ? `${first.slice(0, 27)}…` : first) : "Text"
  }
  if (el.type === "image") return "Photo"
  if (el.type === "video") return "Video"
  if (el.type === "table") return "Table"
  if (el.type === "chart") return "Chart"
  if (el.type === "audio") return "Sound"
  if (el.type === "preview") return "Object"
  if (el.shape === "ellipse") return "Circle"
  if (el.shape === "line") return "Line"
  return "Shape"
}

/** Kit text boxes that together make one series title, read as one caption. */
const LOCKUP_NAMES = new Set(["Series title", "Series title connector"])

/** The caption for a slide in the strip and grid: its first line of text. */
export function slideTitle(elements: SlideElement[]): string {
  const texts = shownText(elements)
    .filter((e) => e.text.trim().length > 0)
    .sort((a, b) => a.y - b.y || b.fontSize - a.fontSize)
  const lockup = texts.filter((e) => e.name && LOCKUP_NAMES.has(e.name))
  if (lockup.length > 1) {
    const ordered = [...lockup].sort((a, b) => (Math.abs(a.y - b.y) < 30 ? a.x - b.x : a.y - b.y))
    const raw = ordered.map((e) => e.text.trim()).join(" ")
    const titled = raw.replace(/^[a-z]/, (c) => c.toUpperCase())
    return titled.length > 24 ? `${titled.slice(0, 23)}…` : titled
  }
  // The biggest text near the top usually names the slide.
  const best = [...texts].sort((a, b) => b.fontSize - a.fontSize)[0] ?? texts[0]
  if (!best) return "Untitled"
  const line = best.text.trim().split("\n")[0]!
  return line.length > 24 ? `${line.slice(0, 23)}…` : line
}
