import { create } from "zustand"
import type { SoundStuck } from "@/lib/sound-background"
import type { SoundLevel } from "@/types/sound-background"

export const SILENCE: SoundLevel = { low: 0, mid: 0, high: 0 }

interface SoundBackgroundState {
  /** The operator paused it for now. The setting stays on. */
  paused: boolean
  /** The room screen could not move it, so it stays still until Try again. */
  stuck: SoundStuck | null
  /** Hark is following an input. */
  following: boolean
  /** That input sends no sound. */
  lost: boolean
  /** What the meter in Settings shows. */
  level: SoundLevel
  /** The main colours of each background picture used so far, by its address. */
  pictures: Record<string, string[]>
}

/** The sound background in this run of Hark. None of it is saved. */
export const useSoundBackground = create<SoundBackgroundState>(() => ({
  paused: false,
  stuck: null,
  following: false,
  lost: false,
  level: SILENCE,
  pictures: {},
}))

/** Pause it, or set it going again after a pause or after it got stuck. */
export function togglePaused(): void {
  useSoundBackground.setState((s) =>
    s.paused || s.stuck ? { paused: false, stuck: null } : { paused: true },
  )
}
