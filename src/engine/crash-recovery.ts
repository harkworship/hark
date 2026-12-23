/**
 * What the crash card does besides Reload: save before it, notice a crash
 * loop, and offer a way out of one.
 */
import { keepSermonForReload } from "@/engine/sermon"
import { openStore } from "@/lib/saved-store"
import { saveLatest } from "@/lib/save-latest"
import { isObject } from "@/lib/saved-shape"
import { flushSermonSummary } from "@/stores/sermon-summary-persist"

const KEY = "hark-crashes"
/** Two crashes this close together mean Reload is not fixing it. */
export const LOOP_WITHIN_MS = 2 * 60_000
/** A hung write must not keep Reload from working. */
export const SAVE_WAIT_MS = 3_000

interface Crash {
  at: number
  /** The page load it happened in. The card can render twice for one crash. */
  page: number
}

const isCrash = (c: unknown): c is Crash =>
  isObject(c) && typeof c.at === "number" && typeof c.page === "number"

function read(): Crash[] {
  try {
    const list: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]")
    if (!Array.isArray(list)) return []
    return list.filter(isCrash)
  } catch {
    return []
  }
}

/** Record a crash and say how many there were in the last two minutes. */
export function noteCrash(now = Date.now(), page = performance.timeOrigin): number {
  const recent = read().filter((c) => now - c.at < LOOP_WITHIN_MS)
  if (recent.some((c) => c.page === page)) return recent.length
  recent.push({ at: now, page })
  try {
    sessionStorage.setItem(KEY, JSON.stringify(recent))
  } catch {
    // Without session storage there is no loop count. Reload still works.
  }
  return recent.length
}

/** Write what the close path writes. False when a write failed or ran out of time. */
export async function saveBeforeReload(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), SAVE_WAIT_MS)))
  try {
    // A reload counts as a short stop of the sermon, so it can carry on.
    keepSermonForReload()
    // The close path lets a failed summary write pass, since it says so in the
    // island. A reload would drop that notice, so here it counts.
    const written = Promise.all([saveLatest(), flushSermonSummary()]).then(
      (all) => all.every(Boolean),
      () => false,
    )
    return await Promise.race([written, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Keep a copy of the saved schedule next to it, then empty it. Returns the
 * name the copy was kept under in schedule.json.
 */
export async function emptyScheduleKeepingCopy(now = new Date()): Promise<string> {
  const file = await openStore("schedule.json")
  const items = await file.get<unknown>("items")
  const stamp = now.toISOString().slice(0, 19).replace(/[T:]/g, "-")
  const copy = `items-backup-${stamp}`
  // An empty schedule has nothing to keep, and a second reset must not
  // replace the copy of the real one with it.
  const empty = Array.isArray(items) && items.length === 0
  if (items !== undefined && items !== null && !empty) await file.set(copy, items)
  await file.set("items", [])
  await file.save()
  return copy
}
