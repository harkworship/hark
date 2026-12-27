import { useEffect, useRef, useState } from "react"
import { useSettingsStore } from "@/stores/settings-store"
import type { TransitionSpec } from "@/types/transition"

/** A transition being tried in Main's picture. Each `turn` brings the other sample slide in. */
export interface Trial {
  transition: TransitionSpec
  turn: number
}

/** How long a choice rests before it plays, so walking a list or dragging a slider plays the last one. */
export const TRIAL_REST_MS = 200
/** How long the sample stays after the last one has played. */
export const TRIAL_HOLD_MS = 1200

/**
 * Tries a transition out in Set up screens. It lives in this window alone:
 * nothing here reaches the room, the stage or NDI.
 */
export function useTransitionTrial() {
  const [trial, setTrial] = useState<Trial | null>(null)
  const next = useRef<ReturnType<typeof setTimeout>>(undefined)
  const last = useRef<ReturnType<typeof setTimeout>>(undefined)
  const stop = () => {
    clearTimeout(next.current)
    clearTimeout(last.current)
  }
  useEffect(() => stop, [])

  return {
    trial,
    play: (transition: TransitionSpec) => {
      stop()
      setTrial((t) => ({ transition, turn: t?.turn ?? 0 }))
      next.current = setTimeout(
        () => setTrial((t) => t && { ...t, turn: t.turn + 1 }),
        TRIAL_REST_MS,
      )
    },
    /** The list or More closed: let it finish, then show the screen again. */
    finish: () => {
      clearTimeout(last.current)
      const { durationMs } = useSettingsStore.getState().defaultTransition
      last.current = setTimeout(() => setTrial(null), TRIAL_REST_MS + durationMs + TRIAL_HOLD_MS)
    },
  }
}
