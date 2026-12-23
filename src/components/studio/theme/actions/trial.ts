/** Trying a look on, by pointing at it or picking it. */
import type { BroadcastTheme } from "@/types/broadcast"
import { themeUi } from "../studio-ui"
import { applySongLook, applyLook } from "../looks"
import type { Look } from "../looks"
import { draft, edit } from "./edit"

// Looks

/** The draft wearing a look. A song look keeps the layout, which the Layouts tab sets. */
export function wearLook(d: BroadcastTheme, look: BroadcastTheme): BroadcastTheme {
  return themeUi.get().mode === "song" ? applySongLook(d, look) : applyLook(d, look)
}

/** Try a look on the canvas only. The draft and the live output stay as they are. */
export function tryLook(look: Look): void {
  const d = draft()
  if (!d) return
  cancelHover()
  themeUi.set({
    trial: { id: look.id, name: look.name, theme: wearLook(d, look.source) },
    hover: null,
  })
}

/** How long the pointer or focus rests on a look before the stage shows it. */
export const HOVER_DELAY_MS = 250

let hoverTimer: ReturnType<typeof setTimeout> | null = null

function cancelHover() {
  if (hoverTimer) clearTimeout(hoverTimer)
  hoverTimer = null
}

/** Show a look on the stage after a short rest. No bar, and the draft stays as it is. */
export function hoverLook(look: Look): void {
  hoverWith(look.id, (d) => wearLook(d, look.source))
}

/** Show the draft with a change on the stage after a short rest, without making it. */
export function hoverWith(id: string, make: (d: BroadcastTheme) => BroadcastTheme): void {
  cancelHover()
  hoverTimer = setTimeout(() => {
    hoverTimer = null
    const d = draft()
    if (d) themeUi.set({ hover: { id, theme: make(d) } })
  }, HOVER_DELAY_MS)
}

/** Stop showing a hovered look. With an id, only that look. */
export function unhoverLook(id?: string): void {
  cancelHover()
  const h = themeUi.get().hover
  if (h && (id === undefined || h.id === id)) themeUi.set({ hover: null })
}

/** Keep the look on trial as one undo step. */
export function keepLook(): void {
  const trial = themeUi.get().trial
  if (!trial) return
  themeUi.set({ trial: null })
  edit((t) => wearLook(t, trial.theme))
}

export function leaveLook(): void {
  if (themeUi.get().trial) themeUi.set({ trial: null })
}
