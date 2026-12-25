import { transcription } from "@/engine/transcription"
import { useTranscriptStore } from "@/stores/transcript-store"

export { transcription }

/** Start listening for the service, from a button: the click isn't an option. */
const start = () => transcription.start()

/** Whether Hark is listening, and the buttons for it. The backend events live in the engine. */
export function useTranscription() {
  const isTranscribing = useTranscriptStore((s) => s.isTranscribing)
  const isStarting = useTranscriptStore((s) => s.isStarting)
  return {
    isTranscribing,
    isStarting,
    startTranscription: start,
    stopTranscription: transcription.stop,
  }
}
