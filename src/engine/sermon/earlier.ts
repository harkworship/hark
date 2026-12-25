/** Summaries of earlier sermons that were never saved: kept, then saved or let go. */
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { notify } from "../notify"
import { ask } from "@tauri-apps/plugin-dialog"
import { earlierId, offerId, notSavedId, OFFER_MS, cancelRetry } from "./cards"
import { covers, unsaved, sermonState, type Ended } from "./state"
import { writeSummaryFile, openSaved } from "./summary-file"

/**
 * Hold an ended sermon's points in the store's earlier list, as they are now,
 * unless they are saved. A rewrite that comes back after the new sermon began
 * updates the entry, or adds it again if the old points were saved meanwhile.
 */
export function keepEarlier(e: Ended, words: number) {
  const p = e.points
  if (!p) return
  const store = useSermonSummaryStore.getState()
  const id = earlierId(e.generation)
  const entry = {
    paragraphs: p.paragraphs,
    mine: p.mine,
    ids: p.ids,
    dropped: p.dropped,
    title: p.title,
    words,
    draft: !covers(e),
  }
  if (store.earlier.some((x) => x.id === id)) store.updateEarlier(id, entry)
  else if (unsaved(e.generation, p.paragraphs))
    store.addEarlier({
      ...entry,
      id,
      generation: e.generation,
      startedAt: p.startedAt,
    })
}

/**
 * Save the points of an earlier sermon, one the store holds until they are
 * saved or dismissed. Returns false when there is nothing to save, the
 * operator cancels, or the write fails.
 */
export async function saveEarlier(id: string): Promise<boolean> {
  const entry = useSermonSummaryStore.getState().earlier.find((x) => x.id === id)
  if (!entry || entry.paragraphs.length === 0) {
    notify.info("No summary to save yet")
    return false
  }
  try {
    const picked = await writeSummaryFile({
      paragraphs: entry.paragraphs,
      title: entry.title,
      now: new Date(entry.startedAt),
      started: new Date(entry.startedAt),
      generation: entry.generation ?? -1,
      words: entry.words,
      draft: entry.draft,
    })
    if (!picked) return false
    // A rewrite that finished while the dialog was open made newer points. They stay.
    const latest = useSermonSummaryStore.getState().earlier.find((x) => x.id === id)
    if (latest && latest.paragraphs.join("\n\n") === entry.paragraphs.join("\n\n")) {
      useSermonSummaryStore.getState().removeEarlier(id)
      if (entry.generation !== null) {
        sermonState.saved.set(entry.generation, entry.paragraphs.join("\n\n"))
        notify.clear(offerId(entry.generation))
        notify.clear(notSavedId(entry.generation))
      }
    }
    notify.success("Summary saved", {
      detail: picked,
      action: { label: "Open", run: () => void openSaved(picked) },
      ms: OFFER_MS,
      requeue: false,
    })
    return true
  } catch (e) {
    notify.error("Summary was not saved", {
      id: entry.generation !== null ? notSavedId(entry.generation) : undefined,
      detail: String(e),
      action: { label: "Save", run: () => void saveEarlier(id) },
      ms: OFFER_MS,
    })
    return false
  }
}

/**
 * Let go of an earlier sermon's points. They are lost, so ask first. Returns
 * true once they are gone.
 */
export async function dismissEarlier(id: string): Promise<boolean> {
  const entry = useSermonSummaryStore.getState().earlier.find((x) => x.id === id)
  if (!entry) return true
  if (entry.paragraphs.length > 0) {
    let sure: boolean
    try {
      sure = await ask(
        `The ${entry.paragraphs.length === 1 ? "point" : `${entry.paragraphs.length} points`} of this earlier summary were not saved to a file. Dismiss them?`,
        {
          title: "Dismiss the earlier summary?",
          kind: "warning",
          okLabel: "Dismiss",
          cancelLabel: "Keep it",
        },
      )
    } catch (err) {
      // A dialog that will not open must not strand the summary, but nothing is lost silently either.
      console.error("[sermon] could not ask before dismissing", err)
      sure = false
    }
    if (!sure) return false
  }
  useSermonSummaryStore.getState().removeEarlier(id)
  if (entry.generation !== null) {
    notify.clear(offerId(entry.generation))
    notify.clear(notSavedId(entry.generation))
    // A rewrite still out for it has nothing left to update.
    const gone = sermonState.ended.get(entry.generation)
    if (gone) cancelRetry(gone)
    sermonState.ended.delete(entry.generation)
  }
  return true
}
