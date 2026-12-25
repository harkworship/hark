/** The keys on the Slides canvas, for the items on it and for a crop under way. */
import type { KeyboardEvent as ReactKeyboardEvent } from "react"
import { usePresentationStore } from "@/stores/presentation-store"
import type { SlideElement } from "@/types/presentation"
import { CROP_RATIOS, moveRect, resizeRect } from "../crop"
import { canvasCommand } from "../keys"
import { act, currentElements, runCanvasCommand } from "./actions"
import { focusStops, withGroups } from "./ops"
import { studioUi } from "./studio-ui"
import { textStyleKey, toggleTextStyle } from "./text-style"

/** What the canvas shows: its items in stacking order, and the ones picked. */
type Shown = { elements: SlideElement[]; selectedIds: string[]; single: SlideElement | null }

export function onCanvasKey(e: ReactKeyboardEvent, { elements, selectedIds, single }: Shown) {
  if (e.target !== e.currentTarget) return
  const ui = studioUi.get()
  if (ui.crop) {
    handleCropKey(e)
    return
  }
  const style = textStyleKey(e)
  if (style && single?.type === "text" && !single.locked && !ui.templatePreview) {
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) toggleTextStyle(style, single)
    return
  }
  const cmd = canvasCommand(e)
  if (!cmd) return
  // A template on trial covers the slide, so nothing under it can be picked
  // or changed from the keys. Tab moves on and Esc goes back to the slide.
  if (ui.templatePreview) {
    if (cmd.kind !== "cycle" && cmd.kind !== "escape") e.preventDefault()
    return
  }
  // An open panel goes first; the studio backs out of it.
  if (cmd.kind === "escape" && ui.panel) return
  if (cmd.kind === "cycle") {
    // Tab walks through the items in stacking order, each group as one stop.
    // Past either end the selection clears and Tab moves on, so the keyboard
    // can leave the canvas.
    const stops = focusStops(elements)
    const cur = stops.findIndex((stop) => stop.some((id) => selectedIds.includes(id)))
    if (cur === -1 && cmd.back) return
    const next = cur + (cmd.back ? -1 : 1)
    if (next < 0 || next >= stops.length) {
      usePresentationStore.getState().setSelection([])
      return
    }
    e.preventDefault()
    usePresentationStore.getState().setSelection(withGroups(currentElements(), stops[next]!))
    return
  }
  if (cmd.kind === "edit") {
    if (single?.type === "image") {
      e.preventDefault()
      act.startCrop()
      return
    }
  }
  if (runCanvasCommand(cmd, e.repeat)) {
    e.preventDefault()
    e.stopPropagation()
  }
}

function handleCropKey(e: ReactKeyboardEvent) {
  const ui = studioUi.get()
  const c = ui.crop
  if (!c) return
  if (e.key === "Enter") {
    e.preventDefault()
    act.applyCrop()
    return
  }
  if (e.key === "Escape") {
    e.preventDefault()
    e.stopPropagation()
    act.cancelCrop()
    return
  }
  const cmd = canvasCommand(e)
  if (cmd?.kind === "nudge") {
    e.preventDefault()
    studioUi.set({ crop: { ...c, rect: moveRect(c.rect, cmd.dx, cmd.dy, c.full) } })
  } else if (cmd?.kind === "resize") {
    e.preventDefault()
    const ratio = CROP_RATIOS.find((r) => r.id === c.ratio)?.value ?? null
    studioUi.set({
      crop: { ...c, rect: resizeRect(c.rect, "se", cmd.dw, cmd.dh, c.full, ratio) },
    })
  }
}
