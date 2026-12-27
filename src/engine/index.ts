import { startDeskSaving } from "@/desks/store"
import { startDeckFollow, startPassageFollow, startSongFollow } from "@/stores/schedule-store"
import { startBookNames } from "./book-names"
import { startCloud } from "./cloud"
import { startCountdownWatch } from "./countdown"
import { refreshRenderedDeck } from "./deck-render"
import { startDetectionEvents } from "./detection"
import { startHeardShown } from "./heard-shown"
import { startKeymap } from "./keymap"
import { startMicWatch } from "./mic"
import { startOutputEvents } from "./outputs"
import { startPressAfterDrag } from "./press-after-drag"
import { startProgramVideo } from "./program-video"
import { startRemote } from "./remote"
import { startScreenWatch } from "./screen-watch"
import { startSermonLoop } from "./sermon"
import { startSongs } from "./songs"
import { startSoundBackground } from "./sound-background"
import { startSummaryDeck } from "./summary-deck"
import { all, on, reportListenFailures } from "./tauri"
import { startTranscriptionEvents } from "./transcription"
import { startUnhandledWatch } from "./unhandled"

export { notify } from "./notify"
export { outputs } from "./outputs"
export { sermon } from "./sermon"
export { sermonTimer } from "./sermon-timer"
export { transcription } from "./transcription"

let stop: (() => void) | null = null

/** Each engine part, by the name used when it fails to start. */
const parts: Record<string, () => () => void> = {
  // First, so a failure while the rest start is not silent.
  "failure watch": startUnhandledWatch,
  songs: startSongs,
  "book names": startBookNames,
  desks: startDeskSaving,
  transcription: startTranscriptionEvents,
  mic: startMicWatch,
  detection: startDetectionEvents,
  "heard list": startHeardShown,
  cloud: startCloud,
  sermon: startSermonLoop,
  // The summary deck in the schedule follows each rewrite and edit of its points.
  "summary deck": startSummaryDeck,
  keys: startKeymap,
  "presses after a drag": startPressAfterDrag,
  remote: startRemote,
  outputs: startOutputEvents,
  "lost screens": startScreenWatch,
  countdown: startCountdownWatch,
  "program video": startProgramVideo,
  "sound background": startSoundBackground,
  // A live or cued deck saved in the Studio: the strip follows the saved slides.
  "live deck": startDeckFollow,
  // The song theme's slide settings changed: a live or cued hymn keeps its place.
  "live hymn": startSongFollow,
  // The scripture theme splits a cued passage differently: Preview keeps its place.
  "cued passage": startPassageFollow,
  // PowerPoint saved an edited deck: re-render it.
  decks: () => on<string>("pptx-changed", (id) => void refreshRenderedDeck(id)),
}

/**
 * Everything the main window does outside of rendering: the hymnal list,
 * backend events, detection policy, the sermon loop, operator keys, remote
 * control, countdown expiry and the live video's end behavior.
 * Called once from main.tsx after the stores hydrate. React components only
 * read stores and call actions.
 *
 * Parts start one by one, so one that throws, or whose backend listener
 * fails to register, is reported through `failed` and the rest still run.
 */
export function startEngine(failed: (part: string, error: unknown) => void): () => void {
  if (stop) return stop
  const started: (() => void)[] = []
  for (const [name, start] of Object.entries(parts)) {
    try {
      started.push(reportListenFailures((e) => failed(name, e), start))
    } catch (e) {
      failed(name, e)
    }
  }
  const off = all(started)
  stop = () => {
    off()
    stop = null
  }
  return stop
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => stop?.())
}
