import { create } from "zustand"
import type { TranscriptSegment } from "@/types"

type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error"

interface TranscriptState {
  segments: TranscriptSegment[]
  currentPartial: string
  isTranscribing: boolean
  /**
   * A start is waiting on the backend. It is kept apart from the connection
   * status, which the provider can change before the start replies.
   */
  isStarting: boolean
  connectionStatus: ConnectionStatus
  /**
   * Deepgram's live socket is down and REST carries the words, a few seconds late.
   * Any status change ends it, so only stt_late sets it, after the status.
   */
  late: boolean
  /**
   * Why the last stop failed. The backend may still be listening, so nothing
   * can start until a stop is confirmed.
   */
  stopError: string | null

  addSegment: (segment: TranscriptSegment) => void
  setPartial: (text: string) => void
  setTranscribing: (transcribing: boolean) => void
  setStarting: (starting: boolean) => void
  setConnectionStatus: (status: ConnectionStatus) => void
  setLate: (late: boolean) => void
  clearTranscript: () => void
}

export const useTranscriptStore = create<TranscriptState>((set) => ({
  segments: [],
  currentPartial: "",
  isTranscribing: false,
  isStarting: false,
  connectionStatus: "disconnected",
  late: false,
  stopError: null,

  addSegment: (segment) =>
    set((state) => ({
      segments: [...state.segments, segment],
      currentPartial: "",
    })),
  setPartial: (currentPartial) => set({ currentPartial }),
  setTranscribing: (isTranscribing) => set({ isTranscribing }),
  setStarting: (isStarting) => set({ isStarting }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus, late: false }),
  setLate: (late) => set({ late }),
  clearTranscript: () => set({ segments: [], currentPartial: "" }),
}))
