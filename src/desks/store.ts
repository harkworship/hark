import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { load, type Store } from "@tauri-apps/plugin-store"
import { island, type NoticeTone } from "@/engine/island"
import {
  cleanLayout,
  copyLayout,
  type Desk,
  fits,
  freeSpot,
  type Layout,
  PIECE_NAME,
  type PieceId,
  type Rect,
  sameRect,
  shortcutFor,
  type Template,
  TEMPLATE_NAME,
  templateLayout,
} from "./model"
import { say, tell } from "./said"

/**
 * The desks and which one is up. A plain module store like the island, so
 * keys and menus can change desks without React, and each view subscribes to
 * the slice it shows. Switching only moves pieces. It never touches what is
 * on the screens.
 */

/** Changes to the desk you are on, kept until Done or Esc. */
export interface EditSession {
  deskId: string
  draft: Layout
  /** Earlier drafts, newest last. */
  undo: Layout[]
}

export interface DesksState {
  desks: Desk[]
  activeId: string
  edit: EditSession | null
}

/** Where a new desk starts from. */
export type DeskStart = "copy" | "empty" | Template

export const NAME_MAX = 40

let seq = 0
function newId(): string {
  return `desk-${Date.now().toString(36)}-${(++seq).toString(36)}`
}

function defaults(): DesksState {
  const desks = (["main", "worship", "sermon"] as const).map((t) => ({
    id: t,
    name: TEMPLATE_NAME[t],
    pieces: templateLayout(t),
  }))
  return { desks, activeId: "main", edit: null }
}

let state: DesksState = defaults()
const listeners = new Set<() => void>()

function set(patch: Partial<DesksState>) {
  const prev = state
  state = { ...state, ...patch }
  for (const l of listeners) l()
  if (state.desks !== prev.desks || state.activeId !== prev.activeId) scheduleSave()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Read one slice. The selector must return a stored value, not a new object. */
export function useDesks<T>(select: (s: DesksState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}

export function activeDesk(s: DesksState): Desk {
  return s.desks.find((d) => d.id === s.activeId) ?? s.desks[0]!
}

/** What the work area shows: the draft while editing, else the saved desk. */
export function shownLayout(s: DesksState): Layout {
  return s.edit ? s.edit.draft : activeDesk(s).pieces
}

/**
 * The first `n` characters of `s`. Cut by code point, not by UTF-16 unit, so
 * an emoji is never split. Half an emoji does not survive JSON on its way to
 * Rust, and every save would fail.
 */
function cut(s: string, n: number): string {
  return [...s].slice(0, n).join("")
}

function cleanName(name: string): string {
  return cut(name.trim(), NAME_MAX)
}

/**
 * "Main copy", then "Main copy 2" and so on, so names stay apart. A long name
 * is cut first, so the ending always fits in NAME_MAX.
 */
function copyName(name: string): string {
  const taken = new Set(state.desks.map((d) => d.name))
  for (let n = 1; ; n++) {
    const end = n === 1 ? " copy" : ` copy ${n}`
    const next = `${cut(name, NAME_MAX - end.length).trimEnd()}${end}`
    if (!taken.has(next)) return next
  }
}

const SWITCH_NOTICE = "desk-switch"
const STANDING_TONES = new Set<NoticeTone>(["warn", "error", "busy"])
/** Counts switches, so a notice kept back by an open menu is dropped once a newer switch came. */
let switches = 0

export const desks = {
  get: (): DesksState => state,

  /** Go to a desk. Ignored while editing, so a stray ⌥ key never drops changes. */
  switchTo(id: string) {
    if (state.edit || id === state.activeId) return
    const from = activeDesk(state)
    const to = state.desks.find((d) => d.id === id)
    if (!to) return
    set({ activeId: id })
    const n = ++switches
    const back = shortcutFor(state.desks.indexOf(from))
    // The island reads the notice out, so it waits with what is said.
    tell(() => {
      if (n !== switches) return
      // A warning, an error or a running job stays up. The switch is still said.
      // Errors stand in their own list, which the notice slot does not show.
      const { errors, notice } = island.get()
      const standing = errors[0] ?? notice
      if (standing && standing.id !== SWITCH_NOTICE && STANDING_TONES.has(standing.tone)) {
        say(`${to.name} desk`)
        return
      }
      island.notify({
        id: SWITCH_NOTICE,
        tone: "info",
        title: `${to.name} desk`,
        ms: 2000,
        action: {
          label: back ? `${from.name} ${back}` : `Back to ${from.name}`,
          run: () => desks.switchTo(from.id),
        },
      })
    })
  },

  /** ⌥1 to ⌥9. */
  switchToIndex(index: number) {
    const desk = state.desks[index]
    if (desk) desks.switchTo(desk.id)
  },

  /** Make a desk and go to it. Returns its id. */
  create(name: string, start: DeskStart): string {
    const pieces =
      start === "copy"
        ? copyLayout(activeDesk(state).pieces)
        : start === "empty"
          ? {}
          : templateLayout(start)
    const desk: Desk = { id: newId(), name: cleanName(name) || "New desk", pieces }
    set({ desks: [...state.desks, desk] })
    desks.switchTo(desk.id)
    return desk.id
  },

  rename(id: string, name: string) {
    const clean = cleanName(name)
    if (!clean) return
    set({ desks: state.desks.map((d) => (d.id === id ? { ...d, name: clean } : d)) })
  },

  /** Put a copy right after the desk. */
  duplicate(id: string) {
    const i = state.desks.findIndex((d) => d.id === id)
    if (i === -1) return
    const src = state.desks[i]!
    const copy: Desk = { id: newId(), name: copyName(src.name), pieces: copyLayout(src.pieces) }
    set({ desks: [...state.desks.slice(0, i + 1), copy, ...state.desks.slice(i + 1)] })
  },

  /** Delete a desk. The last one stays. Deleting the desk you are on moves to its neighbour. */
  remove(id: string) {
    if (state.desks.length <= 1 || state.edit?.deskId === id) return
    const i = state.desks.findIndex((d) => d.id === id)
    if (i === -1) return
    const rest = state.desks.filter((d) => d.id !== id)
    const activeId = id === state.activeId ? rest[Math.min(i, rest.length - 1)]!.id : state.activeId
    set({ desks: rest, activeId })
  },

  /** Move a desk to a new place in the order. The order sets the ⌥ keys. */
  reorder(id: string, to: number) {
    const from = state.desks.findIndex((d) => d.id === id)
    if (from === -1) return
    const target = Math.min(Math.max(to, 0), state.desks.length - 1)
    if (target === from) {
      say(`${state.desks[from]!.name} is already ${from === 0 ? "first" : "last"}`)
      return
    }
    const next = state.desks.filter((d) => d.id !== id)
    next.splice(target, 0, state.desks[from]!)
    set({ desks: next })
    say(`${next[target]!.name} is now ${target + 1} of ${next.length}`)
  },

  // Edit layout. Changes go to a draft with its own undo, and only Done
  // writes them to the desk.

  startEdit() {
    if (state.edit) return
    const desk = activeDesk(state)
    set({ edit: { deskId: desk.id, draft: copyLayout(desk.pieces), undo: [] } })
    say(`Editing ${desk.name}. Done saves, Esc cancels.`)
  },

  /** ⌥E: start editing, or save if already editing. */
  toggleEdit() {
    if (state.edit) desks.finishEdit()
    else desks.startEdit()
  },

  finishEdit() {
    const edit = state.edit
    if (!edit) return
    set({
      edit: null,
      desks: state.desks.map((d) => (d.id === edit.deskId ? { ...d, pieces: edit.draft } : d)),
    })
    // Said once the file has it. A failed save puts up its own warning.
    const name = activeDesk(state).name
    void flushDesks().then((result) =>
      say(
        result === "saved"
          ? `${name} saved`
          : result === "reloaded"
            ? `${name} changes not kept. Hark loaded the desks saved in ${FILE}.`
            : `${name} changed but not saved`,
      ),
    )
  },

  cancelEdit() {
    if (!state.edit) return
    set({ edit: null })
    say(`Edit cancelled. ${activeDesk(state).name} is as it was.`)
  },

  /** Put a piece at a new spot. Returns false, and changes nothing, when it would not fit. */
  place(id: PieceId, r: Rect): boolean {
    const edit = state.edit
    const now = edit?.draft[id]
    if (!edit || !now) return false
    if (sameRect(now, r)) return true
    if (!fits(edit.draft, id, r)) return false
    commitDraft({ ...edit.draft, [id]: { ...r } })
    return true
  },

  /** Add a piece at the first free spot. Returns false when the desk is full. */
  add(id: PieceId): boolean {
    const edit = state.edit
    if (!edit || edit.draft[id]) return false
    const spot = freeSpot(edit.draft)
    if (!spot) {
      tell(() =>
        island.notify({
          tone: "warn",
          title: `No room for ${PIECE_NAME[id]}`,
          detail: "Make a piece smaller or remove one first.",
        }),
      )
      return false
    }
    commitDraft({ ...edit.draft, [id]: spot })
    say(`${PIECE_NAME[id]} added`)
    return true
  },

  removePiece(id: PieceId) {
    const edit = state.edit
    if (!edit?.draft[id]) return
    const draft = { ...edit.draft }
    delete draft[id]
    commitDraft(draft)
    say(`${PIECE_NAME[id]} removed`)
  },

  undo() {
    const edit = state.edit
    if (!edit || edit.undo.length === 0) return
    set({ edit: { ...edit, draft: edit.undo.at(-1)!, undo: edit.undo.slice(0, -1) } })
    say(edit.undo.length > 1 ? "Undone" : "Undone. Nothing left to undo.")
  },

  /** Back to the first-run desks, for tests. */
  reset() {
    state = defaults()
    for (const l of listeners) l()
  },
}

function commitDraft(draft: Layout) {
  const edit = state.edit!
  set({ edit: { ...edit, draft, undo: [...edit.undo, edit.draft] } })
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
const FILE = "desks.json"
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
  return { desks: state.desks, activeId: state.activeId }
}

/** True when `s` is what is on screen. Desks are never changed in place. */
function isShown(s: Saved | null): boolean {
  return s !== null && s.desks === state.desks && s.activeId === state.activeId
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
  warnedAbout = state.desks
  island.notify({ id: FILE_NOTICE, tone: "warn", title, detail })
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

function scheduleSave() {
  if (!hydrated) return
  clearTimeout(saveTimer)
  saveTimer = undefined
  // Read the file again now, before anything can be written to it.
  if (unread) {
    pendingSave = pendingSave.then(persist)
    return
  }
  send()
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    pendingSave = pendingSave.then(persist)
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
    pendingSave = pendingSave.then(persist)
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
    state = { ...state, ...saved, edit: null }
    written = sent = snapshot()
    unread = false
    reloads++
    for (const l of listeners) l()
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

/** Write what is on screen. Returns false when the save failed. */
async function persist(): Promise<boolean> {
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
    warnedAbout = null
    return true
  } catch (e) {
    console.warn("[desks] could not save", e)
    if (state.desks !== warnedAbout) warn("Desks were not saved", String(e))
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
    out.push({ id: d.id, name: cleanName(d.name) || "Desk", pieces: cleanLayout(d.pieces) })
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
        state = { ...state, ...saved }
        for (const l of listeners) l()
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
