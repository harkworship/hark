import { errorText } from "@/lib/error-text"
import { notify } from "./notify"

/** The same failure is said again after this long, not on every try of something that repeats. */
const QUIET_MS = 60_000

/**
 * The last net. Anything the operator starts says its own failure, in its own
 * words. One that nobody caught would be silent, so say at least that
 * something didn't finish. Returns the stop.
 */
export function startUnhandledWatch(): () => void {
  const told = new Map<string, number>()
  const onRejection = (e: PromiseRejectionEvent) => {
    // A video told to play and then taken down reports this. Nothing went wrong.
    if (e.reason instanceof DOMException && e.reason.name === "AbortError") return
    console.error("[hark] nothing caught this", e.reason)
    const why = errorText(e.reason)
    const now = Date.now()
    if (now - (told.get(why) ?? -Infinity) < QUIET_MS) return
    told.set(why, now)
    notify.warn("Something in Hark didn't finish", {
      id: "unhandled",
      detail: `If it was the last thing you pressed, try it again. (${why})`,
    })
  }
  window.addEventListener("unhandledrejection", onRejection)
  return () => window.removeEventListener("unhandledrejection", onRejection)
}
