import { startDeskSaving } from "@/desks/store"
import { refreshRenderedDeck } from "@/hooks/use-presentations"
import { startDeckFollow, startSongFollow } from "@/stores/schedule-store"
import { startCountdownWatch } from "./countdown"
import { startDetectionEvents } from "./detection"
import { startFileDropGuard } from "./file-drop"
import { startKeymap } from "./keymap"
import { startMicWatch } from "./mic"
import { startOutputEvents } from "./outputs"
import { startProgramVideo } from "./program-video"
import { startRemote } from "./remote"
import { startScreenWatch } from "./screen-watch"
import { startSermonLoop } from "./sermon"
import { startSongs } from "./songs"
import { all, on, reportListenFailures } from "./tauri"
import { startTranscriptionEvents } from "./transcription"

export { notify } from "./notify"
export { outputs } from "./outputs"
export { sermon } from "./sermon"
export { sermonTimer } from "./sermon-timer"
export { transcription } from "./transcription"

let stop: (() => void) | null = null

/** Each engine part, by the name used when it fails to start. */
const parts: Record<string, () => () => void> = {
  songs: startSongs,
  desks: startDeskSaving,
  transcription: startTranscriptionEvents,
  mic: startMicWatch,
  detection: startDetectionEvents,
  sermon: startSermonLoop,
  keys: startKeymap,
  // A file dropped outside a drop target would open in the window and replace Hark.
  "file drops": () => startFileDropGuard(),
  remote: startRemote,
  outputs: startOutputEvents,
  "lost screens": startScreenWatch,
  countdown: startCountdownWatch,
  "program video": startProgramVideo,
  // A live or cued deck saved in the Studio: the strip follows the saved slides.
  "live deck": startDeckFollow,
  // The song theme's slide settings changed: a live or cued hymn keeps its place.
  "live hymn": startSongFollow,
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
