/** The island's notices: errors, work under way, and short notices that take turns. */
import { set, speak, spoken, state, type IslandState } from "./state"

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

/** How long short notices stay up. Errors and busy notices stay until they are done. */
const NOTICE_MS: Record<"info" | "success" | "warn", number> = {
  info: 4000,
  success: 4000,
  warn: 8000,
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined
let noticeCount = 0
/** The short notice on screen. A busy one shows again once it is gone. */
let timed: Notice | null = null
/** When the short notice up times out, in ms since the epoch. 0 when it stays until cleared. */
let timedEnds = 0
/** Short notices waiting for the one up, which has a button, to go. Oldest first. */
let waiting: Notice[] = []
/** Busy notices in the order they started. */
let busy: Notice[] = []
/** The warning or error whose words are on the alarm line. */
let alarmBy: string | null = null
/** The notice whose words were put on the status line, and those words. */
let saidBy: { id: string; words: string } | null = null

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
  if (next) notify(next)
}

/**
 * Put up a notice. One with the same id is replaced. Errors pile up until
 * dismissed, busy notices wait under short ones, and a short notice replaces
 * the short one before it.
 */
export function notify(notice: Omit<Notice, "id"> & { id?: string }): string {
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
    if (ms > 0) noticeTimer = setTimeout(() => clearNotice(id), ms)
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
}

/**
 * Take a notice down. Ids are unique, so this never clears a newer one. Its
 * words leave the status line too, if nothing newer was said since, so the
 * same notice is read out again next time, such as a second "Mic is back".
 * If the short notice came down, the next one waiting shows.
 */
export function clearNotice(id: string) {
  waiting = waiting.filter((n) => n.id !== id)
  const wasTimed = timed?.id === id
  const mine = saidBy?.id === id && saidBy.words === state.said
  if (saidBy?.id === id) saidBy = null
  showNotice({ errors: forget(id), ...(mine && { said: "" }) })
  if (wasTimed) showWaiting()
}

/** Dismiss every error at once. */
export function clearErrors() {
  showNotice({ errors: [] })
}

export function resetNotices() {
  clearTimeout(noticeTimer)
  timed = null
  timedEnds = 0
  waiting = []
  busy = []
  alarmBy = null
  saidBy = null
}
