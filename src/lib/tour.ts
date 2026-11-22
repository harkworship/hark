import { create } from "zustand"
import { island, useIsland } from "@/engine/island"
import { keepFocus } from "@/engine/keymap"
import { PIECE_NAME } from "@/desks/model"
import { setup } from "@/lib/first-launch"
import { keyLabel } from "@/lib/hotkeys-live"
import { isOnAir, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"

/**
 * The tour: a short walk around the live screen, one card per part. It only
 * runs while nothing is on air and the island has nothing urgent, such as a
 * lost mic or screen. It ends if either changes midway, so it never sits over
 * the dialog the operator opens to fix things.
 */
export interface TourStep {
  id: string
  /** The part to point at. A step whose part isn't on screen is left out. */
  target: string
  title: string
  /** A function when the text names a key the operator can change. */
  body: string | (() => string)
  /** Shown in the middle of the screen when its part isn't there, instead of left out. */
  keep?: boolean
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "top-bar",
    target: '[data-slot="top-bar"]',
    title: "The top bar",
    body: "It stays put on every desk. Blank screen clears every screen at once, and Screens picks where things show.",
  },
  {
    id: "island",
    target: '[data-slot="island"]',
    title: "The island",
    body: "It says whether Hark is listening and what the room sees. When something needs you, like a lost mic or screen, it opens here.",
  },
  {
    id: "desks",
    target: "[data-desk-button]",
    title: "Desks",
    body: "A desk is a layout you make for part of the service. Switch between them here or with Alt+1 to Alt+9.",
  },
  {
    id: "schedule",
    target: '[data-piece="schedule"]',
    title: PIECE_NAME.schedule,
    body: "Put scripture, songs and slides in the order you will use them.",
  },
  {
    id: "preview",
    target: '[data-piece="preview"]',
    title: PIECE_NAME.preview,
    body: "Check what comes next. Only you see it until you show it.",
  },
  {
    id: "program",
    target: '[data-piece="program"]',
    title: PIECE_NAME.program,
    body: "This is what the room sees right now.",
  },
  {
    id: "slides",
    target: '[data-piece="slides"]',
    title: PIECE_NAME.slides,
    body: () =>
      `The parts of what is in Preview on the left, and of what is on screen on the right. ${keyLabel("prevSlide")} and ${keyLabel("nextSlide")} step Preview, ${keyLabel("livePrev")} and ${keyLabel("liveNext")} step the screen.`,
  },
  {
    id: "heard",
    target: '[data-piece="heard"]',
    title: PIECE_NAME.heard,
    body: "Verses Hark hears appear here. Press Present on a verse to put it straight on the room screen.",
  },
  {
    id: "finder",
    target: '[data-piece="search"]',
    title: "Find anything",
    body: () =>
      `Press ${keyLabel("findSong")} from anywhere to find a hymn or song, or ${keyLabel("openBible")} for the Bible. The search field on the desk finds media and slides too.`,
    keep: true,
  },
  {
    id: "summary",
    target: '[data-piece="summary"]',
    title: PIECE_NAME.summary,
    body: "With Sermon on, Hark writes the main points as the preacher speaks. Reword or drop a point, save the summary, or send the points to Preview.",
  },
  {
    id: "timer",
    target: '[data-piece="timer"]',
    title: PIECE_NAME.timer,
    body: "It counts up from when Sermon starts listening and turns amber as the target you set comes near.",
  },
  {
    id: "settings",
    target: '[data-tour="settings"]',
    title: "Settings",
    body: "The mic, speech and keys live here. Help has the shortcuts and this tour again.",
  },
]

/** A part counts as on screen when it takes up room. Pieces off this desk don't. */
function shown(selector: string): boolean {
  const el = document.querySelector(selector)
  return el !== null && el.getClientRects().length > 0
}

interface TourState {
  /** The steps for this run, or null when the tour isn't running. */
  steps: TourStep[] | null
  at: number
}

export const useTour = create<TourState>(() => ({ steps: null, at: 0 }))

/**
 * Something is on the room screen. Program here may be empty after the control
 * window reloads while the room screen still shows what the backend kept, so
 * that counts too.
 */
function roomBusy(): boolean {
  return isOnAir(useBroadcastStore.getState()) || roomShowsRetained(useOutputStore.getState())
}

/** The island shows a lost mic or screen, which the operator must see to. */
function urgent(): boolean {
  const s = island.get()
  return s.problem !== null || s.screenLost !== null
}

/** Why the tour can't start now, or null when it can. */
export function useTourBlocked(): string | null {
  const onAir = useBroadcastStore(isOnAir)
  const retained = useOutputStore(roomShowsRetained)
  const busy = useIsland((s) => s.problem !== null || s.screenLost !== null)
  if (onAir || retained) return "The tour can start once nothing is on air."
  if (busy) return "The tour can start once the warning on the island is dealt with."
  return null
}

let returnTo: HTMLElement | null = null
let stopWatching: (() => void) | null = null
/** The tour was started or stepped from the keyboard, so its end hands keys back too. */
let byKeyboard = false

export const tour = {
  /**
   * Start from the first step. Refuses while something is on air or the
   * island has a warning, since the operator needs the whole screen then.
   * Focus goes back to `from`, or to what had it, when the tour ends. Setup's
   * mic list closes, so its mic check doesn't keep capturing under the tour.
   * `byKey`: started from the keyboard, see `end`.
   */
  start(from?: HTMLElement | null, byKey = false): boolean {
    if (roomBusy() || urgent()) return false
    const steps = TOUR_STEPS.filter((s) => s.keep || shown(s.target))
    if (steps.length === 0) return false
    const active = document.activeElement
    returnTo = from ?? (active instanceof HTMLElement && active !== document.body ? active : null)
    byKeyboard = byKey
    stopWatching?.()
    // Ended from here, focus goes back the way the operator was working.
    const offAir = useBroadcastStore.subscribe(() => {
      if (roomBusy()) tour.end(byKeyboard)
    })
    const offRoom = useOutputStore.subscribe(() => {
      if (roomBusy()) tour.end(byKeyboard)
    })
    const offIsland = island.subscribe(() => {
      if (urgent()) tour.end(byKeyboard)
    })
    stopWatching = () => {
      offAir()
      offRoom()
      offIsland()
    }
    setup.leaveMic()
    useTour.setState({ steps, at: 0 })
    return true
  },

  /** `byKey`: pressed from the keyboard, see `end`. */
  next(byKey = false) {
    const { steps, at } = useTour.getState()
    if (!steps) return
    if (byKey) byKeyboard = true
    if (at >= steps.length - 1) tour.end(byKey)
    else useTour.setState({ at: at + 1 })
  },

  back(byKey = false) {
    const { steps, at } = useTour.getState()
    if (steps && byKey) byKeyboard = true
    if (steps && at > 0) useTour.setState({ at: at - 1 })
  },

  /**
   * Finish or skip. Either way focus goes back where it was. Ended from the
   * keyboard, that control keeps Space and Enter, so the next key presses it
   * rather than Take. Ended by a click, it follows the click rule in keymap.ts.
   * Ended because something went on air or the island warned, it goes back
   * as the keyboard does if the tour was started or stepped from the keyboard.
   */
  end(byKey = false) {
    if (!useTour.getState().steps) return
    stopWatching?.()
    stopWatching = null
    useTour.setState({ steps: null, at: 0 })
    byKeyboard = false
    const el = returnTo
    returnTo = null
    const to = el?.isConnected ? el : document.querySelector<HTMLElement>('[data-tour="settings"]')
    if (!to) return
    if (byKey) keepFocus(to, true)
    else to.focus()
  },
}

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface Placement {
  left: number
  top: number
  /** Which side of the part the card sits on, or null in the middle of the screen. */
  side: "left" | "right" | "below" | "above" | null
  /** How far along the card's edge the arrow points from. */
  arrow: number
}

const GAP = 18
const MARGIN = 16

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(n, Math.max(lo, hi)))
}

/**
 * Where the card goes beside its part. Short parts like the top bar and its
 * buttons get it below. Tall pieces get it to the side, near their top, so
 * it points at the heading.
 */
export function placeCard(
  target: Box | null,
  card: { width: number; height: number },
  view: { width: number; height: number },
): Placement {
  const middle = {
    left: (view.width - card.width) / 2,
    top: (view.height - card.height) / 2,
    side: null,
    arrow: 0,
  }
  if (!target) return middle
  const right = target.left + target.width
  const bottom = target.top + target.height
  const tall = target.height > 120

  const beside = (side: "left" | "right"): Placement | null => {
    const left = side === "left" ? target.left - GAP - card.width : right + GAP
    if (left < MARGIN || left + card.width > view.width - MARGIN) return null
    const at = target.height > card.height + 48 ? target.top + 56 : target.top + target.height / 2
    const top = clamp(at - 40, MARGIN, view.height - card.height - MARGIN)
    return { left, top, side, arrow: clamp(at - top, 24, card.height - 24) }
  }
  const across = (side: "below" | "above"): Placement | null => {
    const top = side === "below" ? bottom + GAP : target.top - GAP - card.height
    if (top < MARGIN || top + card.height > view.height - MARGIN) return null
    const at = target.left + target.width / 2
    const left = clamp(at - card.width / 2, MARGIN, view.width - card.width - MARGIN)
    return { left, top, side, arrow: clamp(at - left, 24, card.width - 24) }
  }

  const order = tall
    ? [beside("left"), beside("right"), across("below"), across("above")]
    : [across("below"), across("above"), beside("left"), beside("right")]
  return order.find((p) => p !== null) ?? middle
}
