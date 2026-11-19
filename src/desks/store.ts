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

function cleanName(name: string): string {
  return name.trim().slice(0, NAME_MAX)
}

/** "Main copy", then "Main copy 2" and so on, so names stay apart. */
function copyName(name: string): string {
  const base = `${name} copy`.slice(0, NAME_MAX)
  const taken = new Set(state.desks.map((d) => d.name))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const next = `${base} ${n}`
    if (!taken.has(next)) return next
  }
}

const SWITCH_NOTICE = "desk-switch"
const STANDING_TONES = new Set<NoticeTone>(["warn", "error", "busy"])

export const desks = {
  get: (): DesksState => state,

  /** Go to a desk. Ignored while editing, so a stray ⌥ key never drops changes. */
  switchTo(id: string) {
    if (state.edit || id === state.activeId) return
    const from = activeDesk(state)
    const to = state.desks.find((d) => d.id === id)
    if (!to) return
    set({ activeId: id })
    // A warning, an error or a running job stays up. The switch is still said.
    const standing = island.get().notice
    if (standing && standing.id !== SWITCH_NOTICE && STANDING_TONES.has(standing.tone)) {
      say(`${to.name} desk`)
      return
    }
    const back = shortcutFor(state.desks.indexOf(from))
    // The island reads the notice out, so it waits with what is said.
    tell(() =>
      island.notify({
        id: SWITCH_NOTICE,
        tone: "info",
        title: `${to.name} desk`,
        ms: 2000,
        action: {
          label: back ? `${from.name} ${back}` : `Back to ${from.name}`,
          run: () => desks.switchTo(from.id),
        },
      }),
    )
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
    say(`${activeDesk(state).name} saved`)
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

const SAVE_DEBOUNCE_MS = 500
/** The store writes itself to disk this long after a set, without the page. */
const STORE_AUTOSAVE_MS = 100
const FILE = "desks.json"
const KEY = "saved"

interface Saved {
  desks: Desk[]
  activeId: string
}

let tauriStore: Store | null = null
let hydration: Promise<void> | null = null
let hydrated = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
/** The save in flight. Saves run one at a time. False when the last one failed. */
let pendingSave: Promise<boolean> = Promise.resolve(true)
/** The last snapshot sent to the store. */
let written: Saved | null = null
/** check_saved_file refused desks.json the last time it ran. */
let refused = false
/**
 * The operator knows saves are failing. Later failures stay quiet until a
 * save works, so a warning does not come up again on every desk switch.
 */
let saveFailing = false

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
    tauriStore = await load(FILE, { autoSave: STORE_AUTOSAVE_MS, defaults: {} })
  }
  return tauriStore
}

function snapshot(): Saved {
  return { desks: state.desks, activeId: state.activeId }
}

/** True when the store already has what is on screen. Desks are never changed in place. */
function upToDate(): boolean {
  return written !== null && written.desks === state.desks && written.activeId === state.activeId
}

function scheduleSave() {
  if (!hydrated) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    pendingSave = pendingSave.then(persist)
  }, SAVE_DEBOUNCE_MS)
}

/**
 * Save now, and keep saving until the store has the latest desks. A change
 * made while a save is in flight is saved before this resolves. Stops early
 * if a save fails.
 */
export async function flushDesks(): Promise<void> {
  do {
    clearTimeout(saveTimer)
    saveTimer = undefined
    pendingSave = pendingSave.then(persist)
    if (!(await pendingSave)) return
  } while (saveTimer !== undefined || !upToDate())
}

/**
 * Hand the latest desks to the store at once, with no await, so the call
 * leaves before the page goes. The store saves itself to disk after it, so
 * the write does not need the page to stay.
 */
function sendNow() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  if (!hydrated || upToDate()) return
  if (!tauriStore) {
    void flushDesks()
    return
  }
  const snap = snapshot()
  written = snap
  tauriStore.set(KEY, snap).catch((e: unknown) => console.warn("[desks] could not save", e))
  tauriStore.save().catch((e: unknown) => console.warn("[desks] could not save", e))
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

/** Write one snapshot. Returns false when the save failed. */
async function persist(): Promise<boolean> {
  if (upToDate()) return true
  const snap = snapshot()
  try {
    const store = await getStore()
    await store.set(KEY, snap)
    await store.save()
    written = snap
    saveFailing = false
    return true
  } catch (e) {
    console.warn("[desks] could not save", e)
    if (!saveFailing) {
      island.notify({ tone: "warn", title: "Desks were not saved", detail: String(e) })
    }
    saveFailing = true
    return false
  }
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
      const raw = (await store.get<Partial<Record<keyof Saved, unknown>>>(KEY)) ?? {}
      const saved = cleanDesks(raw.desks)
      if (saved) {
        const id = raw.activeId
        const activeId = saved.some((d) => d.id === id) ? (id as string) : saved[0]!.id
        state = { ...state, desks: saved, activeId }
        for (const l of listeners) l()
      }
    } catch (e) {
      console.warn("[desks] could not load, using the first-run desks", e)
      // Each save checks the file again, so a refused file stops saves until
      // it is moved away or fixed. This notice is the one warning about that.
      saveFailing = refused
      island.notify({
        tone: "warn",
        title: "Saved desks did not load",
        detail: refused ? `${String(e)} Desk changes are not saved while it is there.` : String(e),
      })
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
