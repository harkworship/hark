/**
 * What the Hark Builder knows about its service before a job starts, so the
 * bar can say so up front instead of failing on Build. Offline comes from the
 * webview. A limit is set by whatever learns of it, and is cleared the same way.
 */
import { useSyncExternalStore } from "react"
import { create } from "zustand"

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

interface CloudLimit {
  /** The line to show, such as "Monthly limit reached. Back on Dec 1.". Null when under the limit. */
  limit: string | null
}

export const useCloudLimit = create<CloudLimit>(() => ({ limit: null }))

export const cloudLimit = {
  set: (limit: string | null) => useCloudLimit.setState({ limit }),
}

const OFFLINE = "Hark Builder needs the internet"

/** Why Build can't be used right now, in the words the bar shows. Null when it can. */
export function useBuilderBlock(): string | null {
  const online = useOnline()
  const limit = useCloudLimit((s) => s.limit)
  return online ? limit : OFFLINE
}

/** The same answer, read once, for the code that starts a job. */
export function builderBlock(): string | null {
  return navigator.onLine ? useCloudLimit.getState().limit : OFFLINE
}
