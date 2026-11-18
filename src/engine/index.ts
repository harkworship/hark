import { refreshRenderedDeck } from "@/hooks/use-presentations"
import { startCountdownWatch } from "./countdown"
import { startDetectionEvents } from "./detection"
import { startKeymap } from "./keymap"
import { startOutputEvents } from "./outputs"
import { startProgramVideo } from "./program-video"
import { startRemote } from "./remote"
import { startSermonLoop } from "./sermon"
import { all, on } from "./tauri"
import { startTranscriptionEvents } from "./transcription"

export { notify } from "./notify"
export { outputs } from "./outputs"
export { sermon } from "./sermon"
export { transcription } from "./transcription"

let stop: (() => void) | null = null

/**
 * Everything the main window does outside of rendering: backend events,
 * detection policy, the sermon loop, operator keys, remote control,
 * countdown expiry and the live video's end behavior.
 * Called once from main.tsx after the stores hydrate. React components only
 * read stores and call actions.
 */
export function startEngine(): () => void {
  if (stop) return stop
  const off = all([
    startTranscriptionEvents(),
    startDetectionEvents(),
    startSermonLoop(),
    startKeymap(),
    startRemote(),
    startOutputEvents(),
    startCountdownWatch(),
    startProgramVideo(),
    // PowerPoint saved an edited deck: re-render it.
    on<string>("pptx-changed", (id) => void refreshRenderedDeck(id)),
  ])
  stop = () => {
    off()
    stop = null
  }
  return stop
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => stop?.())
}
