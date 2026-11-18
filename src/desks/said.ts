import { useState, useSyncExternalStore } from "react"

/**
 * What desk edits tell a screen reader. A plain store rather than React
 * state, so the same words said twice still change the status line: every
 * other message gets a trailing no-break space, which a reader does not speak
 * but does count as new text.
 */

let said = { text: "", n: 0 }
const listeners = new Set<() => void>()

export function say(text: string) {
  said = { text, n: said.n + 1 }
  for (const l of listeners) l()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The status line text. Starts blank, so a line that just appeared reads nothing old. */
export function useSaid(): string {
  const now = useSyncExternalStore(subscribe, () => said)
  const [from] = useState(said.n)
  if (now.n <= from) return ""
  return now.n % 2 === 1 ? now.text : `${now.text}\u00A0`
}
