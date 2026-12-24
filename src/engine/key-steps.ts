/**
 * The keys that step through parts and items, on a computer that is slower
 * than the operator's fingers. A step redraws the window, and the webview
 * holds every press made meanwhile and hands them over late. Drawn one by one
 * they would keep the room walking through old parts long after the last
 * press, so presses that piled up are counted and made together.
 */
import type { ActionId } from "@/lib/hotkeys"
import { actionFor } from "@/lib/hotkeys-live"
import { sendTogether } from "@/stores/broadcast/output"
import { scheduleActions } from "@/stores/schedule-store"

const STEPS: Partial<Record<ActionId, () => void>> = {
  nextSlide: () => scheduleActions.previewAdvance(1),
  prevSlide: () => scheduleActions.previewAdvance(-1),
  nextItem: () => scheduleActions.nextItem(),
  prevItem: () => scheduleActions.prevItem(),
  firstSlide: () => scheduleActions.firstSlide(),
  lastSlide: () => scheduleActions.lastSlide(),
  liveNext: () => scheduleActions.liveAdvance(1),
  livePrev: () => scheduleActions.liveAdvance(-1),
}

/** A press handed over this long after it was made has others waiting behind it. */
const LATE_MS = 100
/** Presses that piled up come within a few milliseconds of each other. */
const PILE_GAP_MS = 30
/** Where the window isn't being drawn, a held key goes on after this. */
const DRAW_WAIT_MS = 500

let pile: (() => void)[] = []
let pileTimer: ReturnType<typeof setTimeout> | undefined
/** Calls off the wait for the last step to be drawn. Null once it has been. */
let drawing: (() => void) | null = null

function untilDrawn() {
  drawing?.()
  // The frame runs just before the window is drawn, and its timer just after.
  const frame = requestAnimationFrame(() => setTimeout(done))
  const timer = setTimeout(done, DRAW_WAIT_MS)
  function done() {
    if (drawing === stop) drawing = null
    stop()
  }
  function stop() {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
  drawing = stop
}

/** Make the steps that piled up now, before anything that depends on them. */
function countPile() {
  clearTimeout(pileTimer)
  if (pile.length === 0) return
  const steps = pile
  pile = []
  untilDrawn()
  sendTogether(() => steps.forEach((step) => step()))
}

/** Step, if that is what the key is for. False when it does something else. */
export function stepOnKey(action: ActionId, e: KeyboardEvent): boolean {
  const step = STEPS[action]
  if (!step) return false
  e.preventDefault()
  // A held key steps as fast as Hark draws and no faster, so letting go stops it.
  if (e.repeat && (drawing || pile.length > 0)) return true
  if (!e.repeat && performance.now() - e.timeStamp > LATE_MS) {
    pile.push(step)
    clearTimeout(pileTimer)
    pileTimer = setTimeout(countPile, PILE_GAP_MS)
    return true
  }
  countPile()
  untilDrawn()
  step()
  return true
}

/** Any other key, and any click, acts on the part the steps before it reached. */
export function startKeySteps(): () => void {
  const onKey = (e: KeyboardEvent) => {
    const action = actionFor(e)
    if (!action || !STEPS[action]) countPile()
  }
  window.addEventListener("keydown", onKey, true)
  window.addEventListener("pointerdown", countPile, true)
  return () => {
    window.removeEventListener("keydown", onKey, true)
    window.removeEventListener("pointerdown", countPile, true)
    clearTimeout(pileTimer)
    pile = []
    drawing?.()
    drawing = null
  }
}
