import { useSyncExternalStore } from "react"

/**
 * The island at the top of the window: what Hark heard, short notices and
 * the one standing problem (the mic). It is a plain store, so engine code can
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

export interface Notice {
  id: string
  tone: NoticeTone
  title: string
  detail?: string
  action?: { label: string; run: () => void }
  /** How long it stays up, when not the usual time for its tone. */
  ms?: number
  /**
   * Wait behind a notice that has a button, or an error, and show once it
   * goes, instead of replacing it. For offers posted together, or while a
   * problem is up, so neither is lost.
   */
  wait?: boolean
}

/** A standing problem that stays until it is fixed, such as a lost mic. */
export interface Problem {
  title: string
  detail: string
  action?: { label: string; run: () => void }
  /** False once the operator hides it down to the status row. */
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
  serviceStart: 0,
}

let state = EMPTY
const listeners = new Set<() => void>()
let heardTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
/** When the notice up times out, in ms since the epoch. 0 when it stays until cleared. */
let noticeEnds = 0
let noticeCount = 0
/** Notices waiting for the one up to go, oldest first. */
let waiting: Notice[] = []

/** Put up a notice, or none, with its own full time. */
function showNotice(notice: Notice | null) {
  clearTimeout(noticeTimer)
  const ms = notice ? (notice.ms ?? NOTICE_MS[notice.tone]) : 0
  if (notice && ms > 0) noticeTimer = setTimeout(() => island.clearNotice(notice.id), ms)
  noticeEnds = ms > 0 ? Date.now() + ms : 0
  set({ notice })
}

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

  /**
   * Put up a notice. One with the same id, or any older one, is replaced. A
   * notice that waits goes behind one with a button, or an error, instead.
   * An older notice with a button goes back to the front of the wait with
   * the time it had left, so its Save or Undo comes back.
   */
  notify(notice: Omit<Notice, "id"> & { id?: string }): string {
    const id = notice.id ?? `notice-${++noticeCount}`
    const next = { ...notice, id }
    waiting = waiting.filter((n) => n.id !== id)
    const up = state.notice?.id === id ? null : state.notice
    if (notice.wait && (up?.action || up?.tone === "error")) {
      waiting.push(next)
      return id
    }
    if (up?.action) {
      const left = noticeEnds - Date.now()
      if (noticeEnds === 0) waiting.unshift(up)
      else if (left > 0) waiting.unshift({ ...up, ms: left })
    }
    showNotice(next)
    return id
  },

  /**
   * Take a notice down, or out of the wait, unless a newer one has already
   * replaced it. The next one waiting shows.
   */
  clearNotice(id: string) {
    if (state.notice?.id !== id) {
      waiting = waiting.filter((n) => n.id !== id)
      return
    }
    const [next = null, ...rest] = waiting
    waiting = rest
    showNotice(next)
  },

  setProblem(problem: Omit<Problem, "open"> | null) {
    set({ problem: problem && { ...problem, open: true } })
  },

  /** Hide the problem down to the status row, or open it again. */
  toggleProblem() {
    if (state.problem) set({ problem: { ...state.problem, open: !state.problem.open } })
  },

  /** Listening started. The service clock counts from the first time. */
  startService() {
    if (state.serviceStart === 0) set({ serviceStart: Date.now() })
  },

  /** Back to empty, for tests. */
  reset() {
    clearTimeout(heardTimer)
    clearTimeout(noticeTimer)
    noticeEnds = 0
    waiting = []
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

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Read one slice of the island. The selector must return a stored value, not a new object. */
export function useIsland<T>(select: (s: IslandState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}
