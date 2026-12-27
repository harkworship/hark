/**
 * The slide designer from opening to Done: saving a moment after each change,
 * and one last save before it closes.
 */
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"
import { saveBeforeLeaving } from "../save-on-close"
import { studioUi } from "./studio-ui"
import { leaveTemplate } from "./template-preview"

const ps = () => usePresentationStore.getState()

/** How long the deck must sit still before it saves. */
const SAVE_AFTER_MS = 600

/**
 * Save the deck a moment after each change. The bar says Saved only once the
 * write is on disk. A template on trial is not in the deck, so it never
 * saves; any change to the deck or a move to another slide ends the trial,
 * and ends an open crop too.
 * Runs while the studio is open and starts a pending save on close.
 */
export function startStudio(): () => void {
  studioUi.reset()
  let timer: ReturnType<typeof setTimeout> | null = null
  // Bumped on every change, so a write that finishes late can't claim a newer change.
  let edits = 0
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = null
    const mine = edits
    ps().saveEditor()
    void flushPresentations().then((ok) => {
      if (mine === edits) studioUi.set({ saveState: ok ? "saved" : "failed" })
    })
  }
  const unsubDeck = usePresentationStore.subscribe((s, prev) => {
    // Undo can take slides away, so the slide selection keeps only those still here.
    if (s.draft?.slides !== prev.draft?.slides) {
      const sel = studioUi.get().slideSel
      const kept = sel.filter((id) => s.draft?.slides.some((x) => x.id === id))
      if (kept.length !== sel.length) studioUi.set({ slideSel: kept })
    }
    const trial = studioUi.get().templatePreview
    if (trial && (s.draft !== prev.draft || s.activeSlideId !== trial.slideId || s.masterMode))
      leaveTemplate()
    // A crop holds the photo's place from when it opened. Undo, redo or a move
    // to another slide would apply it to a photo that has moved or gone, so
    // they end it.
    if (
      studioUi.get().crop &&
      (s.draft !== prev.draft ||
        s.activeSlideId !== prev.activeSlideId ||
        s.masterMode !== prev.masterMode)
    )
      studioUi.set({ crop: null })
    if (s.draft && prev.draft && s.draft !== prev.draft) {
      edits++
      studioUi.set({ saveState: "saving" })
      if (timer) clearTimeout(timer)
      timer = setTimeout(save, SAVE_AFTER_MS)
    }
  })
  // A new deck goes into the library when the studio closes, even untouched,
  // so it saves now and the bar says Saving until it is on disk.
  const { draft, items } = ps()
  if (draft && !items.some((p) => p.id === draft.id)) {
    studioUi.set({ saveState: "saving" })
    save()
  }
  return () => {
    unsubDeck()
    if (timer) save()
  }
}

/** Save what is on the canvas now, without waiting for the deck to sit still. False when it failed. */
export async function saveNow(): Promise<boolean> {
  ps().saveEditor()
  const ok = await flushPresentations()
  if (!ok) studioUi.set({ saveState: "failed" })
  return ok
}

/** True while Done waits on the disk or on the question, so a second press waits too. */
let leaving = false

/**
 * Save the latest deck and wait for the disk before the studio closes. If the
 * write fails, ask before closing; Keep editing leaves the studio open with
 * the changes.
 */
export async function saveAndClose() {
  if (leaving || !ps().isEditorOpen) return
  leaving = true
  try {
    studioUi.set({ saveState: "saving" })
    const saved = await saveBeforeLeaving("studio")
    if (saved) ps().closeEditor()
    else studioUi.set({ saveState: "failed" })
  } finally {
    leaving = false
  }
}
