import { useBroadcastStore } from "@/stores"
import type { CountdownState } from "@/types"

/**
 * A live countdown set to go black at zero clears the program when it ends.
 * This lives here so it fires whether or not the Program monitor is mounted.
 */
export function startCountdownWatch(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let watching: CountdownState | null = null

  const arm = (countdown: CountdownState | null) => {
    if (countdown === watching) return
    watching = countdown
    clearTimeout(timer)
    if (!countdown || countdown.onZero !== "black") return
    timer = setTimeout(
      () => {
        if (useBroadcastStore.getState().programCountdown === countdown) {
          useBroadcastStore.getState().stopCountdown()
        }
      },
      Math.max(0, countdown.endsAtEpochMs - Date.now()),
    )
  }

  arm(useBroadcastStore.getState().programCountdown)
  const unsubscribe = useBroadcastStore.subscribe((s) => arm(s.programCountdown))
  return () => {
    unsubscribe()
    clearTimeout(timer)
  }
}
