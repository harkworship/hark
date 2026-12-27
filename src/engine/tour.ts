import { create } from "zustand"
import { island, useIsland, type IslandState } from "@/engine/island"
import { keepFocus } from "@/engine/key-focus"
import { PIECE_NAME, altKey, type PieceId } from "@/desks/model"
import { setup } from "@/engine/first-launch"
import { keyLabel } from "@/lib/hotkeys-live"
import { settingsButton } from "@/lib/settings-dialog"
import { roomSees, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"

/**
 * The tour: a short walk around the live screen, one card per part. It only
 * runs while nothing is on air and the island has no standing problem, a lost
 * mic or screen. It ends if either changes midway, so it never sits over the
 * dialog the operator opens to fix things. Short warnings and errors don't end
 * it: they show in the island above the veil, and on a slow computer one such
 * as "Some speech wasn't transcribed" can come every minute.
 */
export interface TourStep {
  id: string
  /** The parts to point at, ringed as one. Null sits in the middle of the screen. */
  target: string[] | null
  title: string
  body: string
  /** The keys for this part, a row each, read live so a changed key shows as changed. */
  keys?: () => TourKeys[]
  /** Shown in the middle of the screen when its part isn't there, instead of left out. */
  keep?: boolean
}

export interface TourKeys {
  /** Each key as it is labelled, such as "Ctrl K". */
  keys: string[]
  label: string
}

const piece = (id: PieceId) => `[data-piece="${id}"]`

export const TOUR_STEPS: TourStep[] = [
  {
    id: "schedule",
    target: [piece("schedule")],
    title: PIECE_NAME.schedule,
    body: "Put scripture, songs and slides in the order you will use them.",
    keys: () => [
      {
        keys: [keyLabel("prevItem"), keyLabel("nextItem")],
        label: "Cue the previous or next item",
      },
    ],
  },
  {
    id: "preview",
    target: [piece("preview"), piece("program")],
    title: `${PIECE_NAME.preview} and ${PIECE_NAME.program}`,
    body: "Preview is yours alone. On screen is what the room sees. Nothing moves across until you show it.",
    keys: () => [
      { keys: ["Space"], label: "Show what's in Preview" },
      { keys: [keyLabel("blank")], label: "Blank the screen, and again to bring it back" },
      ...(keyLabel("clear")
        ? [{ keys: [keyLabel("clear")], label: "Clear the words, and again to bring them back" }]
        : []),
    ],
  },
  {
    id: "heard",
    target: [piece("heard")],
    title: PIECE_NAME.heard,
    body: "When Hark hears a verse, a hymn or a song, a card opens in the island at the top, and it lands here too.",
    keys: () => [
      { keys: [keyLabel("showHeard")], label: "Show what Hark just heard" },
      { keys: [keyLabel("showTopHeard")], label: "Show the top of Heard today" },
    ],
  },
  {
    id: "finder",
    target: [piece("search")],
    title: "Find anything",
    body: "Hymns, songs, the Bible, media and slides, each one key away.",
    keys: () => [
      { keys: [keyLabel("findSong")], label: "Hymns and songs" },
      { keys: [keyLabel("openBible")], label: "The Bible" },
      { keys: [keyLabel("openLibrary")], label: "The library" },
    ],
    keep: true,
  },
  {
    id: "slides",
    target: [piece("slides")],
    title: PIECE_NAME.slides,
    body: "The parts of what's in Preview on the left, and of what's on screen on the right.",
    keys: () => [
      { keys: [keyLabel("prevSlide"), keyLabel("nextSlide")], label: "Step through Preview" },
      { keys: [keyLabel("livePrev"), keyLabel("liveNext")], label: "Step through On screen" },
      {
        keys: [keyLabel("firstSlide"), keyLabel("lastSlide")],
        label: "First or last part on screen",
      },
    ],
  },
  {
    id: "keys",
    target: null,
    title: "Every key, any time",
    body: "You can change any key in Settings, under Shortcuts. This tour is in Help if you want it again.",
    keys: () => [
      { keys: [keyLabel("help")], label: "Show every key" },
      { keys: [altKey("1–9").replace("+", " ")], label: "Switch desks" },
      { keys: [keyLabel("editDesk")], label: "Edit the desk" },
    ],
    keep: true,
  },
]

/** A part counts as on screen when it takes up room. Pieces off this desk don't. */
function shown(selector: string): boolean {
  const el = document.querySelector(selector)
  return el !== null && el.getClientRects().length > 0
}

/** A step is on screen when any of its parts is. */
export function stepShown(step: TourStep): boolean {
  return step.target !== null && step.target.some(shown)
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
  return roomSees(useBroadcastStore.getState()) || roomShowsRetained(useOutputStore.getState())
}

/**
 * The island has a problem the operator must fix, a lost mic or screen. The
 * offer, the start and a running tour all ask this.
 */
function standing(s: IslandState): boolean {
  return s.problem !== null || s.screenLost !== null
}

const urgent = () => standing(island.get())

/** Why the tour can't start now, or null when it can. */
export function useTourBlocked(): string | null {
  const onAir = useBroadcastStore(roomSees)
  const retained = useOutputStore(roomShowsRetained)
  const busy = useIsland(standing)
  if (onAir || retained) return "The tour can start once nothing is on air."
  if (busy) return "The tour can start once the problem on the island is fixed."
  return null
}

let returnTo: HTMLElement | null = null
let stopWatching: (() => void) | null = null
let releaseArrows: (() => void) | null = null

/** How long after an automatic end a fresh arrow press is still taken as a tour key. */
export const ARROW_HOLD_MS = 1000

/**
 * The tour ended under the operator, who may be holding → for Next or about
 * to press it. The arrows step Preview and, if bound there, On screen, so for
 * a moment they do nothing: a held key until it's let go, and a fresh press
 * for ARROW_HOLD_MS.
 */
function holdArrows(): void {
  releaseArrows?.()
  const until = Date.now() + ARROW_HOLD_MS
  const swallow = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return
    if (!e.repeat && Date.now() > until) {
      release()
      return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const release = () => {
    window.removeEventListener("keydown", swallow, true)
    releaseArrows = null
  }
  window.addEventListener("keydown", swallow, true)
  releaseArrows = release
}

/** Ended because something went on air or a problem came up, see `end`. */
function endItself(): void {
  if (!useTour.getState().steps) return
  tour.end(true)
  holdArrows()
}

export const tour = {
  /**
   * Start from the first step. Refuses while something is on air or the
   * island has a standing problem, since the operator needs the whole screen then.
   * Focus goes back to `from`, or to what had it, when the tour ends. Setup's
   * mic list closes, so its mic check doesn't keep capturing under the tour.
   */
  start(from?: HTMLElement | null): boolean {
    if (roomBusy() || urgent()) return false
    const steps = TOUR_STEPS.filter((s) => s.keep || stepShown(s))
    if (steps.length === 0) return false
    const active = document.activeElement
    returnTo = from ?? (active instanceof HTMLElement && active !== document.body ? active : null)
    stopWatching?.()
    releaseArrows?.()
    // Ended from here, the operator didn't end it and may be pressing Space
    // or → for Next right now, so those keys must not reach the desk.
    const offAir = useBroadcastStore.subscribe(() => {
      if (roomBusy()) endItself()
    })
    const offRoom = useOutputStore.subscribe(() => {
      if (roomBusy()) endItself()
    })
    const offIsland = island.subscribe(() => {
      if (urgent()) endItself()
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
    if (at >= steps.length - 1) tour.end(byKey)
    else useTour.setState({ at: at + 1 })
  },

  back() {
    const { steps, at } = useTour.getState()
    if (steps && at > 0) useTour.setState({ at: at - 1 })
  },

  /**
   * Finish or skip. Either way focus goes back where it was. Ended from the
   * keyboard, that control keeps Space and Enter, so the next key presses it
   * rather than Take. Ended by a click, it follows the click rule in keymap.ts.
   * Ended because something went on air or a problem came up, it goes back as
   * the keyboard does, however the tour was run.
   */
  end(byKey = false) {
    if (!useTour.getState().steps) return
    stopWatching?.()
    stopWatching = null
    useTour.setState({ steps: null, at: 0 })
    const el = returnTo
    returnTo = null
    const to = el?.isConnected ? el : settingsButton()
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

/**
 * The one box a step's ring goes round. Parts side by side, as on the
 * standard desk, are ringed together. On a desk that puts them far apart one
 * ring would take in half the window, so it goes round the first part alone.
 */
export function ringBox(parts: Box[]): Box | null {
  if (parts.length === 0) return null
  const left = Math.min(...parts.map((r) => r.left))
  const top = Math.min(...parts.map((r) => r.top))
  const right = Math.max(...parts.map((r) => r.left + r.width))
  const bottom = Math.max(...parts.map((r) => r.top + r.height))
  const union = { left, top, width: right - left, height: bottom - top }
  const covered = parts.reduce((sum, r) => sum + r.width * r.height, 0)
  return union.width * union.height > covered * 1.25 ? parts[0]! : union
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

/** The window, and how far down the top bar reaches. Cards stay under it, clear of the island. */
export interface View {
  width: number
  height: number
  top?: number
}

/**
 * Where the card goes beside its part. Short parts like the top bar and its
 * buttons get it below. Tall pieces get it to the side, near their top, so
 * it points at the heading.
 */
export function placeCard(
  target: Box | null,
  card: { width: number; height: number },
  view: View,
): Placement {
  const ceiling = Math.max(MARGIN, view.top ?? 0)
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
    const top = clamp(at - 40, ceiling, view.height - card.height - MARGIN)
    return { left, top, side, arrow: clamp(at - top, 24, card.height - 24) }
  }
  const across = (side: "below" | "above"): Placement | null => {
    const top = side === "below" ? bottom + GAP : target.top - GAP - card.height
    if (top < ceiling || top + card.height > view.height - MARGIN) return null
    const at = target.left + target.width / 2
    const left = clamp(at - card.width / 2, MARGIN, view.width - card.width - MARGIN)
    return { left, top, side, arrow: clamp(at - left, 24, card.width - 24) }
  }

  const order = tall
    ? [beside("left"), beside("right"), across("below"), across("above")]
    : [across("below"), across("above"), beside("left"), beside("right")]
  return order.find((p) => p !== null) ?? nearly(target, card, view, ceiling) ?? middle
}

/** How far a card may cover the edge of its part when no side has room. */
const OVERLAP = 48

/**
 * No side has room, as with a wide part on a short screen. Below or above,
 * pushed in from the window's edge, if that only covers a strip of the part's
 * edge. Failing that, below over the part's lower half, which keeps its
 * heading and first lines in view. The middle of the screen would cover both.
 */
function nearly(
  target: Box,
  card: { width: number; height: number },
  view: View,
  ceiling: number,
): Placement | null {
  const bottom = target.top + target.height
  const below = view.height - MARGIN - card.height
  const above = ceiling
  const at = target.left + target.width / 2
  const left = clamp(at - card.width / 2, MARGIN, view.width - card.width - MARGIN)
  const arrow = clamp(at - left, 24, card.width - 24)
  const under = bottom - below
  const over = above + card.height - target.top
  if (under <= OVERLAP && under <= over) return { left, top: below, side: "below", arrow }
  if (over <= OVERLAP) return { left, top: above, side: "above", arrow }
  if (under <= target.height / 2) return { left, top: below, side: "below", arrow }
  return null
}
