import { hydrateSettings } from "@/stores/settings-store"
import { hydrateBibleStore, initBiblePersistence } from "@/stores/bible-store"
import { hydrateBroadcastThemes } from "@/stores/broadcast-store"
import { hydrateSchedule, savedScheduleItems } from "@/stores/schedule-store"
import { deleteLeftovers, hydrateMedia } from "@/stores/media-store"
import { hydratePresentations, hydratePresentationThemes } from "@/stores/presentation-store"
import { hydrateSermonSummary } from "@/stores/sermon-summary-persist"
import { hydrateNdi } from "@/stores/ndi-store"
import { readNdiFeeds } from "@/lib/ndi-lifecycle"
import { hydrateOutput } from "@/stores/output-store"
import { hydrateSongPrefs } from "@/stores/song-store"
import { hydrateDesks } from "@/desks/store"
import { cleanupRenderedDecks } from "@/engine/deck-folders"
import { initStageSync } from "@/lib/stage-sync"
import { initMediaRoot } from "@/lib/media-root"
import { initDeckFonts } from "@/lib/deck-fonts"
import { notify } from "@/engine/notify"
import { invoke } from "@tauri-apps/api/core"

const BIBLE = "Bible translation"
const SCHEDULE = "schedule"
const PRESENTATIONS = "presentations"

/** The names of decks that didn't open, null for one whose name is lost too. */
type UnopenedDecks = (string | null)[]

/**
 * Each part of the saved data, named as the operator would know it. A part
 * made of items resolves with how many of them couldn't be opened, and the
 * presentations with which.
 */
const PARTS: ReadonlyArray<readonly [string, () => Promise<number | UnopenedDecks | void>]> = [
  ["settings", hydrateSettings],
  [BIBLE, hydrateBibleStore],
  ["scripture and song themes", hydrateBroadcastThemes],
  [SCHEDULE, hydrateSchedule],
  ["media library", hydrateMedia],
  [PRESENTATIONS, hydratePresentations],
  ["presentation themes", hydratePresentationThemes],
  // A reload keeps the backend's NDI feeds, so ask which still run.
  ["NDI outputs", () => hydrateNdi().then(readNdiFeeds)],
  ["output screens", hydrateOutput],
  ["song display", hydrateSongPrefs],
  ["sermon summary draft", hydrateSermonSummary],
  // Reports its own failures, so it never lands in the list of parts that failed.
  ["desks", hydrateDesks],
]

interface SavedData {
  failed: string[]
  unopenedDecks: UnopenedDecks
  leftOut: { part: string; count: number }[]
}

/** Warn that slides may look different, before the room sees them in another font. */
function warnMissingFonts(families: string[]): void {
  const one = families.length === 1
  notify.warn(
    one ? `The font ${families[0]} didn't load` : `${families.length} deck fonts didn't load`,
    {
      detail: `${one ? "" : `${families.join(", ")}. `}Slides that use ${one ? "it" : "them"} may look different. Restart Hark to try again, or install the font${one ? "" : "s"} on this computer.`,
    },
  )
}

/**
 * Load every part of the saved data, then start the services that depend on
 * it. A part that fails does not stop the others and keeps its defaults.
 * Each part starts saving only after it loads, so one that failed leaves its
 * file alone this session. A file that does not parse fails here too: the
 * backend keeps a copy of it and refuses to open it (see `openStore`).
 * Returns the names of the parts that did not load. For those that did, it
 * returns which decks didn't open, and what was left out of other lists.
 */
export async function loadSavedData(): Promise<SavedData> {
  // Decks name their pictures by ref, so every window needs to know where they live.
  await initMediaRoot()
  // Fonts that came with decks. Text redraws by itself when each one loads.
  initDeckFonts(warnMissingFonts)
  const results = await Promise.allSettled(PARTS.map(([, load]) => load()))
  const failed: string[] = []
  const leftOut: SavedData["leftOut"] = []
  let unopenedDecks: UnopenedDecks = []
  results.forEach((result, i) => {
    const part = PARTS[i]![0]
    if (result.status === "rejected") {
      console.error(`[startup] ${part} did not load`, result.reason)
      failed.push(part)
    } else if (Array.isArray(result.value)) {
      unopenedDecks = result.value
    } else if (result.value) {
      leftOut.push({ part, count: result.value })
    }
  })
  // Saving the translation would overwrite the one that failed to load.
  if (!failed.includes(BIBLE)) await initBiblePersistence()
  // A deck folder is safe to delete only when both saved files are known.
  // The call still runs without them, so a reload cannot decide in their place.
  // A PowerPoint import waits for it, so it never removes a new deck's folder.
  const scheduleKnown = !failed.includes(SCHEDULE) && !leftOut.some((l) => l.part === SCHEDULE)
  const known = scheduleKnown && !failed.includes(PRESENTATIONS) && unopenedDecks.length === 0
  void cleanupRenderedDecks(known ? savedScheduleItems() : null)
  // Old deck pictures and removed media nothing names go off the main thread.
  // Skipped when anything failed to load, so a file it may name is never removed.
  if (failed.length === 0 && unopenedDecks.length === 0 && leftOut.length === 0) {
    invoke("media_sweep").catch((e: unknown) => console.error("[startup] picture sweep failed", e))
    void deleteLeftovers()
  }
  initStageSync()
  return { failed, unopenedDecks, leftOut }
}
