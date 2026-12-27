/** Writes everything the operator has changed to disk, for the Studio's Done, a close and a reload. */
import {
  flushPresentations,
  flushPresentationThemes,
  libraryLoaded,
  usePresentationStore,
} from "@/stores/presentation-store"
import { flushSchedule, useScheduleStore } from "@/stores/schedule-store"
import { flushNdi } from "@/stores/ndi-store"
import { flushSettings } from "@/stores/settings-store"
import { flushSermonSummary } from "@/stores/sermon-summary-persist"
import { flushMedia } from "@/stores/media-store"
import { flushBroadcastThemes } from "@/stores/broadcast-store"
import { flushBrandKit } from "@/stores/brand-store"
import { flushAlerts } from "@/stores/alert-store"
import { flushBible } from "@/stores/bible-store"

/**
 * Fields such as the deck name commit when they lose focus. Blur the focused
 * one, so an edit still in it is in the deck before the write.
 */
function commitFocusedField(): void {
  const el = globalThis.document?.activeElement as HTMLElement | null | undefined
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
    el.blur()
  }
}

let failed = { library: false, schedule: false, unloaded: false }

/**
 * What the last save could not write: the deck library, the schedule, or both.
 * `unloaded` says the library was left alone because it never loaded, which
 * startup already told the operator.
 */
export const notWritten = () => failed

/** The save running now. Done and a quit that overlap share it. */
let saving: Promise<boolean> | null = null

/**
 * Write the open deck, the library, the schedule and every other change still
 * waiting to be saved, and go round again while edits land during the write.
 * Resolves true once nothing is newer than the disk, and false when a write
 * fails or the library never loaded. A field can be typed in while the write
 * runs, so it is committed again before the check. A call while a save runs
 * joins it, so two callers never publish the same draft over each other.
 */
export function saveLatest(): Promise<boolean> {
  saving ??= saveLoop().finally(() => (saving = null))
  return saving
}

async function saveLoop(): Promise<boolean> {
  commitFocusedField()
  let published: unknown = null
  for (;;) {
    const s = usePresentationStore.getState()
    const draft = s.isEditorOpen ? s.draft : null
    // Each draft revision goes into the library once.
    if (draft && draft !== published) {
      s.saveEditor()
      published = draft
    }
    const items = usePresentationStore.getState().items
    const rows = useScheduleStore.getState().items
    // Everything else that saves after a pause is written too. A failed write
    // tells the operator itself, and it does not hold the close back like a
    // deck does.
    const [library, schedule] = await Promise.all([
      flushPresentations(),
      flushSchedule(),
      flushSermonSummary(),
      flushSettings(),
      flushNdi(),
      flushMedia(),
      flushBroadcastThemes(),
      flushPresentationThemes(),
      flushBrandKit(),
      flushBible(),
      flushAlerts(),
    ])
    const unloaded = !library && !libraryLoaded()
    failed = { library: !library, schedule: !schedule, unloaded }
    if ((!library && !unloaded) || !schedule) return false
    commitFocusedField()
    const now = usePresentationStore.getState()
    if (
      (now.isEditorOpen ? now.draft : null) === draft &&
      now.items === items &&
      useScheduleStore.getState().items === rows
    )
      return library
  }
}
