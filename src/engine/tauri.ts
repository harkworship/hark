import { listen } from "@tauri-apps/api/event"

let report: (error: unknown) => void = (e) => console.error("[engine] listener failed", e)

/**
 * Send failed listener registrations from the `on` calls made inside `run`
 * to `failed`. `listen` fails after `run` has returned, so a try/catch around
 * it never sees the error.
 */
export function reportListenFailures<T>(failed: (error: unknown) => void, run: () => T): T {
  const prev = report
  report = failed
  try {
    return run()
  } finally {
    report = prev
  }
}

/**
 * Subscribe to a backend event and get a synchronous disposer back.
 *
 * `listen` resolves asynchronously, so a disposer called before it resolves
 * would otherwise leak the listener. Here the handler stops firing at once and
 * the real unlisten runs as soon as it exists.
 */
export function on<T = unknown>(event: string, handler: (payload: T) => void): () => void {
  let live = true
  const failed = report
  const pending = listen<T>(event, (e) => {
    if (live) handler(e.payload)
  })
  pending.catch((e: unknown) => {
    if (live) failed(new Error(`Could not listen for ${event}: ${String(e)}`))
  })
  return () => {
    live = false
    void pending.then((off) => off()).catch(() => {})
  }
}

/** Run several disposers as one. */
export function all(disposers: Array<() => void>): () => void {
  return () => {
    for (const off of disposers) off()
  }
}
