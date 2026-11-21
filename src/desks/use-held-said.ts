import { useState } from "react"
import { holdSaid } from "./said"

interface Held {
  hold: (change: () => void) => void
  release: () => boolean
}

function makeHeld(): Held {
  let held: (() => void) | null = null
  return {
    hold(change) {
      held = holdSaid(change)
    },
    release() {
      const speak = held
      held = null
      speak?.()
      return speak !== null
    },
  }
}

/**
 * For a menu item that changes the desks. While a menu is open the rest of the
 * window is hidden from screen readers, so what the change says waits. `hold`
 * runs the change on select. `release` goes in the menu's onCloseAutoFocus and
 * says it, returning false when nothing was held.
 */
export function useHeldSaid(): Held {
  return useState(makeHeld)[0]
}
