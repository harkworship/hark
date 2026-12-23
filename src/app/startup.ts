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
import { invoke } from "@tauri-apps/api/core"

const BIBLE = "Bible translation"
const SCHEDULE = "schedule"
const PRESENTATIONS = "presentations"

/** Each part of the saved data, named as the operator would know it. */
const PARTS: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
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

/**
 * Load every part of the saved data, then start the services that depend on
 * it. A part that fails does not stop the others and keeps its defaults.
 * Each part starts saving only after it loads, so one that failed leaves its
 * file alone this session. A file that does not parse fails here too: the
 * backend keeps a copy of it and refuses to open it (see `openStore`).
 * Returns the names of the parts that did not load, and how many decks didn't
 * open in a library that did.
 */
export async function loadSavedData(): Promise<{ failed: string[]; unopenedDecks: number }> {
  // Decks name their pictures by ref, so every window needs to know where they live.
  await initMediaRoot()
  // Fonts that came with decks. Text redraws by itself when each one loads.
  initDeckFonts()
  const results = await Promise.allSettled(PARTS.map(([, load]) => load()))
  const failed: string[] = []
  results.forEach((result, i) => {
    if (result.status === "fulfilled") return
    const name = PARTS[i]![0]
    console.error(`[startup] ${name} did not load`, result.reason)
    failed.push(name)
  })
  const unopenedDecks = failed.includes(PRESENTATIONS) ? 0 : await hydratePresentations()
  // Saving the translation would overwrite the one that failed to load.
  if (!failed.includes(BIBLE)) await initBiblePersistence()
  // A deck folder is safe to delete only when both saved files are known.
  // The call still runs without them, so a reload cannot decide in their place.
  // A PowerPoint import waits for it, so it never removes a new deck's folder.
  const known = !failed.includes(SCHEDULE) && !failed.includes(PRESENTATIONS) && unopenedDecks === 0
  void cleanupRenderedDecks(known ? savedScheduleItems() : null)
  // Old deck pictures and removed media nothing names go off the main thread.
  // Skipped when anything failed to load, so a file it may name is never removed.
  if (failed.length === 0 && unopenedDecks === 0) {
    invoke("media_sweep").catch((e: unknown) => console.error("[startup] picture sweep failed", e))
    void deleteLeftovers()
  }
  initStageSync()
  return { failed, unopenedDecks }
}
