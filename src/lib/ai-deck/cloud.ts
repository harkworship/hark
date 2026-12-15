/**
 * What the Hark Builder knows about its service before a job starts, so the
 * bar can say so up front instead of failing on Build. Offline comes from the
 * webview.
 */
import { useSyncExternalStore } from "react"

function subscribe(cb: () => void) {
  window.addEventListener("online", cb)
  window.addEventListener("offline", cb)
  return () => {
    window.removeEventListener("online", cb)
    window.removeEventListener("offline", cb)
  }
}

/** True while the computer says it is online. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  )
}

const OFFLINE = "Hark Builder needs the internet"

/** Why Build can't be used right now, in the words the bar shows. Null when it can. */
export function useBuilderBlock(): string | null {
  return useOnline() ? null : OFFLINE
}

/** The same answer, read once, for the code that starts a job. */
export function builderBlock(): string | null {
  return navigator.onLine ? null : OFFLINE
}
