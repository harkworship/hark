/** The heard card: what Hark heard in the sermon, how long each item stays, and its keys. */
import { pressedAt } from "@/lib/pressed-at"
import { set, state, type IslandState } from "./state"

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

let heardTimer: ReturnType<typeof setTimeout> | undefined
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

/** Change what the card shows, and note when the item on it became another one. */
function setCard(patch: Partial<IslandState>) {
  const next = { ...state, ...patch }
  if (changed(state.heard[state.page], next.heard[next.page])) shownAt = Date.now()
  set(patch)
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
    setCard({ heard, page: 0, hidesAt: 0, said: "" })
    return
  }
  setCard({ heard, ...patch })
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

/**
 * Something was heard. It goes in the queue by batch, newest first. The
 * item already on screen stays there, so a hit that lands just before Show
 * can't swap what goes on air. Only the count goes up, and screen readers
 * hear that it is queued and what Show still takes. The item on screen
 * still runs out on its own time, then the card moves to the newest. A
 * batch older than one this key was already heard in is dropped.
 */
export function hear(item: Heard) {
  if (item.seq < (newestSeq.get(item.key) ?? -Infinity)) return
  newestSeq.set(item.key, item.seq)
  const quietUntil = notNow.get(item.key)
  if (quietUntil !== undefined) {
    if (quietUntil > Date.now()) return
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
}

/**
 * Move the pager by one. Pressing it counts as attention, so the card stays.
 * Items heard too long ago drop off first, so the pager never lands on one.
 */
export function turn(delta: 1 | -1) {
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
}

/** "Not now": drop the item on screen, and don't offer it again for a minute. */
export function dismissHeard() {
  const key = onScreen(state)
  if (key === undefined) return
  notNow.set(key, Date.now() + NOT_NOW_MS)
  dropCurrent()
}

/** Preview the item on screen. Returns false when nothing is heard. */
export function previewHeard(): boolean {
  const item = state.heard[state.page]
  if (!item) return false
  dropCurrent()
  item.preview()
  return true
}

/**
 * Show the item on screen. Returns false when nothing is heard, or when the
 * item on screen changed too recently for the operator to have seen it.
 */
export function showHeard(): boolean {
  const item = state.heard[state.page]
  if (!item || pressedAt() - shownAt < SETTLE_MS) return false
  dropCurrent()
  item.show()
  return true
}

/** Whether the card still shows this item, with the same words and translation. */
export function stillShows(item: Heard | undefined): boolean {
  return !changed(item, state.heard[state.page])
}

/**
 * Stop or restart the heard card's time. While a dialog covers the island
 * the card can't be seen, so its items must not run out. Items heard more
 * than two minutes ago by the wall clock drop off when it restarts, since
 * the sermon has moved on. An item that came onto the card out of sight is
 * new to the operator when it shows, so Show waits from then.
 */
export function pauseHeard(pause: boolean) {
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
}

export function resetHeard() {
  clearTimeout(heardTimer)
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
}
