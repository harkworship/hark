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
  tell(() => {
    said = { text, n: said.n + 1 }
    for (const l of listeners) l()
  })
}

let held: (() => void)[] | null = null

/** Tell a screen reader something, or keep it back while holdSaid runs. */
export function tell(speak: () => void) {
  if (held) held.push(speak)
  else speak()
}

/**
 * Run a change now, but keep back what it tells a screen reader until the
 * returned function runs. An open menu hides the rest of the window from
 * readers, so a change picked in it happens at once and is said once the
 * menu has closed.
 */
export function holdSaid(change: () => void): () => void {
  const outer = held
  const mine: (() => void)[] = []
  held = mine
  try {
    change()
  } finally {
    held = outer
  }
  return () => {
    for (const speak of mine) speak()
  }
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
