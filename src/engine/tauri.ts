import { listen } from "@tauri-apps/api/event"

let report: (error: unknown) => void = (e) => console.error("[engine] listener failed", e)
let registered: Array<() => void> | null = null

/**
 * Send failed listener registrations from the `on` calls made inside `run`
 * to `failed`. `listen` fails after `run` has returned, so a try/catch around
 * it never sees the error. If `run` throws, the `on` listeners it had already
 * registered are removed before the error goes on, since no one holds their
 * disposers.
 */
export function reportListenFailures<T>(failed: (error: unknown) => void, run: () => T): T {
  const prev = report
  const prevRegistered = registered
  const mine: Array<() => void> = []
  report = failed
  registered = mine
  try {
    return run()
  } catch (e) {
    for (const off of mine) off()
    throw e
  } finally {
    report = prev
    registered = prevRegistered
  }
}

/**
 * The reporter for a failed `listen` of `event`, bound to whoever is
 * collecting failures now. Call it while still inside `run`, because the
 * failure itself arrives later.
 */
export function listenFailureReporter(event: string): (error: unknown) => void {
  const failed = report
  return (e) => failed(new Error(`Could not listen for ${event}: ${String(e)}`))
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
  const failed = listenFailureReporter(event)
  const pending = listen<T>(event, (e) => {
    if (live) handler(e.payload)
  })
  pending.catch((e: unknown) => {
    if (live) failed(e)
  })
  const off = () => {
    live = false
    void pending.then((unlisten) => unlisten()).catch(() => {})
  }
  registered?.push(off)
  return off
}

/** Run several disposers as one. */
export function all(disposers: Array<() => void>): () => void {
  return () => {
    for (const off of disposers) off()
  }
}
