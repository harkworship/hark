import { useSyncExternalStore } from "react"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import {
  dismissHeard,
  hear,
  pauseHeard,
  previewHeard,
  resetHeard,
  showHeard,
  stillShows,
  turn,
} from "./island/heard"
import { clearErrors, clearNotice, notify, resetNotices } from "./island/notices"
import {
  resetState,
  set,
  speak,
  spoken,
  state,
  subscribe,
  type IslandState,
  type LostScreen,
  type Problem,
} from "./island/state"

export { HEARD_MS, MAX_HEARD, NOT_NOW_MS, SETTLE_MS, STALE_MS, type Heard } from "./island/heard"
export type { Notice, NoticeAction, NoticeTone } from "./island/notices"
export type { IslandState, LostScreen, LostWhy } from "./island/state"

/**
 * The island at the top of the window: what Hark heard, short notices, the
 * standing mic problem and a lost screen. It is a plain store, so engine code can
 * write to it without React, and each part of the island subscribes only to
 * the slice it shows. The notices and the heard items live in `island/`.
 */

/** When listening last stopped, in ms since the epoch. 0 while it runs. */
let serviceStoppedAt = 0

export const island = {
  get: (): IslandState => state,

  /** Hear every change, outside React. Returns the unsubscribe. */
  subscribe: (listener: () => void): (() => void) => subscribe(listener),

  hear,
  turn,
  dismissHeard,
  previewHeard,
  showHeard,
  stillShows,
  pauseHeard,

  notify,
  clearNotice,
  clearErrors,

  /**
   * A problem is read out on its own alert line, which a dialog doesn't hide.
   * Null takes it down quietly, as when listening stops.
   */
  setProblem(problem: Omit<Problem, "open"> | null) {
    if (!problem) return set({ problem: null, problemSaid: "" })
    const open = { ...problem, open: true }
    set({ problem: open, ...speak("problemSaid", spoken(problem), () => state.problem === open) })
  },

  /**
   * The problem is fixed. A short notice shows `words`, and the problem's line
   * reads them. A warning on show stays up, with its alert, and the problem's
   * line alone says it.
   */
  fixProblem(words: string) {
    if (state.notice?.tone !== "warn") notify({ tone: "success", title: words, quiet: true })
    set({ problem: null, ...speak("problemSaid", words, () => state.problem === null) })
  },

  /** Hide the problem down to the status row, or open it again. */
  toggleProblem() {
    if (state.problem) set({ problem: { ...state.problem, open: !state.problem.open } })
  },

  /** The screens whose display went away, or none once they are back or closed. */
  setScreenLost(screens: LostScreen[] | null) {
    const was = state.screenLost
    if (!screens?.length) {
      if (was) set({ screenLost: null })
      return
    }
    // The watch reports the same losses every few seconds. Leave them as they
    // are, so nothing re-renders and the operator's choice to hide them stays.
    // What was on screen can arrive late, after a reload, so it counts.
    const key = (x: LostScreen) => `${x.screen} ${x.name} ${x.why} ${x.kept} ${x.onScreen}`
    const before = new Set(was?.screens.map(key))
    if (before.size === screens.length && screens.every((x) => before.has(key(x)))) return
    // Only a screen fixed or closed keeps Hide details. Anything new opens the card.
    const fresh = screens.some((x) => !before.has(key(x)))
    set({ screenLost: { screens, open: fresh || !was ? true : was.open } })
  },

  /** Hide the lost screen's details down to the status row, or open them again. */
  toggleScreenLost() {
    if (state.screenLost) set({ screenLost: { ...state.screenLost, open: !state.screenLost.open } })
  },

  /**
   * Listening started. The service clock counts from the first time, unless
   * listening was off for longer than a sermon waits to resume. That is the
   * next service. The wall clock measures the gap, so sleep counts.
   */
  startService() {
    const now = Date.now()
    const gone = serviceStoppedAt !== 0 && now - serviceStoppedAt > RESUME_WITHIN_MS
    serviceStoppedAt = 0
    if (state.serviceStart === 0 || gone) set({ serviceStart: now })
  },

  /** Listening stopped. Only the first stop of a gap counts. */
  stopService() {
    if (state.serviceStart !== 0 && serviceStoppedAt === 0) serviceStoppedAt = Date.now()
  },

  /** Back to empty, for tests. */
  reset() {
    serviceStoppedAt = 0
    resetHeard()
    resetNotices()
    resetState()
  },
}

/** Read one slice of the island. The selector must return a stored value, not a new object. */
export function useIsland<T>(select: (s: IslandState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}
