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
  const tell = (reason: unknown) => {
    console.error("[hark] nothing caught this", reason)
    const why = errorText(reason)
    const now = Date.now()
    if (now - (told.get(why) ?? -Infinity) < QUIET_MS) return
    told.set(why, now)
    notify.warn("Something in Hark didn't finish", {
      id: "unhandled",
      detail: `If it was the last thing you pressed, try it again. (${why})`,
    })
  }
  const onRejection = (e: PromiseRejectionEvent) => {
    // A video told to play and then taken down reports this. Nothing went wrong.
    if (e.reason instanceof DOMException && e.reason.name === "AbortError") return
    tell(e.reason)
  }
  const onError = (e: ErrorEvent) => {
    // The browser's own remarks, such as a resize it puts off a frame, carry no error.
    if (e.error) tell(e.error)
  }
  window.addEventListener("unhandledrejection", onRejection)
  window.addEventListener("error", onError)
  return () => {
    window.removeEventListener("unhandledrejection", onRejection)
    window.removeEventListener("error", onError)
  }
}
