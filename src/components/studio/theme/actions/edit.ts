/** The theme being edited, and changing it one undo step at a time. */
import { useBroadcastStore } from "@/stores"
import type { BroadcastTheme } from "@/types/broadcast"
import { sameValue } from "@/lib/same-value"
import { themeUi } from "../studio-ui"
import type { ColourStep } from "../../colour-picker"

export const bs = () => useBroadcastStore.getState()

/** Undo keeps this many steps. */
const HISTORY_LIMIT = 100

/** The theme being edited. Null only before the studio has a draft. */
export function draft(): BroadcastTheme | null {
  return bs().draftTheme
}

/** The theme the canvas shows: the look on trial, or the draft. */
export function shown(): BroadcastTheme | null {
  return themeUi.get().trial?.theme ?? draft()
}

/** What the stage canvas draws: a hovered look, else the look on trial, else the draft. */
export function onStage(): BroadcastTheme | null {
  return themeUi.get().hover?.theme ?? shown()
}

/** Take one undo step before a change. */
export function step(): void {
  const d = draft()
  if (!d) return
  const past = [...themeUi.get().past, d].slice(-HISTORY_LIMIT)
  themeUi.set({ past, future: [], brandApplied: false })
}

/**
 * Change the draft. With `record` it is its own undo step. Without it the
 * change joins the step a slider or drag took when it started. False when the
 * draft was that already.
 */
export function edit(recipe: (t: BroadcastTheme) => BroadcastTheme, record = true): boolean {
  const d = draft()
  if (!d) return false
  // An edit ends a look on trial, so the canvas never hides the change.
  if (themeUi.get().trial) themeUi.set({ trial: null })
  const next = recipe(d)
  // Picking what is already picked is no change to undo or save.
  if (record && sameValue(next, d)) return false
  if (record) step()
  bs().replaceDraft({ ...next, updatedAt: Date.now() })
  return true
}

/**
 * Take an undo step for a drag, and a way to take it back. Esc on a drag puts
 * the draft, the steps and the redo steps back as they were.
 */
export function stepForDrag(): () => void {
  const d = draft()
  const { past, future, brandApplied } = themeUi.get()
  step()
  return () => {
    themeUi.set({ past, future, brandApplied })
    if (d) bs().replaceDraft(d)
  }
}

/** The undo step the colour drag going on took, if one is. */
let colourDrag: unknown = null

/**
 * A change handler for ColourPicker or GradientEditor that takes one undo
 * step per drag, not one per pointer move. A drag's end only closes its
 * step: its value is already on show.
 */
export function colourEdit<T = string>(apply: (value: T) => void) {
  return (value: T, final: ColourStep) => {
    // A move after an undo took the drag's step starts a new one.
    const open = !!colourDrag && themeUi.get().past.at(-1) === colourDrag
    if (final === "end" || final === "once") colourDrag = null
    if (final === "end") return
    if (final === "once") {
      const before = draft()
      const takeBack = stepForDrag()
      apply(value)
      // The colour it had already is no change to undo or save.
      if (before && sameValue({ ...draft(), updatedAt: before.updatedAt }, before)) takeBack()
      return
    }
    if (final === "start" || !open) step()
    colourDrag = themeUi.get().past.at(-1) ?? null
    apply(value)
  }
}

export function clamp01(n: number): number {
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000
}
