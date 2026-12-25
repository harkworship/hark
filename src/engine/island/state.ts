/** What the island holds, kept as one plain store that every part of it writes to. */
import type { Heard } from "./heard"
import type { Notice } from "./notices"

/** A standing problem that stays until it is fixed, such as a lost mic. */
export interface Problem {
  title: string
  detail: string
  /** What the status row says while the problem is hidden, such as "Mic disconnected". */
  label: string
  action?: { label: string; run: () => void }
  /** False once the operator hides it down to the status row. */
  open: boolean
}

/**
 * Why a screen is in trouble: its display is gone, one of two look-alike
 * displays went and Hark can't tell which, or the display is back but Hark
 * couldn't confirm the window landed on it.
 */
export type LostWhy = "missing" | "unsure" | "unconfirmed"

/** A screen window whose display went away while it was showing. */
export interface LostScreen {
  screen: "live" | "stage"
  /** The display's name as the Screens dialog lists it. */
  name: string
  /**
   * What On screen held when Hark noticed the loss, if anything. Hark can't
   * tell what the display itself shows.
   */
  onScreen: string | null
  /**
   * `onScreen` is the frame the room kept from before Hark loaded, which is
   * up on the room screen. Otherwise it is the last frame Hark sent.
   */
  kept: boolean
  why: LostWhy
}

/** The screens in trouble, room first, and whether the card is open. */
export interface ScreenLost {
  screens: LostScreen[]
  /** False once the operator hides the details down to the status row. */
  open: boolean
}

export interface IslandState {
  /** Newest first. */
  heard: Heard[]
  /** Which heard item the pager shows. */
  page: number
  /** When the heard card hides, in ms since the epoch. 0 when it is hidden. */
  hidesAt: number
  /** Errors stay until the operator dismisses them. Newest first. */
  errors: Notice[]
  /** The latest short notice, or else the newest busy one. */
  notice: Notice | null
  problem: Problem | null
  screenLost: ScreenLost | null
  /** When listening first started, in ms since the epoch. 0 before that. */
  serviceStart: number
  /** What the island's status line tells screen readers. */
  said: string
  /** The latest warning or error, which screen readers hear straight away. */
  alarm: string
  /**
   * The standing problem and its fix, such as a lost mic and "Mic is back".
   * Only `setProblem` and `fixProblem` write this line, so a notice in the
   * same turn can't clear it.
   */
  problemSaid: string
}

const EMPTY: IslandState = {
  heard: [],
  page: 0,
  hidesAt: 0,
  errors: [],
  notice: null,
  problem: null,
  screenLost: null,
  serviceStart: 0,
  said: "",
  alarm: "",
  problemSaid: "",
}

export let state = EMPTY
const listeners = new Set<() => void>()
type LiveLine = "said" | "alarm" | "problemSaid"
/** Words waiting to go back on a live line that was cleared to repeat them. */
const again: Partial<Record<LiveLine, ReturnType<typeof setTimeout>>> = {}

export function set(patch: Partial<IslandState>) {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function spoken(n: { title: string; detail?: string }): string {
  return n.detail ? `${n.title}. ${n.detail}` : n.title
}

/**
 * Put words on a live line. Screen readers only read a line when it changes,
 * so words already there are cleared and put back on the next task, as long
 * as `still` says they are wanted and nothing else took the line meanwhile.
 */
export function speak(line: LiveLine, words: string, still: () => boolean): Partial<IslandState> {
  clearTimeout(again[line])
  if (state[line] !== words) return { [line]: words }
  again[line] = setTimeout(() => {
    if (state[line] === "" && still()) set({ [line]: words })
  }, 0)
  return { [line]: "" }
}

export function resetState() {
  clearTimeout(again.said)
  clearTimeout(again.alarm)
  clearTimeout(again.problemSaid)
  set(EMPTY)
}
