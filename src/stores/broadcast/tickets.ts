/** Telling whether the screen or Preview changed while something was being looked up. */
import { useBroadcastStore } from "./store"

/**
 * Reads the Preview counter. Work that cues after a wait, like a chapter
 * load, reads it first and cues only if it has not moved, so a late reply
 * never replaces what the operator cued meanwhile.
 */
export const currentPreviewRevision = (): number => useBroadcastStore.getState().previewRev
export const currentProgramRevision = (): number => useBroadcastStore.getState().programRev

let screenAsks = 0

/**
 * A ticket for a screen command that waits on a lookup, taken when the
 * operator asks. It holds while nothing newer was asked for and nothing
 * changed the screen meanwhile, so the last thing asked for wins, not the
 * first lookup to come back.
 */
export function screenTicket(): () => boolean {
  const mine = ++screenAsks
  const rev = currentProgramRevision()
  return () => screenAsks === mine && currentProgramRevision() === rev
}

let previewAsks = 0

/** The same for a command that cues into Preview once its lookup is back. */
export function previewTicket(): () => boolean {
  const mine = ++previewAsks
  const rev = currentPreviewRevision()
  return () => previewAsks === mine && currentPreviewRevision() === rev
}
