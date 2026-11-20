import { transcription } from "@/engine/transcription"
import { useTranscriptStore } from "@/stores/transcript-store"

export { transcription }

/** Transcript state for components. The backend events live in the engine. */
export function useTranscription() {
  const segments = useTranscriptStore((s) => s.segments)
  const isTranscribing = useTranscriptStore((s) => s.isTranscribing)
  const isStarting = useTranscriptStore((s) => s.isStarting)
  const connectionStatus = useTranscriptStore((s) => s.connectionStatus)
  return {
    segments,
    isTranscribing,
    isStarting,
    connectionStatus,
    startTranscription: transcription.start,
    stopTranscription: transcription.stop,
  }
}
