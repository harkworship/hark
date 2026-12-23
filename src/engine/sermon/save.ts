/** Saves the summary of an ended sermon, on its own or from the Save card. */
import { useSettingsStore } from "@/stores/settings-store"
import { invoke } from "@tauri-apps/api/core"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { notify } from "../notify"
import { folderInWords, baseName } from "@/lib/sermon-export"
import { open } from "@tauri-apps/plugin-dialog"
import {
  sermonState,
  pointsOf,
  titleOf,
  startedOf,
  covers,
  wordsHeard,
  unsaved,
  type Ended,
} from "./state"
import { writeIntoFolder, openSaved, writeSummaryFile } from "./summary-file"
import {
  notSavedId,
  offerId,
  savedId,
  OFFER_MS,
  earlierId,
  cancelRetry,
  stopWriting,
  endedId,
} from "./cards"
import { closeResume, resumeWindowNow } from "./resume"
import { saveEarlier } from "./earlier"

/**
 * Save an ended sermon's summary into the Settings folder as its offer comes
 * up, if auto-save is on and the folder is there. Returns false when it does
 * not apply, so the Save offer shows instead. A failed write shows its own
 * card and returns true.
 *
 * One save runs at a time. On a slow drive the draft can still be going out
 * when the whole summary comes, and that must land last, over the same file.
 */
function autoSave(e: Ended, chosen?: string): Promise<boolean> {
  const done = sermonState.saving.then(() => saveIntoFolder(e, chosen))
  sermonState.saving = done.catch(() => {})
  return done
}

async function saveIntoFolder(e: Ended, chosen?: string): Promise<boolean> {
  const { autoSaveSummaries, summaryFolder } = useSettingsStore.getState()
  const folder = chosen ?? summaryFolder
  if (!folder || (chosen === undefined && !autoSaveSummaries)) return false
  if (chosen === undefined) {
    let there = false
    try {
      there = await invoke<boolean>("summary_folder_exists", { path: folder })
    } catch {
      there = false
    }
    if (!there) return false
  }
  // The sermon carried on while the folder was checked. Its summary is not done.
  if (sermonState.ended.get(e.generation) !== e) return true
  const paragraphs = pointsOf(e)
  if (paragraphs.length === 0) return true
  const draft = !covers(e)
  try {
    const path = await writeIntoFolder({
      folder,
      paragraphs,
      title: titleOf(e),
      now: e.at,
      started: startedOf(e, e.at),
      generation: e.generation,
      words: e.words,
      draft,
    })
    sermonState.saved.set(e.generation, paragraphs.join("\n\n"))
    useSermonSummaryStore.getState().markSaved(e.generation, paragraphs.join("\n\n"))
    notify.clear(notSavedId(e.generation))
    notify.clear(offerId(e.generation))
    notify.success(
      `${draft ? "Draft" : "Summary"} saved in ${folderInWords(folder).split(" › ").at(-1)}`,
      {
        id: savedId(e.generation),
        detail: baseName(path),
        action: { label: "Open", run: () => void openSaved(path) },
        ms: OFFER_MS,
        requeue: false,
        onDismiss: () => closeResume(e),
      },
    )
  } catch (err) {
    const why = String(err)
    notify.error("Summary was not saved", {
      id: notSavedId(e.generation),
      detail: `${why}${why.endsWith(".") ? "" : "."} Or pick another folder, and it saves there.`,
      action: { label: "Choose folder", run: () => void chooseFolder(e) },
      ms: OFFER_MS,
      onDismiss: () => closeResume(e),
    })
  }
  return true
}

/** Pick another folder for summaries, keep it in Settings and save there. */
async function chooseFolder(e: Ended): Promise<void> {
  let picked: string | null = null
  try {
    const answer = await open({
      directory: true,
      multiple: false,
      defaultPath: useSettingsStore.getState().summaryFolder || undefined,
    })
    picked = typeof answer === "string" && answer ? answer : null
  } catch (err) {
    console.error("[sermon] folder pick failed", err)
  }
  if (!picked) {
    showOffer(e, !covers(e))
    return
  }
  useSettingsStore.getState().setSummaryFolder(picked)
  await autoSave(e, picked)
}

/**
 * Save the summary as Markdown or plain text, picked in the save dialog.
 * `from` saves the summary of a sermon that ended instead of the current one.
 * Returns false when there is nothing to save, the operator cancels, or the
 * write fails. A failure says so in the island.
 */
export async function exportSummary(from?: Ended): Promise<boolean> {
  // Its points are in the store's earlier list, which has the one way to save them.
  if (from?.points) return saveEarlier(earlierId(from.generation))
  const generation = from ? from.generation : useSermonSummaryStore.getState().generation
  // After its stop, the current sermon is an ended one too. Its file is the
  // transcript at the stop, and a draft unless the points take in all of it.
  const stopped = from ?? sermonState.ended.get(generation)
  const draft = stopped ? !covers(stopped) : false
  const paragraphs = from ? pointsOf(from) : useSermonSummaryStore.getState().paragraphs
  if (paragraphs.length === 0) {
    notify.info("No summary to save yet")
    return false
  }
  const now = from?.at ?? new Date()
  const words = stopped ? stopped.words : wordsHeard()
  try {
    const picked = await writeSummaryFile({
      paragraphs,
      title: titleOf(from),
      now,
      started: startedOf(stopped, now),
      generation,
      words,
      draft,
    })
    if (!picked) return false
    sermonState.saved.set(generation, paragraphs.join("\n\n"))
    useSermonSummaryStore.getState().markSaved(generation, paragraphs.join("\n\n"))
    // A saved summary has nothing left to wait for.
    if (stopped) cancelRetry(stopped)
    // Its offer and any failed save, up or waiting, have nothing left to save,
    // unless a rewrite finished while the dialog was open. Then the offer is
    // for the newer points, so it stays.
    const latest = from ? pointsOf(from) : useSermonSummaryStore.getState().paragraphs
    if (!unsaved(generation, latest)) {
      notify.clear(offerId(generation))
      notify.clear(notSavedId(generation))
    }
    notify.success("Summary saved", {
      id: savedId(generation),
      detail: picked,
      action: { label: "Open", run: () => void openSaved(picked) },
      ms: OFFER_MS,
      requeue: false,
      onDismiss: stopped ? () => closeResume(stopped) : undefined,
    })
    return true
  } catch (e) {
    notify.error("Summary was not saved", {
      id: from ? notSavedId(generation) : undefined,
      detail: String(e),
      // The piece no longer shows an ended sermon's points, so try from here,
      // for as long as the offer gave. A notice with a button it replaces,
      // such as the timer's Undo, comes back after it.
      action: from ? { label: "Save", run: () => void saveEnded(from) } : undefined,
      ms: from ? OFFER_MS : undefined,
      onDismiss: stopped ? () => closeResume(stopped) : undefined,
    })
    return false
  }
}

/**
 * Save an ended sermon's points from its offer. Its points are kept until
 * they are written or the operator lets the offer go, so after a cancel the
 * offer comes back. After a failure its error has the Save button, and the
 * offer comes back once the error goes.
 */
async function saveEnded(e: Ended): Promise<void> {
  if (await exportSummary(e)) return
  // Listening started again on the same sermon, so the piece has its points.
  if (e.points || sermonState.ended.get(e.generation) === e) offer(e)
}

/**
 * Offer to save an ended sermon's points, unless a rewrite of them is still
 * out or they are saved. With auto-save on, the file is written instead and
 * the card says so. After 2 minutes of waiting for the last rewrite it is a
 * draft, and a late reply updates it.
 */
export function offer(e: Ended) {
  stopWriting(e)
  if (sermonState.inFlight === e.generation && !e.gaveUp) return
  // No points to save, as when signed out or ended before the first rewrite.
  // The timer's End card still comes, so its × can close the resume window.
  if (!e.points && pointsOf(e).length === 0) {
    showEnded(e)
    return
  }
  if (!unsaved(e.generation, pointsOf(e))) return
  // Its points left the piece, as when they were dismissed.
  if (
    e.points &&
    !useSermonSummaryStore.getState().earlier.some((x) => x.id === earlierId(e.generation))
  )
    return
  const { autoSaveSummaries, summaryFolder } = useSettingsStore.getState()
  if (e.points || !autoSaveSummaries || !summaryFolder) {
    showOffer(e, !covers(e))
    return
  }
  void autoSave(e).then((done) => {
    if (!done) showOffer(e, !covers(e))
  })
}

/** "Sermon ended at N minutes", whose × closes the resume window. None once it closed. */
export function showEnded(e: Ended) {
  const minutes = resumeWindowNow()?.minutes
  if (minutes === undefined || sermonState.ended.get(e.generation) !== e) return
  notify.info(`Sermon ended at ${minutes} ${minutes === 1 ? "minute" : "minutes"}`, {
    id: endedId(e.generation),
    detail: "Resume sermon carries on for 10 minutes. Close this to start fresh.",
    ms: OFFER_MS,
    requeue: false,
    onDismiss: () => closeResume(e),
  })
}

/** The Save card for an ended sermon's summary. */
function showOffer(e: Ended, draft: boolean) {
  const earlier = e.points !== null
  const title = earlier
    ? "Last sermon's summary isn't saved"
    : draft
      ? "Sermon summary is a draft"
      : "Sermon summary is ready"
  const detail = earlier
    ? "It's from before this sermon started. Save it to keep it."
    : draft
      ? "The last few minutes didn't reach Hark Cloud, so the ending is missing."
      : "Save it to keep it, or resume within 10 minutes."
  notify[draft && !earlier ? "warn" : "info"](title, {
    id: offerId(e.generation),
    detail,
    action: { label: "Save", run: () => void saveEnded(e) },
    ms: OFFER_MS,
    // A problem with the mic or the stop says more than this does, and the
    // sermon timer's Undo can go up at the same moment. It shows after them.
    wait: true,
    onDismiss: earlier ? undefined : () => closeResume(e),
  })
}
