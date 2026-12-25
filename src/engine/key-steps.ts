/**
 * The keys that step through parts and items, on a computer that is slower
 * than the operator's fingers. A step redraws the window, and the webview
 * holds every press made meanwhile and hands them over late. Drawn one by one
 * they would keep the room walking through old parts long after the last
 * press, so presses that piled up are counted and made together.
 */
import type { ActionId } from "@/lib/hotkeys"
import { actionFor } from "@/lib/hotkeys-live"
import { waited } from "@/lib/pressed-at"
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
/**
 * A press this late has a queue behind it. WebKit hands over one key event for
 * each frame it draws, and frames are slow while a part changes: a step for
 * every press would keep them slow, and the queue would only grow.
 */
const BEHIND_MS = 300
/** So the next press can be this many frames away: the key up, the key down, and one to spare. */
const PILE_FRAMES = 3
/** The room moves on at least this often, however many presses keep coming. */
const PILE_MOST_MS = 800
/** Where the window isn't being drawn, a held key goes on after this. */
const DRAW_WAIT_MS = 500

let pile: (() => void)[] = []
/** When the first press in the pile got here, and whether a queue is behind it. */
let pileStarted = 0
let behind = false
/** Calls off the wait for more presses. */
let gathering: (() => void) | null = null
/** Calls off the wait for the last step to be drawn. Null once it has been. */
let drawing: (() => void) | null = null

/** Runs `then` once the window has been drawn this often, or after `most` milliseconds. */
function onceDrawn(frames: number, most: number, then: () => void): () => void {
  let left = frames
  let frame = requestAnimationFrame(drawn)
  let timer = setTimeout(then, most)
  function drawn() {
    left--
    if (left > 0) {
      frame = requestAnimationFrame(drawn)
      return
    }
    // A frame runs just before the window is drawn, and its timer just after.
    clearTimeout(timer)
    timer = setTimeout(then)
  }
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}

function untilDrawn() {
  drawing?.()
  drawing = onceDrawn(1, DRAW_WAIT_MS, () => {
    drawing?.()
    drawing = null
  })
}

/** Keep a late press until those behind it are here too. */
function pileUp(step: () => void, late: number) {
  const now = performance.now()
  if (pile.length === 0) pileStarted = now
  pile.push(step)
  if (late > BEHIND_MS) behind = true
  gathering?.()
  const left = pileStarted + PILE_MOST_MS - now
  // Timers wait behind keys and drawing in WebKit, so look at the clock here too.
  if (left <= 0) countPile()
  else if (behind) gathering = onceDrawn(PILE_FRAMES, left, countPile)
  else {
    const timer = setTimeout(countPile, PILE_GAP_MS)
    gathering = () => clearTimeout(timer)
  }
}

/** Make the steps that piled up now, before anything that depends on them. */
function countPile() {
  gathering?.()
  gathering = null
  behind = false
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
  const late = waited(e)
  // A held key steps as fast as Hark draws and no faster, and never for a
  // repeat that waited in a queue, so letting go stops it.
  if (e.repeat && (drawing || pile.length > 0 || late > LATE_MS)) return true
  if (late > LATE_MS) {
    pileUp(step, late)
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
    gathering?.()
    gathering = null
    behind = false
    pile = []
    drawing?.()
    drawing = null
  }
}
