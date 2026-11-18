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
  /** Errors stay until the operator dismisses them. Newest first. */
  errors: Notice[]
  /** The latest short notice, or else the newest busy one. */
  notice: Notice | null
  problem: Problem | null
  /** When listening first started, in ms since the epoch. 0 before that. */
  serviceStart: number
  /** What the island's status line tells screen readers. */
  said: string
  /** The latest warning or error, which screen readers hear straight away. */
  alarm: string
}

/** The heard card hides this long after the last thing heard or pressed. */
export const HEARD_MS = 20_000

/** The heard card offers at most this many items. Older ones drop off. */
export const MAX_HEARD = 5

/** Show waits this long after the item on screen changes, so a press meant for the old one can't take the new one. */
export const SETTLE_MS = 400

/** "Not now" keeps an item off the card for this long, even if it is heard again. */
export const NOT_NOW_MS = 60_000

/** How long short notices stay up. Errors and busy notices stay until they are done. */
const NOTICE_MS: Record<"info" | "success" | "warn", number> = {
  info: 4000,
  success: 4000,
  warn: 8000,
}

const EMPTY: IslandState = {
  heard: [],
  page: 0,
  hidesAt: 0,
  errors: [],
  notice: null,
  problem: null,
  serviceStart: 0,
  said: "",
  alarm: "",
}

let state = EMPTY
const listeners = new Set<() => void>()
let heardTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let noticeCount = 0
/** The short notice on screen. A busy one shows again once it is gone. */
let timed: Notice | null = null
/** Busy notices in the order they started. */
let busy: Notice[] = []
/** When the heard item on screen last changed. */
let shownAt = 0
/** Keys the operator said "Not now" to, with when that wears off. */
const notNow = new Map<string, number>()

function onScreen(s: IslandState): string | undefined {
  return s.heard[s.page]?.key
}

function set(patch: Partial<IslandState>) {
  const before = onScreen(state)
  state = { ...state, ...patch }
  if (onScreen(state) !== before) shownAt = Date.now()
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

function heardWord(item: Heard): string {
  return item.maybe ? "Maybe" : "Heard"
}

/** Put the short notice or the newest busy one in the slot. */
function showNotice(patch: Partial<IslandState> = {}) {
  set({ ...patch, notice: timed ?? busy.at(-1) ?? null })
}

/** Take a notice out of every list it is in. */
function forget(id: string) {
  if (timed?.id === id) {
    clearTimeout(noticeTimer)
    timed = null
  }
  busy = busy.filter((n) => n.id !== id)
  return state.errors.filter((n) => n.id !== id)
}

function spoken(n: Notice): string {
  return n.detail ? `${n.title}. ${n.detail}` : n.title
}

export const island = {
  get: (): IslandState => state,

  /**
   * Something was heard. It goes in the queue by batch, newest first. The
   * item already on screen stays there, so a hit that lands just before Show
   * can't swap what goes on air. Only the count goes up.
   */
  hear(item: Heard) {
    const until = notNow.get(item.key)
    if (until !== undefined) {
      if (until > Date.now()) return
      notNow.delete(item.key)
    }
    const shown = onScreen(state)
    const rest = state.heard.filter((h) => h.key !== item.key)
    const at = rest.findIndex((h) => h.seq < item.seq)
    let heard = at === -1 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)]
    if (heard.length > MAX_HEARD) {
      // Drop the oldest, unless it is the one on screen.
      const drop = heard.at(-1)?.key === shown ? heard.length - 2 : heard.length - 1
      heard = heard.filter((_, i) => i !== drop)
    }
    const page = Math.max(
      0,
      heard.findIndex((h) => h.key === shown),
    )
    set({ heard, page, hidesAt: keepHeard(), said: `${heardWord(item)} ${item.title}` })
  },

  /** Move the pager by one. Pressing it counts as attention, so the card stays. */
  turn(delta: 1 | -1) {
    const page = state.page + delta
    const item = state.heard[page]
    if (!item) return
    const said = `${heardWord(item)} ${item.title}, ${page + 1} of ${state.heard.length}`
    set({ page, hidesAt: keepHeard(), said })
  },

  /** "Not now": drop the item on screen, and don't offer it again for a minute. */
  dismissHeard() {
    const key = onScreen(state)
    if (key === undefined) return
    notNow.set(key, Date.now() + NOT_NOW_MS)
    dropCurrent()
  },

  /** Preview the item on screen. Returns false when nothing is heard. */
  previewHeard(): boolean {
    const item = state.heard[state.page]
    if (!item) return false
    dropCurrent()
    item.preview()
    return true
  },

  /**
   * Show the item on screen. Returns false when nothing is heard, or when the
   * item on screen changed too recently for the operator to have seen it.
   */
  showHeard(): boolean {
    const item = state.heard[state.page]
    if (!item || Date.now() - shownAt < SETTLE_MS) return false
    dropCurrent()
    item.show()
    return true
  },

  /**
   * Put up a notice. One with the same id is replaced. Errors pile up until
   * dismissed, busy notices wait under short ones, and a short notice replaces
   * the short one before it.
   */
  notify(notice: Omit<Notice, "id"> & { id?: string }): string {
    const id = notice.id ?? `notice-${++noticeCount}`
    const next: Notice = { ...notice, id }
    let errors = forget(id)
    if (next.tone === "error") {
      // The same error again, a speech provider retrying say, moves up instead of piling on.
      errors = errors.filter((n) => n.title !== next.title || n.detail !== next.detail)
      showNotice({ errors: [next, ...errors], alarm: spoken(next) })
    } else if (next.tone === "busy") {
      busy = [...busy, next]
      showNotice({ errors, said: spoken(next) })
    } else {
      clearTimeout(noticeTimer)
      timed = next
      noticeTimer = setTimeout(() => island.clearNotice(id), NOTICE_MS[next.tone])
      const words = next.tone === "warn" ? { alarm: spoken(next) } : { said: spoken(next) }
      showNotice({ errors, ...words })
    }
    return id
  },

  /** Take a notice down. Ids are unique, so this never clears a newer one. */
  clearNotice(id: string) {
    showNotice({ errors: forget(id) })
  },

  /** Dismiss every error at once. */
  clearErrors() {
    set({ errors: [] })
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
    timed = null
    busy = []
    shownAt = 0
    notNow.clear()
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
