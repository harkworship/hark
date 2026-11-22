import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { load, type Store } from "@tauri-apps/plugin-store"
import { island } from "@/engine/island"
import { cleanLayout, cleanName, type Desk, upgradeLayout } from "./model"
import type { DesksState } from "./store"

/** What the saving code needs from the store, which hands it over when it loads. */
interface Host {
  get(): DesksState
  /** Take desks read from the file. They are not a change, so no save follows. */
  adopt(saved: { desks: Desk[]; activeId: string }, dropEdit: boolean): void
}

let host: Host
export function bindDesks(h: Host) {
  host = h
}

// Saved through tauri-plugin-store in desks.json. Only the desks and which one
// is up are saved, together under one key, so a save is one snapshot. An open
// edit is not saved.
//
// Each change goes to the store at once, through set_saved_value. The store
// writes itself to disk a moment later, and the store plugin saves every open
// store when Hark exits, so a quit the page never hears of (the Dock, a
// logout) still keeps the last change. The page's own save, after a pause or
// on close, confirms the write and warns when it fails.

const SAVE_DEBOUNCE_MS = 500
/** The store writes itself to disk this long after a set, without the page. */
const STORE_AUTOSAVE_MS = 100
export const FILE = "desks.json"
const KEY = "saved"
/** One id for every notice about the file, so a newer one replaces the last. */
const FILE_NOTICE = "desks-file"

interface Saved {
  desks: Desk[]
  activeId: string
}

let tauriStore: Store | null = null
/** A close still on its way. The plugin hands back an open store rather than read the file. */
let closing: Promise<void> = Promise.resolve()
let hydration: Promise<void> | null = null
let hydrated = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
/** The save in flight. Saves run one at a time. False when the last one failed. */
let pendingSave: Promise<boolean> = Promise.resolve(true)
/** The last snapshot handed to the store, which may still be on its way. */
let sent: Saved | null = null
/** The order number of the last snapshot handed to the store. */
let order = 0
/**
 * The last snapshot a save confirmed on disk. Cleared when a set goes out,
 * since the store writes that set to disk itself once it lands.
 */
let written: Saved | null = null
/** Counts loads of desks restored while Hark was open, which drop what was on screen. */
let reloads = 0
/**
 * The load did not give the operator's desks: desks.json was refused, could
 * not be read, or held no desks. The store is not kept open then, and nothing
 * is written until the file has been read again.
 */
let unread = false
/** check_saved_file refused desks.json the last time it ran. */
let refused = false
/**
 * The desks the last warning was about. A save that fails again warns only
 * once the desks have changed, so a desk switch does not bring it back.
 */
let warnedAbout: Desk[] | null = null

/**
 * Open desks.json through the store plugin, but only once it parses. The
 * plugin opens a file it cannot parse as an empty store and writes that store
 * over the file when Hark quits. check_saved_file rejects such a file and
 * keeps a copy at desks.json.corrupt, so the store never opens on it.
 */
async function getStore(): Promise<Store> {
  if (!tauriStore) {
    try {
      await invoke("check_saved_file", { name: FILE })
      refused = false
    } catch (e) {
      refused = true
      throw e
    }
    await closing
    tauriStore = await load(FILE, { autoSave: STORE_AUTOSAVE_MS, defaults: {} })
    // Hark keeps the last save number across reloads. Number past it, so a
    // set sent before any answer comes back, as one sent while this page
    // reloads, is not dropped when the clock was set back since that save.
    // One case is left, and it can drop one change at most: the clock was set
    // back, the old page's last set lands after this read, and this page's
    // first change goes out as it reloads again, with no time to resend.
    // When that old set has the same number as this page's first one, the
    // drop also answers with that number and so looks written, until the next
    // save 500 ms on sets the desks again.
    const held = await invoke<unknown>("saved_order", { name: FILE, key: KEY }).catch(() => 0)
    if (typeof held === "number" && held > order) order = Math.ceil(held)
  }
  return tauriStore
}

/** Let the store go, so its save at exit can not write what it holds over the file. */
function closeStore() {
  const store = tauriStore
  tauriStore = null
  if (!store) return
  closing = store
    .close()
    .catch((e: unknown) => console.warn("[desks] could not close the store", e))
}

function snapshot(): Saved {
  const s = host.get()
  return { desks: s.desks, activeId: s.activeId }
}

/** True when `s` is what is on screen. Desks are never changed in place. */
function isShown(s: Saved | null): boolean {
  return s !== null && s.desks === host.get().desks && s.activeId === host.get().activeId
}

/** The desks in a saved value, or null when it holds none Hark can use. */
function readSaved(raw: unknown): Saved | null {
  const r = (raw ?? {}) as Partial<Record<keyof Saved, unknown>>
  const desks = cleanDesks(r.desks)
  if (!desks) return null
  const activeId = desks.some((d) => d.id === r.activeId) ? (r.activeId as string) : desks[0]!.id
  return { desks, activeId }
}

function warn(title: string, detail: string) {
  warnedAbout = host.get().desks
  // Nothing retries after the usual 8 s, so it stays until a save or load works.
  island.notify({ id: FILE_NOTICE, tone: "warn", title, detail, ms: 0 })
}

/** How many times a set dropped for a higher number is sent again. */
const SET_TRIES = 3

/**
 * Hand a snapshot to the open store. Each set runs as its own async command,
 * so sets can land in any order, and one sent before a reload can land after
 * the reloaded page's. Each snapshot gets a number that only grows, and
 * set_saved_value drops a snapshot older than the last one it wrote.
 *
 * The number comes from the clock, which can be set back between reloads,
 * while Hark keeps the last number until it quits. set_saved_value answers
 * with the number it holds. When that is higher, the set was dropped: this
 * numbers past it and sends the snapshot again, if it is still the latest.
 * Rejects when it never got in.
 */
async function setSaved(snap: Saved): Promise<void> {
  for (let tries = 0; tries < SET_TRIES; tries++) {
    // Whole numbers only. Hark parses the number as f64, and serde_json can
    // read a number with a fraction one step high, which would look like a
    // newer save. It reads a whole number below 2^53 exactly.
    order = Math.max(order + 1, Math.floor(performance.timeOrigin + performance.now()))
    const mine = order
    const held = await invoke<number>("set_saved_value", {
      name: FILE,
      key: KEY,
      value: snap,
      order,
    })
    if (held <= mine) return
    order = Math.max(order, Math.ceil(held))
    // A newer snapshot went out after this one and gets its own answer.
    if (sent !== snap) return
  }
  throw new Error(`${FILE} has a newer save than this one, so these desks were not set.`)
}

/** Hand what is on screen to the store now, with no await. */
function send() {
  if (!tauriStore || unread || isShown(sent)) return
  const snap = snapshot()
  sent = snap
  written = null
  setSaved(snap).catch((e: unknown) => {
    console.warn("[desks] could not save", e)
    // The next save sends it again.
    if (sent === snap) sent = null
  })
}

export function scheduleSave() {
  if (!hydrated) return
  clearTimeout(saveTimer)
  saveTimer = undefined
  // Read the file again now, before anything can be written to it.
  if (unread) {
    pendingSave = pendingSave.then(() => persist(false))
    return
  }
  send()
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    pendingSave = pendingSave.then(() => persist(false))
  }, SAVE_DEBOUNCE_MS)
}

/**
 * "reloaded" when Hark took desks restored to desks.json in place of the ones
 * on screen, so the change that led to the save was not kept.
 */
export type FlushResult = "saved" | "reloaded" | "failed"

/**
 * Save now, and keep saving until the file has the latest desks. A change
 * made while a save is in flight is saved before this resolves. Resolves
 * "failed", early, if a save fails, or before the desks have loaded.
 */
export async function flushDesks(): Promise<FlushResult> {
  if (!hydrated) return "failed"
  const loads = reloads
  do {
    clearTimeout(saveTimer)
    saveTimer = undefined
    pendingSave = pendingSave.then(() => persist(false))
    if (!(await pendingSave)) return "failed"
  } while (saveTimer !== undefined || !isShown(written))
  return reloads === loads ? "saved" : "reloaded"
}

/**
 * On a reload, make sure the store has the latest desks, with no await, so
 * the calls leave before the page goes. The store saves itself to disk after
 * a set, so the write does not need the page to stay. What counts is what
 * was sent, not what a save wrote, so going back to the desks that a save in
 * flight is replacing still reaches the store.
 */
function sendNow() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  if (!hydrated) return
  if (!tauriStore || unread) {
    if (!isShown(written)) void flushDesks()
    return
  }
  send()
  if (!isShown(written)) {
    tauriStore.save().catch((e: unknown) => console.warn("[desks] could not save", e))
  }
}

/** The longest a close waits on the save, so a stuck disk never holds the window open. */
const CLOSE_WAIT_MS = 2000

/**
 * Save the last change before the window goes. Closing the main window waits
 * for the save. A reload can not wait, so it hands the store the desks at once.
 */
export function startDeskSaving(): () => void {
  let live = true
  window.addEventListener("beforeunload", sendNow)
  const off = getCurrentWindow().onCloseRequested(async () => {
    if (!live) return
    await Promise.race([flushDesks(), new Promise((r) => setTimeout(r, CLOSE_WAIT_MS))])
  })
  off.catch((e: unknown) => console.warn("[desks] could not watch the window close", e))
  return () => {
    live = false
    window.removeEventListener("beforeunload", sendNow)
    void off.then((unlisten) => unlisten()).catch(() => {})
  }
}

/**
 * Read desks.json again, before the first write after a load that gave no
 * desks. When it now holds desks, Hark takes them in place of what is on
 * screen and returns true. When it holds something else, a copy is kept
 * first, so the write that follows loses nothing.
 */
async function reread(): Promise<boolean> {
  const store = await getStore()
  const { saved, held } = await readFile(store)
  if (saved) {
    host.adopt(saved, true)
    written = sent = snapshot()
    unread = false
    reloads++
    warnedAbout = null
    island.notify({
      id: FILE_NOTICE,
      tone: "info",
      title: "Saved desks loaded",
      detail: `${FILE} can be read again, so Hark uses the desks in it. The last change was not kept.`,
    })
    return true
  }
  if (held) {
    try {
      await invoke("keep_saved_copy", { name: FILE })
    } catch (e) {
      closeStore()
      throw e
    }
  }
  unread = false
  return false
}

/** A failed save is tried once more after this long. */
const RETRY_MS = 5000
let retryTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Try the failed save once more, since the cause (a busy disk, a file held
 * open) often clears on its own. A change made meanwhile saves by itself and
 * a retry that finds nothing left to save does nothing.
 */
function retryOnce() {
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    pendingSave = pendingSave.then(() => persist(true))
  }, RETRY_MS)
}

/**
 * Write what is on screen. Returns false when the save failed. A retry's
 * failure does not schedule another retry.
 */
async function persist(wasRetry: boolean): Promise<boolean> {
  if (isShown(written)) return true
  try {
    if (unread && (await reread())) return true
    const store = await getStore()
    // Set what is on screen again, with the newest number, so the save below
    // writes it however the sets before it land.
    const snap = snapshot()
    sent = snap
    await setSaved(snap).catch((e: unknown) => {
      if (sent === snap) sent = null
      throw e
    })
    await store.save()
    // A set sent since can land after this one. Then this save is not the
    // last word, and the flush saves again once that set is in.
    if (sent === snap) written = snap
    // A save that works takes the warning about the failed one down.
    if (warnedAbout !== null) island.clearNotice(FILE_NOTICE)
    warnedAbout = null
    clearTimeout(retryTimer)
    retryTimer = undefined
    return true
  } catch (e) {
    console.warn("[desks] could not save", e)
    if (host.get().desks !== warnedAbout) warn("Desks were not saved", String(e))
    if (!wasRetry) retryOnce()
    return false
  }
}

/**
 * The desks in the store, and whether the file held anything at all. A file
 * from an older Hark can hold other keys and no desks, which is not the same
 * as no file.
 */
async function readFile(store: Store): Promise<{ saved: Saved | null; held: boolean }> {
  const raw = await store.get<unknown>(KEY)
  const saved = readSaved(raw)
  return { saved, held: saved !== null || raw !== undefined || (await store.length()) > 0 }
}

/** Turn saved desks into ones Hark can trust. Null when nothing usable was saved. */
export function cleanDesks(raw: unknown): Desk[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  const out: Desk[] = []
  for (const d of raw as Record<string, unknown>[]) {
    if (!d || typeof d.id !== "string" || seen.has(d.id) || typeof d.name !== "string") continue
    seen.add(d.id)
    out.push({
      id: d.id,
      name: cleanName(d.name) || "Desk",
      pieces: upgradeLayout(cleanLayout(d.pieces)),
    })
  }
  return out.length > 0 ? out : null
}

/** Load the saved desks before the first paint, so the window opens on the right one. */
export function hydrateDesks(): Promise<void> {
  hydration ??= (async () => {
    try {
      const store = await getStore()
      const { saved, held } = await readFile(store)
      if (saved) {
        host.adopt(saved, false)
        sent = snapshot()
        return
      }
      unread = true
      closeStore()
      if (held) {
        warn(
          "Saved desks did not load",
          `${FILE} holds no desks Hark can read. Hark keeps a copy of it before saving a change.`,
        )
      }
    } catch (e) {
      console.warn("[desks] could not load, using the first-run desks", e)
      unread = true
      // A store that opened but could not be read must not save itself at exit.
      closeStore()
      // Each save checks the file again, so a refused file stops saves until
      // it is moved away or fixed.
      warn(
        "Saved desks did not load",
        refused ? `${String(e)} Desk changes are not saved while it is there.` : String(e),
      )
    } finally {
      // Count what is on screen as saved, even after a failed or empty load.
      // Only a real change writes, so a close with no change never puts the
      // first-run desks over a file that could not be read.
      written = snapshot()
      hydrated = true
    }
  })()
  return hydration
}
