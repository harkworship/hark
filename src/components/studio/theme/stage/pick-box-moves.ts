/** Moving and resizing what a pick box holds, by dragging and with the arrow keys. */
import type { PointerEvent as ReactPointerEvent } from "react"
import type { BroadcastTheme } from "@/types/broadcast"
import { track } from "../../gesture"
import { resizeBox, type Handle } from "../../geometry"
import { themeUi } from "../studio-ui"
import {
  draft,
  logoOf,
  removeLabel,
  removeOverlay,
  setLabel,
  setLayout,
  stepForDrag,
  updateOverlay,
} from "../actions"
import { perFrame } from "./draw"

/**
 * Where a pick box's item sits, and how to move it there. A hymn's title sits
 * where its layout puts it, so it does not move on its own.
 */
function mover(t: BroadcastTheme, id: string) {
  if (id === "reference" && themeUi.get().mode === "song") return null
  const logo = id === "logo" ? logoOf(t) : null
  if (logo)
    return {
      layer: logo.id,
      at: { x: logo.x, y: logo.y },
      set: (x: number, y: number, record: boolean) => updateOverlay(logo.id, { x, y }, record),
    }
  if (id === "label" && t.label)
    return {
      layer: "label",
      at: { x: t.label.x, y: t.label.y },
      set: (x: number, y: number, record: boolean) => setLabel({ x, y }, record),
    }
  return {
    layer: id,
    at: { x: t.layout.offsetX, y: t.layout.offsetY },
    set: (x: number, y: number, record: boolean) => setLayout({ offsetX: x, offsetY: y }, record),
  }
}

/** Move the words, the label or the logo by dragging its pick box. */
export function startMove(e: ReactPointerEvent<HTMLElement>, id: string, k: number) {
  if (e.button !== 0) return
  e.stopPropagation()
  themeUi.set({ sel: id })
  const t = draft()
  if (!t) return
  const m = mover(t, id)
  if (!m || t.layers?.[m.layer]?.locked) return
  const x0 = e.clientX
  const y0 = e.clientY
  const start = m.at
  let undoStep: (() => void) | null = null
  const writes = perFrame()
  track(
    e.pointerId,
    (ev) => {
      const dx = (ev.clientX - x0) / k
      const dy = (ev.clientY - y0) / k
      if (!undoStep && Math.hypot(dx * k, dy * k) < 3) return
      undoStep ??= stepForDrag()
      writes.set(() => m.set(Math.round(start.x + dx), Math.round(start.y + dy), false))
    },
    (end) => {
      if (end) return writes.flush()
      // Esc puts it back where it was, with the undo and redo steps it had.
      writes.cancel()
      undoStep?.()
    },
  )
}

/**
 * Resize the logo from a corner. Shift keeps its shape. The shared geometry
 * keeps the opposite corner still.
 */
export function startLogoResize(e: ReactPointerEvent<HTMLElement>, handle: Handle, k: number) {
  if (e.button !== 0) return
  e.stopPropagation()
  e.preventDefault()
  const t = draft()
  const logo = logoOf(t)
  if (!t || !logo || t.layers?.[logo.id]?.locked) return
  const start = { x: logo.x, y: logo.y, w: logo.w, h: logo.h }
  const x0 = e.clientX
  const y0 = e.clientY
  let undoStep: (() => void) | null = null
  const writes = perFrame()
  track(
    e.pointerId,
    (ev) => {
      const dx = (ev.clientX - x0) / k
      const dy = (ev.clientY - y0) / k
      if (!undoStep && Math.hypot(dx * k, dy * k) < 3) return
      undoStep ??= stepForDrag()
      const b = resizeBox(start, handle, dx, dy, { keepAspect: ev.shiftKey, min: 24 })
      writes.set(() =>
        updateOverlay(
          logo.id,
          { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) },
          false,
        ),
      )
    },
    (end) => {
      if (end) return writes.flush()
      writes.cancel()
      undoStep?.()
    },
  )
}

/** Arrow keys nudge the picked words, label or logo. Del removes the label or the logo. */
export function onHitKey(e: React.KeyboardEvent<HTMLElement>, id: string) {
  const t = draft()
  if (!t) return
  const logo = id === "logo" ? logoOf(t) : null
  if (e.key === "Delete" || e.key === "Backspace") {
    if (logo) {
      e.preventDefault()
      removeOverlay(logo.id)
    } else if (id === "label") {
      e.preventDefault()
      removeLabel()
    }
    return
  }
  const dir: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const d = dir[e.key]
  if (!d) return
  const m = mover(t, id)
  if (!m) return
  e.preventDefault()
  if (t.layers?.[m.layer]?.locked) return
  const n = e.shiftKey ? 10 : 1
  m.set(m.at.x + d[0] * n, m.at.y + d[1] * n, true)
}
