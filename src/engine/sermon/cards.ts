/** The names of Sermon's cards in the island, and taking the Writing card down. */
import { notify } from "../notify"
import type { Ended } from "./state"

export const SIGN_IN_ID = "sermon-sign-in"
export const LONG_ID = "sermon-long"
export const LOW_ID = "sermon-minutes-left"
export const writingId = (generation: number) => `sermon-summary-writing-${generation}`
export const endedId = (generation: number) => `sermon-ended-${generation}`
export const savedId = (generation: number) => `sermon-summary-saved-${generation}`

/** Stop waiting to try the last rewrite again, and the Writing card with it. */
export function cancelRetry(e: Ended) {
  clearTimeout(e.retry ?? undefined)
  e.retry = null
  stopWriting(e)
}

/** Take the Writing card down and stop its waits. */
export function stopWriting(e: Ended) {
  for (const t of e.writing) clearTimeout(t)
  e.writing = []
  notify.clear(writingId(e.generation))
}

export const FAILED_ID = "sermon-summary-failed"

/** How long the save offer, and a failed save with its own Save, stay up. */
export const OFFER_MS = 20_000

export const offerId = (generation: number) => `sermon-summary-ready-${generation}`
export const earlierId = (generation: number) => `earlier-${generation}`
export const notSavedId = (generation: number) => `sermon-summary-not-saved-${generation}`
