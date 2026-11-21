import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"

/**
 * What a crash-card reload keeps of a sermon in progress, so Reload counts as
 * a short stop: the sermon carries on if listening starts again within
 * ten minutes. It lives in sessionStorage, which a reload keeps and a new
 * launch does not.
 */
const KEY = "hark-sermon-reload"

export interface SermonReload {
  /** Wall-clock ms when the sermon began, null if unknown. */
  startedAt: number | null
  /** The timer's count at the reload, in ms. */
  elapsed: number
  /** Whether the sermon loop held the timer, so it starts the count again. */
  auto: boolean
  /** Wall-clock ms when listening last stopped. */
  stoppedAt: number
}

export function saveSermonReload(state: SermonReload): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Without session storage the sermon ends the normal way.
  }
}

/** Read the kept state once. Null when there is none, it is invalid or its ten minutes are over. */
export function takeSermonReload(now = Date.now()): SermonReload | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (raw === null) return null
    sessionStorage.removeItem(KEY)
    const x: unknown = JSON.parse(raw)
    if (typeof x !== "object" || x === null) return null
    const r = x as Record<string, unknown>
    if (typeof r.stoppedAt !== "number" || typeof r.elapsed !== "number") return null
    if (typeof r.auto !== "boolean") return null
    if (r.startedAt !== null && typeof r.startedAt !== "number") return null
    if (now - r.stoppedAt >= RESUME_WITHIN_MS) return null
    return {
      startedAt: r.startedAt,
      elapsed: Math.max(0, r.elapsed),
      auto: r.auto,
      stoppedAt: r.stoppedAt,
    }
  } catch {
    return null
  }
}
