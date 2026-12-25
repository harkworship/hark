/**
 * Dragging on the Slides canvas: move, resize, rotate and the selection box.
 * Each gesture writes straight to the DOM and reaches the store once, when the
 * pointer lifts, so a drag costs no React renders and is one undo step.
 */
import type { PointerEvent as ReactPointerEvent, RefObject } from "react"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideElement } from "@/types/presentation"
import {
  aabb,
  bounds,
  marqueeHits,
  pointerAngle,
  rectFromPoints,
  resizeBox,
  rotateTo,
  snapMove,
  type Box,
  type DistanceChip,
  type Guide,
  type Handle,
  type RotBox,
} from "../geometry"
import { track } from "../gesture"
import { currentElements, editText, scaleText } from "./actions"
import { withGroups } from "./ops"

const DRAG_SLOP = 3
const SNAP_PX = 6

export const boxOf = (el: SlideElement): RotBox => ({
  x: el.x,
  y: el.y,
  w: el.w,
  h: el.h,
  rotation: el.rotation,
})

function place(node: HTMLElement | undefined, b: Box, rot: number) {
  if (!node) return
  node.style.width = `${b.w}px`
  node.style.height = `${b.h}px`
  node.style.transform = `translate(${b.x}px, ${b.y}px) rotate(${rot}deg)`
}

const LINE = "position:absolute;background:var(--color-action);pointer-events:none"

/** Draw snap guides and gap chips into the overlay. Runs only during a drag. */
function drawGuides(
  layer: HTMLDivElement | null,
  k: number,
  guides: Guide[],
  chips: DistanceChip[],
) {
  if (!layer) return
  let html = ""
  for (const g of guides) {
    html +=
      g.axis === "x"
        ? `<div style="${LINE};left:${g.at * k}px;top:${g.from * k}px;width:1px;height:${(g.to - g.from) * k}px"></div>`
        : `<div style="${LINE};top:${g.at * k}px;left:${g.from * k}px;height:1px;width:${(g.to - g.from) * k}px"></div>`
  }
  for (const c of chips) {
    if (c.value < 1) continue
    const len = (c.to - c.from) * k
    const mid = ((c.from + c.to) / 2) * k
    const cross = c.cross * k
    html +=
      c.axis === "x"
        ? `<div style="${LINE};left:${c.from * k}px;top:${cross}px;width:${len}px;height:1px;opacity:.7"></div>`
        : `<div style="${LINE};top:${c.from * k}px;left:${cross}px;height:${len}px;width:1px;opacity:.7"></div>`
    const [x, y] = c.axis === "x" ? [mid, cross] : [cross, mid]
    html += `<div style="position:absolute;left:${x}px;top:${y}px;transform:translate(-50%,-50%);padding:1px 7px;border-radius:999px;background:var(--color-action);color:var(--color-on-action);font:600 12px/18px var(--font-sans,sans-serif);pointer-events:none">${Math.round(c.value)}</div>`
  }
  layer.innerHTML = html
}

export type Gesture = { stop: () => void } | null

/** The canvas as a gesture sees it: the nodes it moves, and the scale they're drawn at. */
export type CanvasView = {
  page: RefObject<HTMLDivElement | null>
  /** Each item's wrapper, by the item's id. */
  nodes: RefObject<Map<string, HTMLDivElement>>
  frame: RefObject<HTMLDivElement | null>
  guides: RefObject<HTMLDivElement | null>
  marquee: RefObject<HTMLDivElement | null>
  readout: RefObject<HTMLDivElement | null>
  /** The drag under way, if any. */
  gesture: RefObject<Gesture>
  /** Screen pixels to one design pixel. */
  k: number
  slideSize: { w: number; h: number }
  edgeGuide: boolean
}

function showReadout({ readout, k }: CanvasView, text: string, b: Box) {
  const r = readout.current
  if (!r) return
  r.textContent = text
  r.style.display = "block"
  r.style.left = `${(b.x + b.w / 2) * k}px`
  r.style.top = `${(b.y + b.h) * k + 34}px`
}

function clearOverlay(view: CanvasView) {
  if (view.guides.current) view.guides.current.innerHTML = ""
  if (view.readout.current) view.readout.current.style.display = "none"
  if (view.marquee.current) view.marquee.current.style.display = "none"
  if (view.frame.current) view.frame.current.style.translate = ""
}

/** Design pixels under the pointer. */
function designPoint({ page, k }: CanvasView, clientX: number, clientY: number) {
  const r = page.current!.getBoundingClientRect()
  return { x: (clientX - r.left) / k, y: (clientY - r.top) / k }
}

// Move

export function startMove(view: CanvasView, e: ReactPointerEvent, clickedId: string) {
  const { k, nodes, frame, slideSize, edgeGuide } = view
  const s = usePresentationStore.getState()
  const all = currentElements()
  const clicked = all.find((x) => x.id === clickedId)
  if (!clicked) return
  const wasOnly = s.selectedIds.length === 1 && s.selectedIds[0] === clickedId
  const own = withGroups(all, [clickedId])
  let sel = s.selectedIds
  if (!sel.includes(clickedId)) {
    sel = own
    s.setSelection(sel)
  }
  const movers = all.filter((x) => sel.includes(x.id) && !x.locked && !x.hidden)
  const starts = new Map(movers.map((m) => [m.id, boxOf(m)]))
  const startBounds = bounds([...starts.values()])
  const others = all.filter((x) => !sel.includes(x.id) && !x.hidden).map((x) => aabb(boxOf(x)))
  const sx = e.clientX
  const sy = e.clientY
  let moved = false
  let dx = 0
  let dy = 0
  view.gesture.current = {
    stop: track(
      e.pointerId,
      (ev) => {
        if (!startBounds) return
        let mx = (ev.clientX - sx) / k
        let my = (ev.clientY - sy) / k
        if (!moved && Math.hypot(mx * k, my * k) < DRAG_SLOP) return
        moved = true
        // Shift keeps the drag on one axis. Alt turns snapping off.
        if (ev.shiftKey) {
          if (Math.abs(mx) > Math.abs(my)) my = 0
          else mx = 0
        }
        const b = { ...startBounds, x: startBounds.x + mx, y: startBounds.y + my }
        if (!ev.altKey && !(ev.shiftKey && mx === 0 && my === 0)) {
          const snap = snapMove(b, others, slideSize, SNAP_PX / k, {
            edgeGuide,
            hold: ev.shiftKey ? (mx === 0 ? "x" : "y") : undefined,
          })
          mx += snap.dx
          my += snap.dy
          drawGuides(view.guides.current, k, snap.guides, snap.chips)
        } else drawGuides(view.guides.current, k, [], [])
        dx = mx
        dy = my
        for (const [id, st] of starts)
          place(nodes.current.get(id), { ...st, x: st.x + dx, y: st.y + dy }, st.rotation ?? 0)
        if (frame.current) frame.current.style.translate = `${dx * k}px ${dy * k}px`
      },
      (ev) => {
        view.gesture.current = null
        clearOverlay(view)
        if (!ev || !moved) {
          for (const [id, st] of starts) place(nodes.current.get(id), st, st.rotation ?? 0)
          if (ev && !moved) {
            // A plain click inside a bigger selection picks just this item.
            const cur = usePresentationStore.getState().selectedIds
            if (cur.length !== own.length || !own.every((id) => cur.includes(id)))
              s.setSelection(own)
            else if (wasOnly && clicked.type === "text" && !clicked.locked) editText(clickedId)
          }
          return
        }
        const patches: Record<string, Partial<SlideElement>> = {}
        for (const [id, st] of starts)
          patches[id] = { x: Math.round(st.x + dx), y: Math.round(st.y + dy) }
        s.patchElements(patches)
      },
    ),
  }
}

// Resize

export function startResize(
  view: CanvasView,
  e: ReactPointerEvent,
  el: SlideElement,
  handle: Handle,
) {
  const { k, nodes, frame } = view
  const start = boxOf(el)
  const node = nodes.current.get(el.id)
  const content = node?.firstElementChild as HTMLElement | null
  const corner = handle.length === 2
  const sx = e.clientX
  const sy = e.clientY
  let last: Box = start
  let textScale = 1
  view.gesture.current = {
    stop: track(
      e.pointerId,
      (ev) => {
        const dx = (ev.clientX - sx) / k
        const dy = (ev.clientY - sy) / k
        // Corners keep the shape. Shift frees it, Alt grows from the centre.
        const keepAspect = corner && !ev.shiftKey
        last = resizeBox(start, handle, dx, dy, { keepAspect, fromCenter: ev.altKey })
        place(node, last, el.rotation)
        if (el.type === "text" && content) {
          textScale = keepAspect ? last.w / start.w : 1
          if (textScale !== 1) {
            content.style.width = `${start.w}px`
            content.style.height = `${start.h}px`
            content.style.transformOrigin = "0 0"
            content.style.transform = `scale(${textScale})`
          } else {
            content.style.cssText = ""
          }
        }
        if (frame.current) {
          const f = frame.current.style
          f.left = `${last.x * k}px`
          f.top = `${last.y * k}px`
          f.width = `${last.w * k}px`
          f.height = `${last.h * k}px`
        }
        showReadout(
          view,
          `${Math.round(last.w)} × ${Math.round(last.h)}`,
          aabb({ ...last, rotation: el.rotation }),
        )
      },
      (ev) => {
        view.gesture.current = null
        clearOverlay(view)
        if (content) content.style.cssText = ""
        const resetFrame = () => {
          if (!frame.current) return
          const f = frame.current.style
          f.left = `${start.x * k}px`
          f.top = `${start.y * k}px`
          f.width = `${start.w * k}px`
          f.height = `${start.h * k}px`
        }
        if (!ev || last === start) {
          place(node, start, el.rotation)
          resetFrame()
          return
        }
        const patch: Partial<SlideElement> = {
          x: Math.round(last.x),
          y: Math.round(last.y),
          w: Math.max(1, Math.round(last.w)),
          h: Math.max(1, Math.round(last.h)),
        }
        if (el.type === "text" && textScale !== 1) Object.assign(patch, scaleText(el, textScale))
        usePresentationStore.getState().updateElement(el.id, patch)
      },
    ),
  }
}

// Rotate

export function startRotate(view: CanvasView, e: ReactPointerEvent, el: SlideElement) {
  const { k, nodes, page, frame } = view
  const node = nodes.current.get(el.id)
  const cx = el.x + el.w / 2
  const cy = el.y + el.h / 2
  const p = designPoint(view, e.clientX, e.clientY)
  const a0 = pointerAngle(cx, cy, p.x, p.y)
  const rect = page.current!.getBoundingClientRect()
  let rot = el.rotation
  view.gesture.current = {
    stop: track(
      e.pointerId,
      (ev) => {
        const a = pointerAngle(cx, cy, (ev.clientX - rect.left) / k, (ev.clientY - rect.top) / k)
        rot = rotateTo(el.rotation, a0, a, ev.shiftKey)
        place(node, el, rot)
        if (frame.current) frame.current.style.transform = `rotate(${rot}deg)`
        showReadout(view, `${Math.round(rot)}°`, aabb({ ...el, rotation: rot }))
      },
      (ev) => {
        view.gesture.current = null
        clearOverlay(view)
        if (!ev || rot === el.rotation) {
          place(node, el, el.rotation)
          if (frame.current) frame.current.style.transform = `rotate(${el.rotation}deg)`
          return
        }
        usePresentationStore.getState().updateElement(el.id, { rotation: rot })
      },
    ),
  }
}

// Marquee

export function startMarquee(view: CanvasView, e: ReactPointerEvent) {
  const { k, page, marquee } = view
  const s = usePresentationStore.getState()
  const base = e.shiftKey ? s.selectedIds : []
  if (!e.shiftKey && s.selectedIds.length) s.setSelection([])
  const p0 = designPoint(view, e.clientX, e.clientY)
  const rect = page.current!.getBoundingClientRect()
  let box: Box | null = null
  view.gesture.current = {
    stop: track(
      e.pointerId,
      (ev) => {
        const p = { x: (ev.clientX - rect.left) / k, y: (ev.clientY - rect.top) / k }
        if (!box && Math.hypot((p.x - p0.x) * k, (p.y - p0.y) * k) < DRAG_SLOP) return
        box = rectFromPoints(p0.x, p0.y, p.x, p.y)
        const m = marquee.current
        if (m) {
          m.style.display = "block"
          m.style.left = `${box.x * k}px`
          m.style.top = `${box.y * k}px`
          m.style.width = `${box.w * k}px`
          m.style.height = `${box.h * k}px`
        }
      },
      (ev) => {
        view.gesture.current = null
        clearOverlay(view)
        if (!ev || !box) return
        const all = currentElements().filter((x) => !x.hidden)
        const hits = marqueeHits(
          box,
          all.map((x) => ({ ...boxOf(x), id: x.id })),
        )
        s.setSelection(withGroups(all, [...new Set([...base, ...hits])]))
      },
    ),
  }
}
