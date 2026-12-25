/** The Writing card, up while the last rewrite is on its way. */
import { notify } from "../notify"
import type { Ended } from "./state"
import { writingId, cancelRetry } from "./cards"
import { offer } from "./save"

/** How long the end of a sermon waits for the last rewrite before it saves a draft. */
export const WRITE_GIVE_UP_MS = 120_000
/** After this long the Writing card says Hark Cloud is slow. */
const WRITE_SLOW_MS = 40_000

/**
 * Show the Writing card for an ended sermon whose last rewrite is out. It says
 * more after 40 seconds, and after 2 minutes the draft is offered anyway.
 */
export function startWriting(e: Ended) {
  if (e.writing.length > 0 || e.gaveUp) return
  notify.busy("Writing the sermon summary", {
    id: writingId(e.generation),
    detail: "Takes about 20 seconds. Nothing else needs doing.",
  })
  e.writing = [
    setTimeout(() => {
      notify.busy("Still writing the sermon summary", {
        id: writingId(e.generation),
        detail: "Hark Cloud is slower than usual. Nothing else needs doing.",
      })
    }, WRITE_SLOW_MS),
    setTimeout(() => {
      e.gaveUp = true
      cancelRetry(e)
      offer(e)
    }, WRITE_GIVE_UP_MS),
  ]
}
