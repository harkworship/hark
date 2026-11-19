import { useSyncExternalStore } from "react"

/**
 * The island at the top of the window: what Hark heard, short notices, the
 * standing mic problem and a lost screen. It is a plain store, so engine code can
 * write to it without React, and each part of the island subscribes only to
 * the slice it shows.
 */

/** A verse or song heard in the sermon, waiting for the operator. */
export interface Heard {
  /** Same key means same item: hearing it again moves it to the front. */
  key: string
  /** Detection batch it came from. Newer batches sort first. */
  seq: number
  kind: "verse" | "song"
  /** "Romans 8:28" or the song title. */
  title: string
  /** Small tag after the title: the translation or the hymn number. */
  tag?: string
  /** The verse text, or a song's title over its first line. */
  text: string
  /** A suggestion Hark is unsure of. The card says "Maybe" instead of "Heard". */
  maybe?: boolean
  /** Put it in Preview. */
  preview: () => void
  /** Put it in Preview and take it live. */
  show: () => void
}

export type NoticeTone = "info" | "success" | "warn" | "error" | "busy"

/** A notice's button. The notice goes when it is pressed. */
export interface NoticeAction {
  label: string
  run: () => void
  /**
   * Selectors for the control that takes focus from the button as it goes,
   * first match wins. Without one, focus would drop to the page, where the
   * next Space is Take.
   */
  focus?: string[]
}

export interface Notice {
  id: string
  tone: NoticeTone
  title: string
  detail?: string
  action?: NoticeAction
  /** How long it stays up, when not the usual time for its tone. */
  ms?: number
}

/** A standing problem that stays until it is fixed, such as a lost mic. */
export interface Problem {
  title: string
  detail: string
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
  notice: Notice | null
  problem: Problem | null
  screenLost: ScreenLost | null
  /** When listening first started, in ms since the epoch. 0 before that. */
  serviceStart: number
}

/** The heard card hides this long after the last thing heard or pressed. */
export const HEARD_MS = 20_000

/** How long each notice stays up. Busy notices stay until they are done. */
const NOTICE_MS: Record<NoticeTone, number> = {
  info: 4000,
  success: 4000,
  warn: 6000,
  error: 10_000,
  busy: 0,
}

const EMPTY: IslandState = {
  heard: [],
  page: 0,
  hidesAt: 0,
  notice: null,
  problem: null,
  screenLost: null,
  serviceStart: 0,
}

let state = EMPTY
const listeners = new Set<() => void>()
let heardTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let noticeCount = 0

function set(patch: Partial<IslandState>) {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

/** Restart the heard card's countdown. */
function keepHeard(): number {
  clearTimeout(heardTimer)
  heardTimer = setTimeout(() => set({ heard: [], page: 0, hidesAt: 0 }), HEARD_MS)
  return Date.now() + HEARD_MS
}

/** Drop the heard item on the current page and keep the rest up. */
function dropCurrent() {
  const heard = state.heard.filter((_, i) => i !== state.page)
  if (heard.length === 0) {
    clearTimeout(heardTimer)
    set({ heard, page: 0, hidesAt: 0 })
    return
  }
  set({ heard, page: Math.min(state.page, heard.length - 1), hidesAt: keepHeard() })
}

export const island = {
  get: (): IslandState => state,

  /** Hear every change, outside React. Returns the unsubscribe. */
  subscribe: (listener: () => void): (() => void) => subscribe(listener),

  /** Something was heard. It goes in the queue by batch, newest first. */
  hear(item: Heard) {
    const rest = state.heard.filter((h) => h.key !== item.key)
    const at = rest.findIndex((h) => h.seq < item.seq)
    const heard = at === -1 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)]
    set({ heard, page: 0, hidesAt: keepHeard() })
  },

  /** Move the pager by one. Pressing it counts as attention, so the card stays. */
  turn(delta: 1 | -1) {
    const page = state.page + delta
    if (page < 0 || page >= state.heard.length) return
    set({ page, hidesAt: keepHeard() })
  },

  /** "Not now": drop the item on screen. */
  dismissHeard() {
    if (state.heard.length > 0) dropCurrent()
  },

  /** Preview the item on screen. Returns false when nothing is heard. */
  previewHeard(): boolean {
    const item = state.heard[state.page]
    if (!item) return false
    dropCurrent()
    item.preview()
    return true
  },

  /** Show the item on screen. Returns false when nothing is heard. */
  showHeard(): boolean {
    const item = state.heard[state.page]
    if (!item) return false
    dropCurrent()
    item.show()
    return true
  },

  /** Put up a notice. One with the same id, or any older one, is replaced. */
  notify(notice: Omit<Notice, "id"> & { id?: string }): string {
    const id = notice.id ?? `notice-${++noticeCount}`
    clearTimeout(noticeTimer)
    const ms = notice.ms ?? NOTICE_MS[notice.tone]
    if (ms > 0) noticeTimer = setTimeout(() => island.clearNotice(id), ms)
    set({ notice: { ...notice, id } })
    return id
  },

  /** Take a notice down, unless a newer one has already replaced it. */
  clearNotice(id: string) {
    if (state.notice?.id !== id) return
    clearTimeout(noticeTimer)
    set({ notice: null })
  },

  setProblem(problem: Omit<Problem, "open"> | null) {
    set({ problem: problem && { ...problem, open: true } })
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

  /** Listening started. The service clock counts from the first time. */
  startService() {
    if (state.serviceStart === 0) set({ serviceStart: Date.now() })
  },

  /** Back to empty, for tests. */
  reset() {
    clearTimeout(heardTimer)
    clearTimeout(noticeTimer)
    state = EMPTY
    for (const l of listeners) l()
  },
}

/** "42:17", or "1:42:17" past the hour. */
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Read one slice of the island. The selector must return a stored value, not a new object. */
export function useIsland<T>(select: (s: IslandState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}
