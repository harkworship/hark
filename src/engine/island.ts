import { useSyncExternalStore } from "react"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"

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
  /** Glacier instead of grey. For the one button the card is asking for. */
  primary?: boolean
}

export interface Notice {
  id: string
  tone: NoticeTone
  title: string
  detail?: string
  action?: NoticeAction
  /** A second button, to the left of `action`, for the other answer to the same question. */
  alt?: NoticeAction
  /** Runs when the operator presses its ×, and not when it times out or is replaced. */
  onDismiss?: () => void
  /** How long it stays up, when not the usual time for its tone. */
  ms?: number
  /** Shown but not read out, because its words are read out on another line. */
  quiet?: boolean
  /**
   * Wait behind a short notice that has a button and show once it goes,
   * instead of replacing it. For offers posted together, so neither is lost.
   */
  wait?: boolean
  /**
   * False for a button that is only good right now, such as going back a desk.
   * It then goes for good when a newer notice replaces it. Save and Undo leave
   * this on, so they come back.
   */
  requeue?: boolean
  /**
   * A bar under the words, for work with a known size. A number from 0 to 1
   * fills it. Null hides it while the size isn't known yet. Only a busy
   * notice shows it.
   */
  progress?: number | null
  /** An error that keeps its words plain and shows only the icon in amber. */
  amberIcon?: boolean
}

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

/**
 * The item on the heard card stays this long after it was heard or last
 * pressed. Then the card moves on to the newest item, or hides.
 */
export const HEARD_MS = 20_000

/** An item the card moves on to gets at least this long, so it can be read and pressed. */
const MIN_SHOWN_MS = 5000

/** The heard card offers at most this many items. Older ones drop off. */
export const MAX_HEARD = 5

/** Show waits this long after the item on screen changes, so a press meant for the old one can't take the new one. */
export const SETTLE_MS = 400

/**
 * A dialog left open longer than this leaves the card's items behind the
 * sermon. When it closes, items heard longer ago than this drop off.
 */
export const STALE_MS = 120_000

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
  screenLost: null,
  serviceStart: 0,
  said: "",
  alarm: "",
  problemSaid: "",
}

let state = EMPTY
const listeners = new Set<() => void>()
/** When listening last stopped, in ms since the epoch. 0 while it runs. */
let serviceStoppedAt = 0
let heardTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let noticeCount = 0
/** The short notice on screen. A busy one shows again once it is gone. */
let timed: Notice | null = null
/** Busy notices in the order they started. */
let busy: Notice[] = []
/** The warning or error whose words are on the alarm line. */
let alarmBy: string | null = null
/** The notice whose words were put on the status line, and those words. */
let saidBy: { id: string; words: string } | null = null
type LiveLine = "said" | "alarm" | "problemSaid"
/** Words waiting to go back on a live line that was cleared to repeat them. */
const again: Partial<Record<LiveLine, ReturnType<typeof setTimeout>>> = {}
/** When the heard item on screen last changed. */
let shownAt = 0
/** Keys the operator said "Not now" to, with when that wears off. */
const notNow = new Map<string, number>()
/** When each heard item was last heard, on the card's clock. */
const heardAt = new Map<string, number>()
/** When each heard item was last heard, on the wall clock, which a dialog doesn't stop. */
const heardWall = new Map<string, number>()
/**
 * The newest batch each key was heard in. Lookups finish out of order, so an
 * older one for the same verse, say in the translation used before a switch,
 * must not replace the newer item, even after that item left the card.
 */
const newestSeq = new Map<string, number>()
/** When the item on screen runs out, on the card's clock. */
let until = 0
/** The card's clock stops while a dialog hides the card. */
let paused = false
let pausedSince = 0
let pausedFor = 0
/** The item on screen when the card was last hidden. */
let pausedOn: Heard | undefined

/** Milliseconds the heard card has been in view. It stands still while paused. */
function clock(): number {
  return (paused ? pausedSince : Date.now()) - pausedFor
}

function onScreen(s: IslandState): string | undefined {
  return s.heard[s.page]?.key
}

/**
 * Whether the card now shows something else. A newer lookup can replace the
 * item on screen under the same key, say in another translation, and that
 * counts as a change too.
 */
function changed(a: Heard | undefined, b: Heard | undefined): boolean {
  return a?.key !== b?.key || a?.title !== b?.title || a?.tag !== b?.tag || a?.text !== b?.text
}

/** Short notices waiting for the one up, which has a button, to go. Oldest first. */
let waiting: Notice[] = []
/** When the short notice up times out, in ms since the epoch. 0 when it stays until cleared. */
let timedEnds = 0

function set(patch: Partial<IslandState>) {
  const before = state.heard[state.page]
  state = { ...state, ...patch }
  if (changed(before, state.heard[state.page])) shownAt = Date.now()
  for (const l of listeners) l()
}

/** Run the timer to the shown item's end. Returns when the card hides, for `hidesAt`. */
function arm(): number {
  clearTimeout(heardTimer)
  const left = until - clock()
  if (!paused) heardTimer = setTimeout(expire, left)
  return Date.now() + left
}

/** The item on screen was just heard or pressed: give it its full time again. */
function keepHeard(): number {
  until = clock() + HEARD_MS
  return arm()
}

/** Keep only these items, and close the card if none are left. */
function keepOnly(heard: Heard[], patch: Partial<IslandState>) {
  for (const key of heardAt.keys()) {
    if (heard.some((h) => h.key === key)) continue
    heardAt.delete(key)
    heardWall.delete(key)
  }
  if (heard.length === 0) {
    clearTimeout(heardTimer)
    // Cleared, so the same words are read out again next time.
    set({ heard, page: 0, hidesAt: 0, said: "" })
    return
  }
  set({ heard, ...patch })
}

/** Whether an item was heard within the last 20 seconds of the card's clock. */
function fresh(item: Heard): boolean {
  return (heardAt.get(item.key) ?? 0) + HEARD_MS > clock()
}

/**
 * Drop the heard item on the current page and keep the rest up. Items heard
 * too long ago go too, so one that aged out behind the item on screen never
 * comes back with new time.
 */
function dropCurrent() {
  const rest = (h: Heard, i: number) => i !== state.page && fresh(h)
  const heard = state.heard.filter(rest)
  if (heard.length === 0) return keepOnly(heard, {})
  const page = Math.min(state.heard.slice(0, state.page).filter(rest).length, heard.length - 1)
  keepOnly(heard, { page, hidesAt: keepHeard(), said: onCard(heard[page]!, page, heard.length) })
}

/**
 * The item on screen ran out. Drop it and anything else heard too long ago,
 * and move to the newest of the rest.
 */
function expire() {
  const now = clock()
  const shown = onScreen(state)
  const heard = state.heard.filter((h) => h.key !== shown && fresh(h))
  if (heard.length === 0) return keepOnly(heard, {})
  until = Math.max((heardAt.get(heard[0]!.key) ?? 0) + HEARD_MS, now + MIN_SHOWN_MS)
  keepOnly(heard, { page: 0, hidesAt: arm(), said: onCard(heard[0]!, 0, heard.length) })
}

function heardWord(item: Heard): string {
  return item.maybe ? "Maybe" : "Heard"
}

/** What a screen reader hears when an item comes onto the card. */
function onCard(item: Heard, page: number, count: number): string {
  const words = `${heardWord(item)} ${item.title}`
  return count > 1 ? `${words}, ${page + 1} of ${count}` : words
}

/**
 * Put the short notice or the newest busy one in the slot. Once the warning
 * or error on the alarm line is gone, the line is cleared, so the same alarm
 * is read out again if it comes back.
 */
function showNotice(patch: Partial<IslandState> = {}) {
  const notice = timed ?? busy.at(-1) ?? null
  const errors = patch.errors ?? state.errors
  const up =
    errors.some((n) => n.id === alarmBy) || (timed?.tone === "warn" && timed.id === alarmBy)
  if (!up) alarmBy = null
  set({ ...patch, notice, ...(!up && { alarm: "" }) })
}

/** Whether the notice still owns the status line. */
const saying = (id: string) => () => saidBy?.id === id

/** Take a notice out of every list it is in. */
function forget(id: string) {
  if (timed?.id === id) {
    clearTimeout(noticeTimer)
    timed = null
  }
  busy = busy.filter((n) => n.id !== id)
  return state.errors.filter((n) => n.id !== id)
}

/** The short notice came down. Show the next one waiting. */
function showWaiting() {
  const next = waiting.shift()
  if (next) island.notify(next)
}

function spoken(n: { title: string; detail?: string }): string {
  return n.detail ? `${n.title}. ${n.detail}` : n.title
}

/**
 * Put words on a live line. Screen readers only read a line when it changes,
 * so words already there are cleared and put back on the next task, as long
 * as `still` says they are wanted and nothing else took the line meanwhile.
 */
function speak(line: LiveLine, words: string, still: () => boolean): Partial<IslandState> {
  clearTimeout(again[line])
  if (state[line] !== words) return { [line]: words }
  again[line] = setTimeout(() => {
    if (state[line] === "" && still()) set({ [line]: words })
  }, 0)
  return { [line]: "" }
}

/**
 * The card is in view again. Drop items heard more than two minutes ago by
 * the wall clock, and restart the time of the item on screen.
 */
function resume(now: number) {
  if (state.heard.length === 0) return
  const heard = state.heard.filter((h) => now - (heardWall.get(h.key) ?? now) <= STALE_MS)
  if (heard.length === state.heard.length) return set({ hidesAt: arm() })
  if (heard.length === 0) return keepOnly(heard, {})
  const at = heard.findIndex((h) => h.key === onScreen(state))
  if (at !== -1) return keepOnly(heard, { page: at, hidesAt: arm() })
  // The item on screen was stale. Move to the newest of the rest.
  until = Math.max((heardAt.get(heard[0]!.key) ?? 0) + HEARD_MS, clock() + MIN_SHOWN_MS)
  keepOnly(heard, { page: 0, hidesAt: arm(), said: onCard(heard[0]!, 0, heard.length) })
}

export const island = {
  get: (): IslandState => state,

  /** Hear every change, outside React. Returns the unsubscribe. */
  subscribe: (listener: () => void): (() => void) => subscribe(listener),

  /**
   * Something was heard. It goes in the queue by batch, newest first. The
   * item already on screen stays there, so a hit that lands just before Show
   * can't swap what goes on air. Only the count goes up, and screen readers
   * hear that it is queued and what Show still takes. The item on screen
   * still runs out on its own time, then the card moves to the newest. A
   * batch older than one this key was already heard in is dropped.
   */
  hear(item: Heard) {
    if (item.seq < (newestSeq.get(item.key) ?? -Infinity)) return
    newestSeq.set(item.key, item.seq)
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
    // A late batch older than everything on a full card drops straight off.
    if (!heard.some((h) => h.key === item.key)) return
    heardAt.set(item.key, clock())
    heardWall.set(item.key, Date.now())
    const page = Math.max(
      0,
      heard.findIndex((h) => h.key === shown),
    )
    const front = heard[page]!
    // A new card, or the item on screen heard again, starts its time over.
    const hidesAt = shown === undefined || shown === item.key ? keepHeard() : arm()
    const said =
      front.key === item.key
        ? onCard(item, page, heard.length)
        : `${heardWord(item)} ${item.title}, queued. Show takes ${front.title}`
    keepOnly(heard, { page, hidesAt, said })
  },

  /**
   * Move the pager by one. Pressing it counts as attention, so the card stays.
   * Items heard too long ago drop off first, so the pager never lands on one.
   */
  turn(delta: 1 | -1) {
    const shown = onScreen(state)
    const heard = state.heard.filter((h) => h.key === shown || fresh(h))
    const at = heard.findIndex((h) => h.key === shown)
    const item = heard[at + delta]
    if (!item) {
      if (heard.length < state.heard.length) keepOnly(heard, { page: at })
      return
    }
    const page = at + delta
    const said = `${heardWord(item)} ${item.title}, ${page + 1} of ${heard.length}`
    keepOnly(heard, { page, hidesAt: keepHeard(), said })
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

  /** Whether the card still shows this item, with the same words and translation. */
  stillShows(item: Heard | undefined): boolean {
    return !changed(item, state.heard[state.page])
  },

  /**
   * Put up a notice. One with the same id is replaced. Errors pile up until
   * dismissed, busy notices wait under short ones, and a short notice replaces
   * the short one before it.
   */
  notify(notice: Omit<Notice, "id"> & { id?: string }): string {
    const id = notice.id ?? `notice-${++noticeCount}`
    const next: Notice = { ...notice, id }
    waiting = waiting.filter((n) => n.id !== id)
    const place = busy.findIndex((n) => n.id === id)
    // An error or work under way doesn't take the short notice's place, so a
    // waiting one does. It goes first, so the new notice's words are read last.
    if (timed?.id === id && (next.tone === "error" || next.tone === "busy")) {
      forget(id)
      showWaiting()
    }
    let errors = forget(id)
    if (next.tone === "error") {
      // The same error again, a speech provider retrying say, moves up instead of piling on.
      errors = errors.filter((n) => n.title !== next.title || n.detail !== next.detail)
      alarmBy = id
      // A retrying error is read once while it is up, not on every retry.
      showNotice({ errors: [next, ...errors], alarm: spoken(next) })
    } else if (next.tone === "busy") {
      // An update of work already running keeps its place in the line.
      busy = place === -1 ? [...busy, next] : [...busy.slice(0, place), next, ...busy.slice(place)]
      // Progress ticks come often and are not read out again.
      if (next.quiet) {
        showNotice({ errors })
        return id
      }
      saidBy = { id, words: spoken(next) }
      showNotice({ errors, ...speak("said", saidBy.words, saying(id)) })
    } else {
      const up = timed
      if (next.wait && up?.action) {
        waiting.push(next)
        return id
      }
      // A notice with a button that a newer one replaces comes back, with the
      // time it had left, so its Save or Undo is not lost. So does a warning
      // that good news covered: "Saved" must not be why nobody saw it. It was
      // read out already, so it comes back quiet.
      const keep = up?.action || (up?.tone === "warn" && next.tone !== "warn")
      if (up && keep && up.requeue !== false && (timedEnds === 0 || timedEnds > Date.now())) {
        waiting.unshift({ ...up, ms: timedEnds === 0 ? 0 : timedEnds - Date.now(), quiet: true })
      }
      clearTimeout(noticeTimer)
      timed = next
      const ms = next.ms ?? NOTICE_MS[next.tone]
      // Zero keeps it up until it is cleared or replaced.
      timedEnds = ms > 0 ? Date.now() + ms : 0
      if (ms > 0) noticeTimer = setTimeout(() => island.clearNotice(id), ms)
      if (next.quiet) {
        showNotice({ errors })
        return id
      }
      if (next.tone === "warn") alarmBy = id
      else saidBy = { id, words: spoken(next) }
      const words =
        next.tone === "warn"
          ? speak("alarm", spoken(next), () => alarmBy === id)
          : speak("said", spoken(next), saying(id))
      showNotice({ errors, ...words })
    }
    return id
  },

  /**
   * Take a notice down. Ids are unique, so this never clears a newer one. Its
   * words leave the status line too, if nothing newer was said since, so the
   * same notice is read out again next time, such as a second "Mic is back".
   * If the short notice came down, the next one waiting shows.
   */
  clearNotice(id: string) {
    waiting = waiting.filter((n) => n.id !== id)
    const wasTimed = timed?.id === id
    const mine = saidBy?.id === id && saidBy.words === state.said
    if (saidBy?.id === id) saidBy = null
    showNotice({ errors: forget(id), ...(mine && { said: "" }) })
    if (wasTimed) showWaiting()
  },

  /** Dismiss every error at once. */
  clearErrors() {
    showNotice({ errors: [] })
  },

  /**
   * Stop or restart the heard card's time. While a dialog covers the island
   * the card can't be seen, so its items must not run out. Items heard more
   * than two minutes ago by the wall clock drop off when it restarts, since
   * the sermon has moved on. An item that came onto the card out of sight is
   * new to the operator when it shows, so Show waits from then.
   */
  pauseHeard(pause: boolean) {
    if (pause === paused) return
    if (pause) {
      pausedSince = Date.now()
      paused = true
      pausedOn = state.heard[state.page]
      clearTimeout(heardTimer)
      return
    }
    const now = Date.now()
    pausedFor += now - pausedSince
    paused = false
    resume(now)
    if (changed(pausedOn, state.heard[state.page])) shownAt = Date.now()
    pausedOn = undefined
  },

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
    if (timed?.tone !== "warn") island.notify({ tone: "success", title: words, quiet: true })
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
    clearTimeout(heardTimer)
    clearTimeout(noticeTimer)
    waiting = []
    timedEnds = 0
    serviceStoppedAt = 0
    clearTimeout(again.said)
    clearTimeout(again.alarm)
    clearTimeout(again.problemSaid)
    timed = null
    busy = []
    alarmBy = null
    saidBy = null
    shownAt = 0
    notNow.clear()
    heardAt.clear()
    heardWall.clear()
    newestSeq.clear()
    until = 0
    paused = false
    pausedSince = 0
    pausedFor = 0
    pausedOn = undefined
    state = EMPTY
    for (const l of listeners) l()
  },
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
