import { act } from "react"
import { vi } from "vitest"

/**
 * Move time on by `ms` without waiting for it. Runs every timer, animation
 * frame and promise due by then, and lets React draw. Needs `vi.useFakeTimers()`,
 * so a busy machine can't make a test slower or change what it sees.
 */
export function pass(ms: number): Promise<unknown> {
  return act(() => vi.advanceTimersByTimeAsync(ms))
}

/**
 * Wait until `check` stops throwing, for work the faked clock can't move, such
 * as a file loading or an animation that kept the real clock. It waits for the
 * thing itself, so it is as quick as the machine allows and no wait is a guess.
 */
export function until(check: () => void): Promise<void> {
  return vi.waitFor(
    async () => {
      await act(async () => {})
      check()
    },
    { interval: 5, timeout: 20_000 },
  )
}
