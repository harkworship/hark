/** Undo and redo. */
import type { BroadcastTheme } from "@/types/broadcast"
import { themeUi } from "../studio-ui"
import { leaveLook } from "./trial"
import { draft, bs } from "./edit"

/**
 * A history step's look with the current draft's identity. Saving a built-in
 * makes a copy with a new id, and a rename changes the name. Undo and redo
 * change the look only, so they never undo either.
 */
function restoreLook(look: BroadcastTheme, d: BroadcastTheme): BroadcastTheme {
  const same =
    look.id === d.id &&
    look.name === d.name &&
    look.builtin === d.builtin &&
    look.createdAt === d.createdAt
  // The same object when nothing changes, so undoing back to the save is clean.
  return same
    ? look
    : { ...look, id: d.id, name: d.name, builtin: d.builtin, createdAt: d.createdAt }
}

export function undo(): void {
  // During a trial, undo only ends it. The draft under it stays as it is.
  if (themeUi.get().trial) return leaveLook()
  const { past, future } = themeUi.get()
  const d = draft()
  const prev = past.at(-1)
  if (!d || !prev) return
  themeUi.set({ past: past.slice(0, -1), future: [d, ...future], brandApplied: false })
  bs().replaceDraft(restoreLook(prev, d))
}

export function redo(): void {
  leaveLook()
  const { past, future } = themeUi.get()
  const d = draft()
  const next = future[0]
  if (!d || !next) return
  themeUi.set({ past: [...past, d], future: future.slice(1), brandApplied: false })
  bs().replaceDraft(restoreLook(next, d))
}
